/**
 * Copying a source edition into a new one (Bible, section 5, Editions, Creating): chapters, segments, scenes,
 * lanes and cues with their titles, text and timing, each linked to its source part. Every cue and every character
 * is marked to translate. Cues start with no takes, except sfx and music cues, which keep the source's chosen take
 * as a pointer. Of the notes, only reference notes are copied, to support translation.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { chapter, character, characterEdition, clip, cue, lane, note, scene, segment } from '../db/schema.js';
import { characterTextsIn, voiceIn, type EditionRow } from './editions.js';

async function insertAll<T>(rows: T[], put: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += 400) await put(rows.slice(i, i + 400));
}

export async function copyEdition(tx: Tx, source: EditionRow, target: EditionRow): Promise<{ chapters: number; cues: number }> {
  const now = new Date();
  const chapters = await tx.select().from(chapter).where(eq(chapter.editionId, source.id));
  const chapterMap = new Map(chapters.map((c) => [c.id, newUlid()]));
  await insertAll(chapters, (part) => tx.insert(chapter).values(part.map((c) => ({
    id: chapterMap.get(c.id)!, projectId: c.projectId, editionId: target.id, sourceId: c.id,
    position: c.position, title: c.title, introductory: c.introductory, createdAt: now, updatedAt: now,
  }))));

  const segments = chapters.length ? await tx.select().from(segment).where(inArray(segment.chapterId, chapters.map((c) => c.id))) : [];
  const segmentMap = new Map(segments.map((s) => [s.id, newUlid()]));
  await insertAll(segments, (part) => tx.insert(segment).values(part.map((s) => ({
    id: segmentMap.get(s.id)!, chapterId: chapterMap.get(s.chapterId)!, sourceId: s.id, position: s.position, title: s.title, createdAt: now, updatedAt: now,
  }))));

  const segIds = segments.map((s) => s.id);
  const scenes = segIds.length ? await tx.select().from(scene).where(inArray(scene.segmentId, segIds)) : [];
  const sceneMap = new Map(scenes.map((s) => [s.id, newUlid()]));
  await insertAll(scenes, (part) => tx.insert(scene).values(part.map((s) => ({
    id: sceneMap.get(s.id)!, segmentId: segmentMap.get(s.segmentId)!, sourceId: s.id, position: s.position, label: s.label, hidden: s.hidden, createdAt: now, updatedAt: now,
  }))));

  const lanes = segIds.length ? await tx.select().from(lane).where(inArray(lane.segmentId, segIds)) : [];
  const laneMap = new Map(lanes.map((l) => [l.id, newUlid()]));
  await insertAll(lanes, (part) => tx.insert(lane).values(part.map((l) => ({
    ...l, id: laneMap.get(l.id)!, segmentId: segmentMap.get(l.segmentId)!, createdAt: now, updatedAt: now,
  }))));

  const sceneIds = scenes.map((s) => s.id);
  const cues = sceneIds.length ? await tx.select().from(cue).where(inArray(cue.sceneId, sceneIds)) : [];
  const cueMap = new Map(cues.map((c) => [c.id, newUlid()]));
  await insertAll(cues, (part) => tx.insert(cue).values(part.map((c) => ({
    ...c, id: cueMap.get(c.id)!, sceneId: sceneMap.get(c.sceneId)!, laneId: laneMap.get(c.laneId)!, clipId: null,
    sourceId: c.id, review: 'translation' as const, createdAt: now, updatedAt: now,
  }))));

  // Sound effects and music keep the source's chosen take, as a pointer to the same file.
  const keep = cues.filter((c) => c.type !== 'speech' && c.clipId);
  const chosen = keep.length ? await tx.select().from(clip).where(inArray(clip.id, keep.map((c) => c.clipId!))) : [];
  const pointerRows = chosen.map((k) => ({ ...k, id: newUlid(), cueId: cueMap.get(k.cueId)!, number: 1, sourceClipId: k.id, createdAt: now }));
  await insertAll(pointerRows, (part) => tx.insert(clip).values(part));
  for (const p of pointerRows) await tx.update(cue).set({ clipId: p.id }).where(eq(cue.id, p.cueId));

  // Reference notes on the copied parts (root notes only: a reply is always a comment).
  const targets = [
    [note.chapterId, chapterMap] as const, [note.segmentId, segmentMap] as const, [note.sceneId, sceneMap] as const, [note.cueId, cueMap] as const,
  ];
  for (const [col, map] of targets) {
    const ids = [...map.keys()];
    if (!ids.length) continue;
    const refs = await tx.select().from(note).where(and(eq(note.type, 'reference'), isNull(note.rootNoteId), isNull(note.deletedAt), inArray(col, ids)));
    await insertAll(refs, (part) => tx.insert(note).values(part.map((n) => ({
      ...n, id: newUlid(), refKey: null, createdAt: now, editedAt: null,
      chapterId: n.chapterId ? chapterMap.get(n.chapterId) ?? null : null,
      segmentId: n.segmentId ? segmentMap.get(n.segmentId) ?? null : null,
      sceneId: n.sceneId ? sceneMap.get(n.sceneId) ?? null : null,
      cueId: n.cueId ? cueMap.get(n.cueId) ?? null : null,
    }))));
  }

  // Characters: the source's names and descriptions, waiting for translation, and the source's voice by default.
  const texts = await characterTextsIn(tx, source);
  const chars = await tx.select({ id: character.id }).from(character).where(eq(character.projectId, source.projectId));
  for (const c of chars) {
    const t = texts.get(c.id);
    const v = await voiceIn(tx, c.id, source);
    await tx.insert(characterEdition).values({
      characterId: c.id, editionId: target.id, name: t?.name ?? '', description: t?.description ?? null, review: 'translation' as const,
      voiceId: v?.voiceId ?? null, voiceName: v?.voiceName ?? null, voiceSource: v?.voiceSource ?? null, updatedAt: now,
    });
  }
  return { chapters: chapters.length, cues: cues.length };
}
