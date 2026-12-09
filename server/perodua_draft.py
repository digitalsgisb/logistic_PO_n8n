"""Editable workbook cells tied to original Perodua documents and item rows."""
from datetime import date, datetime, time
import re

from excel_export import HEADERS, PG_HEADERS, build_workbook, export_items
from perodua_rules import pido_family


def cell_kind(header):
    if header in ('SUGI No', 'GC No', 'QTY', 'Total Qty', 'TRIP'):
        return 'number'
    if header in ('DATE', 'Current Date', 'Delivery Date'):
        return 'date'
    if header == 'Delivery Time':
        return 'time'
    return 'text'


def cell_value(header, value):
    if value == '':
        return None
    kind = cell_kind(header)
    if kind == 'number':
        # Fifteen digits are the most Excel can store exactly for whole numbers.
        if not re.fullmatch(r'[0-9]{1,15}', value):
            raise ValueError(f'{header} must be a whole number with up to 15 digits.')
        return int(value)
    if kind in ('date', 'time'):
        try:
            if kind == 'date':
                parsed = date.fromisoformat(value)
                if parsed.year < 1900 or value != parsed.isoformat():
                    raise ValueError()
                return parsed
            return datetime.strptime(value, '%H:%M').time()
        except ValueError:
            raise ValueError(f'Enter a valid {header.lower()}.') from None
    if len(value) > 32767 or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', value):
        raise ValueError(f'{header} contains text Excel cannot store.')
    return value


def display_value(value):
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, time):
        return value.strftime('%H:%M')
    return '' if value is None else str(value)


def draft_workbook(documents, pm_rows, pg_rows, edits):
    identities = {id(item): f'{entry["key"]}:{index}' for entry in documents
                  for index, item in enumerate(entry['data']['Item'])}
    pm_keys, pg_keys = [], []
    for entry, item in export_items(documents):
        keys = pg_keys if pido_family(entry['data']['PIDO']) == 'PG' else pm_keys
        keys.append(identities[id(item)])

    def edited(rows, keys, headers):
        output = []
        for row, key in zip(rows, keys, strict=True):
            changes = edits.get(key, {})
            output.append([cell_value(header, changes[header]) if header in changes else value
                           for header, value in zip(headers, row, strict=True)])
        return output

    hide_destination = bool(pm_rows) and all(
        pido_family(row[HEADERS.index('PIDO Number')]) == 'PM' for row in pm_rows)
    workbook = build_workbook(edited(pm_rows, pm_keys, HEADERS), edited(pg_rows, pg_keys, PG_HEADERS),
                              hide_destination=hide_destination)
    if pg_keys and pm_keys:
        return workbook, {'PG': pg_keys, 'PM': pm_keys}
    return workbook, {'Delivery': pg_keys or pm_keys}


def sheet_cells(sheet):
    from openpyxl.cell.cell import MergedCell

    spans = {sheet.cell(region.min_row, region.min_col).coordinate: region.max_row - region.min_row + 1
             for region in sheet.merged_cells.ranges}
    headers = [cell.value for cell in sheet[1]]
    return headers, [[{'address': cell.coordinate, 'column': cell.column, 'value': display_value(cell.value),
                       'span': spans.get(cell.coordinate, 1), 'kind': cell_kind(headers[cell.column - 1])}
                      for cell in row if not isinstance(cell, MergedCell)] for row in sheet.iter_rows(min_row=2)]


def draft_grid(workbook, revision):
    sheets = []
    for sheet in workbook:
        headers, rows = sheet_cells(sheet)
        sheets.append({'name': sheet.title, 'columns': headers, 'rows': rows})
    return {'revision': revision, 'sheets': sheets}


def update_draft_cells(workbook, row_keys, edits, changes):
    from openpyxl.cell.cell import MergedCell
    from openpyxl.utils.cell import coordinate_to_tuple

    if not isinstance(changes, list) or not changes:
        raise ValueError('Select at least one cell to save.')
    spans = {(sheet.title, region.min_row, region.min_col): region.max_row
             for sheet in workbook for region in sheet.merged_cells.ranges}
    for change in changes:
        if not isinstance(change, dict):
            raise ValueError('Invalid workbook cell edit.')
        name, address, value = (change.get(key) for key in ('sheet', 'address', 'value'))
        if (not isinstance(name, str) or name not in row_keys or not isinstance(address, str)
                or not re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', address) or not isinstance(value, str)):
            raise ValueError('Invalid workbook cell edit.')
        sheet = workbook[name]
        row, column = coordinate_to_tuple(address)
        if row < 2 or row > len(row_keys[name]) + 1 or column > sheet.max_column:
            raise ValueError(f'{address} is outside the editable workbook rows.')
        if isinstance(sheet.cell(row, column), MergedCell):
            raise ValueError(f'Edit the visible cell at the top of the merged range containing {address}.')
        header = sheet.cell(1, column).value
        cell_value(header, value)
        end = spans.get((name, row, column), row)
        for key in row_keys[name][row - 2:end - 1]:
            edits.setdefault(key, {})[header] = value
