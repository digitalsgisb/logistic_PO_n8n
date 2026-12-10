import ExcelJS from 'exceljs';
import type { Order } from './types.ts';
import { headers } from './mapping.ts';

const usesQtyRow = (code: string) => code === '614' || code === 'HU83';
// Explicit line breaks reproduce the supplied reference instead of leaving Excel
// to split part descriptions in the middle of identifiers such as KB61-CA.
const partDescriptions: Record<string, string> = {
  '9V82': 'Cpt\nassy flr',
  D847: 'Cpt\nassy flr',
  G360: 'Cpt\nassy flr\n( PET )',
  G361: 'Cpt\nassy flr\n( HEV )',
  '56C2': 'Cpt\nassy flr-\n290',
  '56C3': 'Cpt\nassy\nflr-\n300',
  '590V': 'Cpt\nassy\nflr',
  '614': 'C.BOX',
  '812': 'Mat\nlug\ncomp\nflr\n380',
  '815V': 'Cov\nlug\ncomp\ndoor',
  '818V': 'Cov\nlug\nc.t\nin\nLH\n200',
  '816V': 'Cov\nlug\nc.t\nin\nRH\n290',
  '817V': 'Cov\nlug\nRH\n300',
  '819V': 'Cov\nlug\nLH\n300',
  '824V': 'Cov\nAssy\nspare\nwheel\n320',
  '823V': 'Cov\nAssy\nspare\nwheel\n310',
  '822V': 'Pan.as\nsy LH\n540',
  '821V': 'Pan.as\nsy RH\n550',
  HU83: 'HOOK',
  '239X': 'FC\n(AT)',
  '240X': 'FC\n(MT)',
  '238X': 'FC\n(FR)',
  HU82: 'FC\n(RR)',
  KH97: 'FC\nKL41-\nC0',
  ZP47: 'RR\nKB61-\nCC',
  KH98: 'FC\nKL61\nC0',
  JP01: 'RR\nKB61-\nCA',
};

export function batchFilename(orders: Order[], workbookDate?: string) {
  if (workbookDate) return `Toyota_${workbookDate}_Combined.xlsx`;
  const dates = [...new Set(orders.map((order) => order.delivery_date))].sort();
  if (dates.length !== 1) throw new Error('Each workbook must contain exactly one delivery date.');
  return `Toyota_${dates[0]}_Combined.xlsx`;
}

