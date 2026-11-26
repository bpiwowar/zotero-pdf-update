/**
 * Locating a span of the old document's text in the new document.
 */
import { alignTokens } from "./diff.ts";
import { fuzzySearch, similarity } from "./fuzzy.ts";
import type { DocText } from "./text.ts";

export interface Located {
  /** [start, end) in the new normalized text */
  start: number;
  end: number;
  /** Similarity of the matched text with the original one */
  textSim: number;
  /** Similarity of the surrounding text */
  contextSim: number;
  /** Overall score in [0, 1] */
  score: number;
}

const CONTEXT = 48;
/** Patterns longer than this are matched by their head and tail */
const LONG = 240;
const PIECE = 96;
const MAX_EXACT_CANDIDATES = 200;

export class Aligner {
  readonly oldDoc: DocText;
  readonly newDoc: DocText;
  /** old word index → new word index (-1 if unaligned) */
  readonly wordMap: Int32Array;
  /** Sorted list of the old word indices that are aligned */
  private readonly aligned: Int32Array;

  constructor(oldDoc: DocText, newDoc: DocText) {
    this.oldDoc = oldDoc;
    this.newDoc = newDoc;
    this.wordMap = alignTokens(
      oldDoc.words.map((w) => w.text),
      newDoc.words.map((w) => w.text),
    );
    const aligned: number[] = [];
    this.wordMap.forEach((v, i) => {
      if (v >= 0) aligned.push(i);
    });
    this.aligned = Int32Array.from(aligned);
  }

  /** Fraction of old words that are aligned with the new document */
  get coverage() {
    return this.oldDoc.words.length
      ? this.aligned.length / this.oldDoc.words.length
      : 0;
  }

  /** Index of the first aligned old word ≥ wi (in `aligned`) */
  private lowerBound(wi: number) {
    let lo = 0;
    let hi = this.aligned.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.aligned[mid] < wi) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Old word index at or after a text offset */
  private oldWordAt(offset: number) {
    const { wordAt, words } = this.oldDoc;
    for (let k = offset; k < wordAt.length; k++) {
      if (wordAt[k] >= 0) return wordAt[k];
    }
    return words.length - 1;
  }

  /**
   * Projects an offset of the old text into the new text, by interpolating
   * between the closest aligned words. Falls back on the relative position.
   */
  project(offset: number): number {
    const { oldDoc, newDoc } = this;
    if (!this.aligned.length || !oldDoc.words.length) {
      return Math.round(oldDoc.relativePosition(offset) * newDoc.text.length);
    }
    const wi = this.oldWordAt(offset);
    const k = this.lowerBound(wi);
    const next = k < this.aligned.length ? this.aligned[k] : -1;
    const prev = k > 0 ? this.aligned[k - 1] : -1;
    if (next === wi) {
      return (
        newDoc.words[this.wordMap[wi]].start + (offset - oldDoc.words[wi].start)
      );
    }
    const at = (w: number) => ({
      o: oldDoc.words[w].start,
      n: newDoc.words[this.wordMap[w]].start,
    });
    if (prev >= 0 && next >= 0) {
      const a = at(prev);
      const b = at(next);
      const f = b.o > a.o ? (offset - a.o) / (b.o - a.o) : 0;
      return Math.round(a.n + f * (b.n - a.n));
    }
    const a = at(prev >= 0 ? prev : next);
    return Math.max(0, Math.min(newDoc.text.length, a.n + (offset - a.o)));
  }

  private contextSim(
    oStart: number,
    oEnd: number,
    nStart: number,
    nEnd: number,
  ) {
    const o = this.oldDoc.text;
    const n = this.newDoc.text;
    const before = similarity(
      o.slice(Math.max(0, oStart - CONTEXT), oStart),
      n.slice(Math.max(0, nStart - CONTEXT), nStart),
    );
    const after = similarity(
      o.slice(oEnd, oEnd + CONTEXT),
      n.slice(nEnd, nEnd + CONTEXT),
    );
    return (before + after) / 2;
  }

  private distancePenalty(found: number, expected: number) {
    return Math.min(0.25, Math.abs(found - expected) / 40000);
  }

  private score(textSim: number, contextSim: number, penalty: number) {
    return Math.max(0, 0.7 * textSim + 0.3 * contextSim - penalty);
  }

