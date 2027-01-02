// Right panel, Assistants (Bible, decision log 2026-12-25): the project's AI assistants, their settings for the owner, and
// the private chat each person has with each of them.
import { tr, trd, trx } from './i18n.ts';
import { useCosts } from './costs.tsx';
import { Spinner } from './Spinner.tsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Choice } from '../../src/shared/contextTree.ts';
import { llmProviderName } from '../../src/shared/llm.ts';
import { nextColour } from '../../src/shared/palette.ts';
import type { AssistantView } from '../../src/server/assistants.ts';
import type { ModelView } from '../../src/server/models.ts';
import type { Estimate, MessageView } from '../../src/server/prompts.ts';
import type { ThreadLink } from '../../src/server/chats.ts';
import { api } from './api.ts';
import { editionParam } from './edition.ts';
import { PromptsIcon, CostsIcon } from './icons.tsx';
import { ContextPicker } from './ContextPicker.tsx';
import { Suggestions } from './Suggestions.tsx';
import { ownNumbers } from '../../src/shared/suggestions.ts';
import { AllThreads, NewThread, PickedBar, ThreadPane } from './Threads.tsx';
import { AnswerText, Dot, Foot, Heart, canPraise, Loading, pending, silent, spentOn, pricesOf, useFirstReads, useReads, useTail, type OpenPart, type Refs, EstimateCoin, OfflineNote } from './aiParts.tsx';
import { ThreadEvent, useAi, type Aim, type ThreadSeed } from './aiThreads.tsx';
import { UsageDialog } from './AiUsage.tsx';
import { NEEDS_ONLINE, isOnline, needsOnline, useOnline } from './offline/status.ts';
import { keep, keepFor, keptOf } from './aiKeep.ts';
import type { Edition, Story } from './types.ts';
import { ColourPicker, Confirm, Dialog, MenuButton, Message, errorText, useIsMobile, useLocalState } from './ui.tsx';

interface Prompts { general: string; project: string; /** Missing in what was kept before 2027-01-01. */ editions?: { id: string; title: string; nickname: string | null; languageLabel: string; flag: string; prompt: string }[] }
interface Overview { owner: boolean; assistants: AssistantView[]; others?: { id: string; title: string }[]; models?: ModelView[]; prompts?: Prompts }
type View = { kind: 'list' } | { kind: 'chat'; id: string } | { kind: 'thread'; id: string };

/** The last request from outside that was carried out; the panel comes and goes with its tab. */
let handled = 0;
const chatKey = (assistantId: string, projectId: string) => `chat:${assistantId}${editionParam(projectId)}`;

