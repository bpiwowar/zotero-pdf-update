/**
 * Types shared by the (Zotero-independent) annotation transfer engine.
 *
 * Coordinates are PDF user-space points (origin bottom-left), exactly as
 * used by Zotero annotation positions and by the char data returned by
 * Zotero's pdf.js fork (`pdfDocument.getPageData({ pageIndex })`).
 */

/** [x1, y1, x2, y2] */
export type Rect = [number, number, number, number];

/** A character as produced by Zotero's pdf.js fork (`getPageData`). */
export interface PDFChar {
  /** Displayed character */
  c: string;
  /** Unicode value (ligatures may be decomposed) */
  u?: string;
  rect: Rect;
  inlineRect?: Rect;
  rotation?: number;
  spaceAfter?: boolean;
  lineBreakAfter?: boolean;
  paragraphBreakAfter?: boolean;
  ignorable?: boolean;
}

export interface PageData {
  /** [x1, y1, x2, y2] page box */
  viewBox: Rect;
  chars: PDFChar[];
}

export interface DocumentData {
  pages: PageData[];
  /** Page labels if known (index → label) */
  pageLabels?: string[];
}

/** Zotero annotation position (subset that we use). */
export interface AnnotationPosition {
  pageIndex: number;
  rects?: Rect[];
  nextPageRects?: Rect[];
  paths?: number[][];
  width?: number;
  rotation?: number;
  fontSize?: number;
  [key: string]: unknown;
}

export type AnnotationType =
  "highlight" | "underline" | "note" | "text" | "image" | "ink";

/** Minimal view of a Zotero annotation (`Zotero.Annotations.toJSONSync`). */
export interface AnnotationInput {
  key: string;
  type: AnnotationType;
  text?: string;
  pageLabel?: string;
  position: AnnotationPosition;
}

/**
 * How confident we are about the new location:
 * - exact: the same (normalized) text was found, or all anchors agree
 * - fuzzy: approximately matched (text changed a little)
 * - weak: a location was found, but with low confidence
 * - unmatched: nothing found; the original geometry was kept
 */
export type MatchStatus = "exact" | "fuzzy" | "weak" | "unmatched";

/** A piece of text with some context, to show what was matched */
export interface Excerpt {
  before: string;
  match: string;
  after: string;
}

export interface TransferResult {
  key: string;
  status: MatchStatus;
  /** Similarity score in [0, 1] */
  score: number;
  position: AnnotationPosition;
  sortIndex: string;
  pageLabel?: string;
  /** New highlighted text (highlight/underline only) */
  text?: string;
  /** Human readable explanation */
  message?: string;
  /** The text at (or around) the annotation, in the old and new versions */
  oldExcerpt?: Excerpt;
  newExcerpt?: Excerpt;
}
