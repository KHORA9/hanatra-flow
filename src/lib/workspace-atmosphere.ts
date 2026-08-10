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
  /** Primary/current path — kept for backward compat (single-file pick). */
  path: string | null;
  /**
   * Ordered playlist of the ACTIVE playlist. When `playlistName` is set, this
   * is the same array as `playlists[playlistName]` (kept for backward compat).
   */
  playlist: string[];
  /** 0-based index into the active `playlist`. */
  playlistIndex: number;
  /**
   * Name of the active named playlist, or "" for the legacy flat list.
   * Named playlists keep their full track list in `playlists`.
   */
  playlistName: string;
  /** Map of named playlist → ordered tracks (persisted; active list mirrors it). */
  playlists: Record<string, string[]>;
  shuffle: boolean;
  /** When true the current video loops in place; when false it auto-advances. */
  loop: boolean;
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
    playlist: [],
    playlistIndex: 0,
    playlistName: "",
    playlists: {},
    shuffle: false,
    loop: true,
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
  return prefs.enabled && typeof currentAtmospherePath(prefs) === "string";
}

/** Current file — the active playlist's track at `playlistIndex`, falling back to `path`. */
export function currentAtmospherePath(prefs: AtmospherePrefs): string | null {
  const p = activePlaylistTracks(prefs)[prefs.playlistIndex] ?? prefs.path ?? null;
  return typeof p === "string" && p.length > 0 ? p : null;
}

/** The active playlist's ordered tracks (named playlists → `playlists[name]`). */
export function activePlaylistTracks(prefs: AtmospherePrefs): string[] {
  if (prefs.playlistName && prefs.playlists?.[prefs.playlistName]) {
    return prefs.playlists[prefs.playlistName];
  }
  return Array.isArray(prefs.playlist) ? prefs.playlist : [];
}

/**
 * Named-playlist helper: the list of playlists (name → tracks) as a stable
 * ordered array, legacy flat list last (""). Preserves the active-list mirror.
 */
export function namedPlaylistEntries(
  prefs: AtmospherePrefs
): Array<{ name: string; paths: string[] }> {
  const entries: Array<{ name: string; paths: string[] }> = [];
  const map = prefs.playlists ?? {};
  for (const name of Object.keys(map)) {
    const paths = (map[name] ?? []).filter((p) => typeof p === "string" && p.length > 0);
    if (paths.length > 0) entries.push({ name, paths });
  }
  return entries;
}

/**
 * Switch the active playlist to `name` (a key in `prefs.playlists`).
 * Empty name → legacy flat list. Returns a new prefs object.
 */
export function selectAtmospherePlaylist(
  prefs: AtmospherePrefs,
  name: string
): AtmospherePrefs {
  if (name === "") {
    return { ...prefs, playlistName: "", playlistIndex: 0 };
  }
  const paths = prefs.playlists?.[name] ?? [];
  if (paths.length === 0) return prefs;
  return {
    ...prefs,
    playlistName: name,
    playlist: [...paths],
    playlistIndex: 0,
  };
}

/**
 * Append `paths` to the playlist named `name` (creating it if needed) and make
 * it active, pointing at the first newly added file. Returns a new prefs.
 */
export function addToAtmospherePlaylist(
  prefs: AtmospherePrefs,
  name: string,
  paths: string[]
): AtmospherePrefs {
  const clean = paths.filter((p) => typeof p === "string" && p.length > 0);
  if (clean.length === 0) return prefs;
  const existing = prefs.playlists?.[name] ?? [];
  const deduped = [...existing];
  for (const p of clean) {
    if (!deduped.includes(p)) deduped.push(p);
  }
  const playlists = { ...(prefs.playlists ?? {}), [name]: deduped };
  return {
    ...prefs,
    playlists,
    playlistName: name,
    playlist: [...deduped],
    playlistIndex: Math.max(0, existing.length),
  };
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
    // Playlist: normalize to a non-empty string array; migrate legacy `path`.
    const rawList = Array.isArray(obj.playlist) ? obj.playlist : [];
    const playlist = rawList
      .filter((p): p is string => typeof p === "string" && p.length > 0)
      .slice(0, 200);
    if (playlist.length === 0 && path) playlist.push(path);
    const rawIndex =
      typeof obj.playlistIndex === "number" ? Math.floor(obj.playlistIndex) : 0;
    const playlistIndex =
      playlist.length > 0
        ? clamp(rawIndex, 0, playlist.length - 1)
        : 0;
    // Named playlists: normalize the map; a named active playlist wins.
    const rawPlaylists =
      obj.playlists && typeof obj.playlists === "object" && !Array.isArray(obj.playlists)
        ? (obj.playlists as Record<string, unknown>)
        : {};
    const playlists: Record<string, string[]> = {};
    for (const name of Object.keys(rawPlaylists)) {
      if (!name) continue;
      const paths = (Array.isArray(rawPlaylists[name]) ? rawPlaylists[name] : [])
        .filter((p): p is string => typeof p === "string" && p.length > 0)
        .slice(0, 200);
      if (paths.length > 0) playlists[name] = paths;
    }
    // If the legacy flat list was a real list, fold it into a named playlist
    // so nothing is lost; empty name stays the legacy slot.
    const playlistName =
      typeof obj.playlistName === "string" ? obj.playlistName : "";
    const activeList = playlistName && playlists[playlistName] ? playlists[playlistName] : playlist;
    const effectiveName = playlistName && playlists[playlistName] ? playlistName : "";
    const opacity =
      typeof obj.opacity === "number"
        ? clamp(obj.opacity, ATMOSPHERE_OPACITY_MIN, ATMOSPHERE_OPACITY_MAX)
        : defaults.opacity;
    const volume =
      typeof obj.volume === "number" ? clamp(obj.volume, 0, 1) : defaults.volume;
    return {
      enabled: obj.enabled === true,
      path,
      playlist: [...activeList],
      playlistIndex,
      playlistName: effectiveName,
      playlists,
      shuffle: obj.shuffle === true,
      loop: obj.loop === false ? false : true,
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
  const playlist = Array.isArray(prefs.playlist)
    ? prefs.playlist.filter((p) => typeof p === "string" && p.length > 0).slice(0, 200)
    : [];
  const playlistIndex =
    playlist.length > 0
      ? clamp(
          typeof prefs.playlistIndex === "number" ? Math.floor(prefs.playlistIndex) : 0,
          0,
          playlist.length - 1
        )
      : 0;
  const playlists: Record<string, string[]> = {};
  const map = prefs.playlists ?? {};
  for (const name of Object.keys(map)) {
    if (!name) continue;
    const paths = (map[name] ?? [])
      .filter((p) => typeof p === "string" && p.length > 0)
      .slice(0, 200);
    if (paths.length > 0) playlists[name] = paths;
  }
  const playlistName =
    typeof prefs.playlistName === "string" && playlists[prefs.playlistName]
      ? prefs.playlistName
      : "";
  return JSON.stringify({
    enabled: !!prefs.enabled,
    path,
    playlist,
    playlistIndex,
    playlistName,
    playlists,
    shuffle: !!prefs.shuffle,
    loop: prefs.loop !== false,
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
