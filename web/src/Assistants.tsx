// Right panel, Assistants (Bible, decision log 2026-12-25): the project's AI assistants, their settings for the owner, and
// the private chat each person has with each of them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { choiceTokens, marksOf, toggle, type Choice, type TreeNode } from '../../src/shared/contextTree.ts';
import { formatMoney, llmProviderName, type Price } from '../../src/shared/llm.ts';
import { nextColour } from '../../src/shared/palette.ts';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { ModelView } from '../../src/server/models.ts';
import type { Estimate, MessageView } from '../../src/server/prompts.ts';
import type { ThreadLink } from '../../src/server/chats.ts';
import type { ContextSizes } from '../../src/llm/context.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { FolderIcon, LockIcon, PencilIcon, PromptsIcon, CostsIcon, ThreadsIcon } from './icons.tsx';
import { NewThread, PickedBar, ThreadList, ThreadPane } from './Threads.tsx';
import { AnswerText, Dot, Foot, Loading, pending, silent, rangeText, spentOn, useReads, useTail, type OpenPart, type Refs } from './aiParts.tsx';
import { useAi, type ThreadSeed } from './aiThreads.tsx';
import { UsageDialog } from './AiUsage.tsx';
import { useOnline } from './offline/status.ts';
import type { Edition, Story } from './types.ts';
import { ColourPicker, Confirm, Dialog, MenuButton, Message, errorText, useIsMobile, useLocalState } from './ui.tsx';

