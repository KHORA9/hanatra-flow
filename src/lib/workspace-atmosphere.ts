/**
 * Local MP4 atmosphere prefs — settings kv `workspace-atmosphere`.
 * @see docs/superpowers/specs/2026-07-22-hanatra-flow-overlay-atmosphere-design.md
 */

export const WORKSPACE_ATMOSPHERE_KEY = "workspace-atmosphere";
export const WORKSPACE_ALWAYS_ON_TOP_KEY = "workspace-always-on-top";

export const ATMOSPHERE_OPACITY_MIN = 0.25;
export const ATMOSPHERE_OPACITY_MAX = 0.85;
export const ATMOSPHERE_OPACITY_DEFAULT = 0.55;
export const ATMOSPHERE_VOLUME_DEFAULT = 0.35;

/** Panel shell alpha when atmosphere video is active (from 0.88). */
export const ATMOSPHERE_PANEL_GLASS = 0.58;

export interface AtmospherePrefs {
  enabled: boolean;
  path: string | null;
  /** Video/scrim mix weight — higher = stronger video presence under panels. */
  opacity: number;
  volume: number;
  muted: boolean;
  veilEmbeds: boolean;
}

export function defaultAtmospherePrefs(): AtmospherePrefs {
  return {
    enabled: false,
    path: null,
    opacity: ATMOSPHERE_OPACITY_DEFAULT,
    volume: ATMOSPHERE_VOLUME_DEFAULT,
    muted: false,
    veilEmbeds: true,
  };
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** True when a video path is enabled and ready to paint. */
export function atmosphereVideoActive(prefs: AtmospherePrefs): boolean {
  return prefs.enabled && typeof prefs.path === "string" && prefs.path.length > 0;
}

/**
 * Settings kv → prefs. Missing/corrupt → defaults.
 * Accepts partial objects; clamps opacity/volume.
 */
export function parseAtmospherePrefs(raw: string | null | undefined): AtmospherePrefs {
  const defaults = defaultAtmospherePrefs();
  if (raw == null || raw.trim() === "") return defaults;
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return defaults;
    const obj = data as Record<string, unknown>;
    const path =
      typeof obj.path === "string" && obj.path.length > 0 ? obj.path : null;
    const opacity =
      typeof obj.opacity === "number"
        ? clamp(obj.opacity, ATMOSPHERE_OPACITY_MIN, ATMOSPHERE_OPACITY_MAX)
        : defaults.opacity;
    const volume =
      typeof obj.volume === "number" ? clamp(obj.volume, 0, 1) : defaults.volume;
    return {
      enabled: obj.enabled === true,
      path,
      opacity,
      volume,
      muted: obj.muted === true,
      veilEmbeds: obj.veilEmbeds === false ? false : true,
    };
  } catch {
    return defaults;
  }
}

export function serializeAtmospherePrefs(prefs: AtmospherePrefs): string {
  const opacity = clamp(prefs.opacity, ATMOSPHERE_OPACITY_MIN, ATMOSPHERE_OPACITY_MAX);
  const volume = clamp(prefs.volume, 0, 1);
  const path =
    typeof prefs.path === "string" && prefs.path.length > 0 ? prefs.path : null;
  return JSON.stringify({
    enabled: !!prefs.enabled,
    path,
    opacity,
    volume,
    muted: !!prefs.muted,
    veilEmbeds: prefs.veilEmbeds !== false,
  });
}

/** True when atmosphere should force-collapse an inactive web embed. */
export function cinemaVeilDucksEmbed(prefs: AtmospherePrefs, isActive: boolean): boolean {
  return atmosphereVideoActive(prefs) && prefs.veilEmbeds !== false && !isActive;
}

/**
 * See-through duck hole: HWND collapsed + transparent content so AtmosphereLayer
 * shows through (same language as Deck/Settings). No per-panel video/canvas paint.
 */
export function shouldPaintEmbedVeil(
  prefs: AtmospherePrefs,
  minimized: boolean,
  surface: boolean
): boolean {
  return atmosphereVideoActive(prefs) && prefs.veilEmbeds !== false && !minimized && !surface;
}

/** Missing/corrupt → false (default off). Same idiom as edge-snap. */
export function parseAlwaysOnTop(raw: string | null | undefined): boolean {
  if (raw == null || raw.trim() === "") return false;
  const v = raw.trim().toLowerCase();
  if (v === "0" || v === "false" || v === "off" || v === "no") return false;
  if (v === "1" || v === "true" || v === "on" || v === "yes") return true;
  return false;
}

export function serializeAlwaysOnTop(on: boolean): string {
  return on ? "1" : "0";
}
