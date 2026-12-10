"""Extract Toyota PDF data as JSON or export it to the daily Kanban workbook."""

import argparse
from copy import copy
from datetime import datetime
from io import BytesIO
import json
import re
import sys
from pathlib import Path
from zipfile import BadZipFile

import pymupdf

# Run this script from any directory while sharing the application's PDF reader.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from toyota_pdf import extract_page_text


PDF_PATH = r"pdf/10122026 - PDS (T2).pdf"
TOYOTA_TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "toyota.xlsx"

NUMBER_PATTERN = re.compile(r"(?<![\w.,+\-−])[+\-−]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?!\w|[.,]\d)")
DATE_PATTERN = re.compile(r"\b[0-9]{2}/[0-9]{2}/[0-9]{4}\b")
TRIP_PATTERN = re.compile(r"\b(20[0-9]{2})[ \t]*([0-9]{4})[ \t]*([0-9]{2})\b")
LOCATION_PATTERN = re.compile(r"\bASSB\s+(SHAH\s+ALAM|(?:BUKIT|BKT)\s+RAJA)\b", re.IGNORECASE)
ORDER_ID_PATTERN = re.compile(r"\bSGIS[0-9]{2}[A-Z]{2}[0-9]{4}\b", re.IGNORECASE)
LOCATION_SUFFIX = {"shah alam": "SA", "bukit raja": "BR"}
PART_NO_PATTERN = re.compile(r"(?<![\w-])[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{2}(?![\w-])", re.IGNORECASE)
MODEL_NO_PATTERN = re.compile(r"[A-Z0-9]{3,4}", re.IGNORECASE)
ITEM_DIVIDER_PATTERN = re.compile(r"^[ \t]*-{10,}[ \t]*$", re.MULTILINE)
QTY_ROW_MODELS = {"HU83", "614"}
EXCEL_QUANTITY_PATTERN = re.compile(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)")


def document_date(page_texts: list[str]) -> tuple[str | None, str | None]:
    for text in page_texts:
        for match in DATE_PATTERN.finditer(text):
            printed_date = match.group()
            try:
                date_prefix = datetime.strptime(printed_date, "%d/%m/%Y").strftime("%Y%m%d")
            except ValueError:
                continue
            return printed_date, date_prefix
    return None, None


def extract_models(text: str) -> list[dict[str, str]]:
    first_part = PART_NO_PATTERN.search(text)
    if first_part is None:
        return []

    section = ITEM_DIVIDER_PATTERN.split(text[first_part.start():], maxsplit=1)[0]
    parts = list(PART_NO_PATTERN.finditer(section))
    models = []
    for index, part in enumerate(parts):
        row_end = parts[index + 1].start() if index + 1 < len(parts) else len(section)
        fields = section[part.end():row_end].split()
        # Each row ends with pieces per rack, quantity of racks, and total pieces.
        if (len(fields) < 5 or not MODEL_NO_PATTERN.fullmatch(fields[0])
                or not all(NUMBER_PATTERN.fullmatch(value) for value in fields[-3:])):
            continue
        models.append({"part_no": part.group(), "model_no": fields[0], "quantity": fields[-1]})
    return models


def extract_pdf_text(pdf_path: Path) -> dict:
    with pymupdf.open(pdf_path) as document:
        if not document.is_pdf:
            raise ValueError("The input must be a PDF.")
        if document.needs_pass:
            raise ValueError("The PDF requires a password.")
        page_texts = [extract_page_text(page) for page in document]

    printed_date, date_prefix = document_date(page_texts)
    pages = []
    for number, text in enumerate(page_texts, start=1):
        trips = {
            trip for year, month_day, trip in TRIP_PATTERN.findall(text)
            if date_prefix is None or year + month_day == date_prefix
        }
        locations = {
            "shah alam" if match.group(1).upper().startswith("SHAH") else "bukit raja"
            for match in LOCATION_PATTERN.finditer(text)
        }
        location = next(iter(locations)) if len(locations) == 1 else None
        suffix = LOCATION_SUFFIX.get(location)
        order_ids = {match.upper() for match in ORDER_ID_PATTERN.findall(text)}
        remarks = f"{next(iter(order_ids))}-{suffix}" if suffix and len(order_ids) == 1 else None
        pages.append({
            "page": number,
            "trip_no": next(iter(trips)) if len(trips) == 1 else None,
            "location": location,
            "remarks": remarks,
            "models": extract_models(text),
            "text": text,
            "numbers": NUMBER_PATTERN.findall(DATE_PATTERN.sub(" ", text)),
        })
    return {"source_file": pdf_path.name, "date": printed_date, "page_count": len(pages), "pages": pages}


