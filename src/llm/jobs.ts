import { hostname } from 'node:os';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { inTransaction, withDb } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { aiMessage, aiRun, aiThread, aiTrace, assistant, llmModel } from '../db/schema.js';
import { AI_GENERAL_PROMPT } from '../server/assistants.js';
import { resolveEdition } from '../server/editions.js';
import { HttpError } from '../server/http.js';
import { listModels } from '../server/models.js';
import { getUserSetting } from '../settings/settings.js';
import { costsHidden } from '../server/spending.js';
import { chargedUsage, costOf, costParts, shareOut, type CostParts, type LlmProviderId, type Price, type Usage } from '../shared/llm.js';
import type { Suggestion } from '../shared/suggestions.js';
import { costsOf, privatePrompt, saidOf, sharedPrompt } from './shared.js';
import { loadStory, roughTokens, split, tokensOf, turnsOf, type PromptParts, type Story } from './context.js';
import { marksOf } from './marks.js';
import { ANSWER_FORMAT, partialText, readAnswer, type Proposed } from './reply.js';
import { settle } from './suggest.js';
import { llmClient } from './index.js';
import { llmKey } from './settings.js';

/**
 * The prompt queue (Bible, decision log 2026-12-25). A prompt is answered on the server, whether or not anyone is watching:
 * the text is written to its message as it arrives, and the browser asks for it. The state lives in MySQL (`ai_run`); one
 * process claims a run with a conditional UPDATE. A run that a restart cut off is marked `interrupted` and never repeated
 * by itself, because the provider may already have charged it.
 */
const HOST = hostname().slice(0, 40);
const ME = `${HOST}:${process.pid}`;
/** A run whose process has not been heard of for this long is lost. A living one reports every WRITE_MS. */
const STALE_MS = 2 * 60_000;
const WRITE_MS = 700;
const AT_ONCE = 6;
/** The longest answer asked for, hidden reasoning included. */
export const MAX_OUTPUT = 16_000;

interface Log { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }
type Run = typeof aiRun.$inferSelect;
type EndState = 'done' | 'failed' | 'stopped' | 'interrupted';

const active = new Map<string, AbortController>();
const working = new Set<Promise<void>>();
let timer: NodeJS.Timeout | null = null;
const changed = (r: unknown): number => Number((r as [{ affectedRows: number }])[0].affectedRows);

async function claimNext(): Promise<Run | null> {
  return withDb(async (db) => {
    const first = alias(aiRun, 'first');
    for (let i = 0; i < 5; i++) {
      // The lead waits for the others: until no other answer to the same message is waiting or being written.
      const next = (await db.select({ id: aiRun.id }).from(aiRun).where(and(eq(aiRun.state, 'waiting'), or(isNull(aiRun.after), notExists(
        db.select({ x: sql`1` }).from(aiMessage).where(and(eq(aiMessage.promptId, aiRun.after), ne(aiMessage.id, aiRun.messageId), inArray(aiMessage.state, ['waiting', 'running']))))),
        // Of those on one model the first goes ahead; the others follow once its answer has begun, or it has ended.
        or(isNull(aiRun.follows), notExists(db.select({ x: sql`1` }).from(first).where(and(eq(first.id, aiRun.follows), isNull(first.begunAt), inArray(first.state, ['waiting', 'running']))))))).orderBy(asc(aiRun.createdAt)).limit(1))[0];
      if (!next) return null;
      if (changed(await db.update(aiRun).set({ state: 'running', claimedBy: ME, claimedAt: new Date() }).where(and(eq(aiRun.id, next.id), eq(aiRun.state, 'waiting')))) === 1)
        return (await db.select().from(aiRun).where(eq(aiRun.id, next.id)).limit(1))[0]!;
    }
    return null;
  });
}

/** Starts what waits, as far as there is room. Does not wait for the answers. */
export function kickPrompts(log?: Log): void {
  const fill = async (): Promise<void> => {
    while (active.size < AT_ONCE) {
      const run = await claimNext();
      if (!run) return;
      const stop = new AbortController();
      active.set(run.id, stop);
      track(answer(run, stop, log).finally(() => { active.delete(run.id); kickPrompts(log); }));
    }
  };
  track(fill().catch((e) => log?.error({ err: e }, 'Prompt queue error')));
}
function track(p: Promise<void>): void { working.add(p); void p.finally(() => working.delete(p)); }
/** For tests and for closing: resolves when nothing is being answered any more. */
export async function promptsIdle(): Promise<void> { while (working.size) await Promise.all([...working]); }

