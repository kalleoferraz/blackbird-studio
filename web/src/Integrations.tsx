// The script's Integrations dialog: one tab each for ElevenLabs, the AI providers and GitHub snapshots. The accounts are the ones
// of the project's owner, who alone sets them (decision log 2026-12-25); from the account menu, the signed-in person's own; the speech model and output format are the media project's.
import { numberLocale, tr, trd } from './i18n.ts';
import { Spinner } from './Spinner.tsx';
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { api } from './api.ts';
import { ago, formatDateTime } from './format.ts';
import { Dialog, errorText, Message, PasswordInput } from './ui.tsx';
import { refreshVoiceStatus } from './voiceStatus.ts';
import { VOICE_PRICED, VOICE_PRICES_FROM, type VoicePrices as Prices } from '../../src/shared/voice-cost.ts';
import type { OutputFormat } from '../../src/shared/voice.ts';
import type { ProviderView } from '../../src/llm/settings.ts';
import { LLM_PROVIDERS, formatMoney, formatRate, type Credit } from '../../src/shared/llm.ts';
import { filledIds, type IntegrationId, type KeyCheck, type KeyValues } from '../../src/shared/key-file.ts';
import { KeyFileButtons, nameOf } from './KeyFile.tsx';

interface Info {
  /** Only with a project: whose accounts it works with. */
  owner?: { name: string; me: boolean };
  /** Only with a project. */
  github?: {
    configured: boolean; reason?: string; repo?: string; branch?: string | null; folder: string | null; folderUrl?: string | null;
    head?: { branch: string; sha: string; date: string | null; message: string; url: string } | null; headError?: string;
    lastSnapshot: { sha: string; revision: number; label: string | null; at: string; by: string | null; url?: string } | null;
    dirtySince: string | null; revision: number; lastEditedAt: string | null;
  };
  ai?: { id: string; name: string; ready: boolean; models: string[] }[];
  elevenlabs: {
    configured: boolean; reason?: string; planError?: string;
    plan?: { tier: string; status: string; characterCount: number; characterLimit: number; nextResetUnix: number | null; voiceLimit: number; voiceSlotsUsed: number; professionalVoiceLimit: number | null; canClone: boolean } | null;
  };
}

const short = (sha: string) => sha.slice(0, 7);
const Row = ({ k, children }: { k: string; children: ReactNode }) => <><dt>{k}</dt><dd>{children}</dd></>;
const Link = ({ href, children }: { href?: string | null; children: ReactNode }) => (href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>);

/** A quota as a bar: used of limit, turning orange from 80% and red when full. */
function Quota({ label, used, limit, unit = '' }: { label: string; used: number; limit: number; unit?: string }) {
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  const n = (v: number) => v.toLocaleString(numberLocale());
  return (
    <div className="quota">
      <div className="quota-head"><span>{label}</span><span className="muted small">{tr('{0} of {1}{2} · {3} left', n(used), n(limit), unit, n(Math.max(0, limit - used)))}</span></div>
      <div className="quota-bar" role="progressbar" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-label={label}>
        <div className={'quota-fill' + (share >= 1 ? ' full' : share >= 0.8 ? ' high' : '')} style={{ width: `${share * 100}%` }} />
      </div>
    </div>);
}

const TABS = [{ id: 'elevenlabs', label: tr('ElevenLabs') }, { id: 'ai', label: tr('AI providers') }, { id: 'github', label: tr('GitHub snapshots') }] as const;

type Tab = (typeof TABS)[number]['id'];
const tabOf = (id: IntegrationId): Tab => (id === 'elevenlabs' || id === 'github' ? id : 'ai');

/** Each account's form puts its way of saving here, so that all fields filled from a key file are saved with one button. */
type Saves = MutableRefObject<Map<IntegrationId, () => Promise<boolean>>>;
interface FormProps { project: boolean; fill: KeyValues | null; saves: Saves }

