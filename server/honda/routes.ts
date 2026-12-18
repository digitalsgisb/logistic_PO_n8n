import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

type HondaCard = {
  pdf_page: number;
  card_position: number;
  clip_pt: number[];
  card_date: string;
  printed_page: number;
  model_code: string | null;
  part_number: string | null;
};

type Options = { dataDir: string; maxFileBytes: number; maxBatchBytes: number };
type DocumentId = { documentId: string };
type CardId = { cardId: string };
type Filters = { start?: string; end?: string; sort?: string; page?: string };

const worker = fileURLToPath(new URL('./honda_cards.py', import.meta.url));
const PAGE_SIZE = 18;
const documentFields = 'id, filename, year, uploaded_date, uploaded_at, pdf_page_count, card_count';
const dateInMalaysia = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'short' });

const badRequest = (error: string, statusCode = 400) => Object.assign(new Error(error), { statusCode });

function filterCards(documentId: number, query: Filters) {
  const { start, end, sort = 'oldest' } = query;
  if (sort !== 'oldest' && sort !== 'newest') throw badRequest('Choose a valid sort order.');
  const order = `card_date ${sort === 'oldest' ? 'ASC' : 'DESC'}, printed_page ASC, id ASC`;
  if (!start && !end) return { where: 'document_id = ?', args: [documentId], order };

  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!start || !validDate(start) || (end && !validDate(end))) throw badRequest('Choose a valid start and end date.');
  if (end && end < start) throw badRequest('End date must be on or after start date.');
  return { where: 'document_id = ? AND card_date BETWEEN ? AND ?', args: [documentId, start, end || start], order };
}

function runPython(pdf: Uint8Array, options: object) {
  const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  return new Promise<Buffer>((resolve, reject) => {
    const process = execFile(python, [worker], {
      encoding: 'buffer', windowsHide: true, timeout: 110_000, maxBuffer: 64 * 1024 ** 2,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const detail = stderr.toString('utf8').trim();
      if (error.code === 2) return reject(badRequest(detail || 'The Honda PDF could not be read.'));
      reject(new Error(detail || error.message, { cause: error }));
    });
    // The child can exit early if Python or a dependency is missing. execFile reports the failure.
    process.stdin?.on('error', () => {});
    process.stdin?.write(JSON.stringify(options) + '\n');
    process.stdin?.end(pdf);
  });
}

