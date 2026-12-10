import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { destination, sourceDeliveryDate, sourceItems, sourceOrderId, sourcePagination, sourceRoute } from './mapping.ts';
import type { Extraction } from './types.ts';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./toyota_pdf.py', import.meta.url));

export async function readToyotaPdf(filename: string, maxPages = 100): Promise<string[]> {
  const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  let stdout: string;
  try {
    ({ stdout } = await run(python, [script, filename, String(Math.floor(maxPages))], {
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
    }));
  } catch (error) {
    const failure = error as Error & { code?: string; stderr?: string; killed?: boolean };
    if (failure.code === 'ENOENT') throw new Error('Python was not found. Install Python or set PYTHON_BIN.');
    if (failure.killed) throw new Error('Local PDF extraction exceeded the 120-second limit.');
    if (failure.stderr?.includes("No module named 'pymupdf'")) throw new Error('Install PyMuPDF in the configured Python environment.');
    throw new Error(failure.stderr?.trim() || 'Unable to read the PDF with PyMuPDF.');
  }
  const pages: unknown = JSON.parse(stdout);
  if (!Array.isArray(pages) || !pages.length || pages.some(page => typeof page !== 'string'))
    throw new Error('PyMuPDF did not return valid PDF pages.');
  return pages;
}

export function extractToyotaPage(text: string): Extraction {
  const source_order_id = sourceOrderId(text);
  if (!source_order_id) throw new Error('Missing or conflicting printed PO number.');
  const delivery_date = sourceDeliveryDate(text);
  if (!delivery_date) throw new Error('The printed delivery date and sequence could not be matched.');
  const route = sourceRoute(text);
  if (!route) throw new Error('Missing or conflicting printed delivery route.');
  const pagination = sourcePagination(text);
  if (!pagination) throw new Error('Missing, invalid, or conflicting printed PO page numbering.');
  const items = sourceItems(text);
  if (!items) throw new Error('Model rows, item quantities, or the printed kanban TOTAL could not be reconciled.');
  return { source_order_id, destination: destination(text), delivery_date, route, ...pagination, items };
}
