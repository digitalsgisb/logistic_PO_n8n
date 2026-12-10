import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { assemble, destination, kbNumber, validatePage, headers, sourceItems, sourceDeliveryDate, isZeroOrder } from '../server/mapping.ts';
import { batchFilename, ordersByDate, writeBatch } from '../server/workbook.ts';
import { readPdf } from '../server/pdf.ts';
import { orders, pageFor, pdfFor, textFor } from './helpers.ts';
import { Store } from '../server/store.ts';
import { Engine } from '../server/engine.ts';
import { config } from '../server/config.ts';
import { LegacyToyotaExtraction } from '../server/legacy.ts';
import { extractToyotaPage } from '../server/toyota.ts';

test('614V source rows validate exactly and write quantities to the existing 614 column', async () => {
  const extraction = structuredClone(orders[3]);
  extraction.items = [{ ...extraction.items[0], item_code: '614V' }];
  const page = pageFor(extraction);
  assert.deepEqual(sourceItems(page.text), extraction.items);
  const result = assemble([page]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.orders[0].items[0].item_code, '614');
  assert.equal(page.extraction!.items[0].item_code, '614V');
  assert.throws(() => validatePage({ ...extraction, items: [{ ...extraction.items[0], item_code: '614' }] }, page), /not found together/);
  const wrongPlant = pageFor({ ...extraction, destination: 'SHAH ALAM' });
  assert.throws(() => validatePage(wrongPlant.extraction, wrongPlant), /wrong plant section/);
  const unknown = pageFor({ ...extraction, items: [{ ...extraction.items[0], item_code: '614X' }] });
  assert.throws(() => validatePage(unknown.extraction, unknown), /Unknown item/);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-614v-'));
  try {
    const file = path.join(dir, 'alias.xlsx');
    await writeBatch(result.orders, 'templates/toyota.xlsx', file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const sheet = wb.getWorksheet('ASSB2016')!;
    assert.equal(String(sheet.getCell(8, headers['614'].column).value), '614');
    assert.equal(sheet.getCell(16, headers['614'].column).value, extraction.items[0].total_quantity);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('only CBOX and HOOK use QTY and stars; all other parts use plain KB NO quantities on every trip', async () => {
  const base = validatePage(pageFor().extraction, pageFor());
  const batch = [];
  for (let trip = 1; trip <= 10; trip++) {
    for (const destination of ['BUKIT RAJA', 'SHAH ALAM'] as const) {
      const items = Object.entries(headers)
        .filter(([, map]) => map.destination === destination)
        .map(([code]) => ({ ...base.items[0], item_code: code, total_quantity: 20 }));
      const common = { ...base, destination, trip, delivery_sequence: `20260903${String(trip).padStart(2, '0')}` };
      batch.push(
        { ...common, kb_number: `BASE-${destination}-${trip}`, items: items.filter((item) => !['614', 'HU83'].includes(item.item_code)).map((item) => ({ ...item, total_quantity: 10 })) },
        { ...common, kb_number: `SPECIAL-${destination}-${trip}`, items },
      );
    }
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-qty-kb-'));
  try {
    const file = path.join(dir, 'all-trips.xlsx');
    await writeBatch(batch, 'templates/toyota.xlsx', file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const sheet = wb.worksheets[0];
    for (let trip = 1; trip <= 10; trip++) {
      const row = 13 + (trip - 1) * 4;
      for (const [code, { column }] of Object.entries(headers)) {
        const qty = ['614', 'HU83'].includes(code);
        const cell = sheet.getCell(row + (qty ? 0 : 1), column);
        assert.equal(cell.value, qty ? 20 : 30, `${code} trip ${trip}`);
        assert.equal(cell.numFmt, qty ? '"*"0' : '0', `${code} trip ${trip} stars`);
        assert.equal(sheet.getCell(row + (qty ? 1 : 0), column).value, null);
        assert.equal(sheet.getCell(row + 2, column).value, null);
      }
      const remarks = [row, row + 1, row + 2, row + 3].map((r) => sheet.getCell(r, 31).value);
      for (const destination of ['BUKIT RAJA', 'SHAH ALAM']) {
        assert.ok(remarks.includes(`BASE-${destination}-${trip}`));
        assert.ok(remarks.includes(`*SPECIAL-${destination}-${trip}`));
      }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('four sample orders produce one daily sheet with nine quantities and PO numbers in Remarks', async () => {
  const pages = orders.map((o, i) => ({ ...pageFor(o, String(i)), number: i + 1 }));
  const result = assemble(pages);
  assert.deepEqual(result.errors, []);
  assert.equal(result.orders.length, 4);
  assert.equal(
    result.orders.reduce((s, o) => s + o.items.length, 0),
    9,
  );
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-workbooks-'));
  try {
    const file = path.join(dir, batchFilename(result.orders));
    await writeBatch(result.orders, 'templates/toyota.xlsx', file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    assert.equal(wb.worksheets.length, 1);
    const s = wb.getWorksheet('ASSB2016')!;
    assert.equal(s.getCell('F4').value, 'DATE : 03/09/2026');
    for (const order of result.orders)
      for (const item of order.items) {
        const row = 13 + (order.trip - 1) * 3,
          col = headers[item.item_code].column;
        const qty = ['614', 'HU83'].includes(item.item_code);
        assert.equal(s.getCell(row + (qty ? 0 : 1), col).value, item.total_quantity);
        assert.equal(s.getCell(row + (qty ? 1 : 0), col).value, null);
        assert.equal(s.getCell(row + 2, col).value, null);
      }
    assert.equal(s.getCell('A25').value, 'TRIP\n5');
    assert.equal(s.getCell('H10').value, null);
    assert.equal(s.getCell('C13').value, null);
    assert.equal(s.getCell('V13').value, 1200);
    assert.equal(s.getCell('AE13').value, '*SGIS12AA0747-SA');
    assert.equal(s.getCell('AE14').value, 'SGIS12DA3251-SA');
    assert.equal(s.getCell('AE16').value, 'SGIS12DA3252-SA');
    assert.equal(s.getCell('AE17').value, 'SGIS13FA5002-BR');
    assert.equal(s.getCell('H16').value, null);
    assert.equal(s.getCell('H17').value, 30);
    assert.equal(s.getCell('H19').value, null);
    assert.equal(s.getCell('AE19').value, null);
    assert.equal(s.getCell('AE17').font.size, 20);
    assert.equal(s.getCell('AE17').font.bold, true);
    assert.equal(s.getCell('AE15').value, null);
    assert.equal(s.pageSetup.printArea, 'A4:AE42');
    assert.equal(s.pageSetup.paperSize, 9);
    assert.equal(s.pageSetup.orientation, 'landscape');
    assert.equal(s.pageSetup.fitToPage, true);
    assert.equal(s.pageSetup.fitToWidth, 1);
    assert.equal(s.pageSetup.fitToHeight, 1);
    assert.equal(s.pageSetup.margins?.top, 0.1);
    assert.equal(s.getRow(42).height, 35.1);
    assert.equal(s.getCell('A4').font.size, 18);
    assert.equal(s.getCell('D8').font.size, 18);
    assert.equal(s.getCell('V13').font.size, 24);
    assert.equal(s.getCell('V13').font.name, 'Tahoma');
    assert.equal(s.getCell('V13').font.bold, true);
    assert.equal(s.getCell('V13').alignment.shrinkToFit, true);
    assert.equal(!!s.getCell('V13').alignment.wrapText, false);
    assert.equal(!!s.getCell('AE13').alignment.wrapText, false);
    assert.equal(s.getCell('AE13').alignment.shrinkToFit, true);
    assert.equal(s.getCell('A13').value, 'TRIP\n1');
    assert.equal(s.getCell('A13').alignment.wrapText, true);
    const reference = new ExcelJS.Workbook();
    await reference.xlsx.readFile('templates/toyota.xlsx');
    const referenceSheet = reference.getWorksheet('ASSB2016')!;
    for (let column = 1; column <= 31; column++)
      assert.equal(s.getColumn(column).width, referenceSheet.getColumn(column).width);
    for (const address of ['A4', 'D6', 'A7', 'D8', 'D9', 'M9', 'AE7', 'B13'])
      assert.deepEqual(s.getCell(address).font, referenceSheet.getCell(address).font, address);
    assert.equal(s.getRow(9).height, referenceSheet.getRow(9).height);
    assert.equal(s.getCell('N9').value, 'Cov\nlug\nc.t\nin\nLH\n200');
    assert.equal(s.getCell('N9').font.size, 16);
    assert.equal(s.getCell('AD9').value, 'RR\nKB61-\nCA');
    assert.equal(s.getCell('T9').value, 'Pan.as\nsy LH\n540');
    assert.equal(s.getCell('V13').numFmt, '"*"0');
    assert.equal(s.getCell('W14').numFmt, '0');
    assert.equal(s.getCell('D17').numFmt, '0');
    assert.equal(s.getCell('W17').numFmt, '0');
    assert.ok(s.model.merges.includes('D6:U6'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('shared quantities add within a date; different dates produce separate workbooks', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-combined-'));
  try {
    const a = validatePage(pageFor().extraction, pageFor());
    const sameTrip = { ...structuredClone(a), source_order_id: 'SGIS12AA0748', kb_number: 'SGIS12AA0748-SA' };
    const otherDate = {
      ...structuredClone(a),
      source_order_id: 'SGIS12AA0749',
      kb_number: 'SGIS12AA0749-SA',
      delivery_date: '2026-09-04',
      delivery_sequence: '2026090401',
    };
    const file = path.join(dir, 'combined.xlsx');
    const groups = ordersByDate([otherDate, a, sameTrip]);
    assert.deepEqual(
      groups.map(([date]) => date),
      ['2026-09-03', '2026-09-04'],
    );
    const sheets = [];
    for (const [, dailyOrders] of groups) {
      const dailyFile = path.join(dir, batchFilename(dailyOrders));
      await writeBatch(dailyOrders, 'templates/toyota.xlsx', dailyFile);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(dailyFile);
      assert.equal(wb.worksheets.length, 1);
      assert.equal(wb.worksheets[0].name, 'ASSB2016');
      sheets.push(wb.worksheets[0]);
    }
    const [first, second] = sheets;
    await assert.rejects(
      writeBatch([a, otherDate], 'templates/toyota.xlsx', file),
      /exactly one delivery date/,
    );
    assert.equal(first.getCell('V13').value, 2400);
    assert.equal(second.getCell('V13').value, 1200);
    assert.equal(first.getCell('V13').numFmt, '"*"0');
    assert.equal(second.getCell('V13').numFmt, '"*"0');
    assert.equal(first.getCell('AE14').value, '*SGIS12AA0748-SA');
    assert.equal(second.getCell('AE13').value, '*SGIS12AA0749-SA');
    assert.equal(second.getCell('AE14').value, null);
    assert.equal(second.getCell('F4').value, 'DATE : 04/09/2026');
    assert.deepEqual(first.model.merges, second.model.merges);
    assert.deepEqual(first.pageSetup, second.pageSetup);
    assert.equal(first.getColumn(31).width, second.getColumn(31).width);
    const crowded = Array.from({ length: 7 }, (_, i) => ({
      ...structuredClone(a),
      source_order_id: `SGIS12AA${8000 + i}`,
      kb_number: `SGIS12AA${8000 + i}-SA`,
    }));
    await writeBatch(crowded, 'templates/toyota.xlsx', file);
    const many = new ExcelJS.Workbook();
    await many.xlsx.readFile(file);
    const sheet = many.worksheets[0];
    assert.equal(sheet.getCell('V13').value, 8400);
    assert.equal(sheet.getCell('V13').numFmt, '"*"0');
    assert.deepEqual(
      Array.from({ length: 7 }, (_, i) => sheet.getCell(13 + i, 31).value),
      crowded.map(order => `*${order.kb_number}`),
    );
    sameTrip.items[0].part_number = 'XXXXX-XXXXX-XX';
    await assert.rejects(
      writeBatch([a, sameTrip], 'templates/toyota.xlsx', file),
      /Conflicting part numbers/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('five POs occupy separate remarks cells without overwriting the following trip', async () => {
  const base = validatePage(pageFor(orders[1]).extraction, pageFor(orders[1]));
  const tripOne = Array.from({ length: 5 }, (_, i) => ({
    ...structuredClone(base),
    source_order_id: `SGIS12DA${8000 + i}`,
    kb_number: `SGIS12DA${8000 + i}-SA`,
  }));
  const tripTwo = validatePage(pageFor(orders[2]).extraction, pageFor(orders[2]));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-single-po-cell-'));
  try {
    const file = path.join(dir, 'five-orders.xlsx');
    await writeBatch([...tripOne, tripTwo], 'templates/toyota.xlsx', file);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.worksheets[0];
    assert.deepEqual(
      Array.from({ length: 5 }, (_, i) => sheet.getCell(13 + i, 31).value),
      tripOne.map((order) => order.kb_number),
    );
    assert.equal(sheet.getCell('AE18').value, tripTwo.kb_number);
    assert.equal(sheet.getCell(14, headers[base.items[0].item_code].column).value,
      base.items[0].total_quantity * 5);
    assert.equal(sheet.getCell(19, headers[tripTwo.items[0].item_code].column).value,
      tripTwo.items[0].total_quantity);
    assert.equal(sheet.getCell('A18').value, 'TRIP\n2');
    assert.equal(sheet.getCell('B16').value, null);
    assert.equal(sheet.getCell('B17').value, null);
    assert.ok(sheet.model.merges.includes('A13:A17'));
    assert.ok(sheet.model.merges.includes('C13:C17'));
    assert.ok(sheet.model.merges.includes('A18:A20'));
    assert.equal(sheet.pageSetup.printArea, 'A4:AE44');
    assert.equal(sheet.pageSetup.fitToHeight, 1);
    assert.equal(sheet.getCell('AE17').font.bold, true);
    assert.deepEqual(sheet.getCell('AE16').border, sheet.getCell('AE15').border);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('remarks follow the input order and a standalone HOOK order still gets a star', async () => {
  const sample = orders.map((o, i) => validatePage(pageFor(o, String(i)).extraction, pageFor(o, String(i))));
  const hook = structuredClone(sample[0]);
  hook.items[0].total_quantity = 600;
  const third = { ...sample[2], trip: 1, delivery_sequence: '2026090301' };
  const bukit = { ...sample[3], trip: 1, delivery_sequence: '2026090301' };
  const input = [hook, sample[1], third, bukit];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-destination-markers-'));
  try {
    for (const batch of [input, [...input].reverse(), [hook, bukit]]) {
      const file = path.join(dir, 'markers.xlsx');
      await writeBatch(batch, 'templates/toyota.xlsx', file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(file);
      const sheet = wb.worksheets[0];
      const remarks = [13, 14, 15, 16].map((r) => sheet.getCell(r, 31).value);
      assert.deepEqual(remarks.filter(Boolean), batch.map(order =>
        order === hook ? `*${order.kb_number}` : order.kb_number));
      assert.ok(remarks.includes('SGIS13FA5002-BR'));
      assert.equal(sheet.getCell('D13').numFmt, '0');
      assert.equal(sheet.getCell('V13').value, 600);
      assert.equal(sheet.getCell('V13').numFmt, '"*"0');
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('destination normalization and suffix derivation preserve the original ID', () => {
  assert.equal(destination('ASSB BKT RAJA'), 'BUKIT RAJA');
  assert.equal(destination('ASSB BUKIT RAJA'), 'BUKIT RAJA');
  assert.equal(kbNumber('SGIS12AA0747', 'SHAH ALAM'), 'SGIS12AA0747-SA');
  assert.equal(kbNumber('SGIS13FA5002', 'BUKIT RAJA'), 'SGIS13FA5002-BR');
  assert.throws(() => kbNumber('SGIS12AA0747-SA', 'SHAH ALAM'));
  const p = pageFor();
  const o = validatePage(p.extraction, p);
  assert.equal(o.source_order_id, 'SGIS12AA0747');
  assert.equal(o.trip, 1);
  assert.equal(p.extraction?.source_order_id, 'SGIS12AA0747');
});

test('reprint system codes are not mistaken for additional order identifiers', () => {
  const p = pageFor(orders[3]);
  p.text += '\nREPRINT # 1 (SGIS1P02)';
  const order = validatePage(p.extraction, p);
  assert.equal(order.source_order_id, 'SGIS13FA5002');
  assert.equal(assemble([p]).orders.length, 1);
});

test('local Toyota extraction requires a unique printed PO, route, pagination, and reconciled quantities', () => {
  const printed = textFor(orders[0]);
  assert.deepEqual(extractToyotaPage(printed), orders[0]);
  for (const [text, reason] of [
    [printed + '\nSGIS12DA3326', /PO number/],
    [printed.replace('2026090301', '2026090401'), /delivery date and sequence/],
    [printed + '\nWS02-02', /route/],
    [printed + '\n1/2', /page numbering/],
    [printed.replace(' 3 1200', ' 3 1199'), /quantities/],
    [printed.replace('TOTAL 3', 'TOTAL 2'), /TOTAL/],
  ] as const) assert.throws(() => extractToyotaPage(text), reason);
});

test('legacy callback uses the unique printed PO ID and rejects ambiguous or missing source IDs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-printed-id-'));
  const store = new Store(dir);
  try {
    const engine = new Engine(store, { ...config, dataDir: dir });
    const legacy = new LegacyToyotaExtraction(store, { n8nWebhook: '', serviceSecret: '' }, job => engine.finish(job));
    const expected = { ...structuredClone(orders[1]), source_order_id: 'SGIS12DA3325',
      delivery_date: '2026-10-28' };
    const text = textFor(expected).replace('03/09/2026', '28/10/2026');
    // Barcode and readable representations repeat the same ID on the real PDS.
    const printed = `${text}\n*11 SGIS12DA3325*\nREPRINT # 1 (SGIS1P02)`;
    for (const [index, modelId] of ['11 SGIS12DA3325', 'SGIS12DA3325-SA', '', 'SGIS12DA3326'].entries()) {
      const page = { ...pageFor(expected), text: printed, state: 'extracting' as const,
        extraction: undefined };
      const job = { id: `printed-id-${index}`, state: 'processing' as const, stage: 'test',
        attempt: 'first', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        files: [], pages: [page], results: [] };
      store.save(job);
      legacy.result(job.id, job.attempt, page.id, { ...expected, source_order_id: modelId });
      const saved = store.get(job.id)!;
      assert.equal(saved.pages[0].extraction!.source_order_id, expected.source_order_id);
      await engine.finish(saved);
      assert.equal(store.get(job.id)!.state, 'completed');
      assert.equal(store.getDate('2026-10-28')!.orders.length, 1);
      assert.equal(store.getDate('2026-10-28')!.orders[0].kb_number, 'SGIS12DA3325-SA');
    }
    for (const [index, source] of [printed + '\nSGIS12DA3326', printed.replaceAll('SGIS12DA3325', '')].entries()) {
      const page = { ...pageFor(expected), text: source, state: 'extracting' as const,
        extraction: undefined };
      const job = { id: `ambiguous-id-${index}`, state: 'processing' as const, stage: 'test',
        attempt: 'first', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        files: [], pages: [page], results: [] };
      store.save(job);
      legacy.result(job.id, job.attempt, page.id, expected);
      const result = assemble(store.get(job.id)!.pages);
      assert.equal(result.orders.length, 0);
      assert.match(result.errors[0].error!, /identifier does not match/);
    }
  } finally {
    store.db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('legacy callback takes destination from the printed plant and blocks missing or conflicting plants', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-printed-plant-'));
  const store = new Store(dir);
  try {
    const engine = new Engine(store, { ...config, dataDir: dir });
    const legacy = new LegacyToyotaExtraction(store, { n8nWebhook: '', serviceSecret: '' }, job => engine.finish(job));
    let index = 0;
    for (const expected of [orders[1], orders[3]]) {
      for (const modelDestination of ['', 'UNKNOWN', 'SHAH ALAM BUKIT RAJA',
        expected.destination === 'SHAH ALAM' ? 'BUKIT RAJA' : 'SHAH ALAM']) {
        const page = { ...pageFor(expected), state: 'extracting' as const, extraction: undefined };
        if (expected.destination === 'BUKIT RAJA')
          page.text = page.text.replace('BUKIT RAJA', 'BKT RAJA');
        const job = { id: `printed-plant-${index++}`, state: 'processing' as const, stage: 'test',
          attempt: 'first', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          files: [], pages: [page], results: [] };
        store.save(job);
        legacy.result(job.id, job.attempt, page.id, { ...expected, destination: modelDestination });
        const saved = store.get(job.id)!;
        assert.equal(saved.pages[0].extraction!.destination, expected.destination);
        await engine.finish(saved);
        assert.equal(store.get(job.id)!.state, 'completed');
        const order = store.getDate(expected.delivery_date)!.orders.find(o => o.source_order_id === expected.source_order_id)!;
        assert.equal(order.destination, expected.destination);
        assert.equal(order.kb_number, `${expected.source_order_id}-${expected.destination === 'SHAH ALAM' ? 'SA' : 'BR'}`);
      }
    }
    for (const plant of ['UNKNOWN', 'SHAH ALAM BUKIT RAJA']) {
      const page = { ...pageFor(orders[1]), state: 'extracting' as const, extraction: undefined };
      page.text = page.text.replace('SHAH ALAM', plant);
      const job = { id: `invalid-plant-${index++}`, state: 'processing' as const, stage: 'test',
        attempt: 'first', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        files: [], pages: [page], results: [] };
      store.save(job);
      legacy.result(job.id, job.attempt, page.id, orders[1]);
      const saved = store.get(job.id)!;
      assert.equal(saved.pages[0].state, 'error');
      assert.match(saved.pages[0].error!, /Destination is missing or conflicting/);
      assert.equal(assemble(saved.pages).orders.length, 0);
    }
  } finally {
    store.db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('legacy callback recovers printed fields even when all model fields are wrong', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-source-fields-'));
  const store = new Store(dir);
  try {
    const engine = new Engine(store, { ...config, dataDir: dir });
    const legacy = new LegacyToyotaExtraction(store, { n8nWebhook: '', serviceSecret: '' }, job => engine.finish(job));
    const texts = await readPdf(pdfFor(orders.map(order => `${textFor(order)}\n${order.page_number}/${order.page_count}\n${order.route}`)));
    const pages = orders.map((order, index) => ({ ...pageFor(order, `p${index}`),
      text: texts[index], number: index + 1, state: 'extracting' as const, extraction: undefined }));
    const job = { id: 'source-fields', state: 'processing' as const, stage: 'test', attempt: 'first',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      files: [], pages, results: [] };
    store.save(job);
    for (const page of pages) legacy.result(job.id, job.attempt, page.id, {
      source_order_id: '', destination: '', delivery_date: '', route: 'PA1-10',
      page_number: 99, page_count: 99, items: [],
    });
    const saved = store.get(job.id)!;
    const result = assemble(saved.pages);
    assert.deepEqual(result.errors, []);
    assert.equal(result.orders.length, 4);
    assert.deepEqual(result.orders.map(order => order.route), orders.map(order => order.route));
    assert.deepEqual(result.orders.map(order => order.trip), [1, 1, 2, 2]);
    await engine.finish(saved);
    assert.equal(store.get(job.id)!.state, 'completed');
    assert.equal(store.getDate('2026-09-03')!.orders.length, 4);

    for (const [index, text] of [
      textFor(orders[0]).replace('WS02-01', ''),
      textFor(orders[0]) + '\nWS02-02',
      textFor(orders[0]).replace('1/1', ''),
      textFor(orders[0]) + '\n1/2',
      textFor(orders[0]).replace('1/1', '0/1'),
    ].entries()) {
      const page = { ...pageFor(), text, state: 'extracting' as const, extraction: undefined };
      const invalid = { ...job, id: `invalid-source-${index}`, pages: [page] };
      store.save(invalid);
      legacy.result(invalid.id, invalid.attempt, page.id, orders[0]);
      const rejected = assemble(store.get(invalid.id)!.pages);
      assert.equal(rejected.orders.length, 0);
      assert.match(rejected.errors[0].error!, /route|page numbering/);
    }
  } finally {
    store.db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('trip comes from the printed delivery sequence independently of the route suffix', () => {
  for (const trip of [1, 2, 10]) {
    const p = pageFor(orders[3]);
    const sequence = `20260903${String(trip).padStart(2, '0')}`;
    p.text = p.text.replace('2026090302', sequence);
    const result = validatePage(p.extraction, p);
    assert.equal(result.trip, trip);
    assert.equal(result.delivery_sequence, sequence);
    assert.equal(result.route, 'WM02-03');
  }
  const p = pageFor();
  p.text = p.text.replace('WS02-01', 'WS02-12');
  p.extraction!.route = 'WS02-12';
  p.text += '\n2026090301'; // Duplicate text of the same sequence is harmless.
  assert.equal(validatePage(p.extraction, p).trip, 1);
});

test('missing, conflicting, invalid, or wrong-date sequences require review instead of using the route', () => {
  for (const replacement of [
    '',
    '2026090300',
    '2026090311',
    '2026090401',
    '2026090301 2026090302',
    '20260903010',
  ]) {
    const p = pageFor();
    p.text = p.text.replace('2026090301', replacement);
    assert.throws(() => validatePage(p.extraction, p), /[Dd]elivery sequence/);
    assert.equal(assemble([p]).orders.length, 0);
  }
});

test('different delivery sequences across pages of one order require review', () => {
  const first = structuredClone(orders[0]);
  first.page_count = 2;
  const second = { ...structuredClone(first), page_number: 2 };
  const p = pageFor(first, 'a');
  const q = pageFor(second, 'b');
  q.text = q.text.replace('2026090301', '2026090302');
  const result = assemble([p, q]);
  assert.equal(result.orders.length, 0);
  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.every((error) => /Missing pages/.test(error.error!)));
});
test('unknown/conflicting destinations cannot receive a guessed suffix', () => {
  for (const value of ['ASSB UNKNOWN', 'ASSB SHAH ALAM BKT RAJA']) assert.throws(() => destination(value));
  const p = pageFor();
  p.extraction!.destination = 'BUKIT RAJA';
  assert.throws(() => validatePage(p.extraction, p), /Destination/);
});
test('reject hallucinated identifiers, unknown codes, incomplete items, and unsupported routes', () => {
  for (const change of [
    (p: ReturnType<typeof pageFor>) => (p.extraction!.source_order_id = 'SGIS999AA999'),
    (p: ReturnType<typeof pageFor>) => (p.extraction!.items[0].item_code = 'ZZZZ'),
    (p: ReturnType<typeof pageFor>) => (p.extraction!.items = []),
    (p: ReturnType<typeof pageFor>) => (p.extraction!.route = 'PA1-10'),
  ]) {
    const p = pageFor();
    change(p);
    assert.throws(() => validatePage(p.extraction, p));
  }
});
test('validate quantity arithmetic, source row relationships, and TOTAL', () => {
  const p = pageFor();
  p.extraction!.items[0].total_quantity = 3;
  assert.throws(() => validatePage(p.extraction, p), /arithmetic/);
  const q = pageFor();
  q.extraction!.items[0].pack_size = 300;
  q.extraction!.items[0].total_quantity = 900;
  assert.throws(() => validatePage(q.extraction, q), /source/);
  const r = pageFor();
  r.text = r.text.replace('TOTAL 3', 'TOTAL 4');
  assert.throws(() => validatePage(r.extraction, r), /TOTAL/);
});
test('printed item rows and delivery sequence handle a separate pickup date', () => {
  const p = pageFor(orders[3]);
  p.text = p.text.replace('03/09/2026 11:15', '03/09/2026 11:15 01/09/2026 02:20');
  p.text = p.text.replace('58510-0A300-C0 56C3 PACK 30 1 30', '58510-0A300-C0 56C3 BF- H02 30 1 30');
  assert.equal(validatePage(p.extraction, p).delivery_date, '2026-09-03');
  assert.equal(sourceDeliveryDate(p.text), '2026-09-03');
  assert.deepEqual(sourceItems(p.text), orders[3].items);
});
test('a printed zero order is omitted from review and output', () => {
  const p = pageFor();
  p.text = 'ASSB BKT RAJA\n2026092801 1/1\nTOTAL 0\nZERO ORDER';
  p.extraction = undefined;
  p.error = 'AI returned invalid structured output';
  assert.equal(isZeroOrder(p.text), true);
  assert.deepEqual(assemble([p]), { orders: [], errors: [] });
});
test('date ledger combines uploads by printed date and releases only after confirmation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-ledger-'));
  const store = new Store(dir);
  try {
    const engine = new Engine(store, { ...config, dataDir: dir });
    const first = assemble([pageFor(orders[0], 'first')]).orders;
    const second = assemble([pageFor(orders[2], 'second')]).orders;
    await engine.ledger.ingest(first);
    assert.equal(store.getDate('2026-09-03')!.status, 'open');
    assert.equal(store.getDate('2026-09-03')!.orders.length, 1);
    await assert.rejects(engine.ledger.download('2026-09-03'));
    await engine.ledger.ingest(second);
    assert.equal(store.getDate('2026-09-03')!.orders.length, 2);
    const nextDatePage = pageFor({ ...structuredClone(orders[1]), delivery_date: '2026-09-04' }, 'next-date');
    nextDatePage.text = nextDatePage.text.replaceAll('20260903', '20260904').replaceAll('03/09/2026', '04/09/2026');
    const mixed = assemble([pageFor(orders[0], 'mixed-first'), nextDatePage]);
    assert.equal(mixed.errors.length, 0);
    await engine.ledger.ingest(mixed.orders);
    assert.equal(store.getDate('2026-09-03')!.orders.length, 2);
    assert.equal(store.getDate('2026-09-04')!.orders.length, 1);
    await engine.ledger.setComplete('2026-09-03', true);
    const file = (await engine.ledger.download('2026-09-03')).path;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    assert.equal(workbook.worksheets[0].getCell('V13').value, 1200);
    assert.equal(workbook.worksheets[0].getCell('AE16').value, 'SGIS12DA3252-SA');
    await engine.ledger.ingest(second);
    assert.equal(store.getDate('2026-09-03')!.status, 'complete');
    const changed = structuredClone(second[0]);
    changed.items[0].total_quantity += changed.items[0].pack_size;
    changed.items[0].kanban_count += 1;
    await engine.ledger.ingest([changed]);
    assert.equal(store.getDate('2026-09-03')!.status, 'open');
    assert.equal(store.getDate('2026-09-03')!.reopened_reason, 'new_po');
    await assert.rejects(engine.ledger.download('2026-09-03'));
    await engine.ledger.setComplete('2026-09-03', true);
    assert.equal(store.getDate('2026-09-03')!.orders.length, 2);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('identical pages deduplicate but conflicting versions require review', () => {
  const p = pageFor(),
    copy = { ...structuredClone(p), id: 'copy', filename: 'copy.pdf' };
  assert.equal(assemble([p, copy]).orders.length, 1);
  copy.extraction!.items[0].total_quantity = 800;
  copy.extraction!.items[0].kanban_count = 2;
  copy.text = textFor(copy.extraction!);
  assert.equal(assemble([p, copy]).orders.length, 0);
  assert.equal(assemble([p, copy]).errors.length, 1);
});
test('same PO identifier on different printed dates becomes separate date orders', () => {
  const first = pageFor(orders[0], 'date-one');
  const second = pageFor({ ...structuredClone(orders[0]), delivery_date: '2026-09-04' }, 'date-two');
  second.text = second.text.replaceAll('20260903', '20260904').replaceAll('03/09/2026', '04/09/2026');
  const result = assemble([first, second]);
  assert.equal(result.errors.length, 0);
  assert.deepEqual(result.orders.map((order) => order.delivery_date).sort(), ['2026-09-03', '2026-09-04']);
});
test('same PO identifier can be saved separately for two trips on one date', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-two-trips-'));
  const store = new Store(dir);
  try {
    const first = pageFor(orders[0], 'trip-one');
    const second = pageFor(orders[0], 'trip-two');
    second.text = second.text.replaceAll('2026090301', '2026090302');
    const result = assemble([first, second]);
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.orders.map((order) => order.trip), [1, 2]);
    await new Engine(store, { ...config, dataDir: dir }).ledger.ingest(result.orders);
    assert.equal(store.getDate('2026-09-03')!.orders.length, 2);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('multi-page orders merge matching items; missing/failed pages block the order', () => {
  const a = structuredClone(orders[0]),
    b = structuredClone(orders[0]);
  a.page_count = 2;
  b.page_count = 2;
  b.page_number = 2;
  const p = pageFor(a, 'a'),
    q = { ...pageFor(b, 'b'), number: 2 };
  const result = assemble([p, q]);
  assert.equal(result.errors.length, 0);
  assert.equal(result.orders[0].items[0].total_quantity, 2400);
  assert.equal(assemble([p]).orders.length, 0);
  q.error = 'AI failed';
  q.extraction = undefined;
  assert.equal(assemble([p, q]).orders.length, 0);
});
test('different orders sharing an item code remain separate', () => {
  const result = assemble([pageFor(orders[1], 'a'), pageFor(orders[2], 'b')]);
  assert.equal(result.orders.length, 2);
  assert.deepEqual(
    result.orders.map((o) => o.trip),
    [1, 2],
  );
});
test('PDF text overlay duplicates are removed without removing real item rows', async () => {
  const pages = await readPdf(pdfFor(orders.map(textFor), true));
  assert.equal(pages.length, 4);
  assert.equal(pages[0].split('58521-KK010-00').length - 1, 1);
  for (let i = 0; i < 4; i++) {
    const page = pageFor(orders[i]);
    page.text = pages[i];
    assert.doesNotThrow(() => validatePage(page.extraction, page));
  }
});
test('malformed documents and page limits fail clearly', async () => {
  await assert.rejects(readPdf(Buffer.from('not a pdf')));
  await assert.rejects(readPdf(pdfFor(orders.map(textFor)), 2), /page limit/);
});