export function AssistantsPanel({ projectId, meId, story, edition, onOpenPart, onIntegrations }: { projectId: string; meId: string; story: Story; edition: Edition | null; onOpenPart: OpenPart; onIntegrations: () => void }) {
  keepFor(meId);
  const listKey = `list:${projectId}${editionParam(projectId)}`, online = useOnline();
  const [view, setView] = useState<Overview | null>(() => keptOf<Overview>(listKey));
  const [error, setError] = useState('');
  const [at, setAt] = useLocalState<View>(`rs.aiView.${projectId}`, { kind: 'list' });
  const [dialog, setDialog] = useState<null | 'new' | 'prompts' | 'usage' | AssistantView>(null);
  const [copied, setCopied] = useState('');
  const [removing, setRemoving] = useState<AssistantView | null>(null);
  const [teamWanted, setTeamWanted] = useState(false); // the assistants' menu opens again after one was added or copied
  const [seed, setSeed] = useState<ThreadSeed | null>(null);
  const [aim, setAim] = useState<(Aim & { n: number; threadId: string }) | null>(null);
  const ai = useAi(), costs = useCosts();
  const url = `/api/projects/${projectId}/assistants`;
  const load = useCallback(async () => { if (!isOnline()) return; try { setView(await api<Overview>('GET', url + editionParam(projectId))); } catch (e) { if (isOnline()) setError(errorText(e)); } }, [url, projectId]);
  useEffect(() => {
    if (!online) return;
    setError('');
    void load();
    const again = () => void load();
    window.addEventListener('ai-changed', again);
    return () => window.removeEventListener('ai-changed', again);
  }, [load, edition?.id, online]);
  useEffect(() => { if (view) keep(listKey, view); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<Overview>) => { try { setView(await fn()); } catch (e) { setError(errorText(e)); } };
  /** A copy was made: its settings open, to give it a name of its own. */
  const openCopy = (v: Overview) => { const copy = v.assistants.find((a) => !view?.assistants.some((b) => b.id === a.id)); setView(v); setDialog(copy ?? null); setCopied(copy?.id ?? ''); };
  const duplicate = async (a: AssistantView) => { try { openCopy(await api('POST', url, copyOf(a, view!.assistants))); } catch (e) { setError(errorText(e)); } };
  // Asked for from the script, a note or a thread: open one, or start one.
  const wish = ai.request;
  useEffect(() => {
    if (!wish || wish.n <= handled) return;
    handled = wish.n;
    if ('threadId' in wish) { setAt({ kind: 'thread', id: wish.threadId }); setAim(wish.aim ? { ...wish.aim, n: wish.n, threadId: wish.threadId } : null); } else setSeed(wish.seed);
  }, [wish]); // eslint-disable-line react-hooks/exhaustive-deps
  const starting = seed && view && <NewThread models={view.models ?? []} projectId={projectId} story={story} seed={seed} assistants={view.assistants} onClose={() => setSeed(null)}
    onMade={(p) => { setSeed(null); setAt({ kind: 'thread', id: p.thread.id }); ai.reload(); }} />;
  const chat = at.kind === 'chat' ? view?.assistants.find((a) => a.id === at.id) : undefined;
  const back = () => { setAt({ kind: 'list' }); void load(); ai.reload(); };
  if (chat) return <><Chat key={chat.id} assistant={chat} models={view?.models ?? []} projectId={projectId} story={story} onBack={back} onOpenPart={onOpenPart} />{starting}</>;
  if (view && at.kind === 'thread') return <><ThreadPane aim={aim?.threadId === at.id ? aim : null} models={view.models ?? []} key={at.id} id={at.id} projectId={projectId} meId={meId} story={story} assistants={view.assistants} onBack={back} onOpenPart={onOpenPart} onChat={(id) => setAt({ kind: 'chat', id })} />{starting}</>;
  const noModels = !!view?.owner && !view.models?.length;
  const dialogs = <>
      {starting}
      {dialog === 'usage' && <UsageDialog projectId={projectId} onClose={() => setDialog(null)} />}
      {view && dialog === 'prompts' && <PromptsDialog url={url} prompts={view.prompts!} editionId={edition?.id} onClose={() => setDialog(null)} onSaved={(v) => { setView(v); setDialog(null); }} />}
      {view && dialog && dialog !== 'prompts' && dialog !== 'usage' && <AssistantDialog key={dialog === 'new' ? 'new' : dialog.id} projectId={projectId} view={view} assistant={dialog === 'new' ? null : dialog} naming={dialog !== 'new' && dialog.id === copied}
        onClose={() => { setTeamWanted(!!copied); setDialog(null); setCopied(''); }} onSaved={(v) => { setTeamWanted(dialog === 'new' || !!copied); setView(v); setDialog(null); setCopied(''); }}
        onCopied={openCopy} />}
      {removing && <RemoveAssistant assistant={removing} onClose={() => setRemoving(null)} onRemoved={(v) => { setView(v); ai.reload(); }} onError={setError} />}
  </>;
  const integrations = view && noModels && <div className="ai-start"><p className="muted">{view.assistants.length ? tr('None of your AI models can be used now.') : tr('Assistants work with your own account at an AI provider.')}{' '}{tr('Set a key and choose the models in Integrations.')}</p><button type="button" className="primary" {...needsOnline(online)} onClick={onIntegrations}>{tr('Open Integrations')}</button></div>;
  // One of another edition: the script goes there too, since its links and suggestions are about that text.
  const openThread = (id: string) => { setAt({ kind: 'thread', id }); const other = ai.others.find((t) => t.id === id); if (other) ai.toEdition(other.editionId); }, problem = <Message text={error} onClose={() => setError('')} />;
  const takeOver = view?.owner && !view.assistants.length && !!view.others?.length && <label className="ai-copy small muted">{ai.threads.length ? tr('Take assistants over from another project') : tr('Or take them over from another project')}
        <select value="" {...needsOnline(online)} onChange={(e) => { const from = e.target.value; if (from) void act(() => api('POST', `${url}/copy`, { fromProjectId: from })); }}><option value="">{tr('Choose…')}</option>{view.others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>;
  if (view && (view.assistants.length || ai.threads.length || ai.others.length || ai.failed)) {
    return <><AllThreads key={listKey} listKey={listKey} projectId={projectId} assistants={view.assistants} notice={<>{problem}{integrations}{takeOver}</>} onOpen={openThread} onNew={(assistantIds) => setSeed({ about: '', assistantIds })}
      teamWanted={teamWanted} onTeamShown={() => setTeamWanted(false)} actions={{ canChat: (id) => !!keptOf(chatKey(id, projectId)), onChat: (id) => setAt({ kind: 'chat', id }), ...(view.owner && { owner: { onDuplicate: (a) => void duplicate(a), onSettings: setDialog, onRemove: setRemoving }, onPrompts: () => setDialog('prompts'), ...(costs && { onCosts: () => setDialog('usage') }), ...(!noModels && { onNew: () => setDialog('new') }) }) }} />{dialogs}</>;
  }
  // Neither assistants nor threads: how to begin.
  return (
    <div className="panel-body ai-list">
      {problem}
      <OfflineNote />
      {!view && !error && online && <Spinner />}
      {view?.owner && <div className="ai-actions"><h3>{tr('Assistants')}</h3>
        <RoundButton title={tr('Prompts for all assistants')} off={!online} onClick={() => setDialog('prompts')}><PromptsIcon /></RoundButton>
        {costs && <RoundButton title={tr('AI costs and monthly limit')} off={!online} onClick={() => setDialog('usage')}><CostsIcon /></RoundButton>}
        {!noModels && <button type="button" className="primary" {...needsOnline(online)} onClick={() => setDialog('new')}>{tr('New assistant')}</button>}</div>}
      {view && !noModels && <p className="muted">{view.owner ? tr('No assistants yet. An assistant has a nickname, a model and what you tell it to be.') : tr('This project has no assistants yet. Its owner sets them up.')}</p>}
      {integrations}
      {takeOver}
      {dialogs}
    </div>);
}

/** A round icon button with its meaning in the tooltip and for screen readers. */
function RoundButton({ title, off, children, onClick }: { title: string; /** Needs the server, which cannot be reached. */ off?: boolean; children: ReactNode; onClick: () => void }) {
  return <button type="button" className="ai-ic" title={off ? `${title}. ${NEEDS_ONLINE}` : title} aria-label={title} disabled={off} onClick={onClick}>{children}</button>;
}

// ---- settings (the owner's) ------------------------------------------------------------------------

function PromptsDialog({ url, prompts, editionId, onClose, onSaved }: { url: string; prompts: Prompts; /** The one that is open: its prompt shows first. */ editionId?: string; onClose: () => void; onSaved: (v: Overview) => void }) {
  const [general, setGeneral] = useState(prompts.general), online = useOnline();
  const [own, setOwn] = useState(prompts.project);
  const editions = prompts.editions ?? [], [texts, setTexts] = useState(() => Object.fromEntries(editions.map((e) => [e.id, e.prompt])));
  const [at, setAt] = useState(() => editions.find((e) => e.id === editionId)?.id ?? editions[0]?.id ?? ''), shown = editions.find((e) => e.id === at);
  const nameOf = (e: (typeof editions)[number]) => `${e.flag} ${e.nickname || e.title}`;
  const [error, setError] = useState('');
  // Only the editions whose prompt was changed here, so that one written meanwhile elsewhere stays.
  const save = async () => { try { onSaved(await api('PUT', `${url}/prompts`, { general, project: own, editions: Object.fromEntries(editions.filter((e) => texts[e.id] !== e.prompt).map((e) => [e.id, texts[e.id]])) })); } catch (e) { setError(errorText(e)); } };
  return (
    <Dialog title={tr('Prompts for all assistants')} wide onClose={onClose}>
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label>{tr('In all your projects')}<textarea rows={4} value={general} maxLength={15000} placeholder={tr('How you like to work: tone, what to avoid…')} onChange={(e) => setGeneral(e.target.value)} /></label>
        <label>{tr('In this project')}<textarea rows={4} value={own} maxLength={15000} placeholder={tr('What it is about, for whom, its style…')} onChange={(e) => setOwn(e.target.value)} /></label>
        {shown && <div className="ai-of-edition"><div className="ai-label">{tr('In this edition')}{editions.length === 1 && <span className="muted">: {nameOf(shown)}</span>}</div>
          {editions.length > 1 && <div className="ai-chips" role="group" aria-label={tr('Edition')}>{editions.map((e) => <button key={e.id} type="button" className={'ai-chip' + (e.id === at ? ' on' : '')} aria-pressed={e.id === at}
            title={`${e.title}, ${e.languageLabel}${texts[e.id]?.trim() ? '' : tr(': no prompt yet')}`} onClick={() => setAt(e.id)}>{nameOf(e)}{texts[e.id]?.trim() && <span className="ai-written" role="img" aria-label={tr('has a prompt')} />}</button>)}</div>}
          <textarea rows={4} value={texts[at] ?? ''} maxLength={15000} aria-label={tr('In the edition {0}', nameOf(shown))} placeholder={tr('Its language and readers, words to use or avoid, how close to stay to the original…')} onChange={(e) => setTexts({ ...texts, [at]: e.target.value })} /></div>}
        <p className="muted small">{tr('Every assistant reads them in this order, before its own prompt; of the editions, only the one it works in. Only you see them.')}</p>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end"><button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" {...needsOnline(online)}>{tr('Save')}</button></div>
      </form>
    </Dialog>);
}

/** "Quill" becomes "Quill (2)", or the next number that is free. */
function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ \(\d+\)$/, '').slice(0, 54).trim(), have = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 2; ; n++) if (!have.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}

