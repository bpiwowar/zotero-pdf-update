/**
 * Transfer of annotations from an old version of a PDF to a new one.
 */
import {
  applyToPath,
  applyToRect,
  clampRect,
  expandRect,
  getPositionBoundingRect,
  getRectsFromChars,
  getSortIndex,
  getTextFromChars,
  rectCenter,
  rectsDist,
  rectsIntersect,
  type Transform,
} from "./geometry.ts";
import { alignTokens } from "./diff.ts";
import { similarity } from "./fuzzy.ts";
import { Aligner, type Located } from "./locate.ts";
import { DocText, normalizeString } from "./text.ts";
import type {
  Excerpt,
  AnnotationInput,
  AnnotationPosition,
  DocumentData,
  MatchStatus,
  PDFChar,
  Rect,
  TransferResult,
} from "./types.ts";

const PUNCT = /^[\p{P}]$/u;

function statusOf(score: number, exact: boolean): MatchStatus {
  if (exact) return "exact";
  if (score >= 0.8) return "fuzzy";
  if (score >= 0.5) return "weak";
  return "unmatched";
}

interface AnchorPair {
  old: Rect;
  new: Rect;
  newPage: number;
  weight: number;
}

export class Transferer {
  readonly oldDoc: DocText;
  readonly newDoc: DocText;
  readonly aligner: Aligner;

  constructor(oldData: DocumentData, newData: DocumentData) {
    this.oldDoc = new DocText(oldData);
    this.newDoc = new DocText(newData);
    this.aligner = new Aligner(this.oldDoc, this.newDoc);
  }

  transfer(a: AnnotationInput): TransferResult {
    if (
      (a.type === "highlight" || a.type === "underline") &&
      a.position.rects
    ) {
      const r = this.transferText(a);
      if (r) return r;
      // The text was not found: place it using the surrounding text
      const region = this.transferRegion(a);
      return {
        ...region,
        status: "unmatched",
        score: 0,
        message: `Text not found (${region.message ?? "no anchors"})`,
      };
    }
    return this.transferRegion(a);
  }

  // ---------------------------------------------------------------- text

  /** gid range of the old chars covered by a highlight position */
  private oldSpan(position: AnnotationPosition): [number, number] | null {
    const doc = this.oldDoc;
    let first = Infinity;
    let last = -Infinity;
    const scan = (pageIndex: number, rects?: Rect[]) => {
      const page = doc.data.pages[pageIndex];
      if (!page || !rects?.length) return;
      page.chars.forEach((ch, i) => {
        const [cx, cy] = rectCenter(ch.rect);
        const inside = rects.some(
          (r) =>
            cx >= Math.min(r[0], r[2]) - 0.5 &&
            cx <= Math.max(r[0], r[2]) + 0.5 &&
            cy >= Math.min(r[1], r[3]) &&
            cy <= Math.max(r[1], r[3]),
        );
        if (inside) {
          const g = doc.gid(pageIndex, i);
          first = Math.min(first, g);
          last = Math.max(last, g);
        }
      });
    };
    scan(position.pageIndex, position.rects);
    scan(position.pageIndex + 1, position.nextPageRects);
    return first <= last ? [first, last] : null;
  }

  private gidChars(doc: DocText, g0: number, g1: number): PDFChar[] {
    const out: PDFChar[] = [];
    for (let g = g0; g <= g1; g++) out.push(doc.char(g));
    return out;
  }

  /** Finds the annotation text in the old document (around its page) */
  private findOldText(a: AnnotationInput): [number, number] | null {
    const query = normalizeString(a.text ?? "");
    if (!query) return null;
    const doc = this.oldDoc;
    const p = a.position.pageIndex;
    const from = doc.textOffsetAtOrAfter(doc.pageStarts[Math.max(0, p)]);
    const to = doc.textOffsetAtOrAfter(
      doc.pageStarts[Math.min(doc.numPages, p + 2)],
    );
    const i = doc.text.indexOf(query, from);
    if (i < 0 || i >= to) return null;
    return doc.gidRange(i, i + query.length);
  }

