import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { layout, type Block } from "./layout.ts";
import { DocText, normalizeString } from "../src/core/text.ts";
import { alignTokens } from "../src/core/diff.ts";
import { fuzzySearch } from "../src/core/fuzzy.ts";
import { Transferer } from "../src/core/transfer.ts";
import {
  getPositionBoundingRect,
  getRectsFromChars,
  getTextFromChars,
  rectsIntersect,
} from "../src/core/geometry.ts";
import type { AnnotationInput, DocumentData, Rect } from "../src/core/types.ts";

// Made-up text (no real document)
const P1 =
  "Quantum gardening explores how imaginary vegetables respond to carefully orchestrated melodies. " +
  "Early experiments with violet carrots suggested a surprising preference for slow waltzes over energetic marches.";
const P2 =
  "We describe a reproducible protocol for measuring the happiness of turnips under controlled acoustic conditions. " +
  "The protocol relies on a calibrated microphone array and an extraordinarily patient research assistant.";
const P3 =
  "Results indicate that cucumbers remain indifferent to most musical genres, although jazz improvisation " +
  "produced a measurable increase in leaf curvature during the second week of observation.";
const P4 =
  "Future work will investigate whether pumpkins can distinguish between major and minor tonalities.";

function highlight(
  doc: DocumentData,
  phrase: string,
  key = "A",
): AnnotationInput {
  const t = new DocText(doc);
  const norm = normalizeString(phrase);
  const i = t.text.indexOf(norm);
  assert.ok(i >= 0, `phrase not found: ${phrase}`);
  const [g0, g1] = t.gidRange(i, i + norm.length)!;
  const chars = [];
  for (let g = g0; g <= g1; g++) chars.push(t.char(g));
  return {
    key,
    type: "highlight",
    text: getTextFromChars(chars),
    pageLabel: String(t.pageOf(g0) + 1),
    position: { pageIndex: t.pageOf(g0), rects: getRectsFromChars(chars) },
  };
}

function wordRect(doc: DocumentData, word: string, nth = 0) {
  const t = new DocText(doc);
  const w = t.words.filter((x) => x.text === word)[nth];
  assert.ok(w, `word not found: ${word}`);
  return w;
}

describe("text normalization", () => {
  it("normalizes ligatures, case, punctuation and hyphens", () => {
    assert.equal(
      normalizeString("Eﬃcient, “State-of-the-art” café"),
      "efficient stateoftheart cafe",
    );
    assert.equal(normalizeString("exam- ple"), "example");
  });

  it("joins words hyphenated at line ends", () => {
    const { doc } = layout([{ text: P2 }], { width: 150, hyphenate: 6 });
    const t = new DocText(doc);
    assert.ok(
      doc.pages[0].chars.some((c) => c.ignorable),
      "layout should hyphenate",
    );
    assert.ok(t.text.includes("extraordinarily patient research assistant"));
  });
});

describe("alignment", () => {
  it("aligns token sequences", () => {
    const a = "a b c d e f g".split(" ");
    const b = "a x c d y f g z".split(" ");
    const m = alignTokens(a, b);
    assert.deepEqual(Array.from(m), [0, -1, 2, 3, -1, 5, 6]);
  });

  it("finds approximate substrings", () => {
    const text = "the quick brown fox jumps over the lazy dog";
    const m = fuzzySearch("brwn fox jumped", text)!;
    assert.equal(text.slice(m.start, m.end), "brown fox jump");
  });
});

