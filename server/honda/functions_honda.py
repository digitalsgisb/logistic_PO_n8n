import argparse
from base64 import b64encode
from pathlib import Path


import pymupdf
from pyzbar.pyzbar import ZBarSymbol, decode

def read_store_qr(page: pymupdf.Page, *, dpi: int = 300) -> list[dict[str, str]]:
    """Read QR payloads from a rendered PDF page in top-to-bottom order."""
    image = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
    codes = decode((image.samples, image.width, image.height), symbols=[ZBarSymbol.QRCODE])

    payloads = []
    for code in sorted(codes, key=lambda code: (code.rect.top, code.rect.left)):
        try:
            data = code.data.decode("utf-8")
            encoding = "utf-8"
        except UnicodeDecodeError:
            data = b64encode(code.data).decode("ascii")
            encoding = "base64"
        payloads.append({"data": data, "encoding": encoding})
    return payloads


def extract_pdf_data(
    pdf: str | Path | bytes, *, page_number: int | None = None, dpi: int = 300
) -> dict:
    """Return selectable text, detected table rows, and store QR payloads.
    Accept a PDF path or uploaded PDF bytes. Use a 1-based page number to
    extract a single page, or omit it to extract the entire document.
    The result can be serialized directly with json.dumps().
    """
    if dpi <= 0:
        raise ValueError("dpi must be positive.")

    document = (
        pymupdf.open(stream=pdf, filetype="pdf") if isinstance(pdf, bytes) else pymupdf.open(pdf)
    )
    with document:
        if not document.is_pdf:
            raise ValueError("The input must be a PDF.")
        if document.needs_pass:
            raise ValueError("Please use an unlocked PDF.")
        if page_number is None:
            page_indices = range(document.page_count)
        else:
            if not 1 <= page_number <= document.page_count:
                raise ValueError(f"page_number must be between 1 and {document.page_count}.")
            page_indices = range(page_number - 1, page_number)

        pages = []
        for page_index in page_indices:
            page = document[page_index]
            pages.append({
                "page_number": page_index + 1,
                "text": page.get_text(sort=True),
                "tables": [table.extract() for table in page.find_tables().tables],
                "store_qr_codes": read_store_qr(page, dpi=dpi),
            })
        return {"page_count": document.page_count, "pages": pages}