def expand_trip_rows(sheet, trip_rows, remarks_by_trip, remarks_column):
    """Insert rows for extra remarks and keep the trip and ETA boxes merged."""
    extra_rows = {row + 3: len(remarks_by_trip[trip]) - 3 for trip, row in trip_rows.items()
                  if len(remarks_by_trip.get(trip, [])) > 3}
    if not extra_rows:
        return trip_rows

    ranges = [str(region) for region in sheet.merged_cells.ranges]
    bounds = [region.bounds for region in sheet.merged_cells.ranges]
    for region in ranges:
        sheet.unmerge_cells(region)

    for start, count in sorted(extra_rows.items(), reverse=True):
        sheet.insert_rows(start, count)
        for old_row in sorted((row for row in sheet.row_dimensions if row >= start), reverse=True):
            dimension = sheet.row_dimensions.pop(old_row)
            dimension.index = old_row + count
            sheet.row_dimensions[dimension.index] = dimension
        for row in range(start, start + count):
            sheet.row_dimensions[row].height = sheet.row_dimensions[start - 1].height
            for column in range(1, remarks_column + 1):
                sheet.cell(row, column)._style = copy(sheet.cell(start - 1, column)._style)

    def shifted(row):
        return row + sum(count for start, count in extra_rows.items() if start <= row)

    for left, top, right, bottom in bounds:
        new_bottom = shifted(bottom)
        if left == right and left in (1, 3) and top in trip_rows.values() and bottom == top + 2:
            new_bottom += extra_rows.get(bottom + 1, 0)
        sheet.merge_cells(start_row=shifted(top), start_column=left, end_row=new_bottom, end_column=right)
    return {trip: shifted(row) for trip, row in trip_rows.items()}


