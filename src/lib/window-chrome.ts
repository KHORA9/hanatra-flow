import { getCurrentWindow } from "@tauri-apps/api/window";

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
