"""
Lager en enkel to-spaltet test-PDF med egen engelsk fylltekst (ikke fra noen samling):
tittel og undertittel over begge spaltene, avsnitt med innrykk og orddeling ved linjeslutt.
Ingen avhengigheter. Bruk:

    python3 dev/make-test-pdf.py tmp/test-twocol.pdf

Åpne så http://127.0.0.1:8123/?debug og skriv /tmp/test-twocol.pdf i lenkefeltet
(tmp/ er ignorert av git).
"""
import sys
out = sys.argv[1]
W, H = 595, 842
M = 56
GUT = 22
COLW = (W - 2*M - GUT) / 2
FS, LEAD = 10, 12.6
AVG = 0.40 * FS  # anslått snittbredde per tegn i Times-Roman

paras = [
 "Digitised collections are published as page images, and on a small screen these images force the reader to pan in two directions. This short test article exists only to exercise a reflow reader on a simple two-column layout with a title that spans both columns.",
 "Each paragraph begins with an indented first line, and long words such as interoperability, representation and characterisation are hyphenated at the end of a line when they do not fit. The reader should join the two halves again when the text flows freely.",
 "The columns are separated by an empty gutter of moderate width. A layout analysis based on vertical projection should find that gutter, split the page into a left and a right block, and read the left block from top to bottom before continuing with the right one.",
 "Typography in scholarly articles is usually tighter than in novels. Lines are shorter, the type is smaller, and footnotes, captions and running heads compete for attention. None of these appear here, so the test is deliberately easy and its failures easy to see.",
 "Nothing in this document is taken from any collection. The sentences are written for the test, and they repeat with small variations so that both pages are filled with ordinary running text of realistic density and rhythm.",
 "When the slider is moved towards the original page, the reader shows the rendered word images directly; towards the cleaned end, the words are traced as vector outlines and recoloured according to the chosen colour preset.",
]
body = (paras * 4)

def esc(t): return t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

def wrap(text, width, indent):
    words = text.split()
    lines, cur, curw, first = [], [], 0.0, True
    avail = lambda: width - (indent if first else 0)
    i = 0
    while i < len(words):
        w = words[i]
        ww = len(w) * AVG + (AVG if cur else 0)
        if curw + ww <= avail():
            cur.append(w); curw += ww; i += 1
            continue
        # orddeling: del lange ord hvis første del får plass
        if len(w) >= 9:
            room = int((avail() - curw - (AVG if cur else 0)) / AVG) - 1
            if room >= 4 and len(w) - room >= 3:
                cur.append(w[:room] + "-"); words[i] = w[room:]
        lines.append((" ".join(cur), first)); cur, curw, first = [], 0.0, False
    if cur: lines.append((" ".join(cur), first))
    return lines

all_lines = []
for p in body:
    all_lines.append(("__PARA__", False))
    all_lines.extend(wrap(p, COLW, 14))

pages, page = [], []
col, y = 0, H - M - 70
top_first = H - M - 70
top_other = H - M
for text, first in all_lines:
    if text == "__PARA__":
        y -= 3; continue
    if y < M:
        if col == 0:
            col = 1; y = top_first if not pages else top_other
        else:
            pages.append(page); page = []; col = 0; y = top_other
    x = M + col * (COLW + GUT) + (14 if first else 0)
    page.append(f"BT /F1 {FS} Tf {x:.1f} {y:.1f} Td ({esc(text)}) Tj ET")
    y -= LEAD
    if len(pages) == 1 and col == 1 and y < M: break
if page: pages.append(page)
pages = pages[:2]
title = ["BT /F2 18 Tf %d %d Td (%s) Tj ET" % (M, H - M - 18, esc("A Test Article on Reflowing Two-Column Pages")),
         "BT /F1 11 Tf %d %d Td (%s) Tj ET" % (M, H - M - 38, esc("Synthetic test document for Tilereflow  -  not from any collection"))]
pages[0] = title + pages[0]

objs = []
def add(o): objs.append(o); return len(objs)
font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>")
font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>")
pages_id = len(objs) + 1 + 2 * len(pages) + 1  # placeholder computed below
page_ids, content_ids = [], []
for pg in pages:
    stream = "\n".join(pg).encode("latin-1")
    cid = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    content_ids.append(cid)
    page_ids.append(add(None))
pages_id = add(None)
catalog = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>")
info = add("<< /Title (Tilereflow two-column test) /Producer (make_test_pdf.py) >>")
for pid, cid in zip(page_ids, content_ids):
    objs[pid-1] = f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {W} {H}] /Resources << /Font << /F1 {font1} 0 R /F2 {font2} 0 R >> >> /Contents {cid} 0 R >>"
objs[pages_id-1] = "<< /Type /Pages /Kids [%s] /Count %d >>" % (" ".join(f"{p} 0 R" for p in page_ids), len(page_ids))

data = bytearray(b"%PDF-1.4\n")
offsets = []
for i, o in enumerate(objs, 1):
    offsets.append(len(data))
    body_b = o if isinstance(o, bytes) else o.encode("latin-1")
    data += f"{i} 0 obj\n".encode() + body_b + b"\nendobj\n"
xref = len(data)
data += f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode()
for off in offsets: data += f"{off:010d} 00000 n \n".encode()
data += f"trailer\n<< /Size {len(objs)+1} /Root {catalog} 0 R /Info {info} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
open(out, "wb").write(data)
print("wrote", out, len(data), "bytes,", len(pages), "pages")
