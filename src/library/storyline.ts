/**
 * Where a take made in a cue goes (Bible, section 6, Storyline naming):
 *   Storyline/{chapter index} - {chapter}/{segment no.} - {segment}/S{scene no.}[ - {scene label}]/{MMSS}.{R|G}{n} - {lane} - {text}.ext
 * Title parts are plain ASCII: the chapter and segment at most 80 characters, the lane at most 10, the cue's text at most 30.
 * R marks a recorded take, G a generated one (text to speech, sound effect, music or voice changer), U an uploaded
 * one (2026-12-01); n counts the
 * cue's takes of that kind (2026-11-20). Each scene has its own folder, and the kind and number follow the time,
 * before the lane (2026-12-01).
 */
import { appendixesOf } from './managed.js';
import { and, count, eq, inArray, like } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { asset, chapter, clip, cue, edition, lane, scene, segment } from '../db/schema.js';
import { notFound } from '../server/http.js';
import { STORYLINE, chapterIndexLabel, storylineRootOf } from './managed.js';

const PART_MAX = 10;
/** The cue's text gets more room, so a take's file name says which line it is. */
export const TEXT_PART_MAX = 30;
/** Chapter and segment titles are kept whole up to here, which leaves the path within its 255 characters (2026-11-28). */
export const TITLE_PART_MAX = 80;
/** A scene's label in its folder name. */
export const SCENE_LABEL_MAX = 40;

/** Plain ASCII, no unsafe characters, at most `max` characters (10 by default); empty becomes "untitled". */
export function sanitizePart(input: string, max = PART_MAX): string {
  const ascii = String(input ?? '')
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/ø/g, 'o').replace(/Ø/g, 'O').replace(/đ/g, 'd').replace(/ł/g, 'l')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 _-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = ascii.slice(0, max).trim();
  return cut || 'untitled';
}

const two = (n: number) => String(n).padStart(2, '0');

/** The folder of a segment's takes. `chapterIndex` is the label of chapterIndexLabel. */
export const storylineFolder = (chapterIndex: string, chapterTitle: string, segmentNo: number, segmentTitle: string, root: string = STORYLINE): string => [
  root,
  `${chapterIndex} - ${sanitizePart(chapterTitle, TITLE_PART_MAX)}`,
  `${two(segmentNo)} - ${sanitizePart(segmentTitle, TITLE_PART_MAX)}`,
].join('/');

/** A scene's folder inside its segment's: `S1`, or `S1 - {label}` when the scene has a label. */
export const sceneFolder = (position: number, label: string | null): string => {
  const l = label ? sanitizePart(label, SCENE_LABEL_MAX) : '';
  return l && l !== 'untitled' ? `S${position} - ${l}` : `S${position}`;
};

/** The folder of a scene (that may not be there yet) in a segment. */
export async function sceneFolderIn(q: Q, segmentId: string, position: number, label: string | null): Promise<string> {
  const row = (await q.select({ segPos: segment.position, segTitle: segment.title, chapterPos: chapter.position, chapterTitle: chapter.title, appendix: chapter.appendix, projectId: chapter.projectId,
    editionId: chapter.editionId, edIsOriginal: edition.isOriginal, edFolder: edition.folder })
    .from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).leftJoin(edition, eq(edition.id, chapter.editionId)).where(eq(segment.id, segmentId)).limit(1))[0];
  if (!row) throw notFound();
  const root = storylineRootOf(row.edIsOriginal === null ? null : { isOriginal: !!row.edIsOriginal, folder: row.edFolder });
  const index = chapterIndexLabel(row.chapterPos, row.appendix, await appendixesOf(q, row.editionId, row.projectId));
  return `${storylineFolder(index, row.chapterTitle, row.segPos, row.segTitle, root)}/${sceneFolder(position, label)}`;
}

/**
 * A take's file name (without extension) under the current rule, from the earlier ones: `01.0210 - Lane - Text (G2)`
 * (2026-11-20), `01.0210 - Lane - Text (2)` (before; the kind comes from the take's origin) and `S1.0210.G2 - Lane - Text`
 * (2026-12-01, before the scene folders). Null when the name follows none of them (the current rule included).
 */
