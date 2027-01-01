import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql, like, type SQL } from 'drizzle-orm';
import { inTransaction, withDb, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { aiMessage, aiRun, aiThread, aiThreadAssistant, aiThreadCue, aiThreadRead, assistant, edition, note, user, type AssistantContext } from '../db/schema.js';
import { loadStory, split, tokensOf, type Said } from '../llm/context.js';
import { kickPrompts, newRun } from '../llm/jobs.js';
import { codesIn, partRefs, partTexts } from '../llm/refs.js';
import { removedRefs, removedTexts } from './cue-versions.js';
import { sharedPrompt } from '../llm/shared.js';
import { getUserSetting } from '../settings/settings.js';
import type { Currency } from '../shared/llm.js';
import { checkId, editionOfPart, type Access } from './access.js';
import { NO_CONTEXT, readContext, AI_GENERAL_PROMPT, assistantAccess, type AssistantRow } from './assistants.js';
import { authenticate } from './auth-routes.js';
import { keepsTrace, mayTrace } from './trace.js';
import { HttpError, asBody, badRequest, notFound, optString, reqString } from './http.js';
import { projectOwner } from './owner.js';
import { TEXT_MAX, busy, contextFor, estimateOf, focusOf, limitsOf, messagesOf, monthRange, ready, runsOf, setLimits, spentBy, viewMessage, withinLimit, type Estimate, type Limits, type MessageView, textsIn } from './prompts.js';
import { hasWords, wordsOf } from '../shared/word-search.js';
import { codesNamed, signOf, withoutOwn, type Needs } from '../shared/suggestions.js';

/**
 * Shared threads (Bible, decision log 2026-12-25): talks of the people of one edition with one or more assistants. Everyone
 * who may use the assistants reads and writes in all of them. A message to no assistant is a comment. The assistants asked
 * by one message answer at the same time without seeing each other; a lead among them answers last, having read the rest.
 */

type ThreadRow = typeof aiThread.$inferSelect;
/** The suggestion a cue is marked for: the latest one still open, else the one decided last. A cue that is only suggested marks the cue it would stand beside. */
export interface CueChange { /** The cue's code, the end of its ID. */ code: string; kind: 'add' | 'edit' | 'move' | 'remove'; state: 'open' | 'accepted' | 'rejected'; threadId: string; messageId: string; no: number;
  /** The assistant that suggested it, and when. */ by: string | null; at: string; reason: string;
  /** Who accepted or rejected it ('you' for whoever asks), when, and why it was rejected. */ decided: { by: string | null; at: string; why: string | null } | null }
/** Where a cue without suggestions was last spoken of: a message naming it, one written while looking at it, or only a thread about it. */
export interface CueMention { threadId: string; messageId: string | null; how: 'named' | 'seen' | 'about'; by: string | null; at: string }
export interface ThreadShare { assistantId: string; input: number; cached: number; output: number; cost: number; currency: Currency | null; /** Finished answers, and how many of them were well done. */ answers: number; liked: number; made: number; accepted: number; rejected: number }
export interface ThreadView {
  id: string; title: string | null; prompt: string | null; leadId: string | null; assistantIds: string[]; cueIds: string[]; noteId: string | null;
  /** What its assistants read unless a prompt says otherwise. */
  reads: AssistantContext;
  origin: ThreadRow['origin']; startedBy: string | null; createdAt: string; updatedAt: string;
  /** The first words written, to know a thread without a name by. */
  opening: string; messages: number; unread: number; answering: boolean;
  suggestions: { open: number; accepted: number; rejected: number };
  /** What each assistant took and suggested here. */
  each: ThreadShare[];
  /** The thread it was made from, when the reader can open it; a private chat only for its own person. */
  from: { threadId: string } | { assistantId: string } | null;
}
export interface ThreadPage {
  thread: ThreadView; messages: MessageView[]; refs: Awaited<ReturnType<typeof partRefs>>;
  /** Everyone who wrote here, gone ones included. */
  people: Record<string, string>; assistants: Record<string, { nickname: string; colour: string; removed: boolean }>;
  made: { id: string; title: string | null; at: string }[]; /** Which kinds of suggestions this person may accept or reject. */ can: Record<Needs, boolean>; canSetUp: boolean; canRemoveAll: boolean; /** The whole thread, with everyone's words. */ canRemoveThread: boolean; now: string;
}
export interface ThreadEstimate { each: (Estimate & { assistantId: string })[]; totals: { currency: Currency; low: number; high: number }[] }

const MAX_TEAM = 8, MAX_MOVED = 200, MAX_CUES = 500;
const staff = (a: Access) => a.role === 'author' || a.role === 'editor';
const idList = (v: unknown, max: number): string[] => { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) throw badRequest('invalid_list'); return [...new Set(v.map((x) => checkId(x)))]; };