  private transferText(a: AnnotationInput): TransferResult | null {
    const oldDoc = this.oldDoc;
    const newDoc = this.newDoc;
    let span = this.oldSpan(a.position);
    const annotationText = normalizeString(a.text ?? "");
    let edited = false;
    if (span) {
      const spanText = normalizeString(
        getTextFromChars(this.gidChars(oldDoc, span[0], span[1])),
      );
      if (annotationText && similarity(spanText, annotationText) < 0.6) {
        // Text was edited by the user, or the geometry is unreliable
        span = this.findOldText(a) ?? span;
        edited = true;
      } else if (annotationText && spanText !== annotationText) {
        edited = true;
      }
    } else {
      span = this.findOldText(a);
    }
    if (!span) return null;

    const ts = oldDoc.textOffsetAtOrAfter(span[0]);
    const te = oldDoc.textOffsetEndingAt(span[1]);
    if (te <= ts) return null;
    const loc = this.aligner.locate(ts, te);
    if (!loc) return null;
    const exact = loc.textSim === 1;
    const status = statusOf(loc.score, exact && loc.contextSim >= 0.3);
    if (status === "unmatched") return null;

    const range = newDoc.gidRange(loc.start, loc.end);
    if (!range) return null;
    let [g0, g1] = range;
    // Keep the punctuation that surrounded the original selection
    [g0, g1] = this.extendPunctuation(span, ts, te, g0, g1);

    const p0 = newDoc.pageOf(g0);
    const p1 = newDoc.pageOf(g1);
    const pageChars = (p: number) => {
      const s = Math.max(g0, newDoc.pageStarts[p]);
      const e = Math.min(g1, newDoc.pageStarts[p + 1] - 1);
      return this.gidChars(newDoc, s, e);
    };
    const position: AnnotationPosition = {
      pageIndex: p0,
      rects: getRectsFromChars(pageChars(p0)),
    };
    let message: string | undefined;
    if (p1 > p0) {
      position.nextPageRects = getRectsFromChars(pageChars(p0 + 1));
      if (p1 > p0 + 1) message = "Highlight truncated to two pages";
    }
    let text = getTextFromChars(this.gidChars(newDoc, g0, g1));
    if (edited && exact && a.text) text = a.text;

    return {
      ...this.result(a, status, loc, position, text, message),
      oldExcerpt: textExcerpt(oldDoc, span[0], span[1]),
      newExcerpt: textExcerpt(newDoc, g0, g1),
    };
  }

  private extendPunctuation(
    span: [number, number],
    ts: number,
    te: number,
    g0: number,
    g1: number,
  ): [number, number] {
    const oldDoc = this.oldDoc;
    const newDoc = this.newDoc;
    const lead = Math.max(0, oldDoc.pos[ts] - span[0]);
    const trail = Math.max(0, span[1] - oldDoc.pos[te - 1]);
    const isBreak = (c: PDFChar) =>
      c.spaceAfter || c.lineBreakAfter || c.paragraphBreakAfter;
    const total = newDoc.pageStarts[newDoc.pageStarts.length - 1];
    for (let k = 0; k < lead && g0 > 0; k++) {
      const prev = newDoc.char(g0 - 1);
      if (!PUNCT.test(prev.c) || isBreak(prev)) break;
      if (newDoc.pageOf(g0 - 1) !== newDoc.pageOf(g0)) break;
      g0--;
    }
    for (let k = 0; k < trail && g1 + 1 < total; k++) {
      const cur = newDoc.char(g1);
      const next = newDoc.char(g1 + 1);
      if (isBreak(cur) || !PUNCT.test(next.c)) break;
      if (newDoc.pageOf(g1 + 1) !== newDoc.pageOf(g1)) break;
      g1++;
    }
    return [g0, g1];
  }

  // -------------------------------------------------------------- regions

  /** Old words of a page that intersect a rect expanded by a margin */
  private anchorWords(pageIndex: number, rect: Rect, margin: number) {
    const words = this.oldDoc.words;
    const r = expandRect(rect, margin);
    const found: number[] = [];
    for (let i = 0; i < words.length; i++) {
      if (
        words[i].pageIndex === pageIndex &&
        rectsIntersect(r, words[i].rect)
      ) {
        found.push(i);
      }
    }
    return found;
  }

