/**
 * Geometry helpers. Several functions mirror the ones of the Zotero reader
 * (zotero/reader, `src/pdf/selection.js` and `src/pdf/lib/utilities.js`) so
 * that transferred annotations look exactly like the ones created by hand.
 */
import type { AnnotationPosition, PDFChar, PageData, Rect } from "./types.ts";

export function normRect(r: Rect): Rect {
  return [
    Math.min(r[0], r[2]),
    Math.min(r[1], r[3]),
    Math.max(r[0], r[2]),
    Math.max(r[1], r[3]),
  ];
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const out: Rect = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r0 of rects) {
    const r = normRect(r0);
    out[0] = Math.min(out[0], r[0]);
    out[1] = Math.min(out[1], r[1]);
    out[2] = Math.max(out[2], r[2]);
    out[3] = Math.max(out[3], r[3]);
  }
  return out;
}

export function expandRect(r: Rect, margin: number): Rect {
  return [r[0] - margin, r[1] - margin, r[2] + margin, r[3] + margin];
}

export function rectCenter(r: Rect): [number, number] {
  return [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return !(b[0] > a[2] || b[2] < a[0] || b[1] > a[3] || b[3] < a[1]);
}

export function intersectionArea(a: Rect, b: Rect): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

export function rectArea(r: Rect): number {
  return Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
}

/** Distance between rectangles (0 if they intersect) — Zotero's `rectsDist` */
export function rectsDist(a: Rect, b: Rect): number {
  const [ax1, ay1, ax2, ay2] = a;
  const [bx1, by1, bx2, by2] = b;
  const left = bx2 < ax1;
  const right = ax2 < bx1;
  const bottom = by2 < ay1;
  const top = ay2 < by1;
  if (top && left) return Math.hypot(ax1 - bx2, ay2 - by1);
  if (left && bottom) return Math.hypot(ax1 - bx2, ay1 - by2);
  if (bottom && right) return Math.hypot(ax2 - bx1, ay1 - by2);
  if (right && top) return Math.hypot(ax2 - bx1, ay2 - by1);
  if (left) return ax1 - bx2;
  if (right) return bx1 - ax2;
  if (bottom) return ay1 - by2;
  if (top) return by1 - ay2;
  return 0;
}

/** Zotero reader's `getRectsFromChars`: one rect per line */
export function getRectsFromChars(chars: PDFChar[]): Rect[] {
  const lineRects: Rect[] = [];
  let current: Rect | null = null;
  for (const char of chars) {
    const r = char.inlineRect ?? char.rect;
    if (!current) current = [r[0], r[1], r[2], r[3]];
    current = [
      Math.min(current[0], r[0]),
      Math.min(current[1], r[1]),
      Math.max(current[2], r[2]),
      Math.max(current[3], r[3]),
    ];
    if (char.lineBreakAfter) {
      lineRects.push(current);
      current = null;
    }
  }
  if (current) lineRects.push(current);
  return lineRects.map(roundRect);
}

/** Zotero reader's `getTextFromChars` */
export function getTextFromChars(chars: PDFChar[]): string {
  const text: string[] = [];
  for (const char of chars) {
    if (!char.ignorable) {
      text.push(char.c);
      if (char.spaceAfter || char.lineBreakAfter) text.push(" ");
      if (char.paragraphBreakAfter) text.push(" ");
    }
  }
  return text.join("").trim();
}

function getClosestOffset(chars: PDFChar[], rect: Rect): number {
  let dist = Infinity;
  let idx = 0;
  for (let i = 0; i < chars.length; i++) {
    const d = rectsDist(chars[i].rect, rect);
    if (d < dist) {
      dist = d;
      idx = i;
    }
  }
  return idx;
}

/** Bounding rect of a position on its first page */
export function getPositionBoundingRect(position: AnnotationPosition): Rect {
  if (position.rects && position.rects.length) {
    return unionRects(position.rects)!;
  }
  if (position.paths && position.paths.length) {
    const rect: Rect = [Infinity, Infinity, -Infinity, -Infinity];
    for (const path of position.paths) {
      for (let i = 0; i < path.length - 1; i += 2) {
        rect[0] = Math.min(rect[0], path[i]);
        rect[1] = Math.min(rect[1], path[i + 1]);
        rect[2] = Math.max(rect[2], path[i]);
        rect[3] = Math.max(rect[3], path[i + 1]);
      }
    }
    return rect;
  }
  return [0, 0, 0, 0];
}

/** Zotero reader's `getSortIndex` (format `PPPPP|OOOOOO|TTTTT`) */
export function getSortIndex(
  page: PageData | undefined,
  position: AnnotationPosition,
): string {
  const { pageIndex } = position;
  let offset = 0;
  let top = 0;
  if (page) {
    // Same (odd) choice as Zotero: sort by x2, descending
    const topMost = position.rects?.slice().sort((a, b) => b[2] - a[2])[0];
    const rect = topMost || getPositionBoundingRect(position);
    offset = (page.chars.length && getClosestOffset(page.chars, rect)) || 0;
    const pageHeight = page.viewBox[3] - page.viewBox[1];
    top = Math.max(0, pageHeight - rect[3]);
  }
  return [
    pageIndex.toString().slice(0, 5).padStart(5, "0"),
    offset.toString().slice(0, 6).padStart(6, "0"),
    Math.floor(top).toString().slice(0, 5).padStart(5, "0"),
  ].join("|");
}

export function roundRect(r: Rect): Rect {
  return r.map((x) => Math.round(x * 1000) / 1000) as Rect;
}

/** A similarity transform restricted to scale + translation */
export interface Transform {
  scale: number;
  tx: number;
  ty: number;
}

export const IDENTITY: Transform = { scale: 1, tx: 0, ty: 0 };

export function applyToPoint(t: Transform, x: number, y: number) {
  return [t.scale * x + t.tx, t.scale * y + t.ty] as [number, number];
}

export function applyToRect(t: Transform, r: Rect): Rect {
  const [x1, y1] = applyToPoint(t, r[0], r[1]);
  const [x2, y2] = applyToPoint(t, r[2], r[3]);
  return roundRect(normRect([x1, y1, x2, y2]));
}

export function applyToPath(t: Transform, path: number[]): number[] {
  const out = new Array<number>(path.length);
  for (let i = 0; i + 1 < path.length; i += 2) {
    const [x, y] = applyToPoint(t, path[i], path[i + 1]);
    out[i] = Math.round(x * 1000) / 1000;
    out[i + 1] = Math.round(y * 1000) / 1000;
  }
  return out;
}

/** Move a rect so that it lies within `box` (keeping its size if possible) */
export function clampRect(r: Rect, box: Rect): Rect {
  let [x1, y1, x2, y2] = r;
  const w = x2 - x1;
  const h = y2 - y1;
  if (x1 < box[0]) [x1, x2] = [box[0], box[0] + w];
  if (x2 > box[2]) [x1, x2] = [box[2] - w, box[2]];
  if (y1 < box[1]) [y1, y2] = [box[1], box[1] + h];
  if (y2 > box[3]) [y1, y2] = [box[3] - h, box[3]];
  return roundRect([
    Math.max(x1, box[0]),
    Math.max(y1, box[1]),
    Math.min(x2, box[2]),
    Math.min(y2, box[3]),
  ]);
}

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = values.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
