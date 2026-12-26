import { characterTextsIn, editionsOf, resolveEdition } from '../server/editions.js';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { connect } from '../db/connection.js';
import { drizzle } from 'drizzle-orm/mysql2';
import { newUlid } from '../db/ids.js';
import { asset, chapter, character, clip, cue, lane, note, project, segment, scene, snapshot, generation, cueSfx, voiceExclusion, reference, document, documentGroup, aiThread, aiThreadAssistant, aiThreadCue, assistant, llmModel } from '../db/schema.js';
import type { Q } from '../db/client.js';
import { messagesOf, runsOf } from '../server/prompts.js';
import { buildEditionFiles, buildSnapshotFiles, type Rows } from './build.js';
import type { VersionStore } from './version-store.js';

export interface SnapshotResult {
  id: string | null;
  sha: string | null;
  revision: number;
  /** True when nothing had changed against the repository, so no commit was made. */
  unchanged: boolean;
}

/**
 * The AI part of a snapshot: assistants, shared threads and the private chats of the project's owner, whose repository it
 * goes to. Another member's private chats are theirs alone and never leave the app this way.
 */
async function aiRows(q: Q, projectId: string, ownerId: string | null): Promise<NonNullable<Rows['ai']>> {
  const threads = await q.select().from(aiThread).where(and(eq(aiThread.projectId, projectId), or(eq(aiThread.kind, 'shared'), ...(ownerId ? [eq(aiThread.userId, ownerId)] : [])))).orderBy(asc(aiThread.createdAt), asc(aiThread.id));
  const ids = threads.map((t) => t.id);
  const team = ids.length ? await q.select().from(aiThreadAssistant).where(inArray(aiThreadAssistant.threadId, ids)) : [];
  const cues = ids.length ? await q.select().from(aiThreadCue).where(inArray(aiThreadCue.threadId, ids)) : [];
  const out: NonNullable<Rows['ai']>['threads'] = [];
  const wrote = new Set<string | null>();
  for (const t of threads) {
    const messages = await messagesOf(q, t.id), runs = await runsOf(q, messages.filter((m) => m.kind === 'assistant').map((m) => m.id));
    for (const m of messages) wrote.add(m.assistantId);
    out.push({ ...t, assistantIds: team.filter((x) => x.threadId === t.id).map((x) => x.assistantId).sort(), cueIds: cues.filter((x) => x.threadId === t.id).map((x) => x.cueId).sort(),
      messages: messages.map((m) => { const r = runs.get(m.id); return { ...m, ...(r ? { run: { provider: r.provider, model: r.model, input: r.input, cached: r.cached, cacheWrite: r.cacheWrite, output: r.output, reasoning: r.reasoning, webSearches: r.webSearches, currency: r.currency, cost: r.cost, costParts: r.costParts, guessed: r.guessed } } : {}) }; }) });
  }
  const bots = await q.select({ a: assistant, provider: llmModel.provider, model: llmModel.model }).from(assistant).leftJoin(llmModel, eq(llmModel.id, assistant.modelId)).where(eq(assistant.projectId, projectId)).orderBy(asc(assistant.createdAt), asc(assistant.id));
  return { assistants: bots.filter(({ a }) => !a.removedAt || wrote.has(a.id)).map(({ a, provider, model }) => ({ ...a, model: provider && model ? { provider, model } : null })), threads: out };
}

