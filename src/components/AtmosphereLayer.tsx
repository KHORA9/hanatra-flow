import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  atmosphereVideoActive,
  type AtmospherePrefs,
} from "@/lib/workspace-atmosphere";

const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Full-bleed looping MP4 under chrome/panels. pointer-events-none so panels stay interactive.
 * Scrim keeps work readable; opacity prefs tune video vs scrim mix.
 * Single decoder — ducked web panels go transparent (no per-panel canvas/video).
 */
export function AtmosphereLayer({ prefs }: { prefs: AtmospherePrefs }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = atmosphereVideoActive(prefs);
  // The asset protocol scope is narrow by default; the operator's chosen file is
  // granted per session, so wait for the grant before pointing <video> at it.
  const [grantedPath, setGrantedPath] = useState<string | null>(null);

  useEffect(() => {
    if (!IS_TAURI) {
      setGrantedPath(prefs.path || null);
      return;
    }
    if (!active || !prefs.path) return;
    let cancelled = false;
    const path = prefs.path;
    void invoke("cmd_allow_media_file", { path })
      .then(() => {
        if (!cancelled) setGrantedPath(path);
      })
      .catch((err) => {
        console.warn("[flow] atmosphere media not permitted", path, err);
        if (!cancelled) setGrantedPath(null);
      });
    return () => {
      cancelled = true;
    };
  }, [active, prefs.path]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !active || !prefs.path) return;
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
  }, [active, prefs.path, prefs.volume, prefs.muted, grantedPath]);

  if (!active || !prefs.path) return null;
  if (grantedPath !== prefs.path) return null;

  let src = prefs.path;
  try {
    if (IS_TAURI) src = convertFileSrc(prefs.path);
  } catch {
    src = prefs.path;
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
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover"
        src={src}
        loop
        playsInline
        autoPlay
        muted={prefs.muted}
      />
      <div
        className="absolute inset-0"
        style={{ background: `rgba(17, 17, 24, ${scrimAlpha})` }}
      />
    </div>
  );
}
