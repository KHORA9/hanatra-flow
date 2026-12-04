import { availableMonitors, getCurrentWindow, PhysicalSize, PhysicalPosition, UserAttentionType } from "@tauri-apps/api/window";
import { api } from "@/lib/api";

export const WINDOW_GEOMETRY_KEY = "window-geometry";
/** Sizes below this are transient launch artifacts (e.g. CDP's 72x16) — never persisted. */
export const MIN_PERSIST_WIDTH = 400;
export const MIN_PERSIST_HEIGHT = 300;
/** Skip saves during the first moments after boot — the window is still settling. */
export const BOOT_GRACE_MS = 1500;
export interface WindowGeometry {
  width: number;
  height: number;
  x: number | null;
  y: number | null;
}

export function parseWindowGeometry(raw: string | null): WindowGeometry | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (typeof d.width !== "number" || typeof d.height !== "number") return null;
    return {
      width: d.width,
      height: d.height,
      x: typeof d.x === "number" ? d.x : null,
      y: typeof d.y === "number" ? d.y : null,
    };
  } catch {
    return null;
  }
}

export function serializeWindowGeometry(g: WindowGeometry): string {
  return JSON.stringify(g);
}

/** This much of the top bar must be on a monitor — it is the only drag handle. */
const MIN_VISIBLE_PX = 200;
const TOP_BAR_PX = 40;
/** Invisible resize border: a window snapped to an edge sits slightly outside it. */
const BORDER_PX = 16;

/**
 * Apply a saved geometry at boot. A size that fills a monitor is restored as
 * maximized; a position that is no longer on any monitor is dropped (the window
 * then stays where the OS put it) so the app can never open out of reach.
 *
 * Needs core:window allow-set-size / allow-set-position / allow-maximize in
 * src-tauri/capabilities/default.json — without them every call rejects.
 */
export async function applyWindowGeometry(g: WindowGeometry): Promise<void> {
  const w = getCurrentWindow();
  const x = g.x;
  const y = g.y;
  const monitors = await availableMonitors();
  const monitor =
    x == null || y == null
      ? undefined
      : monitors
          .map((m) => {
            const { position: p, size: s } = m;
            const reachable = y >= p.y - BORDER_PX && y <= p.y + s.height - TOP_BAR_PX;
            const overlap = Math.min(x + g.width, p.x + s.width) - Math.max(x, p.x);
            return { m, overlap: reachable ? overlap : 0 };
          })
          .filter((c) => c.overlap >= MIN_VISIBLE_PX)
          .sort((a, b) => b.overlap - a.overlap)[0]?.m;
  if (monitor && x != null && y != null) {
    // Position first: maximize() fills whichever monitor the window is on.
    await w.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    const area = monitor.workArea.size;
    if (g.width >= area.width && g.height >= area.height) {
      await w.maximize();
      return;
    }
  }
  // Never wider or taller than the screen: the saved monitor may be gone.
  const area = (monitor ?? monitors[0])?.workArea.size;
  const width = Math.min(g.width, area?.width ?? g.width);
  const height = Math.min(g.height, area?.height ?? g.height);
  await w.setSize(new PhysicalSize(Math.max(900, Math.round(width)), Math.max(600, Math.round(height))));
}
const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function applyAlwaysOnTop(on: boolean): Promise<void> {
  if (!IS_TAURI) return;
  try {
    await getCurrentWindow().setAlwaysOnTop(on);
  } catch (err) {
    console.warn("[flow] setAlwaysOnTop failed", err);
  }
}

/** Flash the taskbar icon until Flow is in front again, or stop flashing.
 *  Critical, because Informational gives up after four flashes. */
export async function flashTaskbar(on: boolean): Promise<void> {
  if (!IS_TAURI) return;
  try {
    await getCurrentWindow().requestUserAttention(on ? UserAttentionType.Critical : null);
  } catch (err) {
    console.warn("[flow] taskbar flash failed", err);
  }
}

export async function minimizeMainWindow(): Promise<void> {
  if (!IS_TAURI) return;
  try {
    await getCurrentWindow().minimize();
  } catch (err) {
    console.warn("[flow] minimize failed", err);
  }
}

export async function closeMainWindow(): Promise<void> {
  if (!IS_TAURI) return;
  try {
    await getCurrentWindow().close();
  } catch (err) {
    console.warn("[flow] close failed", err);
  }
}

/**
 * Wire persistence: on mount, restore saved geometry; on resize/move
 * (debounced 600ms), save the new geometry to the settings kv.
 * Returns an unsubscribe.
 */
export function persistWindowGeometry(): () => void {
  if (!IS_TAURI) return () => {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const unlisten: (() => void)[] = [];
  const bootedAt = Date.now();

  void (async () => {
    try {
      const { value } = await api.getSetting(WINDOW_GEOMETRY_KEY);
      const g = parseWindowGeometry(value);
      if (g) await applyWindowGeometry(g);
    } catch (err) {
      console.warn("[flow] window geometry restore failed", err);
    }

    // Self-heal: a degenerate window (16×16 restored from an old save or a
    // CDP launch artifact) makes the whole app unusable — force a sane size.
    try {
      const w = getCurrentWindow();
      const size = await w.outerSize();
      if (size.width < MIN_PERSIST_WIDTH || size.height < MIN_PERSIST_HEIGHT) {
        await w.setSize(new PhysicalSize(1400, 900));
      }
    } catch (err) {
      console.warn("[flow] window self-heal failed", err);
    }

    const save = async () => {
      if (disposed) return;
      if (Date.now() - bootedAt < BOOT_GRACE_MS) return;
      try {
        const w = getCurrentWindow();
        // Inner size: that is what setSize() takes. Saving the outer size would
        // grow the window by its invisible border on every launch.
        const size = await w.innerSize();
        const pos = await w.outerPosition();
        if (size.width < MIN_PERSIST_WIDTH || size.height < MIN_PERSIST_HEIGHT) return;
        await api.saveSetting(WINDOW_GEOMETRY_KEY, serializeWindowGeometry({
          width: size.width,
          height: size.height,
          x: pos.x,
          y: pos.y,
        }));
      } catch { /* ignore */ }
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void save(); }, 600);
    };
    // Native events: the DOM has no "move" event, so moves were never saved.
    try {
      const w = getCurrentWindow();
      unlisten.push(await w.onResized(schedule), await w.onMoved(schedule));
      if (disposed) unlisten.forEach((fn) => fn());
    } catch (err) {
      console.warn("[flow] window geometry will not be saved", err);
    }
  })();

  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    unlisten.forEach((fn) => fn());
  };
}