export function registerThreadRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const write = { ...auth, bodyLimit: 512 * 1024 };
  const me = (request: { account?: { id: string } }) => request.account!.id;
  const idOf = (request: { params: unknown }) => checkId((request.params as { id: string }).id);
  const wanted = (request: { query: unknown }) => (request.query as { edition?: string }).edition;

  async function reach(q: Q, userId: string, threadId: string) {
    const t = (await q.select().from(aiThread).where(and(eq(aiThread.id, threadId), eq(aiThread.kind, 'shared'))).limit(1))[0];
    if (!t) throw notFound();
    const { access, edition: ed } = await assistantAccess(q, userId, t.projectId, t.editionId!);
    return { t, access, ed };
  }

  async function views(q: Q, userId: string, rows: ThreadRow[]): Promise<ThreadView[]> {
    if (!rows.length) return [];
    const ids = rows.map((t) => t.id);
    const team = await q.select({ t: aiThreadAssistant.threadId, a: assistant.id, gone: assistant.removedAt }).from(aiThreadAssistant).innerJoin(assistant, eq(assistant.id, aiThreadAssistant.assistantId)).where(inArray(aiThreadAssistant.threadId, ids)).orderBy(asc(assistant.createdAt), asc(assistant.id));
    const cues = await q.select().from(aiThreadCue).where(inArray(aiThreadCue.threadId, ids));
    const read = new Map((await q.select().from(aiThreadRead).where(and(inArray(aiThreadRead.threadId, ids), eq(aiThreadRead.userId, userId)))).map((r) => [r.threadId, r.readAt]));
    // Finished messages only: an answer counts as new when it is there to be read.
    const all = await q.select({ t: aiMessage.threadId, u: aiMessage.userId, a: aiMessage.assistantId, liked: aiMessage.wellDone, moved: aiMessage.movedAt, state: aiMessage.state, at: aiMessage.updatedAt, made: aiMessage.createdAt, removed: aiMessage.removedAt, text: sql<string>`LEFT(${aiMessage.text}, 240)` }).from(aiMessage).where(inArray(aiMessage.threadId, ids)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id));
    const said = await q.select({ t: aiMessage.threadId, a: aiMessage.assistantId, s: aiMessage.suggestions }).from(aiMessage).where(and(inArray(aiMessage.threadId, ids), sql`JSON_LENGTH(${aiMessage.suggestions}) > 0`));
    // The newest run of each answer, as in the thread itself.
    const runs = new Map((await q.select({ m: aiMessage.id, t: aiMessage.threadId, a: aiMessage.assistantId, i: aiRun.input, c: aiRun.cached, w: aiRun.cacheWrite, o: aiRun.output, cost: aiRun.cost, cur: aiRun.currency }).from(aiRun).innerJoin(aiMessage, eq(aiMessage.id, aiRun.messageId))
      .where(inArray(aiMessage.threadId, ids)).orderBy(asc(aiRun.createdAt), asc(aiRun.id))).map((r) => [r.m, r]));
    const shares = new Map(ids.map((id) => [id, { suggestions: { open: 0, accepted: 0, rejected: 0 }, each: new Map<string, ThreadShare>() }]));
    const share = (t: string, a: string): ThreadShare => { const l = shares.get(t)!.each, x = l.get(a) ?? { assistantId: a, input: 0, cached: 0, output: 0, cost: 0, currency: null, answers: 0, liked: 0, made: 0, accepted: 0, rejected: 0 }; l.set(a, x); return x; };
    for (const r of runs.values()) if (r.a && r.cost !== null && r.cur) { const x = share(r.t, r.a); x.input += (r.i ?? 0) + (r.c ?? 0) + (r.w ?? 0); x.cached += r.c ?? 0; x.output += r.o ?? 0; x.cost += r.cost; x.currency = r.cur as Currency; }
    for (const m of all) if (m.a && m.state === 'done' && !m.removed && !m.moved) { const x = share(m.t, m.a); x.answers++; if (m.liked) x.liked++; }
    for (const m of said) for (const s of m.s ?? []) { const sign = signOf(s); shares.get(m.t)!.suggestions[sign]++; if (m.a) { const x = share(m.t, m.a); x.made++; if (sign !== 'open') x[sign]++; } }
    const from = rows.map((t) => t.fromThreadId).filter((x): x is string => !!x);
    const sources = new Map((from.length ? await q.select().from(aiThread).where(inArray(aiThread.id, from)) : []).map((t) => [t.id, t]));
    return rows.map((t): ThreadView => {
      const mine = all.filter((m) => m.t === t.id), src = t.fromThreadId ? sources.get(t.fromThreadId) : undefined, since = read.get(t.id);
      const done = (s: string) => s !== 'waiting' && s !== 'running';
      return {
        id: t.id, title: t.title, prompt: t.prompt, leadId: t.leadId, assistantIds: team.filter((x) => x.t === t.id && !x.gone).map((x) => x.a), cueIds: cues.filter((c) => c.threadId === t.id).map((c) => c.cueId), noteId: t.noteId, reads: t.context ?? NO_CONTEXT,
        origin: t.origin, startedBy: t.startedBy, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
        opening: (mine.find((m) => !m.removed && m.text.trim())?.text ?? '').replace(/\s+/g, ' ').trim(), messages: mine.filter((m) => !m.removed).length, suggestions: shares.get(t.id)!.suggestions, each: [...shares.get(t.id)!.each.values()],
        unread: mine.filter((m) => m.u !== userId && !m.removed && done(m.state) && (!since || m.at > since)).length, answering: mine.some((m) => !done(m.state)),
        from: !src ? null : src.kind === 'shared' ? { threadId: src.id } : src.userId === userId ? { assistantId: src.assistantId! } : null,
      };
    });
  }

  /** With the names of cues removed from the script, which lead nowhere. */
  async function withRemoved(q: Q, projectId: string, texts: string[]) {
    const refs = await partRefs(q, projectId, texts), missing = codesIn(texts).filter((c) => !refs[c]);
    return missing.length ? { ...(await removedRefs(q, projectId, missing)), ...refs } : refs;
  }

  const RANK = { accepted: 2, open: 1, rejected: 0 };
  async function changesIn(q: Q, projectId: string, editionId: string, userId: string): Promise<CueChange[]> {
    const rows = await q.select({ id: aiMessage.id, t: aiMessage.threadId, s: aiMessage.suggestions, made: aiMessage.createdAt, moved: aiMessage.movedAt, by: assistant.nickname }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId)).leftJoin(assistant, eq(assistant.id, aiMessage.assistantId))
      .where(and(eq(aiThread.editionId, editionId), eq(aiThread.kind, 'shared'), isNull(aiMessage.removedAt), sql`JSON_LENGTH(${aiMessage.suggestions}) > 0`)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id));
    const all = rows.flatMap((m) => {
      const list = m.s ?? [];
      // A new cue is itself once it was made, before that what it would stand beside, which may be a new one too.
      const cueOf = (link: string, depth = 0): string | null => {
        const fresh = /^N\d+$/.test(link) ? list.find((x) => x.newCode === link) : undefined;
        return fresh ? (depth < 20 ? fresh.created ?? cueOf(fresh.beside, depth + 1) : null) : link || null;
      };
      return list.filter((s) => s.part === 'cue').flatMap((s) => {
        const state = s.state === 'accepted' || s.state === 'rejected' ? s.state : 'open' as const, made = m.made.toISOString();
        // Decided before the message was copied here: it belongs to the thread it came from.
        if (state !== 'open' && (!s.at || (m.moved && s.at === made))) return [];
        const link = s.action === 'add' ? s.created ?? cueOf(s.beside) : cueOf(s.link);
        return link ? [{ code: link.slice(1, -1).slice(-6), kind: s.action, state, threadId: m.t, messageId: m.id, no: s.no, by: m.by, at: made, reason: withoutOwn(s.reason, s.link), decided: state === 'open' ? null : { by: s.by ?? null, at: s.at!, why: s.rejection ?? null }, copy: !!m.moved }] : [];
      });
    });
    const out = new Map<string, (typeof all)[number]>();
    for (const c of all) {
      const was = out.get(c.code), rank = RANK[c.state], open = c.state === 'open';
      // Accepted once is accepted, then open, and rejected only if all were. Of the open ones the latest, an original before a copy of it; of the others the last decided.
      const better = !was || (rank !== RANK[was.state] ? rank > RANK[was.state] : open && c.copy !== was.copy ? !c.copy : (c.decided ?? c).at >= (was.decided ?? was).at);
      if (better) out.set(c.code, c);
    }
    const ids = [...new Set([...out.values()].flatMap((c) => c.decided?.by ?? []))];
    const names = new Map(ids.length ? (await q.select({ id: user.id, n: user.displayName }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.n]) : []);
    const refs = await withRemoved(q, projectId, [...out.values()].map((c) => c.reason)), called = (code: string) => { const p = refs[code]; return p ? p.cue?.text || p.name : null; };
    return [...out.values()].map(({ copy: _copy, ...c }) => ({ ...c, reason: codesNamed(c.reason, called), decided: c.decided && { ...c.decided, by: c.decided.by === userId ? 'you' : names.get(c.decided.by ?? '') ?? null } }));
  }

  /** A thread's page. `since`: only the messages changed after that moment. Opening it marks it as read. */
  async function page(q: Q, userId: string, threadId: string, since?: string): Promise<ThreadPage> {
    const { t, access } = await reach(q, userId, threadId);
    const now = new Date(), at = since ? new Date(since) : null;
    if (at && Number.isNaN(at.getTime())) throw badRequest('invalid_since');
    const all = await messagesOf(q, t.id), shown = at ? all.filter((m) => m.updatedAt >= at || (m.wellDoneAt && m.wellDoneAt >= at) || m.state === 'waiting' || m.state === 'running') : all;
    const runs = await runsOf(q, shown.filter((m) => m.kind === 'assistant').map((m) => m.id));
    const userIds = [...new Set([t.startedBy, ...all.flatMap((m) => [m.userId, m.wellDoneBy])].filter((x): x is string => !!x))], botIds = [...new Set(all.map((m) => m.assistantId).filter((x): x is string => !!x))];
    const people = userIds.length ? await q.select({ id: user.id, n: user.displayName }).from(user).where(inArray(user.id, userIds)) : [];
    const bots = botIds.length ? await q.select().from(assistant).where(inArray(assistant.id, botIds)) : [];
    const made = await q.select({ id: aiThread.id, title: aiThread.title, at: aiThread.createdAt }).from(aiThread).where(and(eq(aiThread.fromThreadId, t.id), eq(aiThread.kind, 'shared')));
    const view = (await views(q, userId, [t]))[0]!, trace = await mayTrace(q, userId, t.projectId);
    if (!at || view.unread) await q.insert(aiThreadRead).values({ threadId: t.id, userId, readAt: now }).onDuplicateKeyUpdate({ set: { readAt: now } });
    return {
      thread: { ...view, unread: 0 }, messages: shown.map((m) => viewMessage(m, runs.get(m.id), trace)), refs: await withRemoved(q, t.projectId, shown.flatMap(textsIn)),
      people: Object.fromEntries(people.map((p) => [p.id, p.n])), assistants: Object.fromEntries(bots.map((a) => [a.id, { nickname: a.nickname, colour: a.colour, removed: !!a.removedAt }])),
      made: made.map((m) => ({ id: m.id, title: m.title, at: m.at.toISOString() })), can: { text: access.can('script.translate'), script: access.can('script.edit'), notes: access.can('notes.comment') }, canSetUp: staff(access) || t.startedBy === userId, canRemoveAll: access.role === 'author', canRemoveThread: mayRemove(access, t, userId, all),
      // A little back: a write that was under way when this was read is not missed.
      now: new Date(now.getTime() - 3000).toISOString(),
    };
  }

  /** The assistants of the project with these IDs, in the order given; a 404 when one is not there. */
  async function team(q: Q, projectId: string, ids: string[]): Promise<AssistantRow[]> {
    if (!ids.length) return [];
    const rows = await q.select().from(assistant).where(and(eq(assistant.projectId, projectId), inArray(assistant.id, ids), isNull(assistant.removedAt)));
    return ids.map((id) => rows.find((r) => r.id === id) ?? (() => { throw notFound(); })());
  }

  /** Writes a message and puts a prompt in the queue for each assistant it asks. */
  async function send(tx: Tx, userId: string, t: ThreadRow, b: Record<string, unknown>): Promise<void> {
    const text = reqString(b, 'text', TEXT_MAX), asked = await team(tx, t.projectId, idList(b.to, MAX_TEAM));
    const focusCueId = await focusOf(tx, t.projectId, b.focusCueId);
    await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, t.id)).for('update');
    if (asked.length && (await busy(tx, t.id))) throw new HttpError(409, 'thread_busy', 'The assistants are still answering here. A message to no assistant can be sent at any time.');
    const setups = [];
    let traced = false;
    for (const a of asked) setups.push({ a, r: await ready(tx, a), context: await contextFor(tx, t.projectId, t.context, b.context) });
    if (setups[0]) traced = await keepsTrace(tx, setups[0].r.payerId);
    if (setups[0]) await withinLimit(tx, setups[0].r.payerId, setups.map((s) => s.r.price.currency));
    // Later than everything that is there, whatever the clocks say.
    const last = (await tx.select({ at: aiMessage.createdAt }).from(aiMessage).where(eq(aiMessage.threadId, t.id)).orderBy(desc(aiMessage.createdAt)).limit(1))[0];
    const at = Math.max(Date.now(), (last?.at.getTime() ?? 0) + 1), now = new Date(at), promptId = newUlid(at);
    await tx.insert(aiMessage).values({ id: promptId, threadId: t.id, kind: 'user', userId, text, focusCueId, state: 'done', createdAt: now, updatedAt: new Date() });
    const have = new Set((await tx.select({ a: aiThreadAssistant.assistantId }).from(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, t.id))).map((r) => r.a));
    const invited = asked.filter((a) => !have.has(a.id));
    if (have.size + invited.length > MAX_TEAM) throw new HttpError(409, 'team_full', `A thread has room for ${MAX_TEAM} assistants.`);
    if (invited.length) await tx.insert(aiThreadAssistant).values(invited.map((a) => ({ threadId: t.id, assistantId: a.id })));
    // The lead stands last. Alone, it simply answers.
    const order = [...setups.filter((s) => s.a.id !== t.leadId), ...setups.filter((s) => s.a.id === t.leadId)];
    // By model, the first assistant asked: it writes the cache that the others read.
    const ahead = new Map<string, string>();
    for (const [i, { a, r, context }] of order.entries()) {
      const asLead = a.id === t.leadId && order.length > 1, id = newUlid(at + 1 + i);
      await tx.insert(aiMessage).values({ id, threadId: t.id, kind: 'assistant', assistantId: a.id, promptId, asLead, text: '', state: 'waiting', createdAt: new Date(at + 1 + i), updatedAt: new Date() });
      const made = newRun({ projectId: t.projectId, messageId: id, assistantId: a.id, userId, payerId: r.payerId, editionId: t.editionId!, model: r.model, context, after: asLead ? promptId : null, follows: asLead ? null : ahead.get(r.model.id) ?? null, traced });
      if (!asLead && !ahead.has(r.model.id)) ahead.set(r.model.id, made.id!);
      await tx.insert(aiRun).values(made);
    }
    await tx.update(aiThread).set({ updatedAt: new Date() }).where(eq(aiThread.id, t.id));
  }

  // ---- the list, and a new thread -----------------------------------------------------------------

  app.get('/api/projects/:id/ai-threads', auth, async (request) => withDb(async (db) => {
    const { edition: ed } = await assistantAccess(db, me(request), idOf(request), wanted(request));
    const rows = await db.select().from(aiThread).where(and(eq(aiThread.editionId, ed.id), eq(aiThread.kind, 'shared'))).orderBy(desc(aiThread.updatedAt), desc(aiThread.id));
    return { threads: await views(db, me(request), rows), changes: await changesIn(db, ed.projectId, ed.id, me(request)) };
  }));

  /** The threads that have every word somewhere: in their name, their messages and suggestions, or the parts of the script these name. */
  app.get('/api/projects/:id/ai-threads/search', auth, async (request): Promise<{ ids: string[] }> => withDb(async (db) => {
    const { edition: ed } = await assistantAccess(db, me(request), idOf(request), wanted(request));
    const words = wordsOf(String((request.query as { q?: unknown }).q ?? '').slice(0, 200));
    if (!words.length) return { ids: [] };
    const rows = await db.select({ id: aiThread.id, title: aiThread.title }).from(aiThread).where(and(eq(aiThread.editionId, ed.id), eq(aiThread.kind, 'shared')));
    const said = await db.select({ t: aiMessage.threadId, text: aiMessage.text, suggestions: aiMessage.suggestions }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId)).where(and(eq(aiThread.editionId, ed.id), eq(aiThread.kind, 'shared'), isNull(aiMessage.removedAt)));
    const about = await db.select({ t: aiThreadCue.threadId, c: aiThreadCue.cueId }).from(aiThreadCue).innerJoin(aiThread, eq(aiThread.id, aiThreadCue.threadId)).where(eq(aiThread.editionId, ed.id));
    const by = new Map(rows.map((t) => [t.id, { texts: [t.title ?? ''], tails: new Set<string>() }]));
    for (const m of said) {
      const t = by.get(m.t);
      t?.texts.push(m.text, ...(m.suggestions ?? []).flatMap((s) => [s.value, s.was ?? '', s.reason, s.rejection ?? '']));
      for (const c of codesIn(textsIn(m))) t?.tails.add(c.slice(-6));
    }
    for (const a of about) by.get(a.t)?.tails.add(a.c.slice(-6));
    const tails = [...new Set([...by.values()].flatMap((t) => [...t.tails]))], parts = await partTexts(db, ed.projectId, tails), gone = await removedTexts(db, ed.projectId, tails.filter((x) => !parts.has(x)));
    return { ids: rows.filter((r) => { const t = by.get(r.id)!; return hasWords([...t.texts, ...[...t.tails].map((x) => parts.get(x) ?? gone.get(x) ?? '')], words); }).map((r) => r.id) };
  }));

  /** Where a cue was last mentioned in the shared threads: a message that names it, else one written while looking at it, else its newest thread. */
  app.get('/api/projects/:id/ai-threads/mention', auth, async (request) => withDb(async (db): Promise<CueMention> => {
    const { edition: ed } = await assistantAccess(db, me(request), idOf(request), wanted(request));
    const cueId = checkId((request.query as Record<string, unknown>).cue), code = `%${cueId.slice(-6)}]%`;
    const you = (id: string | null, name: string | null) => (id === me(request) ? 'you' : name);
    const last = async (how: 'named' | 'seen', what: SQL | undefined) => { const m = (await db.select({ threadId: aiThread.id, messageId: aiMessage.id, at: aiMessage.createdAt, a: assistant.nickname, u: aiMessage.userId, n: user.displayName }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId))
      .leftJoin(assistant, eq(assistant.id, aiMessage.assistantId)).leftJoin(user, eq(user.id, aiMessage.userId)).where(and(eq(aiThread.editionId, ed.id), eq(aiThread.kind, 'shared'), isNull(aiMessage.removedAt), what)).orderBy(desc(aiMessage.createdAt), desc(aiMessage.id)).limit(1))[0];
      return m && { threadId: m.threadId, messageId: m.messageId, how, by: m.a ?? you(m.u, m.n), at: m.at.toISOString() }; };
    const named = await last('named', or(like(aiMessage.text, code), sql`CAST(${aiMessage.suggestions} AS CHAR) LIKE ${code}`)) ?? await last('seen', eq(aiMessage.focusCueId, cueId));
    if (named) return named;
    const about = (await db.select({ threadId: aiThread.id, at: aiThread.createdAt, u: aiThread.startedBy, n: user.displayName }).from(aiThreadCue).innerJoin(aiThread, eq(aiThread.id, aiThreadCue.threadId)).leftJoin(user, eq(user.id, aiThread.startedBy)).where(and(eq(aiThreadCue.cueId, cueId), eq(aiThread.editionId, ed.id), eq(aiThread.kind, 'shared'))).orderBy(desc(aiThread.updatedAt)).limit(1))[0];
    if (!about) throw notFound();
    return { threadId: about.threadId, messageId: null, how: 'about', by: you(about.u, about.n), at: about.at.toISOString() };
  }));

  /** The messages a new thread begins with: copies, so the talk they come from stays as it was. */
  async function begin(tx: Tx, userId: string, projectId: string, editionId: string, b: Record<string, unknown>): Promise<{ row: Partial<ThreadRow>; copies: (typeof aiMessage.$inferInsert)[]; cues: string[] }> {
    const cues = idList(b.cueIds, MAX_CUES), messages = idList(b.messageIds, MAX_MOVED);
    for (const c of cues) if ((await editionOfPart(tx, 'cue', c)) !== editionId) throw notFound();
    if (messages.length) {
      const rows = (await tx.select().from(aiMessage).where(inArray(aiMessage.id, messages)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id)));
      const source = rows[0] && (await tx.select().from(aiThread).where(eq(aiThread.id, rows[0].threadId)).limit(1))[0];
      const mine = source && source.projectId === projectId && (source.kind === 'private' ? source.userId === userId : source.editionId === editionId);
      if (!mine || rows.length !== messages.length || rows.some((m) => m.threadId !== source.id || m.kind === 'topic' || m.removedAt || m.state === 'waiting' || m.state === 'running')) throw notFound();
      return { row: { origin: source.kind === 'private' ? 'private' : 'thread', fromThreadId: source.id }, cues, copies: rows.map((m) => ({ ...m, wellDone: false, movedAt: m.movedAt ?? m.createdAt })) };
    }
    if (b.suggestion !== undefined && b.suggestion !== null) {
      // From a private chat only the suggestions themselves go along, each with its reason; what was said stays there.
      const w = asBody(b.suggestion), m = (await tx.select().from(aiMessage).where(eq(aiMessage.id, checkId(w.messageId))).limit(1))[0], source = m && (await tx.select().from(aiThread).where(eq(aiThread.id, m.threadId)).limit(1))[0];
      const some = (m?.suggestions ?? []).filter((s) => s.state === 'open' && (w.no === undefined || s.no === w.no));
      if (!m || m.removedAt || !source || source.projectId !== projectId || source.kind !== 'private' || source.userId !== userId || !some.length) throw notFound();
      return { row: { origin: 'private', fromThreadId: source.id }, cues, copies: [{ ...m, text: '', promptId: null, ending: null, suggestions: some, movedAt: m.movedAt ?? m.createdAt }] };
    }
    if (b.noteId !== undefined && b.noteId !== null) {
      const rows = await tx.select().from(note).where(and(eq(note.projectId, projectId), or(eq(note.id, checkId(b.noteId)), eq(note.rootNoteId, checkId(b.noteId))), isNull(note.deletedAt))).orderBy(asc(note.createdAt), asc(note.id));
      const root = rows.find((n) => n.id === b.noteId);
      if (!root || root.rootNoteId) throw notFound();
      const at = root.cueId ? [root.cueId] : [];
      if (at[0] && (await editionOfPart(tx, 'cue', at[0])) !== editionId) throw notFound();
      return { row: { origin: 'note', noteId: root.id }, cues: [...new Set([...cues, ...at])], copies: rows.filter((n) => n.textMd.trim()).map((n) => ({ id: '', threadId: '', kind: 'user' as const, userId: n.authorUserId, text: n.textMd, state: 'done' as const, focusCueId: n.cueId, movedAt: n.createdAt, createdAt: n.createdAt, updatedAt: n.createdAt })) };
    }
    return { row: { origin: cues.length ? 'cues' : 'brainstorm' }, cues, copies: [] };
  }

  app.post('/api/projects/:id/ai-threads', write, async (request, reply) => {
    const userId = me(request), projectId = idOf(request), b = asBody(request.body);
    const id = newUlid();
    await inTransaction(async (tx) => {
      const { edition: ed } = await assistantAccess(tx, userId, projectId, b.edition);
      const members = await team(tx, projectId, idList(b.assistantIds, MAX_TEAM)), leadId = readLead(b.leadId, members.map((a) => a.id));
      const { row, copies, cues } = await begin(tx, userId, projectId, ed.id, b);
      if (!copies.length && !(typeof b.text === 'string' && b.text.trim())) throw badRequest('empty_thread');
      const now = new Date();
      await tx.insert(aiThread).values({ id, projectId, kind: 'shared', editionId: ed.id, title: optString(b, 'title', 200)?.trim() || null, prompt: optString(b, 'prompt', 15_000)?.trim() || null, context: b.reads === undefined ? null : readContext(b.reads), leadId, startedBy: userId, ...row, createdAt: now, updatedAt: now });
      // Assistants whose messages come along take part.
      const wrote = [...new Set(copies.map((c) => c.assistantId).filter((x): x is string => !!x))];
      const present = wrote.length ? (await tx.select({ id: assistant.id }).from(assistant).where(and(inArray(assistant.id, wrote), isNull(assistant.removedAt)))).map((r) => r.id) : [];
      const all = [...new Set([...members.map((a) => a.id), ...present])];
      if (all.length) await tx.insert(aiThreadAssistant).values(all.map((a) => ({ threadId: id, assistantId: a })));
      if (cues.length) await tx.insert(aiThreadCue).values(cues.map((c) => ({ threadId: id, cueId: c })));
      const start = now.getTime() - copies.length - 1, ids = new Map(copies.map((c, i) => [c.id, newUlid(start + i)]));
      if (copies.length) await tx.insert(aiMessage).values(copies.map((c, i) => ({
        id: c.id ? ids.get(c.id)! : newUlid(start + i), threadId: id, kind: c.kind, userId: c.userId ?? null, assistantId: c.assistantId ?? null, promptId: (c.promptId && ids.get(c.promptId)) || null, asLead: c.asLead ?? false,
        // What was decided there is told here right after the message.
        text: c.text, suggestions: c.suggestions?.map((s) => (s.at ? { ...s, at: new Date(start + i).toISOString() } : s)) ?? null, focusCueId: c.focusCueId ?? null, state: c.state ?? 'done', ending: c.ending ?? null, movedAt: c.movedAt ?? null, createdAt: new Date(start + i), updatedAt: now })));
      if (typeof b.text === 'string' && b.text.trim()) await send(tx, userId, (await tx.select().from(aiThread).where(eq(aiThread.id, id)).limit(1))[0]!, b);
    });
    kickPrompts(request.log);
    return reply.code(201).send(await withDb((db) => page(db, userId, id)));
  });
  const readLead = (v: unknown, members: string[]): string | null => { if (v === undefined || v === null) return null; const id = checkId(v); if (!members.includes(id)) throw badRequest('lead_not_in_team', 'The lead is one of the thread\'s assistants.'); return id; };

  // ---- one thread ----------------------------------------------------------------------------------

  app.get('/api/ai-threads/:id', auth, async (request) => withDb((db) => page(db, me(request), idOf(request), (request.query as { since?: string }).since)));

  app.patch('/api/ai-threads/:id', write, async (request) => {
    const id = idOf(request), b = asBody(request.body), userId = me(request);
    await inTransaction(async (tx) => {
      const { t, access } = await reach(tx, userId, id);
      if (!staff(access) && t.startedBy !== userId) throw new HttpError(403, 'forbidden', 'Whoever started the thread, authors and editors change it.');
      const set: Partial<typeof aiThread.$inferInsert> = {};
      if ('title' in b) set.title = optString(b, 'title', 200)?.trim() || null;
      if ('prompt' in b) set.prompt = optString(b, 'prompt', 15_000)?.trim() || null;
      if ('reads' in b) set.context = readContext(b.reads);
      let members = (await tx.select({ a: aiThreadAssistant.assistantId }).from(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, id))).map((r) => r.a);
      if ('assistantIds' in b) {
        members = (await team(tx, t.projectId, idList(b.assistantIds, MAX_TEAM))).map((a) => a.id);
        await tx.delete(aiThreadAssistant).where(eq(aiThreadAssistant.threadId, id));
        if (members.length) await tx.insert(aiThreadAssistant).values(members.map((a) => ({ threadId: id, assistantId: a })));
        if (t.leadId && !members.includes(t.leadId)) set.leadId = null;
      }
      if ('leadId' in b) set.leadId = readLead(b.leadId, members);
      if (Object.keys(set).length) await tx.update(aiThread).set({ ...set, updatedAt: t.updatedAt }).where(eq(aiThread.id, id));
    });
    return withDb((db) => page(db, userId, id));
  });

  // Authors remove any thread; whoever started one, as long as nobody else has written in it. What it cost stays recorded.
  const mayRemove = (access: Access, t: ThreadRow, userId: string, messages: { kind: string; userId: string | null }[]) =>
    access.role === 'author' || (t.startedBy === userId && messages.every((m) => m.kind !== 'user' || m.userId === userId));
  app.delete('/api/ai-threads/:id', auth, async (request) => {
    const id = idOf(request), userId = me(request);
    await inTransaction(async (tx) => {
      const { t, access } = await reach(tx, userId, id);
      await tx.select({ id: aiThread.id }).from(aiThread).where(eq(aiThread.id, id)).for('update');
      if (!mayRemove(access, t, userId, await messagesOf(tx, id))) throw new HttpError(403, 'forbidden', 'Authors remove a thread, or whoever started it while nobody else has written in it.');
      if (await busy(tx, id)) throw new HttpError(409, 'thread_busy', 'The assistants are still answering here. Stop them first.');
      await tx.delete(aiThread).where(eq(aiThread.id, id));
    });
    return { ok: true };
  });

  app.post('/api/ai-threads/:id/messages', write, async (request, reply) => {
    const id = idOf(request), userId = me(request), b = asBody(request.body);
    await inTransaction(async (tx) => { const { t } = await reach(tx, userId, id); await send(tx, userId, t, b); });
    kickPrompts(request.log);
    return reply.code(201).send(await withDb((db) => page(db, userId, id)));
  });

  // A message is not edited. Its writer (of an answer: who asked for it) or an author removes it: the text is gone, a trace stays.
  app.delete('/api/ai-messages/:id', auth, async (request) => {
    const id = idOf(request), userId = me(request);
    const threadId = await inTransaction(async (tx) => {
      const m = (await tx.select().from(aiMessage).where(eq(aiMessage.id, id)).limit(1))[0];
      if (!m) throw notFound();
      const { t, access } = await reach(tx, userId, m.threadId);
      const asker = m.kind === 'assistant' ? (await runsOf(tx, [id])).get(id)?.userId : m.userId;
      if (access.role !== 'author' && asker !== userId) throw new HttpError(403, 'forbidden', 'Whoever wrote a message, or an author, removes it.');
      if (m.state === 'waiting' || m.state === 'running') throw new HttpError(409, 'thread_busy', 'Stop the answer first.');
      await tx.update(aiMessage).set({ text: '', suggestions: null, error: null, ending: null, wellDone: false, removedAt: new Date(), removedBy: userId, updatedAt: new Date() }).where(eq(aiMessage.id, id));
      return t.id;
    });
    return withDb((db) => page(db, userId, threadId));
  });

  /** What a prompt will about cost, per assistant and in total per currency. */
  async function estimate(db: Q, t: ThreadRow, ed: Awaited<ReturnType<typeof reach>>['ed'], b: Record<string, unknown>, draft?: Parameters<typeof sharedPrompt>[6]): Promise<ThreadEstimate> {
    const asked = await team(db, t.projectId, idList(b.to, MAX_TEAM)), text = optString(b, 'text', TEXT_MAX) ?? '';
    if (!asked.length) return { each: [], totals: [] };
    const story = await loadStory(db, ed, t.context?.hidden), focus = await focusOf(db, t.projectId, b.focusCueId), each: ThreadEstimate['each'] = [];
    for (const a of asked) {
      const r = await ready(db, a), asLead = a.id === t.leadId && asked.length > 1;
      // As if the message were already there, but without its text, which is counted apart.
      const next: Said = { id: 'next', kind: 'user', assistantId: null, userId: null, promptId: null, asLead: false, text: '.', focus, removed: false, at: Date.now() };
      const parts = split(await sharedPrompt(db, story, t, { id: a.id, nickname: a.nickname, prompt: a.prompt }, await contextFor(db, t.projectId, t.context, b.context), { general: (await getUserSetting(db, r.payerId, AI_GENERAL_PROMPT)) ?? '', promptId: 'next', asLead, extra: next }, draft));
      each.push({ assistantId: a.id, ...(await estimateOf(db, r, tokensOf(parts.kept), text, asLead ? asked.length - 1 : 0, tokensOf(parts.fresh))) });
    }
    const totals = new Map<Currency, { currency: Currency; low: number; high: number }>();
    for (const e of each) { const s = totals.get(e.currency) ?? { currency: e.currency, low: 0, high: 0 }; totals.set(e.currency, { currency: e.currency, low: s.low + e.low, high: s.high + e.high }); }
    return { each, totals: [...totals.values()] };
  }
  app.post('/api/ai-threads/:id/estimate', write, async (request) => withDb(async (db) => {
    const { t, ed } = await reach(db, me(request), idOf(request));
    return estimate(db, t, ed, asBody(request.body));
  }));
  // The same for a thread about to be started, with what it will begin with.
  app.post('/api/projects/:id/ai-threads/estimate', write, async (request) => {
    const userId = me(request), projectId = idOf(request), b = asBody(request.body);
    return inTransaction(async (tx) => {
      const { edition: ed } = await assistantAccess(tx, userId, projectId, b.edition);
      const members = (await team(tx, projectId, idList(b.assistantIds, MAX_TEAM))).map((a) => a.id), { copies, cues } = await begin(tx, userId, projectId, ed.id, b);
      const t = { id: '', projectId, editionId: ed.id, title: null, prompt: optString(b, 'prompt', 15_000) || null, context: b.reads === undefined ? null : readContext(b.reads), leadId: readLead(b.leadId, members) } as ThreadRow;
      return estimate(tx, t, ed, b, { team: members, cues, said: copies.map((m) => ({ id: m.id, kind: m.kind, assistantId: m.assistantId ?? null, userId: m.userId ?? null, promptId: m.promptId ?? null, asLead: !!m.asLead, text: m.text, focus: m.focusCueId ?? null, removed: false, at: (m.createdAt as Date).getTime(), suggestions: m.suggestions })) });
    });
  });

  // ---- consumption: for whoever pays ---------------------------------------------------------------

  app.get('/api/projects/:id/ai-usage', auth, async (request): Promise<UsageView> => withDb(async (db) => {
    const userId = me(request), id = idOf(request);
    await assistantAccess(db, userId, id, undefined);
    if ((await projectOwner(db, id)) !== userId) throw new HttpError(403, 'owner_only', 'Only the project\'s owner sees what the assistants cost.');
    const { month, from, to } = monthRange((request.query as { month?: string }).month);
    // Who, which assistant and where; never what was said, nor whether it was said in private.
    const rows = await db.select({ projectId: aiRun.projectId, project: edition.title, userId: aiRun.userId, member: user.displayName, assistantId: aiRun.assistantId, assistant: assistant.nickname, model: aiRun.model, currency: aiRun.currency,
      prompts: sql<string>`COUNT(*)`, cost: sql<string>`SUM(${aiRun.cost})`, read: sql<string>`SUM(COALESCE(${aiRun.input}, 0) + COALESCE(${aiRun.cached}, 0) + COALESCE(${aiRun.cacheWrite}, 0))`, written: sql<string>`SUM(COALESCE(${aiRun.output}, 0))` })
      .from(aiRun).leftJoin(user, eq(user.id, aiRun.userId)).leftJoin(assistant, eq(assistant.id, aiRun.assistantId)).leftJoin(edition, and(eq(edition.projectId, aiRun.projectId), eq(edition.isOriginal, true)))
      .where(and(eq(aiRun.payerId, userId), gte(aiRun.createdAt, from), lt(aiRun.createdAt, to), sql`${aiRun.cost} IS NOT NULL`))
      .groupBy(aiRun.projectId, edition.title, aiRun.userId, user.displayName, aiRun.assistantId, assistant.nickname, aiRun.model, aiRun.currency);
    return { month, rows: rows.map((r) => ({ ...r, currency: r.currency as Currency, prompts: Number(r.prompts), cost: Number(r.cost), read: Number(r.read), written: Number(r.written) })), spent: await spentBy(db, userId, month), limits: await limitsOf(db, userId) };
  }));
  app.put('/api/me/ai-limits', { ...auth, bodyLimit: 1024 }, async (request) => withDb(async (db) => { await setLimits(db, me(request), request.body); return { limits: await limitsOf(db, me(request)) }; }));
}
export interface UsageRow { projectId: string | null; project: string | null; userId: string | null; member: string | null; assistantId: string | null; assistant: string | null; model: string; currency: Currency; prompts: number; cost: number; read: number; written: number }
export interface UsageView { month: string; rows: UsageRow[]; spent: Limits; limits: Limits }