  /** Maps old anchor words to new words (via the located runs) */
  private anchorPairs(
    wordIdx: number[],
    rect: Rect,
  ): { pairs: AnchorPair[]; locs: Located[] } {
    const oldDoc = this.oldDoc;
    const newDoc = this.newDoc;
    const pairs: AnchorPair[] = [];
    const locs: Located[] = [];
    // Split in runs of consecutive words
    const runs: number[][] = [];
    for (const i of wordIdx) {
      const run = runs[runs.length - 1];
      if (run && i - run[run.length - 1] <= 2) run.push(i);
      else runs.push([i]);
    }
    for (const run of runs) {
      // Too short runs are ambiguous: add context words
      let a = run[0];
      let b = run[run.length - 1];
      while (b - a < 4 && (a > 0 || b < oldDoc.words.length - 1)) {
        if (a > 0) a--;
        if (b < oldDoc.words.length - 1) b++;
      }
      const loc = this.aligner.locate(
        oldDoc.words[a].start,
        oldDoc.words[b].end,
      );
      if (!loc || loc.score < 0.5) continue;
      locs.push(loc);
      const oldWords = oldDoc.words.slice(a, b + 1);
      const n0 = Math.max(0, newDoc.wordAt[loc.start]);
      let n1 = n0;
      while (n1 < newDoc.words.length && newDoc.words[n1].end <= loc.end) n1++;
      const newWords = newDoc.words.slice(n0, n1);
      const map = alignTokens(
        oldWords.map((w) => w.text),
        newWords.map((w) => w.text),
      );
      map.forEach((j, k) => {
        if (j < 0 || !run.includes(a + k)) return;
        const ow = oldWords[k];
        const nw = newWords[j];
        pairs.push({
          old: ow.rect,
          new: nw.rect,
          newPage: nw.pageIndex,
          weight: loc.score * proximityWeight(ow.rect, rect),
        });
      });
    }
    return { pairs, locs };
  }

  /**
   * Robust scale + translation estimate: the translation supported by the
   * largest (proximity-weighted) set of anchors wins.
   */
  private fitTransform(pairs: AnchorPair[]): {
    t: Transform;
    inliers: number;
    core: number;
  } {
    const w = pairs.map((p) => p.weight);
    const scales = pairs.map((p) => {
      const ho = p.old[3] - p.old[1];
      const hn = p.new[3] - p.new[1];
      return ho > 0 && hn > 0 ? hn / ho : 1;
    });
    let scale = weightedMedian(scales, w);
    if (!(scale > 0.5 && scale < 2)) scale = 1;
    if (Math.abs(scale - 1) < 0.03) scale = 1;
    const dx = pairs.map(
      (p) => rectCenter(p.new)[0] - scale * rectCenter(p.old)[0],
    );
    const dy = pairs.map(
      (p) => rectCenter(p.new)[1] - scale * rectCenter(p.old)[1],
    );
    const TOL = 4;
    let best = -1;
    let bestSupport = -1;
    for (let i = 0; i < pairs.length; i++) {
      let support = 0;
      for (let j = 0; j < pairs.length; j++) {
        if (Math.hypot(dx[i] - dx[j], dy[i] - dy[j]) < TOL) support += w[j];
      }
      if (support > bestSupport) {
        bestSupport = support;
        best = i;
      }
    }
    let sw = 0;
    let tx = 0;
    let ty = 0;
    for (let j = 0; j < pairs.length; j++) {
      if (Math.hypot(dx[best] - dx[j], dy[best] - dy[j]) < TOL) {
        sw += w[j];
        tx += w[j] * dx[j];
        ty += w[j] * dy[j];
      }
    }
    const total = w.reduce((a, b) => a + b, 0);
    const t = { scale, tx: tx / sw, ty: ty / sw };
    // Consistency of the most informative anchors (the closest ones)
    const maxW = Math.max(...w);
    let coreTotal = 0;
    let coreIn = 0;
    for (let j = 0; j < pairs.length; j++) {
      if (w[j] < maxW / 2) continue;
      coreTotal++;
      if (Math.hypot(dx[j] - t.tx, dy[j] - t.ty) < TOL) coreIn++;
    }
    return {
      t,
      inliers: total > 0 ? bestSupport / total : 0,
      core: coreTotal ? coreIn / coreTotal : 0,
    };
  }