/** Reads the whole project in one consistent read-only view; returns its rows and the revision. */
export async function readProjectRows(projectId: string): Promise<{ rows: Rows; editions: { folder: string; rows: Rows }[]; revision: number; title: string; folder: string } | null> {
  const conn = await connect();
  try {
    const db = drizzle(conn);
    // Drizzle's transaction options produce invalid SQL for this, so the transaction is opened by hand.
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    try {
      const tx = db;
      return await (async () => {
        const p = (await tx.select().from(project).where(eq(project.id, projectId)).limit(1))[0];
        if (!p) return null;
        // The original edition's script (the other editions are written beside it; Bible, section 5, Editions).
        const ed = await resolveEdition(tx, projectId, undefined).catch(() => null);
        const characters = await tx.select().from(character).where(eq(character.projectId, projectId));
        const allNotes = await tx.select().from(note).where(and(eq(note.projectId, projectId), undefined));
        const story = async (editionId: string | null) => {
          const chapters = await tx.select().from(chapter).where(editionId ? eq(chapter.editionId, editionId) : eq(chapter.projectId, projectId)).orderBy(asc(chapter.position));
          const cIds = chapters.map((c) => c.id);
          const segments = cIds.length ? await tx.select().from(segment).where(inArray(segment.chapterId, cIds)) : [];
          const sIds = segments.map((s) => s.id);
          const scenes = sIds.length ? await tx.select().from(scene).where(inArray(scene.segmentId, sIds)) : [];
          const lanes = sIds.length ? await tx.select().from(lane).where(inArray(lane.segmentId, sIds)) : [];
          const gIds = scenes.map((s) => s.id);
          const cues = gIds.length ? await tx.select().from(cue).where(inArray(cue.sceneId, gIds)) : [];
          const qIds = cues.map((q) => q.id);
          const clips = qIds.length ? await tx.select().from(clip).where(inArray(clip.cueId, qIds)) : [];
          // Notes on parts of the script count only in their own edition; notes on anything else in every one.
          const mine = new Set([...cIds, ...sIds, ...gIds, ...qIds]);
          const notes = allNotes.filter((n) => {
            const part = n.chapterId ?? n.segmentId ?? n.sceneId ?? n.cueId;
            if (part) return mine.has(part);
            if (n.rootNoteId) { const root = allNotes.find((r) => r.id === n.rootNoteId); const rp = root && (root.chapterId ?? root.segmentId ?? root.sceneId ?? root.cueId); return !rp || mine.has(rp); }
            return true;
          });
          return { chapters, segments, scenes, lanes, cues, clips, notes };
        };
        const { chapters, segments, scenes, lanes, cues, clips, notes } = await story(ed?.id ?? null);
        const assets = await tx.select().from(asset).where(eq(asset.projectId, projectId));
        const generations = await tx.select().from(generation).where(eq(generation.projectId, projectId));
        const sfx = cues.length ? await tx.select().from(cueSfx).where(inArray(cueSfx.cueId, cues.map((q) => q.id))) : [];
        const voiceExclusions = await tx.select().from(voiceExclusion).where(eq(voiceExclusion.projectId, projectId));
        const references = await tx.select().from(reference).where(eq(reference.projectId, projectId));
        const documentGroups = await tx.select().from(documentGroup).where(eq(documentGroup.projectId, projectId));
        const documents = await tx.select().from(document).where(eq(document.projectId, projectId));
        const rows: Rows = { project: p, characters, chapters, segments, scenes, lanes, cues, clips, notes, references, documentGroups, documents, assets, generations, sfx, voiceExclusions, ai: await aiRows(tx, projectId, p.ownerUserId) };
        // Every other edition: its own script, chapters and references, under Editions/{lang} - {title}/.
        const editions: { folder: string; rows: Rows }[] = [];
        for (const e of await editionsOf(tx, projectId)) {
          if (e.id === ed?.id || !e.folder) continue;
          const st = await story(e.id);
          const texts = await characterTextsIn(tx, e);
          const chars = characters.map((c) => ({ ...c, name: texts.get(c.id)?.name ?? c.name, description: texts.get(c.id)?.description ?? c.description }));
          editions.push({ folder: e.folder, rows: { ...rows, ...st, characters: chars, project: { ...p, title: e.title, subtitle: e.subtitle, language: e.language } } });
        }
        return { rows, editions, revision: Number(p.revision), title: p.title, folder: p.repoFolder ?? '' };
      })();
    } finally {
      await conn.query('COMMIT');
    }
  } finally {
    await conn.end();
  }
}

export async function saveSnapshot(store: VersionStore, projectId: string, userId: string, label?: string | null): Promise<SnapshotResult> {
  const read = await readProjectRows(projectId);
  if (!read) throw new Error('not_found');
  if (!read.folder) throw new Error('The project has no repository folder yet.');
  const files = buildSnapshotFiles(read.rows);
  for (const e of read.editions) {
    for (const [path, text] of Object.entries(buildEditionFiles(e.rows))) files[`Editions/${e.folder}/${path}`] = text;
  }
  const message = label?.trim() ? `${read.title}: ${label.trim()}` : `${read.title}: snapshot (revision ${read.revision})`;
  const { sha } = await store.commit({ folder: read.folder, files, message });

  const conn = await connect();
  try {
    const db = drizzle(conn);
    let id: string | null = null;
    if (sha) {
      id = newUlid();
      await db.insert(snapshot).values({ id, projectId, commitSha: sha, revision: read.revision, label: label?.trim() || null, createdByUserId: userId, createdAt: new Date() });
    }
    // Clean only when nothing was written meanwhile.
    await db.update(project).set({ dirtySince: null }).where(and(eq(project.id, projectId), eq(project.revision, read.revision)));
    return { id, sha, revision: read.revision, unchanged: sha === null };
  } finally {
    await conn.end();
  }
}
