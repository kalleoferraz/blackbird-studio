// The key file of the Integrations dialog: all of a person's keys in one encrypted file, saved and read again.
import { tr } from './i18n.ts';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { api, startDownload } from './api.ts';
import { KeysIcon } from './icons.tsx';
import { Spinner } from './Spinner.tsx';
import { Dialog, errorText, Message, PasswordInput } from './ui.tsx';
import { MAX_KEY_FILE, MIN_PASSPHRASE, filledIds, pickKeys, type IntegrationId, type KeyValues } from '../../src/shared/key-file.ts';
import { llmProviderName } from '../../src/shared/llm.ts';

export const nameOf = (id: IntegrationId) => (id === 'elevenlabs' ? 'ElevenLabs' : id === 'github' ? 'GitHub' : llmProviderName(id));

/** Export and Import, at the left of the dialog's last row. */
export function KeyFileButtons({ onFill }: { onFill: (v: KeyValues) => void }) {
  const [exporting, setExporting] = useState(false);
  const [file, setFile] = useState<unknown>(null);
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const read = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again
    if (!f) return;
    try {
      if (f.size > MAX_KEY_FILE) throw new Error();
      const v: unknown = JSON.parse(await f.text());
      if (typeof v !== 'object' || v === null) throw new Error();
      setFile(v);
    } catch { setError(tr('This is not a key file of Blackbird Studio.')); }
  };
  return <>
    <div className="key-file" role="group" aria-label={tr('Keys')}>
      <KeysIcon />
      <button type="button" title={tr('Export keys to a file')} onClick={() => setExporting(true)}>{tr('Export')}</button>
      <button type="button" title={tr('Import keys from a file')} onClick={() => picker.current?.click()}>{tr('Import')}</button>
    </div>
    <input ref={picker} type="file" hidden accept=".json,application/json" onChange={(e) => void read(e)} />
    {exporting && <ExportKeys onClose={() => setExporting(false)} />}
    {file !== null && <ImportKeys file={file} onClose={() => setFile(null)} onFill={(v) => { setFile(null); onFill(v); }} />}
    <Message text={error} onClose={() => setError('')} />
  </>;
}

function ExportKeys({ onClose }: { onClose: () => void }) {
  const { saved, error: unread } = useSavedKeys();
  const [accounts, setAccounts] = useState<IntegrationId[] | null>(null);
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (passphrase !== again) { setError(tr('The two passphrases do not match.')); return; }
    setBusy(true);
    try {
      const { file } = await api<{ file: { exportedAt: string } }>('POST', '/api/me/integrations/export', { password, passphrase, accounts });
      const href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
      startDownload(href, `blackbird-keys-${file.exportedAt.slice(0, 10)}.json`);
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      onClose();
    } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  if (!accounts) {
    if (!saved) return <Dialog title={tr('Export keys')} onClose={onClose}>{!unread && <Spinner />}<Message text={unread} onClose={onClose} /></Dialog>;
    return <ChooseKeys title={tr('Export keys')} question={tr('Which ones do you want to export?')} none={tr('No key is saved that could be exported.')} button={tr('Continue')}
      values={saved} onChosen={(v) => setAccounts(filledIds(v))} onClose={onClose} />;
  }
  return (
    <Dialog title={tr('Export keys')} onClose={onClose}>
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <p className="muted small">{tr('Your saved settings for {0} go into one encrypted file. Without the passphrase nobody can open it, you included.', accounts.map(nameOf).join(', '))}</p>
        <label>{tr('Your account password')}<PasswordInput autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label>{tr('Passphrase for the file')}<PasswordInput autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /><span className="muted small">{tr('At least {0} characters.', MIN_PASSPHRASE)}</span></label>
        <label>{tr('Passphrase again')}<PasswordInput autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={busy || !password || passphrase.length < MIN_PASSPHRASE || !again}>{tr('Export')}</button></div>
      </form>
      <Message text={error} onClose={() => setError('')} />
    </Dialog>);
}