  /** Estimates the new page of an old page without anchors */
  private projectPage(pageIndex: number): number {
    const doc = this.oldDoc;
    const start = doc.textOffsetAtOrAfter(doc.pageStarts[pageIndex]);
    const end = doc.textOffsetAtOrAfter(doc.pageStarts[pageIndex + 1]);
    const mid = this.aligner.project(Math.round((start + end) / 2));
    const g = this.newDoc.pos[Math.min(mid, this.newDoc.pos.length - 1)];
    if (g === undefined || g < 0) {
      return Math.min(pageIndex, this.newDoc.numPages - 1);
    }
    return this.newDoc.pageOf(g);
  }

  private transferRegion(a: AnnotationInput): TransferResult {
    const pos = a.position;
    const pageIndex = pos.pageIndex;
    const isInk = a.type === "ink" && pos.paths?.length;
    // Groups of geometry that move together
    const groups: { rect: Rect; paths: number[] }[] = isInk
      ? clusterPaths(pos.paths!)
      : [{ rect: getPositionBoundingRect(pos), paths: [] }];

    const margins =
      a.type === "image" ? [0, 10, 30, 60, 120] : [2, 6, 15, 30, 60, 120];
    const minAnchors = a.type === "image" ? 4 : 3;

    const fits = groups.map((g) => {
      // Widen the search until enough anchor words are paired
      const seen = new Set<number>();
      const pairs: AnchorPair[] = [];
      const locs: Located[] = [];
      for (const margin of margins) {
        const words = this.anchorWords(pageIndex, g.rect, margin).filter(
          (i) => !seen.has(i),
        );
        words.forEach((i) => seen.add(i));
        // Limit to the closest anchors
        words.sort(
          (x, y) =>
            rectsDist(this.oldDoc.words[x].rect, g.rect) -
            rectsDist(this.oldDoc.words[y].rect, g.rect),
        );
        const chosen = words.slice(0, 40).sort((x, y) => x - y);
        const r = this.anchorPairs(chosen, g.rect);
        pairs.push(...r.pairs);
        locs.push(...r.locs);
        if (pairs.length >= minAnchors) break;
      }
      return { group: g, pairs, locs };
    });

    // Target page: weighted vote among all the pairs
    const votes = new Map<number, number>();
    for (const f of fits) {
      for (const p of f.pairs) {
        votes.set(p.newPage, (votes.get(p.newPage) ?? 0) + p.weight);
      }
    }
    let newPage = -1;
    let bestVote = 0;
    for (const [p, v] of votes) {
      if (v > bestVote) {
        bestVote = v;
        newPage = p;
      }
    }

    if (newPage < 0) {
      // No anchors: keep the geometry on the corresponding page
      const p = this.projectPage(pageIndex);
      const position = this.moveRegion(a, groups, p, () => ({
        scale: 1,
        tx: 0,
        ty: 0,
      }));
      return {
        ...this.result(
          a,
          "unmatched",
          null,
          position,
          undefined,
          "No anchor text found",
        ),
        oldExcerpt: regionExcerpt(
          this.oldDoc,
          pageIndex,
          getPositionBoundingRect(pos),
        ),
        newExcerpt: regionExcerpt(
          this.newDoc,
          p,
          getPositionBoundingRect(position),
        ),
      };
    }

    const transforms = fits.map((f) => {
      const pairs = f.pairs.filter((p) => p.newPage === newPage);
      return pairs.length ? this.fitTransform(pairs) : null;
    });
    // Groups without their own anchors use the best group's transform
    const fallback =
      transforms.filter((t) => t).sort((x, y) => y!.inliers - x!.inliers)[0] ??
      null;
    const position = this.moveRegion(
      a,
      groups,
      newPage,
      (i) => (transforms[i] ?? fallback)!.t,
    );

    const nPairs = fits.reduce((s, f) => s + f.pairs.length, 0);
    const inliers =
      transforms.reduce(
        (s, t, i) => s + (t ? t.inliers * fits[i].pairs.length : 0),
        0,
      ) / Math.max(1, nPairs);
    const textScore =
      fits
        .flatMap((f) => f.locs)
        .reduce((s, l, _, xs) => s + l.score / xs.length, 0) || 0;
    const score = Math.min(1, 0.5 * inliers + 0.5 * textScore);
    const allExact = fits.every(
      (f) => f.locs.length && f.locs.every((l) => l.textSim === 1),
    );
    const coreConsistent = transforms.every((t) => !t || t.core >= 0.8);
    const status: MatchStatus =
      nPairs >= 2 &&
      (inliers >= 0.8 || (coreConsistent && inliers >= 0.5)) &&
      allExact
        ? "exact"
        : statusOf(score, false) === "unmatched"
          ? "weak"
          : statusOf(score, false);
    return {
      ...this.result(a, status, null, position),
      oldExcerpt: regionExcerpt(
        this.oldDoc,
        pageIndex,
        getPositionBoundingRect(pos),
      ),
      newExcerpt: regionExcerpt(
        this.newDoc,
        newPage,
        getPositionBoundingRect(position),
      ),
      score,
      message: `${nPairs} anchor words, ${Math.round(inliers * 100)}% consistent`,
    };
  }

