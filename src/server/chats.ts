import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { inTransaction, withDb, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { aiMessage, aiRun, aiThread, assistant, cue, type AssistantContext } from '../db/schema.js';
import { loadStory, roughTokens, systemFor, systemTokens, turnsOf } from '../llm/context.js';
import { MAX_OUTPUT, correction, kickPrompts, newRun, stopPrompt } from '../llm/jobs.js';
import { partRefs } from '../llm/refs.js';
import { projectModels } from '../llm/settings.js';
import { getUserSetting } from '../settings/settings.js';
import { costOf, type Currency, type Price } from '../shared/llm.js';
import { checkId, projectOf } from './access.js';
import { AI_GENERAL_PROMPT, assistantAccess, readiness, type AssistantRow } from './assistants.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optString, reqString } from './http.js';
import { listModels } from './models.js';
import { projectOwner } from './owner.js';

/** The private chats between a person and an assistant (Bible, decision log 2026-12-25). Only that person reads them. */

type MessageRow = typeof aiMessage.$inferSelect;
type RunRow = typeof aiRun.$inferSelect;
export interface MessageView {
  id: string; kind: 'user' | 'assistant' | 'topic'; text: string; focusCueId: string | null; state: MessageRow['state']; ending: string | null; error: string | null; at: string;
  /** What the answer used and cost, once known. `guessed`: it was cut off, so this is an estimate. */
  used: { input: number; cached: number; output: number; currency: Currency; cost: number; guessed: boolean } | null;
}
const TEXT_MAX = 30_000;

function view(m: MessageRow, r: RunRow | undefined): MessageView {
  return {
    id: m.id, kind: m.kind, text: m.text, focusCueId: m.focusCueId, state: m.state, ending: m.ending, error: m.error, at: m.createdAt.toISOString(),
    used: r && r.cost !== null && r.currency ? { input: (r.input ?? 0) + (r.cached ?? 0) + (r.cacheWrite ?? 0), cached: r.cached ?? 0, output: r.output ?? 0, currency: r.currency as Currency, cost: r.cost, guessed: r.guessed } : null,
  };
}
const messagesOf = (q: Q, threadId: string) => q.select().from(aiMessage).where(eq(aiMessage.threadId, threadId)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id));
/** The newest run of each message: a retry makes another. */
async function runsOf(q: Q, messageIds: string[]): Promise<Map<string, RunRow>> {
  if (!messageIds.length) return new Map();
  const rows = await q.select().from(aiRun).where(inArray(aiRun.messageId, messageIds)).orderBy(asc(aiRun.createdAt), asc(aiRun.id));
  return new Map(rows.map((r) => [r.messageId!, r]));
}

