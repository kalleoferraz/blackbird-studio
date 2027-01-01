import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { inTransaction, withDb, type Q } from '../db/client.js';
import { newUlid, ULID_PATTERN } from '../db/ids.js';
import { aiThread, assistant, edition, project, type AssistantContext } from '../db/schema.js';
import { loadStory, sizesOf } from '../llm/context.js';
import { projectModels } from '../llm/settings.js';
import { getUserSetting, putUserSetting } from '../settings/settings.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { flagOf } from './edition-routes.js';
import { editionsOf, resolveEdition } from './editions.js';
import { costsHidden } from './spending.js';
import { HttpError, asBody, badRequest, notFound, optString, reqString } from './http.js';
import { languageProfile } from '../shared/languages.js';
import type { Price } from '../shared/llm.js';
import { listModels, type ModelView } from './models.js';
import { projectOwner } from './owner.js';

/**
 * The AI assistants of a media project (Bible, decision log 2026-12-25). Its owner sets them up: nickname, model, prompt
 * and context. Everyone who may use them sees the nickname and the model; the prompts are the owner's.
 */

/** What the owner tells all assistants, in every project they own (`user_setting`). */
export const AI_GENERAL_PROMPT = 'AI_GENERAL_PROMPT';
export const MAX_ASSISTANT_PROMPT = 15_000;
const PROMPT_MAX = MAX_ASSISTANT_PROMPT;

export type AssistantRow = typeof assistant.$inferSelect;
export interface AssistantView {
  id: string; nickname: string; colour: string;
  model: { id: string; name: string; provider: string; /** Its list price; null also where the project hides prices from the reader. */ price: Price | null } | null;
  /** Why it cannot answer now; null when it can. */
  problem: string | null;
  /** Only for the project's owner. */
  prompt?: string;
}

/** The project's owner, or a 403: only they set the assistants up. */
async function ownerOnly(q: Q, userId: string, projectId: string): Promise<void> {
  await accessTo(q, userId, projectId, { need: 'assistants.use' });
  if ((await projectOwner(q, projectId)) !== userId) throw new HttpError(403, 'owner_only', 'Only the project\'s owner sets up the assistants.');
}

/** Access of someone who may use the assistants in an edition, with that edition. */
export async function assistantAccess(q: Q, userId: string, projectId: string, wantedEdition: unknown) {
  await accessTo(q, userId, projectId); // a stranger learns nothing, not even about editions
  const ed = await resolveEdition(q, projectId, wantedEdition);
  const access = await accessTo(q, userId, projectId, { edition: ed.id, need: 'assistants.use' });
  return { access, edition: ed };
}

/** The assistant with the model it answers with, or why it cannot. `models`: those the project can use (projectModels). */
export function readiness(a: Pick<AssistantRow, 'modelId'>, models: ModelView[], all: ModelView[]): { model: ModelView | null; problem: string | null } {
  const usable = models.find((m) => m.id === a.modelId);
  if (usable) return { model: usable, problem: null };
  const known = all.find((m) => m.id === a.modelId) ?? null;
  if (!known) return { model: null, problem: 'Its model is no longer offered: the project\'s owner chooses another.' };
  if (!known.enabled || !known.price) return { model: known, problem: `${known.name} is not made available by the admin.` };
  return { model: known, problem: `${known.name} is not available: the project's owner sets the key and the models in Integrations.` };
}

export async function assistantsOf(q: Q, projectId: string, forOwner: boolean, hideCosts: boolean): Promise<AssistantView[]> {
  const rows = await q.select().from(assistant).where(and(eq(assistant.projectId, projectId), isNull(assistant.removedAt))).orderBy(asc(assistant.createdAt), asc(assistant.id));
  if (!rows.length) return [];
  const all = await listModels(q), usable = await projectModels(q, projectId);
  return rows.map((a) => {
    const { model, problem } = readiness(a, usable, all);
    return { id: a.id, nickname: a.nickname, colour: a.colour, model: model && { id: model.id, name: model.name, provider: model.provider, price: hideCosts ? null : model.price }, problem, ...(forOwner ? { prompt: a.prompt } : {}) };
  });
}

