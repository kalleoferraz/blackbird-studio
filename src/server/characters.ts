import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { inTransaction, withDb, type Tx, type Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { touchProject } from '../db/touch.js';
import { chapter, character, characterEdition, cue, editionMemberCharacter, lane, scene, segment, user } from '../db/schema.js';
import { characterTextsIn, resolveEdition, voiceIn, voicesOfCharacter } from './editions.js';
import { COLOUR_PATTERN, nextColour } from '../shared/palette.js';
import { accessTo, accessToEntity, checkId, editionAccess, requireAny } from './access.js';
import { deleteTargetNotes } from './notes.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, optBool, optString, reqString } from './http.js';
import { parseVoiceSettings, retireVoice } from '../voice/character-voice.js';
import { elevenLabs } from '../voice/elevenlabs.js';

const FOLDER_MAX = 30;

/** A folder name for a character: unsafe characters removed, at most 30 characters, a number on collision. */
export function folderName(name: string, taken: readonly string[]): string {
  const clean =
    name
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[. ]+|[. ]+$/g, '')
      .slice(0, FOLDER_MAX)
      .trim() || 'character';
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(clean.toLowerCase())) return clean;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` ${n}`;
    const candidate = clean.slice(0, FOLDER_MAX - suffix.length).trim() + suffix;
    if (!lower.has(candidate.toLowerCase())) return candidate;
  }
  return clean + newUlid().slice(-4);
}

export async function createCharacter(
  tx: Tx,
  projectId: string,
  input: { name: string; colour?: string; description?: string | null; isNarrator?: boolean },
): Promise<typeof character.$inferSelect> {
  const existing = await tx
    .select({ folder: character.folder, defaultColour: character.defaultColour })
    .from(character)
    .where(eq(character.projectId, projectId));
  const now = new Date();
  const row = {
    id: newUlid(),
    projectId,
    name: input.name,
    isNarrator: input.isNarrator ?? false,
    defaultColour: input.colour ?? nextColour(existing.map((e) => e.defaultColour)),
    pictureAssetId: null,
    description: input.description ?? null,
    voiceId: null,
    voiceName: null,
    voiceSource: null,
    voiceDirection: null,
    voiceSettings: null,
    folder: folderName(input.name, existing.map((e) => e.folder)),
    createdAt: now,
    updatedAt: now,
  };
  await tx.insert(character).values(row);
  return row;
}

export function characterView(c: typeof character.$inferSelect, usage?: { cues: number; segments: number }) {
  return {
    id: c.id,
    name: c.name,
    isNarrator: c.isNarrator,
    colour: c.defaultColour,
    description: c.description,
    folder: c.folder,
    pictureAssetId: c.pictureAssetId,
    voice: c.voiceId ? { id: c.voiceId, name: c.voiceName ?? '', source: c.voiceSource } : null,
    voiceDirection: c.voiceDirection,
    voiceSettings: c.voiceSettings ?? null,
    ...(usage ? { usage } : {}),
  };
}

async function usageOf(q: Q, characterId: string): Promise<{ cues: number; segments: number }> {
  const rows = await q
    .select({ cues: sql<number>`COUNT(${cue.id})`, segments: sql<number>`COUNT(DISTINCT ${scene.segmentId})` })
    .from(cue)
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .where(eq(cue.characterId, characterId));
  return { cues: Number(rows[0]?.cues ?? 0), segments: Number(rows[0]?.segments ?? 0) };
}

