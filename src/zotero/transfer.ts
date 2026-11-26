/**
 * Transfer of the annotations of a PDF attachment to another one (a newer
 * version of the same document), within Zotero.
 */
import { Transferer } from "../core/transfer";
import { rewriteNoteHTML, type MovedAnnotation } from "../core/notes";
import type {
  Excerpt,
  AnnotationInput,
  MatchStatus,
  TransferResult,
} from "../core/types";
import { loadDocuments } from "./pdf";

export type TransferMode = "move" | "copy";

export interface TransferOptions {
  /** Move the annotations (keeping their keys) or copy them */
  mode: TransferMode;
  /** Update the notes that quote the transferred annotations */
  updateNotes: boolean;
  /** Tag the annotations whose new location is uncertain */
  tagUncertain: boolean;
  /** Tag prefix, e.g. "pdf-update" → "pdf-update:fuzzy" */
  tagPrefix: string;
  /** Remove the annotations of the target first (development) */
  clearTarget?: boolean;
  onProgress?: (message: string, progress: number) => void;
}

export interface TransferredAnnotation {
  oldKey: string;
  newKey?: string;
  type: string;
  status: MatchStatus | "skipped";
  score: number;
  oldPage: string;
  newPage?: string;
  oldText?: string;
  newText?: string;
  message?: string;
  oldExcerpt?: Excerpt;
  newExcerpt?: Excerpt;
}

export interface TransferReport {
  source: Zotero.Item;
  target: Zotero.Item;
  annotations: TransferredAnnotation[];
  notesUpdated: number;
  removedFromTarget: number;
}

const TYPES = new Set([
  "highlight",
  "underline",
  "note",
  "text",
  "image",
  "ink",
]);

function toInput(item: Zotero.Item): AnnotationInput {
  return {
    key: item.key,
    type: item.annotationType as AnnotationInput["type"],
    text: item.annotationText ?? undefined,
    pageLabel: item.annotationPageLabel ?? undefined,
    position: JSON.parse(item.annotationPosition),
  };
}

/** Removes all the (non-external) annotations of an attachment */
export async function removeAnnotations(attachment: Zotero.Item) {
  const ids = attachment
    .getAnnotations()
    .filter((a) => !a.annotationIsExternal)
    .map((a) => a.id);
  if (ids.length) await Zotero.Items.erase(ids); // (transaction inside)
  return ids.length;
}

export async function transferAnnotations(
  source: Zotero.Item,
  target: Zotero.Item,
  options: TransferOptions,
): Promise<TransferReport> {
  const progress = options.onProgress ?? (() => {});
  if (!source.isPDFAttachment() || !target.isPDFAttachment()) {
    throw new Error("Both items must be PDF attachments");
  }
  if (source.libraryID !== target.libraryID) {
    throw new Error("Both attachments must be in the same library");
  }
  if (!target.library.editable) {
    throw new Error("The target library is read-only");
  }

  let removedFromTarget = 0;
  if (options.clearTarget) {
    removedFromTarget = await removeAnnotations(target);
  }

  const report: TransferReport = {
    source,
    target,
    annotations: [],
    notesUpdated: 0,
    removedFromTarget,
  };

  const items = source.getAnnotations();
  const toTransfer: Zotero.Item[] = [];
  for (const item of items) {
    const skip = item.annotationIsExternal
      ? "Stored in the PDF file (not a Zotero annotation)"
      : !TYPES.has(item.annotationType)
        ? `Unsupported type ${item.annotationType}`
        : null;
    if (skip) {
      report.annotations.push({
        oldKey: item.key,
        type: item.annotationType,
        status: "skipped",
        score: 0,
        oldPage: item.annotationPageLabel,
        oldText: item.annotationText ?? undefined,
        message: skip,
      });
    } else {
      toTransfer.push(item);
    }
  }
  if (!toTransfer.length) return report;

  progress("Reading the PDF files…", 0);
  const [oldData, newData] = await loadDocuments(
    [source, target],
    (file, page, total) =>
      progress(
        `Reading ${file ? "new" : "old"} PDF (page ${page}/${total})…`,
        Math.round(((file + page / total) / 2) * 60),
      ),
  );
  progress("Aligning the two versions…", 60);
  const transferer = new Transferer(oldData, newData);

  progress("Locating the annotations…", 70);
  const results = new Map<string, TransferResult>();
  for (const item of toTransfer) {
    results.set(item.key, transferer.transfer(toInput(item)));
  }

  progress("Saving…", 85);
  const moved = new Map<string, MovedAnnotation>();
  // One transaction per annotation (like Zotero.Annotations.saveFromJSON):
  // saving new annotations inside a single outer transaction can deadlock
  {
    for (const item of toTransfer) {
      const r = results.get(item.key)!;
      const annotation =
        options.mode === "move" ? item : copyAnnotation(item, target);
      annotation.parentID = target.id;
      annotation.annotationPosition = JSON.stringify(r.position);
      annotation.annotationSortIndex = r.sortIndex;
      if (r.pageLabel !== undefined) {
        annotation.annotationPageLabel = r.pageLabel;
      }
      if (
        r.text !== undefined &&
        ["highlight", "underline"].includes(item.annotationType)
      ) {
        annotation.annotationText = r.text;
      }
      if (options.tagUncertain) {
        for (const s of ["fuzzy", "weak", "unmatched"]) {
          annotation.removeTag(`${options.tagPrefix}:${s}`);
        }
        if (r.status !== "exact") {
          annotation.addTag(`${options.tagPrefix}:${r.status}`);
        }
      }
      await annotation.saveTx({ skipSelect: true } as any);
      moved.set(item.key, {
        newKey: annotation.key,
        position: r.position,
        oldPageLabel: item.annotationPageLabel,
        pageLabel: r.pageLabel,
      });
      report.annotations.push({
        oldKey: item.key,
        newKey: annotation.key,
        type: item.annotationType,
        status: r.status,
        score: r.score,
        oldPage: moved.get(item.key)!.oldPageLabel ?? "",
        newPage: r.pageLabel,
        oldText: toInput(item).text,
        newText: r.text,
        message: r.message,
        oldExcerpt: r.oldExcerpt,
        newExcerpt: r.newExcerpt,
      });
    }
  }

  // Images of image/ink annotations must be rendered again
  progress("Rendering images…", 90);
  for (const item of toTransfer) {
    if (["image", "ink"].includes(item.annotationType)) {
      const key = moved.get(item.key)!.newKey;
      await Zotero.Annotations.removeCacheImage({
        libraryID: target.libraryID,
        key,
      });
    }
  }
  try {
    await Zotero.PDFWorker.renderAttachmentAnnotations(target.id);
  } catch (e) {
    Zotero.logError(e as Error);
  }

  if (options.updateNotes) {
    progress("Updating notes…", 95);
    report.notesUpdated = await updateNotes(source, target, moved);
  }
  progress("Done", 100);
  return report;
}

