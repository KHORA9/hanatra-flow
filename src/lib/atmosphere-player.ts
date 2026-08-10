/**
 * Shared atmosphere <video> driver — lets the floating controls (and the
 * playlist auto-advance) play/pause and skip without touching the settings kv.
 */
import { useWorkspaceStore } from "@/stores/workspace-store";
import { api } from "@/lib/api";
import {
  WORKSPACE_ATMOSPHERE_KEY,
  activePlaylistTracks,
  serializeAtmospherePrefs,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";

/** The single live <video> element (set by AtmosphereLayer). */
export const atmosphereVideoRef: { current: HTMLVideoElement | null } = {
  current: null,
};

function persistAtmosphere(next: AtmospherePrefs) {
  useWorkspaceStore.getState().setAtmosphere(next);
  api
    .saveSetting(WORKSPACE_ATMOSPHERE_KEY, serializeAtmospherePrefs(next))
    .catch((err) => console.warn("[flow] atmosphere save failed", err));
}

function nextIndex(playlist: string[], current: number, shuffle: boolean): number {
  if (playlist.length <= 1) return 0;
  if (!shuffle) return (current + 1) % playlist.length;
  // Shuffle: pick a random track that isn't the current one.
  let idx = current;
  while (idx === current) {
    idx = Math.floor(Math.random() * playlist.length);
  }
  return idx;
}

/** Step the active playlist by `dir` (±1) and persist the new index. */
export function stepAtmospherePlaylist(dir: 1 | -1): void {
  const atmo = useWorkspaceStore.getState().atmosphere;
  const tracks = activePlaylistTracks(atmo);
  if (tracks.length === 0) return;
  let next: number;
  if (atmo.shuffle && tracks.length > 1) {
    let idx = atmo.playlistIndex;
    while (idx === atmo.playlistIndex) {
      idx = Math.floor(Math.random() * tracks.length);
    }
    next = idx;
  } else {
    next = (atmo.playlistIndex + dir + tracks.length) % tracks.length;
  }
  persistAtmosphere({
    ...atmo,
    playlistIndex: next,
    path: tracks[next],
  });
}

/** Next index for auto-advance (respects shuffle). */
export function advanceAtmospherePlaylist(): void {
  const atmo = useWorkspaceStore.getState().atmosphere;
  const tracks = activePlaylistTracks(atmo);
  if (tracks.length === 0) return;
  const next = nextIndex(tracks, atmo.playlistIndex, atmo.shuffle);
  if (next === atmo.playlistIndex) return; // single-track: caller restarts
  persistAtmosphere({
    ...atmo,
    playlistIndex: next,
    path: tracks[next],
  });
}

/** Toggle play/pause on the live element (no settings write). */
export function toggleAtmospherePlayback(): boolean {
  const el = atmosphereVideoRef.current;
  if (!el) return false;
  if (el.paused) {
    void el.play().catch(() => {});
    return true;
  }
  el.pause();
  return false;
}

/** Restart the current track from the top (single-track wrap-around). */
export function restartAtmosphereVideo(): void {
  const el = atmosphereVideoRef.current;
  if (!el) return;
  el.currentTime = 0;
  void el.play().catch(() => {});
}