export function ordersByDate(orders: Order[]): [string, Order[]][] {
  const groups = new Map<string, Order[]>();
  for (const order of orders) {
    const group = groups.get(order.delivery_date) ?? [];
    group.push(order);
    groups.set(order.delivery_date, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** Orders are validated and deduplicated by assemble before reaching this writer. */
export async function writeBatch(orders: Order[], template: string, destination: string, workbookDate?: string) {
  if (!orders.length) throw new Error('No valid orders to include in the workbook.');
  batchFilename(orders, workbookDate); // Reject mixed dates unless the dispatch date is supplied.
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(template);
  const original = wb.getWorksheet('ASSB2016');
  if (!original) throw new Error('Toyota template is missing ASSB2016.');
  for (const [code, map] of Object.entries(headers))
    if (String(original.getCell(8, map.column).value) !== code)
      throw new Error(`Template header mismatch: ${code}.`);

  // Each output contains one daily template; the engine groups orders before calling this writer.
  const dates = workbookDate ? [workbookDate] : [...new Set(orders.map((order) => order.delivery_date))].sort();
  for (const date of dates) {
    const sheet = original;
    const tripOrdersByTrip = Array.from({ length: 10 }, (_, index) =>
      orders.filter((order) => (workbookDate || order.delivery_date === date) && order.trip === index + 1),
    );
    const extraRows = tripOrdersByTrip.map((group) => Math.max(0, group.length - 3));
    const addedRows = extraRows.reduce((sum, count) => sum + count, 0);
    if (addedRows) {
      // ExcelJS does not relocate merged ranges reliably during row insertion.
      // Unmerge first, then rebuild the ranges around the expanded trip blocks.
      const merges = [...sheet.model.merges];
      for (const range of merges) sheet.unMergeCells(range);
      for (let index = 9; index >= 0; index--) {
        if (!extraRows[index]) continue;
        const insertAt = 16 + index * 3;
        sheet.insertRows(insertAt, Array.from({ length: extraRows[index] }, () => []), 'i+');
        for (let offset = 0; offset < extraRows[index]; offset++)
          sheet.getRow(insertAt + offset).height = sheet.getRow(insertAt - 1).height;
      }
      const shiftedRow = (row: number, end: boolean) => row + extraRows.reduce(
        (sum, count, index) => sum + (15 + index * 3 < row || (end && 15 + index * 3 === row) ? count : 0),
        0,
      );
      for (const range of merges) {
        const match = range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/)!;
        sheet.mergeCells(`${match[1]}${shiftedRow(+match[2], false)}:${match[3]}${shiftedRow(+match[4], true)}`);
      }
    }
    // Force every generated daily sheet to one A4 landscape page.
    sheet.pageSetup.paperSize = 9;
    sheet.pageSetup.orientation = 'landscape';
    sheet.pageSetup.fitToPage = true;
    sheet.pageSetup.fitToWidth = 1;
    sheet.pageSetup.fitToHeight = 1;
    sheet.pageSetup.printArea = `A4:AE${42 + addedRows}`;
    sheet.pageSetup.margins = { left: 0.1, right: 0.1, top: 0.1, bottom: 0.1, header: 0, footer: 0 };
    // Keep the reference template's column proportions, header heights and Tahoma
    // typography. Only generated values need separate fitting rules below.
    for (const [code, description] of Object.entries(partDescriptions)) {
      const cell = sheet.getCell(9, headers[code].column);
      cell.style = structuredClone(cell.style);
      cell.value = description;
      cell.font = { ...cell.font, size: description.split('\n').length >= 6 ? 16 : 18 };
      cell.alignment = { ...cell.alignment, wrapText: true, shrinkToFit: false };
    }
    const [year, month, day] = date.split('-');
    sheet.getCell('F4').value = `DATE : ${day}/${month}/${year}`;
    let row = 13;
    for (let trip = 1; trip <= 10; trip++) {
      const tripOrders = tripOrdersByTrip[trip - 1];
      const rowCount = 3 + extraRows[trip - 1];
      const tripLabel = sheet.getCell(row, 1);
      tripLabel.style = structuredClone(tripLabel.style);
      tripLabel.value = `TRIP\n${trip}`;
      tripLabel.alignment = { ...tripLabel.alignment, wrapText: true, shrinkToFit: false };
      const quantities = new Map<string, { part: string; total: number }>();
      for (const order of tripOrders)
        for (const item of order.items) {
          const previous = quantities.get(item.item_code);
          if (previous && previous.part !== item.part_number)
            throw new Error(`Conflicting part numbers for ${item.item_code} on ${date}, trip ${trip}.`);
          const total = (previous?.total ?? 0) + item.total_quantity;
          if (!Number.isSafeInteger(total))
            throw new Error(`Quantity total is too large for ${item.item_code}.`);
          quantities.set(item.item_code, {
            part: item.part_number,
            total,
          });
        }
      for (const [code, { total }] of quantities) {
        const targetRow = usesQtyRow(code) ? row : row + 1;
        const cell = sheet.getCell(targetRow, headers[code].column);
        cell.value = total;
        // Template cells can share style objects; each quantity needs its own markers.
        cell.style = structuredClone(cell.style);
        cell.font = { ...cell.font, name: 'Tahoma', size: 24, bold: true };
        cell.alignment = { ...cell.alignment, horizontal: 'center', vertical: 'middle', wrapText: false, shrinkToFit: true };
        // A literal prefix in the number format keeps the underlying value numeric.
        cell.numFmt = usesQtyRow(code) ? '"*"0' : '0';
      }

      // Each PO gets its own cell; expanded trip blocks keep overflow in the same trip.
      const numbers = tripOrders.map((order) =>
        order.items.some((item) => usesQtyRow(item.item_code)) ? `*${order.kb_number}` : order.kb_number,
      );
      for (let i = 0; i < rowCount; i++) {
        const cell = sheet.getCell(row + i, 31);
        cell.value = numbers[i] ?? null;
        if (numbers[i]) {
          cell.font = { ...cell.font, name: 'Tahoma', size: 20, bold: true };
          cell.alignment = {
            ...cell.alignment,
            horizontal: 'left',
            vertical: 'middle',
            wrapText: false,
            shrinkToFit: true,
          };
          sheet.getRow(row + i).height = Math.max(sheet.getRow(row + i).height ?? 15, 32);
        }
      }
      row += rowCount;
    }
  }
  wb.creator = 'Logistic Digital';
  wb.created = new Date();
  wb.modified = new Date();
  await wb.xlsx.writeFile(destination);
}
