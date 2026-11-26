import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rewriteNoteHTML } from "../src/core/notes.ts";

const OLD = "http://zotero.org/users/1/items/OLDATTCH";
const NEW = "http://zotero.org/users/1/items/NEWATTCH";
const PARENT = "http://zotero.org/users/1/items/PARENT01";

const enc = (x: unknown) => encodeURIComponent(JSON.stringify(x));
const ann = (key: string, uri = OLD) => ({
  attachmentURI: uri,
  annotationKey: key,
  color: "#ffd400",
  pageLabel: "3",
  position: { pageIndex: 2, rects: [[1, 2, 3, 4]] },
  citationItem: { uris: [PARENT], locator: "3" },
});
const cit = {
  citationItems: [{ uris: [PARENT], locator: "3" }],
  properties: {},
};

const ctx = {
  oldAttachmentURI: OLD,
  newAttachmentURI: NEW,
  oldAttachmentKey: "OLDATTCH",
  newAttachmentKey: "NEWATTCH",
  annotations: new Map([
    [
      "ANNOT001",
      {
        newKey: "ANNOT001",
        position: { pageIndex: 4, rects: [[5, 6, 7, 8]] as any },
        oldPageLabel: "3",
        pageLabel: "5",
      },
    ],
  ]),
};

describe("note rewriting", () => {
  it("updates moved annotations and their citations", () => {
    const html =
      `<div data-schema-version="9"><p><span class="highlight" data-annotation="${enc(ann("ANNOT001"))}">“Text”</span> ` +
      `<span class="citation" data-citation="${enc(cit)}">(Doe, 2020, p. 3)</span></p>` +
      `<p><span class="highlight" data-annotation="${enc(ann("OTHER001"))}">“Other”</span> ` +
      `<span class="citation" data-citation="${enc(cit)}">(Doe, 2020, p. 3)</span></p></div>`;
    const r = rewriteNoteHTML(html, ctx);
    assert.equal(r.annotations, 1);
    const attrs = [
      ...r.html.matchAll(/data-(annotation|citation)="([^"]*)"/g),
    ].map((m) => JSON.parse(decodeURIComponent(m[2])));
    assert.equal(attrs[0].attachmentURI, NEW);
    assert.deepEqual(attrs[0].position, {
      pageIndex: 4,
      rects: [[5, 6, 7, 8]],
    });
    assert.equal(attrs[0].pageLabel, "5");
    assert.equal(attrs[0].citationItem.locator, "5");
    assert.equal(attrs[1].citationItems[0].locator, "5");
    // Untouched: annotation not transferred, and its citation
    assert.equal(attrs[2].attachmentURI, OLD);
    assert.equal(attrs[3].citationItems[0].locator, "3");
    assert.ok(r.html.includes("“Other”"));
  });

  it("updates links to the attachment", () => {
    const html = `<p><a href="zotero://open-pdf/library/items/OLDATTCH?page=3&amp;annotation=ANNOT001">link</a> <a href="zotero://open-pdf/library/items/OLDATTCH">pdf</a></p>`;
    const r = rewriteNoteHTML(html, ctx);
    assert.equal(r.links, 2);
    assert.ok(
      r.html.includes(
        "zotero://open-pdf/library/items/NEWATTCH?page=5&amp;annotation=ANNOT001",
      ),
    );
    assert.ok(
      r.html.includes('href="zotero://open-pdf/library/items/NEWATTCH"'),
    );
  });

  it("leaves other notes unchanged", () => {
    const html = `<p>Nothing <span data-annotation="${enc(ann("ANNOT001", "http://zotero.org/users/1/items/ELSEWHER"))}">x</span></p>`;
    assert.equal(rewriteNoteHTML(html, ctx).html, html);
  });
});