const copyOf = (a: Pick<AssistantView, 'nickname' | 'colour' | 'prompt'> & { model: { id: string } | null }, all: AssistantView[]) => ({ nickname: copyName(a.nickname, all.map((x) => x.nickname)), colour: a.colour, modelId: a.model?.id ?? '', prompt: a.prompt ?? '' });

function RemoveAssistant({ assistant, onClose, onRemoved, onError }: { assistant: AssistantView; onClose: () => void; onRemoved: (v: Overview) => void; onError: (text: string) => void }) {
  return <Confirm title={tr('Remove assistant')} danger confirmLabel={tr('Remove')} message={tr("Remove {0}? Everyone's private chats with it are deleted. What it cost stays recorded.", assistant.nickname)}
    onConfirm={async () => { try { onRemoved(await api('DELETE', `/api/assistants/${assistant.id}`)); } catch (e) { onError(errorText(e)); } }} onClose={onClose} />;
}

function AssistantDialog({ projectId, view, assistant, naming, onClose, onSaved, onCopied }: {
  projectId: string; view: Overview; assistant: AssistantView | null; /** A copy just made: its name is what one changes first. */ naming: boolean;
  onClose: () => void; onSaved: (v: Overview) => void; onCopied: (v: Overview) => void;
}) {
  const nameInput = useRef<HTMLInputElement>(null), online = useOnline();
  useEffect(() => { const el = nameInput.current; if (naming && el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, [naming]);
  const models = view.models ?? [];
  const [nickname, setNickname] = useState(assistant?.nickname ?? '');
  const [colour, setColour] = useState(assistant?.colour ?? nextColour(['#000000', '#FFFFFF', ...view.assistants.map((a) => a.colour)]));
  const [modelId, setModelId] = useState(assistant ? assistant.model?.id ?? '' : models[0]?.id ?? '');
  const [prompt, setPrompt] = useState(assistant?.prompt ?? '');
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const known = models.some((m) => m.id === modelId);
  const save = async () => {
    const body = { nickname: nickname.trim(), colour, modelId, prompt };
    try { onSaved(assistant ? await api('PATCH', `/api/assistants/${assistant.id}`, body) : await api('POST', `/api/projects/${projectId}/assistants`, body)); } catch (e) { setError(errorText(e)); }
  };
  // The copy gets what the dialog shows, and the original stays as it was saved.
  const duplicate = async () => {
    const body = copyOf({ nickname: assistant!.nickname, colour, model: modelId ? { id: modelId } : null, prompt }, view.assistants);
    try { onCopied(await api('POST', `/api/projects/${projectId}/assistants`, body)); } catch (e) { setError(errorText(e)); }
  };
  return (
    <Dialog title={assistant ? assistant.nickname : tr('New assistant')} wide onClose={onClose}>
      <form className="ai-form ai-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="rate-fields">
          <label>{tr('Nickname')}<input ref={nameInput} autoFocus={!assistant} required maxLength={60} value={nickname} onChange={(e) => setNickname(e.target.value)} /></label>
          <label>{tr('Model')}<select required value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {!known && <option value={modelId}>{assistant?.model ? tr('{0} (not available)', assistant.model.name) : tr('Choose…')}</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name} · {llmProviderName(m.provider)}</option>)}</select></label>
        </div>
        <div className="ai-edit-body">
        <div><div className="ai-label">{tr('Colour')}</div><ColourPicker value={colour} onChange={setColour} /></div>
        <label>{tr('Its prompt')}<textarea rows={6} maxLength={15000} value={prompt} placeholder={tr('Who it is and what it is good for. For example: a strict line editor who prefers the smallest change.')} onChange={(e) => setPrompt(e.target.value)} /></label>
        </div>
        <Message text={error} onClose={() => setError('')} />
        <div className="row end">{assistant && <div className="row ai-remove"><button type="button" className="danger solid" {...needsOnline(online)} onClick={() => setRemoving(true)}>{tr('Remove')}</button><button type="button" {...needsOnline(online, !modelId)} onClick={() => void duplicate()}>{tr('Duplicate')}</button></div>}
          <button type="button" onClick={onClose}>{tr('Cancel')}</button><button className="primary" {...needsOnline(online, !nickname.trim() || !modelId)}>{tr('Save')}</button></div>
      </form>
      {removing && <RemoveAssistant assistant={assistant!} onClose={() => setRemoving(false)} onRemoved={onSaved} onError={setError} />}
    </Dialog>);
}

