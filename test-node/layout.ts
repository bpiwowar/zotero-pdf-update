/**
 * A tiny text layout engine producing Zotero-like char data, to test the
 * transfer engine without PDF files.
 */
import type {
  DocumentData,
  PDFChar,
  PageData,
  Rect,
} from "../src/core/types.ts";

export interface Block {
  /** Paragraph text, or a "figure" (a box with labels and a caption) */
  text?: string;
  figure?: { height: number; labels: string[]; caption: string };
}

export interface LayoutOptions {
  width?: number; // text width
  left?: number;
  top?: number; // y of the first line (from the bottom)
  bottom?: number;
  fontSize?: number;
  charWidth?: number; // fixed advance (monospace-like) in font size units
  /** Hyphenate words longer than this when they do not fit */
  hyphenate?: number;
}

export interface Layout {
  doc: DocumentData;
  /** Figure boxes: page index and rect */
  figures: { pageIndex: number; rect: Rect }[];
}

export function layout(blocks: Block[], opts: LayoutOptions = {}): Layout {
  const {
    width = 300,
    left = 72,
    top = 720,
    bottom = 72,
    fontSize = 10,
    charWidth = 0.5,
    hyphenate = 0,
  } = opts;
  const adv = fontSize * charWidth;
  const lineHeight = fontSize * 1.2;
  const pages: PageData[] = [];
  const figures: Layout["figures"] = [];
  let page: PageData = newPage();
  let y = top;

  function newPage(): PageData {
    const p = { viewBox: [0, 0, 612, 792] as Rect, chars: [] as PDFChar[] };
    pages.push(p);
    return p;
  }
  function ensure(h: number) {
    if (y - h < bottom) {
      page = newPage();
      y = top;
    }
  }
  function emitLine(words: string[], hyphen: boolean, last: boolean) {
    ensure(lineHeight);
    let x = left;
    const rectFor = (): Rect => [
      x,
      y - fontSize * 0.2,
      x + adv,
      y + fontSize * 0.8,
    ];
    words.forEach((w, wi) => {
      for (let i = 0; i < w.length; i++) {
        const ch: PDFChar = { c: w[i], u: w[i], rect: rectFor() };
        ch.inlineRect = ch.rect;
        if (i === w.length - 1 && wi < words.length - 1) ch.spaceAfter = true;
        page.chars.push(ch);
        x += adv;
      }
      x += adv; // space
    });
    if (hyphen) {
      x -= adv;
      const ch: PDFChar = { c: "-", u: "-", rect: rectFor(), ignorable: true };
      ch.inlineRect = ch.rect;
      page.chars.push(ch);
    }
    const lastChar = page.chars[page.chars.length - 1];
    lastChar.lineBreakAfter = true;
    if (last) lastChar.paragraphBreakAfter = true;
    y -= lineHeight;
  }
  const maxChars = Math.floor(width / adv);

  for (const block of blocks) {
    if (block.figure) {
      const f = block.figure;
      ensure(f.height + 2 * lineHeight);
      const rect: Rect = [left, y - f.height, left + width, y];
      figures.push({ pageIndex: pages.length - 1, rect });
      // Labels inside the figure, one per "row"
      const saveY = y;
      y -= lineHeight;
      for (const label of f.labels) {
        emitLine(label.split(" "), false, true);
      }
      y = saveY - f.height - lineHeight * 0.5;
      emitLine(f.caption.split(" "), false, true);
      y -= lineHeight * 0.5;
      continue;
    }
    const words = block.text!.split(/\s+/).filter(Boolean);
    let line: string[] = [];
    let len = 0;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const need = len ? len + 1 + w.length : w.length;
      if (need <= maxChars) {
        line.push(w);
        len = need;
        continue;
      }
      const room = maxChars - (len ? len + 1 : 0) - 1;
      if (
        hyphenate &&
        w.length >= hyphenate &&
        room >= 3 &&
        w.length - room >= 3
      ) {
        line.push(w.slice(0, room));
        emitLine(line, true, false);
        line = [w.slice(room)];
        len = w.length - room;
        continue;
      }
      emitLine(line, false, false);
      line = [w];
      len = w.length;
    }
    if (line.length) emitLine(line, false, true);
    y -= lineHeight * 0.5;
  }
  return { doc: { pages }, figures };
}
