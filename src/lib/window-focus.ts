import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";

/**
 * Is Flow the window the operator is in right now? Driven by the backend
 * (src-tauri/src/foreground.rs) because document.hasFocus() stays true in this
 * window while another app is in front.
 */
let inFront = true;
const listeners = new Set<() => void>();

export function setWindowInFront(next: boolean): void {
  if (next === inFront) return;
  inFront = next;
  listeners.forEach((fn) => fn());
}

if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
  void listen<boolean>("flow-foreground", (e) => setWindowInFront(e.payload)).catch((err) =>
    console.warn("[flow] foreground listener failed", err)
  );
}

export const isWindowInFront = (): boolean => inFront;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useWindowInFront(): boolean {
  return useSyncExternalStore(subscribe, () => inFront);
}
