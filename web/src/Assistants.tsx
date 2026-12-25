// Right panel, Assistants (Bible, decision log 2026-12-25): the project's AI assistants, their settings for the owner, and
// the private chat each person has with each of them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { choiceTokens, markOf, toggle, type Choice, type TreeNode } from '../../src/shared/contextTree.ts';
import { CURRENCIES, formatMoney, formatSum, llmProviderName, type Currency, type Price } from '../../src/shared/llm.ts';
import { nextColour } from '../../src/shared/palette.ts';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { ModelView } from '../../src/server/models.ts';
import type { MessageView } from '../../src/server/prompts.ts';
import type { PartRef } from '../../src/llm/refs.ts';
import type { ContextSizes } from '../../src/llm/context.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { PartLinks, renderMd } from './md.tsx';
import { useOnline } from './offline/status.ts';
import { useNav, useStoreValue } from './playback.ts';
import type { Edition, Story } from './types.ts';
import { ColourPicker, Confirm, Dialog, Message, errorText, useIsMobile, useLocalState } from './ui.tsx';

interface Overview { owner: boolean; assistants: AssistantView[]; others?: { id: string; title: string }[]; models?: ModelView[]; prompts?: { general: string; project: string } }
type OpenPart = (p: { segmentId: string; cueId: string | null }) => void;
const tokens = (n: number) => (n < 1000 ? String(Math.round(n)) : n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);
const Dot = ({ colour }: { colour: string }) => <span className="ai-dot" style={{ background: colour }} aria-hidden="true" />;

export function AssistantsPanel({ projectId, story, edition, onOpenPart, onIntegrations }: { projectId: string; story: Story; edition: Edition | null; onOpenPart: OpenPart; onIntegrations: () => void }) {
  const [view, setView] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [chatId, setChatId] = useLocalState<string | null>(`rs.aiChat.${projectId}`, null);
  const [dialog, setDialog] = useState<null | 'new' | 'prompts' | AssistantView>(null);
  const url = `/api/projects/${projectId}/assistants`;
  const load = useCallback(async () => { try { setView(await api<Overview>('GET', url + editionParam(projectId))); } catch (e) { setError(errorText(e)); } }, [url, projectId]);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener('ai-changed', again);
    return () => window.removeEventListener('ai-changed', again);
  }, [load, edition?.id]);
  const act = async (fn: () => Promise<Overview>) => { try { setView(await fn()); } catch (e) { setError(errorText(e)); } };
  const chat = view?.assistants.find((a) => a.id === chatId);
  if (chat) return <Chat key={chat.id} assistant={chat} projectId={projectId} story={story} onBack={() => { setChatId(null); void load(); }} onOpenPart={onOpenPart} />;
  const noModels = view?.owner && !view.models?.length;
  return (
    <div className="panel-body ai-list">
      <Message text={error} onClose={() => setError('')} />
      {!view && !error && <p className="muted small">Loading…</p>}
      {view && !view.assistants.length && !noModels && <p className="muted">{view.owner ? 'No assistants yet. An assistant has a nickname, a model and what you tell it to be.' : 'This project has no assistants yet. Its owner sets them up.'}</p>}
      {view?.assistants.map((a) => (
        <div key={a.id} className="ai-row">
          <Dot colour={a.colour} />
          <div className="ai-row-name"><b>{a.nickname}</b><span className="muted small">{a.model?.name ?? 'No model'}</span>{a.problem && <span className="ai-problem small">{a.problem}</span>}</div>
          <button type="button" onClick={() => setChatId(a.id)}>Private chat</button>
          {view.owner && <button type="button" onClick={() => setDialog(a)}>Edit</button>}
        </div>))}
      {noModels && <div className="ai-start"><p className="muted">{view.assistants.length ? 'None of your AI models can be used now.' : 'Assistants work with your own account at an AI provider.'} Set a key and choose the models in Integrations.</p><button type="button" onClick={onIntegrations}>Open Integrations</button></div>}
      {view?.owner && <div className="row ai-actions">
        {!noModels && <button type="button" className="primary" onClick={() => setDialog('new')}>New assistant</button>}
        <button type="button" onClick={() => setDialog('prompts')}>Prompts for all</button>
      </div>}
      {view?.owner && !view.assistants.length && !!view.others?.length && <label className="ai-copy small muted">Or take them over from another project
        <select value="" onChange={(e) => { const from = e.target.value; if (from) void act(() => api('POST', `${url}/copy`, { fromProjectId: from })); }}><option value="">Choose…</option>{view.others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>}
      {view && dialog === 'prompts' && <PromptsDialog url={url} prompts={view.prompts!} onClose={() => setDialog(null)} onSaved={(v) => { setView(v); setDialog(null); }} />}
      {view && dialog && dialog !== 'prompts' && <AssistantDialog projectId={projectId} view={view} assistant={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} onSaved={(v) => { setView(v); setDialog(null); }} />}
    </div>);
}

