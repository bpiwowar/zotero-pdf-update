import { assert } from "chai";
import { PAPER_V1, PAPER_V2 } from "./fixtures/pdfs";
import { loadDocuments } from "../src/zotero/pdf";
import {
  applyTransfer,
  prepareTransfer,
  transferAnnotations,
} from "../src/zotero/transfer";
import { DocText, normalizeString } from "../src/core/text";
import {
  getRectsFromChars,
  getSortIndex,
  getTextFromChars,
  unionRects,
} from "../src/core/geometry";
import type { PDFChar, Rect } from "../src/core/types";

async function importPDF(base64: string, name: string, parentItemID: number) {
  const path = PathUtils.join(Zotero.getTempDirectory().path, name);
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await IOUtils.write(path, bytes);
  return Zotero.Attachments.importFromFile({
    file: path,
    parentItemID,
  } as any) as Promise<Zotero.Item>;
}

function phraseChars(doc: DocText, phrase: string): PDFChar[] {
  const norm = normalizeString(phrase);
  const i = doc.text.indexOf(norm);
  assert.isAtLeast(i, 0, `phrase not found: ${phrase}`);
  const [g0, g1] = doc.gidRange(i, i + norm.length)!;
  const chars = [];
  for (let g = g0; g <= g1; g++) chars.push(doc.char(g));
  return chars;
}

