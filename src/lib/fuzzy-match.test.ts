import { describe, it, expect } from "vitest";
import { isSubsequence, scoreCommand, rankByScore } from "./fuzzy-match";

describe("isSubsequence", () => {
  it("matches in-order chars", () => {
    expect(isSubsequence("abc", "aXbYc")).toBe(true);
    expect(isSubsequence("abc", "abc")).toBe(true);
    expect(isSubsequence("", "anything")).toBe(true);
  });
  it("rejects out-of-order or missing", () => {
    expect(isSubsequence("abc", "acb")).toBe(false);
    expect(isSubsequence("abc", "ab")).toBe(false);
    expect(isSubsequence("zz", "abc")).toBe(false);
  });
});

describe("scoreCommand", () => {
  it("ranks exact > prefix > word-prefix > subsequence > keyword", () => {
    const label = "Tile 2×2";
    const keywords = "tile 2x2 cascade layout arrange stack quadrants";
    expect(scoreCommand("tile 2×2", label, keywords).score).toBe(200); // exact
    expect(scoreCommand("tile", label, keywords).score).toBe(150); // starts-with
    expect(scoreCommand("2×2", label, keywords).score).toBe(120); // word prefix
    expect(scoreCommand("tle", label, keywords).score).toBeGreaterThanOrEqual(80); // subseq
    expect(scoreCommand("qudrants", label, keywords).score).toBeGreaterThanOrEqual(60); // kw
  });

  it("rejects non-matches", () => {
    expect(scoreCommand("zzz", "Tile 2×2", "tile layout").matched).toBe(false);
    expect(scoreCommand("q", "", "").matched).toBe(false);
  });

  it("prefers tighter subsequence matches", () => {
    const loose = scoreCommand("tl", "Tile 2×2", "");
    const tight = scoreCommand("tile", "Tile 2×2", "");
    expect(tight.score).toBeGreaterThan(loose.score);
  });
});

describe("rankByScore", () => {
  it("orders best-first, stable on ties", () => {
    const items = ["deep", "tile", "Tile panels 2-up"];
    const ranked = rankByScore(items, (label) => scoreCommand("tile", label, ""));
    expect(ranked[0]).toBe("tile"); // exact
    expect(ranked[1]).toBe("Tile panels 2-up"); // starts-with beats no-match
    expect(ranked).not.toContain("deep");
  });

  it("preserves original order for equal scores", () => {
    const items = ["alpha", "beta", "gamma"];
    const ranked = rankByScore(items, (label) => scoreCommand("a", label, ""));
    expect(ranked[0]).toBe("alpha");
    expect(ranked[1]).toBe("beta"); // "a" starts-with both, tie -> original order
    expect(ranked[2]).toBe("gamma");
  });
});