  private moveRegion(
    a: AnnotationInput,
    groups: { rect: Rect; paths: number[] }[],
    newPage: number,
    transformOf: (group: number) => Transform,
  ): AnnotationPosition {
    const pos = a.position;
    const viewBox = this.newDoc.data.pages[newPage]?.viewBox ?? [
      0, 0, 612, 792,
    ];
    const position: AnnotationPosition = { ...pos, pageIndex: newPage };
    delete position.nextPageRects;
    if (a.type === "ink" && pos.paths) {
      const paths: number[][] = new Array(pos.paths.length);
      let scale = 0;
      groups.forEach((g, gi) => {
        const t = transformOf(gi);
        scale += t.scale / groups.length;
        for (const pi of g.paths) paths[pi] = applyToPath(t, pos.paths![pi]);
      });
      position.paths = paths;
      if (pos.width)
        position.width = Math.round(pos.width * scale * 1000) / 1000;
    } else if (pos.rects) {
      const t = transformOf(0);
      if (a.type === "note") {
        // Fixed-size icon: only move it
        position.rects = pos.rects.map((r) => {
          const [cx, cy] = rectCenter(r);
          const [nx, ny] = [t.scale * cx + t.tx, t.scale * cy + t.ty];
          return clampRect(
            [
              nx - (cx - r[0]),
              ny - (cy - r[1]),
              nx + (r[2] - cx),
              ny + (r[3] - cy),
            ],
            viewBox,
          );
        });
      } else {
        position.rects = pos.rects.map((r) =>
          clampRect(applyToRect(t, r), viewBox),
        );
        if (a.type === "text" && pos.fontSize && t.scale !== 1) {
          position.fontSize = Math.round(pos.fontSize * t.scale * 10) / 10;
        }
      }
    }
    return position;
  }

  // -------------------------------------------------------------- result

  private result(
    a: AnnotationInput,
    status: MatchStatus,
    loc: Located | null,
    position: AnnotationPosition,
    text?: string,
    message?: string,
  ): TransferResult {
    const page = this.newDoc.data.pages[position.pageIndex];
    return {
      key: a.key,
      status,
      score: loc ? loc.score : status === "unmatched" ? 0 : 1,
      position,
      sortIndex: getSortIndex(page, position),
      pageLabel: this.pageLabel(a, position.pageIndex),
      text,
      message,
    };
  }

  private pageLabel(a: AnnotationInput, newPage: number): string {
    const labels = this.newDoc.data.pageLabels;
    if (labels?.[newPage]) return labels[newPage];
    const oldPage = a.position.pageIndex;
    const old = a.pageLabel;
    if (old && /^\d+$/.test(old) && Number(old) !== oldPage + 1) {
      // Keep the same offset between labels and page indices
      const label = Number(old) + newPage - oldPage;
      if (label > 0) return String(label);
    }
    return String(newPage + 1);
  }
}

const EXCERPT_CONTEXT = 80;