/** How a model's real input compares with our estimate, from its last answers: 1 when there are none. */
export async function correction(modelId: string | null): Promise<number> {
  if (!modelId) return 1;
  const rows = await withDb((db) => db.select({ rough: aiRun.roughInput, input: aiRun.input, cached: aiRun.cached, write: aiRun.cacheWrite }).from(aiRun)
    .where(and(eq(aiRun.modelId, modelId), eq(aiRun.state, 'done'), eq(aiRun.guessed, false))).orderBy(desc(aiRun.createdAt)).limit(10));
  const rough = rows.reduce((n, r) => n + (r.rough ?? 0), 0), real = rows.reduce((n, r) => n + (r.input ?? 0) + (r.cached ?? 0) + (r.write ?? 0), 0);
  return rough > 0 && real > 0 ? Math.min(3, Math.max(0.3, real / rough)) : 1;
}

/** Everything a run sends, built when it starts: the script as it is then. */
async function prepare(run: Run) {
  return withDb(async (db) => {
    const message = run.messageId && (await db.select().from(aiMessage).where(eq(aiMessage.id, run.messageId)).limit(1))[0];
    const who = run.assistantId && (await db.select().from(assistant).where(eq(assistant.id, run.assistantId)).limit(1))[0];
    if (!message || !who || !run.projectId || !run.payerId) throw new HttpError(410, 'gone', 'The talk or the assistant was removed.');
    const model = (await listModels(db)).find((m) => m.id === run.modelId);
    const { key } = await llmKey(db, run.payerId, run.provider as LlmProviderId);
    if (!model?.price || !key) throw new HttpError(409, 'llm_not_ready', 'The model or its key is no longer available.');
    const story = await loadStory(db, await resolveEdition(db, run.projectId, run.editionId), run.context.hidden);
    const persona = { id: who.id, nickname: who.nickname, prompt: who.prompt }, general = (await getUserSetting(db, run.payerId, AI_GENERAL_PROMPT)) ?? '';
    const thread = (await db.select().from(aiThread).where(eq(aiThread.id, message.threadId)).limit(1))[0]!, promptId = message.promptId!;
    const hideCosts = !!run.userId && await costsHidden(db, run.userId, thread.projectId);
    const parts = thread.kind === 'shared' ? await sharedPrompt(db, story, thread, persona, run.context, { general, promptId, asLead: message.asLead, hideCosts })
      : privatePrompt(story, persona, run.context, (await db.select().from(aiMessage).where(eq(aiMessage.threadId, message.threadId)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id))).map(saidOf), { general, promptId, costs: hideCosts ? undefined : await costsOf(db, message.threadId, 'chat') });
    if (!parts.talk.length) throw new HttpError(410, 'gone', 'The message to answer was removed.');
    return { model, price: model.price as Price, key, story, parts, rough: tokensOf([...parts.system, ...parts.talk, ...parts.fresh]) };
  });
}

/** A model that cannot be held to a form is asked again without one: the rules describe it as well. */
const noForm = (e: unknown): boolean => e instanceof HttpError && e.code === 'llm_invalid' && /output_config|response_?format|json_schema|text\.format|structured output|json mode/i.test(e.message);

