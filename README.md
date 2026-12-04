# Tilereflow

**Script-agnostic, OCR-free reflow of digitised page images in the browser.**

Digitised books, newspapers and manuscripts are mostly published as page images, for example through IIIF.
On a phone that means pinching and scrolling sideways line by line, and for readers with low vision it often
means not reading at all. Tilereflow cuts every word out of the page image as a tile and lets the browser's
own layout engine (HTML/CSS flexbox) wrap the tiles to any screen width and magnification. No characters are
recognised, so nothing can be mistranscribed: the reader always sees the original glyphs – blackletter, worn
type, historical orthography or handwriting.

*Norsk:* Tilereflow gjør skannede sider lesbare på mobil og for svaksynte ved å klippe ut hvert ord som en
bildebrikke og la nettleseren bryte linjene på nytt – helt uten OCR. Brukergrensesnittet er på norsk.

**Live demo:** https://yoonsen.github.io/Tilereflow/

## Features

- **Runs entirely in the browser.** Static HTML, CSS and JavaScript; no build step, no server, no
  dependencies.
- **IIIF from any provider** (Presentation API 2 and 3, Image API 1–3) that allows cross-origin requests, plus
  direct access to the public-domain books of the National Library of Norway (search included).
- **Layout analysis without OCR:** text blocks (columns, the two pages of an opening, full-width headlines,
  figures spanning some of the columns) by recursive XY-cut; lines, baselines and word gaps from projection profiles; a line-pitch fallback
  for handwriting. Tables (found by their horizontal rules) and figures (ink that no text line covers, colour
  illustrations and greyscale photos) and footnotes (below a short separator rule) are
  kept as one image tile in the flow; tap it to open it full size with zoom and panning in every direction.
- **Readable reflow:** words are levelled against a locally fitted baseline, end-of-line hyphens are detected
  geometrically (including double blackletter hyphens) and stitched across line breaks, and no word tile is
  ever wider than the screen (WCAG 1.4.10 Reflow at 320 px).
- **Vertical script:** Chinese woodblock prints and other text set in columns read right to left are found
  automatically; each character becomes a tile and the characters flow horizontally, keeping verse lines and
  paragraphs. No character is recognised: the unit is simply the square the script itself draws.
- **A reading list that remembers:** the last-read item on top, with page and appearance remembered per
  book (an 18th-century blackletter book and a 2001 paperback rarely want the same settings). Local PDFs and
  images are kept in the browser (IndexedDB) so they can be reopened. Nothing leaves the browser.
- **Installable:** install it from the address bar (Chrome, Edge) or add it to the home screen. Installed in
  Chrome or Edge on a computer, Tilereflow appears under *Open with* for PDFs and images (`file_handlers` in
  `manifest.webmanifest`). Safari and iOS do not offer this to web apps.
- **Share without a server:** send the reading list as a link (the list travels in the URL fragment) or save
  it as a JSON file, or share a link to the page you are reading. Only public addresses, titles and page
  numbers are shared; local files and appearance stay behind, and the recipient keeps their own settings.
- **One long scroll, page by page underneath:** the next page is analysed and appended below as you read
  (and the previous one above), with a quiet page divider; the page label and reading list follow the page
  in view, and pages far off screen are released to save memory. Prefer one page at a time? Choose
  *Bla: Side for side* under *Flere valg*: then a new drag past the end of a page (finger, trackpad or mouse
  wheel) turns it, with an indicator showing when to let go, and momentum never turns a page.
- **One slider from the page to clean text:** from the original word images to vectorised, recoloured text
  (marching squares + Chaikin smoothing) that stays sharp at 300–400 %. Colour presets (paper, white, sepia,
  night), stroke weight and edge sharpness.
- **PDFs, including two-column articles:** upload a PDF or paste a link; pages are rendered with pdf.js
  (Mozilla, Apache-2.0, loaded only when a PDF is opened) and reflowed like scanned pages.
- **Your own images:** upload or paste a photo or screenshot of a page.

## Adapt it to your collection

Everything a local variant usually changes – name, start item, default appearance and the shelves of books
and manuscripts with their sources – lives in [`config.js`](config.js). A shelf item can point to an NB URN,
any IIIF manifest, a PDF, a single image or a built-in sample page.

The repository is written to be adapted by your own AI coding agent: [`AGENTS.md`](AGENTS.md) describes the
architecture, test pages, release routine and a hand-over protocol, and `dev/debug-console.js` lets an agent
measure its own changes in the browser console.

## Run locally

```bash
python3 -m http.server 8123
```

Then open `http://127.0.0.1:8123/`.

## Background

Tilereflow combines well-established document-image techniques – adaptive thresholding with integral images
(Bradley & Roth 2007), Otsu thresholding (1979), projection profiles and XY-cut (Nagy & Seth 1984), marching
squares (after Lorensen & Cline 1987) and Chaikin smoothing (1974) – with the browser's layout engine, in the
spirit of word-image reflow as in "Paper to PDA" (Breuel et al. 2002).

## Licence

Released under the [MIT licence](LICENSE). Page images are loaded from the providers' own servers and remain
subject to their terms; the example manuscript in `config.js` is from Wellcome Collection (Public Domain Mark).
