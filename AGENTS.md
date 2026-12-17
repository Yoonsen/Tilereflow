# AGENTS.md — Tilereflow

Guidelines for coding agents (Claude Code, Codex, Gemini CLI and similar) working in this repository.
Read `README.md` for the user-facing overview and `TODO.md` (Norwegian) for architecture notes, status and roadmap.

This file is the single source of agent instructions. `CLAUDE.md` and `GEMINI.md` only import it
(`@AGENTS.md`). Add new rules here, not in the tool-specific files.

## What the app does

A static browser app that reflows scanned, pixel-based text **without OCR**. Text blocks (columns, the two
pages of an opening), text lines, baselines and word gaps are found directly in the pixels. Each word is cut
out (and optionally vectorised with marching squares + Chaikin smoothing), and the words flow as `<canvas>`
tiles in a `flex-wrap` container. Sources: the user's own images, the clipboard, National Library of Norway
(NB.no) URNs, IIIF Presentation (v2/v3) and Image URLs from any provider that allows CORS, and PDFs
(uploaded or by URL). PDF pages are rendered by pdf.js (Mozilla, Apache-2.0), loaded on demand from jsDelivr
at a pinned version (`PDFJS_VERSION` in `app.js`), and then analysed like scanned pages.

## Files

| File | Contents |
|---|---|
| `config.js` | **Local adaptation:** app name, start item, default appearance, NB search on/off and the library shelves. Start here for your own variant. |
| `index.html` | All markup: library view, full-screen reader, panels. Loads `styles.css?v=N`, `config.js?v=N` and `app.js?v=N`. |
| `styles.css` | All styling. |
| `app.js` | All logic in one IIFE (~4,900 lines), split into numbered sections with `// ====` headings (see below). |
| `version.json` | Version and release note; read by the app to show a "new version" banner. |
| `favicon.svg`, `icons/` | Icon (SVG) and PNG versions for installation (192, 512, Apple 180). |
| `manifest.webmanifest` | Makes the app installable; `file_handlers` registers it under "Open with" for PDFs and images (Chromium on desktop). Files arrive through `launchQueue` in `app.js`; the start URL `./?launch=file` skips preloading the last-read book. A local variant should change `name`, `short_name` and the icons here. |
| `dev/` | Developer tools: `debug-console.js` (console debugging) and `make-test-pdf.py` (synthetic two-column test PDF). Not published. |
| `.github/workflows/pages.yml` | Publishes to GitHub Pages on push to `main`. |

Sections in `app.js` (find them with `grep -n '^  // [0-9]\.' app.js`):

1. Synthetic sample pages and open IIIF sources (NB.no)
2. Loading from file, clipboard, IIIF (`api.nb.no/catalog/v1`, page cache `pageImageCache`) and PDF
   (`openPdfDocument`, `renderPdfPage`, page cache `pdfPageCache`)
3. Image analysis: greyscale, integral image / adaptive threshold, Otsu, text blocks (`detectTextBlocks`,
   then multi-level XY-cut in `refineTextRegions`), line and word segmentation (`segmentRegion`);
   3b. figures and tables as image tiles (`detectFigures`: horizontal rules with column gutters, ink no
   text word covers, colour or greyscale-photo cells, and footnotes below a short separator rule;
   `placeFiguresInLines`); 3c. vertical script (`segmentVerticalPage`: Chinese and other text in columns
   read right to left; each column becomes a line and each character a word, cut on a character grid
   found by autocorrelation; runs before the horizontal segmentation and returns null for ordinary pages)
4. Overlay drawing of word boxes and the crop
5. Word rendering and vector tracing (`drawWordTokenCanvas`, `traceMode`)
6. Interactive crop selection
7. Event listeners
8. Library (built from `config.js`) and full-screen reader, page turning, and continuous scrolling
   (`continuousActive`, `beginContinuousRender`/`finishContinuousRender`: only the live page is analysed,
   earlier pages stay as `.frozen-page` tiles and are never redrawn from `sourceCanvas`); 8b. reading list (`openDocument`, the single
   entry point for opening anything; `onDocumentPageRendered`; per-book appearance), the open dialogs,
   local files in IndexedDB, and sharing (`#list=` / `#open=` links and `.json` files); 8c. search hits from a
   share link's `q` (`requestBookSearch`, `runBookSearch`: IIIF Content Search boxes scaled to the analysis
   canvas, `markSearchHitToken` gives tiles the class `search-hit`, `#search-hit-bar` steps between hits)
9. Update banner (`APP_VERSION`, `version.json`)

Shared state lives in the `state` object near the top of `app.js`. Browser storage: `tilereflow_appearance`
(last-used appearance), `tilereflow_reading_list` (reading list with page and appearance per item),
`tilereflow_seen_version`, and the IndexedDB database `tilereflow` (store `files`) for local files. All of it
stays in the reader's browser.

