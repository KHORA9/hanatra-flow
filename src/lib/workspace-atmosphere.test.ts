import { describe, it, expect } from "vitest";
import {
  ATMOSPHERE_OPACITY_DEFAULT,
  ATMOSPHERE_OPACITY_MAX,
  ATMOSPHERE_OPACITY_MIN,
  ATMOSPHERE_PANEL_GLASS,
  ATMOSPHERE_VOLUME_DEFAULT,
  addToAtmospherePlaylist,
  atmosphereVideoActive,
  cinemaVeilDucksEmbed,
  currentAtmospherePath,
  defaultAtmospherePrefs,
  parseAlwaysOnTop,
  parseAtmospherePrefs,
  selectAtmospherePlaylist,
  serializeAlwaysOnTop,
  serializeAtmospherePrefs,
  shouldPaintEmbedVeil,
} from "./workspace-atmosphere";

describe("workspace-atmosphere", () => {
  it("parseAtmospherePrefs defaults missing/corrupt", () => {
    expect(parseAtmospherePrefs(null)).toEqual(defaultAtmospherePrefs());
    expect(parseAtmospherePrefs("")).toEqual(defaultAtmospherePrefs());
    expect(parseAtmospherePrefs("{")).toEqual(defaultAtmospherePrefs());
    expect(parseAtmospherePrefs("[]")).toEqual(defaultAtmospherePrefs());
  });

  it("parseAtmospherePrefs clamps and accepts path", () => {
    const raw = JSON.stringify({
      enabled: true,
      path: "D:\\\\videos\\\\rain.mp4",
      opacity: 0.99,
      volume: 2,
      muted: true,
    });
    const prefs = parseAtmospherePrefs(raw);
    expect(prefs.enabled).toBe(true);
    expect(prefs.path).toBe("D:\\\\videos\\\\rain.mp4");
    expect(prefs.opacity).toBe(ATMOSPHERE_OPACITY_MAX);
    expect(prefs.volume).toBe(1);
    expect(prefs.muted).toBe(true);
  });

  it("parseAtmospherePrefs clamps opacity floor", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({ enabled: false, opacity: 0.01, volume: -1 })
    );
    expect(prefs.opacity).toBe(ATMOSPHERE_OPACITY_MIN);
    expect(prefs.volume).toBe(0);
  });

  it("serializeAtmospherePrefs round-trips", () => {
    const prefs = {
      enabled: true,
      path: "C:/a.mp4",
      playlist: ["C:/a.mp4", "C:/b.mp4"],
      playlistIndex: 1,
      playlistName: "mixed",
      playlists: { mixed: ["C:/a.mp4", "C:/b.mp4"] },
      shuffle: true,
      loop: false,
      opacity: ATMOSPHERE_OPACITY_DEFAULT,
      volume: ATMOSPHERE_VOLUME_DEFAULT,
      muted: false,
      veilEmbeds: true,
    };
    expect(parseAtmospherePrefs(serializeAtmospherePrefs(prefs))).toEqual(prefs);
  });

  it("named playlists: addToAtmospherePlaylist creates + selects + dedupes", () => {
    const base = defaultAtmospherePrefs();
    const added = addToAtmospherePlaylist(base, "docs", ["/v/a.mp4", "/v/b.mp4"]);
    expect(added.playlists.docs).toEqual(["/v/a.mp4", "/v/b.mp4"]);
    expect(added.playlistName).toBe("docs");
    expect(added.playlist).toEqual(["/v/a.mp4", "/v/b.mp4"]);
    expect(added.playlistIndex).toBe(0);

    const added2 = addToAtmospherePlaylist(added, "docs", ["/v/a.mp4", "/v/c.mp4"]);
    expect(added2.playlists.docs).toEqual(["/v/a.mp4", "/v/b.mp4", "/v/c.mp4"]);
    expect(added2.playlistIndex).toBe(2); // points at first new file
  });

  it("named playlists: selectAtmospherePlaylist switches and preserves lists", () => {
    const base = defaultAtmospherePrefs();
    const withA = addToAtmospherePlaylist(base, "A", ["/a.mp4"]);
    const withBoth = addToAtmospherePlaylist(withA, "B", ["/b1.mp4", "/b2.mp4"]);
    const back = selectAtmospherePlaylist(withBoth, "A");
    expect(back.playlistName).toBe("A");
    expect(back.playlist).toEqual(["/a.mp4"]);
    expect(back.playlistIndex).toBe(0);
    // B still intact in the map
    expect(back.playlists.B).toEqual(["/b1.mp4", "/b2.mp4"]);
    expect(currentAtmospherePath(back)).toBe("/a.mp4");
  });

  it("named playlists: currentAtmospherePath uses the active named playlist", () => {
    const base = defaultAtmospherePrefs();
    const withA = addToAtmospherePlaylist(base, "A", ["/a1.mp4", "/a2.mp4"]);
    const next = { ...withA, playlistIndex: 1 };
    expect(currentAtmospherePath(next)).toBe("/a2.mp4");
    // Switching away + back restores the active list
    const withB = addToAtmospherePlaylist(withA, "B", ["/b.mp4"]);
    expect(currentAtmospherePath(withB)).toBe("/b.mp4");
    expect(currentAtmospherePath(selectAtmospherePlaylist(withB, "A"))).toBe("/a1.mp4");
  });

  it("loop defaults true (legacy looping behavior)", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({ enabled: true, path: "a.mp4", opacity: 0.5, volume: 0.3, muted: false })
    );
    expect(prefs.loop).toBe(true);
  });

  it("defaults veilEmbeds true and glass is 0.58", () => {
    expect(defaultAtmospherePrefs().veilEmbeds).toBe(true);
    expect(ATMOSPHERE_PANEL_GLASS).toBe(0.58);
  });

  it("parseAtmospherePrefs missing veilEmbeds → true", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({ enabled: true, path: "a.mp4", opacity: 0.5, volume: 0.3, muted: false })
    );
    expect(prefs.veilEmbeds).toBe(true);
  });

  it("parseAtmospherePrefs migrates legacy single path into playlist", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({ enabled: true, path: "a.mp4", opacity: 0.5, volume: 0.3, muted: false })
    );
    expect(prefs.playlist).toEqual(["a.mp4"]);
    expect(prefs.playlistIndex).toBe(0);
    expect(prefs.shuffle).toBe(false);
    expect(currentAtmospherePath(prefs)).toBe("a.mp4");
  });

  it("parseAtmospherePrefs clamps playlistIndex into range", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({
        enabled: true,
        path: "a.mp4",
        playlist: ["a.mp4", "b.mp4"],
        playlistIndex: 99,
        opacity: 0.5,
        volume: 0.3,
        muted: false,
      })
    );
    expect(prefs.playlistIndex).toBe(1);
  });

  it("parseAtmospherePrefs filters invalid playlist entries", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({
        enabled: true,
        path: "a.mp4",
        playlist: ["a.mp4", "", 42, "b.mp4"],
        playlistIndex: 0,
        opacity: 0.5,
        volume: 0.3,
        muted: false,
      })
    );
    expect(prefs.playlist).toEqual(["a.mp4", "b.mp4"]);
  });

  it("parseAtmospherePrefs respects veilEmbeds false", () => {
    const prefs = parseAtmospherePrefs(
      JSON.stringify({ enabled: true, path: "a.mp4", opacity: 0.5, volume: 0.3, muted: false, veilEmbeds: false })
    );
    expect(prefs.veilEmbeds).toBe(false);
  });

  it("serializeAtmospherePrefs includes veilEmbeds", () => {
    const prefs = { ...defaultAtmospherePrefs(), enabled: true, path: "x.mp4", veilEmbeds: false };
    expect(parseAtmospherePrefs(serializeAtmospherePrefs(prefs)).veilEmbeds).toBe(false);
  });

  it("cinemaVeilDucksEmbed / shouldPaintEmbedVeil matrix (see-through duck)", () => {
    const off = defaultAtmospherePrefs();
    const on = { ...defaultAtmospherePrefs(), enabled: true, path: "v.mp4", veilEmbeds: true };
    const onNoVeil = { ...on, veilEmbeds: false };

    expect(cinemaVeilDucksEmbed(off, false)).toBe(false);
    expect(cinemaVeilDucksEmbed(onNoVeil, false)).toBe(false);
    expect(cinemaVeilDucksEmbed(on, true)).toBe(false);
    expect(cinemaVeilDucksEmbed(on, false)).toBe(true);

    expect(shouldPaintEmbedVeil(on, true, false)).toBe(false); // minimized
    expect(shouldPaintEmbedVeil(on, false, true)).toBe(false); // surface live
    expect(shouldPaintEmbedVeil(on, false, false)).toBe(true); // ducked hole
    expect(shouldPaintEmbedVeil(off, false, false)).toBe(false);
    expect(shouldPaintEmbedVeil(onNoVeil, false, false)).toBe(false);
  });

  it("atmosphereVideoActive requires enabled + path", () => {
    expect(atmosphereVideoActive(defaultAtmospherePrefs())).toBe(false);
    expect(
      atmosphereVideoActive({ ...defaultAtmospherePrefs(), enabled: true })
    ).toBe(false);
    expect(
      atmosphereVideoActive({
        ...defaultAtmospherePrefs(),
        enabled: true,
        path: "x.mp4",
      })
    ).toBe(true);
  });

  it("currentAtmospherePath prefers playlist over path and handles empty", () => {
    expect(currentAtmospherePath(defaultAtmospherePrefs())).toBeNull();
    expect(
      currentAtmospherePath({ ...defaultAtmospherePrefs(), path: "a.mp4" })
    ).toBe("a.mp4");
    expect(
      currentAtmospherePath({
        ...defaultAtmospherePrefs(),
        path: "a.mp4",
        playlist: ["b.mp4", "c.mp4"],
        playlistIndex: 1,
      })
    ).toBe("c.mp4");
  });

  it("parseAlwaysOnTop defaults off", () => {
    expect(parseAlwaysOnTop(null)).toBe(false);
    expect(parseAlwaysOnTop("")).toBe(false);
    expect(parseAlwaysOnTop("1")).toBe(true);
    expect(parseAlwaysOnTop("true")).toBe(true);
    expect(parseAlwaysOnTop("0")).toBe(false);
    expect(serializeAlwaysOnTop(true)).toBe("1");
    expect(serializeAlwaysOnTop(false)).toBe("0");
  });
});
