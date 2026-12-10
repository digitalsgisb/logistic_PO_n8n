import fs from 'node:fs/promises';
import path from 'node:path';
import { readToyotaPdf, extractToyotaPage } from '../server/toyota.ts';
import { assemble, hash, isZeroOrder } from '../server/mapping.ts';
import { batchFilename, ordersByDate, writeBatch } from '../server/workbook.ts';
import type { Page } from '../server/types.ts';
const source = process.env.SAMPLE_PDF ?? 'TOYOTA PO.pdf';
const texts = await readToyotaPdf(source);
const pages: Page[] = [];
const output = 'outputs/combined-local-sample';
await fs.mkdir(output, { recursive: true });
for (const [i, text] of texts.entries()) {
  const page: Page = {
    id: String(i),
    file_id: 'sample',
    filename: path.basename(source),
    number: i + 1,
    text,
    hash: hash(text),
    state: 'extracted',
  };
  try {
    if (!isZeroOrder(text)) page.extraction = extractToyotaPage(text);
  } catch (error) {
    page.state = 'error';
    page.error = error instanceof Error ? error.message : String(error);
  }
  pages.push(page);
}
await fs.writeFile(
  path.join(output, 'extractions.json'),
  JSON.stringify(
    pages.map((p) => p.extraction),
    null,
    2,
  ),
);
const { orders, errors } = assemble(pages);
if (errors.length) throw new Error(JSON.stringify(errors, null, 2));
const dailyGroups = ordersByDate(orders);
for (const [, dailyOrders] of dailyGroups)
  await writeBatch(dailyOrders, 'templates/toyota.xlsx', path.join(output, batchFilename(dailyOrders)));
console.log(
  `Created ${dailyGroups.length} daily workbook(s) with ${orders.length} orders and ${orders.reduce((s, o) => s + o.items.length, 0)} item lines in ${output}.`,
);
