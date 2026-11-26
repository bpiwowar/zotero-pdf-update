# PDF Update for Zotero

A Zotero (≥ 10) plugin that transfers annotations from a PDF to a newer
version of the same document (e.g. arXiv v1 → v2, preprint → published
version), preserving what each annotation was about:

- **Highlights / underlines** end up on the same text in the new version.
  If the text changed, the closest matching passage is used (and trimmed to
  the words that the two versions share).
- **Image boxes, ink strokes, notes and text annotations** are placed using
  _anchor words_: the words inside and around the annotation are located in
  the new version, and a scale + translation is fitted (the closest, best
  aligned words dominate). Ink strokes are grouped by proximity, so that an
  underline and a margin note in the same annotation move independently.
- **Notes** quoting the annotations are updated (attachment, annotation key,
  position, page label, citation locator), as well as
  `zotero://open-pdf/…` links to the old PDF.

## Usage

Right-click an item with two PDF attachments (or a PDF attachment, or two
selected PDFs) → **PDF Update → Transfer Annotations to Another Version…**

- **From / To**: by default, the annotated PDF → the most recent other one.
- **Mode**:
  - _move_ (default): annotations keep their keys, so notes, links and sync
    history follow them to the new version;
  - _move, keeping a copy on the old version_: the same, and a copy of each
    annotation (original geometry, new key) stays on the old PDF;
  - _copy_: copies are created on the new version (notes keep referring to
    the old one).
- **Tag annotations that need a review**: annotations whose new location is
  uncertain get a `pdf-update:fuzzy`, `pdf-update:weak` or
  `pdf-update:unmatched` tag (filter on it in the annotations sidebar).

The annotations are then located in the new version and shown in a
**review dialog** before anything is saved. For each annotation, choose:

- **Validate**: transferred, without any review tag (default for exact
  matches);
- **Needs review**: transferred, tagged with its status if it is uncertain
  (default for approximate / uncertain / not found);
- **Discard**: not transferred (in move mode, it stays on the old PDF).

Non-exact rows show the old and new excerpts with the matched text in bold;
buttons set the decision of all rows at once (validate all, mark the
uncertain ones for review, discard the ones not found).

Highlights respect word boundaries: a highlight that started (or ended) at a
word boundary does so in the new version too, even if the word changed
("slow" → "slower"); a selection that cut a word keeps doing so.

Annotations stored inside the PDF file itself (not created in Zotero) are
skipped. Annotations whose text disappeared are placed near the corresponding
place (tagged `pdf-update:unmatched` unless validated), or can be discarded.

### Developer mode

In the plugin preferences, _Developer mode_ adds **Remove All Annotations
(dev)** to the PDF attachment context menu, and a _Remove the annotations of
the new version first_ option to the transfer dialog (use with _copy_ mode to
re-run a transfer repeatedly).

## How it works

The text and character boxes are extracted with the pdf.js fork bundled with
Zotero's reader (`pdfDocument.getPageData`), i.e. exactly the data the reader
uses when you select text, so that transferred highlights look like the ones
made by hand (same rects, text, sort index and page labels).

1. Both documents are turned into a normalized text (lowercase, no
   diacritics, punctuation or hyphenation) with a map back to the characters.
2. Their words are aligned (patience diff on unique words + LCS in small
   gaps); this gives an expected location in the new document for any
   position in the old one.
3. A highlight's characters are recovered from its rects in the old PDF; its
   text is searched in the new one: exact occurrences are scored with their
   context and distance to the expected location; otherwise an approximate
   search (edit distance, Sellers' algorithm) runs around the expected
   location, and around the places where exact pieces of the text are found
   (for passages that moved).
4. For regions, the anchor words are located the same way, and the
   transform supported by the most (proximity-weighted) anchors is applied.

The engine (`src/core`) does not depend on Zotero.

## Development

```sh
npm install
npm run build          # build the .xpi (.scaffold/build)
npm start              # run Zotero with the plugin (dev profile, see .env)
npm run test:core      # engine tests (Node, no Zotero needed)
npm test               # integration tests inside Zotero (temporary profile)
npm run lint:check
```

Copy `.env.example` to `.env`. On macOS, **set `ZOTERO_PLUGIN_KILL_COMMAND`**
(e.g. `pkill -9 -f "zotero-pdf-update/(.scaffold/test|.dev)/profile"`):
the scaffold default kills _every_ Zotero process, including the one with
your real library.

To try the engine on real PDFs (uses Zotero's pdf.js from the installed
application, `ZOTERO_APP` to override):

```sh
# Synthetic annotations generated on OLD, checked against NEW
npm run try -- OLD.pdf NEW.pdf --synthetic 200
# Also the annotations of a Zotero attachment (read from a copy of zotero.sqlite)
npm run try -- OLD.pdf NEW.pdf --zotero-key ABCD1234
```

The integration test fixtures (a made-up paper) are generated by
`scripts/make-fixtures.py` (requires `uv`).

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/);
the changelog is generated with [git-cliff](https://git-cliff.org).

Based on [windingwind/zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template).
