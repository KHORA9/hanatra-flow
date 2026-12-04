import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Play, Pause, SkipBack, SkipForward, Shuffle, Repeat } from "lucide-react";
import { useWorkspaceStore } from "@/stores/workspace-store";
import {
  activePlaylistTracks,
  atmosphereVideoActive,
  currentAtmospherePath,
} from "@/lib/workspace-atmosphere";
import {
  atmosphereVideoRef,
  stepAtmospherePlaylist,
  toggleAtmospherePlayback,
} from "@/lib/atmosphere-player";
import { getMotionPresets, prefersReducedMotion } from "@/lib/motion";
import { api } from "@/lib/api";
import {
  WORKSPACE_ATMOSPHERE_KEY,
  serializeAtmospherePrefs,
} from "@/lib/workspace-atmosphere";

const HIDE_DELAY_MS = 2500;
const SHOW_EDGE_PX = 64;

/** Basename of a path — for the small track label. */
function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/**
 * Auto-hide floating transport for the atmosphere playlist. Rendered only when
 * a video is active (positioned by the bottom dock in App); fades in when the pointer nears the bottom edge and out
 * after HIDE_DELAY_MS of idle. Play/pause + prev/next + shuffle, no settings menu.
 */
export function VideoControls() {
  const atmosphere = useWorkspaceStore((s) => s.atmosphere);
  const setAtmosphere = useWorkspaceStore((s) => s.setAtmosphere);
  const chrome = getMotionPresets(prefersReducedMotion()).chrome;

  const active = atmosphereVideoActive(atmosphere);
  const current = currentAtmospherePath(atmosphere);
  const [visible, setVisible] = useState(false);
  const [tick, setTick] = useState(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredRef = useRef(false);

  // Transient visibility: show near the bottom edge, hide after idle.
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const onMove = (e: MouseEvent) => {
      if (e.clientY >= window.innerHeight - SHOW_EDGE_PX || hoveredRef.current) {
        setVisible(true);
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => {
          if (!hoveredRef.current) setVisible(false);
        }, HIDE_DELAY_MS);
      }
    };
    window.addEventListener("mousemove", onMove);
    return () => {
      window.removeEventListener("mousemove", onMove);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [active]);

  // Re-read the live element's paused state on every control interaction so
  // the play/pause icon tracks real playback (the store doesn't change on
  // play/pause, so a render is forced here).
  const isPlaying = !atmosphereVideoRef.current?.paused;
  const bump = () => setTick((t) => t + 1);
  void tick;

  const persistShuffle = (shuffle: boolean) => {
    const next = { ...atmosphere, shuffle };
    setAtmosphere(next);
    api
      .saveSetting(WORKSPACE_ATMOSPHERE_KEY, serializeAtmospherePrefs(next))
      .catch((err) => console.warn("[flow] atmosphere save failed", err));
  };

  const persistLoop = (loop: boolean) => {
    const next = { ...atmosphere, loop };
    setAtmosphere(next);
    api
      .saveSetting(WORKSPACE_ATMOSPHERE_KEY, serializeAtmospherePrefs(next))
      .catch((err) => console.warn("[flow] atmosphere save failed", err));
  };

  if (!active || !current) return null;

  return (
    <motion.div
      initial={chrome.initial}
      animate={{ ...chrome.animate, opacity: visible ? 1 : 0 }}
      exit={chrome.exit}
      transition={chrome.transition}
      className="pointer-events-none z-[25] flex min-w-0 items-center gap-1 rounded-full bg-black/50 px-2 py-1 font-mono text-[10px] text-[var(--fg-muted)] backdrop-blur-sm"
      onMouseEnter={() => {
        hoveredRef.current = true;
        setVisible(true);
        if (hideTimer.current) clearTimeout(hideTimer.current);
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => setVisible(false), HIDE_DELAY_MS);
      }}
    >
      <span className="pointer-events-auto max-w-[180px] truncate px-1" title={current}>
        {basename(current)}
      </span>
      <span className="pointer-events-auto opacity-60">
        {Math.min(atmosphere.playlistIndex + 1, activePlaylistTracks(atmosphere).length)}/
        {activePlaylistTracks(atmosphere).length}
      </span>
      <button
        type="button"
        onClick={() => persistShuffle(!atmosphere.shuffle)}
        title={atmosphere.shuffle ? "Shuffle on" : "Shuffle off"}
        className={`pointer-events-auto rounded-full p-1 transition-colors ${
          atmosphere.shuffle
            ? "text-peach-400/90"
            : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
        }`}
      >
        <Shuffle size={12} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        onClick={() => persistLoop(!atmosphere.loop)}
        title={atmosphere.loop ? "Loop current video on" : "Auto-advance (loop off)"}
        className={`pointer-events-auto rounded-full p-1 transition-colors ${
          atmosphere.loop
            ? "text-peach-400/90"
            : "text-[var(--fg-faint)] hover:text-[var(--fg-muted)]"
        }`}
      >
        <Repeat size={12} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        onClick={() => { stepAtmospherePlaylist(-1); bump(); }}
        title="Previous track"
        className="pointer-events-auto rounded-full p-1 text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
      >
        <SkipBack size={12} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        onClick={() => { toggleAtmospherePlayback(); bump(); }}
        title={isPlaying ? "Pause" : "Play"}
        className="pointer-events-auto rounded-full p-1 text-peach-400/80 transition-colors hover:text-peach-300"
      >
        {isPlaying ? <Pause size={12} strokeWidth={1.75} /> : <Play size={12} strokeWidth={1.75} />}
      </button>
      <button
        type="button"
        onClick={() => { stepAtmospherePlaylist(1); bump(); }}
        title="Next track"
        className="pointer-events-auto rounded-full p-1 text-[var(--fg-faint)] transition-colors hover:text-[var(--fg-muted)]"
      >
        <SkipForward size={12} strokeWidth={1.75} />
      </button>
    </motion.div>
  );
}