/** What the talks of assistants read when nothing was chosen: the characters' profiles and the script's index. */
export const NO_CONTEXT: AssistantContext = { script: false, parts: [], documents: [] };
/** What a talk reads, as the browser sends it. */
export function readContext(v: unknown): AssistantContext {
  const b = asBody(v);
  const list = (x: unknown) => { if (x !== undefined && (!Array.isArray(x) || x.length > 2000)) throw badRequest('invalid_context'); return (x ?? []) as unknown[]; };
  const parts = list(b.parts).map((p) => {
    const { kind, id } = asBody(p);
    if ((kind !== 'chapter' && kind !== 'segment' && kind !== 'scene') || typeof id !== 'string' || !ULID_PATTERN.test(id)) throw badRequest('invalid_context');
    return { kind, id } as AssistantContext['parts'][number];
  });
  const documents = list(b.documents).map((d) => checkId(d)), hidden = list(b.hidden).map((d) => checkId(d));
  return { script: b.script === true, parts: b.script === true ? [] : parts, documents, ...(b.notes === true ? { notes: true } : {}), ...(b.characters === false ? { characters: false } : {}), ...(b.index === false ? { index: false } : {}), ...(hidden.length ? { hidden } : {}) };
}

export function registerAssistantRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };
  const write = { ...auth, bodyLimit: 512 * 1024 };
  const me = (request: { account?: { id: string } }) => request.account!.id;
  const idOf = (request: { params: unknown }) => checkId((request.params as { id: string }).id);

  /** The overview: the assistants, and for the owner their settings, the models to choose from and the shared prompts. */
  const overview = (userId: string, projectId: string) => withDb(async (db) => {
    const owner = (await projectOwner(db, projectId)) === userId;
    const assistants = await assistantsOf(db, projectId, owner, await costsHidden(db, userId, projectId));
    if (!owner) return { owner, assistants };
    const row = (await db.select({ p: project.aiPrompt }).from(project).where(eq(project.id, projectId)).limit(1))[0];
    // Their other projects that have assistants, to take them over from.
    const others = await db.selectDistinct({ id: project.id, title: edition.title }).from(project).innerJoin(assistant, and(eq(assistant.projectId, project.id), isNull(assistant.removedAt)))
      .innerJoin(edition, and(eq(edition.projectId, project.id), eq(edition.isOriginal, true))).where(and(eq(project.ownerUserId, userId), ne(project.id, projectId))).orderBy(asc(edition.title));
    return { owner, assistants, others, models: await projectModels(db, projectId), prompts: { general: (await getUserSetting(db, userId, AI_GENERAL_PROMPT)) ?? '', project: row?.p ?? '',
      editions: (await editionsOf(db, projectId)).map((e) => ({ id: e.id, title: e.title, nickname: e.nickname, languageLabel: languageProfile(e.language)?.label ?? e.language.toUpperCase(), flag: flagOf(e.language), prompt: e.aiPrompt ?? '' })) } };
  });

  app.get('/api/projects/:id/assistants', auth, async (request) => {
    const id = idOf(request);
    await withDb((db) => assistantAccess(db, me(request), id, (request.query as { edition?: string }).edition));
    return overview(me(request), id);
  });

  /** What there is to read in an edition, with sizes in tokens, for choosing a context and seeing its price. */
  app.get('/api/projects/:id/assistants/context', auth, async (request) => {
    const id = idOf(request);
    return withDb(async (db) => {
      const { edition } = await assistantAccess(db, me(request), id, (request.query as { edition?: string }).edition);
      const owner = await projectOwner(db, id);
      const opened = String((request.query as { hidden?: unknown }).hidden ?? '').split(',').filter((x) => ULID_PATTERN.test(x)).slice(0, 200);
      return sizesOf(await loadStory(db, edition, opened), (owner && (await getUserSetting(db, owner, AI_GENERAL_PROMPT))) ?? '', opened);
    });
  });

  const nicknameFree = async (q: Q, projectId: string, nickname: string, except?: string) => {
    const rows = await q.select({ id: assistant.id, n: assistant.nickname }).from(assistant).where(and(eq(assistant.projectId, projectId), isNull(assistant.removedAt)));
    if (rows.some((r) => r.id !== except && r.n.toLowerCase() === nickname.toLowerCase())) throw new HttpError(409, 'nickname_taken', `There is already an assistant called ${nickname}.`);
  };
  const readColour = (v: unknown) => { if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw badRequest('invalid_colour'); return v; };
  const readModel = async (q: Q, projectId: string, v: unknown) => {
    const modelId = checkId(v);
    if (!(await projectModels(q, projectId)).some((m) => m.id === modelId)) throw new HttpError(409, 'model_unavailable', 'This model is not available in the project: check the key and the models in Integrations.');
    return modelId;
  };

  app.post('/api/projects/:id/assistants', write, async (request, reply) => {
    const projectId = idOf(request), b = asBody(request.body);
    const nickname = reqString(b, 'nickname', 60), colour = readColour(b.colour), prompt = optString(b, 'prompt', PROMPT_MAX) ?? '';
    const now = new Date(), id = newUlid();
    await inTransaction(async (tx) => {
      await ownerOnly(tx, me(request), projectId);
      await nicknameFree(tx, projectId, nickname);
      await tx.insert(assistant).values({ id, projectId, nickname, colour, modelId: await readModel(tx, projectId, b.modelId), prompt, context: NO_CONTEXT, createdAt: now, updatedAt: now });
    });
    return reply.code(201).send({ id, ...(await overview(me(request), projectId)) });
  });

  // Takes over the assistants of another project of the same owner, whose nicknames are not there yet.
  app.post('/api/projects/:id/assistants/copy', write, async (request) => {
    const projectId = idOf(request), from = checkId(asBody(request.body).fromProjectId);
    await inTransaction(async (tx) => {
      await ownerOnly(tx, me(request), projectId);
      await ownerOnly(tx, me(request), from);
      const theirs = await tx.select().from(assistant).where(and(eq(assistant.projectId, from), isNull(assistant.removedAt))).orderBy(asc(assistant.createdAt));
      const have = new Set((await tx.select({ n: assistant.nickname }).from(assistant).where(and(eq(assistant.projectId, projectId), isNull(assistant.removedAt)))).map((r) => r.n.toLowerCase()));
      const at = Date.now();
      const rows = theirs.filter((a) => !have.has(a.nickname.toLowerCase())).map((a, i) => ({ id: newUlid(), projectId, nickname: a.nickname, colour: a.colour, modelId: a.modelId, prompt: a.prompt,
        context: NO_CONTEXT, createdAt: new Date(at + i), updatedAt: new Date(at) }));
      if (rows.length) await tx.insert(assistant).values(rows);
    });
    return overview(me(request), projectId);
  });

  app.put('/api/projects/:id/assistants/prompts', write, async (request) => {
    const projectId = idOf(request), b = asBody(request.body);
    const general = optString(b, 'general', PROMPT_MAX), own = optString(b, 'project', PROMPT_MAX);
    const ofEditions = b.editions === undefined ? {} : asBody(b.editions), editions = Object.keys(ofEditions).slice(0, 200).map((id) => ({ id: checkId(id), prompt: optString(ofEditions, id, PROMPT_MAX) ?? '' }));
    await inTransaction(async (tx) => {
      await ownerOnly(tx, me(request), projectId);
      if (general !== undefined) await putUserSetting(tx, me(request), AI_GENERAL_PROMPT, general || null);
      if (own !== undefined) await tx.update(project).set({ aiPrompt: own || null }).where(eq(project.id, projectId));
      const here = new Set((await editionsOf(tx, projectId)).map((e) => e.id));
      if (editions.some((e) => !here.has(e.id))) throw notFound();
      // `updatedAt` stays: nothing in the edition itself was edited.
      for (const e of editions) await tx.update(edition).set({ aiPrompt: e.prompt || null, updatedAt: sql`${edition.updatedAt}` }).where(eq(edition.id, e.id));
    });
    return overview(me(request), projectId);
  });

  const mine = async (q: Q, userId: string, id: string): Promise<AssistantRow> => {
    const row = (await q.select().from(assistant).where(and(eq(assistant.id, id), isNull(assistant.removedAt))).limit(1))[0];
    if (!row) throw notFound();
    await ownerOnly(q, userId, row.projectId);
    return row;
  };

  app.patch('/api/assistants/:id', write, async (request) => {
    const id = idOf(request), b = asBody(request.body);
    const projectId = await inTransaction(async (tx) => {
      const row = await mine(tx, me(request), id);
      const set: Partial<typeof assistant.$inferInsert> = { updatedAt: new Date() };
      if ('nickname' in b) { set.nickname = reqString(b, 'nickname', 60); await nicknameFree(tx, row.projectId, set.nickname, id); }
      if ('colour' in b) set.colour = readColour(b.colour);
      if ('modelId' in b && b.modelId !== row.modelId) set.modelId = await readModel(tx, row.projectId, b.modelId);
      if ('prompt' in b) set.prompt = optString(b, 'prompt', PROMPT_MAX) ?? '';
      await tx.update(assistant).set(set).where(eq(assistant.id, id));
      return row.projectId;
    });
    return overview(me(request), projectId);
  });

  app.delete('/api/assistants/:id', auth, async (request) => {
    const id = idOf(request);
    const projectId = await inTransaction(async (tx) => {
      const row = await mine(tx, me(request), id);
      await tx.update(assistant).set({ removedAt: new Date(), updatedAt: new Date() }).where(eq(assistant.id, id));
      await tx.delete(aiThread).where(and(eq(aiThread.assistantId, id), eq(aiThread.kind, 'private'))); // the private chats go with it; what they cost stays recorded
      return row.projectId;
    });
    return overview(me(request), projectId);
  });
}