function copyAnnotation(item: Zotero.Item, target: Zotero.Item): Zotero.Item {
  const copy = new Zotero.Item("annotation");
  copy.libraryID = target.libraryID;
  copy.parentID = target.id;
  copy.annotationType = item.annotationType;
  copy.annotationAuthorName = item.annotationAuthorName || "";
  copy.annotationComment = item.annotationComment;
  copy.annotationColor = item.annotationColor;
  if (["highlight", "underline"].includes(item.annotationType)) {
    copy.annotationText = item.annotationText;
  }
  copy.setTags(item.getTags().map((t) => ({ tag: t.tag, type: t.type ?? 0 })));
  return copy;
}

/** Notes that might refer to the source attachment */
async function candidateNotes(source: Zotero.Item): Promise<Zotero.Item[]> {
  const s = new Zotero.Search({ libraryID: source.libraryID } as any);
  s.addCondition("itemType", "is", "note");
  s.addCondition("note", "contains", source.key);
  const ids = await s.search();
  const notes = new Map<number, Zotero.Item>();
  for (const item of await Zotero.Items.getAsync(ids)) notes.set(item.id, item);
  // Child notes of the parent item, in case the search missed them
  const parent = source.parentItem;
  if (parent) {
    for (const item of Zotero.Items.get(parent.getNotes()))
      notes.set(item.id, item);
  }
  return [...notes.values()];
}

async function updateNotes(
  source: Zotero.Item,
  target: Zotero.Item,
  moved: Map<string, MovedAnnotation>,
): Promise<number> {
  const ctx = {
    oldAttachmentURI: Zotero.URI.getItemURI(source),
    newAttachmentURI: Zotero.URI.getItemURI(target),
    oldAttachmentKey: source.key,
    newAttachmentKey: target.key,
    oldParentURI:
      source.parentItem && source.parentID !== target.parentID
        ? Zotero.URI.getItemURI(source.parentItem)
        : undefined,
    newParentURI:
      target.parentItem && source.parentID !== target.parentID
        ? Zotero.URI.getItemURI(target.parentItem)
        : undefined,
    annotations: moved,
  };
  let updated = 0;
  for (const note of await candidateNotes(source)) {
    if (!note.isEditable()) continue;
    const html = note.getNote();
    const r = rewriteNoteHTML(html, ctx);
    if (r.html !== html) {
      note.setNote(r.html);
      await note.saveTx({ skipSelect: true } as any);
      updated++;
    }
  }
  return updated;
}
