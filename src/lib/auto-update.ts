import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { PhysicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check } from "@tauri-apps/plugin-updater";
import { useUpdateStore, type UpdatePhase } from "@/stores/update-store";
import { useWorkspaceStore } from "@/stores/workspace-store";

/**
 * Fully automatic updates (the director's choice, 2026-12-05): a new version is
 * downloaded quietly while Flow runs and installed when Flow is closed, or at once
 * with "Restart now" on Amina's bubble. Windows' installer reopens Flow after.
 *
 * Only the installed app updates itself (see cmd_is_installed). A copy run
 * from source is a developer's, and would otherwise install Flow over the top.
 */
const RECHECK_MS = 6 * 3600 * 1000;
/** Closed mid-download: Flow shows the small card and finishes the download this long at most. */
export const CLOSE_WAIT_MS = 10 * 60 * 1000;
/** How long "Updated to x" stays on the bubble after Flow reopens. */
export const UPDATED_NOTE_MS = 8000;
/** The version Flow last started as; a different one now means it updated. */
const SEEN_KEY = "flow-last-version";

export interface Pending {
  version: string;
  /** Reports 0..1, or null while the size is unknown. */
  download: (onProgress: (fraction: number | null) => void) => Promise<void>;
  install: () => Promise<void>;
}

export interface UpdateState {
  phase: UpdatePhase;
  progress: number | null;
  version: string;
}

export interface UpdateDeps {
  installed: () => Promise<boolean>;
  find: () => Promise<Pending | null>;
  /** Called once with what to do when the window is asked to close. */
  onClose: (beforeClose: () => Promise<void>) => void;
  every: (ms: number, fn: () => void) => void;
  /** What the bubble shows. */
  report: (s: UpdateState, restartNow: (() => void) | null) => void;
  /** Turns the closing window into the small "Updating" card. */
  showCard: () => Promise<void>;
  /** Waits `ms`; replaceable in tests. */
  wait?: (ms: number) => Promise<void>;
}

const realDeps: UpdateDeps = {
  installed: () => invoke<boolean>("cmd_is_installed"),
  find: async () => {
    const u = await check();
    if (!u) return null;
    return {
      version: u.version,
      download: (onProgress) => {
        let total = 0;
        let got = 0;
        return u.download((e) => {
          if (e.event === "Started") total = e.data.contentLength ?? 0;
          else if (e.event === "Progress") got += e.data.chunkLength;
          onProgress(total > 0 ? Math.min(1, got / total) : null);
        });
      },
      install: () => u.install(),
    };
  },
  onClose: (beforeClose) => {
    const win = getCurrentWindow();
    let busy = false;
    void win.onCloseRequested(async (event) => {
      if (busy) return;
      busy = true;
      event.preventDefault();
      try {
        await beforeClose();
      } catch (err) {
        console.warn("[flow] update on close failed", err);
      }
      // On Windows the installer has already ended this process; otherwise, close now.
      await win.destroy().catch(() => {
        busy = false; // let the next close try again
      });
    });
  },
  every: (ms, fn) => void setInterval(fn, ms),
  report: (s, restartNow) => useUpdateStore.getState().set({ ...s, restartNow }),
  showCard: async () => {
    // Browser panels are native views that would sit over the card.
    for (const p of useWorkspaceStore.getState().panels) {
      if (p.type === "webview") await invoke("cmd_webview_close", { label: p.id }).catch(() => {});
    }
    useUpdateStore.getState().set({ closing: true });
    const win = getCurrentWindow();
    await win.setMinSize(null).catch(() => {}); // Flow's usual minimum would keep it large
    await win.unmaximize().catch(() => {});
    // Sized by what the page draws with: Windows' own scale can disagree with it.
    const px = window.devicePixelRatio || 1;
    await win.setSize(new PhysicalSize(Math.round(380 * px), Math.round(112 * px))).catch(() => {});
    await win.center().catch(() => {});
    await win.setAlwaysOnTop(true).catch(() => {});
  },
};

/** After Flow reopens updated: "Updated to x" on the bubble for a few seconds. */
export async function noteIfUpdated(
  current: () => Promise<string> = getVersion,
  store: Pick<Storage, "getItem" | "setItem"> = localStorage,
  report: (s: UpdateState) => void = (s) => useUpdateStore.getState().set(s),
  later: (fn: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms)
): Promise<boolean> {
  // Written at start-up, long before any update quits Flow mid-write.
  const now = await current().catch(() => null);
  if (!now) return false;
  const seen = store.getItem(SEEN_KEY);
  store.setItem(SEEN_KEY, now);
  if (seen == null || seen === now) return false;
  report({ phase: "updated", progress: null, version: now });
  later(() => report({ phase: "idle", progress: null, version: "" }), UPDATED_NOTE_MS);
  return true;
}

/** Starts the quiet check. Resolves once a first check is done; never throws. */
export async function startAutoUpdate(deps: UpdateDeps = realDeps): Promise<"skipped" | "none" | "ready"> {
  try {
    if (!(await deps.installed())) return "skipped";
  } catch {
    return "skipped";
  }
  let ready: Pending | null = null;
  let inFlight: Promise<void> | null = null;
  let installing: Promise<void> | null = null;
  /** An update is on its way down (not just a check in progress). */
  let coming = false;

  const install = (): Promise<void> => {
    if (!ready) return Promise.resolve();
    const r = ready;
    installing ??= (async () => {
      deps.report({ phase: "installing", progress: 1, version: r.version }, null);
      try {
        await r.install();
      } catch (err) {
        console.warn("[flow] update install failed", err);
        installing = null;
        deps.report({ phase: "ready", progress: 1, version: r.version }, restartNow);
      }
    })();
    return installing;
  };
  const restartNow = () => void install();

  const look = () => {
    if (ready) return Promise.resolve();
    inFlight ??= (async () => {
      let found: Pending | null = null;
      try {
        found = await deps.find();
        if (!found) return;
        const v = found.version;
        coming = true;
        deps.report({ phase: "downloading", progress: null, version: v }, null);
        await found.download((progress) => deps.report({ phase: "downloading", progress, version: v }, null));
        ready = found;
        deps.report({ phase: "ready", progress: 1, version: v }, restartNow);
      } catch (err) {
        console.warn("[flow] update check failed", err);
        if (found) deps.report({ phase: "idle", progress: null, version: "" }, null);
      } finally {
        inFlight = null;
        coming = false;
      }
    })();
    return inFlight;
  };
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  deps.onClose(async () => {
    if (!ready && !coming) return;
    await deps.showCard();
    // Closed before the download finished (a slow connection): let it finish first.
    if (!ready && inFlight) await Promise.race([inFlight, wait(CLOSE_WAIT_MS)]);
    await install();
  });
  deps.every(RECHECK_MS, () => void look());
  await look();
  return ready ? "ready" : "none";
}
