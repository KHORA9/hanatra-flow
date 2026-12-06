import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check } from "@tauri-apps/plugin-updater";

/**
 * Fully automatic updates (the director's choice, 2026-12-05): a new version is
 * downloaded quietly while Flow runs and installed when Flow is closed, so it
 * opens updated next time. Nobody is asked.
 *
 * Only the installed app updates itself (see cmd_is_installed). A copy run
 * from source is a developer's, and would otherwise install Flow over the top.
 */
const RECHECK_MS = 6 * 3600 * 1000;
/** Closed mid-download: Flow is already off screen and finishes the download this long at most. */
export const CLOSE_WAIT_MS = 10 * 60 * 1000;

export interface Pending {
  download: () => Promise<void>;
  install: () => Promise<void>;
}

export interface UpdateDeps {
  installed: () => Promise<boolean>;
  find: () => Promise<Pending | null>;
  /** Called once with what to do when the window is asked to close. */
  onClose: (beforeClose: () => Promise<void>) => void;
  every: (ms: number, fn: () => void) => void;
  /** Waits `ms`; replaceable in tests. */
  wait?: (ms: number) => Promise<void>;
}

const realDeps: UpdateDeps = {
  installed: () => invoke<boolean>("cmd_is_installed"),
  find: async () => (await check()) ?? null,
  onClose: (beforeClose) => {
    const win = getCurrentWindow();
    let busy = false;
    void win.onCloseRequested(async (event) => {
      if (busy) return;
      busy = true;
      event.preventDefault();
      // Off screen at once: a download still finishing must not hold the window up.
      await win.hide().catch(() => {});
      await beforeClose();
      // On Windows the installer has already ended this process; elsewhere, close now.
      await win.destroy();
    });
  },
  every: (ms, fn) => void setInterval(fn, ms),
};

/** Starts the quiet check. Resolves once a first check is done; never throws. */
export async function startAutoUpdate(deps: UpdateDeps = realDeps): Promise<"skipped" | "none" | "ready"> {
  try {
    if (!(await deps.installed())) return "skipped";
  } catch {
    return "skipped";
  }
  let ready: Pending | null = null;
  let inFlight: Promise<void> | null = null;
  const look = () => {
    if (ready) return Promise.resolve();
    inFlight ??= (async () => {
      try {
        const found = await deps.find();
        if (!found) return;
        await found.download();
        ready = found;
      } catch (err) {
        console.warn("[flow] update check failed", err);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  deps.onClose(async () => {
    // Closed before the download finished (a slow connection): let it finish first.
    if (!ready && inFlight) await Promise.race([inFlight, wait(CLOSE_WAIT_MS)]);
    if (!ready) return;
    try {
      await ready.install();
    } catch (err) {
      console.warn("[flow] update install failed", err);
    }
  });
  deps.every(RECHECK_MS, () => void look());
  await look();
  return ready ? "ready" : "none";
}
