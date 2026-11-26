/**
 * Loads PDFs in Node with the pdf.js fork bundled with Zotero (so that the
 * char data is exactly the one used by the Zotero reader).
 *
 * The fork is extracted from the installed Zotero application (set
 * ZOTERO_APP, default /Applications/Zotero.app) into .scaffold/zotero-pdfjs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { DocumentData } from "../src/core/types.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CACHE = join(ROOT, ".scaffold", "zotero-pdfjs");
const BUILD = join(CACHE, "resource", "reader", "pdf", "build");

function omniPath(): string | null {
  const app = process.env.ZOTERO_APP ?? "/Applications/Zotero.app";
  for (const p of [
    join(app, "Contents", "Resources", "app", "omni.ja"), // macOS
    join(app, "app", "omni.ja"), // Linux tarball
    join(app, "omni.ja"),
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function pdfjsAvailable(): boolean {
  return existsSync(join(BUILD, "pdf.mjs")) || omniPath() !== null;
}

let pdfjs: any = null;

async function load() {
  if (pdfjs) return pdfjs;
  if (!existsSync(join(BUILD, "pdf.mjs"))) {
    const omni = omniPath();
    if (!omni) throw new Error("Zotero not found (set ZOTERO_APP)");
    mkdirSync(CACHE, { recursive: true });
    try {
      execFileSync("unzip", [
        "-qo",
        omni,
        "resource/reader/pdf/build/*",
        "-d",
        CACHE,
      ]);
    } catch {
      // unzip complains about omni.ja's non-standard layout but extracts
    }
  }
  const g = globalThis as any;
  g.DOMMatrix ??= class {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    e = 0;
    f = 0;
  };
  g.Path2D ??= class {};
  g.ImageData ??= class {};
  const warn = console.log;
  pdfjs = await import(pathToFileURL(join(BUILD, "pdf.mjs")).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    join(BUILD, "pdf.worker.mjs"),
  ).href;
  console.log = warn;
  return pdfjs;
}

export async function loadDocument(path: string): Promise<DocumentData> {
  const lib = await load();
  const data = new Uint8Array(readFileSync(path));
  const doc = await lib.getDocument({ data, verbosity: 0 }).promise;
  try {
    const pages = [];
    for (let i = 0; i < doc.numPages; i++) {
      const d = await doc.getPageData({ pageIndex: i });
      pages.push({ viewBox: d.viewBox, chars: d.chars });
    }
    // Same labels as the Zotero reader (computed if the PDF has none)
    const labels: string[] | null = await (
      doc.getPageLabels2?.() ?? doc.getPageLabels()
    ).catch(() => null);
    return { pages, pageLabels: labels ?? undefined };
  } finally {
    await doc.destroy();
  }
}