export function registerHondaRoutes(app: FastifyInstance, options: Options) {
  const folder = path.join(options.dataDir, 'honda');
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, 'orders.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=30000;
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY,
      filename TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      year INTEGER NOT NULL,
      pdf BLOB NOT NULL,
      pdf_page_count INTEGER NOT NULL,
      card_count INTEGER NOT NULL,
      uploaded_date TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      UNIQUE (sha256, year)
    );
    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY,
      document_id INTEGER NOT NULL REFERENCES documents(id),
      card_date TEXT NOT NULL,
      printed_page INTEGER NOT NULL,
      card_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS honda_card_date_page ON cards (document_id, card_date, printed_page);
    CREATE TABLE IF NOT EXISTS previews (
      card_id INTEGER PRIMARY KEY REFERENCES cards(id),
      png BLOB NOT NULL,
      qr_payload BLOB
    );
    CREATE TABLE IF NOT EXISTS honda_id_sequence (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      last_id INTEGER NOT NULL
    );
    -- Start above existing IDs so old document and preview URLs cannot point at a new upload.
    INSERT INTO honda_id_sequence (singleton, last_id)
    VALUES (1, max(
      (SELECT coalesce(max(id), 0) FROM documents),
      (SELECT coalesce(max(id), 0) FROM cards)
    ))
    ON CONFLICT (singleton) DO UPDATE SET last_id = excluded.last_id
      WHERE excluded.last_id > honda_id_sequence.last_id;
  `);
  app.addHook('onClose', async () => db.close());

  app.get('/api/honda/documents', () => ({
    documents: db.prepare(`SELECT ${documentFields} FROM documents ORDER BY uploaded_at DESC, id DESC`).all(),
  }));

  app.delete<{ Params: DocumentId }>('/api/honda/documents/:documentId', (req, reply) => {
    const id = Number(req.params.documentId);
    if (!/^[1-9]\d*$/.test(req.params.documentId) || !Number.isSafeInteger(id))
      throw badRequest('Choose a valid Honda PDF.');

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM previews WHERE card_id IN (SELECT id FROM cards WHERE document_id = ?)').run(id);
      db.prepare('DELETE FROM cards WHERE document_id = ?').run(id);
      db.prepare('DELETE FROM documents WHERE id = ?').run(id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return reply.code(204).send();
  });

  app.post<{ Querystring: { year?: string } }>('/api/honda/documents', async (req, reply) => {
    const receivedAt = new Date();
    const uploadDate = dateInMalaysia.format(receivedAt);
    const year = Number(req.query.year ?? uploadDate.slice(0, 4));
    if (!Number.isInteger(year) || year < 1 || year > 9999) throw badRequest('Enter a valid card year.');
    const part = await req.file({ limits: { files: 1, fileSize: Math.min(options.maxFileBytes, options.maxBatchBytes) } });
    if (!part || !/\.pdf$/i.test(part.filename)) throw badRequest('Select a Honda Monthly PDF.');
    const pdf = await part.toBuffer();
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw badRequest('The selected file is not a valid PDF.');
    const filename = path.basename(part.filename.replaceAll('\\', '/')).replace(/[\x00-\x1f]/g, '').slice(0, 200);
    const hash = createHash('sha256').update(pdf).digest('hex');
    const lookup = db.prepare(`SELECT ${documentFields} FROM documents WHERE sha256 = ? AND year = ?`);
    const existing = lookup.get(hash, year);
    if (existing) return { document: existing, duplicate: true };

    const result = JSON.parse((await runPython(pdf, { action: 'extract', year })).toString('utf8')) as {
      page_count: number; cards: HondaCard[];
    };
    db.exec('BEGIN IMMEDIATE');
    let duplicate: boolean;
    try {
      // A second upload of the same PDF can finish extracting while the first is being saved.
      const lastId = db.prepare('UPDATE honda_id_sequence SET last_id = last_id + ? RETURNING last_id')
        .get(1 + result.cards.length)!.last_id as number;
      const documentId = lastId - result.cards.length;
      const inserted = db.prepare(`
        INSERT INTO documents (id, filename, sha256, year, pdf, pdf_page_count, card_count, uploaded_date, uploaded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (sha256, year) DO NOTHING
      `).run(documentId, filename, hash, year, pdf, result.page_count, result.cards.length, uploadDate, receivedAt.toISOString());
      duplicate = !inserted.changes;
      if (!duplicate) {
        const addCard = db.prepare('INSERT INTO cards (id, document_id, card_date, printed_page, card_json) VALUES (?, ?, ?, ?, ?)');
        for (const [index, card] of result.cards.entries())
          addCard.run(documentId + index + 1, documentId, card.card_date, card.printed_page, JSON.stringify(card));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (!duplicate) reply.code(201);
    return { document: lookup.get(hash, year), duplicate };
  });

  app.get<{ Params: DocumentId; Querystring: Filters }>('/api/honda/documents/:documentId/cards', (req) => {
    const id = Number(req.params.documentId);
    if (!Number.isSafeInteger(id) || !db.prepare('SELECT id FROM documents WHERE id = ?').get(id))
      throw badRequest('This Honda PDF could not be found.', 404);
    const { where, args, order } = filterCards(id, req.query);
    const requestedPage = Number(req.query.page ?? 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) throw badRequest('Choose a valid result page.');
    const total = Number(db.prepare(`SELECT count(*) AS total FROM cards WHERE ${where}`).get(...args)?.total);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(requestedPage, pageCount);
    const rows = db.prepare(`SELECT id, card_date, printed_page, card_json FROM cards WHERE ${where}
      ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const cards = rows.map(({ card_json, ...row }) => {
      const card = JSON.parse(String(card_json)) as HondaCard;
      return { ...row, model_code: card.model_code, part_number: card.part_number };
    });
    return { cards, total, page, page_count: pageCount };
  });

  app.get<{ Params: CardId }>('/api/honda/cards/:cardId/preview', async (req, reply) => {
    const id = Number(req.params.cardId);
    if (!Number.isSafeInteger(id)) throw badRequest('This Honda card could not be found.', 404);
    const cached = db.prepare('SELECT png FROM previews WHERE card_id = ?').get(id);
    if (cached) return reply.type('image/png').send(Buffer.from(cached.png as Uint8Array));
    const row = db.prepare('SELECT d.pdf, c.card_json FROM cards c JOIN documents d ON d.id = c.document_id WHERE c.id = ?').get(id);
    if (!row) throw badRequest('This Honda card could not be found.', 404);
    const result = await runPython(row.pdf as Uint8Array, { action: 'preview', card: JSON.parse(String(row.card_json)) });
    const lineEnd = result.indexOf(10);
    if (lineEnd < 0) throw new Error('The Honda worker returned an invalid image.');
    const info = JSON.parse(result.subarray(0, lineEnd).toString('utf8')) as { qr: string | null };
    const png = result.subarray(lineEnd + 1);
    // The PDF may have been deleted while the preview worker was running.
    const preview = db.prepare(`
      INSERT OR IGNORE INTO previews (card_id, png, qr_payload)
      SELECT id, ?, ? FROM cards WHERE id = ?
    `).run(png, info.qr === null ? null : Buffer.from(info.qr, 'base64'), id);
    if (!preview.changes && !db.prepare('SELECT id FROM cards WHERE id = ?').get(id))
      throw badRequest('This Honda card could not be found.', 404);
    return reply.type('image/png').send(png);
  });

  app.get<{ Params: DocumentId; Querystring: Filters }>('/api/honda/documents/:documentId/a4', async (req, reply) => {
    const id = Number(req.params.documentId);
    if (!Number.isSafeInteger(id)) throw badRequest('This Honda PDF could not be found.', 404);
    const source = db.prepare('SELECT pdf, uploaded_date FROM documents WHERE id = ?').get(id);
    if (!source) throw badRequest('This Honda PDF could not be found.', 404);
    const { where, args, order } = filterCards(id, req.query);
    const cards = db.prepare(`SELECT card_json FROM cards WHERE ${where} ORDER BY ${order}`)
      .all(...args).map(row => JSON.parse(String(row.card_json)) as HondaCard);
    if (!cards.length) throw badRequest('No Honda cards match these dates.', 404);
    const pdf = await runPython(source.pdf as Uint8Array, { action: 'a4', cards });
    const date = req.query.start || source.uploaded_date;
    const range = req.query.end && req.query.end !== date ? `-to-${req.query.end}` : '';
    return reply.type('application/pdf').header('Content-Disposition', `attachment; filename="Honda_PO_${date}${range}.pdf"`).send(pdf);
  });
}
