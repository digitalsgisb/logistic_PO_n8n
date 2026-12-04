"""Read and reproduce Honda Monthly cards using the PDF's original layout."""

from base64 import b64encode
from datetime import datetime
import json
import sys

import pymupdf
from pyzbar.pyzbar import ZBarSymbol, decode


# The existing Honda Monthly parser measures boxes from the top card.
CARD_TOP = 20
CARD_CLIP = pymupdf.Rect(22, 18, 562, 283)
A4_SLOT_TOPS = (18, 287, 554)
FIELD_BOXES = {
    "from_code": (62, 23, 139, 44),
    "from_name": (25, 44, 139, 79),
    "to_code": (62, 83, 139, 105),
    "to_name": (25, 104, 139, 139),
    "model_code": (142, 41, 291, 79),
    "variant": (293, 41, 382, 79),
    "pre_delivery_inspection": (445, 49, 559, 219),
    "part_number": (142, 101, 443, 140),
    "part_name": (142, 140, 443, 178),
    "lot_number": (195, 187, 443, 219),
    "request_sequence_no": (26, 209, 139, 219),
    "ps_code": (26, 239, 139, 269),
    "date": (143, 239, 211, 269),
    "time": (211, 239, 291, 269),
    "ship_quantity": (293, 239, 443, 269),
    "part_color_code": (445, 239, 559, 269),
    "printed_p": (39, 269, 139, 281),
    "printed_page": (515, 269, 559, 281),
}


def card_tops(page):
    tops = set()
    for drawing in page.get_drawings():
        rect = drawing["rect"]
        if abs(rect.x0 - 24) <= 1 and abs(rect.width - 536) <= 1 and abs(rect.height - 261) <= 1:
            tops.add(rect.y0)
    return sorted(tops)


def words_in_box(words, box, offset):
    left, top, right, bottom = box
    return [word for word in words if left <= word[0] < right and top + offset <= word[1] < bottom + offset]


def read_card(page, words, top, position, year):
    offset = top - CARD_TOP
    shift = (0, offset, 0, offset)
    fields = {}
    for name, box in FIELD_BOXES.items():
        fields[name] = " ".join(word[2] for word in words_in_box(words, box, offset)) or None

    identifiers = ("model_code", "part_number", "date", "request_sequence_no", "printed_page")
    if not any(fields[name] for name in identifiers):
        return None

    capacity = sorted(words_in_box(words, (384, 42, 443, 79), offset))
    fields["capacity"] = " ".join(word[2] for word in capacity) or None
    if fields["request_sequence_no"]:
        fields["request_sequence_no"] = fields["request_sequence_no"].strip("*")
    if fields["ship_quantity"]:
        quantity = fields["ship_quantity"].replace(",", "")
        if quantity.isdecimal():
            fields["ship_quantity"] = int(quantity)

    location = f"PDF page {page.number + 1}, card {position}"
    printed_day = fields["date"]
    printed_page = fields["printed_page"]
    try:
        card_date = datetime.strptime(f"{printed_day}-{year:04d}", "%d-%m-%Y").date().isoformat()
        page_order = int(printed_page)
    except (TypeError, ValueError) as error:
        raise ValueError(f"Check the printed date and page number on {location}.") from error

    return {
        **fields,
        "card_date": card_date,
        "printed_page": page_order,
        "pdf_page": page.number + 1,
        "card_position": position,
        "clip_pt": list(CARD_CLIP + shift),
    }


def extract_document(pdf_bytes, year):
    try:
        document = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except (pymupdf.EmptyFileError, pymupdf.FileDataError) as error:
        raise ValueError("This file could not be opened as a PDF.") from error

    cards = []
    with document:
        if document.needs_pass:
            raise ValueError("Upload an unlocked PDF.")
        for page in document:
            tops = card_tops(page)
            if not tops:
                raise ValueError(f"PDF page {page.number + 1} does not match the Honda Monthly card layout.")
            words = [((left + right) / 2, (top + bottom) / 2, value)
                     for left, top, right, bottom, value, *_ in page.get_text("words")]
            for position, top in enumerate(tops, start=1):
                card = read_card(page, words, top, position, year)
                if card is not None:
                    cards.append(card)
        if not cards:
            raise ValueError("This PDF contains no filled Honda cards.")
        return document.page_count, cards


def render_preview(pdf_bytes, card):
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as document:
        page = document[card["pdf_page"] - 1]
        clip = pymupdf.Rect(card["clip_pt"])
        preview = page.get_pixmap(clip=clip, dpi=216, colorspace=pymupdf.csGRAY)
        qr_box = pymupdf.Rect(clip.x0 + 17, clip.y0 + 130, clip.x0 + 95, clip.y0 + 197)
        qr = page.get_pixmap(clip=qr_box, dpi=450, colorspace=pymupdf.csGRAY)
        codes = decode((qr.samples, qr.width, qr.height), symbols=[ZBarSymbol.QRCODE])
        payload = codes[0].data if len(codes) == 1 else None
        return preview.tobytes("png"), payload


def export_a4(pdf_bytes, cards):
    sheet_size = pymupdf.paper_size("a4")
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as source, pymupdf.open() as output:
        for start in range(0, len(cards), 30):
            batch = cards[start:start + 30]
            with pymupdf.open() as clipped:
                for card in batch:
                    source_index = card["pdf_page"] - 1
                    clipped.insert_pdf(source, from_page=source_index, to_page=source_index)
                    clipped[-1].clip_to_rect(card["clip_pt"])

                for index, card in enumerate(batch):
                    slot = index % len(A4_SLOT_TOPS)
                    if slot == 0:
                        sheet = output.new_page(width=sheet_size[0], height=sheet_size[1])
                    clip = pymupdf.Rect(card["clip_pt"])
                    top = A4_SLOT_TOPS[slot]
                    destination = pymupdf.Rect(clip.x0, top, clip.x1, top + clip.height)
                    sheet.show_pdf_page(destination, clipped, index, clip=clip)
        return output.tobytes(garbage=4, deflate=True)


def main():
    # Node sends one JSON options line followed by the original PDF bytes.
    options = json.loads(sys.stdin.buffer.readline())
    pdf_bytes = sys.stdin.buffer.read()
    action = options["action"]
    try:
        if action == "extract":
            page_count, cards = extract_document(pdf_bytes, options["year"])
            sys.stdout.write(json.dumps({"page_count": page_count, "cards": cards}))
        elif action == "preview":
            png, qr = render_preview(pdf_bytes, options["card"])
            header = json.dumps({"qr": b64encode(qr).decode("ascii") if qr is not None else None})
            sys.stdout.buffer.write(header.encode("ascii") + b"\n" + png)
        elif action == "a4":
            sys.stdout.buffer.write(export_a4(pdf_bytes, options["cards"]))
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