// ---- settings (the owner's) ------------------------------------------------------------------------

function PromptsDialog({ url, prompts, onClose, onSaved }: { url: string; prompts: { general: string; project: string }; onClose: () => void; onSaved: (v: Overview) => void }) {
  const [general, setGeneral] = useState(prompts.general);
  const [own, setOwn] = useState(prompts.project);
  const [error, setError] = useState('');
  const save = async () => { try { onSaved(await api('PUT', `${url}/prompts`, { general, project: own })); } catch (e) { setError(errorText(e)); } };
  return (
    <Dialog title="Prompts for all assistants" wide onClose={onClose}>
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label>In all your projects<textarea rows={6} value={general} maxLength={15000} placeholder="How you like to work: tone, what to avoid…" onChange={(e) => setGeneral(e.target.value)} /></label>
        <label>In this project<textarea rows={6} value={own} maxLength={15000} placeholder="What it is about, for whom, its style…" onChange={(e) => setOwn(e.target.value)} /></label>
        <p className="muted small">Every assistant reads both before its own prompt. Only you see them.</p>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Save</button></div>
      </form>
    </Dialog>);
}

function AssistantDialog({ projectId, view, assistant, onClose, onSaved }: { projectId: string; view: Overview; assistant: AssistantView | null; onClose: () => void; onSaved: (v: Overview) => void }) {
  const models = view.models ?? [];
  const [nickname, setNickname] = useState(assistant?.nickname ?? '');
  const [colour, setColour] = useState(assistant?.colour ?? nextColour(['#000000', '#FFFFFF', ...view.assistants.map((a) => a.colour)]));
  const [modelId, setModelId] = useState(assistant ? assistant.model?.id ?? '' : models[0]?.id ?? '');
  const [prompt, setPrompt] = useState(assistant?.prompt ?? '');
  const [context, setContext] = useState<Choice>(assistant?.context ?? { script: true, parts: [], documents: [] });
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const price = models.find((m) => m.id === modelId)?.price ?? null;
  const known = models.some((m) => m.id === modelId);
  const save = async () => {
    const body = { nickname: nickname.trim(), colour, modelId, prompt, context };
    try { onSaved(assistant ? await api('PATCH', `/api/assistants/${assistant.id}`, body) : await api('POST', `/api/projects/${projectId}/assistants`, body)); } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title={assistant ? assistant.nickname : 'New assistant'} wide onClose={onClose}>
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="rate-fields">
          <label>Nickname<input autoFocus={!assistant} required maxLength={60} value={nickname} onChange={(e) => setNickname(e.target.value)} /></label>
          <label>Model<select required value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {!known && <option value={modelId}>{assistant?.model ? `${assistant.model.name} (not available)` : 'Choose…'}</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name} · {llmProviderName(m.provider)}</option>)}</select></label>
        </div>
        <div><div className="ai-label">Colour</div><ColourPicker value={colour} onChange={setColour} /></div>
        <label>Its prompt<textarea rows={6} maxLength={15000} value={prompt} placeholder="Who it is and what it is good for. For example: a strict line editor who prefers the smallest change." onChange={(e) => setPrompt(e.target.value)} /></label>
        <ContextPicker projectId={projectId} value={context} onChange={setContext} price={price} own={prompt.length} />
        <Message text={error} onClose={() => setError('')} />
        <div className="row end">{assistant && <button type="button" className="danger ai-remove" onClick={() => setRemoving(true)}>Remove</button>}
          <button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!nickname.trim() || !modelId}>Save</button></div>
      </form>
      {removing && <Confirm title="Remove assistant" danger confirmLabel="Remove" message={`Remove ${assistant!.nickname}? Everyone's private chats with it are deleted. What it cost stays recorded.`}
        onConfirm={async () => { try { onSaved(await api('DELETE', `/api/assistants/${assistant!.id}`)); } catch (e) { setError(errorText(e)); } }} onClose={() => setRemoving(false)} />}
    </Dialog>);
}

