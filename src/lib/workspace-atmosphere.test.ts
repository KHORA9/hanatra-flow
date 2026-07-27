import { describe, it, expect } from "vitest";
import {
  ATMOSPHERE_OPACITY_DEFAULT,
  ATMOSPHERE_OPACITY_MAX,
  ATMOSPHERE_OPACITY_MIN,
  ATMOSPHERE_PANEL_GLASS,
  ATMOSPHERE_VOLUME_DEFAULT,
  atmosphereVideoActive,
  cinemaVeilDucksEmbed,
  defaultAtmospherePrefs,
  parseAlwaysOnTop,
  parseAtmospherePrefs,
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
      opacity: ATMOSPHERE_OPACITY_DEFAULT,
      volume: ATMOSPHERE_VOLUME_DEFAULT,
      muted: false,
      veilEmbeds: true,
    };
    expect(parseAtmospherePrefs(serializeAtmospherePrefs(prefs))).toEqual(prefs);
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