// ---- the private chat ------------------------------------------------------------------------------

interface ChatData { messages: MessageView[]; threads: ThreadLink[]; refs: Refs; answerId?: string; /** What the assistant reads here; null until chosen. */ reads?: Choice | null }

function Chat({ assistant, models, projectId, story, onBack, onOpenPart }: { assistant: AssistantView; models: ModelView[]; projectId: string; story: Story; onBack: () => void; onOpenPart: OpenPart }) {
  const [data, setData] = useState<ChatData | null>(() => keptOf<ChatData>(chatKey(assistant.id, projectId)));
  const [error, setError] = useState('');
  const [text, setText] = useLocalState(`rs.aiDraft.${assistant.id}`, '');
  const [withCue, setWithCue] = useLocalState('rs.aiCue', true);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  // What is on its way to the server: it shows at once, with a loading balloon.
  const [sending, setSending] = useState('');
  const [picked, setPicked] = useState<string[] | null>(null);
  const online = useOnline(), mobile = useIsMobile(), ai = useAi(), tail = useTail();
  const own = data?.reads ?? null, { context, cueId, control } = useReads(story, !!own);
  const [settings, setSettings] = useState<Choice | null>(null), first = useFirstReads(story);
  const contextKey = JSON.stringify(context ?? null);
  const url = `/api/assistants/${assistant.id}/chat`;
  const edition = () => ({ edition: new URLSearchParams(editionParam(projectId)).get('edition') ?? undefined });
  const load = useCallback(async () => { if (!isOnline()) return; try { setData(await api<ChatData>('GET', url + editionParam(projectId))); } catch (e) { if (isOnline()) setError(errorText(e)); } }, [url, projectId]);
  useEffect(() => { if (online) { setError(''); void load(); } }, [load, online]);
  useEffect(() => { if (data) keep(chatKey(assistant.id, projectId), data); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const t = window.setTimeout(() => { void api<Estimate>('POST', `${url}/estimate`, { text: text.slice(0, 30000), context, focusCueId: withCue && cueId ? cueId : undefined, ...edition() }).then((e) => { if (!gone) setEstimate(e); }, () => { if (!gone) setEstimate(null); }); }, 700);
    return () => { gone = true; window.clearTimeout(t); };
  }, [text, contextKey, count, !!writing, online, !!data, own]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => { tail.follow(); }, [data, sending]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<ChatData>) => { try { tail.stick(); const next = await fn(); setData((d) => ({ ...next, reads: d?.reads, threads: next.threads.length ? next.threads : d?.threads ?? [] })); return true; } catch (e) { setError(errorText(e)); return false; } };
  /** Shown at once, and back when it could not be saved. */
  const praise = (id: string, on: boolean) => { const put = (v: boolean) => setData((d) => d && { ...d, messages: d.messages.map((x) => (x.id === id ? { ...x, wellDone: v && { by: null } } : x)) }); put(on); void api('POST', `/api/ai-messages/${id}/well-done`, { on }).catch((e) => { put(!on); setError(errorText(e)); }); };
  const send = async () => {
    const t = text.trim();
    if (!t || sending || writing || !online || assistant.problem) return;
    tail.stick(); setSending(t);
    if (await act(() => api('POST', url, { text: t, context, focusCueId: withCue && cueId ? cueId : undefined, ...edition() }))) setText('');
    setSending('');
  };
  const costs = useCosts(), spent = costs && spentOn(data?.messages ?? []), number = ownNumbers(data?.messages ?? []);
  const items = [...(data?.messages ?? []).map((m) => ({ ...m, event: false as const })), ...(data?.threads ?? []).map((t) => ({ ...t, event: true as const }))].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="ai-chat" style={{ '--c': assistant.colour } as CSSProperties}>
      <header>
        <button type="button" className="linklike" aria-label={tr('Back to the assistants')} onClick={onBack}>←</button>
        <Dot colour={assistant.colour} /><div className="ai-row-name"><b style={{ color: assistant.colour }}>{assistant.nickname}</b><span className="muted small">{assistant.model?.name ?? tr('No model')}{' '}{tr('· only you read this chat')}</span></div>
        {spent && <span className="muted small ai-num" title={tr('What this chat cost so far')}>{spent}</span>}
        <MenuButton className="more show" title={tr('Chat')} items={[{ label: tr('Chat settings'), disabled: !data || !online, onClick: () => setSettings(own ?? first()) }, { label: tr('New topic'), hint: tr('stops reading what is above'), disabled: !online || !!writing || !data?.messages.length || data.messages.at(-1)!.kind === 'topic', onClick: () => void act(() => api('POST', `${url}/topic`, {})) }, { label: tr('New thread from messages…'), disabled: !online || !data?.messages.some((m) => m.kind !== 'topic'), onClick: () => setPicked([]) }]}>⋯</MenuButton>
      </header>
      <OfflineNote />
      <div className="ai-talk" ref={tail.box} onScroll={tail.onScroll}>
        {data && !data.messages.length && !sending && <p className="muted small ai-hint">{tr('Ask {0} anything about the project. Nothing in it can be changed from here: for that, take a suggestion or messages to a thread.', assistant.nickname)}</p>}
        {items.map((m) => {
          if (m.event) return <ThreadEvent key={m.id} what={tr('Thread')} thread={m} />;
          if (m.kind === 'topic') return <div key={m.id} className="ai-topic">{tr('New topic: {0} no longer reads what is above', assistant.nickname)}</div>;
          const stop = () => void api('POST', `/api/ai-messages/${m.id}/stop`, {}).catch((e) => setError(errorText(e)));
          if (silent(m)) return <Loading key={`${m.id}:loading`} name={assistant.nickname} colour={assistant.colour} onStop={picked || !online ? undefined : stop} />;
          const chosen = picked?.includes(m.id);
          const heart = !picked && canPraise(m) && <Heart m={m} onPraise={(on) => praise(m.id, on)} />;
          return (
            <article key={m.id} data-message-id={m.id} className={`ai-msg ${m.kind}${m.kind === 'user' ? ' mine' : ''}${chosen ? ' chosen' : ''}`} aria-busy={pending(m)} onClick={picked && !pending(m) ? () => setPicked(chosen ? picked.filter((x) => x !== m.id) : [...picked, m.id]) : undefined}>
              {picked && <div className="ai-by small"><input type="checkbox" checked={!!chosen} disabled={pending(m)} readOnly aria-label={tr('Take this message along')} /></div>}
              {(m.text || (!picked && m.suggestions.length > 0)) && <div className={'ai-bubble' + (heart && !m.suggestions.length ? ' hearted' : '')}>{m.text && (m.kind === 'user' ? <div className="ai-text said">{m.text}</div> : <AnswerText m={m} refs={data!.refs} onOpenPart={onOpenPart} />)}
              {!picked && <Suggestions heart={heart} m={m} number={number} refs={data!.refs} onOpenPart={onOpenPart} onTake={(no) => { const n = no === undefined ? m.suggestions.filter((s) => s.state === 'open').length : 1; ai.start({ suggestion: { messageId: m.id, no }, assistantIds: [assistant.id], about: (n === 1 ? tr('{0} suggestion of your private chat; the rest stays private', n) : tr('{0} suggestions of your private chat; the rest stays private', n)) }); }} />}
              {!picked && !m.suggestions.length && heart}</div>}
              {m.kind === 'assistant' && !picked && <Foot m={m} name={assistant.nickname} onStop={stop} onRetry={writing ? undefined : () => void act(() => api('POST', `/api/ai-messages/${m.id}/retry`, {}))} />}
            </article>);
        })}
        {sending && <><article className="ai-msg user mine"><div className="ai-bubble"><div className="ai-text said">{sending}</div></div></article><Loading name={assistant.nickname} colour={assistant.colour} /></>}
      </div>
      {picked ? <PickedBar n={picked.length} onCancel={() => setPicked(null)} onStart={() => { const ids = data!.messages.filter((m) => picked.includes(m.id)).map((m) => m.id); setPicked(null); ai.start({ messageIds: ids, assistantIds: [assistant.id], about: (ids.length === 1 ? tr('{0} message of your private chat; the rest stays private', ids.length) : tr('{0} messages of your private chat; the rest stays private', ids.length)) }); }} /> : (
      <form className="ai-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Message text={error} onClose={() => setError('')} />
        {assistant.problem ? <p className="ai-problem small">{trd(assistant.problem)}</p> : estimate?.tooLong ? <p className="ai-problem small">{tr('Too much to read for this model: choose less.')}</p> : null}
        <textarea rows={3} maxLength={30000} value={sending ? '' : text} readOnly={!!sending} aria-label={tr('Message to {0}', assistant.nickname)} placeholder={tr('Message to {0}', assistant.nickname)} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <div className="ai-bar">
        <div className="ai-options small">
          {control}
          <label title={tr('Tells the assistant which cue you are at')}><input type="checkbox" checked={withCue} onChange={(e) => setWithCue(e.target.checked)} /> <span className="ai-cue-word">{trx('<0>Current </0>cue', <span />)}</span></label>
        </div>
        <div className="ai-send">
          <EstimateCoin each={estimate ? [estimate] : []} />
          <button className="primary" {...needsOnline(online, !text.trim() || !!sending || !!writing || !!assistant.problem)}>{tr('Send')}</button>
        </div>
        </div>
      </form>)}
      {settings && <Dialog title={tr('Chat settings')} wide onClose={() => setSettings(null)}>
        <form className="ai-form ai-edit" onSubmit={(e) => { e.preventDefault(); void api<{ reads: Choice }>('PATCH', url, { reads: settings }).then((r) => { setData((d) => d && { ...d, reads: r.reads }); setSettings(null); }, (x) => setError(errorText(x))); }}>
          <div className="ai-edit-body"><ContextPicker projectId={projectId} value={settings} onChange={setSettings} prices={pricesOf(models, [assistant])} own={0} /></div>
          <div className="row end"><button type="button" onClick={() => setSettings(null)}>{tr('Cancel')}</button><button className="primary" {...needsOnline(online)}>{tr('Save')}</button></div></form></Dialog>}
    </div>);
}
