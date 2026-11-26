/**
 * Transfer of the annotations of a PDF attachment to another one (a newer
 * version of the same document), within Zotero.
 *
 * Two phases: `prepareTransfer` locates the annotations in the new version
 * (nothing is modified), then `applyTransfer` saves them according to the
 * user's decisions (validate / keep for review / discard).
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

/**
 * - move: the annotations are moved (keeping their keys, so that notes,
 *   links and sync follow them)
 * - keep: moved as well, but a copy stays on the old version
 * - copy: copies are created on the new version (notes keep referring to
 *   the old one)
 */
export type TransferMode = "move" | "keep" | "copy";

/**
 * - validate: transfer, the location was checked (no review tag)
 * - review: transfer, with a review tag if the location is uncertain
 * - discard: do not transfer (in move/keep mode, it stays on the old PDF)
 */
export type Decision = "validate" | "review" | "discard";

export interface TransferOptions {
  /** Move the annotations (keeping their keys), possibly keeping a copy on
   * the old version, or copy them */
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
  comment?: string;
  color?: string;
  message?: string;
  oldExcerpt?: Excerpt;
  newExcerpt?: Excerpt;
  /** Default decision (from the status) */
  decision?: Decision;
}

export interface TransferPlan {
  source: Zotero.Item;
  target: Zotero.Item;
  options: TransferOptions;
  annotations: TransferredAnnotation[];
  /** old key → annotation item and its new location */
  results: Map<string, { item: Zotero.Item; result: TransferResult }>;
}

export interface TransferReport {
  source: Zotero.Item;
  target: Zotero.Item;
  annotations: (TransferredAnnotation & { decision?: Decision })[];
  transferred: number;
  discarded: number;
  /** Copies left on the old version ("keep" mode) */
  kept: number;
  notesUpdated: number;
  removedFromTarget: number;
}

export function defaultDecision(status: MatchStatus): Decision {
  return status === "exact" ? "validate" : "review";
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

/** Locates the annotations in the new version, without saving anything */
export async function prepareTransfer(
  source: Zotero.Item,
  target: Zotero.Item,
  options: TransferOptions,
): Promise<TransferPlan> {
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

  const plan: TransferPlan = {
    source,
    target,
    options,
    annotations: [],
    results: new Map(),
  };
  const toTransfer: Zotero.Item[] = [];
  for (const item of source.getAnnotations()) {
    const skip = item.annotationIsExternal
      ? "Stored in the PDF file (not a Zotero annotation)"
      : !TYPES.has(item.annotationType)
        ? `Unsupported type ${item.annotationType}`
        : null;
    if (skip) {
      plan.annotations.push({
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
  if (!toTransfer.length) return plan;

  progress("Reading the PDF files…", 0);
  const [oldData, newData] = await loadDocuments(
    [source, target],
    (file, page, total) =>
      progress(
        `Reading ${file ? "new" : "old"} PDF (page ${page}/${total})…`,
        Math.round(((file + page / total) / 2) * 80),
      ),
  );
  progress("Aligning the two versions…", 80);
  const transferer = new Transferer(oldData, newData);

  progress("Locating the annotations…", 90);
  for (const item of toTransfer) {
    const r = transferer.transfer(toInput(item));
    plan.results.set(item.key, { item, result: r });
    plan.annotations.push({
      oldKey: item.key,
      type: item.annotationType,
      status: r.status,
      score: r.score,
      oldPage: item.annotationPageLabel ?? "",
      newPage: r.pageLabel,
      oldText: item.annotationText ?? undefined,
      newText: r.text,
      comment: item.annotationComment ?? undefined,
      color: item.annotationColor ?? undefined,
      message: r.message,
      oldExcerpt: r.oldExcerpt,
      newExcerpt: r.newExcerpt,
      decision: defaultDecision(r.status),
    });
  }
  progress("Done", 100);
  return plan;
}

/**
 * Saves the transferred annotations
 * @param decisions old key → decision (default: from the status)
 */
export async function applyTransfer(
  plan: TransferPlan,
  decisions: Map<string, Decision> = new Map(),
): Promise<TransferReport> {
  const { source, target, options } = plan;
  const progress = options.onProgress ?? (() => {});
  const report: TransferReport = {
    source,
    target,
    annotations: [],
    transferred: 0,
    discarded: 0,
    kept: 0,
    notesUpdated: 0,
    removedFromTarget: 0,
  };
  if (options.clearTarget) {
    progress("Removing the annotations of the new version…", 0);
    report.removedFromTarget = await removeAnnotations(target);
  }

  progress("Saving…", 10);
  const moved = new Map<string, MovedAnnotation>();
  const tags = ["fuzzy", "weak", "unmatched"].map(
    (s) => `${options.tagPrefix}:${s}`,
  );
  // One transaction per annotation (like Zotero.Annotations.saveFromJSON):
  // saving new annotations inside a single outer transaction can deadlock
  for (const entry of plan.annotations) {
    const planned = plan.results.get(entry.oldKey);
    if (!planned) {
      report.annotations.push(entry);
      continue;
    }
    const { item, result: r } = planned;
    const decision = decisions.get(entry.oldKey) ?? defaultDecision(r.status);
    if (decision === "discard") {
      report.discarded++;
      report.annotations.push({ ...entry, decision });
      continue;
    }
    if (options.mode === "keep") {
      // Copy left on the old version, with the original geometry
      const backup = copyAnnotation(item, source);
      backup.annotationPosition = item.annotationPosition;
      backup.annotationSortIndex = item.annotationSortIndex;
      backup.annotationPageLabel = item.annotationPageLabel;
      for (const tag of tags) backup.removeTag(tag);
      await backup.saveTx({ skipSelect: true } as any);
      report.kept++;
    }
    const annotation =
      options.mode === "copy" ? copyAnnotation(item, target) : item;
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
    // Validated annotations never keep a review tag
    for (const tag of tags) annotation.removeTag(tag);
    if (decision === "review" && options.tagUncertain && r.status !== "exact") {
      annotation.addTag(`${options.tagPrefix}:${r.status}`);
    }
    await annotation.saveTx({ skipSelect: true } as any);
    moved.set(item.key, {
      newKey: annotation.key,
      position: r.position,
      oldPageLabel: entry.oldPage,
      pageLabel: r.pageLabel,
    });
    report.transferred++;
    report.annotations.push({ ...entry, newKey: annotation.key, decision });
  }

  // Images of image/ink annotations must be rendered again
  progress("Rendering images…", 70);
  for (const [oldKey, m] of moved) {
    const type = plan.results.get(oldKey)!.item.annotationType;
    if (["image", "ink"].includes(type)) {
      await Zotero.Annotations.removeCacheImage({
        libraryID: target.libraryID,
        key: m.newKey,
      });
    }
  }
  const render = [
    ...(moved.size ? [target] : []),
    ...(report.kept ? [source] : []),
  ];
  for (const attachment of render) {
    try {
      await Zotero.PDFWorker.renderAttachmentAnnotations(attachment.id);
    } catch (e) {
      Zotero.logError(e as Error);
    }
  }

  if (options.updateNotes && moved.size) {
    progress("Updating notes…", 85);
    report.notesUpdated = await updateNotes(source, target, moved);
  }
  progress("Done", 100);
  return report;
}

/** prepareTransfer + applyTransfer with the default decisions */
export async function transferAnnotations(
  source: Zotero.Item,
  target: Zotero.Item,
  options: TransferOptions,
  decisions?: Map<string, Decision>,
): Promise<TransferReport> {
  const plan = await prepareTransfer(source, target, options);
  return applyTransfer(plan, decisions);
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
