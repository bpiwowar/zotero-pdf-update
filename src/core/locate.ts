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
      const ctx = this.contextSim(start, end, i, i + pattern.length);
      candidates.push({
        start: i,
        end: i + pattern.length,
        textSim: 1,
        contextSim: ctx,
        score: this.score(1, ctx, this.distancePenalty(i, expected)),
      });
    }

    // 2. Approximate match around the expected location
    const best = maxBy(candidates);
    if (!best || best.contextSim < 0.8) {
      const fuzzy = this.fuzzyLocate(start, end, expected);
      if (fuzzy) candidates.push(fuzzy);
    }
    return maxBy(candidates);
  }

  private fuzzyLocate(
    start: number,
    end: number,
    expected: number,
  ): Located | null {
    const pattern = this.oldDoc.text.slice(start, end);
    const text = this.newDoc.text;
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
      const expectedEnd = this.project(end - PIECE);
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
    const ctx = this.contextSim(start, end, nStart, nEnd);
    return {
      start: nStart,
      end: nEnd,
      textSim,
      contextSim: ctx,
      score: this.score(textSim, ctx, this.distancePenalty(nStart, expected)),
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
    let first = Infinity;
    let last = -1;
    for (const j of map) {
      if (j >= 0) {
        first = Math.min(first, j);
        last = Math.max(last, j);
      }
    }
    if (last < 0) return [start, end];
    return [words[first].start, words[last].end];
  }

  /** Extend a range so that it does not cut words */
  private snapToWords(start: number, end: number): [number, number] {
    const text = this.newDoc.text;
    while (start > 0 && text[start - 1] !== " " && text[start] !== " ") start--;
    while (start < end && text[start] === " ") start++;
    while (end < text.length && text[end] !== " " && text[end - 1] !== " ")
      end++;
    while (end > start && text[end - 1] === " ") end--;
    return [start, end];
  }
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