Sharing format (`buildSharePayload`, `itemsFromPayload`): `{ "format": "tilereflow-list", "version": 1, "items":
[{ "source": { "nbUrn": "…" }, "title", "author", "pageIndex" }] }`, with the same `source` objects as `config.js`
(only `nbUrn`, `manifest`, `pdf`, `image`, `link`; http(s) only). A list link carries it in the fragment as
`#list=z<base64url of deflate-raw JSON>`; a page link is `#open=<reading key>&page=<1-based page>`, optionally with `&q=<word or "phrase">`, which
highlights the hits from the book's IIIF Content Search service (section 8c). `#add=<reading key>[,<reading key>…]` adds
the items to the reading list without opening them (`addSharedToReadingList`) and shows the library with a confirmation. Appearance,
local files and synthetic pages are never shared, and every received item goes through `sanitizeSharedItem`.
Fragments are never sent to the server; only `q` goes to the book's own search service (the provider in the manifest).

## Running and testing

No build step, no dependencies, no test suite.

```bash
python3 -m http.server 8123
```

Open `http://127.0.0.1:8123/`. Verify changes manually in the browser:

- A synthetic sample page (no network needed).
- Hamsun's *Sult* from the library (IIIF from NB.no): especially the left margin, end-of-line hyphens and
  paragraphs.
- Narrow mobile width (320–375 px) and large magnification (300–400 %), with the slider at both ends
  (original page / cleaned text) and in night mode. No horizontal scrolling should appear.
- Check the browser console for errors.

Segmentation changes must be tried on several pages (title page, dense type, page with an illustration),
because adjusting one threshold often moves an error somewhere else. Run `await D.regression()` (see below)
before and after: `nbSplit` must stay empty, the Wellcome opening should have two blocks and about 50 lines,
and the test PDF should have several blocks and stitched hyphens.

### Debugging in the console

With `?debug` in the URL (e.g. `http://127.0.0.1:8123/?debug`) the app exposes `window.__tilereflow`
(`state`, `sourceCanvas`, `rerun()`, `loadPage(urn, pageIndex)`, `openUrl(url)`, `openItem(id)`, `openReader()`). The helpers in
`dev/debug-console.js` build on it:

```js
const D = await import("/dev/debug-console.js");
await D.merged([12, 13, 14, 15, 16]);               // all stitched hyphenated words, as the reader draws them
await D.waitLoad(15); D.show(0, 0, 1500, 900, 0.5); // word boxes, hyphen boxes and measured baseline
await D.bookStats([["URN:NBN:no-nb_digibok_2017112348049", [40, 60]]]); // numbers per page
D.measure();                                        // baseline alignment at line breaks on the current page
await D.regression();                               // whole test set: NB pages, manuscript, column demo, test PDF
```

The browser caches `app.js?v=N`. After a change: `await fetch('app.js?v=N', {cache: 'reload'})` and reload.

To compare with the previous version, put `git show HEAD:<file>` for `index.html`, `styles.css`, `config.js`
and `app.js` in a temporary folder and serve it on another port.

Good test pages (0-based page index): *Sult* (`URN:NBN:no-nb_digibok_2015051929001`) 12, 14, 15 (dark right
page edge), 16, 40, 81 (descenders as a separate line), 120; the blackletter book `…2017112348049` 40, 60;
small italic type `…2006082300044` 12. Two-page opening with handwriting: Wellcome "Receipt Book" (shelf
"Manuskripter"), page 4. Two columns: the built-in "Norsk Folkeblad" demo, and a born-digital two-column
PDF from `python3 dev/make-test-pdf.py tmp/test-twocol.pdf` (open `/tmp/test-twocol.pdf` in the link field;
expect title and subtitle as full-width blocks, intact left margins and stitched hyphens such as "projection"). No ordinary NB book page may be
split into several blocks (`state.detectedTextBlocks` must be empty), and none may be read as vertical script
(`state.detectedVertical` must be false). Vertical script: the woodblock-printed *Huayan jing* scroll at
Manchester (shelf "Andre skriftsystemer", `https://www.digitalcollections.manchester.ac.uk/iiif/PR-CHCR-00459`, CC BY-NC 4.0), index 2 and 7
(verse in 7 + 7 characters, prose columns), 1 (illustration, must not be vertical) and 13 (glossary with
small double-column notes).

## Adapting the app (local variants)

The app is meant to let another institution or research project make its own variant quickly, for example
with its own AI agent. Common recipes:

- **Your own shelf / collection:** edit `shelves` in `config.js`. A shelf with `hidden: true` is not shown,
  but its items can still be opened by id (`startItem`, the dev tools). Each item has `id`, `title`, `author`, `tag`,
  `note`, optionally `cover` (image URL) or `glyph`, `startPage` (0-based) and one `source`:
  `{ nbUrn }`, `{ manifest }` (IIIF Presentation 2 or 3), `{ pdf }`, `{ image }` or `{ synthetic }`.
