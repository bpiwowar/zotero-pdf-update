/**
 * Rewriting Zotero notes so that the annotations they quote point to the new
 * PDF.
 *
 * Notes embed annotations as
 *   <span class="highlight" data-annotation="URI-encoded JSON">…</span>
 *   <img data-attachment-key="…" data-annotation="URI-encoded JSON"/>
 * followed by a citation
 *   <span class="citation" data-citation="URI-encoded JSON">…</span>
 * where the annotation JSON holds `attachmentURI`, `annotationKey`,
 * `position`, `pageLabel` and `citationItem` ({ uris, locator }).
 *
 * Notes may also contain zotero://open-pdf links to the attachment.
 *
 * The HTML is modified with targeted attribute substitutions (not
 * re-serialized) to leave the rest of the note untouched.
 */
import type { AnnotationPosition } from "./types.ts";

export interface MovedAnnotation {
  newKey: string;
  position: AnnotationPosition;
  oldPageLabel?: string;
  pageLabel?: string;
}

export interface NoteRewriteContext {
  oldAttachmentURI: string;
  newAttachmentURI: string;
  oldAttachmentKey: string;
  newAttachmentKey: string;
  /** Parent item URIs (when the new PDF belongs to another item) */
  oldParentURI?: string;
  newParentURI?: string;
  /** Old annotation key → new data */
  annotations: Map<string, MovedAnnotation>;
}

export interface NoteRewriteResult {
  html: string;
  /** Number of annotation references that were updated */
  annotations: number;
  /** Number of links that were updated */
  links: number;
}

const ATTR = /data-(annotation|citation)="([^"]*)"/g;

function decode(value: string): any {
  try {
    return JSON.parse(decodeURIComponent(value));
  } catch {
    return null;
  }
}

function encode(value: unknown) {
  return encodeURIComponent(JSON.stringify(value));
}

/** Updates the citation item of an annotation (locator and parent URI) */
function updateCitationItem(
  item: any,
  ctx: NoteRewriteContext,
  moved: MovedAnnotation,
) {
  if (!item || typeof item !== "object") return;
  if (
    moved.pageLabel !== undefined &&
    (item.locator === undefined || item.locator === moved.oldPageLabel)
  ) {
    item.locator = moved.pageLabel;
  }
  if (ctx.oldParentURI && ctx.newParentURI && Array.isArray(item.uris)) {
    item.uris = item.uris.map((u: string) =>
      u === ctx.oldParentURI ? ctx.newParentURI : u,
    );
  }
}

export function rewriteNoteHTML(
  html: string,
  ctx: NoteRewriteContext,
): NoteRewriteResult {
  let annotations = 0;
  let links = 0;
  // The last updated annotation, to update the citation that follows it
  let lastMoved: { moved: MovedAnnotation; end: number } | null = null;

  html = html.replace(
    ATTR,
    (match, kind: string, value: string, offset: number) => {
      const data = decode(value);
      if (!data) return match;
      if (kind === "annotation") {
        if (data.attachmentURI !== ctx.oldAttachmentURI) return match;
        const moved = ctx.annotations.get(data.annotationKey);
        if (!moved) return match;
        data.attachmentURI = ctx.newAttachmentURI;
        data.annotationKey = moved.newKey;
        data.position = moved.position;
        if (moved.pageLabel !== undefined) data.pageLabel = moved.pageLabel;
        updateCitationItem(data.citationItem, ctx, moved);
        annotations++;
        lastMoved = { moved, end: offset + match.length };
        return `data-annotation="${encode(data)}"`;
      }
      // Citation: only the one directly following an updated annotation
      // (same paragraph)
      const prev = lastMoved as { moved: MovedAnnotation; end: number } | null;
      lastMoved = null;
      if (!prev) return match;
      const between = html.slice(prev.end, offset);
      if (/<\/(p|li|h\d|blockquote|div)>/i.test(between)) return match;
      if (!Array.isArray(data.citationItems)) return match;
      for (const item of data.citationItems) {
        updateCitationItem(item, ctx, prev.moved);
      }
      return `data-citation="${encode(data)}"`;
    },
  );

  // Note-level citation metadata (only matters if the parent changed)
  if (annotations && ctx.oldParentURI && ctx.newParentURI) {
    html = html.replace(/data-citation-items="([^"]*)"/, (match, value) => {
      const items = decode(value);
      if (!Array.isArray(items)) return match;
      for (const item of items) {
        if (Array.isArray(item.uris) && item.uris.includes(ctx.oldParentURI)) {
          // Keep the old URI as well: other citations may still use it
          item.uris = [...item.uris, ctx.newParentURI];
        }
      }
      return `data-citation-items="${encode(items)}"`;
    });
  }

  // zotero://open-pdf/library/items/KEY?page=…&annotation=…
  // zotero://open-pdf/groups/ID/items/KEY?…
  const linkRe = new RegExp(
    `(zotero://open-pdf/(?:library|groups/\\d+)/items/)${ctx.oldAttachmentKey}((?:\\?[^"'\\s<>]*)?)`,
    "g",
  );
  html = html.replace(linkRe, (_m, prefix: string, query: string) => {
    links++;
    const params = new URLSearchParams(
      query.replace(/^\?/, "").replace(/&amp;/g, "&"),
    );
    const key = params.get("annotation");
    const moved = key ? ctx.annotations.get(key) : undefined;
    if (moved) {
      params.set("annotation", moved.newKey);
      if (params.has("page")) {
        params.set(
          "page",
          moved.pageLabel ?? String(moved.position.pageIndex + 1),
        );
      }
    }
    const q = params.toString();
    const amp = query.includes("&amp;") ? "&amp;" : "&";
    return `${prefix}${ctx.newAttachmentKey}${q ? "?" + q.replace(/&/g, amp) : ""}`;
  });

  return { html, annotations, links };
}