/** Opened from a script, with that project's settings and snapshots; from the account menu, with the person's accounts only; after sign-in by itself (`check`), when a saved key does not work or none is saved. */
export function IntegrationsDialog({ projectId, check, onClose }: { projectId?: string; check?: KeyCheck; onClose: () => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<KeyCheck | null>(check ?? null);
  const [tab, setTab] = useState<Tab>(check?.problems[0] ? tabOf(check.problems[0].id) : 'elevenlabs');
  const [refreshed, setRefreshed] = useState(0);
  const [fill, setFill] = useState<KeyValues | null>(null);
  const saves: Saves = useRef(new Map());
  // What was wrong with an account is no longer known once it is saved anew.
  const saved = (id: IntegrationId) => setFound((f) => (f && !f.none && f.problems.some((p) => p.id !== id) ? { ...f, problems: f.problems.filter((p) => p.id !== id) } : null));
  const saveFilled = async () => {
    if (!fill) return;
    setBusy(true);
    for (const id of filledIds(fill)) if (!(await saves.current.get(id)?.())) { setTab(tabOf(id)); setBusy(false); return; } // its form says why
    setFill(null);
    try { const c = await api<KeyCheck>('GET', '/api/me/integrations/check'); if (c.problems.length) { setFound(c); setTab(tabOf(c.problems[0]!.id)); } } catch { /* the keys are saved all the same */ }
    setBusy(false);
  };
  const load = async () => { setBusy(true); setError(''); try { setInfo(await api<Info>('GET', projectId ? `/api/projects/${projectId}/integrations` : '/api/me/integrations/plan')); } catch (e) { setError(errorText(e)); } setBusy(false); };
  useEffect(() => { void load(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const g = info?.github, e = info?.elevenlabs;
  // Accounts are set by the project's owner; the others see how they stand.
  const mine = !projectId || !!info?.owner?.me, whose = info?.owner && !info.owner.me ? info.owner.name : null;
  const changes = g?.dirtySince ? Math.max(1, g.revision - (g.lastSnapshot?.revision ?? 0)) : 0;
  return (
    <Dialog title={tr('Integrations')} wide onClose={onClose}>
      {!info && !error && <Spinner />}
      <Message text={error} onClose={() => { if (info) setError(''); else onClose(); }} />
      {found && (found.none || found.problems.length > 0) && <div className="integ-notice" role="alert">
        {found.none ? <p>{tr('No key is saved yet. The projects you own need yours for voices, AI assistants and snapshots. Enter them here, or import a key file.')}</p>
          : <><p>{found.problems.length === 1 ? tr('A saved key does not work:') : tr('Some saved keys do not work:')}</p><ul>{found.problems.map((p) => <li key={p.id}><button type="button" onClick={() => setTab(tabOf(p.id))}>{p.name}</button>: {trd(p.message)}</li>)}</ul></>}
      </div>}
      <div className="tabs integ-tabs" role="tablist">
        {TABS.map((t) => <button key={t.id} type="button" role="tab" id={`integ-tab-${t.id}`} aria-controls={`integ-${t.id}`} aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      {/* Both tabs stay in the page, so that what was typed in one is still there after a look at the other. */}
      <div className="integrations" role="tabpanel" id="integ-elevenlabs" aria-labelledby="integ-tab-elevenlabs" hidden={tab !== 'elevenlabs'}>
        <section className="integ-panel">
          <h3>{whose ? tr('Account') : tr('Your account')}</h3>
          {mine && <VoiceAccount project={!!projectId} fill={fill} saves={saves} onSaved={() => { saved('elevenlabs'); refreshVoiceStatus(); void load(); }} />}
          {whose && e && <OwnerAccount name={whose} what={tr('ElevenLabs account')} ok={e.configured} />}
        </section>
        <section className="integ-panel">
          <h3>{tr('Plan')}</h3>
          {info && e && <>
            {!e.configured ? <p className="muted small">{whose ? tr('The plan and what is left of it show here once {0} has saved an API key.', whose) : tr('Your plan and what is left of it show here once your API key is saved.')}</p> : <>
              <dl className="integ-list">
                <Row k={tr('Plan')}>{e.plan ? `${e.plan.tier || '—'}${e.plan.status ? ` · ${e.plan.status}` : ''}` : '—'}</Row>
                {e.plan && <Row k={tr('Quota resets')}>{e.plan.nextResetUnix ? formatDateTime(e.plan.nextResetUnix * 1000) : '—'}</Row>}
                {e.plan && <Row k={tr('Voice cloning')}>{e.plan.canClone ? tr('allowed') : tr('not in this plan')}</Row>}
              </dl>
              {e.plan && <>
                <Quota label={tr('Credits')} used={e.plan.characterCount} limit={e.plan.characterLimit} />
                <Quota label={tr('Voice slots')} used={e.plan.voiceSlotsUsed} limit={e.plan.voiceLimit} />
              </>}
              <p className="small"><Link href="https://elevenlabs.io/app/subscription">{tr('Billing page')}</Link></p>
              {e.planError && <p className="error small">{e.planError}</p>}
            </>}
          </>}
          {projectId && <ProjectVoiceSettings projectId={projectId} onSaved={() => void load()} />}
        </section>
        {mine && e?.configured && <VoicePrices project={!!projectId} />}
      </div>
      <div className="integrations one" role="tabpanel" id="integ-ai" aria-labelledby="integ-tab-ai" hidden={tab !== 'ai'}>
        {mine ? <AiProviders project={!!projectId} fill={fill} saves={saves} refreshed={refreshed} onSaved={saved} /> : info && (
          <section className="integ-panel">
            <h3>{tr('AI providers')}</h3>
            <p>{info.ai?.some((p) => p.ready) ? tr('This project works with the AI accounts of {0}, its owner.', whose) : tr('{0}, the owner of this project, has not set up an AI provider yet.', whose)}</p>
            {info.ai?.some((p) => p.ready) && <dl className="integ-list">{info.ai.filter((p) => p.ready).map((p) => <Row key={p.id} k={p.name}>{p.models.join(', ') || <span className="muted">{tr('no model available')}</span>}</Row>)}</dl>}
            <p className="muted small">{tr('You need none of your own here. Yours, set in the account menu, serve the projects you own.')}</p>
          </section>)}
      </div>
      <div className={'integrations' + (projectId ? '' : ' one')} role="tabpanel" id="integ-github" aria-labelledby="integ-tab-github" hidden={tab !== 'github'}>
        <section className="integ-panel">
          <h3>{whose ? tr('Repository') : tr('Your repository')}</h3>
          {mine && <SnapshotAccount project={!!projectId} fill={fill} saves={saves} onSaved={() => { saved('github'); void load(); }} />}
          {whose && g && <OwnerAccount name={whose} what={tr('GitHub repository')} ok={g.configured} />}
        </section>
        {projectId && <section className="integ-panel">
          <h3>{tr('This project')}</h3>
          {info && g && <>
            {!g.configured ? <p className="muted small">{tr("The project's folder and last snapshot show here once {0} saved a repository and a token.", whose ? tr('{0} has', whose) : tr('you have'))}</p> : (
              <dl className="integ-list">
                <Row k={tr('Repository')}><Link href={`https://github.com/${g.repo}`}>{g.repo}</Link></Row>
                <Row k={tr('Branch')}>{g.head?.branch ?? g.branch ?? tr('default')}</Row>
                <Row k={tr('Project folder')}>{g.folder ? <Link href={g.folderUrl}>{g.folder}</Link> : <span className="muted">{tr('set at the first snapshot')}</span>}</Row>
                <Row k={tr('Last snapshot')}>{g.lastSnapshot
                  ? <><Link href={g.lastSnapshot.url}><code>{short(g.lastSnapshot.sha)}</code></Link> {ago(g.lastSnapshot.at)}{g.lastSnapshot.by ? ` ${tr('by {0}', g.lastSnapshot.by)}` : ''}{g.lastSnapshot.label ? <div className="muted small">{g.lastSnapshot.label}</div> : null}</>
                  : <span className="muted">{tr('none yet')}</span>}</Row>
                <Row k={tr('Branch head')}>{g.head
                  ? <><Link href={g.head.url}><code>{short(g.head.sha)}</code></Link> {g.head.date ? ago(g.head.date) : ''}<div className="muted small">{g.head.message}{g.lastSnapshot && g.head.sha !== g.lastSnapshot.sha ? ` ${tr("(a later commit, possibly another project's)")}` : ''}</div></>
                  : <span className="error small">{trd(g.headError ?? '') || tr('unknown')}</span>}</Row>
                <Row k={tr('Not in a snapshot')}>{g.dirtySince ? <span className="dirty">{(changes === 1 ? tr('{0} saved change, the first {1}', changes, ago(g.dirtySince)) : tr('{0} saved changes, the first {1}', changes, ago(g.dirtySince)))}</span> : <span className="muted">{tr('no changes')}</span>}</Row>
                <Row k={tr('Since last snapshot')}>{g.lastSnapshot ? ago(g.lastSnapshot.at) : '—'}</Row>
              </dl>)}
          </>}
        </section>}
      </div>
      {fill && <div className="integ-filled" role="status"><span className="grow">{tr('Filled in from the file, not saved yet: {0}.', filledIds(fill).map(nameOf).join(', ') || tr('nothing, the file is empty'))}</span>
        <button type="button" className="primary" disabled={busy || !filledIds(fill).length} onClick={() => void saveFilled()}>{tr('Save all')}</button></div>}
      <div className="row end integ-foot">{mine && <><KeyFileButtons onFill={setFill} /><span className="grow" /></>}<button type="button" disabled={busy} onClick={() => { setRefreshed((n) => n + 1); void load(); }}>{tr('Refresh')}</button><button type="button" className="primary" onClick={onClose}>{tr('Close')}</button></div>
    </Dialog>);
}

/** What a member who is not the owner sees in place of the account's form. */
function OwnerAccount({ name, what, ok }: { name: string; what: string; ok: boolean }) {
  return <>
    <p>{what === 'ElevenLabs account' ? ok ? tr('This project works with the ElevenLabs account of {0}, its owner.', name) : tr('{0}, the owner of this project, has not set up an ElevenLabs account yet.', name)
      : ok ? tr('This project works with the GitHub repository of {0}, its owner.', name) : tr('{0}, the owner of this project, has not set up a GitHub repository yet.', name)}</p>
    <p className="muted small">{tr('You need none of your own here. Yours, set in the account menu, serves the projects you own.')}</p>
  </>;
}

interface AccountNote { ok: boolean; text: string; /** A test that passed stands out in green. */ tested?: boolean }

/** Runs a form's requests one at a time and keeps its last answer. */
function useAccountForm() {
  const [note, setNote] = useState<AccountNote | null>(null);
  const [busy, setBusy] = useState(false);
  /** Answers whether it went well. */
  const run = async (fn: () => Promise<AccountNote | void>): Promise<boolean> => {
    setBusy(true); setNote(null);
    let ok = true;
    try { setNote((await fn()) ?? null); } catch (e) { ok = false; setNote({ ok, text: errorText(e) }); }
    setBusy(false);
    return ok;
  };
  const shown = <>
    {note?.ok && <p className={note.tested ? 'test-passed' : 'muted small'} role="status">{note.text}</p>}
    <Message text={note && !note.ok ? note.text : ''} onClose={() => setNote(null)} />
  </>;
  return { busy, run, shown };
}

interface VoiceAccountInfo { apiUrl: string | null; keySet: boolean; keyUnreadable: boolean; canStoreKey: boolean; defaults: { apiUrl: string } }

/** The person's own ElevenLabs account: API URL (without a version) and key. */
function VoiceAccount({ project, fill, saves, onSaved }: FormProps & { onSaved: () => void }) {
  const [cfg, setCfg] = useState<VoiceAccountInfo | null>(null);
  const [apiUrl, setApiUrl] = useState('');
  const [key, setKey] = useState('');
  const { busy, run, shown } = useAccountForm();
  const show = (c: VoiceAccountInfo) => { setCfg(c); setApiUrl(c.apiUrl ?? ''); setKey(''); };
  const put = async (body: object, text: string) => { show(await api<VoiceAccountInfo>('PUT', '/api/me/integrations/voices', body)); onSaved(); return { ok: true, text }; };
  useEffect(() => { void run(async () => show(await api<VoiceAccountInfo>('GET', '/api/me/integrations/voices'))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => run(() => put({ apiUrl, ...(key ? { key } : {}) }, tr('Saved.')));
  useEffect(() => { saves.current.set('elevenlabs', save); });
  useEffect(() => { const v = fill?.elevenlabs; if (v) { setApiUrl(v.apiUrl ?? ''); setKey(v.key ?? ''); } }, [fill]);
  return (
    <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="muted small">{tr('Used, and charged, for all audio generated in {0}, by any member.', project ? tr('this project and every other you own') : tr('the projects you own'))}</p>
      <label>{tr('API key')}<PasswordInput placeholder={cfg?.keySet ? tr('•••••••• saved (type to replace)') : tr('Paste an ElevenLabs API key')} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" />
        <span className="muted small">{tr('Stored encrypted and never shown again.')}</span></label>
      <label>{tr('API URL (optional)')}<input placeholder={cfg?.defaults.apiUrl ?? tr('https://api.elevenlabs.io')} value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} autoComplete="off" />
        <span className="muted small">{tr('Only for a regional ElevenLabs address, without a version.')}</span></label>
      {cfg?.keyUnreadable && <p className="error small">{tr('The saved key can no longer be read: enter it again.')}</p>}
      {cfg && !cfg.canStoreKey && <p className="error small">{tr('A key cannot be stored: SESSION_SECRET is missing on this server.')}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !cfg}>{tr('Save')}</button>
        <button type="button" disabled={busy || !cfg} onClick={() => void run(() => api<{ ok: boolean; message: string }>('POST', '/api/me/integrations/voices/test', { apiUrl: apiUrl || undefined, ...(key ? { key } : {}) }).then((r) => ({ ok: r.ok, text: trd(r.message), tested: true })))}>{tr('Test key')}</button>
        {(cfg?.keySet || cfg?.keyUnreadable) && <button type="button" className="danger solid" disabled={busy} onClick={() => void run(() => put({ clearKey: true }, tr('The saved key was removed.')))}>{tr('Remove key')}</button>}
      </div>
      {shown}
    </form>);
}

/** What ElevenLabs charges, for the estimates beside the Generate buttons. */
function VoicePrices({ project }: { project: boolean }) {
  const [typed, setTyped] = useState<Record<string, string> | null>(null);
  const { busy, run, shown } = useAccountForm();
  const show = (r: { prices: Prices }) => setTyped(Object.fromEntries(VOICE_PRICED.map((p) => [p.key, p.key in r.prices ? String(r.prices[p.key]) : ''])));
  const save = async () => { show(await api('PUT', '/api/me/integrations/voices/prices', { prices: Object.fromEntries(VOICE_PRICED.map((p) => [p.key, Number(typed![p.key])])) })); return { ok: true, text: tr('Saved.') }; };
  useEffect(() => { void run(async () => show(await api('GET', '/api/me/integrations/voices/prices'))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const wrong = !typed || VOICE_PRICED.some((p) => !(typed[p.key]?.trim() && Number(typed[p.key]) >= 0));
  const group = (unit: string, title: string) => (
    <div><h4>{title}</h4>{VOICE_PRICED.filter((p) => p.unit === unit).map((p) => (
      <label key={p.key}><span>{trd(p.name)}</span><span className="muted">$</span>
        <input type="number" min={0} step="any" inputMode="decimal" value={typed?.[p.key] ?? ''} disabled={busy || !typed} onChange={(e) => setTyped({ ...typed, [p.key]: e.target.value })} /></label>))}</div>);
  return (
    <section className="integ-panel voice-prices">
      <h3>{tr('Prices for the estimates')}</h3>
      <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        <p className="muted small">{tr('In US dollars, shown by the coin beside each Generate button in {0}. Look them up at', project ? tr('this project and every other you own') : tr('the projects you own'))}{' '}<Link href={VOICE_PRICES_FROM}>{tr("ElevenLabs' API prices")}</Link>{tr('. Credits are not set here: they are measured on the takes already made.')}</p>
        <div className="voice-price-groups">{group('1,000 characters', tr('Speech, per 1,000 characters'))}{group('minute', tr('Per minute'))}</div>
        <div className="row"><button className="primary" disabled={busy || wrong}>{tr('Save')}</button></div>
        {shown}
      </form>
    </section>);
}

interface AiInfo { providers: ProviderView[]; canStoreKey: boolean }

/** The person's own AI providers: a key each, and which of the admin's models their projects may use. */
function AiProviders({ project, fill, saves, refreshed, onSaved }: FormProps & { refreshed: number; onSaved: (id: IntegrationId) => void }) {
  const [info, setInfo] = useState<AiInfo | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api<AiInfo>('GET', '/api/me/integrations/ai').then(setInfo).catch((e) => setError(errorText(e))); }, []);
  // What is left to spend, asked again when a key changes and by Refresh.
  const [credits, setCredits] = useState<Credits | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    let on = true;
    setCredits(null);
    void api<{ credits: Credits }>('GET', '/api/me/integrations/ai/credits').then((r) => { if (on) setCredits(r.credits); }).catch((e) => { if (on) setCredits({ openrouter: { error: errorText(e) } }); });
    return () => { on = false; };
  }, [refreshed, changes]);
  // A provider that only the key file knows shows too, so that its key has a field.
  const shown: ProviderView[] = info ? LLM_PROVIDERS.flatMap((p) => info.providers.find((x) => x.id === p.id) ?? (fill?.ai?.[p.id] ? [{ id: p.id, name: p.name, keySet: false, keyUnreadable: false, models: [] }] : [])) : [];
  const choose = async (id: string, on: boolean) => { setError(''); try { setInfo(await api<AiInfo>('PUT', `/api/me/integrations/ai/models/${id}`, { on })); } catch (e) { setError(errorText(e)); } };
  return <>
    <p className="muted small">{tr('The assistants of {0} work with these accounts, which pay for the prompts of every member.', project ? tr('this project and every other you own') : tr('the projects you own'))}</p>
    <Message text={error} onClose={() => setError('')} />
    {info && !info.canStoreKey && <p className="error small">{tr('A key cannot be stored: SESSION_SECRET is missing on this server.')}</p>}
    {shown.map((p) => <AiProvider key={p.id} p={p} fill={fill} saves={saves} credit={credits?.[p.id]} asking={!credits} onInfo={(i) => { setInfo(i); setChanges((n) => n + 1); onSaved(p.id); }} onChoose={choose} />)}
    {info && !shown.length && <p className="muted">{tr('The admin has not added any AI model yet.')}</p>}
  </>;
}

type Credits = Partial<Record<ProviderView['id'], Credit | { error: string }>>;

/** What is left to spend with a saved key. Claude, OpenAI and Gemini tell it to no key, only on their billing pages. */
function CreditLine({ p, credit, asking }: { p: ProviderView; credit?: Credit | { error: string }; asking: boolean }) {
  const page = LLM_PROVIDERS.find((x) => x.id === p.id)?.billing;
  if (p.id !== 'openrouter') return <p className="small ai-credit"><b>{tr('Credits')}</b> <Link href={page}>{tr('See the billing page')}</Link></p>;
  const text = asking ? '…' : !credit ? 'unknown' : 'error' in credit ? credit.error
    : credit.of === 'account' ? tr('{0} left', formatMoney(credit.left ?? 0, 'USD'))
    : credit.left !== null ? tr("{0} left of this key's own limit{1}{2}", formatMoney(credit.left, 'USD'), credit.limit !== null ? ` ${tr('of {0}', formatRate(credit.limit))}` : '', credit.resets ? ` (${trd(credit.resets)})` : '')
    : tr('OpenRouter tells the balance only to a management key, and this key has no limit of its own');
  return <p className="small ai-credit"><b>{tr('Credits')}</b> <span className={credit && 'error' in credit ? 'error' : 'muted'}>{text}</span> · <Link href={page}>{tr('Billing page')}</Link></p>;
}

function AiProvider({ p, fill, saves, credit, asking, onInfo, onChoose }: Omit<FormProps, 'project'> & { p: ProviderView; credit?: Credit | { error: string }; asking: boolean; onInfo: (i: AiInfo) => void; onChoose: (id: string, on: boolean) => Promise<void> }) {
  const [key, setKey] = useState('');
  const { busy, run, shown } = useAccountForm();
  const put = async (body: object, text: string) => { onInfo(await api<AiInfo>('PUT', '/api/me/integrations/ai', { provider: p.id, ...body })); setKey(''); return { ok: true, text }; };
  const save = async () => !key || run(() => put({ key }, tr('Saved.')));
  useEffect(() => { saves.current.set(p.id, save); });
  useEffect(() => { const v = fill?.ai?.[p.id]; if (v) setKey(v); }, [fill]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="integ-panel ai-provider">
      <h3>{p.name}</h3>
      <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {p.keySet && <CreditLine p={p} credit={credit} asking={asking} />}
        <label>{tr('API key')}<PasswordInput placeholder={p.keySet ? tr('•••••••• saved (type to replace)') : LLM_PROVIDERS.find((x) => x.id === p.id)?.keyHint} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="new-password" /></label>
        {p.keyUnreadable && <p className="error small">{tr('The saved key can no longer be read: enter it again.')}</p>}
        <div className="row">
          <button className="primary" disabled={busy || !key}>{tr('Save')}</button>
          <button type="button" disabled={busy || (!key && !p.keySet)} onClick={() => void run(() => api<{ ok: boolean; message: string }>('POST', '/api/me/integrations/ai/test', { provider: p.id, ...(key ? { key } : {}) }).then((r) => ({ ok: r.ok, text: trd(r.message), tested: true })))}>{tr('Test key')}</button>
          {(p.keySet || p.keyUnreadable) && <button type="button" className="danger solid" disabled={busy} onClick={() => void run(() => put({ clearKey: true }, tr('The saved key was removed.')))}>{tr('Remove key')}</button>}
        </div>
        {shown}
      </form>
      <div className="ai-models"><div className="ai-models-head"><h4>{tr('Models')}</h4>{p.models.length > 0 && <span className="muted small">{tr('Prices per million tokens.')}</span>}</div>
        {!p.models.length && <p className="muted small">{tr('The admin offers no model of this provider.')}</p>}
        {p.models.map((m) => <label key={m.id}><input type="checkbox" checked={m.on} onChange={(e) => void onChoose(m.id, e.target.checked)} /><span className="grow">{m.name}</span>
          {m.price && <span className="muted small">{tr('{0} in, {1} out', formatRate(m.price.input, m.price.currency), formatRate(m.price.output, m.price.currency))}</span>}</label>)}</div>
    </section>);
}

interface SnapshotAccountInfo { repo: string | null; branch: string | null; tokenSet: boolean; tokenUnreadable: boolean; canStoreToken: boolean }

/** Where the person's snapshots go: a GitHub repository and a token that can write to it. */
function SnapshotAccount({ project, fill, saves, onSaved }: FormProps & { onSaved: () => void }) {
  const [cfg, setCfg] = useState<SnapshotAccountInfo | null>(null);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const { busy, run, shown } = useAccountForm();
  const show = (c: SnapshotAccountInfo) => { setCfg(c); setRepo(c.repo ?? ''); setBranch(c.branch ?? ''); setToken(''); };
  const put = async (body: object, text: string) => { show(await api<SnapshotAccountInfo>('PUT', '/api/me/integrations/snapshots', body)); onSaved(); return { ok: true, text }; };
  useEffect(() => { void run(async () => show(await api<SnapshotAccountInfo>('GET', '/api/me/integrations/snapshots'))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => run(() => put({ repo, branch, ...(token ? { token } : {}) }, tr('Saved.')));
  useEffect(() => { saves.current.set('github', save); });
  useEffect(() => { const v = fill?.github; if (v) { setRepo(v.repo ?? ''); setBranch(v.branch ?? ''); setToken(v.token ?? ''); } }, [fill]);
  return (
    <form className="settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="muted small">{tr('The snapshots of {0}, saved by any member, are committed to this private repository. They include the assistants, the threads and your own private chats, so anyone who can read the repository can read those.', project ? tr('this project and every other you own') : tr('the projects you own'))}</p>
      <label>{tr('Repository')}<input placeholder={tr('owner/name')} value={repo} onChange={(e) => setRepo(e.target.value)} autoComplete="off" /></label>
      <label>{tr('Branch (optional)')}<input placeholder={tr("the repository's default branch")} value={branch} onChange={(e) => setBranch(e.target.value)} autoComplete="off" /></label>
      <label>{tr('Access token')}<PasswordInput placeholder={cfg?.tokenSet ? tr('•••••••• saved (type to replace)') : tr('Paste a GitHub token')} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" />
        <span className="muted small">{tr('A fine-grained token with access to that repository and Contents: Read and write. Stored encrypted and never shown again.')}</span></label>
      {cfg?.tokenUnreadable && <p className="error small">{tr('The saved token can no longer be read: enter it again.')}</p>}
      {cfg && !cfg.canStoreToken && <p className="error small">{tr('A token cannot be stored: SESSION_SECRET is missing on this server.')}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !cfg}>{tr('Save')}</button>
        <button type="button" disabled={busy || !cfg} onClick={() => void run(() => api<{ ok: boolean; message: string }>('POST', '/api/me/integrations/snapshots/test', { repo, branch, ...(token ? { token } : {}) }).then((r) => ({ ok: r.ok, text: trd(r.message), tested: true })))}>{tr('Test connection')}</button>
        {(cfg?.tokenSet || cfg?.tokenUnreadable) && <button type="button" className="danger solid" disabled={busy} onClick={() => void run(() => put({ clearToken: true }, tr('The saved token was removed.')))}>{tr('Remove token')}</button>}
      </div>
      {shown}
    </form>);
}

interface VoiceSettingsInfo {
  model: string; outputFormat: string; own: { model: string | null; outputFormat: string | null }; canEdit: boolean;
  defaults: { model: string; outputFormat: string }; formats: OutputFormat[]; models: string[];
}

/** This media project's speech model and output format (empty = the default). */
function ProjectVoiceSettings({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  const [v, setV] = useState<VoiceSettingsInfo | null>(null);
  const [model, setModel] = useState('');
  const [format, setFormat] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (r: VoiceSettingsInfo) => { setV(r); setModel(r.own.model ?? ''); setFormat(r.own.outputFormat ?? ''); };
  useEffect(() => { void api<VoiceSettingsInfo>('GET', `/api/projects/${projectId}/voices/settings`).then(show).catch((e) => setNote({ ok: false, text: errorText(e) })); }, [projectId]);
  if (!v) return note ? <Message text={note.text} onClose={() => setNote(null)} /> : null;
  const changed = model.trim() !== (v.own.model ?? '') || format !== (v.own.outputFormat ?? '');
  const save = async () => {
    setBusy(true); setNote(null);
    try {
      await api('PATCH', `/api/projects/${projectId}/voices/settings`, { model: model.trim() || null, outputFormat: format || null });
      show(await api<VoiceSettingsInfo>('GET', `/api/projects/${projectId}/voices/settings`)); setNote({ ok: true, text: tr('Saved.') }); onSaved();
    } catch (e) { setNote({ ok: false, text: errorText(e) }); }
    setBusy(false);
  };
  const groups = (['MP3', 'PCM', 'WAV'] as const).map((g) => ({ g, items: v.formats.filter((f) => f.id.startsWith(g.toLowerCase())) }));
  const label = (id: string) => { const f = v.formats.find((x) => x.id === id); return f ? trd(f.label) : id; };
  return (
    <div className="integ-settings">
      <h4>{tr('This project')}</h4>
      <label>{tr('Speech model')}<input list="project-voice-models" value={model} disabled={!v.canEdit || busy} placeholder={tr('{0} (default)', v.defaults.model)} onChange={(e) => setModel(e.target.value)} autoComplete="off" />
        <datalist id="project-voice-models">{v.models.map((m) => <option key={m} value={m} />)}</datalist></label>
      <label>{tr('Output format')}<select value={format} disabled={!v.canEdit || busy} onChange={(e) => setFormat(e.target.value)}>
        <option value="">{tr('{0} (default)', label(v.defaults.outputFormat))}</option>
        {groups.map(({ g, items }) => <optgroup key={g} label={g}>{items.map((f) => <option key={f.id} value={f.id}>{trd(f.label)}{f.plan ? ` ${tr('({0} plan or higher)', f.plan)}` : ''}</option>)}</optgroup>)}
      </select></label>
      <p className="muted small">{tr('A format the plan does not include is refused by ElevenLabs when audio is generated, and the studio shows why. Music has no WAV output, so WAV is asked for as PCM there.')}</p>
      {v.canEdit && <div className="row end"><button type="button" className="primary" disabled={busy || !changed} onClick={() => void save()}>{tr('Save')}</button></div>}
      {note?.ok && <p className="muted small">{note.text}</p>}
      <Message text={note && !note.ok ? note.text : ''} onClose={() => setNote(null)} />
    </div>);
}
