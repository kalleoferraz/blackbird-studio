/**
 * Passing changes down the chain of editions (Bible, section 5, Editions, Changes pass down).
 *
 * Every change in an edition reaches its descendant editions through the linked parts (source_id), recursively;
 * a part removed or unlinked in an edition ends the chain there. Editing an edition never changes its source.
 * - Text (a cue's text, a chapter's or segment's title): the linked parts are marked to translate and get the task
 *   "Original changed. Check translation" with the new text. Every saved edit adds its own task.
 * - Type, character, scene or order: applied to the linked cues without marking them, with a "Check consistency" task.
 * - Timing is private to each edition and never passes.
 * - New chapters, segments, scenes and cues are created in the descendants, cues marked to translate.
 * - A removed cue: the linked cues are marked to translate and muted, with the comment "Removed from original edition".
 * - Merges and splits: see onCueMerged and onCueSplit.
 */
import { asc, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { chapter, character, cue, edition, note, scene, segment } from '../db/schema.js';
import { cueRow, createSegment, insertCue, moveCue, newScene, sceneCues, updateCue, type CueRow } from './content.js';
import { openGap } from '../db/positions.js';

type Target = { cueId?: string; chapterId?: string; segmentId?: string; sceneId?: string };

const CHECK_TRANSLATION = 'Original changed. Check translation';
const CHECK_CONSISTENCY = 'Check consistency';

async function projectOfCue(tx: Tx, cueId: string): Promise<string> {
  const r = await tx.select({ p: chapter.projectId }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId))
    .innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(cue.id, cueId)).limit(1);
  return r[0]!.p;
}

/** A note by the app on a part of the script: a task (checkable) or a comment. */
async function systemNote(tx: Tx, projectId: string, target: Target, type: 'task' | 'comment', text: string): Promise<void> {
  await tx.insert(note).values({ id: newUlid(), projectId, authorUserId: null, authorKind: 'system', type, textMd: text, createdAt: new Date(), ...target });
}

const quote = (t: string) => t.replace(/\s+/g, ' ').trim();

/** The cues linked to a cue, in the editions made from its edition. */
async function linkedCues(tx: Tx, cueId: string): Promise<CueRow[]> {
  const ids = (await tx.select({ id: cue.id }).from(cue).where(eq(cue.sourceId, cueId))).map((r) => r.id);
  return Promise.all(ids.map((id) => cueRow(tx, id)));
}

// ---- cues ---------------------------------------------------------------------------------------------------------

/** The text of a cue changed: every linked cue down the chain waits for translation, with a task naming the new text. */
export async function onCueTextChanged(tx: Tx, cueId: string, newText: string): Promise<void> {
  for (const c of await linkedCues(tx, cueId)) {
    await tx.update(cue).set({ toTranslate: true, updatedAt: new Date() }).where(eq(cue.id, c.id));
    await systemNote(tx, await projectOfCue(tx, c.id), { cueId: c.id }, 'task', `${CHECK_TRANSLATION}\n\nNew Text: ${newText}`);
    await onCueTextChanged(tx, c.id, newText);
  }
}

async function characterName(tx: Tx, id: string | null): Promise<string> {
  if (!id) return 'none';
  return (await tx.select({ n: character.name }).from(character).where(eq(character.id, id)).limit(1))[0]?.n ?? 'unknown';
}

/** Type or character changed: applied down the chain without marking, each linked cue with a "Check consistency" task. */
export async function onCueStructureChanged(tx: Tx, before: CueRow, after: CueRow): Promise<void> {
  const changes: string[] = [];
  if (before.type !== after.type) changes.push(`type from ${before.type} to ${after.type}`);
  if (before.characterId !== after.characterId) changes.push(`character from ${await characterName(tx, before.characterId)} to ${await characterName(tx, after.characterId)}`);
  if (!changes.length) return;
  for (const c of await linkedCues(tx, before.id)) {
    const was = c;
    const now = await updateCue(tx, c.id, { type: after.type, characterId: after.characterId });
    await systemNote(tx, await projectOfCue(tx, c.id), { cueId: c.id }, 'task', `${CHECK_CONSISTENCY}\n\nChanged ${changes.join(' and ')} in the original edition.`);
    await onCueStructureChanged(tx, was, now);
  }
}

/** The linked part of `sourceId` in the edition of `inCueOrScene`'s segment: the scene with that source in a segment. */
async function linkedSceneIn(tx: Tx, segmentId: string, sourceSceneId: string): Promise<string | null> {
  const r = await tx.select({ id: scene.id }).from(scene).where(eq(scene.sourceId, sourceSceneId));
  const mine = await tx.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, segmentId));
  const set = new Set(mine.map((m) => m.id));
  return r.find((x) => set.has(x.id))?.id ?? null;
}

/** The cue just before `cueId` in its scene's script order (null when it is first). */
async function previousInScene(tx: Tx, c: CueRow): Promise<string | null> {
  const list = await sceneCues(tx, c.sceneId);
  const i = list.findIndex((x) => x.id === c.id);
  return i > 0 ? list[i - 1]!.id : null;
}