function ImportKeys({ file, onFill, onClose }: { file: unknown; onFill: (v: KeyValues) => void; onClose: () => void }) {
  const [passphrase, setPassphrase] = useState('');
  const [values, setValues] = useState<KeyValues | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setValues((await api<{ values: KeyValues }>('POST', '/api/me/integrations/import', { file, passphrase })).values); }
    catch (err) { setError(errorText(err)); setBusy(false); }
  };
  const { saved } = useSavedKeys();
  const have = new Set(saved ? filledIds(saved) : []);
  if (values) return <ChooseKeys title={tr('Import keys')} question={tr('Which ones do you want to import?')} none={tr('The file holds no keys.')} button={tr('Import')} values={values}
    mark={(id) => have.has(id) && tr('replaces the saved one')} note={tr('They are filled into their fields. Nothing is saved until you say so.')} onChosen={onFill} onClose={onClose} />;
  return (
    <Dialog title={tr('Import keys')} onClose={onClose}>
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <label>{tr('Passphrase of the file')}<PasswordInput autoFocus autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label>
        <p className="muted small">{tr('Next, you choose which keys to import.')}</p>
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={busy || !passphrase}>{tr('Continue')}</button></div>
      </form>
      <Message text={error} onClose={() => setError('')} />
    </Dialog>);
}

/** The accounts the person has saved, without their keys (the server never gives those back): each key is only a dot. */
function useSavedKeys(): { saved: KeyValues | null; error: string } {
  const [saved, setSaved] = useState<KeyValues | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const get = <T,>(what: string) => api<T>('GET', `/api/me/integrations/${what}`);
    Promise.all([get<{ keySet: boolean; apiUrl: string | null }>('voices'), get<{ providers: { id: string; keySet: boolean }[] }>('ai'), get<{ tokenSet: boolean; repo: string | null }>('snapshots')])
      .then(([voice, ai, snap]) => setSaved({
        ...(voice.keySet || voice.apiUrl ? { elevenlabs: {} } : {}),
        ai: Object.fromEntries(ai.providers.filter((p) => p.keySet).map((p) => [p.id, '•'])),
        ...(snap.tokenSet || snap.repo ? { github: snap.repo ? { repo: snap.repo } : {} } : {}),
      })).catch((e) => setError(errorText(e)));
  }, []);
  return { saved, error };
}

/** Which accounts to export, or to import from an opened key file. */
function ChooseKeys({ title, question, none, note, button, values, mark, onChosen, onClose }: {
  title: string; question: string; /** Shown when there is nothing to choose. */ none: string; note?: string; button: string;
  values: KeyValues; /** What to say of an account, at the right. */ mark?: (id: IntegrationId) => ReactNode; onChosen: (v: KeyValues) => void; onClose: () => void;
}) {
  const ids = filledIds(values);
  const [chosen, setChosen] = useState<ReadonlySet<IntegrationId>>(new Set(ids));
  const tick = (id: IntegrationId, on: boolean) => setChosen((was) => { const next = new Set(was); if (on) next.add(id); else next.delete(id); return next; });
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="settings-form" onSubmit={(e) => { e.preventDefault(); onChosen(pickKeys(values, chosen)); }}>
        {!ids.length ? <p>{none}</p> : <>
          <p>{question}</p>
          <div className="key-choice">
            {ids.map((id, i) => <label key={id}><input type="checkbox" autoFocus={!i} checked={chosen.has(id)} onChange={(e) => tick(id, e.target.checked)} />
              <span className="grow">{nameOf(id)}{id === 'github' && values.github?.repo && <span className="muted small"> {values.github.repo}</span>}</span>
              {mark?.(id) && <span className="muted small">{mark(id)}</span>}</label>)}
          </div>
          {note && <p className="muted small">{note}</p>}
        </>}
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" disabled={!chosen.size}>{button}</button></div>
      </form>
    </Dialog>);
}