function charsText(doc: DocText, g0: number, g1: number) {
  const chars: PDFChar[] = [];
  for (let g = Math.max(0, g0); g <= g1; g++) chars.push(doc.char(g));
  return getTextFromChars(chars);
}

/** The text of a char range, with some context */
function textExcerpt(doc: DocText, g0: number, g1: number): Excerpt {
  const total = doc.pageStarts[doc.pageStarts.length - 1];
  const before = charsText(doc, g0 - EXCERPT_CONTEXT * 2, g0 - 1);
  const after = charsText(
    doc,
    g1 + 1,
    Math.min(total - 1, g1 + EXCERPT_CONTEXT * 2),
  );
  return {
    before:
      before.length > EXCERPT_CONTEXT
        ? "…" + before.slice(-EXCERPT_CONTEXT)
        : before,
    match: charsText(doc, g0, g1),
    after:
      after.length > EXCERPT_CONTEXT
        ? after.slice(0, EXCERPT_CONTEXT) + "…"
        : after,
  };
}

/** The words inside (match) and around (before/after) a region */
function regionExcerpt(doc: DocText, pageIndex: number, rect: Rect): Excerpt {
  const words = doc.words;
  const onPage: number[] = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i].pageIndex === pageIndex) onPage.push(i);
  }
  const inside = onPage.filter((i) => rectsIntersect(rect, words[i].rect));
  const text = (i: number, j: number) => {
    const r = doc.gidRange(words[i].start, words[j].end);
    return r ? charsText(doc, r[0], r[1]) : "";
  };
  if (inside.length) {
    const a = inside[0];
    const b = inside[inside.length - 1];
    const ex = textExcerpt(
      doc,
      doc.pos[words[a].start],
      doc.pos[words[b].end - 1],
    );
    // Keep the match short for large regions
    if (b - a > 40) ex.match = `${text(a, a + 15)} … ${text(b - 15, b)}`;
    return ex;
  }
  // Nothing inside: show the closest words
  const closest = onPage
    .sort(
      (x, y) => rectsDist(words[x].rect, rect) - rectsDist(words[y].rect, rect),
    )
    .slice(0, 1);
  if (!closest.length) return { before: "", match: "", after: "" };
  const ex = textExcerpt(
    doc,
    doc.pos[words[closest[0]].start],
    doc.pos[words[closest[0]].end - 1],
  );
  return {
    before: ex.before + " " + ex.match + " " + ex.after,
    match: "",
    after: "",
  };
}

/**
 * How much an anchor word tells about a region: words that are aligned
 * with the region (horizontally or vertically) and close to it dominate.
 */
function proximityWeight(word: Rect, region: Rect): number {
  const overlap = (a0: number, a1: number, b0: number, b1: number) =>
    a1 > a0 ? Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / (a1 - a0) : 0;
  const h = overlap(word[0], word[2], region[0], region[2]);
  const v = overlap(word[1], word[3], region[1], region[3]);
  const d = rectsDist(word, region);
  return ((0.15 + h) * (0.15 + v)) / (1 + (d / 4) ** 2);
}

/** Groups ink paths that are close to each other */
function clusterPaths(paths: number[][]): { rect: Rect; paths: number[] }[] {
  const rects = paths.map((p) =>
    getPositionBoundingRect({ pageIndex: 0, paths: [p] }),
  );
  const parent = paths.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      if (rectsDist(rects[i], rects[j]) <= 12) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  paths.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });
  return [...groups.values()].map((idx) => ({
    paths: idx,
    rect: getPositionBoundingRect({
      pageIndex: 0,
      paths: idx.map((i) => paths[i]),
    }),
  }));
}

function weightedMedian(values: number[], weights: number[]): number {
  if (!values.length) return NaN;
  const idx = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const total = weights.reduce((s, w) => s + w, 0);
  let acc = 0;
  for (const i of idx) {
    acc += weights[i];
    if (acc >= total / 2) return values[i];
  }
  return values[idx[idx.length - 1]];
}

/** Convenience: transfer a list of annotations */
export function transferAnnotations(
  oldData: DocumentData,
  newData: DocumentData,
  annotations: AnnotationInput[],
): TransferResult[] {
  const t = new Transferer(oldData, newData);
  return annotations.map((a) => t.transfer(a));
}