describe("highlights", () => {
  const blocks: Block[] = [
    { text: P1 },
    { text: P2 },
    { text: P3 },
    { text: P4 },
  ];
  const v1 = layout(blocks, { width: 300 }).doc;

  it("keeps the same text after a reflow", () => {
    const v2 = layout(blocks, { width: 220, fontSize: 11, hyphenate: 7 }).doc;
    const a = highlight(
      v1,
      "calibrated microphone array and an extraordinarily patient",
    );
    const r = new Transferer(v1, v2).transfer(a);
    assert.equal(r.status, "exact");
    assert.equal(normalizeString(r.text!), normalizeString(a.text!));
    // The rects cover exactly the highlighted words
    const t2 = new DocText(v2);
    const covered = t2.words.filter(
      (w) =>
        w.pageIndex === r.position.pageIndex &&
        r.position.rects!.some((x) =>
          rectsIntersect(x, [
            w.rect[0] + 0.5,
            w.rect[1] + 1,
            w.rect[2] - 0.5,
            w.rect[3] - 1,
          ]),
        ),
    );
    assert.equal(
      covered.map((w) => w.text).join(" "),
      normalizeString(a.text!),
    );
  });

  it("disambiguates repeated text using the context", () => {
    const rep: Block[] = [
      { text: "The protocol works. " + P1 },
      { text: "The protocol works. " + P3 },
    ];
    const w1 = layout(rep).doc;
    const w2 = layout([{ text: P4 }, ...rep], { width: 250 }).doc;
    const t1 = new DocText(w1);
    // Second occurrence
    const i = t1.text.indexOf("the protocol works", 10);
    const [g0, g1] = t1.gidRange(i, i + "the protocol works".length)!;
    const chars = [];
    for (let g = g0; g <= g1; g++) chars.push(t1.char(g));
    const a: AnnotationInput = {
      key: "R",
      type: "highlight",
      text: getTextFromChars(chars),
      position: { pageIndex: 0, rects: getRectsFromChars(chars) },
    };
    const r = new Transferer(w1, w2).transfer(a);
    const t2 = new DocText(w2);
    const second = t2.text.indexOf(
      "the protocol works",
      t2.text.indexOf("the protocol works") + 5,
    );
    const expected = t2.words[t2.wordAt[second]].rect;
    assert.ok(r.position.rects!.some((x) => rectsIntersect(x, expected)));
  });

  it("matches modified text approximately", () => {
    const v2 = layout([
      { text: P1 },
      {
        text: P2.replace(
          "calibrated microphone",
          "carefully calibrated microphone",
        ),
      },
      { text: P3 },
    ]).doc;
    const a = highlight(v1, "relies on a calibrated microphone array");
    const r = new Transferer(v1, v2).transfer(a);
    assert.equal(r.status, "fuzzy");
    assert.match(r.text!, /calibrated microphone array/);
  });

  it("reports removed text", () => {
    const v2 = layout([{ text: P1 }, { text: P3 }]).doc;
    const a = highlight(v1, "extraordinarily patient research assistant");
    const r = new Transferer(v1, v2).transfer(a);
    assert.equal(r.status, "unmatched");
  });

  it("follows text to another page and spans page breaks", () => {
    const long: Block[] = Array.from({ length: 12 }, (_, i) => ({
      text: `Section ${i}. ${P1} ${P2}`,
    }));
    const w1 = layout(long, { width: 400 }).doc;
    const w2 = layout(long, { width: 200 }).doc;
    const t2 = new DocText(w2);
    const tr = new Transferer(w1, w2);

    const a = highlight(w1, "Section 9. Quantum gardening explores");
    const r = tr.transfer(a);
    const expectedPage =
      t2.words[t2.wordAt[t2.text.indexOf("section 9 quantum")]].pageIndex;
    assert.equal(r.status, "exact");
    assert.equal(r.position.pageIndex, expectedPage);
    assert.notEqual(r.position.pageIndex, a.position.pageIndex);
    assert.equal(
      r.sortIndex.split("|")[0],
      String(expectedPage).padStart(5, "0"),
    );
    assert.equal(r.pageLabel, String(expectedPage + 1));

    // A highlight that crosses a page break in the new version (unique
    // words, so that the phrase is not ambiguous)
    const unique: Block[] = Array.from({ length: 12 }, (_, i) => ({
      text: Array.from({ length: 70 }, (_, k) => `w${i}x${k}`).join(" "),
    }));
    const u1 = layout(unique, { width: 400 }).doc;
    const u2 = layout(unique, { width: 200 }).doc;
    const ut2 = new DocText(u2);
    const first = ut2.words.findIndex((w) => w.pageIndex === 1);
    const phrase = ut2.words
      .slice(first - 4, first + 4)
      .map((w) => w.text)
      .join(" ");
    const t1 = new DocText(u1);
    const i = t1.text.indexOf(phrase);
    assert.ok(i >= 0);
    const [g0, g1] = t1.gidRange(i, i + phrase.length)!;
    const chars = [];
    for (let g = g0; g <= g1; g++) chars.push(t1.char(g));
    const b: AnnotationInput = {
      key: "B",
      type: "highlight",
      text: getTextFromChars(chars),
      position: { pageIndex: t1.pageOf(g0), rects: getRectsFromChars(chars) },
    };
    const rb = new Transferer(u1, u2).transfer(b);
    assert.equal(rb.position.pageIndex, 0);
    assert.ok(rb.position.nextPageRects?.length);
    assert.equal(normalizeString(rb.text!), phrase);
  });
});

