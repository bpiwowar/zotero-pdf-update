/**
 * A normalized, searchable view of the text of a PDF document.
 *
 * All the characters of all the pages are given a global index ("gid"). The
 * normalized text (`text`) is lowercased, without diacritics nor
 * punctuation, with all the whitespace collapsed into single spaces; `pos`
 * maps each of its characters back to a gid (-1 for synthetic spaces).
 *
 * Hyphens are dropped, and a line break that follows a hyphen does not
 * produce a space, so that "exam-⏎ple", "example" and "state-of-the-art"
 * vs "stateoftheart" normalize identically whatever the line breaking.
 */
import type { DocumentData, PDFChar, Rect } from "./types.ts";
import { unionRects } from "./geometry.ts";

export interface Word {
  /** [start, end) offsets in the normalized text */
  start: number;
  end: number;
  text: string;
  pageIndex: number;
  rect: Rect;
}

const HYPHENS = /^[-­‐‑‒–—−]$/;
const PUNCT = /^[\p{P}]+$/u;
const SPACE = /^\s*$/u;

/** Normalize a single character (may return several characters, or "") */
export function normalizeChar(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Normalize a plain string with the same rules as `DocText` (used for
 * annotation texts, which come from Zotero's `getTextFromChars`).
 */
export function normalizeString(s: string): string {
  // "exam- ple" is how Zotero renders a hyphenated line break
  s = s.replace(/(\p{L})[-­‐‑] (\p{Ll})/gu, "$1$2");
  let out = "";
  let space = false;
  for (const ch of s) {
    if (HYPHENS.test(ch)) continue;
    const n = normalizeChar(ch);
    if (SPACE.test(n)) {
      space = true;
      continue;
    }
    if (PUNCT.test(n)) continue;
    if (space && out.length) out += " ";
    space = false;
    out += n;
  }
  return out;
}

export class DocText {
  readonly data: DocumentData;
  /** Normalized text */
  readonly text: string;
  /** Normalized text offset → gid (-1 for separators) */
  readonly pos: Int32Array;
  /** gid → normalized text offset of the first char it produced (-1 if none) */
  readonly charToText: Int32Array;
  /** gid of the first char of each page (plus a final sentinel) */
  readonly pageStarts: number[];
  readonly words: Word[];
  /** Normalized text offset → word index (-1 for separators) */
  readonly wordAt: Int32Array;

  constructor(data: DocumentData) {
    this.data = data;
    const pageStarts: number[] = [];
    let total = 0;
    for (const page of data.pages) {
      pageStarts.push(total);
      total += page.chars.length;
    }
    pageStarts.push(total);
    this.pageStarts = pageStarts;

    const out: string[] = [];
    const pos: number[] = [];
    const charToText = new Int32Array(total).fill(-1);
    let pendingSpace = false;
    let gid = 0;
    for (let p = 0; p < data.pages.length; p++) {
      const chars = data.pages[p].chars;
      for (let i = 0; i < chars.length; i++, gid++) {
        const ch = chars[i];
        const breakAfter =
          ch.spaceAfter || ch.lineBreakAfter || ch.paragraphBreakAfter;
        // Like Zotero's getTextFromChars: ignorable chars (e.g. a hyphen
        // at a line end) produce nothing, not even a word break
        if (ch.ignorable) continue;
        const raw = ch.u ?? ch.c;
        if (HYPHENS.test(ch.c)) {
          // Hyphen at the end of a line: no word break
          if (ch.spaceAfter || ch.paragraphBreakAfter) pendingSpace = true;
          continue;
        }
        const n = normalizeChar(raw);
        if (SPACE.test(n) || PUNCT.test(n)) {
          if (breakAfter || SPACE.test(n)) pendingSpace = true;
          continue;
        }
        if (pendingSpace && out.length) {
          out.push(" ");
          pos.push(-1);
        }
        pendingSpace = false;
        charToText[gid] = out.length;
        for (const c of n) {
          out.push(c);
          pos.push(gid);
        }
        if (breakAfter) pendingSpace = true;
      }
      // Page break
      pendingSpace = true;
    }
    this.text = out.join("");
    this.pos = Int32Array.from(pos);
    this.charToText = charToText;

    // Words
    const words: Word[] = [];
    const wordAt = new Int32Array(this.text.length).fill(-1);
    const re = /[^ ]+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.text))) {
      const start = m.index;
      const end = start + m[0].length;
      const firstGid = this.pos[start];
      const pageIndex = this.pageOf(firstGid);
      // Rect of the part of the word on its first line (a word can be
      // hyphenated over two lines)
      const rects: Rect[] = [];
      const first = this.char(firstGid).rect;
      for (let k = start; k < end; k++) {
        const g = this.pos[k];
        if (this.pageOf(g) !== pageIndex) continue;
        if (k > start && g === this.pos[k - 1]) continue;
        const r = this.char(g).rect;
        const cy = (r[1] + r[3]) / 2;
        if (
          cy < Math.min(first[1], first[3]) ||
          cy > Math.max(first[1], first[3])
        )
          continue;
        rects.push(r);
      }
      const wi = words.length;
      words.push({
        start,
        end,
        text: m[0],
        pageIndex,
        rect: unionRects(rects)!,
      });
      wordAt.fill(wi, start, end);
    }
    this.words = words;
    this.wordAt = wordAt;
  }

  get numPages() {
    return this.data.pages.length;
  }

  pageOf(gid: number): number {
    // Binary search over pageStarts
    let lo = 0;
    let hi = this.pageStarts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pageStarts[mid] <= gid) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  char(gid: number): PDFChar {
    const p = this.pageOf(gid);
    return this.data.pages[p].chars[gid - this.pageStarts[p]];
  }

  gid(pageIndex: number, charIndex: number) {
    return this.pageStarts[pageIndex] + charIndex;
  }

  /** First normalized-text offset on or after the given gid */
  textOffsetAtOrAfter(gid: number): number {
    for (let g = gid; g < this.charToText.length; g++) {
      if (this.charToText[g] >= 0) return this.charToText[g];
    }
    return this.text.length;
  }

  /** Normalized-text end offset (exclusive) for a gid range ending at `gid` */
  textOffsetEndingAt(gid: number): number {
    for (let g = gid; g >= 0; g--) {
      const t = this.charToText[g];
      if (t >= 0) {
        // A char can produce several normalized chars (ligatures)
        let e = t;
        while (e < this.pos.length && this.pos[e] === g) e++;
        return e;
      }
    }
    return 0;
  }

  /** Text range [start, end) → gid range [first, last] */
  gidRange(start: number, end: number): [number, number] | null {
    let a = start;
    while (a < end && this.pos[a] < 0) a++;
    let b = end - 1;
    while (b > a && this.pos[b] < 0) b--;
    if (a >= end || this.pos[a] < 0 || this.pos[b] < 0) return null;
    return [this.pos[a], this.pos[b]];
  }

  /** Approximate relative position (0..1) of a text offset in the document */
  relativePosition(offset: number) {
    return this.text.length ? offset / this.text.length : 0;
  }
}