def write_toyota_excel(data: dict, template: Path, destination: Path) -> None:
    try:
        from openpyxl import load_workbook
        from openpyxl.utils import get_column_letter
        from openpyxl.utils.exceptions import InvalidFileException
    except ImportError as error:
        raise ValueError("Excel export requires openpyxl. Install it with python -m pip install openpyxl.") from error

    if not data["date"] or not data["pages"]:
        raise ValueError("The PDF needs a delivery date and at least one page with orders.")
    if destination.suffix.lower() != ".xlsx" or destination.resolve() == template.resolve():
        raise ValueError("Choose a separate .xlsx output file for the export.")
    try:
        workbook = load_workbook(template)
    except (BadZipFile, InvalidFileException) as error:
        raise ValueError(f"Invalid Toyota Excel template: {template}") from error
    if "ASSB2016" not in workbook.sheetnames:
        raise ValueError("The Toyota template is missing the ASSB2016 sheet.")
    sheet = workbook["ASSB2016"]

    remarks_column = next((cell.column for cell in sheet[7] if cell.value == "REMARKS"), None)
    if remarks_column is None:
        raise ValueError("The Toyota template is missing its REMARKS column.")
    model_columns = {}
    location = None
    for column in range(4, remarks_column):
        header = str(sheet.cell(6, column).value or "").strip().lower()
        if header in LOCATION_SUFFIX:
            location = header
        code = sheet.cell(8, column).value
        if location and code is not None:
            model_columns[location, str(code).strip().upper()] = column

    trip_rows = {}
    for row in range(13, sheet.max_row + 1):
        label = re.fullmatch(r"TRIP\s+(\d+)", str(sheet.cell(row, 1).value or "").strip())
        if label and sheet.cell(row, 2).value == "QTY" and sheet.cell(row + 1, 2).value == "KB NO":
            trip_rows[int(label.group(1))] = row
    if not trip_rows:
        raise ValueError("The Toyota template is missing the trip QTY and KB NO rows.")

    totals = {}
    remarks_by_trip = {}
    for page in data["pages"]:
        trip = int(page["trip_no"]) if page["trip_no"] else None
        location = page["location"]
        if trip not in trip_rows or not location or not page["remarks"] or not page["models"]:
            raise ValueError(f"Page {page['page']} is missing a template trip, location, order number, or models.")
        starred_remark = False
        for item in page["models"]:
            model = item["model_no"].upper()
            if model == "614V":
                model = "614"
            quantity = item["quantity"]
            column = model_columns.get((location, model))
            if column is None or not EXCEL_QUANTITY_PATTERN.fullmatch(quantity):
                raise ValueError(f"Page {page['page']} has an unmapped model or invalid quantity: {model}, {location}, {quantity}.")
            special = model in QTY_ROW_MODELS
            key = (trip, column, special)
            total = totals.get(key, 0) + int(quantity.replace(",", ""))
            if total >= 10 ** 15:
                raise ValueError(f"The total for trip {trip}, model {model} is too large for Excel.")
            totals[key] = total
            starred_remark = starred_remark or special
        remark = ("*" if starred_remark else "") + page["remarks"]
        remarks_by_trip.setdefault(trip, []).append(remark)

    trip_rows = expand_trip_rows(sheet, trip_rows, remarks_by_trip, remarks_column)
    sheet["F4"] = f"DATE : {data['date']}"
    for trip, row in trip_rows.items():
        sheet.cell(row, 1).value = f"TRIP\n{trip}"
        for target_row in (row, row + 1):
            for column in range(4, remarks_column):
                sheet.cell(target_row, column).value = None

        remarks = remarks_by_trip.get(trip, [])
        for offset in range(max(3, len(remarks))):
            cell = sheet.cell(row + offset, remarks_column)
            cell.value = remarks[offset] if offset < len(remarks) else None
            if cell.value:
                alignment = copy(cell.alignment)
                alignment.horizontal = "left"
                alignment.vertical = "center"
                alignment.wrapText = False
                alignment.shrinkToFit = True
                cell.alignment = alignment

    for (trip, column, special), total in totals.items():
        cell = sheet.cell(trip_rows[trip] + (0 if special else 1), column)
        cell.value = total
        cell.number_format = '"*"0' if special else "0"
        alignment = copy(cell.alignment)
        alignment.horizontal = alignment.vertical = "center"
        alignment.wrapText = False
        alignment.shrinkToFit = True
        cell.alignment = alignment

    last_row = max(row + max(3, len(remarks_by_trip.get(trip, []))) - 1 for trip, row in trip_rows.items())
    sheet.print_area = f"A4:{get_column_letter(remarks_column)}{last_row}"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = sheet.page_setup.fitToHeight = 1
    sheet.sheet_properties.pageSetUpPr.fitToPage = True

    content = BytesIO()
    workbook.save(content)
    output = destination.open("xb")
    try:
        with output:
            output.write(content.getbuffer())
    except OSError:
        destination.unlink(missing_ok=True)
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, help="Input PDF. Defaults to PDF_PATH in this script.")
    parser.add_argument("--excel", nargs="?", const="", metavar="OUTPUT",
                        help="Write the Toyota workbook, optionally to the specified .xlsx path.")
    parser.add_argument("--template", type=Path, default=TOYOTA_TEMPLATE,
                        help="Excel template to use with --excel. Defaults to the project's Toyota template.")
    args = parser.parse_args()
    if args.pdf is None and not PDF_PATH.strip():
        parser.error("Set PDF_PATH at the top of the script or pass --pdf.")
    pdf_path = (args.pdf or Path(PDF_PATH)).expanduser()
    try:
        result = extract_pdf_text(pdf_path)
        if args.excel is None:
            print(json.dumps(result, indent=2))
            return
        if not result["date"]:
            raise ValueError("No delivery date was found in the PDF.")
        delivery_date = datetime.strptime(result["date"], "%d/%m/%Y").date().isoformat()
        destination = (Path(args.excel).expanduser() if args.excel
                       else pdf_path.with_name(f"Toyota_{delivery_date}_Combined.xlsx"))
        write_toyota_excel(result, args.template.expanduser(), destination)
    except (OSError, ValueError, RuntimeError) as error:
        raise SystemExit(f"Could not process the PDF: {error}") from error
    print(f"Saved {destination.resolve()}")


if __name__ == "__main__":
    main()
