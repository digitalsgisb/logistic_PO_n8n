import React, { useEffect, useId, useRef, useState } from 'react';
import type { PeroduaDraft } from '../server/types';

type CellEdit = { sheet: string; address: string; value: string };

export function PeroduaDraftEditor({ batch, label, close, saved }: {
  batch: string; label: string; close: () => void; saved?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [draft, setDraft] = useState<PeroduaDraft>();
  const [sheetName, setSheetName] = useState('');
  const [changes, setChanges] = useState<Record<string, CellEdit>>({});
  const [working, setWorking] = useState<'load' | 'save'>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const url = `/api/perodua/dates/${encodeURIComponent(batch)}/draft`;
  const sheet = draft?.sheets.find(entry => entry.name === sheetName) ?? draft?.sheets[0];
  const edits = Object.values(changes);

  const request = async (save = false) => {
    setWorking(save ? 'save' : 'load');
    setError('');
    setMessage('');
    try {
      const response = await fetch(url, save ? {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ToyotaPO' },
        body: JSON.stringify({ revision: draft?.revision, changes: edits }),
      } : undefined);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Could not load the Excel draft.');
      setDraft(result);
      setChanges({});
      if (save) {
        setMessage('Draft saved. You can now mark the date complete.');
        saved?.();
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setWorking(undefined);
    }
  };

  useEffect(() => {
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    void request();
  }, []);

  const discard = () => !edits.length || window.confirm('Discard the unsaved changes to this draft?');
  const dismiss = () => { if (!working && discard()) close(); };

  return <dialog ref={dialog} className="perodua-dialog perodua-draft-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="perodua-dialog-heading"><div><h2 id={heading}>Edit Excel draft</h2><p>{label}</p></div>
      <button type="button" className="outline" disabled={!!working} onClick={dismiss}>Close</button></div>
    {error && <p className="error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {working && !draft && <p role="status">Loading draft…</p>}
    {draft && draft.sheets.length > 1 && <label className="draft-sheet-picker">Worksheet
      <select value={sheet?.name} onChange={event => setSheetName(event.target.value)}>
        {draft.sheets.map(entry => <option key={entry.name}>{entry.name}</option>)}
      </select></label>}
    {sheet && <div className="perodua-draft-grid" tabIndex={0} aria-label={`${sheet.name} worksheet`}>
      <table>
        <thead><tr>{sheet.columns.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
        <tbody>{sheet.rows.map((row, index) => <tr key={index}>{row.map(cell => {
          const key = `${sheet.name}:${cell.address}`;
          return <td key={key} rowSpan={cell.span} className={changes[key] ? 'draft-cell-changed' : undefined}>
            <input type={cell.kind === 'date' || cell.kind === 'time' ? cell.kind : 'text'}
              aria-label={`${sheet.columns[cell.column - 1]} ${cell.address}`} value={changes[key]?.value ?? cell.value}
              inputMode={cell.kind === 'number' ? 'numeric' : undefined} disabled={!!working} maxLength={cell.kind === 'number' ? 15 : 32767}
              onChange={event => {
                const value = event.target.value;
                setMessage('');
                setChanges(previous => {
                  const next = { ...previous };
                  if (value === cell.value) delete next[key];
                  else next[key] = { sheet: sheet.name, address: cell.address, value };
                  return next;
                });
              }} />
          </td>;
        })}</tr>)}</tbody>
      </table>
    </div>}
    <div className="perodua-dialog-actions">
      <button type="button" className="outline" disabled={!!working} onClick={() => { if (discard()) void request(); }}>Reload draft</button>
      <button type="button" className="primary" disabled={!!working || !edits.length} onClick={() => void request(true)}>
        {working === 'save' ? 'Saving…' : 'Save draft'}
      </button>
    </div>
  </dialog>;
}