async function answer(run: Run, stop: AbortController, log?: Log): Promise<void> {
  let raw = '', text = '', written = '', prepared: Awaited<ReturnType<typeof prepare>> | null = null, asked = false;
  let sent: unknown, received: unknown;
  let beat: NodeJS.Timeout | null = null, beating = false;
  try {
    prepared = await prepare(run);
    const p = prepared;
    await withDb(async (db) => {
      await db.update(aiRun).set({ roughInput: p.rough }).where(eq(aiRun.id, run.id));
      await db.update(aiMessage).set({ state: 'running', updatedAt: new Date() }).where(and(eq(aiMessage.id, run.messageId!), eq(aiMessage.state, 'waiting')));
    });
    // Writes what has arrived, tells that this process lives, and learns of a stop asked for elsewhere.
    beat = setInterval(() => {
      if (beating) return;
      beating = true;
      void withDb(async (db) => {
        if (changed(await db.update(aiRun).set({ claimedAt: new Date() }).where(and(eq(aiRun.id, run.id), eq(aiRun.state, 'running'), eq(aiRun.claimedBy, ME)))) !== 1) { stop.abort(); return; }
        if (text !== written) { const now = text; await db.update(aiMessage).set({ text: now, updatedAt: new Date() }).where(and(eq(aiMessage.id, run.messageId!), eq(aiMessage.state, 'running'))); written = now; }
      }).catch((e) => log?.error({ err: e }, 'Writing an answer failed')).finally(() => { beating = false; });
    }, WRITE_MS);
    asked = true;
    const client = llmClient(run.provider as LlmProviderId, p.key);
    const ask = (format?: typeof ANSWER_FORMAT) => client.ask({
      model: run.model, system: p.parts.system, turns: turnsOf(p.parts), ...(format ? { format } : {}), maxOutput: Math.min(MAX_OUTPUT, p.model.maxOutput ?? MAX_OUTPUT),
      cacheKey: `${run.projectId}`, signal: stop.signal, onBegin: () => { void withDb((db) => db.update(aiRun).set({ begunAt: new Date() }).where(eq(aiRun.id, run.id))).then(() => kickPrompts(log), (e) => log?.error({ err: e }, 'An answer\'s beginning could not be noted')); }, onText: (piece) => { raw += piece; text = partialText(raw); }, onSent: (body) => { sent = body; },
    });
    const a = await ask(ANSWER_FORMAT).catch((e) => { if (raw || !noForm(e)) throw e; return ask(); }), said = readAnswer(a.text);
    received = a.received ?? { text: a.text, usage: a.usage };
    if (run.traced) await keep(run.id, sent, received, p.parts);
    const usage = chargedUsage(run.provider, p.price, a.usage);
    const cost = a.charged ? { currency: a.charged.currency, cost: a.charged.amount, costParts: shareOut(a.charged.amount, costParts(p.price, usage)) } : { currency: p.price.currency, cost: costOf(p.price, usage), costParts: costParts(p.price, usage) };
    await finish(run, 'done', said.text, { ...usage, ...cost, guessed: false }, a.stop === 'length' || a.stop === 'refused' ? a.stop : null, null, said.suggestions.length ? { story: p.story, proposed: said.suggestions } : undefined);
  } catch (e) {
    const stopped = stop.signal.aborted;
    if (!stopped && !(e instanceof HttpError)) log?.error({ err: e, run: run.id }, 'A prompt failed');
    if (run.traced && sent && !received) await keep(run.id, sent, { incomplete: stopped ? 'stopped' : e instanceof Error ? e.message : String(e), text: raw }, prepared!.parts);
    // What was cut off after it began is charged by the provider, which no longer tells how much.
    const began = asked && prepared && (stopped || raw.length > 0);
    const guess: Usage | null = began ? { input: Math.round(prepared!.rough * await correction(run.modelId).catch(() => 1)), cached: 0, cacheWrite: 0, output: roughTokens(raw), reasoning: null, webSearches: 0 } : null;
    await finish(run, stopped ? 'stopped' : 'failed', text, guess && { ...guess, currency: prepared!.price.currency, cost: costOf(prepared!.price, guess), costParts: costParts(prepared!.price, guess), guessed: true }, null,
      stopped ? null : e instanceof HttpError ? e.message : 'Something went wrong on the server.').catch((err) => log?.error({ err, run: run.id }, 'An answer could not be saved'));
  } finally { if (beat) clearInterval(beat); }
}

const TRACE_DAYS = 14;
/** Best effort: an answer never fails because its record could not be kept. */
async function keep(runId: string, request: unknown, response: unknown, prompt: PromptParts): Promise<void> {
  await withDb(async (db) => {
    const { kept, fresh } = split(prompt), marks = marksOf({ system: prompt.system, turns: turnsOf(prompt) });
    const parts = [...kept, ...fresh].filter((x) => x.text).map((x) => ({ title: x.title ?? '', kept: kept.includes(x), mark: marks.has(x) }));
    const values = { request: JSON.stringify(request ?? null), response: JSON.stringify(response ?? null), parts };
    await db.insert(aiTrace).values({ runId, ...values, createdAt: new Date() }).onDuplicateKeyUpdate({ set: values });
    await db.delete(aiTrace).where(lt(aiTrace.createdAt, new Date(Date.now() - TRACE_DAYS * 86_400_000)));
  }).catch(() => undefined);
}