/** Of the cues linked to `sourceCueId`, the one in scene `sceneId` (null when there is none). */
async function linkedCueIn(tx: Tx, sceneId: string, sourceCueId: string | null): Promise<string | null> {
  if (!sourceCueId) return null;
  const r = await tx.select({ id: cue.id }).from(cue).where(eq(cue.sourceId, sourceCueId));
  for (const x of r) { const row = await cueRow(tx, x.id); if (row.sceneId === sceneId) return row.id; }
  return null;
}

/** A cue moved to another scene or another place in order: its linked cues follow, with a "Check consistency" task. */
export async function onCueMoved(tx: Tx, moved: CueRow): Promise<void> {
  const prev = await previousInScene(tx, moved);
  for (const c of await linkedCues(tx, moved.id)) {
    const childSegment = (await tx.select({ s: scene.segmentId }).from(scene).where(eq(scene.id, c.sceneId)).limit(1))[0]!.s;
    const targetScene = await linkedSceneIn(tx, childSegment, moved.sceneId);
    if (!targetScene) continue; // the scene is not linked in that edition: the cue stays where it is
    const after = await linkedCueIn(tx, targetScene, prev);
    const now = await moveCue(tx, c.id, targetScene, after);
    await systemNote(tx, await projectOfCue(tx, c.id), { cueId: c.id }, 'task', `${CHECK_CONSISTENCY}\n\nThe cue was moved in the original edition.`);
    await onCueMoved(tx, now);
  }
}

/** A new cue: created in every edition made from this one, where its scene is linked, waiting for translation. */
export async function onCueCreated(tx: Tx, created: CueRow, userId: string): Promise<void> {
  const prev = await previousInScene(tx, created);
  const scenes = await tx.select({ id: scene.id }).from(scene).where(eq(scene.sourceId, created.sceneId));
  for (const s of scenes) {
    const after = await linkedCueIn(tx, s.id, prev);
    const copy = await insertCue(tx, s.id, { afterCueId: after, type: created.type, characterId: created.characterId, text: created.textMd }, userId);
    await tx.update(cue).set({ sourceId: created.id, toTranslate: true }).where(eq(cue.id, copy.id));
    await onCueCreated(tx, await cueRow(tx, copy.id), userId);
  }
}

/** A cue about to be removed: its linked cues wait for translation, muted, with a comment. They keep the source ID. */
export async function onCueRemoving(tx: Tx, cueId: string): Promise<void> {
  for (const c of await linkedCues(tx, cueId)) {
    await tx.update(cue).set({ toTranslate: true, muted: true, updatedAt: new Date() }).where(eq(cue.id, c.id));
    await systemNote(tx, await projectOfCue(tx, c.id), { cueId: c.id }, 'comment', 'Removed from original edition');
  }
}

/**
 * A cue was split in two (`first` keeps its ID; `second` is new) and had the text `whole` before. Each linked cue is
 * split the same way: it takes the first part's text, a copy after it the second's, both waiting for translation. A
 * linked cue already translated also gets the task "Split from '…'".
 */
export async function onCueSplit(tx: Tx, first: CueRow, second: CueRow, whole: string, userId: string): Promise<void> {
  for (const c of await linkedCues(tx, first.id)) {
    const translated = !c.toTranslate;
    await updateCue(tx, c.id, { text: first.textMd, toTranslate: true });
    const copy = await insertCue(tx, c.sceneId, { afterCueId: c.id, type: c.type, characterId: c.characterId, text: second.textMd }, userId);
    await tx.update(cue).set({ sourceId: second.id, toTranslate: true }).where(eq(cue.id, copy.id));
    if (translated) {
      const projectId = await projectOfCue(tx, c.id);
      for (const id of [c.id, copy.id]) await systemNote(tx, projectId, { cueId: id }, 'task', `Split from '${quote(whole)}'`);
    }
    await onCueSplit(tx, await cueRow(tx, c.id), await cueRow(tx, copy.id), whole, userId);
  }
}

/**
 * Two cues were merged (`merged` keeps the first's ID; the second, `goneId`, had the text `goneText`). A linked cue of
 * the first that is still untranslated takes the merged text, and the linked cue of the second goes; a translated one
 * waits for translation with the task "Merged in original" (the second's linked cue stays, linked to the merged cue).
 */
