import React, { useEffect, useId, useRef, useState } from 'react';
import { dateLabel } from './SavedDateCard';
import downloadIcon from './assets/honda-card-download.png';
import pdfActionImage from './assets/pdf-action.png';
import savedOrderPdfIcon from './assets/honda-saved-order-pdf.png';
import './honda.css';

type HondaDocument = {
  id: number; filename: string; year: number; uploaded_date: string; card_count: number;
};
type Card = { id: number; card_date: string; printed_page: number; model_code: string | null };
type CardResults = { cards: Card[]; total: number; page: number; page_count: number };
type UploadLimits = { files: number; fileMb: number; batchMb: number };

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? '' : 's'}`;

async function requireOk(response: Response) {
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.error ?? 'Could not load the Honda orders.');
  }
  return response;
}

function SavedOrderPdfIcon({ size = 28 }: { size?: number }) {
  return <img className="honda-pdf-action-image" src={savedOrderPdfIcon} width={size} height={size} alt="" />;
}

function PdfActionImage() {
  const filter = useId();
  return <svg className="honda-pdf-action-image" viewBox="186 118 428 566" width="31" height="39" aria-hidden="true">
    <defs>
      {/* The source PNG has an opaque checkerboard. Use its darker artwork as the visible area. */}
      <filter id={filter} colorInterpolationFilters="sRGB">
        <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  -.2126 -.7152 -.0722 0 .9" />
        <feComponentTransfer result="artwork"><feFuncA type="linear" slope="2.2" /></feComponentTransfer>
        <feComposite in="SourceGraphic" in2="artwork" operator="in" />
      </filter>
    </defs>
    <image href={pdfActionImage} width="800" height="800" filter={`url(#${filter})`} />
  </svg>;
}