export function registerCharacterRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.get('/api/projects/:id/characters', auth, async (request) => {
    const projectId = checkId((request.params as { id: string }).id);
    const wanted = (request.query as { edition?: string }).edition;
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, projectId);
      const ed = await resolveEdition(db, projectId, wanted);
      await editionAccess(db, request.account!.id, projectId, ed.id);
      const texts = await characterTextsIn(db, ed);
      const rows = await db
        .select()
        .from(character)
        .where(eq(character.projectId, projectId))
        .orderBy(desc(character.isNarrator), asc(character.createdAt), asc(character.id));
      const counts = await db
        .select({ characterId: cue.characterId, cues: sql<number>`COUNT(${cue.id})` })
        .from(cue)
        .innerJoin(scene, eq(scene.id, cue.sceneId))
        .innerJoin(segment, eq(segment.id, scene.segmentId))
        .innerJoin(chapter, eq(chapter.id, segment.chapterId))
        .where(and(eq(chapter.projectId, projectId), eq(chapter.editionId, ed.id)))
        .groupBy(cue.characterId);
      const cueCount = new Map(counts.map((c) => [c.characterId, Number(c.cues)]));
      // Each edition chooses its own voice per character (the original's is on the character row).
      const voices = new Map<string, { id: string; name: string; source: string | null } | null>();
      if (!ed.isOriginal) for (const r of rows) { const v = await voiceIn(db, r.id, ed); voices.set(r.id, v ? { id: v.voiceId, name: v.voiceName ?? v.voiceId, source: v.voiceSource } : null); }
      return {
        edition: ed.id,
        editionIsOriginal: ed.isOriginal,
        characters: rows.map((r) => {
          const t = texts.get(r.id);
          return {
            ...characterView(r), ...(t ? { name: t.name, description: t.description, toTranslate: t.toTranslate } : {}),
            ...(ed.isOriginal ? {} : { voice: voices.get(r.id) ?? null }),
            cueCount: cueCount.get(r.id) ?? 0,
          };
        }),
      };
    });
  });

  /** The character's voice list, and the voice an edition uses. */
  app.get('/api/characters/:id/voices', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      const access = await accessToEntity(db, request.account!.id, 'character', id);
      const ed = await resolveEdition(db, access.projectId, (request.query as { edition?: string }).edition);
      const chosen = await voiceIn(db, id, ed);
      return { voices: await voicesOfCharacter(db, id), chosen: chosen?.voiceId ?? null, editionIsOriginal: ed.isOriginal };
    });
  });

  /** Chooses, for one edition, a voice from the character's list (null: none). A later change in the source is not passed down. */
  app.put('/api/characters/:id/edition-voice', { ...auth, bodyLimit: 1024 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const voiceId = body.voiceId === null ? null : reqString(body, 'voiceId', 64);
    return inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'character', id, { need: 'voices.manage' });
      const ed = await resolveEdition(tx, access.projectId, body.edition ?? (request.query as { edition?: string }).edition);
      const v = voiceId ? (await voicesOfCharacter(tx, id)).find((x) => x.voiceId === voiceId) : null;
      if (voiceId && !v) throw new HttpError(404, 'not_found', 'That voice is not in the character\'s list.');
      const set = { voiceId: v?.voiceId ?? null, voiceName: v?.voiceName ?? null, voiceSource: v?.voiceSource ?? null };
      if (ed.isOriginal) await tx.update(character).set({ ...set, updatedAt: new Date() }).where(eq(character.id, id));
      else {
        const texts = (await characterTextsIn(tx, ed)).get(id)!;
        await tx.insert(characterEdition).values({ characterId: id, editionId: ed.id, name: texts.name, description: texts.description, toTranslate: texts.toTranslate, ...set, updatedAt: new Date() })
          .onDuplicateKeyUpdate({ set: { ...set, updatedAt: new Date() } });
      }
      await touchProject(tx, access.projectId, request.account!.id);
      return { chosen: set.voiceId };
    });
  });

  app.post('/api/projects/:id/characters', { ...auth, bodyLimit: 16384 }, async (request, reply) => {
    const projectId = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const name = reqString(body, 'name', 100);
    const colour = optString(body, 'colour', 7);
    if (colour !== undefined && (colour === null || !COLOUR_PATTERN.test(colour))) throw badRequest('invalid_colour');
    const description = optString(body, 'description', 20000, { allowNull: true });
    const created = await inTransaction(async (tx) => {
      await accessTo(tx, request.account!.id, projectId, { need: 'characters.edit' });
      const row = await createCharacter(tx, projectId, { name, colour: colour ?? undefined, description });
      await touchProject(tx, projectId, request.account!.id);
      return row;
    });
    return reply.code(201).send(characterView(created));
  });

  app.patch('/api/characters/:id', { ...auth, bodyLimit: 16384 }, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const name = 'name' in body ? reqString(body, 'name', 100) : undefined;
    const colour = optString(body, 'colour', 7);
    if (colour !== undefined && (colour === null || !COLOUR_PATTERN.test(colour))) throw badRequest('invalid_colour');
    const description = optString(body, 'description', 20000, { allowNull: true });
    const updateLanes = optBool(body, 'updateLanes') ?? false;
    const voiceDirection = optString(body, 'voiceDirection', 2000, { allowNull: true });
    const voiceSettings = 'voiceSettings' in body ? parseVoiceSettings(body.voiceSettings) : undefined;
    const toTranslate = optBool(body, 'toTranslate');
    const wantedEdition = body.edition ?? (request.query as { edition?: string }).edition;
    return inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'character', id);
      const current = (await tx.select().from(character).where(eq(character.id, id)).limit(1))[0]!;
      const ed = wantedEdition === undefined ? null : await resolveEdition(tx, access.projectId, wantedEdition);
      // A translator may translate a character's name and description in an edition, nothing else.
      const translating = !!ed && !ed.isOriginal && Object.keys(body).every((k) => ['name', 'description', 'toTranslate', 'edition'].includes(k));
      requireAny(access, translating ? ['characters.edit', 'script.translate'] : ['characters.edit']);
      let translated: { name?: string; description?: string | null; toTranslate?: boolean } | null = null;
      if (ed && !ed.isOriginal) {
        // Name and description belong to the edition; the character row (and its folder) keep the original's.
        const texts = (await characterTextsIn(tx, ed)).get(id)!;
        const next = {
          name: name ?? texts.name,
          description: description !== undefined ? description : texts.description,
          // Editing the texts translates them; the flag can also be set or cleared directly.
          toTranslate: toTranslate ?? (name !== undefined || description !== undefined ? false : texts.toTranslate),
        };
        await tx.insert(characterEdition).values({ characterId: id, editionId: ed.id, ...next, updatedAt: new Date() })
          .onDuplicateKeyUpdate({ set: { ...next, updatedAt: new Date() } });
        translated = next;
      }
      const set: Partial<typeof character.$inferInsert> = { updatedAt: new Date() };
      if (!translated && name !== undefined && name !== current.name) {
        set.name = name;
        const others = await tx
          .select({ folder: character.folder, id: character.id })
          .from(character)
          .where(eq(character.projectId, access.projectId));
        set.folder = folderName(name, others.filter((o) => o.id !== id).map((o) => o.folder));
      }
      if (colour) set.defaultColour = colour;
      if (!translated && description !== undefined) set.description = description;
      if (voiceDirection !== undefined) set.voiceDirection = voiceDirection || null;
      if (voiceSettings !== undefined) set.voiceSettings = voiceSettings;
      await tx.update(character).set(set).where(eq(character.id, id));
      if (colour && updateLanes) {
        await tx.update(lane).set({ colour, updatedAt: new Date() }).where(eq(lane.characterId, id));
      }
      await touchProject(tx, access.projectId, request.account!.id);
      const view = characterView((await tx.select().from(character).where(eq(character.id, id)).limit(1))[0]!);
      return translated ? { ...view, name: translated.name, description: translated.description, toTranslate: translated.toTranslate } : view;
    });
  });

  app.delete('/api/characters/:id', auth, async (request) => {
    const id = checkId((request.params as { id: string }).id);
    return inTransaction(async (tx) => {
      const access = await accessToEntity(tx, request.account!.id, 'character', id, { need: 'characters.edit' });
      const current = (await tx.select().from(character).where(eq(character.id, id)).limit(1))[0]!;
      if (current.isNarrator) throw new HttpError(400, 'narrator_required', 'The Narrator cannot be removed.');
      const assigned = await tx.select({ u: user.displayName }).from(editionMemberCharacter).innerJoin(user, eq(user.id, editionMemberCharacter.userId)).where(eq(editionMemberCharacter.characterId, id));
      if (assigned.length) throw new HttpError(409, 'assigned', `${assigned.map((a) => a.u).join(', ')} ${assigned.length === 1 ? 'is a voice actor' : 'are voice actors'} for this character. Change that in the members table first.`);
      const usage = await usageOf(tx, id);
      if (usage.cues > 0) {
        throw new HttpError(409, 'in_use', `Used by ${usage.cues} cue${usage.cues === 1 ? '' : 's'} in ${usage.segments} segment${usage.segments === 1 ? '' : 's'}.`, { usage });
      }
      await tx.delete(lane).where(eq(lane.characterId, id)); // lanes left empty by earlier edits
      await deleteTargetNotes(tx, 'character', [id]); // the character's notes go with it
      await tx.delete(character).where(and(eq(character.id, id)));
      await touchProject(tx, access.projectId, request.account!.id);
      return current;
    }).then(async (gone) => {
      // Its voice stays in the ElevenLabs account, renamed as unused when the app created it.
      if (gone.voiceId) {
        try { const { client } = await elevenLabs(); await withDb((db) => retireVoice(db, client, gone, request.log)); } catch { /* no key */ }
      }
      return { ok: true };
    });
  });
}