export function registerChatRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const write = { ...auth, bodyLimit: 256 * 1024 };
  const me = (request: { account?: { id: string } }) => request.account!.id;
  const idOf = (request: { params: unknown }) => checkId((request.params as { id: string }).id);

  /** An assistant that is still there, for someone who may use it in the edition asked for. */
  async function reach(q: Q, userId: string, assistantId: string, wantedEdition: unknown) {
    const a = (await q.select().from(assistant).where(and(eq(assistant.id, assistantId), isNull(assistant.removedAt))).limit(1))[0];
    if (!a) throw notFound();
    const { edition } = await assistantAccess(q, userId, a.projectId, wantedEdition);
    return { a, edition };
  }
  const chatOf = async (q: Q, userId: string, assistantId: string) =>
    (await q.select().from(aiThread).where(and(eq(aiThread.userId, userId), eq(aiThread.assistantId, assistantId), eq(aiThread.kind, 'private'))).limit(1))[0];

  /** The model the assistant answers with and whose key pays, or a 409 that says what is missing. */
  async function ready(q: Q, a: AssistantRow) {
    const { model, problem } = readiness(a, await projectModels(q, a.projectId), await listModels(q));
    const payerId = await projectOwner(q, a.projectId);
    if (problem || !model?.price || !payerId) throw new HttpError(409, 'assistant_not_ready', problem ?? 'The assistant cannot answer now.');
    return { model, price: model.price as Price, payerId };
  }

  /** What this prompt reads: as the assistant is set up, or for once another part of the script. Its documents stay. */
  async function contextFor(q: Q, a: AssistantRow, v: unknown): Promise<AssistantContext> {
    if (v === undefined || v === null) return a.context;
    const b = asBody(v);
    if (b.kind === 'none') return { script: false, parts: [], documents: a.context.documents };
    if (b.kind === 'script') return { script: true, parts: [], documents: a.context.documents };
    if (b.kind !== 'chapter' && b.kind !== 'segment' && b.kind !== 'scene') throw badRequest('invalid_context');
    const id = checkId(b.id);
    if ((await projectOf(q, b.kind, id)) !== a.projectId) throw notFound();
    return { script: false, parts: [{ kind: b.kind, id }], documents: a.context.documents };
  }
  async function focusOf(q: Q, projectId: string, v: unknown): Promise<string | null> {
    if (v === undefined || v === null) return null;
    const id = checkId(v);
    return (await q.select({ id: cue.id }).from(cue).where(eq(cue.id, id)).limit(1)).length && (await projectOf(q, 'cue', id)) === projectId ? id : null;
  }

  const load = async (q: Q, projectId: string, threadId: string | undefined) => {
    const messages = threadId ? await messagesOf(q, threadId) : [];
    const runs = await runsOf(q, messages.filter((m) => m.kind === 'assistant').map((m) => m.id));
    return { messages: messages.map((m) => view(m, runs.get(m.id))), refs: await partRefs(q, projectId, messages.map((m) => m.text)) };
  };

  // The whole chat. While an answer is being written the browser asks for that message only.
  app.get('/api/assistants/:id/chat', auth, async (request) => withDb(async (db) => {
    const { a } = await reach(db, me(request), idOf(request), (request.query as { edition?: string }).edition);
    return load(db, a.projectId, (await chatOf(db, me(request), a.id))?.id);
  }));

  /** A message of one's own chat. */
  async function own(q: Q, userId: string, messageId: string) {
    const r = (await q.select({ m: aiMessage, t: aiThread }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId)).where(eq(aiMessage.id, messageId)).limit(1))[0];
    if (!r || r.t.kind !== 'private' || r.t.userId !== userId || !r.t.assistantId) throw notFound();
    await reach(q, userId, r.t.assistantId, undefined).catch((e) => { if (e instanceof HttpError && e.status === 403) throw notFound(); throw e; });
    return r;
  }
  app.get('/api/ai-messages/:id', auth, async (request) => withDb(async (db) => {
    const { m, t } = await own(db, me(request), idOf(request));
    return { ...view(m, (await runsOf(db, [m.id])).get(m.id)), refs: await partRefs(db, t.projectId, [m.text]) };
  }));

  const busy = async (q: Q, threadId: string) => (await q.select({ id: aiMessage.id }).from(aiMessage).where(and(eq(aiMessage.threadId, threadId), inArray(aiMessage.state, ['waiting', 'running']))).limit(1)).length > 0;

  app.post('/api/assistants/:id/chat', write, async (request, reply) => {
    const userId = me(request), id = idOf(request), b = asBody(request.body);
    const text = reqString(b, 'text', TEXT_MAX);
    const result = await inTransaction(async (tx) => {
      const { a, edition } = await reach(tx, userId, id, b.edition);
      const { model, payerId } = await ready(tx, a);
      const context = await contextFor(tx, a, b.context), focusCueId = await focusOf(tx, a.projectId, b.focusCueId);
      const at = Date.now(), now = new Date(at);
      await tx.insert(aiThread).ignore().values({ id: newUlid(), projectId: a.projectId, kind: 'private', userId, assistantId: a.id, createdAt: now, updatedAt: now });
      const thread = (await chatOf(tx, userId, a.id))!;
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, thread.id)).for('update'); // one prompt at a time
      if (await busy(tx, thread.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
      const promptId = newUlid(at), answerId = newUlid(at + 1);
      await tx.insert(aiMessage).values([
        { id: promptId, threadId: thread.id, kind: 'user', userId, text, focusCueId, state: 'done', createdAt: now, updatedAt: now },
        { id: answerId, threadId: thread.id, kind: 'assistant', assistantId: a.id, promptId, text: '', state: 'waiting', createdAt: new Date(at + 1), updatedAt: now },
      ]);
      await tx.insert(aiRun).values(newRun({ projectId: a.projectId, messageId: answerId, assistantId: a.id, userId, payerId, editionId: edition.id, model, context }));
      return { answerId, threadId: thread.id, projectId: a.projectId };
    });
    kickPrompts(request.log);
    return reply.code(201).send({ answerId: result.answerId, ...(await withDb((db) => load(db, result.projectId, result.threadId))) });
  });

  // Asks again for an answer that failed, was stopped or was cut off.
  app.post('/api/ai-messages/:id/retry', write, async (request) => {
    const userId = me(request), id = idOf(request);
    const { threadId, projectId } = await inTransaction(async (tx) => {
      const { m, t } = await own(tx, userId, id);
      const last = (await runsOf(tx, [id])).get(id);
      if (m.kind !== 'assistant' || !last || !['failed', 'stopped', 'interrupted'].includes(m.state)) throw new HttpError(409, 'not_open', 'This answer is not open to another try.');
      const { a, edition } = await reach(tx, userId, t.assistantId!, last.editionId ?? undefined);
      const { model, payerId } = await ready(tx, a);
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, t.id)).for('update');
      if (await busy(tx, t.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
      await tx.update(aiMessage).set({ text: '', state: 'waiting', ending: null, error: null, updatedAt: new Date() }).where(eq(aiMessage.id, id));
      await tx.insert(aiRun).values(newRun({ projectId: a.projectId, messageId: id, assistantId: a.id, userId, payerId, editionId: edition.id, model, context: last.context }));
      return { threadId: t.id, projectId: t.projectId };
    });
    kickPrompts(request.log);
    return withDb((db) => load(db, projectId, threadId));
  });

  app.post('/api/ai-messages/:id/stop', auth, async (request) => {
    const id = idOf(request);
    await withDb((db) => own(db, me(request), id));
    return { stopped: await stopPrompt(id) };
  });

  // From here on the assistant does not read what came before: a fresh start, and a cheaper one. The talk stays to be read.
  app.post('/api/assistants/:id/chat/topic', auth, async (request) => withDb(async (db) => {
    const { a } = await reach(db, me(request), idOf(request), undefined);
    const thread = await chatOf(db, me(request), a.id);
    if (!thread) return { messages: [], refs: {} };
    if (await busy(db, thread.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
    const last = (await db.select().from(aiMessage).where(eq(aiMessage.threadId, thread.id)).orderBy(desc(aiMessage.createdAt), desc(aiMessage.id)).limit(1))[0];
    if (last && last.kind !== 'topic') await db.insert(aiMessage).values({ id: newUlid(), threadId: thread.id, kind: 'topic', userId: me(request), text: '', state: 'done', createdAt: new Date(), updatedAt: new Date() });
    return load(db, a.projectId, thread.id);
  }));

  /**
   * What a prompt will about cost, before it is sent: at least with everything kept in the provider's cache and a short
   * answer, at most with nothing kept and a long one, by what this model's answers were like.
   */
  app.post('/api/assistants/:id/chat/estimate', write, async (request) => withDb(async (db) => {
    const b = asBody(request.body), userId = me(request);
    const { a, edition } = await reach(db, userId, idOf(request), b.edition);
    const { model, price, payerId } = await ready(db, a);
    const context = await contextFor(db, a, b.context), text = optString(b, 'text', TEXT_MAX) ?? '';
    const story = await loadStory(db, edition);
    const system = systemFor(story, context, { nickname: a.nickname, prompt: a.prompt, general: (await getUserSetting(db, payerId, AI_GENERAL_PROMPT)) ?? '' });
    const thread = await chatOf(db, userId, a.id);
    const said = thread ? (await messagesOf(db, thread.id)).map((m) => ({ kind: m.kind, text: m.text, focus: m.focusCueId })) : [];
    const old = turnsOf(said, story.refs).reduce((n, t) => n + ('text' in t ? roughTokens(t.text) : 0), 0);
    const factor = await correction(model.id);
    const kept = Math.round((systemTokens(system) + old) * factor), fresh = Math.max(1, Math.round(roughTokens(text) * factor)), input = kept + fresh;
    const outputs = (await db.select({ o: aiRun.output }).from(aiRun).where(and(eq(aiRun.modelId, model.id), eq(aiRun.state, 'done'))).orderBy(desc(aiRun.createdAt)).limit(30)).map((r) => r.o ?? 0).filter((n) => n > 0).sort((x, y) => x - y);
    const cap = Math.min(MAX_OUTPUT, model.maxOutput ?? MAX_OUTPUT);
    const at = (share: number, none: number) => Math.min(cap, outputs.length >= 5 ? outputs[Math.min(outputs.length - 1, Math.floor(share * outputs.length))]! : none);
    const none = { reasoning: null, webSearches: 0 };
    // Written to the cache or not, whichever costs more.
    const plain = costOf(price, { ...none, input, cached: 0, cacheWrite: 0, output: at(0.9, 4000) }), written = costOf(price, { ...none, input: fresh, cached: 0, cacheWrite: kept, output: at(0.9, 4000) });
    return {
      input, currency: price.currency, low: costOf(price, { ...none, input: fresh, cached: kept, cacheWrite: 0, output: at(0.1, 150) }), high: Math.max(plain, written),
      tooLong: model.contextTokens !== null && input + cap > model.contextTokens,
    };
  }));
}
