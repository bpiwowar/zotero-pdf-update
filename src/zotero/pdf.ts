/**
 * Extraction of the PDF char data inside Zotero, using the pdf.js fork of
 * the Zotero reader (see addon/content/pdfhost.mjs).
 */
import { config } from "../../package.json";
import type { DocumentData } from "../core/types";

const HTML_NS = "http://www.w3.org/1999/xhtml";

type HostWindow = Window & {
  pdfUpdateReady?: boolean;
  pdfUpdateLoadPDF?: (
    buf: ArrayBuffer,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<string>;
};

/** Runs `fn` with a hidden page that has loaded pdf.js */
async function withHost<T>(fn: (host: HostWindow) => Promise<T>): Promise<T> {
  const win = Zotero.getMainWindow();
  const doc = win.document;
  const frame = doc.createElementNS(HTML_NS, "iframe") as HTMLIFrameElement;
  frame.style.display = "none";
  frame.src = `chrome://${config.addonRef}/content/pdfhost.html`;
  doc.documentElement!.appendChild(frame);
  try {
    // (the iframe's load event is not reliable in the XUL main window)
    const start = Date.now();
    while (!(frame.contentWindow as HostWindow | null)?.pdfUpdateReady) {
      if (Date.now() - start > 30000) {
        throw new Error("Timeout while loading pdf.js");
      }
      await Zotero.Promise.delay(50);
    }
    return await fn(frame.contentWindow as HostWindow);
  } finally {
    frame.remove();
  }
}

export async function loadDocuments(
  attachments: Zotero.Item[],
  onProgress?: (file: number, page: number, total: number) => void,
): Promise<DocumentData[]> {
  return withHost(async (host) => {
    const out: DocumentData[] = [];
    for (const [i, attachment] of attachments.entries()) {
      const path = await attachment.getFilePathAsync();
      if (!path) {
        throw new Error(`File of attachment ${attachment.key} not found`);
      }
      const bytes = await IOUtils.read(path);
      const json = await host.pdfUpdateLoadPDF!(
        new Uint8Array(bytes).buffer,
        (page, total) => onProgress?.(i, page, total),
      );
      out.push(JSON.parse(json));
    }
    return out;
  });
}
