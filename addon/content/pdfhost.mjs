/* global window, Event */
// Loads PDFs with the pdf.js fork bundled with the Zotero reader, which
// provides the same char data (`getPageData`) as the one used to create
// annotations in the reader.
import * as pdfjs from "resource://zotero/reader/pdf/build/pdf.mjs";

pdfjs.GlobalWorkerOptions.workerSrc =
  "resource://zotero/reader/pdf/build/pdf.worker.mjs";

/**
 * @param {ArrayBuffer} buf PDF file content
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<string>} JSON of { pages: [{ viewBox, chars }], pageLabels }
 */
async function loadPDF(buf, onProgress) {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    verbosity: 0,
  }).promise;
  try {
    const pages = [];
    for (let i = 0; i < doc.numPages; i++) {
      const { viewBox, chars } = await doc.getPageData({ pageIndex: i });
      pages.push({ viewBox, chars });
      onProgress?.(i + 1, doc.numPages);
    }
    let pageLabels = null;
    try {
      pageLabels = await (doc.getPageLabels2?.() ?? doc.getPageLabels());
    } catch {
      // ignore: labels are optional
    }
    return JSON.stringify({ pages, pageLabels: pageLabels ?? undefined });
  } finally {
    await doc.destroy();
  }
}

window.pdfUpdateLoadPDF = loadPDF;
window.pdfUpdateReady = true;
window.dispatchEvent(new Event("pdfupdate-ready"));
