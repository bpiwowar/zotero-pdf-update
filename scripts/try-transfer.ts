/**
 * Dev tool: runs the transfer engine on two PDF files, outside Zotero.
 *
 *   node scripts/try-transfer.ts OLD.pdf NEW.pdf [options]
 *
 * Options:
 *   --zotero-key KEY     also transfer the annotations of the Zotero
 *                        attachment KEY (read from a copy of zotero.sqlite)
 *   --zotero-dir DIR     Zotero data directory (default ~/Zotero)
 *   --synthetic N        generate N synthetic annotations of each kind
 *                        (highlights, ink underlines, image boxes) on OLD
 *                        and check where they land in NEW (default 100)
 *   --seed S             random seed (default 1)
 *   --json OUT           dump the results as JSON (for debug rendering)
 *   --verbose            print every annotation
 */
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { loadDocument } from "../test-node/pdfjs.ts";
import { Transferer } from "../src/core/transfer.ts";
import { DocText, normalizeString } from "../src/core/text.ts";
import {
  getRectsFromChars,
  getTextFromChars,
  rectsIntersect,
  getPositionBoundingRect,
  expandRect,
} from "../src/core/geometry.ts";
import type {
  AnnotationInput,
  AnnotationType,
  Rect,
  TransferResult,
} from "../src/core/types.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "zotero-key": { type: "string" },
    "zotero-dir": { type: "string", default: join(homedir(), "Zotero") },
    synthetic: { type: "string", default: "100" },
    seed: { type: "string", default: "1" },
    json: { type: "string" },
    verbose: { type: "boolean", default: false },
  },
});
if (positionals.length !== 2) {
  console.error(
    "usage: node scripts/try-transfer.ts OLD.pdf NEW.pdf [options]",
  );
  process.exit(1);
}

const TYPES = ["highlight", "underline", "note", "text", "image", "ink"];

function zoteroAnnotations(key: string, dir: string): AnnotationInput[] {
  // Zotero keeps an exclusive lock on its database: work on a copy
  const tmp = mkdtempSync(join(tmpdir(), "pdfupdate-"));
  copyFileSync(join(dir, "zotero.sqlite"), join(tmp, "z.sqlite"));
  const db = new DatabaseSync(join(tmp, "z.sqlite"), { readOnly: true });
  const rows = db
    .prepare(
      `SELECT i.key, n.type, n.text, n.pageLabel, n.position
       FROM itemAnnotations n JOIN items i ON i.itemID = n.itemID
       JOIN items p ON p.itemID = n.parentItemID WHERE p.key = ?`,
    )
    .all(key) as any[];
  return rows.map((r) => ({
    key: r.key,
    type: TYPES[r.type - 1] as AnnotationType,
    text: r.text ?? undefined,
    pageLabel: r.pageLabel ?? undefined,
    position: JSON.parse(r.position),
  }));
}

// Deterministic PRNG
let seed = Number(values.seed);
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const randInt = (n: number) => Math.floor(rand() * n);

interface Synthetic {
  annotation: AnnotationInput;
  /** Check of the result; returns null if OK, or an error message */
  check: (r: TransferResult) => string | null;
  /** Whether the content still exists in the new version */
  expectFound: boolean;
}

