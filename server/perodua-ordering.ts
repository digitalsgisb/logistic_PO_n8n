/** Mirror the export ordering so reopened history lists the same PO sequence. */
type Entry = { key: string; data: { PIDO: string; delivery_date: string; delivery_time: string; delivery_trip?: number | null } };
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
const family = (entry: Entry) => entry.data.PIDO.trim().toUpperCase().slice(0, 2);
const trip = (entry: Entry) => entry.data.delivery_trip ?? Infinity;

export function orderPeroduaDocuments<T extends Entry>(entries: T[]): T[] {
  const result: T[] = [], seen = new Set<string>();
  const push = (entry: T) => { if (!seen.has(entry.key)) { seen.add(entry.key); result.push(entry); } };
  entries.filter(entry => family(entry) === 'PG').sort((a, b) => (trip(a) - trip(b) || 0) ||
    a.data.delivery_date.localeCompare(b.data.delivery_date) || natural(a.data.PIDO, b.data.PIDO) ||
    a.key.localeCompare(b.key)).forEach(push);
  entries.filter(entry => family(entry) === 'PM').sort((a, b) => natural(a.data.PIDO, b.data.PIDO) ||
    a.data.delivery_date.localeCompare(b.data.delivery_date) || (trip(a) - trip(b) || 0) || a.key.localeCompare(b.key)).forEach(push);
  entries.filter(entry => !['PG', 'PM'].includes(family(entry))).sort((a, b) =>
    a.data.delivery_date.localeCompare(b.data.delivery_date) || (trip(a) - trip(b) || 0) ||
    a.data.delivery_time.localeCompare(b.data.delivery_time) || natural(a.data.PIDO, b.data.PIDO) || a.key.localeCompare(b.key)).forEach(push);
  return result;
}
