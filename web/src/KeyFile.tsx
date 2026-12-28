// The key file of the Integrations dialog: all of a person's keys in one encrypted file, saved and read again.
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, startDownload } from './api.ts';
import { KeysIcon } from './icons.tsx';
import { Dialog, errorText, Message, PasswordInput } from './ui.tsx';
import { MAX_KEY_FILE, MIN_PASSPHRASE, type KeyValues } from '../../src/shared/key-file.ts';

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
    } catch { setError('This is not a key file of Blackbird Studio.'); }
  };
  return <>
    <div className="key-file" role="group" aria-label="Keys">
      <KeysIcon />
      <button type="button" title="Export all keys to a file" onClick={() => setExporting(true)}>Export</button>
      <button type="button" title="Import keys from a file" onClick={() => picker.current?.click()}>Import</button>
    </div>
    <input ref={picker} type="file" hidden accept=".json,application/json" onChange={(e) => void read(e)} />
    {exporting && <ExportKeys onClose={() => setExporting(false)} />}
    {file !== null && <ImportKeys file={file} onClose={() => setFile(null)} onFill={(v) => { setFile(null); onFill(v); }} />}
    <Message text={error} onClose={() => setError('')} />
  </>;
}

function ExportKeys({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (passphrase !== again) { setError('The two passphrases do not match.'); return; }
    setBusy(true);
    try {
      const { file } = await api<{ file: { exportedAt: string } }>('POST', '/api/me/integrations/export', { password, passphrase });
      const href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
      startDownload(href, `blackbird-keys-${file.exportedAt.slice(0, 10)}.json`);
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      onClose();
    } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return (
    <Dialog title="Export keys" onClose={onClose}>
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <p className="muted small">Your saved ElevenLabs, AI provider and GitHub settings go into one encrypted file. Without the passphrase nobody can open it, you included.</p>
        <label>Your account password<PasswordInput autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label>Passphrase for the file<PasswordInput autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /><span className="muted small">At least {MIN_PASSPHRASE} characters.</span></label>
        <label>Passphrase again<PasswordInput autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !password || passphrase.length < MIN_PASSPHRASE || !again}>Export</button></div>
      </form>
      <Message text={error} onClose={() => setError('')} />
    </Dialog>);
}

function ImportKeys({ file, onFill, onClose }: { file: unknown; onFill: (v: KeyValues) => void; onClose: () => void }) {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { onFill((await api<{ values: KeyValues }>('POST', '/api/me/integrations/import', { file, passphrase })).values); }
    catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return (
    <Dialog title="Import keys" onClose={onClose}>
      <form className="settings-form" onSubmit={(e) => void submit(e)}>
        <label>Passphrase of the file<PasswordInput autoFocus autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label>
        <p className="muted small">The keys are filled into their fields. Nothing is saved until you say so.</p>
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !passphrase}>Import</button></div>
      </form>
      <Message text={error} onClose={() => setError('')} />
    </Dialog>);
}
