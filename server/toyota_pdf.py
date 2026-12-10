"""Read Toyota PDF text locally and reconstruct the printed table rows."""

import argparse
import json
from pathlib import Path

import pymupdf


def page_fragments(page: pymupdf.Page):
    seen = set()
    for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]:
        for line in block.get("lines", []):
            spans = line["spans"]
            text = "".join(span["text"] for span in spans)
            key = (tuple(line["bbox"]), text)
            if spans and key not in seen:
                seen.add(key)
                x, y = spans[0]["origin"]
                yield x, y, text


def extract_page_text(page: pymupdf.Page) -> str:
    """Return the text layer in its original order, omitting coincident copies."""
    return "\n".join(text for _, _, text in page_fragments(page))


def dispatch_page_text(page: pymupdf.Page) -> str:
    """Join separate cells on the same baseline before validating an order row."""
    fragments = sorted(page_fragments(page), key=lambda item: (item[1], item[0]))
    rows = []
    for x, y, raw in fragments:
        text = raw.strip()
        if not text:
            continue
        if not rows or y - rows[-1][0] >= 2:
            rows.append((y, []))
        cells = rows[-1][1]
        if not any(text == existing and abs(x - start) < 1.5 for start, existing in cells):
            cells.append((x, text))
    return "\n".join(" ".join(text for _, text in sorted(cells)) for _, cells in rows)


def read_dispatch_pdf(pdf_path: Path, max_pages: int) -> list[str]:
    with pymupdf.open(pdf_path) as document:
        if not document.is_pdf:
            raise ValueError("Choose a valid PDF.")
        if document.needs_pass:
            raise ValueError("Password-protected PDF. Upload an unlocked copy.")
        if len(document) > max_pages:
            raise ValueError(f"PDF exceeds the {max_pages}-page limit.")
        return [dispatch_page_text(page) for page in document]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("max_pages", type=int)
    args = parser.parse_args()
    try:
        pages = read_dispatch_pdf(args.pdf, args.max_pages)
    except (ValueError, RuntimeError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(pages, ensure_ascii=False))