/** What the assistant reads before every prompt, with its size and price. */
function ContextPicker({ projectId, value, onChange, price, own }: { projectId: string; value: Choice; onChange: (c: Choice) => void; price: Price | null; own: number }) {
  const [sizes, setSizes] = useState<ContextSizes | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => { void api<ContextSizes>('GET', `/api/projects/${projectId}/assistants/context${editionParam(projectId)}`).then(setSizes, (e) => setError(errorText(e))); }, [projectId]);
  const chosen = useMemo(() => new Set(value.parts.map((p) => p.id)), [value.parts]);
  if (!sizes) return <div><div className="ai-label">What it reads</div><p className="muted small">{error || 'Measuring the script…'}</p></div>;
  const total = sizes.base + own / 3.3 + choiceTokens(sizes.chapters, sizes.documents, value);
  const cost = (n: number, rate: number | null) => formatMoney((n * (rate ?? price!.input)) / 1e6, price!.currency);
  const flip = (id: string) => setOpen(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);
  const node = (n: TreeNode): ReactNode => {
    const mark = value.script ? 'all' : markOf(n, chosen), kids = n.segments ?? n.scenes ?? [];
    return (
      <li key={n.id}>
        <div className="ai-node">
          {kids.length ? <button type="button" className="caret" aria-label={open.includes(n.id) ? 'Close' : 'Open'} aria-expanded={open.includes(n.id)} onClick={() => flip(n.id)}>{open.includes(n.id) ? '▾' : '▸'}</button> : <span className="caret" />}
          <label><input type="checkbox" checked={mark === 'all'} ref={(el) => { if (el) el.indeterminate = mark === 'some'; }} onChange={() => onChange(toggle(sizes.chapters, value, n.id))} /><span>{n.name}</span></label>
          <span className="muted small ai-num">{tokens(n.tokens)}</span>
        </div>
        {kids.length > 0 && open.includes(n.id) && <ul>{kids.map(node)}</ul>}
      </li>);
  };
  return (
    <div className="ai-context">
      <div className="ai-label">What it reads before each prompt</div>
      <div className="ai-size"><b>About {tokens(total)} tokens</b>{price && <span className="muted small"> · {cost(total, price.input)} per prompt, {cost(total, price.cached)} while the provider still has it in its cache</span>}</div>
      <label className="ai-node top"><input type="checkbox" checked={value.script} onChange={(e) => onChange({ ...value, script: e.target.checked, parts: [] })} /><span>The whole script, as it grows</span><span className="muted small ai-num">{tokens(sizes.chapters.reduce((n, c) => n + c.tokens, 0))}</span></label>
      <ul className="ai-tree">{sizes.chapters.map(node)}</ul>
      {sizes.documents.length > 0 && <><div className="ai-label sub">Documents</div>
        <ul className="ai-tree">{sizes.documents.map((d) => <li key={d.id}><div className="ai-node"><label><input type="checkbox" checked={value.documents.includes(d.id)}
          onChange={() => onChange({ ...value, documents: value.documents.includes(d.id) ? value.documents.filter((x) => x !== d.id) : [...value.documents, d.id] })} /><span>{d.name} <span className="muted small">{d.group}</span></span></label><span className="muted small ai-num">{tokens(d.tokens)}</span></div></li>)}</ul></>}
      <p className="muted small">Characters and the titles of all chapters and segments are always read.</p>
    </div>);
}

// ---- the private chat ------------------------------------------------------------------------------

interface ChatData { messages: MessageView[]; refs: Record<string, PartRef>; answerId?: string }
interface Estimate { input: number; currency: Currency; low: number; high: number; tooLong: boolean }
const READS = [['own', 'as set up'], ['scene', 'this scene'], ['segment', 'this segment'], ['chapter', 'this chapter'], ['script', 'the whole script'], ['none', 'only the titles']] as const;
type Reads = (typeof READS)[number][0];
const pending = (m: MessageView) => m.state === 'waiting' || m.state === 'running';

