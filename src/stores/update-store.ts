import { create } from "zustand";

/**
 * What the automatic update is doing, for Amina's bubble and the closing card.
 * Written by src/lib/auto-update.ts only.
 */
export type UpdatePhase = "idle" | "downloading" | "ready" | "installing" | "updated";

interface UpdateStore {
  phase: UpdatePhase;
  /** 0..1 while downloading; null when the size isn't known. */
  progress: number | null;
  /** The version coming in, or the one just installed. */
  version: string;
  /** Flow was closed with an update on the way: the window is the small card. */
  closing: boolean;
  /** Installs the ready update now; Flow restarts into it. Set once one is ready. */
  restartNow: (() => void) | null;
  set: (s: Partial<Omit<UpdateStore, "set">>) => void;
}

export const useUpdateStore = create<UpdateStore>((set) => ({
  phase: "idle",
  progress: null,
  version: "",
  closing: false,
  restartNow: null,
  set: (s) => set(s),
}));

/** "Updating 42%", "Ready", "Installing", "Updated to 0.3.2": the one word beside the ring. */
export function updateWord(phase: UpdatePhase, progress: number | null, version: string): string {
  switch (phase) {
    case "downloading":
      return progress == null ? "Updating" : `Updating ${Math.floor(progress * 100)}%`;
    case "ready":
      return "Ready";
    case "installing":
      return "Installing";
    case "updated":
      return `Updated to ${version}`;
    default:
      return "";
  }
}

if (typeof window !== "undefined") {
  (window as unknown as { __HANATRA_FLOW_UPDATE__: typeof useUpdateStore }).__HANATRA_FLOW_UPDATE__ = useUpdateStore;
}