describe("word boundaries", () => {
  function partial(
    doc: DocumentData,
    phrase: string,
    from: number,
    to: number,
  ): AnnotationInput {
    // Highlight of phrase[from:to] (may cut words)
    const t = new DocText(doc);
    const norm = normalizeString(phrase);
    const i = t.text.indexOf(norm);
    const [g0, g1] = t.gidRange(i + from, i + to)!;
    const chars = [];
    for (let g = g0; g <= g1; g++) chars.push(t.char(g));
    return {
      key: "W",
      type: "highlight",
      text: getTextFromChars(chars),
      position: { pageIndex: 0, rects: getRectsFromChars(chars) },
    };
  }

  it("extends an occurrence found within a longer word", () => {
    const v1 = layout([
      { text: P1 },
      { text: "This is the art of turnip listening." },
    ]).doc;
    const v2 = layout([
      { text: P1 },
      { text: "This is the heart of turnip listening." },
    ]).doc;
    const r = new Transferer(v1, v2).transfer(highlight(v1, "art"));
    assert.equal(r.text, "heart");
    assert.notEqual(r.status, "exact");
  });

  it("matches full words when the text changed", () => {
    const v1 = layout([{ text: P1 }]).doc;
    const v2 = layout([
      { text: P1.replace("slow waltzes", "slower waltzes") },
    ]).doc;
    const r = new Transferer(v1, v2).transfer(
      highlight(v1, "slow waltzes over energetic"),
    );
    assert.equal(r.text, "slower waltzes over energetic");
  });

  it("keeps a selection that cut words", () => {
    const v1 = layout([{ text: P1 }]).doc;
    const v2 = layout([{ text: P4 }, { text: P1 }], { width: 250 }).doc;
    const phrase = "carefully orchestrated melodies";
    const a = partial(v1, phrase, 4, 21); // "fully orchestrate"
    assert.equal(a.text, "fully orchestrate");
    const r = new Transferer(v1, v2).transfer(a);
    assert.equal(r.text, a.text);
    assert.equal(r.status, "exact");
  });
});

describe("regions", () => {
  const fig = {
    height: 120,
    labels: ["growth axis", "time in weeks"],
    caption: "Figure 1: Turnip happiness over time.",
  };
  const v1 = layout([{ text: P1 }, { figure: fig }, { text: P2 }]);
  const v2 = layout(
    [{ text: P4 }, { text: P1 }, { text: P3 }, { figure: fig }, { text: P2 }],
    { left: 90 },
  );

  it("moves an image box with its content", () => {
    const box = v1.figures[0];
    const a: AnnotationInput = {
      key: "I",
      type: "image",
      position: { pageIndex: box.pageIndex, rects: [box.rect] },
    };
    const r = new Transferer(v1.doc, v2.doc).transfer(a);
    const expected = v2.figures[0].rect;
    const got = r.position.rects![0];
    assert.equal(r.status, "exact");
    got.forEach((v, i) =>
      assert.ok(Math.abs(v - expected[i]) < 1, `${got} vs ${expected}`),
    );
  });

  it("keeps an ink underline under the same word", () => {
    const w = wordRect(v1.doc, "orchestrated");
    const y = w.rect[1] - 1;
    const a: AnnotationInput = {
      key: "K",
      type: "ink",
      position: {
        pageIndex: w.pageIndex,
        width: 1,
        paths: [[w.rect[0], y, w.rect[2], y]],
      },
    };
    const r = new Transferer(v1.doc, v2.doc).transfer(a);
    const target = wordRect(v2.doc, "orchestrated").rect;
    const got = getPositionBoundingRect(r.position);
    assert.ok(
      Math.abs(got[0] - target[0]) < 1 &&
        Math.abs(got[1] - (target[1] - 1)) < 1,
      `${got} vs ${target}`,
    );
  });

  it("moves a note next to its paragraph", () => {
    const w = wordRect(v1.doc, "violet");
    const rect: Rect = [
      w.rect[2] + 20,
      w.rect[1],
      w.rect[2] + 42,
      w.rect[1] + 22,
    ];
    const a: AnnotationInput = {
      key: "N",
      type: "note",
      position: { pageIndex: w.pageIndex, rects: [rect] },
    };
    const r = new Transferer(v1.doc, v2.doc).transfer(a);
    const target = wordRect(v2.doc, "violet").rect;
    const got = r.position.rects![0];
    assert.ok(
      Math.abs(got[0] - (target[2] + 20)) < 2 &&
        Math.abs(got[1] - target[1]) < 2,
      `${got} vs ${target}`,
    );
    assert.equal(got[2] - got[0], 22);
  });
});
