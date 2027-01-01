import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import type { Q } from '../db/client.js';
import { chapter, character, cue, edition, scene, segment } from '../db/schema.js';

/** The part of the script a short code stands for (shortRefs in context.ts), for showing a name in its place and going there. */
export interface PartRef { kind: 'cue' | 'scene' | 'segment' | 'chapter'; id: string; name: string; segmentId: string | null; cueId: string | null;
  /** Of a cue: what its sign is drawn from; `name` says the same in words. */ cue?: { type: string; lyrics: boolean; characterId: string | null; who: string | null; text: string } }
const CODE = /\[([0-9A-HJKMNP-TV-Z]{6,26})\]/g;
export const codesIn = (texts: string[]): string[] => [...new Set(texts.flatMap((t) => [...t.matchAll(CODE)].map((m) => m[1]!)))];

const short = (s: string) => { const t = s.replace(/[*_~`#>]/g, '').replace(/\s+/g, ' ').trim(); return t.length > 32 ? `${t.slice(0, 30).trimEnd()}…` : t; };
/** How a cue is called in a talk: its kind or character, and its first words. */
export const cueName = (c: { type: string; lyrics?: boolean; who: string | null; text: string }): string => `${c.type === 'sfx' ? 'SFX' : c.type === 'music' ? (c.lyrics ? 'Lyrics' : 'Music') : c.who ?? 'Cue'}: ${short(c.text) || 'empty'}`;

/** The same in pieces: the type's icon, the character's face and the first words. */
export const cueSign = (c: { type: string; lyrics?: boolean; characterId: string | null; who: string | null; text: string }): NonNullable<PartRef['cue']> => ({ type: c.type, lyrics: !!c.lyrics, characterId: c.characterId, who: c.who, text: short(c.text) });

/** The parts of a project that the codes in these texts name. A part that is gone, or a code that fits two, is left out. */
export async function partRefs(q: Q, projectId: string, texts: string[]): Promise<Record<string, PartRef>> {
  const codes = codesIn(texts).slice(0, 500), out: Record<string, PartRef> = {};
  if (!codes.length) return out;
  const tails = [...new Set(codes.map((c) => c.slice(-6)))];
  const ends = (id: AnyMySqlColumn): SQL => inArray(sql`RIGHT(${id}, 6)`, tails);
  const chapters = await q.select({ id: chapter.id, title: chapter.title }).from(chapter).innerJoin(edition, eq(edition.id, chapter.editionId)).where(and(eq(edition.projectId, projectId), ends(chapter.id)));
  const segments = await q.select({ id: segment.id, title: segment.title }).from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).where(and(eq(edition.projectId, projectId), ends(segment.id)));
  const scenes = await q.select({ id: scene.id, label: scene.label, position: scene.position, segmentId: scene.segmentId, title: segment.title }).from(scene).innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).where(and(eq(edition.projectId, projectId), ends(scene.id)));
  const cues = await q.select({ id: cue.id, type: cue.type, lyrics: cue.lyrics, text: cue.textMd, characterId: cue.characterId, who: character.name, segmentId: scene.segmentId }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).leftJoin(character, eq(character.id, cue.characterId)).where(and(eq(edition.projectId, projectId), ends(cue.id)));
  // A chapter opens at its first segment, a scene at its first cue.
  const firstSegment = new Map<string, string>(), firstCue = new Map<string, string>();
  if (chapters.length) for (const s of await q.select({ id: segment.id, c: segment.chapterId }).from(segment).where(inArray(segment.chapterId, chapters.map((c) => c.id))).orderBy(asc(segment.position))) if (!firstSegment.has(s.c)) firstSegment.set(s.c, s.id);
  if (scenes.length) for (const c of await q.select({ id: cue.id, s: cue.sceneId }).from(cue).where(inArray(cue.sceneId, scenes.map((s) => s.id))).orderBy(asc(cue.startMs), asc(cue.id))) if (!firstCue.has(c.s)) firstCue.set(c.s, c.id);
  const all: PartRef[] = [
    ...chapters.map((c): PartRef => ({ kind: 'chapter', id: c.id, name: c.title, segmentId: firstSegment.get(c.id) ?? null, cueId: null })),
    ...segments.map((s): PartRef => ({ kind: 'segment', id: s.id, name: s.title, segmentId: s.id, cueId: null })),
    ...scenes.map((s): PartRef => ({ kind: 'scene', id: s.id, name: s.label || `${s.title}, scene ${s.position}`, segmentId: s.segmentId, cueId: firstCue.get(s.id) ?? null })),
    ...cues.map((c): PartRef => ({ kind: 'cue', id: c.id, name: cueName(c), segmentId: c.segmentId, cueId: c.id, cue: cueSign(c) })),
  ];
  for (const code of codes) { const fits = all.filter((p) => p.id.endsWith(code)); if (fits.length === 1) out[code] = fits[0]!; }
  return out;
}

/** The whole text or title of each part these tails (the last six characters of an ID) name, to search in; a scene without a title is called as on screen. */
export async function partTexts(q: Q, projectId: string, tails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < tails.length; i += 500) {
    const some = tails.slice(i, i + 500), ends = (id: AnyMySqlColumn): SQL => and(eq(edition.projectId, projectId), inArray(sql`RIGHT(${id}, 6)`, some))!;
    const rows = [
      ...await q.select({ id: chapter.id, text: chapter.title }).from(chapter).innerJoin(edition, eq(edition.id, chapter.editionId)).where(ends(chapter.id)),
      ...await q.select({ id: segment.id, text: segment.title }).from(segment).innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).where(ends(segment.id)),
      ...(await q.select({ id: scene.id, label: scene.label, position: scene.position, title: segment.title }).from(scene).innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).where(ends(scene.id)))
        .map((x) => ({ id: x.id, text: x.label || `${x.title}, scene ${x.position}` })),
      ...await q.select({ id: cue.id, text: cue.textMd }).from(cue).innerJoin(scene, eq(scene.id, cue.sceneId)).innerJoin(segment, eq(segment.id, scene.segmentId)).innerJoin(chapter, eq(chapter.id, segment.chapterId)).innerJoin(edition, eq(edition.id, chapter.editionId)).where(ends(cue.id)),
    ];
    for (const r of rows) out.set(r.id.slice(-6), r.text);
  }
  return out;
}