export function migratedTakeName(base: string, origin: string): string | null {
  let m = /^S\d+\.(\d{4})\.([RG]\d+) - (.+)$/.exec(base);
  if (m) return `${m[1]}.${m[2]} - ${m[3]}`;
  m = /^\d{2}\.(\d{4}) - (.+) \(([RG])(\d+)\)( \(\d+\))?$/.exec(base);
  if (m) return `${m[1]}.${m[3]}${m[4]} - ${m[2]}${m[5] ?? ''}`;
  m = /^\d{2}\.(\d{4}) - (.+) \((\d+)\)$/.exec(base);
  if (m) return `${m[1]}.${takeKind(origin)}${m[3]} - ${m[2]}`;
  return null;
}

export type TakeKind = 'R' | 'G' | 'U';
/** R for a recorded take, U for an uploaded one, G for the others (generated, voice-converted). */
export const takeKind = (origin: string): TakeKind => (origin === 'human-recorded' ? 'R' : origin === 'uploaded' ? 'U' : 'G');

/**
 * The folder and file name (without extension) for the next take of a kind in a cue. `ahead` counts takes of that
 * kind being stored in the same request before this one. A name a file already has (an orphan kept after its take
 * was removed, say) is skipped, so the number may jump.
 */
export async function storylineName(q: Q, cueId: string, kind: TakeKind, ahead = 0): Promise<{ folder: string; base: string }> {
  const row = (
    await q
      .select({
        startMs: cue.startMs,
        text: cue.textMd,
        lane: lane.title,
        scenePos: scene.position,
        sceneLabel: scene.label,
        segPos: segment.position,
        segTitle: segment.title,
        chapterId: chapter.id,
        chapterPos: chapter.position,
        chapterTitle: chapter.title,
        appendix: chapter.appendix,
        projectId: chapter.projectId,
        editionId: chapter.editionId,
        edIsOriginal: edition.isOriginal,
        edFolder: edition.folder,
      })
      .from(cue)
      .innerJoin(lane, eq(lane.id, cue.laneId))
      .innerJoin(scene, eq(scene.id, cue.sceneId))
      .innerJoin(segment, eq(segment.id, scene.segmentId))
      .innerJoin(chapter, eq(chapter.id, segment.chapterId))
      .leftJoin(edition, eq(edition.id, chapter.editionId))
      .where(eq(cue.id, cueId))
      .limit(1)
  )[0];
  if (!row) throw notFound();
  const appendixes = await appendixesOf(q, row.editionId, row.projectId);
  const sec = Math.floor(row.startMs / 1000);
  const mmss = two(Math.floor(sec / 60)) + two(sec % 60);
  // An edition other than the original keeps its takes in its own Storyline, under Editions/ (Bible, section 5, Editions).
  const root = storylineRootOf(row.edIsOriginal === null ? null : { isOriginal: !!row.edIsOriginal, folder: row.edFolder });
  const folder = `${storylineFolder(chapterIndexLabel(row.chapterPos, row.appendix, appendixes), row.chapterTitle, row.segPos, row.segTitle, root)}/${sceneFolder(row.scenePos, row.sceneLabel)}`;
  const head = `${mmss}.${kind}`;
  const tail = ` - ${sanitizePart(row.lane)} - ${sanitizePart(row.text, TEXT_PART_MAX)}`;
  const origins = kind === 'R' ? ['human-recorded'] as const : kind === 'U' ? ['uploaded'] as const : ['generated', 'voice-converted'] as const;
  const have = Number((await q.select({ n: count() }).from(clip).where(and(eq(clip.cueId, cueId), inArray(clip.origin, [...origins]))))[0]?.n ?? 0);
  // Names already used in the folder (any extension, any letter case: paths compare case-insensitively).
  const taken = new Set((await q.select({ p: asset.path }).from(asset)
    .where(and(eq(asset.projectId, row.projectId), like(asset.path, `${folder}/${head}%`)))).map((r) => r.p.toLowerCase().replace(/\.[^./]+$/, '')));
  let n = have + 1 + ahead;
  while (taken.has(`${folder}/${head}${n}${tail}`.toLowerCase())) n++;
  return { folder, base: `${head}${n}${tail}` };
}