function synthetic(
  oldDoc: DocText,
  newDoc: DocText,
  wordMap: Int32Array,
  n: number,
): Synthetic[] {
  const out: Synthetic[] = [];
  const words = oldDoc.words;
  const wordsIn = (doc: DocText, page: number, r: Rect) =>
    doc.words.filter((w) => w.pageIndex === page && rectsIntersect(r, w.rect));

  // Highlights: random runs of 1-40 words on a single page
  for (let k = 0; k < n; k++) {
    const len = 1 + randInt(rand() < 0.3 ? 3 : 40);
    const a = randInt(words.length - len);
    const b = a + len - 1;
    if (words[a].pageIndex !== words[b].pageIndex) continue;
    const range = oldDoc.gidRange(words[a].start, words[b].end)!;
    const chars = [];
    for (let g = range[0]; g <= range[1]; g++) chars.push(oldDoc.char(g));
    const text = getTextFromChars(chars);
    const norm = normalizeString(text);
    const occurrences = newDoc.text.split(norm).length - 1;
    out.push({
      annotation: {
        key: `H${k}`,
        type: "highlight",
        text,
        position: {
          pageIndex: words[a].pageIndex,
          rects: getRectsFromChars(chars),
        },
      },
      expectFound: occurrences > 0,
      check: (r) => {
        if (occurrences === 0) return null;
        if (normalizeString(r.text ?? "") !== norm) {
          return `text differs: ${JSON.stringify(r.text)}`;
        }
        return null;
      },
    });
  }

  // Ink underlines under a random word (of ≥ 4 letters)
  for (let k = 0; k < n; k++) {
    const w = words[randInt(words.length)];
    if (w.text.length < 4) continue;
    const y = w.rect[1] - 1.5;
    const context = words
      .slice(Math.max(0, words.indexOf(w) - 3), words.indexOf(w) + 4)
      .map((x) => x.text)
      .join(" ");
    const found = newDoc.text.includes(context);
    out.push({
      annotation: {
        key: `I${k}`,
        type: "ink",
        position: {
          pageIndex: w.pageIndex,
          width: 2,
          paths: [
            [w.rect[0], y, (w.rect[0] + w.rect[2]) / 2, y - 0.3, w.rect[2], y],
          ],
        },
      },
      expectFound: found,
      check: (r) => {
        if (!found) return null;
        const box = getPositionBoundingRect(r.position);
        const above = wordsIn(newDoc, r.position.pageIndex, [
          box[0] + 1,
          box[1],
          box[2] - 1,
          box[3] + 6,
        ]);
        return above.some((x) => x.text === w.text)
          ? null
          : `not under "${w.text}" (got ${above.map((x) => x.text).join(" ")})`;
      },
    });
  }

  // Image boxes around a group of lines: the box should still cover the
  // (new location of the) word at its center
  for (let k = 0; k < n; k++) {
    const w = words[randInt(words.length)];
    const box: Rect = [
      w.rect[0] - 2,
      w.rect[1] - 30,
      w.rect[2] + 80,
      w.rect[3] + 2,
    ];
    const inside = wordsIn(oldDoc, w.pageIndex, box);
    if (inside.length < 4) continue;
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    const center = inside.reduce((best, x) =>
      Math.hypot(
        (x.rect[0] + x.rect[2]) / 2 - cx,
        (x.rect[1] + x.rect[3]) / 2 - cy,
      ) <
      Math.hypot(
        (best.rect[0] + best.rect[2]) / 2 - cx,
        (best.rect[1] + best.rect[3]) / 2 - cy,
      )
        ? x
        : best,
    );
    const mapped = wordMap[oldDoc.words.indexOf(center)];
    const target = mapped >= 0 ? newDoc.words[mapped] : null;
    out.push({
      annotation: {
        key: `B${k}`,
        type: "image",
        position: { pageIndex: w.pageIndex, rects: [box] },
      },
      expectFound: !!target,
      check: (r) => {
        if (!target) return null;
        return r.position.pageIndex === target.pageIndex &&
          rectsIntersect(expandRect(r.position.rects![0], 1), target.rect)
          ? null
          : `does not cover "${center.text}"`;
      },
    });
  }
  return out;
}

const t0 = Date.now();
const [oldData, newData] = await Promise.all([
  loadDocument(positionals[0]),
  loadDocument(positionals[1]),
]);
const t1 = Date.now();
const transferer = new Transferer(oldData, newData);
const t2 = Date.now();
console.log(
  `Loaded in ${t1 - t0} ms, aligned in ${t2 - t1} ms ` +
    `(${oldData.pages.length} → ${newData.pages.length} pages, ` +
    `${Math.round(transferer.aligner.coverage * 100)}% words aligned)`,
);

const dump: unknown[] = [];
if (values["zotero-key"]) {
  const annotations = zoteroAnnotations(
    values["zotero-key"],
    values["zotero-dir"]!,
  );
  console.log(`\n== ${annotations.length} Zotero annotations`);
  for (const a of annotations) {
    const r = transferer.transfer(a);
    dump.push({ annotation: a, result: r });
    console.log(
      `[${r.status} ${r.score.toFixed(2)}] ${a.type} p${a.position.pageIndex + 1}→p${r.position.pageIndex + 1}` +
        (a.text ? `\n   old: ${a.text}\n   new: ${r.text}` : "") +
        (r.message ? `\n   ${r.message}` : ""),
    );
  }
}

const n = Number(values.synthetic);
if (n > 0) {
  const tests = synthetic(
    transferer.oldDoc,
    transferer.newDoc,
    transferer.aligner.wordMap,
    n,
  );
  const stats = new Map<
    string,
    { total: number; ok: number; status: Record<string, number> }
  >();
  const t3 = Date.now();
  for (const t of tests) {
    const r = transferer.transfer(t.annotation);
    const error = t.check(r);
    const kind =
      t.annotation.type + (t.expectFound ? "" : " (content removed)");
    const s = stats.get(kind) ?? { total: 0, ok: 0, status: {} };
    s.total++;
    if (!error) s.ok++;
    s.status[r.status] = (s.status[r.status] ?? 0) + 1;
    stats.set(kind, s);
    dump.push({ annotation: t.annotation, result: r, error });
    if (error || values.verbose) {
      console.log(
        `${error ? "FAIL" : "ok"} ${t.annotation.key} [${r.status} ${r.score.toFixed(2)}] ` +
          `p${t.annotation.position.pageIndex + 1}→p${r.position.pageIndex + 1}: ` +
          `${error ?? ""} ${t.annotation.text ? JSON.stringify(t.annotation.text.slice(0, 80)) : (r.message ?? "")}`,
      );
    }
  }
  console.log(`\n== Synthetic annotations (${Date.now() - t3} ms)`);
  for (const [kind, s] of stats) {
    console.log(`${kind}: ${s.ok}/${s.total} ok — ${JSON.stringify(s.status)}`);
  }
}
if (values.json) writeFileSync(values.json, JSON.stringify(dump, null, 1));