function HondaPreview({ document, close }: { document: HondaDocument; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [sort, setSort] = useState('oldest');
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<CardResults | null>(null);
  const [error, setError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const base = `/api/honda/documents/${document.id}`;
  const filters = new URLSearchParams({ sort, ...(start ? { start } : {}), ...(end ? { end } : {}) }).toString();

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setResults(null);
    setError('');
    fetch(`${base}/cards?${filters}&page=${page}`, { signal: controller.signal })
      .then(requireOk).then(response => response.json()).then((result: CardResults) => {
        if (controller.signal.aborted) return;
        setResults(result);
        if (scroll.current) scroll.current.scrollTop = 0;
      }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [base, filters, page]);

  const download = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      const response = await requireOk(await fetch(`${base}/a4?${filters}`));
      const url = URL.createObjectURL(await response.blob());
      const link = window.document.createElement('a');
      link.href = url;
      link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'Honda_PO.pdf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setDownloadError((cause as Error).message); }
    finally { setDownloading(false); }
  };

  return <dialog ref={dialog} className="perodua-dialog honda-preview" aria-labelledby="honda-preview-title" onClose={close}>
    <div className="honda-preview-layout">
      <div className="perodua-dialog-heading honda-preview-heading">
        <div><h2 id="honda-preview-title">Document preview</h2><p>{document.filename}</p></div>
        <button type="button" className="account-close" onClick={() => dialog.current?.close()} aria-label="Close document preview">×</button>
      </div>
      <div className="honda-preview-tools">
        <div className="date-board-toolbar honda-preview-filters">
          <label>Start date<input type="date" value={start} onChange={event => {
            const value = event.target.value;
            setStart(value);
            if (!value) setEnd('');
            setPage(1);
          }} /></label>
          <label>End date<input type="date" value={end} min={start || undefined} disabled={!start} onChange={event => {
            setEnd(event.target.value); setPage(1);
          }} /></label>
          <label>Sort by date<select value={sort} onChange={event => { setSort(event.target.value); setPage(1); }}>
            <option value="oldest">Oldest to newest</option><option value="newest">Newest to oldest</option>
          </select></label>
          <button type="button" className="outline" onClick={() => { setStart(''); setEnd(''); setPage(1); }}>Clear dates</button>
        </div>
        <div className="honda-result-tools">
          <span role="status">{results ? count(results.total, 'item') : error ? '' : 'Loading items…'}</span>
          <button type="button" className="outline honda-pdf-download" aria-label="Download filtered A4 PDF"
            title="Download filtered A4 PDF" aria-busy={downloading} disabled={!results?.total || downloading} onClick={() => void download()}>
            <img src={downloadIcon} width="32" height="32" alt="" />
          </button>
        </div>
        {(error || downloadError) && <p className="error" role="alert">{error || downloadError}</p>}
      </div>
      <div className="honda-preview-scroll" ref={scroll}>
        {results?.total === 0 && <p>No items match these dates.</p>}
        <div className="honda-preview-grid">
          {results?.cards.map(card => {
            const image = `/api/honda/cards/${card.id}/preview`;
            return <figure key={card.id}>
              <a href={image} target="_blank" rel="noopener" aria-label={`Open full-size preview of printed page ${card.printed_page}`}>
                <img src={image} loading="lazy" decoding="async" alt={`Honda card, printed page ${card.printed_page}${card.model_code ? `, model ${card.model_code}` : ''}`} />
              </a>
              <figcaption><strong>Page {card.printed_page}</strong><time dateTime={card.card_date}>{dateLabel(card.card_date)}</time></figcaption>
            </figure>;
          })}
        </div>
        {results && results.page_count > 1 && <nav className="honda-pagination" aria-label="Preview pages">
          <button type="button" className="outline" disabled={results.page === 1} onClick={() => setPage(results.page - 1)}>Previous</button>
          <span>Page {results.page} of {results.page_count}</span>
          <button type="button" className="outline" disabled={results.page === results.page_count} onClick={() => setPage(results.page + 1)}>Next</button>
        </nav>}
      </div>
    </div>
  </dialog>;
}

export function HondaPO({ limits }: { limits: UploadLimits }) {
  const files = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<HondaDocument[]>([]);
  const [active, setActive] = useState<HondaDocument | null>(null);
  const [year, setYear] = useState(() => new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [uploadMessage, setUploadMessage] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [historyError, setHistoryError] = useState('');

  const load = async (signal?: AbortSignal) => {
    setLoading(true);
    setHistoryError('');
    try {
      const response = await requireOk(await fetch('/api/honda/documents', { signal }));
      const data = await response.json() as { documents: HondaDocument[] };
      if (!signal?.aborted) setDocuments(data.documents);
    } catch (cause) {
      if (!signal?.aborted) setHistoryError((cause as Error).message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  const upload = async (selected: File[]) => {
    if (uploading || deleting !== null || !selected.length) return;
    setUploadMessage('');
    setUploadError('');
    if (!Number.isInteger(Number(year)) || Number(year) < 1 || Number(year) > 9999) {
      setUploadError('Enter a valid card year.'); return;
    }
    if (selected.length > limits.files || selected.reduce((sum, file) => sum + file.size, 0) > limits.batchMb * 1024 ** 2) {
      setUploadError('This batch exceeds the upload limits. Select fewer files.'); return;
    }

    setUploading(true);
    const errors: string[] = [];
    const messages: string[] = [];
    for (const [index, file] of selected.entries()) {
      if (!/\.pdf$/i.test(file.name) || file.size > limits.fileMb * 1024 ** 2) {
        errors.push(`${file.name} must be a PDF under ${limits.fileMb} MB.`);
        continue;
      }
      setUploadMessage(`Reading ${file.name} (${index + 1} of ${selected.length})…`);
      const form = new FormData();
      form.append('file', file);
      try {
        const response = await requireOk(await fetch(`/api/honda/documents?${new URLSearchParams({ year })}`, {
          method: 'POST', headers: { 'X-Requested-With': 'ToyotaPO' }, body: form,
        }));
        const data = await response.json() as { document: HondaDocument; duplicate: boolean };
        messages.push(data.duplicate ? `${file.name} is already saved.` : `${file.name} · ${count(data.document.card_count, 'card')} saved.`);
      } catch (cause) { errors.push(`${file.name} · ${(cause as Error).message}`); }
    }
    setUploadMessage(messages.join('\n'));
    setUploadError(errors.join('\n'));
    setUploading(false);
    await load();
  };

  const removeDocument = async (entry: HondaDocument) => {
    if (!window.confirm(`Delete "${entry.filename}" and its ${count(entry.card_count, 'saved card')}?`)) return;
    setDeleting(entry.id);
    setHistoryError('');
    try {
      await requireOk(await fetch(`/api/honda/documents/${entry.id}`, {
        method: 'DELETE', headers: { 'X-Requested-With': 'ToyotaPO' },
      }));
      setDocuments(previous => previous.filter(document => document.id !== entry.id));
    } catch (cause) {
      setHistoryError(`Could not delete ${entry.filename}. ${(cause as Error).message}`);
    } finally {
      setDeleting(null);
    }
  };

  const history = new Map<string, HondaDocument[]>();
  for (const document of documents) {
    const group = history.get(document.uploaded_date);
    if (group) group.push(document);
    else history.set(document.uploaded_date, [document]);
  }

  return <section className="date-page honda-page" aria-labelledby="honda-title">
    <div className="page-heading"><h1 id="honda-title">Honda PO</h1></div>
    <section className="panel honda-upload" aria-labelledby="honda-upload-title">
      <div className="panel-heading"><h2 id="honda-upload-title">Upload documents</h2></div>
      <div className="workflow-drop honda-drop" onDragOver={event => {
        event.preventDefault(); if (!uploading && deleting === null) event.currentTarget.classList.add('dragging');
      }} onDragLeave={event => event.currentTarget.classList.remove('dragging')} onDrop={event => {
        event.preventDefault(); event.currentTarget.classList.remove('dragging'); void upload(Array.from(event.dataTransfer.files));
      }}>
        <div className="honda-drop-copy"><PdfActionImage /><p>Drop Honda Monthly PDFs here or select files.</p></div>
        <div className="honda-upload-actions date-board-toolbar">
          <label>Card year<input type="number" min="1" max="9999" value={year} disabled={uploading} onChange={event => setYear(event.target.value)} /></label>
          <input ref={files} type="file" multiple accept=".pdf,application/pdf" aria-label="Honda PDFs" hidden onChange={event => {
            const selected = Array.from(event.target.files ?? []);
            event.target.value = '';
            void upload(selected);
          }} />
          <button type="button" className="primary" disabled={uploading || deleting !== null} onClick={() => files.current?.click()}>{uploading ? 'Reading PDFs…' : 'Select PDFs'}</button>
        </div>
      </div>
      {uploadMessage && <p className="honda-upload-message" role="status">{uploadMessage}</p>}
      {uploadError && <p className="error honda-upload-message" role="alert">{uploadError}</p>}
    </section>

    <section className="date-board" aria-labelledby="honda-history-title" aria-busy={loading}>
      <div className="date-board-heading"><h3 id="honda-history-title">Saved Orders</h3>
        <button type="button" className="outline" disabled={loading || deleting !== null} onClick={() => void load()}>Refresh orders</button>
      </div>
      {historyError && <p className="error" role="alert">{historyError}</p>}
      {!documents.length && !historyError && <p role="status">{loading ? 'Loading saved orders…' : 'No saved Honda orders yet.'}</p>}
      <div className="date-board-grid honda-history-grid">
        {[...history].map(([date, entries]) => <article className="date-card" key={date} data-save-date={date}>
          <div className="date-card-top"><div><strong>{dateLabel(date)}</strong>
            <small>{count(entries.length, 'PDF')} · {count(entries.reduce((sum, entry) => sum + entry.card_count, 0), 'item')}</small>
          </div></div>
          <div className="honda-saved-files">
            {entries.map(entry => <div className="honda-saved-file-row" key={entry.id}>
              <button type="button" className="honda-saved-file" disabled={deleting === entry.id} onClick={() => setActive(entry)}>
                <SavedOrderPdfIcon /><span><strong>{entry.filename}</strong><small>{count(entry.card_count, 'item')}</small></span>
                <span className="honda-preview-label">Preview</span>
              </button>
              <button type="button" className="clear-history" disabled={loading || uploading || deleting !== null}
                onClick={() => void removeDocument(entry)} aria-label={`Delete ${entry.filename}`}>
                {deleting === entry.id ? 'Deleting…' : 'Delete'}
              </button>
            </div>)}
          </div>
        </article>)}
      </div>
    </section>
    {active && <HondaPreview key={active.id} document={active} close={() => setActive(null)} />}
  </section>;
}