interface Overview { owner: boolean; assistants: AssistantView[]; others?: { id: string; title: string }[]; models?: ModelView[]; prompts?: { general: string; project: string } }
type View = { kind: 'list'; of?: string } | { kind: 'chat' | 'thread'; id: string };
const tokens = (n: number) => (n < 1000 ? String(Math.round(n)) : n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

/** The last request from outside that was carried out; the panel comes and goes with its tab. */
let handled = 0;

export function AssistantsPanel({ projectId, meId, story, edition, onOpenPart, onIntegrations }: { projectId: string; meId: string; story: Story; edition: Edition | null; onOpenPart: OpenPart; onIntegrations: () => void }) {
  const [view, setView] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [at, setAt] = useLocalState<View>(`rs.aiView.${projectId}`, { kind: 'list' });
  const [dialog, setDialog] = useState<null | 'new' | 'prompts' | 'usage' | AssistantView>(null);
  const [copied, setCopied] = useState('');
  const [seed, setSeed] = useState<ThreadSeed | null>(null);
  const ai = useAi();
  const url = `/api/projects/${projectId}/assistants`;
  const load = useCallback(async () => { try { setView(await api<Overview>('GET', url + editionParam(projectId))); } catch (e) { setError(errorText(e)); } }, [url, projectId]);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener('ai-changed', again);
    return () => window.removeEventListener('ai-changed', again);
  }, [load, edition?.id]);
  const act = async (fn: () => Promise<Overview>) => { try { setView(await fn()); } catch (e) { setError(errorText(e)); } };
  // Asked for from the script, a note or a thread: open one, or start one.
  const wish = ai.request;
  useEffect(() => {
    if (!wish || wish.n <= handled) return;
    handled = wish.n;
    if ('threadId' in wish) setAt({ kind: 'thread', id: wish.threadId }); else setSeed(wish.seed);
  }, [wish]); // eslint-disable-line react-hooks/exhaustive-deps
  const starting = seed && view && <NewThread projectId={projectId} story={story} seed={seed} assistants={view.assistants} onClose={() => setSeed(null)}
    onMade={(p) => { setSeed(null); setAt({ kind: 'thread', id: p.thread.id }); ai.reload(); }} />;
  const chat = at.kind === 'chat' ? view?.assistants.find((a) => a.id === at.id) : undefined;
  const back = () => { setAt({ kind: 'list' }); void load(); ai.reload(); };
  if (chat) return <><Chat key={chat.id} assistant={chat} projectId={projectId} story={story} onBack={back} onOpenPart={onOpenPart} />{starting}</>;
  if (view && at.kind === 'thread') return <><ThreadPane key={at.id} id={at.id} projectId={projectId} meId={meId} story={story} assistants={view.assistants} onBack={back} onOpenPart={onOpenPart} onChat={(id) => setAt({ kind: 'chat', id })} />{starting}</>;
  const of = at.kind === 'list' ? view?.assistants.find((a) => a.id === at.of) : undefined;
  const threads = of ? ai.threads.filter((t) => t.assistantIds.includes(of.id)) : ai.threads;
  const countOf = (id: string) => ai.threads.filter((t) => t.assistantIds.includes(id)).length;
  const noModels = view?.owner && !view.models?.length;
  return (
    <div className="panel-body ai-list">
      <Message text={error} onClose={() => setError('')} />
      {!view && !error && <p className="muted small">Loading…</p>}
      {view?.owner && <div className="ai-actions">
        <RoundButton title="Prompts for all assistants" onClick={() => setDialog('prompts')}><PromptsIcon /></RoundButton>
        <RoundButton title="AI costs and monthly limit" onClick={() => setDialog('usage')}><CostsIcon /></RoundButton>
        {!noModels && <button type="button" className="primary" onClick={() => setDialog('new')}>New assistant</button>}
      </div>}
      {view && !view.assistants.length && !noModels && <p className="muted">{view.owner ? 'No assistants yet. An assistant has a nickname, a model and what you tell it to be.' : 'This project has no assistants yet. Its owner sets them up.'}</p>}
      {view?.assistants.map((a) => (
        <div key={a.id} className="ai-row">
          <Dot colour={a.colour} />
          <div className="ai-row-name"><b>{a.nickname}</b><span className="muted small">{a.model?.name ?? 'No model'}</span>{a.problem && <span className="ai-problem small">{a.problem}</span>}</div>
          <RoundButton title={`Private chat with ${a.nickname}`} onClick={() => setAt({ kind: 'chat', id: a.id })}><LockIcon /></RoundButton>
          <RoundButton title={of?.id === a.id ? 'Show all threads' : `Threads with ${a.nickname}: ${countOf(a.id)}`} on={of?.id === a.id} count={countOf(a.id)} onClick={() => setAt({ kind: 'list', of: of?.id === a.id ? undefined : a.id })}><ThreadsIcon /></RoundButton>
          {view.owner && <RoundButton title={`Edit ${a.nickname}`} onClick={() => setDialog(a)}><PencilIcon /></RoundButton>}
        </div>))}
      {noModels && <div className="ai-start"><p className="muted">{view.assistants.length ? 'None of your AI models can be used now.' : 'Assistants work with your own account at an AI provider.'} Set a key and choose the models in Integrations.</p><button type="button" onClick={onIntegrations}>Open Integrations</button></div>}
      {view?.owner && !view.assistants.length && !!view.others?.length && <label className="ai-copy small muted">Or take them over from another project
        <select value="" onChange={(e) => { const from = e.target.value; if (from) void act(() => api('POST', `${url}/copy`, { fromProjectId: from })); }}><option value="">Choose…</option>{view.others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>}
      {view && (view.assistants.length > 0 || ai.threads.length > 0) && <section className="ai-threads">
        <div className="ai-threads-head"><h3>Threads{of ? ` with ${of.nickname}` : ''}</h3><button type="button" onClick={() => setSeed({ about: '', assistantIds: of ? [of.id] : undefined })}>New thread</button></div>
        {!threads.length && <p className="muted small">{of ? 'None yet.' : 'None yet. In a thread, everyone who may use the assistants talks with one or more of them. You can also start one from a cue, a scene, a note or the messages of a private chat.'}</p>}
        <ThreadList threads={threads} assistants={view.assistants} onOpen={(id) => setAt({ kind: 'thread', id })} />
      </section>}
      {starting}
      {dialog === 'usage' && <UsageDialog projectId={projectId} onClose={() => setDialog(null)} />}
      {view && dialog === 'prompts' && <PromptsDialog url={url} prompts={view.prompts!} onClose={() => setDialog(null)} onSaved={(v) => { setView(v); setDialog(null); }} />}
      {view && dialog && dialog !== 'prompts' && dialog !== 'usage' && <AssistantDialog key={dialog === 'new' ? 'new' : dialog.id} projectId={projectId} view={view} assistant={dialog === 'new' ? null : dialog} naming={dialog !== 'new' && dialog.id === copied}
        onClose={() => { setDialog(null); setCopied(''); }} onSaved={(v) => { setView(v); setDialog(null); setCopied(''); }}
        onCopied={(v) => { const copy = v.assistants.find((a) => !view.assistants.some((b) => b.id === a.id)); setView(v); setDialog(copy ?? null); setCopied(copy?.id ?? ''); }} />}
    </div>);
}