function Chat({ assistant, projectId, story, onBack, onOpenPart }: { assistant: AssistantView; projectId: string; story: Story; onBack: () => void; onOpenPart: OpenPart }) {
  const [data, setData] = useState<ChatData | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useLocalState(`rs.aiDraft.${assistant.id}`, '');
  const [reads, setReads] = useState<Reads>('own');
  const [withCue, setWithCue] = useLocalState('rs.aiCue', true);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [sending, setSending] = useState(false);
  const online = useOnline(), mobile = useIsMobile(), nav = useNav();
  const cueId = useStoreValue(nav?.store, (s) => s.currentCueId(), '');
  const sceneId = useStoreValue(nav?.store, (s) => s.currentSceneId(), '');
  const segmentId = useStoreValue(nav?.store, (s) => s.pos?.segmentId ?? '', '');
  const chapterId = story.chapters.find((c) => c.segments.some((s) => s.id === segmentId))?.id ?? '';
  const place: Partial<Record<Reads, string>> = { scene: sceneId, segment: segmentId, chapter: chapterId };
  const context = reads === 'own' ? undefined : reads === 'script' || reads === 'none' ? { kind: reads } : place[reads] ? { kind: reads, id: place[reads] } : undefined;
  const contextKey = JSON.stringify(context ?? null);
  const url = `/api/assistants/${assistant.id}/chat`;
  const edition = () => ({ edition: new URLSearchParams(editionParam(projectId)).get('edition') ?? undefined });
  const load = useCallback(async () => { try { setData(await api<ChatData>('GET', url + editionParam(projectId))); } catch (e) { setError(errorText(e)); } }, [url, projectId]);
  useEffect(() => { void load(); }, [load]);

  // While an answer is being written, only that message is asked for.
  const writing = data?.messages.find(pending);
  useEffect(() => {
    if (!writing) return;
    let gone = false, timer = 0;
    const ask = async () => {
      let wait = 800;
      try {
        const { refs, ...m } = await api<MessageView & { refs: ChatData['refs'] }>('GET', `/api/ai-messages/${writing.id}`);
        if (gone) return;
        setData((d) => d && { messages: d.messages.map((x) => (x.id === m.id ? m : x)), refs: { ...d.refs, ...refs } });
      } catch (e) { if ((e as { status?: number }).status === 404) { void load(); return; } wait = 4000; }
      if (!gone) timer = window.setTimeout(() => void ask(), wait);
    };
    timer = window.setTimeout(() => void ask(), 500);
    return () => { gone = true; window.clearTimeout(timer); };
  }, [writing?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = data?.messages.length ?? 0;
  useEffect(() => {
    if (!online || assistant.problem || !data || writing) { setEstimate(null); return; }
    let gone = false;
    const t = window.setTimeout(() => { void api<Estimate>('POST', `${url}/estimate`, { text: text.slice(0, 30000), context, ...edition() }).then((e) => { if (!gone) setEstimate(e); }, () => { if (!gone) setEstimate(null); }); }, 700);
    return () => { gone = true; window.clearTimeout(t); };
  }, [text, contextKey, count, !!writing, online, !!data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stays at the end of the talk, unless the person scrolled up to read.
  const scroller = useRef<HTMLDivElement>(null), atEnd = useRef(true);
  useLayoutEffect(() => { const el = scroller.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [data]);

  const act = async (fn: () => Promise<ChatData>) => { try { atEnd.current = true; setData(await fn()); return true; } catch (e) { setError(errorText(e)); return false; } };
  const send = async () => {
    const t = text.trim();
    if (!t || sending || writing || !online || assistant.problem) return;
    setSending(true);
    if (await act(() => api('POST', url, { text: t, context, focusCueId: withCue && cueId ? cueId : undefined, ...edition() }))) setText('');
    setSending(false);
  };
  const sums: Partial<Record<Currency, number>> = {};
  for (const m of data?.messages ?? []) if (m.used) sums[m.used.currency] = (sums[m.used.currency] ?? 0) + m.used.cost;
  const spent = CURRENCIES.some((c) => sums[c] !== undefined);
  const link = (busy: boolean) => (code: string): ReactNode => {
    const p = data?.refs[code];
    if (!p) return busy ? <span className="muted">[…]</span> : `[${code}]`;
    return <button type="button" className={`ai-ref ${p.kind}`} title={`Go to this ${p.kind}`} disabled={!p.segmentId} onClick={() => onOpenPart({ segmentId: p.segmentId!, cueId: p.cueId })}>{p.name}</button>;
  };
  return (
    <div className="ai-chat" style={{ '--c': assistant.colour } as React.CSSProperties}>
      <header>
        <button type="button" className="linklike" aria-label="Back to the assistants" onClick={onBack}>←</button>
        <Dot colour={assistant.colour} /><div className="ai-row-name"><b>{assistant.nickname}</b><span className="muted small">{assistant.model?.name ?? 'No model'} · only you read this chat</span></div>
        {spent && <span className="muted small ai-num" title="What this chat cost so far">{formatSum(sums)}</span>}
      </header>
      <div className="ai-talk" ref={scroller} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {data && !data.messages.length && <p className="muted small ai-hint">Ask {assistant.nickname} anything about the project. Nothing in it can be changed from here.</p>}
        {data?.messages.map((m) => m.kind === 'topic' ? <div key={m.id} className="ai-topic">New topic: {assistant.nickname} no longer reads what is above</div> : (
          <article key={m.id} className={'ai-msg ' + m.kind} aria-busy={pending(m)}>
            <div className="ai-bubble">
              {m.kind === 'user' ? <div className="ai-text said">{m.text}</div>
                : <PartLinks.Provider value={link(pending(m))}><div className="ai-text">{m.text ? renderMd(m.text) : pending(m) ? <span className="ai-thinking">{m.state === 'waiting' ? 'Waiting…' : 'Thinking…'}</span> : null}</div></PartLinks.Provider>}
            </div>
            {m.kind === 'assistant' && <Foot m={m} onStop={() => void api('POST', `/api/ai-messages/${m.id}/stop`, {}).catch((e) => setError(errorText(e)))} onRetry={writing ? undefined : () => void act(() => api('POST', `/api/ai-messages/${m.id}/retry`, {}))} />}
          </article>))}
      </div>
      <form className="ai-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Message text={error} onClose={() => setError('')} />
        {assistant.problem ? <p className="ai-problem small">{assistant.problem}</p> : !online ? <p className="muted small">The assistants need a connection to the server.</p> : null}
        <textarea rows={3} maxLength={30000} value={text} aria-label={`Message to ${assistant.nickname}`} placeholder={`Message to ${assistant.nickname}`} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <div className="ai-options small">
          <label>Reads <select value={reads} onChange={(e) => setReads(e.target.value as Reads)}>{READS.map(([k, name]) => <option key={k} value={k} disabled={k in place && !place[k]}>{name}</option>)}</select></label>
          <label title="Tells the assistant which cue you are at"><input type="checkbox" checked={withCue} onChange={(e) => setWithCue(e.target.checked)} /> Current cue</label>
        </div>
        <div className="ai-send">
          <span className={'small ' + (estimate?.tooLong ? 'ai-problem' : 'muted')} title={estimate ? `About ${estimate.input.toLocaleString()} tokens to read` : undefined}>
            {estimate ? estimate.tooLong ? 'Too much to read for this model: choose less.' : `${formatMoney(estimate.low, estimate.currency)} to ${formatMoney(estimate.high, estimate.currency)}` : ''}</span>
          <button type="button" className="linklike small" title={`${assistant.nickname} stops reading what was said so far; you still can`} disabled={!!writing || !data?.messages.length || data.messages.at(-1)!.kind === 'topic'} onClick={() => void act(() => api('POST', `${url}/topic`, {}))}>New topic</button>
          <button className="primary" disabled={!text.trim() || sending || !!writing || !online || !!assistant.problem}>Send</button>
        </div>
      </form>
    </div>);
}

function Foot({ m, onStop, onRetry }: { m: MessageView; onStop: () => void; onRetry?: () => void }) {
  const [stopping, setStopping] = useState(false);
  if (pending(m)) return <div className="ai-foot small muted"><button type="button" className="linklike" disabled={stopping} onClick={() => { setStopping(true); onStop(); }}>{stopping ? 'Stopping…' : 'Stop'}</button></div>;
  const why = m.state === 'failed' ? m.error ?? 'It failed.' : m.state === 'stopped' ? 'Stopped.' : m.state === 'interrupted' ? 'The server stopped while this was being answered.'
    : m.ending === 'length' ? 'Cut off: it reached the longest answer allowed.' : m.ending === 'refused' ? 'The provider declined to go on.' : '';
  const u = m.used;
  return (
    <div className="ai-foot small muted">
      {why && <span className={m.state === 'done' || m.state === 'stopped' ? '' : 'ai-problem'}>{why}</span>}
      {m.state !== 'done' && onRetry && <button type="button" className="linklike" onClick={onRetry}>Try again</button>}
      {u && <span className="ai-num" title={`${u.input.toLocaleString()} tokens read (${u.cached.toLocaleString()} from the cache), ${u.output.toLocaleString()} written${u.guessed ? '. Estimated: the answer was cut off' : ''}`}>{u.guessed ? 'about ' : ''}{formatMoney(u.cost, u.currency)}</span>}
    </div>);
}