describe("annotation transfer", function () {
  this.timeout(60000);
  let parent: Zotero.Item;
  let v1: Zotero.Item;
  let v2: Zotero.Item;
  let note: Zotero.Item;
  const keys: Record<string, string> = {};

  before(async function () {
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Quantum Gardening");
    await parent.saveTx();
    v1 = await importPDF(PAPER_V1, "paper-v1.pdf", parent.id);
    v2 = await importPDF(PAPER_V2, "paper-v2.pdf", parent.id);

    const [data] = await loadDocuments([v1]);
    const doc = new DocText(data);
    const page = data.pages[0];
    const annotations: any[] = [];
    const add = (name: string, json: any) => {
      keys[name] = Zotero.DataObjectUtilities.generateKey();
      const a = {
        key: keys[name],
        color: "#ffd400",
        comment: `comment ${name}`,
        pageLabel: "1",
        ...json,
      };
      a.sortIndex = getSortIndex(page, a.position);
      annotations.push(a);
    };
    for (const [name, phrase] of [
      ["kept", "slow waltzes over energetic marches"],
      ["modified", "relies on a calibrated microphone array"],
      ["removed", "Each session lasts exactly forty minutes."],
    ]) {
      const chars = phraseChars(doc, phrase);
      add(name, {
        type: "highlight",
        text: getTextFromChars(chars),
        position: { pageIndex: 0, rects: getRectsFromChars(chars) },
      });
    }
    // Image: the figure (between its two labels), ink: underline a word
    const labels = [
      ...phraseChars(doc, "happiness index"),
      ...phraseChars(doc, "weeks of music"),
    ];
    const box = unionRects(labels.map((c) => c.rect))!;
    add("figure", {
      type: "image",
      position: {
        pageIndex: 0,
        rects: [[box[0] - 10, box[1] - 5, box[2] + 20, box[3] + 5] as Rect],
      },
    });
    const word = unionRects(phraseChars(doc, "turnips").map((c) => c.rect))!;
    add("ink", {
      type: "ink",
      position: {
        pageIndex: 0,
        width: 2,
        paths: [[word[0], word[1] - 1, word[2], word[1] - 1]],
      },
    });
    for (const a of annotations) {
      await Zotero.Annotations.saveFromJSON(v1, a);
    }

    // A note quoting the annotations, created by Zotero's own serializer
    const { html } = Zotero.EditorInstanceUtilities.serializeAnnotations(
      annotations.map((a) => ({ ...a, id: a.key, attachmentItemID: v1.id })),
    );
    note = new Zotero.Item("note");
    note.parentID = parent.id;
    note.setNote(`<div data-schema-version="9">${html}</div>`);
    await note.saveTx();
  });

  after(async function () {
    await parent?.eraseTx();
  });

  it("moves the annotations to the new version", async function () {
    const report = await transferAnnotations(v1, v2, {
      mode: "move",
      updateNotes: true,
      tagUncertain: true,
      tagPrefix: "pdf-update",
    });
    const status = Object.fromEntries(
      report.annotations.map((a) => [
        Object.keys(keys).find((k) => keys[k] === a.oldKey),
        a.status,
      ]),
    );
    const dump = JSON.stringify(
      report.annotations.map((a) => [a.type, a.status, a.score, a.message]),
    );

    assert.lengthOf(v1.getAnnotations(), 0);
    assert.lengthOf(v2.getAnnotations(), 5);
    assert.equal(status.kept, "exact", dump);
    assert.equal(status.figure, "exact", dump);
    assert.equal(status.ink, "exact", dump);
    assert.include(["fuzzy", "weak"], status.modified, dump);
    assert.equal(status.removed, "unmatched", dump);

    const get = (name: string) =>
      Zotero.Items.getByLibraryAndKey(v2.libraryID, keys[name]) as Zotero.Item;
    // Moved: same keys, comments kept, new texts
    assert.equal(get("kept").parentID, v2.id);
    assert.equal(get("kept").annotationComment, "comment kept");
    assert.equal(
      get("kept").annotationText,
      "slow waltzes over energetic marches",
    );
    assert.include(
      get("modified").annotationText,
      "calibrated microphone array",
    );
    assert.isTrue(get("removed").hasTag("pdf-update:unmatched"));
    assert.isFalse(get("kept").hasTag("pdf-update:unmatched"));

    // The figure box still surrounds the figure labels
    const [data2] = await loadDocuments([v2]);
    const doc2 = new DocText(data2);
    const labels = unionRects(
      phraseChars(doc2, "happiness index").map((c) => c.rect),
    )!;
    const [x1, y1, x2, y2] = JSON.parse(get("figure").annotationPosition)
      .rects[0] as Rect;
    assert.isTrue(
      x1 <= labels[0] && y1 <= labels[1] && x2 >= labels[2] && y2 >= labels[3],
    );

    // The ink underline is still under "turnips"
    const turnips = unionRects(
      phraseChars(doc2, "turnips").map((c) => c.rect),
    )!;
    const path = JSON.parse(get("ink").annotationPosition).paths[0] as number[];
    assert.closeTo(path[0], turnips[0], 1);
    assert.closeTo(path[1], turnips[1] - 1, 1);

    // The images of image/ink annotations were rendered
    assert.isTrue(await Zotero.Annotations.hasCacheImage(get("figure")));

    // The note now points to the new PDF
    const html = note.getNote();
    assert.equal(report.notesUpdated, 1);
    assert.include(html, encodeURIComponent(Zotero.URI.getItemURI(v2)));
    assert.notInclude(html, encodeURIComponent(Zotero.URI.getItemURI(v1)));
  });

  it("copies annotations and can clear the target first", async function () {
    try {
      await copyTest();
    } catch (e: any) {
      throw new Error(`${e?.message ?? e} ${e?.stack ?? ""}`, { cause: e });
    }
  });

  async function copyTest() {
    // Copy back from v2 to v1, then again with clearTarget
    let report = await transferAnnotations(v2, v1, {
      mode: "copy",
      updateNotes: false,
      tagUncertain: false,
      tagPrefix: "pdf-update",
    });
    assert.lengthOf(v1.getAnnotations(), 5);
    assert.lengthOf(v2.getAnnotations(), 5);
    assert.notEqual(report.annotations[0].newKey, report.annotations[0].oldKey);

    report = await transferAnnotations(v2, v1, {
      mode: "copy",
      updateNotes: false,
      tagUncertain: false,
      tagPrefix: "pdf-update",
      clearTarget: true,
    });
    assert.equal(report.removedFromTarget, 5);
    assert.lengthOf(v1.getAnnotations(), 5);
  }

  it("applies the review decisions", async function () {
    // v1 has copies of the annotations (previous test): copy them to v2,
    // replacing what is there
    const plan = await prepareTransfer(v1, v2, {
      mode: "copy",
      updateNotes: false,
      tagUncertain: true,
      tagPrefix: "pdf-update",
      clearTarget: true,
    });
    const byText = (t: string) =>
      plan.annotations.find((a) => a.oldText?.includes(t))!;
    const modified = byText("microphone");
    const removed = byText("forty minutes");
    assert.notEqual(modified.status, "exact");
    assert.equal(modified.decision, "review");
    assert.equal(byText("waltzes").decision, "validate");

    const report = await applyTransfer(
      plan,
      new Map([
        [modified.oldKey, "validate"],
        [removed.oldKey, "discard"],
      ]),
    );
    assert.equal(report.transferred, 4);
    assert.equal(report.discarded, 1);
    const annotations = v2.getAnnotations();
    assert.lengthOf(annotations, 4);
    const m = annotations.find((a) =>
      a.annotationText?.includes("microphone"),
    )!;
    assert.isEmpty(
      m.getTags().filter((t) => t.tag.startsWith("pdf-update:")),
      "validated annotations have no review tag",
    );
    assert.isUndefined(
      annotations.find((a) => a.annotationText?.includes("forty")),
    );
  });

  it("moves the annotations and keeps copies on the old version", async function () {
    // v2 has 4 annotations (previous test): move them back to v1 (emptied)
    // keeping copies on v2
    const keysBefore = v2
      .getAnnotations()
      .map((a) => a.key)
      .sort();
    const positionsBefore = v2
      .getAnnotations()
      .map((a) => a.annotationPosition)
      .sort();
    const report = await transferAnnotations(v2, v1, {
      mode: "keep",
      updateNotes: false,
      tagUncertain: true,
      tagPrefix: "pdf-update",
      clearTarget: true,
    });
    assert.equal(report.transferred, 4);
    assert.equal(report.kept, 4);
    // Originals (same keys) are now on v1
    assert.deepEqual(
      v1
        .getAnnotations()
        .map((a) => a.key)
        .sort(),
      keysBefore,
    );
    // Copies with the original geometry and no review tags stay on v2
    const copies = v2.getAnnotations();
    assert.lengthOf(copies, 4);
    assert.deepEqual(
      copies.map((a) => a.annotationPosition).sort(),
      positionsBefore,
    );
    for (const c of copies) {
      assert.notInclude(keysBefore, c.key);
      assert.isEmpty(
        c.getTags().filter((t) => t.tag.startsWith("pdf-update:")),
      );
    }
  });
});