  /** Locates the old text range [start, end) in the new document */
  locate(start: number, end: number): Located | null {
    const pattern = this.oldDoc.text.slice(start, end);
    if (!pattern.trim().length) return null;
    const expected = this.project(start);
    const candidates: Located[] = [];
    const bounds = this.wordBounds(start, end);

    // 1. Exact occurrences
    const text = this.newDoc.text;
    const exact: number[] = [];
    for (
      let i = text.indexOf(pattern);
      i >= 0;
      i = text.indexOf(pattern, i + 1)
    ) {
      exact.push(i);
    }
    exact.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected));
    for (const i of exact.slice(0, MAX_EXACT_CANDIDATES)) {
      // An occurrence within a longer word is extended to the full word
      // (unless the original selection also cut the word)
      const [s, e] = this.snapToWords(i, i + pattern.length, bounds);
      const textSim =
        s === i && e === i + pattern.length
          ? 1
          : similarity(pattern, text.slice(s, e));
      const ctx = this.contextSim(start, end, s, e);
      candidates.push({
        start: s,
        end: e,
        textSim,
        contextSim: ctx,
        score: this.score(textSim, ctx, this.distancePenalty(s, expected)),
      });
    }

    // 2. Approximate match around the expected location
    const best = maxBy(candidates);
    if (!best || best.textSim < 1 || best.contextSim < 0.8) {
      const fuzzy = this.fuzzyLocate(start, end, expected);
      if (fuzzy) candidates.push(fuzzy);
      // The text may have moved (e.g. reordered sections), far from the
      // projected location: also search where exact pieces of it are found
      for (const seed of this.seedLocations(pattern, expected)) {
        const f = this.fuzzyLocate(start, end, seed, expected);
        if (f) candidates.push(f);
      }
    }
    return maxBy(candidates);
  }

  /**
   * Likely start positions of a pattern in the new text, from the unique
   * exact occurrences of pieces of it (only those far from `expected`)
   */
  private seedLocations(pattern: string, expected: number): number[] {
    const SEED = 20;
    if (pattern.length < SEED * 2) return [];
    const text = this.newDoc.text;
    const votes = new Map<number, number>();
    const step = Math.max(SEED, Math.floor(pattern.length / 12));
    for (let k = 0; k + SEED <= pattern.length; k += step) {
      const piece = pattern.slice(k, k + SEED);
      const i = text.indexOf(piece);
      if (i < 0 || text.indexOf(piece, i + 1) >= 0) continue;
      // Bucket the implied start positions
      const pos = Math.round((i - k) / 50) * 50;
      votes.set(pos, (votes.get(pos) ?? 0) + 1);
    }
    const slack = Math.round(pattern.length * 0.5) + 600;
    return [...votes.entries()]
      .filter(([pos, v]) => v >= 2 && Math.abs(pos - expected) > slack / 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([pos]) => pos);
  }

  /**
   * @param expected where to search
   * @param projected the location expected from the alignment (for the
   * distance penalty; defaults to `expected`)
   */
  private fuzzyLocate(
    start: number,
    end: number,
    expected: number,
    projected = expected,
  ): Located | null {
    const pattern = this.oldDoc.text.slice(start, end);
    const text = this.newDoc.text;
    const bounds = this.wordBounds(start, end);
    const slack = Math.round(pattern.length * 0.5) + 600;
    let nStart: number;
    let nEnd: number;
    if (pattern.length <= LONG) {
      const m = fuzzySearch(
        pattern,
        text,
        expected - slack,
        expected + pattern.length + slack,
        expected,
      );
      if (!m) return null;
      nStart = m.start;
      nEnd = m.end;
    } else {
      const head = pattern.slice(0, PIECE);
      const tail = pattern.slice(-PIECE);
      const h = fuzzySearch(
        head,
        text,
        expected - slack,
        expected + PIECE + slack,
        expected,
      );
      const expectedEnd =
        projected === expected
          ? this.project(end - PIECE)
          : expected + pattern.length - PIECE;
      const t = fuzzySearch(
        tail,
        text,
        expectedEnd - slack,
        expectedEnd + PIECE + slack,
        expectedEnd,
      );
      if (!h || !t || t.end <= h.start) return null;
      const len = t.end - h.start;
      if (len < pattern.length * 0.5 || len > pattern.length * 2) return null;
      nStart = h.start;
      nEnd = t.end;
    }
    // Candidate 1: the character-level match, trimmed to word boundaries
    // and without the leading/trailing words absent from the pattern
    // Candidate 2: the span of the words aligned with the pattern words
    // around the match (edit distance alone can prefer partial words)
    const sim = (a: number, b: number) => {
      const found = text.slice(a, b);
      return pattern.length * found.length > 4e6
        ? approxSimilarity(pattern, found)
        : similarity(pattern, found);
    };
    const charStart = nStart;
    const charEnd = nEnd;
    const spans: [number, number][] = [];
    const [s1, e1] = this.snapToWords(nStart, nEnd);
    spans.push(this.trimUnaligned(pattern, s1, e1));
    if (pattern.length <= LONG) {
      const [s2, e2] = this.snapToWords(
        Math.max(0, nStart - pattern.length),
        Math.min(text.length, nEnd + pattern.length),
      );
      spans.push(this.trimUnaligned(pattern, s2, e2));
    }
    let textSim = -1;
    for (const [a, b] of spans) {
      if (b <= a) continue;
      const v = sim(a, b);
      if (v > textSim) {
        textSim = v;
        [nStart, nEnd] = [a, b];
      }
    }
    if (textSim < 0) return null;
    // The original selection started/ended within a word: keep the
    // character-level boundary if it falls within the first/last word
    if (
      !bounds.start &&
      charStart > nStart &&
      !text.slice(nStart, charStart).includes(" ")
    ) {
      nStart = charStart;
    }
    if (
      !bounds.end &&
      charEnd < nEnd &&
      !text.slice(charEnd, nEnd).includes(" ")
    ) {
      nEnd = charEnd;
    }
    if (nStart !== charStart || nEnd !== charEnd) {
      textSim = Math.max(textSim, sim(nStart, nEnd));
    }
    const ctx = this.contextSim(start, end, nStart, nEnd);
    return {
      start: nStart,
      end: nEnd,
      textSim,
      contextSim: ctx,
      score: this.score(
        textSim,
        ctx,
        projected === expected
          ? this.distancePenalty(nStart, expected)
          : this.distancePenalty(nStart, projected) / 2,
      ),
    };
  }

  private trimUnaligned(
    pattern: string,
    start: number,
    end: number,
  ): [number, number] {
    const words: { start: number; end: number; text: string }[] = [];
    const re = /[^ ]+/g;
    const found = this.newDoc.text.slice(start, end);
    let m: RegExpExecArray | null;
    while ((m = re.exec(found))) {
      words.push({
        start: start + m.index,
        end: start + m.index + m[0].length,
        text: m[0],
      });
    }
    const map = alignTokens(
      pattern.split(" "),
      words.map((w) => w.text),
    );
    const tokens = pattern.split(" ");
    let first = Infinity;
    let last = -1;
    let pFirst = -1;
    let pLast = -1;
    map.forEach((j, k) => {
      if (j < 0) return;
      if (j < first) [first, pFirst] = [j, k];
      if (j > last) [last, pLast] = [j, k];
    });
    if (last < 0) return [start, end];
    // Keep edge words that are modified versions of the pattern's edge
    // words (e.g. "slow" → "slower")
    for (let k = pFirst - 1; k >= 0 && first > 0; k--) {
      if (!similarWords(tokens[k], words[first - 1].text)) break;
      first--;
    }
    for (let k = pLast + 1; k < tokens.length && last < words.length - 1; k++) {
      if (!similarWords(tokens[k], words[last + 1].text)) break;
      last++;
    }
    return [words[first].start, words[last].end];
  }

  /** Whether an old text range starts/ends at word boundaries */
  private wordBounds(start: number, end: number) {
    const text = this.oldDoc.text;
    return {
      start: start === 0 || text[start - 1] === " ",
      end: end === text.length || text[end] === " ",
    };
  }

  /**
   * Extends a range so that it does not cut words (on the sides where
   * `bounds` is true)
   */
  private snapToWords(
    start: number,
    end: number,
    bounds = { start: true, end: true },
  ): [number, number] {
    const text = this.newDoc.text;
    if (bounds.start) {
      while (start > 0 && text[start - 1] !== " " && text[start] !== " ")
        start--;
    }
    while (start < end && text[start] === " ") start++;
    if (bounds.end) {
      while (end < text.length && text[end] !== " " && text[end - 1] !== " ")
        end++;
    }
    while (end > start && text[end - 1] === " ") end--;
    return [start, end];
  }
}

function similarWords(a: string, b: string) {
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) {
    return true;
  }
  return similarity(a, b) >= 0.5;
}

function maxBy(xs: Located[]): Located | null {
  let best: Located | null = null;
  for (const x of xs) if (!best || x.score > best.score) best = x;
  return best;
}

/** Similarity estimate for long strings (head + tail) */
function approxSimilarity(a: string, b: string) {
  const n = 500;
  return (
    (similarity(a.slice(0, n), b.slice(0, n)) +
      similarity(a.slice(-n), b.slice(-n))) /
    2
  );
}