export async function onCueMerged(tx: Tx, merged: CueRow, goneId: string, goneText: string): Promise<void> {
  const seconds = await linkedCues(tx, goneId);
  for (const c of await linkedCues(tx, merged.id)) {
    const mate = seconds.find((s) => s.sceneId === c.sceneId);
    if (!c.toTranslate || (mate && !mate.toTranslate)) {
      const projectId = await projectOfCue(tx, c.id);
      await tx.update(cue).set({ toTranslate: true, updatedAt: new Date() }).where(eq(cue.id, c.id));
      await systemNote(tx, projectId, { cueId: c.id }, 'task', `Merged in original\n\nMerged with '${quote(goneText)}'`);
      if (mate) {
        await tx.update(cue).set({ sourceId: merged.id, toTranslate: true }).where(eq(cue.id, mate.id));
        await systemNote(tx, projectId, { cueId: mate.id }, 'task', `Merged in original\n\nMerged with '${quote(merged.textMd)}'`);
      }
      continue;
    }
    // Nothing translated yet: the merge is simply applied.
    await updateCue(tx, c.id, { text: merged.textMd });
    if (mate) {
      await tx.update(note).set({ cueId: c.id }).where(eq(note.cueId, mate.id));
      for (const g of await linkedCues(tx, mate.id)) await tx.update(cue).set({ sourceId: c.id }).where(eq(cue.id, g.id));
      await tx.delete(cue).where(eq(cue.id, mate.id));
    }
    await onCueMerged(tx, await cueRow(tx, c.id), mate?.id ?? '', goneText);
  }
}

// ---- chapters, segments and scenes -------------------------------------------------------------------------------

/** A chapter's or segment's title changed: the linked ones wait for translation through a task with the new title. */
export async function onTitleChanged(tx: Tx, kind: 'chapter' | 'segment', id: string, title: string): Promise<void> {
  const table = kind === 'chapter' ? chapter : segment;
  const linked = await tx.select({ id: table.id }).from(table).where(eq(table.sourceId, id));
  for (const l of linked) {
    const projectId = kind === 'chapter'
      ? (await tx.select({ p: chapter.projectId }).from(chapter).where(eq(chapter.id, l.id)).limit(1))[0]!.p
      : (await tx.select({ p: chapter.projectId }).from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).where(eq(segment.id, l.id)).limit(1))[0]!.p;
    await systemNote(tx, projectId, kind === 'chapter' ? { chapterId: l.id } : { segmentId: l.id }, 'task', `${CHECK_TRANSLATION}\n\nNew Text: ${title}`);
    await onTitleChanged(tx, kind, l.id, title);
  }
}

/** A new chapter: made in every edition made from its edition, at the same place among the linked chapters. */
export async function onChapterCreated(tx: Tx, chapterId: string): Promise<void> {
  const c = (await tx.select().from(chapter).where(eq(chapter.id, chapterId)).limit(1))[0]!;
  if (!c.editionId) return;
  const children = await tx.select().from(edition).where(eq(edition.sourceEditionId, c.editionId));
  for (const ed of children) {
    const theirs = await tx.select().from(chapter).where(eq(chapter.editionId, ed.id)).orderBy(asc(chapter.position));
    const position = Math.min(c.position, theirs.length + 1);
    await openGap(tx, 'chapter', ed.id, position);
    const id = newUlid(), now = new Date();
    await tx.insert(chapter).values({ id, projectId: c.projectId, editionId: ed.id, sourceId: c.id, position, title: c.title, introductory: c.introductory, createdAt: now, updatedAt: now });
    await onChapterCreated(tx, id);
  }
}

/** A new segment: made in the linked chapters, with its scenes linked too. */
export async function onSegmentCreated(tx: Tx, segmentId: string): Promise<void> {
  const s = (await tx.select().from(segment).where(eq(segment.id, segmentId)).limit(1))[0]!;
  const chapters = await tx.select({ id: chapter.id }).from(chapter).where(eq(chapter.sourceId, s.chapterId));
  const scenes = await tx.select().from(scene).where(eq(scene.segmentId, s.id)).orderBy(asc(scene.position));
  for (const ch of chapters) {
    const n = (await tx.select({ id: segment.id }).from(segment).where(eq(segment.chapterId, ch.id))).length;
    const id = await createSegment(tx, ch.id, s.title, Math.min(s.position, n + 1));
    await tx.update(segment).set({ sourceId: s.id }).where(eq(segment.id, id));
    // createSegment makes its first scene; the others follow the source's.
    const made = await tx.select().from(scene).where(eq(scene.segmentId, id)).orderBy(asc(scene.position));
    for (const [i, sc] of scenes.entries()) {
      const sid = made[i]?.id ?? await newScene(tx, id, i + 1, sc.label);
      await tx.update(scene).set({ sourceId: sc.id, label: sc.label }).where(eq(scene.id, sid));
    }
    await onSegmentCreated(tx, id);
  }
}

/** A new scene: made in the linked segments, at the same position. */
export async function onSceneCreated(tx: Tx, sceneId: string): Promise<void> {
  const sc = (await tx.select().from(scene).where(eq(scene.id, sceneId)).limit(1))[0]!;
  const segs = await tx.select({ id: segment.id }).from(segment).where(eq(segment.sourceId, sc.segmentId));
  for (const sg of segs) {
    const n = (await tx.select({ id: scene.id }).from(scene).where(eq(scene.segmentId, sg.id))).length;
    const id = await newScene(tx, sg.id, Math.min(sc.position, n + 1), sc.label);
    await tx.update(scene).set({ sourceId: sc.id }).where(eq(scene.id, id));
    await onSceneCreated(tx, id);
  }
}

