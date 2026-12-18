import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { createHmac, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../server/app.ts';
import { config } from '../server/config.ts';
import { orders, pdfFor, textFor } from './helpers.ts';

function multipart(files: { name: string; bytes: Buffer }[]) {
  const boundary = 'toyota-test-boundary';
  const parts = files.flatMap((f) => [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.name}"\r\nContent-Type: application/pdf\r\n\r\n`,
    ),
    f.bytes,
    Buffer.from('\r\n'),
  ]);
  return {
    payload: Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]),
    type: `multipart/form-data; boundary=${boundary}`,
  };
}

test('accounts and persistent sessions survive an application restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-accounts-'));
  const options = {
    ...config,
    dataDir: dir,
    username: 'pilot',
    password: 'admin-password-123',
    sessionSecret: 's'.repeat(40),
  };
  const first = await buildApp(options);
  let adminCookie = '';
  try {
    const payload = `${Date.now() + 3600000}.legacy-session`;
    const signature = createHmac('sha256', options.sessionSecret).update(payload).digest('hex');
    const migrated = await first.app.inject({
      url: '/api/session',
      headers: { cookie: `toyota_session=${payload}.${signature}` },
    });
    assert.equal(migrated.statusCode, 200, migrated.body);
    assert.match(String(migrated.headers['set-cookie']), /Max-Age=34560000/);

    const login = await first.app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'x-requested-with': 'ToyotaPO' },
      payload: { username: options.username, password: options.password },
    });
    adminCookie = String(login.headers['set-cookie']).split(';')[0];
    assert.match(String(login.headers['set-cookie']), /Max-Age=34560000/);
    const create = await first.app.inject({
      method: 'POST',
      url: '/api/accounts',
      headers: { cookie: adminCookie, 'x-requested-with': 'ToyotaPO' },
      payload: { username: 'operator.two', password: 'operator-password-123' },
    });
    assert.equal(create.statusCode, 201, create.body);
    assert.deepEqual(
      (await first.app.inject({ url: '/api/accounts', headers: { cookie: adminCookie } }))
        .json()
        .accounts.map((account: { username: string }) => account.username),
      ['operator.two', 'pilot'],
    );
  } finally {
    await first.app.close();
  }

  const second = await buildApp(options);
  try {
    const resumed = await second.app.inject({ url: '/api/session', headers: { cookie: adminCookie } });
    assert.equal(resumed.statusCode, 200, resumed.body);
    assert.equal(resumed.json().username, 'pilot');
    assert.equal(resumed.json().isAdmin, true);

    const operatorLogin = await second.app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'x-requested-with': 'ToyotaPO' },
      payload: { username: 'operator.two', password: 'operator-password-123' },
    });
    const operatorCookie = String(operatorLogin.headers['set-cookie']).split(';')[0];
    assert.equal(
      (await second.app.inject({ url: '/api/accounts', headers: { cookie: operatorCookie } })).statusCode,
      403,
    );
    assert.equal(
      (await second.app.inject({ method: 'DELETE', url: '/api/history',
        headers: { cookie: operatorCookie, 'x-requested-with': 'ToyotaPO' } })).statusCode,
      403,
    );
    const changed = await second.app.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: { cookie: operatorCookie, 'x-requested-with': 'ToyotaPO' },
      payload: { currentPassword: 'operator-password-123', newPassword: 'replacement-password-123' },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(
      (
        await second.app.inject({
          method: 'POST',
          url: '/api/login',
          headers: { 'x-requested-with': 'ToyotaPO' },
          payload: { username: 'operator.two', password: 'operator-password-123' },
        })
      ).statusCode,
      401,
    );
    const removed = await second.app.inject({
      method: 'DELETE',
      url: '/api/accounts/operator.two',
      headers: { cookie: adminCookie, 'x-requested-with': 'ToyotaPO' },
    });
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal(
      (await second.app.inject({ url: '/api/session', headers: { cookie: operatorCookie } })).statusCode,
      401,
    );
  } finally {
    await second.app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('local Toyota upload matches tags, gates Excel, and preserves completed dates after job expiry', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-dates-api-'));
  const options = { ...config, dataDir: dir, username: 'pilot', password: 'test-password-123',
    sessionSecret: 's'.repeat(40) };
  const { app, engine, store } = await buildApp(options);
  try {
    const login = await app.inject({ method: 'POST', url: '/api/login',
      headers: { 'x-requested-with': 'ToyotaPO' },
      payload: { username: 'pilot', password: options.password } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const headers = { cookie, 'x-requested-with': 'ToyotaPO' };
    const form = multipart([{ name: 'orders.pdf', bytes: pdfFor([textFor(orders[0])], true) }]);
    const uploaded = await app.inject({ method: 'POST', url: '/api/jobs',
      headers: { ...headers, 'content-type': form.type }, payload: form.payload });
    assert.equal(uploaded.statusCode, 202, uploaded.body);
    const id = uploaded.json().id;
    await engine.tick();
    const job = store.get(id)!;
    assert.equal(job.state, 'completed', JSON.stringify(job.results));
    assert.deepEqual(job.pages[0].extraction, orders[0]);
    const tagging = multipart([{ name: 'tagging.pdf', bytes: pdfFor([
      'ASSB SHAH ALAM\n2026 0903 01\nHU83 STORE ADDRESS',
      'ASSB SHAH ALAM\nORDER NUMBER\n2026090301\nSKID NO. OF',
    ]) }]);
    const review = await app.inject({ method: 'POST', url: `/api/tagging/review?job=${id}`,
      headers: { ...headers, 'content-type': tagging.type }, payload: tagging.payload });
    assert.equal(review.statusCode, 200, review.body);
    const [, cover] = review.json().pages;
    assert.deepEqual(cover.matchedOrders, ['SGIS12AA0747-SA']);
    assert.equal(cover.lines[0].racks, 3);
    assert.equal(cover.lines[0].tagRacks, 1);
    assert.equal(cover.copies, 2);
    const dates = (await app.inject({ url: '/api/dispatch-dates', headers })).json().dates;
    assert.equal(dates.length, 1);
    assert.equal(dates[0].date, '2026-09-03');
    assert.equal(dates[0].status, 'open');
    assert.equal((await app.inject({ url: '/api/dispatch-dates/2026-09-03/workbook', headers })).statusCode, 404);
    const done = await app.inject({ method: 'POST', url: '/api/dispatch-dates/2026-09-03/complete', headers });
    assert.equal(done.statusCode, 200, done.body);
    const completedEntry = structuredClone(store.getDate('2026-09-03'));
    const workbookPath = path.join(dir, 'dispatch-dates', 'Toyota_2026-09-03_Combined.xlsx');
    // Simulate a completed date whose cached workbook predates the current writer.
    await fs.writeFile(workbookPath, 'old cached workbook');
    const download = await app.inject({ url: '/api/dispatch-dates/2026-09-03/workbook', headers });
    assert.equal(download.statusCode, 200);
    assert.equal(download.rawPayload.subarray(0,2).toString(), 'PK');
    assert.equal(download.headers['cache-control'], 'no-store');
    const refreshed = new ExcelJS.Workbook();
    assert.deepEqual(download.rawPayload, await fs.readFile(workbookPath));
    await refreshed.xlsx.readFile(workbookPath);
    const sheet = refreshed.getWorksheet('ASSB2016')!;
    assert.equal(sheet.getCell('V13').value, 1200);
    assert.equal(sheet.getCell('V13').numFmt, '"*"0');
    assert.equal(sheet.getCell('V13').font.size, 24);
    assert.equal(sheet.getCell('AE13').font.size, 20);
    assert.equal(sheet.getCell('AE13').value, '*SGIS12AA0747-SA');
    assert.deepEqual(store.getDate('2026-09-03'), completedEntry);
    const old = store.get(id)!;
    old.created_at = '2020-01-01T00:00:00Z';
    store.save(old);
    await engine.tick();
    assert.equal(store.get(id), undefined);
    await fs.rm(workbookPath);
    assert.equal((await app.inject({ url: '/api/dispatch-dates/2026-09-03/workbook', headers })).statusCode, 200);
    assert.deepEqual(store.getDate('2026-09-03'), completedEntry);
    const reopened = await app.inject({ method: 'POST', url: '/api/dispatch-dates/2026-09-03/reopen', headers });
    assert.equal(reopened.json().status, 'open');
    assert.equal((await app.inject({ url: '/api/dispatch-dates/2026-09-03/workbook', headers })).statusCode, 404);
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/history',
      headers: { 'x-requested-with': 'ToyotaPO' } })).statusCode, 401);
    const historyId = randomUUID();
    store.save({ ...old, id: historyId, state: 'queued' });
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/history', headers })).statusCode, 409);
    store.save({ ...old, id: historyId, state: 'completed' });
    await fs.mkdir(path.join(dir, historyId));
    await fs.writeFile(path.join(dir, historyId, 'test.pdf'), 'test');
    const cleared = await app.inject({ method: 'DELETE', url: '/api/history', headers });
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.equal(cleared.json().dates, 1);
    assert.equal(cleared.json().uploads, 1);
    assert.deepEqual(store.allDates(), []);
    assert.deepEqual(store.all(), []);
    assert.equal(store.getMeta('date-ledger-import-v1'), 'done');
    assert.equal(store.getUser('pilot')?.username, 'pilot');
    assert.equal((await app.inject({ url: '/api/session', headers })).statusCode, 200);
    await assert.rejects(fs.stat(path.join(dir, historyId)));
    await assert.rejects(fs.stat(path.join(dir, 'dispatch-dates', 'Toyota_2026-09-03_Combined.xlsx')));
  } finally {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('retry adds recovered PO to its existing date without double counting', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'toyota-retry-'));
  const options = { ...config, dataDir: dir };
  let instance = await buildApp(options);
  try {
    const { pageFor } = await import('./helpers.ts');
    instance.store.save({ id: 'test-job', state: 'processing', stage: 'test', attempt: 'first',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), files: [],
      pages: [pageFor(orders[0], 'a'), { ...pageFor(orders[3], 'b'), file_id: 'other',
        state: 'error', extraction: undefined, error: 'Previous extraction interrupted' }], results: [] });
    await instance.engine.finish(instance.store.get('test-job')!);
    assert.equal(instance.store.get('test-job')!.state, 'partial');
    assert.equal(instance.store.getDate('2026-09-03')!.orders.length, 1);
    await instance.app.close();
    instance = await buildApp(options);
    const job = instance.engine.retry('test-job');
    assert.equal(job.pages[1].state, 'pending');
    await instance.engine.tick();
    assert.equal(instance.store.getDate('2026-09-03')!.orders.length, 2);
    await instance.engine.finish(instance.store.get('test-job')!);
    assert.equal(instance.store.getDate('2026-09-03')!.orders.length, 2);
  } finally {
    await instance.app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('deleting a saved Honda PDF removes its cards and previews and keeps other uploads', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'honda-delete-'));
  const options = { ...config, dataDir: dir, username: 'pilot', password: 'test-password-123',
    sessionSecret: 's'.repeat(40) };
  const { app } = await buildApp(options);
  const db = new DatabaseSync(path.join(dir, 'honda', 'orders.sqlite'));
  try {
    db.exec(`
      INSERT INTO documents (id, filename, sha256, year, pdf, pdf_page_count, card_count, uploaded_date, uploaded_at)
      VALUES (1, 'keep.pdf', 'keep', 2026, X'01', 1, 1, '2026-12-01', '2026-12-01T01:00:00Z'),
             (2, 'remove.pdf', 'remove', 2026, X'02', 1, 2, '2026-12-01', '2026-12-01T02:00:00Z');
      INSERT INTO cards (id, document_id, card_date, printed_page, card_json)
      VALUES (1, 1, '2026-12-01', 1, '{}'),
             (2, 2, '2026-12-01', 2, '{}'),
             (3, 2, '2026-12-02', 3, '{}');
      INSERT INTO previews (card_id, png) VALUES (1, X'01'), (2, X'02');
    `);
    const origin = { 'x-requested-with': 'ToyotaPO' };
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: origin,
      payload: { username: options.username, password: options.password } });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const headers = { cookie, ...origin };
    const remove = { method: 'DELETE' as const, url: '/api/honda/documents/2' };

    assert.equal((await app.inject({ ...remove, headers: origin })).statusCode, 401);
    assert.equal((await app.inject({ ...remove, headers: { cookie } })).statusCode, 403);
    assert.equal((await app.inject({ ...remove, url: '/api/honda/documents/0', headers })).statusCode, 400);
    const deleted = await app.inject({ ...remove, headers });
    assert.equal(deleted.statusCode, 204, deleted.body);
    assert.equal((await app.inject({ ...remove, headers })).statusCode, 204);

    const history = await app.inject({ url: '/api/honda/documents', headers });
    assert.deepEqual(history.json().documents.map((document: { filename: string }) => document.filename), ['keep.pdf']);
    assert.equal((await app.inject({ url: '/api/honda/documents/2/cards', headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/honda/documents/2/a4', headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/honda/cards/2/preview', headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/honda/cards/1/preview', headers })).statusCode, 200);
    assert.deepEqual(db.prepare('SELECT id FROM cards').all().map(row => row.id), [1]);
    assert.deepEqual(db.prepare('SELECT card_id FROM previews').all().map(row => row.card_id), [1]);
  } finally {
    db.close();
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