/** A round icon button with its meaning in the tooltip and for screen readers. */
function RoundButton({ title, on, count, children, onClick }: { title: string; on?: boolean; count?: number; children: ReactNode; onClick: () => void }) {
  return <button type="button" className={'ai-ic' + (on ? ' on' : '')} title={title} aria-label={title} aria-pressed={on} onClick={onClick}>{children}{!!count && <span className="ai-ic-count" aria-hidden="true">{count}</span>}</button>;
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

/** "Quill" becomes "Quill (2)", or the next number that is free. */
function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ \(\d+\)$/, '').slice(0, 54).trim(), have = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 2; ; n++) if (!have.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}

function AssistantDialog({ projectId, view, assistant, naming, onClose, onSaved, onCopied }: {
  projectId: string; view: Overview; assistant: AssistantView | null; /** A copy just made: its name is what one changes first. */ naming: boolean;
  onClose: () => void; onSaved: (v: Overview) => void; onCopied: (v: Overview) => void;
}) {
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = nameInput.current; if (naming && el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, [naming]);
  const models = view.models ?? [];
  const [nickname, setNickname] = useState(assistant?.nickname ?? '');
  const [colour, setColour] = useState(assistant?.colour ?? nextColour(['#000000', '#FFFFFF', ...view.assistants.map((a) => a.colour)]));
  const [modelId, setModelId] = useState(assistant ? assistant.model?.id ?? '' : models[0]?.id ?? '');
  const [prompt, setPrompt] = useState(assistant?.prompt ?? '');
  const [context, setContext] = useState<Choice>(assistant?.context ?? { script: true, parts: [], documents: [], notes: true });
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const price = models.find((m) => m.id === modelId)?.price ?? null;
  const known = models.some((m) => m.id === modelId);
  const save = async () => {
    const body = { nickname: nickname.trim(), colour, modelId, prompt, context };
    try { onSaved(assistant ? await api('PATCH', `/api/assistants/${assistant.id}`, body) : await api('POST', `/api/projects/${projectId}/assistants`, body)); } catch (e) { setError(errorText(e)); }
  };
  // The copy gets what the dialog shows, and the original stays as it was saved.
  const duplicate = async () => {
    const body = { nickname: copyName(assistant!.nickname, view.assistants.map((a) => a.nickname)), colour, modelId, prompt, context };
    try { onCopied(await api('POST', `/api/projects/${projectId}/assistants`, body)); } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title={assistant ? assistant.nickname : 'New assistant'} wide onClose={onClose}>
      <form className="ai-form ai-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="rate-fields">
          <label>Nickname<input ref={nameInput} autoFocus={!assistant} required maxLength={60} value={nickname} onChange={(e) => setNickname(e.target.value)} /></label>
          <label>Model<select required value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {!known && <option value={modelId}>{assistant?.model ? `${assistant.model.name} (not available)` : 'Choose…'}</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name} · {llmProviderName(m.provider)}</option>)}</select></label>
        </div>
        <div className="ai-edit-body">
        <div><div className="ai-label">Colour</div><ColourPicker value={colour} onChange={setColour} /></div>
        <label>Its prompt<textarea rows={6} maxLength={15000} value={prompt} placeholder="Who it is and what it is good for. For example: a strict line editor who prefers the smallest change." onChange={(e) => setPrompt(e.target.value)} /></label>
        <ContextPicker projectId={projectId} value={context} onChange={setContext} price={price} own={prompt.length} />
        </div>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end">{assistant && <div className="row ai-remove"><button type="button" className="danger solid" onClick={() => setRemoving(true)}>Remove</button><button type="button" disabled={!modelId} onClick={() => void duplicate()}>Duplicate</button></div>}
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
  const marks = useMemo(() => marksOf(sizes?.chapters ?? [], value), [sizes, value]);
  if (!sizes) return <div><div className="ai-label">What it reads</div><p className="muted small">{error || 'Measuring the script…'}</p></div>;
  const total = sizes.base + own / 3.3 + choiceTokens(sizes.chapters, sizes.documents, value);
  const cost = (n: number, rate: number | null) => formatMoney((n * (rate ?? price!.input)) / 1e6, price!.currency);
  const flip = (id: string) => setOpen(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);
  const caret = (id: string) => <button type="button" className="caret" aria-label={open.includes(id) ? 'Close' : 'Open'} aria-expanded={open.includes(id)} onClick={() => flip(id)}>{open.includes(id) ? '▾' : '▸'}</button>;
  const folders = [...new Set(sizes.documents.map((d) => d.group))].map((name) => ({ name, key: `folder:${name}`, documents: sizes.documents.filter((d) => d.group === name) }));
  const setDocuments = (ids: string[], on: boolean) => onChange({ ...value, documents: on ? [...new Set([...value.documents, ...ids])] : value.documents.filter((x) => !ids.includes(x)) });
  const node = (n: TreeNode): ReactNode => {
    const mark = marks.get(n.id), kids = n.segments ?? n.scenes ?? [];
    return (
      <li key={n.id}>
        <div className="ai-node">
          {kids.length ? caret(n.id) : <span className="caret" />}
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
        <ul className="ai-tree">{folders.map((f) => {
          const picked = f.documents.filter((d) => value.documents.includes(d.id)).length, ids = f.documents.map((d) => d.id);
          return (
            <li key={f.key}>
              <div className="ai-node">{caret(f.key)}
                <label><input type="checkbox" checked={picked === ids.length} ref={(el) => { if (el) el.indeterminate = picked > 0 && picked < ids.length; }} onChange={() => setDocuments(ids, picked < ids.length)} /><FolderIcon /><span>{f.name}</span></label>
                <span className="muted small ai-num">{tokens(f.documents.reduce((n, d) => n + d.tokens, 0))}</span></div>
              {open.includes(f.key) && <ul>{f.documents.map((d) => (
                <li key={d.id}><div className="ai-node"><span className="caret" /><label><input type="checkbox" checked={value.documents.includes(d.id)} onChange={(e) => setDocuments([d.id], e.target.checked)} /><span>{d.name}</span></label>
                  <span className="muted small ai-num">{tokens(d.tokens)}</span></div></li>))}</ul>}
            </li>);
        })}</ul></>}
      <label className="ai-node top flat"><input type="checkbox" checked={!!value.notes} onChange={(e) => onChange({ ...value, notes: e.target.checked })} /><span>The comments and tasks on what it reads</span></label>
      <p className="muted small">Characters and the titles of all chapters and segments are always read.</p>
    </div>);
}

