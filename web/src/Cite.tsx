import { tr } from './i18n.ts';
import { useState } from 'react';
import { api } from './api.ts';
import type { ReferenceItem } from './types.ts';
import { citable, foldKey } from '../../src/shared/documents.ts';
import { useNotes } from './notesContext.tsx';
import { Dialog, errorText, Message } from './ui.tsx';

/**
 * Chooses the source a document cites. A new key makes a new source (stored at once); `initial` is the key of a
 * citation that has no source yet, which only needs the source made.
 */
export function CiteDialog({ projectId, initial, onClose, onDone }: {
  projectId: string; initial?: string; onClose: () => void; onDone: (key: string, created: boolean) => void;
}) {
  const references = useNotes().references.filter((r) => !r.documentId); // documents are cited by linking to them
  const [key, setKey] = useState(initial ?? '');
  const [link, setLink] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const typed = key.trim();
  const known = references.find((r) => foldKey(r.refKey) === foldKey(typed));
  const matches = !known && !initial ? references.filter((r) => citable(r.refKey) && foldKey(r.refKey).includes(foldKey(typed))).slice(0, 8) : [];
  const allowed = !typed || citable(known?.refKey ?? typed);
  const ok = !!typed && allowed && (!!known || !!link.trim() || !!text.trim()) && !busy;
  const submit = async () => {
    if (known) { onDone(known.refKey, false); return; }
    setBusy(true); setError('');
    try {
      const made = await api<ReferenceItem>('POST', `/api/projects/${projectId}/references`, { refKey: typed, link: link.trim() || null, textMd: text });
      onDone(made.refKey, true);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog title={initial ? tr('New source') : tr('Cite a source')} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok) void submit(); }}>
        <label>{tr('Key')}<input autoFocus={!initial} value={key} maxLength={24} readOnly={!!initial} autoComplete="off" placeholder={tr('e.g. Smith20')} onChange={(e) => setKey(e.target.value)} /></label>
        {matches.length > 0 && <ul className="cite-matches">
          {matches.map((r) => <li key={r.id}><button type="button" onClick={() => setKey(r.refKey)}><b>{r.refKey}</b><span className="muted">{r.link || r.textMd}</span></button></li>)}
        </ul>}
        {!allowed && <p className="error small">{tr('A cited key cannot contain [ ] | or \\\\.')}</p>}
        {known ? <SourceSummary source={known} />
          : typed && allowed && <>
            <p className="muted small">{tr('New source: give it a link, a description or both.')}</p>
            <label>{tr('Link')}<input autoFocus={!!initial} value={link} placeholder={tr('https://…')} onChange={(e) => setLink(e.target.value)} /></label>
            <label>{tr('Description (Markdown)')}<textarea rows={3} value={text} maxLength={20000} onChange={(e) => setText(e.target.value)} /></label>
          </>}
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={!ok}>{initial ? tr('Add source') : tr('Insert')}</button></div>
      </form>
    </Dialog>
  );
}

export function SourceSummary({ source }: { source: ReferenceItem }) {
  return (
    <div className="cite-source">
      <b className="ref-key">{source.refKey}</b>
      {source.textMd && <div className="note-text small">{source.textMd}</div>}
      {source.link && <a className="small" href={source.link} target="_blank" rel="noopener noreferrer">{source.link}</a>}
    </div>
  );
}

/** Marks the tags of citations that have a source; the others stay highlighted. */
export function citeStyle(references: ReferenceItem[]): string {
  const known = references.filter((r) => !r.documentId).map((r) => `.doc-text .cite[data-cite="${CSS.escape(foldKey(r.refKey))}"]`);
  return known.length ? `${known.join(',')}{border-style:solid;border-color:var(--green);color:var(--green)}` : '';
}
