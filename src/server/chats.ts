import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { inTransaction, withDb, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { aiMessage, aiRun, aiThread, aiThreadAssistant, aiTrace, assistant } from '../db/schema.js';
import { loadStory, split, tokensOf, type Said } from '../llm/context.js';
import { costsOf, privatePrompt, saidOf } from '../llm/shared.js';
import { kickPrompts, newRun, stopPrompt } from '../llm/jobs.js';
import { partRefs } from '../llm/refs.js';
import { getUserSetting } from '../settings/settings.js';
import { checkId } from './access.js';
import { AI_GENERAL_PROMPT, assistantAccess, readContext } from './assistants.js';
import { authenticate } from './auth-routes.js';
import { projectOwner } from './owner.js';
import { badRequest, HttpError, asBody, notFound, optString, reqString } from './http.js';
import { TEXT_MAX, busy, contextFor, estimateOf, focusOf, messagesOf, ready, runsOf, viewMessage, withinLimit, withoutCosts, textsIn } from './prompts.js';
import { costsHidden } from './spending.js';
import { keepsTrace, mayTrace, traceView } from './trace.js';

/** The private chats between a person and an assistant (Bible, decision log 2026-12-25). Only that person reads them. */

export interface ThreadLink { id: string; title: string | null; at: string }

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

  const load = async (q: Q, userId: string, projectId: string, threadId: string | undefined) => {
    const trace = await mayTrace(q, userId, projectId), hide = await costsHidden(q, userId, projectId);
    const messages = threadId ? await messagesOf(q, threadId) : [];
    const runs = await runsOf(q, messages.filter((m) => m.kind === 'assistant').map((m) => m.id));
    // The shared threads this assistant takes part in, and those made from this chat, stand in it as links.
    return { messages: messages.map((m) => viewMessage(m, runs.get(m.id), trace, hide)), threads: [] as ThreadLink[], refs: await partRefs(q, projectId, messages.flatMap(textsIn)) };
  };

  const withThreads = async <T extends { threads: ThreadLink[] }>(q: Q, view: T, assistantId: string, editionId: string): Promise<T> => ({
    ...view, threads: (await q.select({ id: aiThread.id, title: aiThread.title, at: aiThread.createdAt }).from(aiThread).innerJoin(aiThreadAssistant, eq(aiThreadAssistant.threadId, aiThread.id))
      .where(and(eq(aiThreadAssistant.assistantId, assistantId), eq(aiThread.editionId, editionId)))).map((t) => ({ id: t.id, title: t.title, at: t.at.toISOString() })) });

  // The whole chat. While an answer is being written the browser asks for that message only.
  app.get('/api/assistants/:id/chat', auth, async (request) => withDb(async (db) => {
    const { a, edition } = await reach(db, me(request), idOf(request), (request.query as { edition?: string }).edition);
    const t = await chatOf(db, me(request), a.id);
    return { ...(await withThreads(db, await load(db, me(request), a.projectId, t?.id), a.id, edition.id)), reads: t?.context ?? null };
  }));

  // What the assistant reads in this chat, from its next prompt on.
  app.patch('/api/assistants/:id/chat', write, async (request) => withDb(async (db) => {
    const userId = me(request), { a } = await reach(db, userId, idOf(request), undefined), context = readContext(asBody(request.body).reads), now = new Date();
    await db.insert(aiThread).values({ id: newUlid(), projectId: a.projectId, kind: 'private', userId, assistantId: a.id, context, createdAt: now, updatedAt: now }).onDuplicateKeyUpdate({ set: { context } });
    return { reads: context };
  }));

  /** A message one may read: of one's own chat, or of a shared thread. */
  async function own(q: Q, userId: string, messageId: string) {
    const r = (await q.select({ m: aiMessage, t: aiThread }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId)).where(eq(aiMessage.id, messageId)).limit(1))[0];
    if (!r) throw notFound();
    if (r.t.kind === 'shared') { await assistantAccess(q, userId, r.t.projectId, r.t.editionId!); return r; }
    if (r.t.userId !== userId || !r.t.assistantId) throw notFound();
    await reach(q, userId, r.t.assistantId, undefined).catch((e) => { if (e instanceof HttpError && e.status === 403) throw notFound(); throw e; });
    return r;
  }
  app.get('/api/ai-messages/:id', auth, async (request) => withDb(async (db) => {
    const { m, t } = await own(db, me(request), idOf(request));
    return { ...viewMessage(m, (await runsOf(db, [m.id])).get(m.id), await mayTrace(db, me(request), t.projectId), await costsHidden(db, me(request), t.projectId)), refs: await partRefs(db, t.projectId, textsIn(m)) };
  }));

  /** For developing the prompts: what was sent for an answer and what came back. */
  app.get('/api/ai-messages/:id/trace', auth, async (request) => withDb(async (db) => {
    const { m, t } = await own(db, me(request), idOf(request));
    if (!(await mayTrace(db, me(request), t.projectId))) throw new HttpError(403, 'developer_only', 'Only a developer sees what is sent, in their own projects.');
    const run = (await runsOf(db, [m.id])).get(m.id);
    if (!run) throw notFound();
    return traceView(db, run);
  }));

  app.post('/api/assistants/:id/chat', write, async (request, reply) => {
    const userId = me(request), id = idOf(request), b = asBody(request.body);
    const text = reqString(b, 'text', TEXT_MAX);
    const result = await inTransaction(async (tx) => {
      const { a, edition } = await reach(tx, userId, id, b.edition);
      const { model, price, payerId } = await ready(tx, a);
      await withinLimit(tx, payerId, [price.currency]);
      const focusCueId = await focusOf(tx, a.projectId, b.focusCueId);
      const at = Date.now(), now = new Date(at);
      await tx.insert(aiThread).ignore().values({ id: newUlid(), projectId: a.projectId, kind: 'private', userId, assistantId: a.id, createdAt: now, updatedAt: now });
      const thread = (await chatOf(tx, userId, a.id))!, context = await contextFor(tx, a.projectId, thread.context, b.context);
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, thread.id)).for('update'); // one prompt at a time
      if (await busy(tx, thread.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
      const promptId = newUlid(at), answerId = newUlid(at + 1);
      await tx.insert(aiMessage).values([
        { id: promptId, threadId: thread.id, kind: 'user', userId, text, focusCueId, state: 'done', createdAt: now, updatedAt: now },
        { id: answerId, threadId: thread.id, kind: 'assistant', assistantId: a.id, promptId, text: '', state: 'waiting', createdAt: new Date(at + 1), updatedAt: now },
      ]);
      await tx.insert(aiRun).values(newRun({ projectId: a.projectId, messageId: answerId, assistantId: a.id, userId, payerId, editionId: edition.id, model, context, traced: await keepsTrace(tx, payerId, userId) }));
      return { answerId, threadId: thread.id, projectId: a.projectId };
    });
    kickPrompts(request.log);
    return reply.code(201).send({ answerId: result.answerId, ...(await withDb((db) => load(db, userId, result.projectId, result.threadId))) });
  });

  // Asks again for an answer that failed, was stopped or was cut off.
  app.post('/api/ai-messages/:id/retry', write, async (request) => {
    const userId = me(request), id = idOf(request);
    const { threadId, projectId, shared } = await inTransaction(async (tx) => {
      const { m, t } = await own(tx, userId, id);
      const last = (await runsOf(tx, [id])).get(id);
      if (m.kind !== 'assistant' || m.removedAt || !last || !['failed', 'stopped', 'interrupted'].includes(m.state)) throw new HttpError(409, 'not_open', 'This answer is not open to another try.');
      const { a, edition } = await reach(tx, userId, m.assistantId!, t.editionId ?? last.editionId ?? undefined);
      const { model, price, payerId } = await ready(tx, a);
      await withinLimit(tx, payerId, [price.currency]);
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, t.id)).for('update');
      if (await busy(tx, t.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
      await tx.update(aiMessage).set({ text: '', suggestions: null, state: 'waiting', ending: null, error: null, updatedAt: new Date() }).where(eq(aiMessage.id, id));
      await tx.insert(aiRun).values(newRun({ projectId: a.projectId, messageId: id, assistantId: a.id, userId, payerId, editionId: edition.id, model, context: last.context, after: m.asLead ? m.promptId : null, traced: await keepsTrace(tx, payerId, t.kind === 'private' ? userId : undefined) }));
      return { threadId: t.id, projectId: t.projectId, shared: t.kind === 'shared' };
    });
    kickPrompts(request.log);
    return shared ? {} : withDb((db) => load(db, userId, projectId, threadId));
  });

  // The heart on an answer: one for everyone who reads the talk. It says nothing to the assistants.
  app.post('/api/ai-messages/:id/well-done', auth, async (request) => withDb(async (db) => {
    const { m } = await own(db, me(request), idOf(request)), on = asBody(request.body).on;
    if (typeof on !== 'boolean') throw badRequest('invalid_on');
    if (m.kind !== 'assistant' || m.removedAt || m.state === 'waiting' || m.state === 'running') throw new HttpError(409, 'not_an_answer', 'Only a finished answer can be marked as well done.');
    await db.update(aiMessage).set({ wellDone: on, wellDoneAt: new Date(), wellDoneBy: on ? me(request) : null, updatedAt: m.updatedAt }).where(eq(aiMessage.id, m.id));
    return { wellDone: on };
  }));

  app.post('/api/ai-messages/:id/stop', auth, async (request) => {
    const id = idOf(request);
    await withDb(async (db) => {
      const { t } = await own(db, me(request), id);
      if (t.kind !== 'shared') return;
      // In a shared thread: whoever sent the prompt, authors and editors.
      const { access } = await assistantAccess(db, me(request), t.projectId, t.editionId!);
      if ((await runsOf(db, [id])).get(id)?.userId !== me(request) && access.role !== 'author' && access.role !== 'editor') throw new HttpError(403, 'forbidden', 'Only who sent the prompt, authors and editors can stop it.');
    });
    return { stopped: await stopPrompt(id) };
  });

  // From here on the assistant does not read what came before: a fresh start, and a cheaper one. The talk stays to be read.
  app.post('/api/assistants/:id/chat/topic', auth, async (request) => withDb(async (db) => {
    const { a } = await reach(db, me(request), idOf(request), undefined);
    const thread = await chatOf(db, me(request), a.id);
    if (!thread) return { messages: [], threads: [], refs: {} };
    if (await busy(db, thread.id)) throw new HttpError(409, 'thread_busy', `${a.nickname} is still answering.`);
    const last = (await db.select().from(aiMessage).where(eq(aiMessage.threadId, thread.id)).orderBy(desc(aiMessage.createdAt), desc(aiMessage.id)).limit(1))[0];
    if (last && last.kind !== 'topic') await db.insert(aiMessage).values({ id: newUlid(), threadId: thread.id, kind: 'topic', userId: me(request), text: '', state: 'done', createdAt: new Date(), updatedAt: new Date() });
    return load(db, me(request), a.projectId, thread.id);
  }));

  /** What a prompt will about cost, before it is sent. */
  app.post('/api/assistants/:id/chat/estimate', write, async (request) => withDb(async (db) => {
    const b = asBody(request.body), userId = me(request);
    const { a, edition } = await reach(db, userId, idOf(request), b.edition);
    const r = await ready(db, a);
    const context = await contextFor(db, a.projectId, (await chatOf(db, userId, a.id))?.context ?? null, b.context), text = optString(b, 'text', TEXT_MAX) ?? '';
    const story = await loadStory(db, edition, context.hidden);
    const thread = await chatOf(db, userId, a.id), focus = await focusOf(db, a.projectId, b.focusCueId);
    const next: Said = { id: 'next', kind: 'user', assistantId: null, userId, promptId: null, asLead: false, text: '.', focus, removed: false, at: Date.now() };
    const hide = await costsHidden(db, me(request), a.projectId);
    const parts = split(privatePrompt(story, a, context, [...(thread ? (await messagesOf(db, thread.id)).map(saidOf) : []), next], { general: (await getUserSetting(db, r.payerId, AI_GENERAL_PROMPT)) ?? '', promptId: 'next', ...(thread && !hide ? { costs: await costsOf(db, thread.id, 'chat') } : {}) }));
    const e = await estimateOf(db, r, tokensOf(parts.kept), text, 0, tokensOf(parts.fresh));
    return hide ? withoutCosts(e) : e;
  }));
}
