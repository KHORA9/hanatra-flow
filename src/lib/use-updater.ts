import { useCallback, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";

export type UpdaterStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "up-to-date" }
  | { state: "available"; update: Update }
  | { state: "downloading"; progress: number | null }
  | { state: "error"; message: string };

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Thin wrapper over the Tauri updater plugin: check for updates, then download
 * + install on demand. Guarded for non-Tauri (dev-in-browser) so the UI never
 * throws outside the shell.
 */
export function useUpdater() {
  const [status, setStatus] = useState<UpdaterStatus>({ state: "idle" });

  const checkForUpdates = useCallback(async () => {
    if (!IS_TAURI) {
      setStatus({ state: "error", message: "Updates are only available in the desktop app." });
      return;
    }
    setStatus({ state: "checking" });
    try {
      const update = await check();
      if (!update) {
        setStatus({ state: "up-to-date" });
      } else {
        setStatus({ state: "available", update });
      }
    } catch (err) {
      setStatus({ state: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  const installUpdate = useCallback(async () => {
    const cur = status;
    if (cur.state !== "available") return;
    setStatus({ state: "downloading", progress: null });
    try {
      await cur.update.downloadAndInstall((event) => {
        if (event.event === "Progress") {
          setStatus((s) =>
            s.state === "downloading" ? { ...s, progress: event.data.chunkLength } : s
          );
        }
      });
      // The updater relaunches the app on completion.
    } catch (err) {
      setStatus({ state: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }, [status]);

  return { status, checkForUpdates, installUpdate };
}