// ---- the private chat ------------------------------------------------------------------------------

interface ChatData { messages: MessageView[]; threads: ThreadLink[]; refs: Refs; answerId?: string }

function Chat({ assistant, projectId, story, onBack, onOpenPart }: { assistant: AssistantView; projectId: string; story: Story; onBack: () => void; onOpenPart: OpenPart }) {
  const [data, setData] = useState<ChatData | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useLocalState(`rs.aiDraft.${assistant.id}`, '');
  const [withCue, setWithCue] = useLocalState('rs.aiCue', true);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  // What is on its way to the server: it shows at once, with a loading balloon.
  const [sending, setSending] = useState('');
  const [picked, setPicked] = useState<string[] | null>(null);
  const online = useOnline(), mobile = useIsMobile(), ai = useAi(), tail = useTail();
  const { context, cueId, control } = useReads(story);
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
        setData((d) => d && { ...d, messages: d.messages.map((x) => (x.id === m.id ? m : x)), refs: { ...d.refs, ...refs } });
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

  useLayoutEffect(() => { tail.follow(); }, [data, sending]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<ChatData>) => { try { tail.stick(); const next = await fn(); setData((d) => ({ ...next, threads: next.threads.length ? next.threads : d?.threads ?? [] })); return true; } catch (e) { setError(errorText(e)); return false; } };
  const send = async () => {
    const t = text.trim();
    if (!t || sending || writing || !online || assistant.problem) return;
    tail.stick(); setSending(t);
    if (await act(() => api('POST', url, { text: t, context, focusCueId: withCue && cueId ? cueId : undefined, ...edition() }))) setText('');
    setSending('');
  };
  const spent = spentOn(data?.messages ?? []);
  const items = [...(data?.messages ?? []).map((m) => ({ ...m, event: false as const })), ...(data?.threads ?? []).map((t) => ({ ...t, event: true as const }))].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="ai-chat" style={{ '--c': assistant.colour } as CSSProperties}>
      <header>
        <button type="button" className="linklike" aria-label="Back to the assistants" onClick={onBack}>←</button>
        <Dot colour={assistant.colour} /><div className="ai-row-name"><b>{assistant.nickname}</b><span className="muted small">{assistant.model?.name ?? 'No model'} · only you read this chat</span></div>
        {spent && <span className="muted small ai-num" title="What this chat cost so far">{spent}</span>}
        <MenuButton className="more show" title="Chat" items={[{ label: 'New thread from messages…', disabled: !data?.messages.some((m) => m.kind !== 'topic'), onClick: () => setPicked([]) }]}>⋯</MenuButton>
      </header>
      <div className="ai-talk" ref={tail.box} onScroll={tail.onScroll}>
        {data && !data.messages.length && !sending && <p className="muted small ai-hint">Ask {assistant.nickname} anything about the project. Nothing in it can be changed from here: for that, take messages to a thread.</p>}
        {items.map((m) => {
          if (m.event) return <button key={m.id} type="button" className="ai-event small" onClick={() => ai.open(m.id)}>Thread: {m.title || 'open it'}</button>;
          if (m.kind === 'topic') return <div key={m.id} className="ai-topic">New topic: {assistant.nickname} no longer reads what is above</div>;
          const stop = () => void api('POST', `/api/ai-messages/${m.id}/stop`, {}).catch((e) => setError(errorText(e)));
          if (silent(m)) return <Loading key={`${m.id}:loading`} name={assistant.nickname} colour={assistant.colour} onStop={picked ? undefined : stop} />;
          const chosen = picked?.includes(m.id);
          return (
            <article key={m.id} className={`ai-msg ${m.kind}${m.kind === 'user' ? ' mine' : ''}${chosen ? ' chosen' : ''}`} aria-busy={pending(m)} onClick={picked && !pending(m) ? () => setPicked(chosen ? picked.filter((x) => x !== m.id) : [...picked, m.id]) : undefined}>
              {picked && <div className="ai-by small"><input type="checkbox" checked={!!chosen} disabled={pending(m)} readOnly aria-label="Take this message along" /></div>}
              {m.text && <div className="ai-bubble">{m.kind === 'user' ? <div className="ai-text said">{m.text}</div> : <AnswerText m={m} refs={data!.refs} onOpenPart={onOpenPart} />}</div>}
              {m.kind === 'assistant' && !picked && <Foot m={m} onStop={stop} onRetry={writing ? undefined : () => void act(() => api('POST', `/api/ai-messages/${m.id}/retry`, {}))} />}
            </article>);
        })}
        {sending && <><article className="ai-msg user mine"><div className="ai-bubble"><div className="ai-text said">{sending}</div></div></article><Loading name={assistant.nickname} colour={assistant.colour} /></>}
      </div>
      {picked ? <PickedBar n={picked.length} onCancel={() => setPicked(null)} onStart={() => { const ids = data!.messages.filter((m) => picked.includes(m.id)).map((m) => m.id); setPicked(null); ai.start({ messageIds: ids, assistantIds: [assistant.id], about: `${ids.length} message${ids.length === 1 ? '' : 's'} of your private chat; the rest stays private` }); }} /> : (
      <form className="ai-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Message text={error} onClose={() => setError('')} />
        {assistant.problem ? <p className="ai-problem small">{assistant.problem}</p> : !online ? <p className="muted small">The assistants need a connection to the server.</p> : null}
        <textarea rows={3} maxLength={30000} value={sending ? '' : text} readOnly={!!sending} aria-label={`Message to ${assistant.nickname}`} placeholder={`Message to ${assistant.nickname}`} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <div className="ai-options small">
          {control}
          <label title="Tells the assistant which cue you are at"><input type="checkbox" checked={withCue} onChange={(e) => setWithCue(e.target.checked)} /> Current cue</label>
        </div>
        <div className="ai-send">
          <span className={'small ' + (estimate?.tooLong ? 'ai-problem' : 'muted')} title={estimate ? `About ${estimate.input.toLocaleString()} tokens to read` : undefined}>
            {estimate ? estimate.tooLong ? 'Too much to read for this model: choose less.' : rangeText([estimate]) : ''}</span>
          <button type="button" className="linklike small" title={`${assistant.nickname} stops reading what was said so far; you still can`} disabled={!!writing || !data?.messages.length || data.messages.at(-1)!.kind === 'topic'} onClick={() => void act(() => api('POST', `${url}/topic`, {}))}>New topic</button>
          <button className="primary" disabled={!text.trim() || !!sending || !!writing || !online || !!assistant.problem}>Send</button>
        </div>
      </form>)}
    </div>);
}
