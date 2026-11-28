// Generate a character's picture from a prompt (the character's description to start with), optionally with reference
// images from the project's library. The server's image generator (ElevenLabs today) makes the image; nothing is stored
// until "Use as picture", which hands the image over as a file like a chosen one.
import { useEffect, useMemo, useState } from 'react';
import { api, assetUrl } from './api.ts';
import { Dialog, errorText, useLocalState } from './ui.tsx';

interface ImageModel { id: string; name: string; maxReferences: number; aspectRatios: string[]; defaultAspectRatio: string }
interface GenInfo { configured: boolean; message?: string; provider: string | null; models: ImageModel[]; referenceTypes: string[] }
interface LibImage { id: string; path: string; name: string; mimeType: string; masterMimeType: string }
interface Result { mimeType: string; dataBase64: string; model: string }

const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

function toFile(r: Result): File {
  const bin = atob(r.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], 'Profile' + (EXT[r.mimeType] ?? '.png'), { type: r.mimeType });
}

export function GenerateImage({ projectId, name, description, onUse, onClose }: {
  projectId: string; name: string; description: string;
  onUse: (f: File) => void | Promise<void>; onClose: () => void;
}) {
  const [info, setInfo] = useState<GenInfo | null>(null);
  const [images, setImages] = useState<LibImage[]>([]);
  const [prompt, setPrompt] = useState(description);
  const [modelId, setModelId] = useLocalState('imagegen.model', 'gemini-2.5-flash-image');
  const [ratio, setRatio] = useLocalState('imagegen.ratio', '1:1');
  const [refs, setRefs] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [showRefs, setShowRefs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);

  useEffect(() => {
    void api<GenInfo>('GET', '/api/image-generation').then(setInfo).catch((e) => setError(errorText(e)));
    void api<{ images: LibImage[] }>('GET', `/api/projects/${projectId}/images`).then((r) => setImages(r.images)).catch(() => undefined);
  }, [projectId]);
  useEffect(() => {
    if (!result) { setResultUrl(null); return; }
    const u = URL.createObjectURL(toFile(result));
    setResultUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [result]);

  const model = info?.models.find((m) => m.id === modelId) ?? info?.models[0];
  const ratios = model?.aspectRatios ?? [];
  const shownRatio = ratios.includes(ratio) ? ratio : model?.defaultAspectRatio ?? '';
  const accepted = useMemo(() => new Set(info?.referenceTypes ?? []), [info]);
  const usable = (i: LibImage) => accepted.has(i.mimeType) || accepted.has(i.masterMimeType);
  const shown = images.filter((i) => !filter.trim() || i.path.toLowerCase().includes(filter.trim().toLowerCase()));
  const max = model?.maxReferences ?? 0;
  const tooMany = refs.length > max;

  const toggle = (id: string) => setRefs((r) => (r.includes(id) ? r.filter((x) => x !== id) : [...r, id]));
  const generate = async () => {
    if (!model) return;
    setBusy(true); setError('');
    try {
      setResult(await api<Result>('POST', `/api/projects/${projectId}/images/generate`, { prompt: prompt.trim(), model: model.id, aspectRatio: shownRatio || null, referenceAssetIds: refs }));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const use = async () => {
    if (!result) return;
    setBusy(true);
    try { await onUse(toFile(result)); onClose(); }
    catch (e) { setError(errorText(e)); setBusy(false); }
  };

  return (
    <Dialog title={`Generate image · ${name || 'character'}`} wide onClose={busy ? () => undefined : onClose}>
      {info && !info.configured && <p className="error">{info.message}</p>}
      {info?.configured && model && <div className="imggen">
        <label>Prompt<textarea rows={6} value={prompt} onChange={(e) => setPrompt(e.target.value)} disabled={busy}
          placeholder="Describe the picture: who, what they look like, the style…" /></label>
        <div className="row imggen-opts">
          <label>Model<select value={model.id} onChange={(e) => setModelId(e.target.value)} disabled={busy}>
            {info.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select></label>
          <label>Aspect ratio<select value={shownRatio} onChange={(e) => setRatio(e.target.value)} disabled={busy}>
            {ratios.map((r) => <option key={r} value={r}>{r}</option>)}
          </select></label>
        </div>

        <div className="imggen-refs">
          <button type="button" className="imggen-toggle" onClick={() => setShowRefs((s) => !s)} disabled={busy}>
            {showRefs ? '▾' : '▸'} Reference images from the library {refs.length ? `(${refs.length} of max. ${max})` : max ? `(optional, up to ${max})` : '(not supported by this model)'}
          </button>
          {showRefs && <>
            <input className="imggen-filter" placeholder="Filter by name or folder" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {images.length === 0 && <p className="muted small">There are no images in the library yet.</p>}
            <div className="imggen-grid">
              {shown.map((i) => {
                const on = refs.includes(i.id), ok = usable(i);
                return (
                  <button type="button" key={i.id} className={'imggen-thumb' + (on ? ' on' : '')} disabled={busy || !ok || (!on && refs.length >= max)}
                    title={ok ? i.path : `${i.path} (this type cannot be sent as a reference)`} onClick={() => toggle(i.id)}>
                    <img src={assetUrl(i.id, true)} alt="" loading="lazy" />
                    <span className="imggen-name">{i.name}</span>
                    {on && <span className="imggen-no">{refs.indexOf(i.id) + 1}</span>}
                  </button>);
              })}
            </div>
          </>}
          {tooMany && <p className="error small">{model.name} takes at most {max} reference images: remove {refs.length - max}.</p>}
        </div>

        {(busy || resultUrl) && <div className="imggen-result">
          {resultUrl ? <img src={resultUrl} alt="Generated image" /> : null}
          {busy && <p className="muted">{result ? 'Working…' : 'Generating… this can take a minute.'}</p>}
        </div>}
        <p className="muted small">Each generation uses {info.provider} credits. The image is only kept when you use it as the picture.</p>
      </div>}
      {error && <p className="error">{error}</p>}
      <div className="row end">
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        {info?.configured && <button type="button" className={result ? undefined : 'primary'} disabled={busy || !prompt.trim() || tooMany || !model} onClick={() => void generate()}>
          {result ? 'Generate again' : 'Generate'}</button>}
        {result && <button type="button" className="primary" disabled={busy} onClick={() => void use()}>Use as picture</button>}
      </div>
    </Dialog>
  );
}
