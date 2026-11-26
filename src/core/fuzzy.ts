/**
 * Approximate substring search ("fitting" alignment, Sellers' algorithm):
 * find the substring of `text[from:to]` with the smallest Levenshtein
 * distance to `pattern`.
 */

export interface FuzzyMatch {
  start: number;
  end: number;
  distance: number;
}

/**
 * If `anchored`, the substring must start at `from`.
 *
 * For each end position, the minimal edit distance of `pattern` against a
 * substring of `text` ending there. Returns the best end (closest to
 * `expectedEnd` among ties).
 */
function bestEnd(
  pattern: string,
  text: string,
  from: number,
  to: number,
  expectedEnd?: number,
  anchored = false,
): { end: number; distance: number } {
  const m = pattern.length;
  let prev = new Uint32Array(m + 1);
  let cur = new Uint32Array(m + 1);
  for (let i = 0; i <= m; i++) prev[i] = i;
  let best = prev[m];
  let bestEnd = from;
  for (let j = from; j < to; j++) {
    const tc = text.charCodeAt(j);
    cur[0] = anchored ? j + 1 - from : 0;
    for (let i = 1; i <= m; i++) {
      const sub = prev[i - 1] + (pattern.charCodeAt(i - 1) === tc ? 0 : 1);
      const del = prev[i] + 1;
      const ins = cur[i - 1] + 1;
      cur[i] = sub < del ? (sub < ins ? sub : ins) : del < ins ? del : ins;
    }
    const d = cur[m];
    const end = j + 1;
    if (
      d < best ||
      (d === best &&
        expectedEnd !== undefined &&
        Math.abs(end - expectedEnd) < Math.abs(bestEnd - expectedEnd))
    ) {
      best = d;
      bestEnd = end;
    }
    [prev, cur] = [cur, prev];
  }
  return { end: bestEnd, distance: best };
}

function reverse(s: string) {
  let r = "";
  for (let i = s.length - 1; i >= 0; i--) r += s[i];
  return r;
}

export function fuzzySearch(
  pattern: string,
  text: string,
  from = 0,
  to = text.length,
  expectedStart?: number,
): FuzzyMatch | null {
  from = Math.max(0, from);
  to = Math.min(text.length, to);
  if (!pattern.length || to <= from) return null;
  const expectedEnd =
    expectedStart !== undefined ? expectedStart + pattern.length : undefined;
  const { end, distance } = bestEnd(pattern, text, from, to, expectedEnd);
  // Search the start by aligning the reversed strings, ending at `end`
  const span = Math.min(end - from, pattern.length + distance + 1);
  const window = reverse(text.slice(end - span, end));
  const r = bestEnd(reverse(pattern), window, 0, window.length, span, true);
  const start = end - r.end;
  return { start, end, distance: r.distance };
}

/** Levenshtein distance (two rows) */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ac = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const sub = prev[j - 1] + (ac === b.charCodeAt(j - 1) ? 0 : 1);
      cur[j] = Math.min(sub, prev[j] + 1, cur[j - 1] + 1);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Similarity in [0, 1] */
export function similarity(a: string, b: string): number {
  const n = Math.max(a.length, b.length);
  return n ? 1 - editDistance(a, b) / n : 1;
}
