import { asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { inTransaction, withDb } from '../db/client.js';
import { aiMessage, aiThread, chapter, character, cue, lane, scene, segment, undoStep } from '../db/schema.js';
import { partRefs, type PartRef } from '../llm/refs.js';
import { REJECTION_MAX, needsOf, type Suggestion } from '../shared/suggestions.js';
import { assistantAccess } from './assistants.js';
import { authenticate } from './auth-routes.js';
import { checkId } from './access.js';
import { characterTextsIn, resolveEdition } from './editions.js';
import { markSuggested } from './cue-versions.js';
import { HttpError, badRequest, notFound } from './http.js';

/**
 * Accepting and rejecting what an assistant suggested. A suggestion is made by the same routes as a change by hand, called
 * with the person's own session: their role, the linked editions, undo and every check hold as they always do.
 */
const PERMISSION = { text: 'script.translate', script: 'script.edit', notes: 'notes.comment' } as const;
/** One that was being accepted when the server stopped is open again after this. */
const STUCK_MS = 60_000;

export function registerSuggestionRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate(), bodyLimit: 1024 };

  /** Changes one suggestion of a message, with the message locked. */
  async function change(messageId: string, no: number, f: (s: Suggestion) => Partial<Suggestion>): Promise<Suggestion> {
    return inTransaction(async (tx) => {
      const m = (await tx.select().from(aiMessage).where(eq(aiMessage.id, messageId)).limit(1).for('update'))[0], s = m?.suggestions?.find((x) => x.no === no);
      if (!m || m.removedAt || !s) throw notFound();
      const next = { ...s, ...f(s) };
      await tx.update(aiMessage).set({ suggestions: m.suggestions!.map((x) => (x === s ? next : x)), updatedAt: new Date() }).where(eq(aiMessage.id, messageId));
      return next;
    });
  }
  const isOpen = (s: Suggestion) => s.state === 'open' || (s.state === 'applying' && Date.now() - Date.parse(s.at ?? '') > STUCK_MS);

  /** `also`: states in which it may be changed besides open. */
  async function reach(request: FastifyRequest, ...also: Suggestion['state'][]) {
    const { id, no } = request.params as { id: string; no: string }, userId = request.account!.id;
    return withDb(async (db) => {
      const r = (await db.select({ m: aiMessage, t: aiThread }).from(aiMessage).innerJoin(aiThread, eq(aiThread.id, aiMessage.threadId)).where(eq(aiMessage.id, checkId(id))).limit(1))[0];
      if (!r || (r.t.kind === 'private' && r.t.userId !== userId)) throw notFound();
      if (r.t.kind === 'private') throw new HttpError(409, 'private_chat', 'Changes are made in a shared thread: take the suggestion there first.');
      const { access } = await assistantAccess(db, userId, r.t.projectId, r.t.editionId!), s = r.m.suggestions?.find((x) => x.no === Number(no));
      if (!s || r.m.removedAt) throw notFound();
      if (!access.can(PERMISSION[needsOf(s)])) throw new HttpError(403, 'forbidden', 'Your role does not allow this change.');
      if (!isOpen(s) && !also.includes(s.state)) throw new HttpError(409, 'not_open', s.state === 'invalid' ? 'This suggestion cannot be made.' : 'This suggestion was already decided.');
      return { m: r.m, t: r.t, s, userId };
    });
  }

  const headersOf = (request: FastifyRequest): Record<string, string> => {
    const { cookie, origin, host, 'user-agent': agent, 'x-undo-group': group, 'x-forwarded-for': from, 'x-forwarded-proto': proto } = request.headers;
    return Object.fromEntries(Object.entries({ cookie, origin, host, 'user-agent': agent, 'x-undo-group': group, 'x-forwarded-for': from, 'x-forwarded-proto': proto }).filter(([, v]) => v !== undefined)) as Record<string, string>;
  };
  /**
   * Takes an acceptance back: the steps it made are undone as with Undo, all or none, and the suggestion is open again.
   * Like there, only by who accepted it, while the steps are kept and nothing it made was changed since. `took`: for the
   * browser's list of steps.
   */
  async function takeBack(request: FastifyRequest, messageId: string, s: Suggestion, userId: string): Promise<{ suggestion: Suggestion; took: { steps: string[]; projectId: string; editionId: string | null } | null }> {
    if (s.by !== userId) throw new HttpError(403, 'not_yours', 'Only the person who accepted it can take it back.');
    await change(messageId, s.no, (x) => { if (x.state !== 'accepted') throw new HttpError(409, 'not_open', 'This suggestion was already decided.'); return { state: 'applying', at: new Date().toISOString() }; });
    try {
      const known = s.steps?.length ? await withDb((db) => db.select({ id: undoStep.id, undone: undoStep.undone, projectId: undoStep.projectId, editionId: undoStep.editionId }).from(undoStep).where(inArray(undoStep.id, s.steps!))) : [];
      if (!s.steps || known.length < s.steps.length) throw new HttpError(410, 'step_gone', 'It was accepted too long ago to be taken back. Change the script by hand.');
      // Undone with Undo already: then only the suggestion is left.
      const steps = s.steps.filter((id) => !known.find((x) => x.id === id)!.undone).reverse();
      if (steps.length) {
        const res = await app.inject({ method: 'POST', url: '/api/undo', headers: headersOf(request), remoteAddress: request.ip, payload: { steps } });
        if (res.statusCode >= 400) { let body: any = null; try { body = res.json(); } catch { /* none */ } throw new HttpError(res.statusCode, body?.error ?? 'failed', body?.error === 'changed_since' ? 'What it made was changed since, so it cannot be taken back.' : body?.message ?? 'It could not be taken back.'); }
      }
      return { suggestion: await change(messageId, s.no, () => ({ state: 'open', by: null, at: null, created: undefined, steps: undefined })), took: steps.length ? { steps, projectId: known[0]!.projectId, editionId: known[0]!.editionId } : null };
    } catch (e) { await change(messageId, s.no, () => ({ state: 'accepted', at: s.at })); throw e; }
  }

  app.post('/api/ai-messages/:id/suggestions/:no/reject', { ...auth, bodyLimit: 8192 }, async (request) => {
    const given = (request.body as { reason?: unknown } | null)?.reason ?? '';
    if (typeof given !== 'string' || given.length > REJECTION_MAX) throw badRequest('invalid_request', `A reason has at most ${REJECTION_MAX} characters.`);
    const rejection = given.replace(/\s+/g, ' ').trim();
    // One that is rejected already gets another reason; an accepted one is taken back first.
    const { m, s, userId } = await reach(request, 'rejected', 'accepted');
    const took = s.state === 'accepted' ? (await takeBack(request, m.id, s, userId)).took : null;
    return { took, suggestion: await change(m.id, s.no, (x) => { if (!isOpen(x) && x.state !== 'rejected') throw new HttpError(409, 'not_open', 'This suggestion was already decided.'); return { state: 'rejected', by: userId, at: new Date().toISOString(), rejection: rejection || undefined }; }) };
  });

  app.post('/api/ai-messages/:id/suggestions/:no/unaccept', auth, async (request) => {
    const { m, s, userId } = await reach(request, 'accepted');
    return s.state === 'accepted' ? takeBack(request, m.id, s, userId) : { suggestion: s, took: null };
  });

  /** Takes a rejection back: the suggestion is open again. */
  app.post('/api/ai-messages/:id/suggestions/:no/reopen', auth, async (request) => {
    const { m, s } = await reach(request, 'rejected');
    return { suggestion: await change(m.id, s.no, (x) => { if (!isOpen(x) && x.state !== 'rejected') throw new HttpError(409, 'not_open', 'This suggestion was already decided.'); return x.state === 'rejected' ? { state: 'open', by: null, at: null, rejection: undefined } : {}; }) };
  });

  app.post('/api/ai-messages/:id/suggestions/:no/accept', auth, async (request, reply) => {
    const { m, t, s, userId } = await reach(request, 'rejected'); // a rejected one without opening it first
    const told: unknown[] = [];
    const call = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>): Promise<any> => {
      const res = await app.inject({ method, url, headers: headersOf(request), remoteAddress: request.ip, ...(payload ? { payload } : {}) });
      let body: any = null;
      try { body = res.json(); } catch { /* none */ }
      if (res.statusCode >= 400) throw new HttpError(res.statusCode, body?.error ?? 'failed', body?.error === 'changed' ? 'This part was changed since the suggestion was made. Ask again, or change it by hand.' : body?.message ?? 'It could not be made.');
      const steps = res.headers['x-undo'];
      if (typeof steps === 'string') told.push(...(JSON.parse(decodeURIComponent(steps)) as unknown[]));
      return body;
    };
    await change(m.id, s.no, (x) => { if (!isOpen(x) && x.state !== 'rejected') throw new HttpError(409, 'not_open', 'This suggestion was already decided.'); return { state: 'applying', by: userId, at: new Date().toISOString() }; });
    let made: string | null;
    const since = new Date();
    try { made = await apply(call, m.suggestions!, s, t.projectId, t.editionId!); } catch (e) {
      // What was done before the failure stays, and can be undone.
      if (told.length) reply.header('x-undo', encodeURIComponent(JSON.stringify(told)));
      await change(m.id, s.no, () => (s.state === 'rejected' ? { state: 'rejected', by: s.by, at: s.at } : { state: 'open', by: null, at: null }));
      throw e;
    }
    // The cue's version says who suggested it.
    const words = s.part === 'cue' && (s.action === 'add' ? made : s.action === 'edit' && s.property === 'text' ? (told.at(-1) as { cueId?: string | null } | undefined)?.cueId : null);
    if (words) await inTransaction((tx) => markSuggested(tx, words, m.assistantId, since));
    if (told.length) reply.header('x-undo', encodeURIComponent(JSON.stringify(told)));
    return { suggestion: await change(m.id, s.no, () => ({ state: 'accepted', by: userId, at: new Date().toISOString(), rejection: undefined, steps: (told as { id: string }[]).map((x) => x.id), ...(made ? { created: `[${made.slice(-6)}]` } : {}) })) };
  });

  /** Lyrics are a kind of music cue. */
  const kindOf = (type: string | null) => (type === 'lyrics' ? { type: 'music', lyrics: true } : { type, lyrics: false });
  type Call = (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) => Promise<any>;
  /** Makes the change; gives the ID of what it added. */
  async function apply(call: Call, all: Suggestion[], s: Suggestion, projectId: string, editionId: string): Promise<string | null> {
    const real = (link: string): string => {
      if (!/^N\d+$/.test(link)) return link;
      const maker = all.find((x) => x.action === 'add' && x.newCode === link);
      if (maker?.created) return maker.created;
      throw new HttpError(409, 'needs_other', maker ? `This belongs to the new ${maker.part} of another suggestion: accept that one first.` : 'It names a part that is not in the script.');
    };
    const link = real(s.link), beside = real(s.beside), refs = await withDb((db) => partRefs(db, projectId, [link, beside]));
    const find = (code: string): PartRef => refs[code.slice(1, -1)] ?? (() => { throw new HttpError(409, 'gone', 'The part it names is no longer in the script.'); })();
    const personId = async (name: string): Promise<string> => withDb(async (db) => {
      const texts = await characterTextsIn(db, await resolveEdition(db, projectId, editionId));
      const id = [...texts].find(([, c]) => !c.removed && c.name.toLowerCase() === name.trim().toLowerCase())?.[0];
      if (!id || !(await db.select({ id: character.id }).from(character).where(eq(character.id, id)).limit(1)).length) throw new HttpError(409, 'gone', `There is no character called "${name}" any more.`);
      return id;
    });
    const cuesOf = (sceneId: string) => withDb((db) => db.select({ id: cue.id }).from(cue).innerJoin(lane, eq(lane.id, cue.laneId)).where(eq(cue.sceneId, sceneId)).orderBy(asc(cue.startMs), asc(lane.position), asc(cue.lyrics), asc(cue.id)));
    /** The scene, and the cue to stand after; `self` is on its way there. */
    const cuePlace = async (self?: string) => {
      const p = find(beside), sceneId = p.kind === 'scene' ? p.id : (await withDb((db) => db.select({ s: cue.sceneId }).from(cue).where(eq(cue.id, p.id)).limit(1)))[0]!.s;
      const list = (await cuesOf(sceneId)).map((c) => c.id).filter((c) => c !== self), at = list.indexOf(p.id);
      return { sceneId, afterCueId: p.kind === 'scene' ? list.at(-1) ?? null : s.place === 'before' ? list[at - 1] ?? null : p.id };
    };
    /** Where a chapter or segment stands in the end, counted without itself. */
    const goal = (theirs: number, mine: number | null) => (mine !== null && mine < theirs ? theirs - 1 : theirs) + (s.place === 'before' ? 0 : 1);
    const chapterAt = async (id: string) => (await withDb((db) => db.select({ p: chapter.position }).from(chapter).where(eq(chapter.id, id)).limit(1)))[0]!.p;
    const segmentAt = async (id: string) => (await withDb((db) => db.select({ p: segment.position, c: segment.chapterId }).from(segment).where(eq(segment.id, id)).limit(1)))[0]!;

    if (s.action === 'remove') { const p = find(link); await call('DELETE', `/api/${p.kind}s/${p.id}`); return null; }
    if (s.action === 'edit') {
      const p = find(link), url = `/api/${p.kind}s/${p.id}`;
      if (p.kind === 'scene') await call('PATCH', url, { label: s.value.trim() || null, base: { label: s.was || null } });
      else if (p.kind !== 'cue') await call('PATCH', url, { title: s.value.trim(), base: { title: s.was } });
      else if (s.property === 'text') await call('PATCH', url, { text: s.value, base: { text: s.was } });
      else if (s.property === 'type') await call('PATCH', url, { ...kindOf(s.value), base: kindOf(s.was) });
      else await call('PATCH', url, { characterId: await personId(s.value) });
      return null;
    }
    if (s.action === 'move') {
      const p = find(link);
      if (p.kind === 'cue') await call('POST', `/api/cues/${p.id}/move`, await cuePlace(p.id));
      else if (p.kind === 'chapter') await call('POST', `/api/chapters/${p.id}/move`, { position: goal(await chapterAt(find(beside).id), await chapterAt(p.id)) });
      else { const b = find(beside), own = await segmentAt(p.id), at = b.kind === 'chapter' ? null : await segmentAt(b.id);
        await call('POST', `/api/segments/${p.id}/move`, at ? { chapterId: at.c, position: goal(at.p, at.c === own.c ? own.p : null) } : { chapterId: b.id, position: 1000 }); }
      return null;
    }
    if (s.part === 'note') { const p = find(beside); await call('POST', `/api/projects/${projectId}/notes`, { type: s.type === 'task' ? 'task' : 'comment', textMd: s.value, target: { kind: p.kind, id: p.id } }); return null; }
    if (s.part === 'cue') {
      const { sceneId, afterCueId } = await cuePlace();
      return (await call('POST', `/api/scenes/${sceneId}/cues`, { ...(afterCueId ? { afterCueId } : {}), ...kindOf(s.type), text: s.value, ...(s.type === 'speech' && s.character ? { characterId: await personId(s.character) } : {}) })).created as string;
    }
    if (s.part === 'scene') {
      const b = find(beside), label = s.value.trim() || null;
      if (b.kind === 'segment') {
        // A new segment comes with a scene: while that one is empty, it is the one meant.
        const have = await withDb((db) => db.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, b.id)));
        if (s.beside !== beside && have.length === 1 && !(await cuesOf(have[0]!.id)).length) { if (label) await call('PATCH', `/api/scenes/${have[0]!.id}`, { label }); return have[0]!.id; }
        return (await call('POST', `/api/segments/${b.id}/scenes`, { label })).created as string;
      }
      return (await call('POST', `/api/segments/${b.segmentId}/scenes`, { label, [s.place === 'before' ? 'beforeSceneId' : 'afterSceneId']: b.id })).created as string;
    }
    if (s.part === 'segment') {
      const b = find(beside), at = b.kind === 'chapter' ? null : await segmentAt(b.id), chapterId = at ? at.c : b.id;
      const id = (await call('POST', `/api/chapters/${chapterId}/segments`, { title: s.value.trim() })).created as string;
      if (at) await call('POST', `/api/segments/${id}/move`, { chapterId, position: goal(at.p, null) });
      return id;
    }
    const id = (await call('POST', `/api/projects/${projectId}/chapters`, { title: s.value.trim(), edition: editionId })).created as string;
    if (beside) await call('POST', `/api/chapters/${id}/move`, { position: goal(await chapterAt(find(beside).id), null) });
    return id;
  }
}