- **PDFs:** users can upload a PDF or paste a link; a shelf item can use `source.pdf`. A PDF by URL needs a
  server that allows CORS. Pages are rendered at `PDF_RENDER_WIDTH` (1500 px).
- **Another IIIF provider (manuscripts, other libraries):** add the manifest URL as `source.manifest`.
  The provider must allow fetching from the browser (CORS; check with
  `curl -H 'Origin: http://localhost' -D - <url>`), and the licence must permit the use. Image services on
  Image API 1 and NB get `native.jpg`, others `default.jpg` (`extractCanvasImage` in `app.js`).
- **Start item and default appearance:** `startItem` and `appearance` in `config.js` (a reader's saved
  choices take precedence; `startItem` is only preloaded while the reading list is empty).
- **Page turning:** `scrollMode` in `config.js`, `"continuous"` (default) or `"pages"`; a reader's own choice
  under Aa → Flere valg takes precedence.
- **Opening something from new code:** call `openDocument(source, meta, { pageIndex, showReader })` rather
  than the loaders directly, so the reading list, page memory and per-book appearance keep working.
- **No NB search:** `nbSearch: false`.
- **Name and subtitle:** `app.title` and `app.subtitle` (the tab title follows).
- **Interface language:** UI text is Norwegian, in `index.html` and as strings in `app.js`.
- **New colour presets:** `PALETTES` in `app.js`, a `palette-btn` in `index.html` and `.palette-swatch-*` /
  `.palette-*` rules in `styles.css`.
- **Columns, openings and handwriting:** `detectTextBlocks` (columns / openings / first-level XY-cut),
  `bandsFromLinePitch` (fallback line finding by autocorrelation when rows never become empty, typically
  handwriting) and `segmentRegion` (lines and words within one block) in `app.js`. Changes here must be tried
  on both printed NB pages and the material you are adapting to; see the test pages above.

Known limitations: handwriting with slanted or curved lines produces fragments (lines are sought
horizontally); a headline spanning two columns is split if its word gap falls in the column gutter;
hyphenated words are not stitched across columns or pages; figures and tables in PDFs are not yet kept as
image tiles (very tall blocks are dropped by the line finder). Vertical script: small double-column notes
inside a column (warichu) stay together as one tile, horizontally set CJK text is not yet treated as square
characters, and printer's marks in the narrow seams between columns are left out.

## Technical constraints

- **No build step and no npm dependencies.** Plain HTML/CSS/vanilla JS. If you propose a third-party
  library, state its licence and ask first.
- **No OCR.** All text handling is pixel- and vector-based.
- **Guards against freezing:** all contour and search algorithms must have upper bounds on the amount of
  computation (cf. the `segments.length` limits in the tracing). Do not remove them.
- **Language:** identifiers in English. UI text, code comments and `APP_RELEASE_SUMMARY` are currently in
  Norwegian.
- Providers (such as NB.no) control access themselves; the app may only use openly available material and
  must never bypass access checks.

## Release (version bump)

For a new version, update all of these together:

1. `app.js`: `APP_VERSION` and `APP_RELEASE_SUMMARY`.
2. `version.json`: `version`, `updatedAt` (ISO 8601 with time zone) and `summary` (same text as above).
3. `index.html`: bump `?v=N` on `styles.css`, `config.js` and `app.js` (cache busting).
4. Commit message: `vX.Y.Z: <short description>`.
5. A short status line under "Fullført" in `TODO.md` for larger features.

New files that should be published must also be added to the `cp` line in `.github/workflows/pages.yml`.

## Hand-over between agents

Work can be interrupted mid-task (tokens run out, the session closes) and picked up by another agent.
Therefore:

- **At the start:** read `git status`, `git log --oneline -15` and the "🚧 Pågår" (in progress) section of
  `TODO.md`. Uncommitted changes may be someone else's unfinished work; do not discard them.
- **While working:** keep "🚧 Pågår" in `TODO.md` up to date with the goal, what has been tried (including
  what did not work), which pages it was tested on (URN + page index) and the next step. Remove the item when
  done and move a short line to "Fullført" (done).
- **Commit messages are the history:** write what changed *and why* (which symptom on which page).
- Algorithm parameters (thresholds, percentages) usually have a reason recorded in `TODO.md` or in comments
  next to them. Check before changing a threshold, so you do not reintroduce a bug that was fixed before.

## Git and data

- Ask before committing and pushing. A push to `main` is published immediately to GitHub Pages.
- The repository is public: no internal host names, keys or personal data in code, commits or documentation.
- Do not add page images or longer text excerpts from collections to the repository. Use URN/IIIF links.
- Large binary files only when agreed.