async function finish(run: Run, state: EndState, text: string, used: (Usage & { currency: string; cost: number; costParts: CostParts | null; guessed: boolean }) | null, ending: string | null, error: string | null, more?: { story: Story; proposed: Proposed[] }): Promise<void> {
  const now = new Date();
  await inTransaction(async (tx) => {
    // Given up as lost meanwhile: that stands, but what it cost is still recorded.
    const mine = changed(await tx.update(aiRun).set({ state, ...(used ?? {}), claimedBy: null, claimedAt: null, finishedAt: now }).where(and(eq(aiRun.id, run.id), eq(aiRun.claimedBy, ME)))) === 1;
    if (!mine) { if (used) await tx.update(aiRun).set(used).where(eq(aiRun.id, run.id)); return; }
    if (!run.messageId) return;
    let suggestions: Suggestion[] | null = null;
    const threadId = more && (await tx.select({ t: aiMessage.threadId }).from(aiMessage).where(eq(aiMessage.id, run.messageId)).limit(1))[0]?.t;
    if (more && threadId) {
      // Numbered through the talk, one answer at a time.
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, threadId)).for('update');
      const have = await tx.select({ s: aiMessage.suggestions }).from(aiMessage).where(and(eq(aiMessage.threadId, threadId), isNotNull(aiMessage.suggestions))).for('update');
      suggestions = settle(more.story, more.proposed, 1 + Math.max(0, ...have.flatMap((x) => (x.s ?? []).map((y) => y.no))));
    }
    await tx.update(aiMessage).set({ state, text, suggestions, ending, error: error?.slice(0, 1000) ?? null, updatedAt: now }).where(eq(aiMessage.id, run.messageId));
    const m = (await tx.select({ t: aiMessage.threadId }).from(aiMessage).where(eq(aiMessage.id, run.messageId)).limit(1))[0];
    if (m) await tx.update(aiThread).set({ updatedAt: now }).where(eq(aiThread.id, m.t));
  });
}

/** Stops an answer that waits or is being written; what has arrived stays. */
export async function stopPrompt(messageId: string): Promise<boolean> {
  const stopped = await withDb(async (db) => {
    const run = (await db.select({ id: aiRun.id, state: aiRun.state }).from(aiRun).where(and(eq(aiRun.messageId, messageId), inArray(aiRun.state, ['waiting', 'running']))).limit(1))[0];
    if (!run) return false;
    const waited = changed(await db.update(aiRun).set({ state: 'stopped', finishedAt: new Date() }).where(and(eq(aiRun.id, run.id), eq(aiRun.state, 'waiting')))) === 1;
    if (waited) { await db.update(aiMessage).set({ state: 'stopped', updatedAt: new Date() }).where(eq(aiMessage.id, messageId)); return true; }
    await db.update(aiRun).set({ state: 'stopped' }).where(and(eq(aiRun.id, run.id), eq(aiRun.state, 'running')));
    active.get(run.id)?.abort(); // in this process at once; another one sees it at its next report
    return true;
  });
  if (stopped) kickPrompts(); // whatever waited for it
  return stopped;
}

/** Marks what no process works on any more: everything of this host when it starts, and runs unheard of for long. */
export async function interruptLost(onBoot: boolean): Promise<number> {
  const mine = sql`${aiRun.claimedBy} LIKE ${HOST.replace(/[\\%_]/g, '\\$&') + ':%'}`;
  const old = lt(aiRun.claimedAt, new Date(Date.now() - STALE_MS));
  return inTransaction(async (tx) => {
    const lost = await tx.select({ id: aiRun.id, messageId: aiRun.messageId }).from(aiRun).where(and(inArray(aiRun.state, ['running', 'stopped']), onBoot ? or(mine, old) : old));
    if (!lost.length) return 0;
    const now = new Date();
    await tx.update(aiRun).set({ state: 'interrupted', claimedBy: null, claimedAt: null, finishedAt: now }).where(inArray(aiRun.id, lost.map((r) => r.id)));
    const messages = lost.map((r) => r.messageId).filter((x): x is string => !!x);
    if (messages.length) await tx.update(aiMessage).set({ state: 'interrupted', updatedAt: now }).where(inArray(aiMessage.id, messages));
    return lost.length;
  });
}

export async function startPrompts(log?: Log): Promise<void> {
  const n = await interruptLost(true);
  if (n) log?.info({ count: n }, 'Answers were cut off by the last stop of the server');
  kickPrompts(log);
  timer ??= setInterval(() => { void interruptLost(false).then(() => kickPrompts(log)).catch(() => undefined); }, 60_000);
  timer.unref();
}

/** Puts a prompt in the queue for a message that waits. The caller checks access and readiness. */
export function newRun(o: { projectId: string; messageId: string; assistantId: string; userId: string; payerId: string; editionId: string; model: Pick<typeof llmModel.$inferSelect, 'id' | 'provider' | 'model'>; context: Run['context']; after?: string | null; follows?: string | null; traced: boolean }): typeof aiRun.$inferInsert {
  return { id: newUlid(), projectId: o.projectId, messageId: o.messageId, assistantId: o.assistantId, userId: o.userId, payerId: o.payerId, editionId: o.editionId, modelId: o.model.id, provider: o.model.provider, model: o.model.model, context: o.context, after: o.after ?? null, follows: o.follows ?? null, traced: o.traced, state: 'waiting', createdAt: new Date() };
}
