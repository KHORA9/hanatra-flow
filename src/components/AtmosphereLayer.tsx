import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  activePlaylistTracks,
  atmosphereVideoActive,
  currentAtmospherePath,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";
import {
  atmosphereVideoRef,
  advanceAtmospherePlaylist,
  restartAtmosphereVideo,
} from "@/lib/atmosphere-player";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Full-bleed looping MP4 under chrome/panels. pointer-events-none so panels stay interactive.
 * Scrim keeps work readable; opacity prefs tune video vs scrim mix.
 * Single decoder — ducked web panels go transparent (no per-panel canvas/video).
 * Plays the playlist at `prefs.playlistIndex`; auto-advances on `ended`/`error`.
 */
export function AtmosphereLayer({ prefs }: { prefs: AtmospherePrefs }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = atmosphereVideoActive(prefs);
  const current = currentAtmospherePath(prefs);
  // The asset protocol scope is narrow by default; each playlist file must be
  // granted per session, so wait for the current file's grant before painting.
  const [grantedPath, setGrantedPath] = useState<string | null>(null);

  // Grant every playlist file once per session; gate the <video> on the
  // current file's grant so skipping to a new track never paints a black frame.
  useEffect(() => {
    if (!IS_TAURI) {
      setGrantedPath(current || null);
      return;
    }
    if (!active || !current) return;
    let cancelled = false;
    const tracks = activePlaylistTracks(prefs);
    const paths = tracks.length > 0 ? tracks : [current];
    Promise.all(
      paths.map((path) =>
        invoke("cmd_allow_media_file", { path }).catch((err) => {
          console.warn("[flow] atmosphere media not permitted", path, err);
        })
      )
    ).then(() => {
      if (!cancelled) setGrantedPath(current);
    });
    return () => {
      cancelled = true;
    };
  }, [active, current, prefs.playlist, prefs.playlists]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !active || !current) return;
    el.volume = prefs.volume;
    el.muted = prefs.muted;
    const play = () => {
      void el.play().catch(() => {
        // Autoplay-with-sound may block until a user gesture (file pick usually counts).
      });
    };
    const onVis = () => {
      if (document.hidden) el.pause();
      else play();
    };
    play();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // grantedPath gates the <video> mount, so the element only exists once granted.
  }, [active, current, prefs.volume, prefs.muted, grantedPath]);

  if (!active || !current) return null;
  if (grantedPath !== current) return null;

  let src = current;
  try {
    if (IS_TAURI) src = convertFileSrc(current);
  } catch {
    src = current;
  }

  // Scrim strength inverse to preference opacity (higher opacity → more video, less dark).
  const scrimAlpha = Math.max(0.15, Math.min(0.75, 1 - prefs.opacity * 0.85));

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: 0 }}
      aria-hidden
    >
      <video
        ref={(el) => {
          videoRef.current = el;
          // Late-mounting element (grant-gated) — keep the shared player ref
          // in sync every time the <video> actually mounts/unmounts so the
          // floating play/pause controls always see the live element.
          atmosphereVideoRef.current = el;
        }}
        className="absolute inset-0 h-full w-full object-cover"
        src={src}
        playsInline
        autoPlay
        loop={prefs.loop}
        muted={prefs.muted}
        onEnded={() => {
          // `ended` only fires when loop is off — advance to the next track.
          // Single-track playlists wrap back to the top.
          const el = videoRef.current;
          const hadMore = activePlaylistTracks(prefs).length > 1;
          advanceAtmospherePlaylist();
          if (!hadMore) restartAtmosphereVideo();
          void el?.play().catch(() => {});
        }}
        onError={() => {
          // Corrupt/unreadable track — skip ahead so playback doesn't stall.
          advanceAtmospherePlaylist();
        }}
      />
      <div
        className="absolute inset-0"
        style={{ background: `rgba(17, 17, 24, ${scrimAlpha})` }}
      />
    </div>
  );
}
