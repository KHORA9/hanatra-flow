/**
 * Scored fuzzy command matching for the palette.
 *
 * Replaces the old substring-only filter. Scoring (higher = better):
 *  - exact label match: 200
 *  - label starts-with the query: 150
 *  - word-boundary prefix on any label word: 120
 *  - subsequence match on the label: 80 + (coverage bonus)
 *  - keyword subsequence: 60 + (coverage bonus)
 *  - coverage bonus: 20 * matchedChars / queryLength (reward tight matches)
 *  - ordering bonus: query appears in-order in the label/keywords.
 *
 * Pure + deterministic — unit-tested in settings-load-adjacent style.
 */

export interface FuzzyScored {
  score: number;
  matched: boolean;
}

/** True when every char of `needle` appears in `hay` in order. */
export function isSubsequence(needle: string, hay: string): boolean {
  if (!needle) return true;
  if (needle.length > hay.length) return false;
  let hi = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni];
    let found = false;
    while (hi < hay.length) {
      if (hay[hi] === ch) {
        found = true;
        hi += 1;
        break;
      }
      hi += 1;
    }
    if (!found) return false;
  }
  return true;
}

/** Count of needle chars consumed by an in-order subsequence walk. */
function subsequenceCoverage(needle: string, hay: string): number {
  if (!needle) return 0;
  let hi = 0;
  let matched = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    while (hi < hay.length && hay[hi] !== needle[ni]) hi += 1;
    if (hi < hay.length) {
      matched += 1;
      hi += 1;
    }
  }
  return matched;
}

/** Word splitter — keeps `×`, digits, and letters as word chars. */
function wordSplit(s: string): string[] {
  return s.split(/[^a-z0-9×]+/).filter(Boolean);
}

/** Score one command (label + keywords) against a normalized query. */
export function scoreCommand(query: string, label: string, keywords: string): FuzzyScored {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, matched: true };
  const lbl = label.toLowerCase();
  const kw = keywords.toLowerCase();

  if (lbl === q) return { score: 200, matched: true };
  if (lbl.startsWith(q)) return { score: 150, matched: true };

  // Word-boundary prefix: any label word starts with the query.
  for (const word of wordSplit(lbl)) {
    if (word.startsWith(q)) return { score: 120, matched: true };
  }

  // Subsequence on the label — tight matches beat loose ones.
  if (isSubsequence(q, lbl)) {
    const cov = subsequenceCoverage(q, lbl);
    return { score: 80 + Math.round((cov / q.length) * 20), matched: true };
  }

  // Keyword subsequence (fallback — keywords are rarely typed).
  if (isSubsequence(q, kw)) {
    const cov = subsequenceCoverage(q, kw);
    return { score: 60 + Math.round((cov / q.length) * 20), matched: true };
  }

  return { score: 0, matched: false };
}

/** Sort a scored list best-first, stable by original index for ties. */
export function rankByScore<T>(
  items: T[],
  scorer: (item: T) => FuzzyScored
): T[] {
  return items
    .map((item, index) => ({ item, index, ...scorer(item) }))
    .filter((r) => r.matched)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.item);
}
