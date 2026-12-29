/**
 * Keeps the Storyline folders named after their chapter, segment and scene when a title or the order changes
 * (Bible, section 6, Storyline naming).
 *
 * Every file a take uses lives in its scene's folder (2026-12-01): placeStorylineTakes moves it there when the
 * scene's folder name changes or its cue moves to another scene, and gives a name of an earlier rule the current
 * one. Files no take uses stay where they are, except in a segment folder whose name changes (renameStorylineFolders:
 * a folder belongs to the segment whose takes use its files, or, when none do, the one its name agrees with).
 */
import { and, eq, inArray, isNull, like, or } from 'drizzle-orm';
import { inTransaction, withDb } from '../db/client.js';
import type { Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { asset, chapter, clip, cue, lane, project, scene, segment } from '../db/schema.js';
import { blobStore, PATH_MAX } from '../storage/blob-store.js';
import { dirOf, join, renameDerived, splitName, type AssetRow } from './files.js';
import { EDITIONS, STORYLINE, chapterIndexLabel, appendixesByEdition, storylineRootOfPath, storylineRootsOf } from './managed.js';
import { TEXT_PART_MAX, migratedTakeName, sanitizePart, sceneFolder, storylineFolder } from './storyline.js';

const lower = (s: string) => s.toLowerCase();

/** Each segment's folder under the current rule, and the shorter spelling used before 2026-11-28. */
async function folderNames(q: Q, projectId: string): Promise<Map<string, { folder: string; short: string }>> {
  const rows = await q
    .select({ id: segment.id, segPos: segment.position, segTitle: segment.title, chapterPos: chapter.position, chapterTitle: chapter.title, appendix: chapter.appendix, editionId: chapter.editionId })
    .from(segment)
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    .where(eq(chapter.projectId, projectId));
  const appendixes = await appendixesByEdition(q, projectId);
  const roots = await storylineRootsOf(q, projectId);
  return new Map(rows.map((r) => {
    const index = chapterIndexLabel(r.chapterPos, r.appendix, appendixes.get(r.editionId) ?? []);
    const root = roots.get(r.editionId) ?? STORYLINE;
    const short = [root, `${index} - ${sanitizePart(r.chapterTitle)}`, `${String(r.segPos).padStart(2, '0')} - ${sanitizePart(r.segTitle)}`].join('/');
    return [r.id, { folder: storylineFolder(index, r.chapterTitle, r.segPos, r.segTitle, root), short }];
  }));
}

/** The files of every Storyline: the root one and those of the editions (Editions/{folder}/Storyline). */
const inAnyStoryline = () => or(like(asset.path, `${STORYLINE}/%`), like(asset.path, `${EDITIONS}/%/${STORYLINE}/%`));
const filesInStoryline = (q: Q, projectId: string) =>
  q.select().from(asset).where(and(eq(asset.projectId, projectId), inAnyStoryline()));

export interface StorylineState {
  names: Map<string, { folder: string; short: string }>;
  /** The segment each segment folder (lower-cased path) belongs to. */
  owners: Map<string, string>;
}

/** Read before the story changes: afterwards the takes of a removed segment are gone and the old names unknown. */
export async function storylineState(q: Q, projectId: string): Promise<StorylineState> {
  const files = await filesInStoryline(q, projectId);
  if (files.length === 0) return { names: new Map(), owners: new Map() };
  const names = await folderNames(q, projectId);
  const uses = await q
    .select({ path: asset.path, segmentId: scene.segmentId })
    .from(clip)
    .innerJoin(asset, eq(asset.id, clip.assetId))
    .innerJoin(cue, eq(cue.id, clip.cueId))
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .where(and(eq(asset.projectId, projectId), inAnyStoryline(), isNull(clip.sourceClipId)));
  const votes = new Map<string, Map<string, number>>();
  for (const u of uses) {
    const key = lower(dirOf(u.path));
    const of = votes.get(key) ?? new Map<string, number>();
    of.set(u.segmentId, (of.get(u.segmentId) ?? 0) + 1);
    votes.set(key, of);
  }
  const owners = new Map<string, string>();
  for (const dir of new Set(files.map((f) => dirOf(f.path)))) {
    const root = storylineRootOfPath(dir);
    if (!root || dir.slice(root.length + 1).split('/').length !== 2) continue;
    const key = lower(dir);
    const named = (id: string) => { const n = names.get(id); return !!n && (lower(n.folder) === key || lower(n.short) === key); };
    const users = [...(votes.get(key) ?? [])].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const owner = users.length ? users.find(named) ?? users[0] : [...names.keys()].find(named);
    if (owner) owners.set(key, owner);
  }
  return { names, owners };
}

interface Wanted { a: AssetRow; folder: string; base: string }
interface Move { a: AssetRow; to: string; toLight: string | null }

/**
 * Moves (and renames) files of the Storyline. Runs inside the change's transaction; returns how to put the disk back
 * should the transaction fail. `all` is every file of the Storyline (for the names in use).
 */
async function relocate(q: Q, projectId: string, all: AssetRow[], wanted: Wanted[]): Promise<() => Promise<void>> {
  const undone: (() => Promise<void>)[] = [];
  const undo = async () => { for (const step of undone.splice(0).reverse()) await step().catch(() => undefined); };
  if (wanted.length === 0) return undo;

  // Names in use by the files that stay; a moved file that would clash gets " (2)", " (3)", ...
  const ids = new Set(wanted.map((w) => w.a.id));
  const used = new Set(all.filter((a) => !ids.has(a.id)).flatMap((a) => [a.path, a.lightweightPath]).filter((p): p is string => !!p).map(lower));
  const moves: Move[] = wanted.map(({ a, folder, base }) => {
    const { base: was, ext } = splitName(a.path.slice(a.path.lastIndexOf('/') + 1));
    for (let n = 1; ; n++) {
      const name = n === 1 ? base + ext : `${base} (${n})${ext}`;
      const to = join(folder, name);
      const lightName = a.lightweightPath ? a.lightweightPath.slice(a.lightweightPath.lastIndexOf('/') + 1) : null;
      const light = lightName ? (n === 1 && base === was ? lightName : renameDerived(lightName, to, a.mediaKind)) : null;
      const toLight = light ? join(folder, light) : null;
      if (used.has(lower(to)) || (toLight && used.has(lower(toLight)))) continue;
      if (to.length > PATH_MAX || (toLight && toLight.length > PATH_MAX)) throw new Error(`The path is too long: ${to}`);
      used.add(lower(to));
      if (toLight) used.add(lower(toLight));
      return { a, to, toLight };
    }
  });

  const blobs = blobStore();
  const moveBytes = async (from: string, to: string) => {
    if ((await blobs.size(projectId, from)) === null) return; // a missing file only changes its address
    await blobs.rename(projectId, from, to);
    undone.push(() => blobs.rename(projectId, to, from));
  };
  const place = async (m: Move, from: { path: string; light: string | null }, to: { path: string; light: string | null }) => {
    await moveBytes(from.path, to.path);
    if (from.light && to.light) await moveBytes(from.light, to.light);
    await q.update(asset).set({ path: to.path, lightweightPath: to.light, updatedAt: new Date() }).where(eq(asset.id, m.a.id));
  };
  /** Removes the folders left empty, deepest first, up to (not including) the Storyline folder. */
  const sweep = async (dirs: string[]) => {
    const all = new Set<string>();
    for (let d of dirs) { const root = storylineRootOfPath(d + '/x'); if (!root) continue; while (d.length > root.length && d.startsWith(root + '/')) { all.add(d); d = dirOf(d); } }
    for (const d of [...all].sort((x, y) => y.length - x.length)) {
      if (await blobs.removeEmptyDir(projectId, d)) undone.push(() => blobs.mkdir(projectId, d));
    }
  };

  // In two steps, through a holding folder: two folders may swap names, or differ only in letter case.
  const holding = `${STORYLINE}/moving-${newUlid()}`;
  try {
    const held = moves.map((m, i) => ({
      m,
      path: `${holding}/${i}/${m.a.path.slice(m.a.path.lastIndexOf('/') + 1)}`,
      light: m.a.lightweightPath ? `${holding}/${i}/${m.a.lightweightPath.slice(m.a.lightweightPath.lastIndexOf('/') + 1)}` : null,
    }));
    for (const h of held) await place(h.m, { path: h.m.a.path, light: h.m.a.lightweightPath }, h);
    await sweep(moves.map((m) => dirOf(m.a.path)));
    for (const h of held) await place(h.m, h, { path: h.m.to, light: h.m.toLight });
    for (let i = 0; i < held.length; i++) await blobs.removeEmptyDir(projectId, `${holding}/${i}`);
    await blobs.removeEmptyDir(projectId, holding);
  } catch (e) {
    await undo();
    throw e;
  }
  return undo;
}

/**
 * Moves the files of every segment folder whose name the change altered (files directly in it: older takes and
 * files no take uses). Runs inside the change's transaction; returns how to put the disk back.
 */
export async function renameStorylineFolders(q: Q, projectId: string, before: StorylineState): Promise<() => Promise<void>> {
  if (before.owners.size === 0) return async () => undefined;
  const after = await folderNames(q, projectId);
  const files = await filesInStoryline(q, projectId);
  const target = (a: AssetRow): string | null => {
    const owner = before.owners.get(lower(dirOf(a.path)));
    if (!owner) return null;
    const was = before.names.get(owner)?.folder;
    const is = after.get(owner)?.folder;
    // A removed segment's files stay where they are, and so do folders whose name this change did not alter.
    return is && is !== was && is !== dirOf(a.path) ? is : null;
  };
  const wanted = files.flatMap((a) => {
    const folder = target(a);
    return folder ? [{ a, folder, base: splitName(a.path.slice(a.path.lastIndexOf('/') + 1)).base }] : [];
  });
  return relocate(q, projectId, files, wanted);
}

/**
 * Puts every file a take uses in its scene's folder, under the current naming rule (the scene folders, 2026-12-01).
 * With `segmentId`, only the takes of that segment. Safe to repeat; runs inside the change's transaction and returns
 * how to put the disk back. A file used by takes in several scenes stays in any of their folders it is already in.
 */
export async function placeStorylineTakes(q: Q, projectId: string, segmentId?: string): Promise<{ undo: () => Promise<void>; moved: number }> {
  const files = await filesInStoryline(q, projectId);
  if (files.length === 0) return { undo: async () => undefined, moved: 0 };
  const uses = await q
    .select({ assetId: clip.assetId, origin: clip.origin, scenePos: scene.position, sceneLabel: scene.label,
      segPos: segment.position, segTitle: segment.title, chapterPos: chapter.position, chapterTitle: chapter.title, appendix: chapter.appendix, editionId: chapter.editionId })
    .from(clip)
    .innerJoin(asset, eq(asset.id, clip.assetId))
    .innerJoin(cue, eq(cue.id, clip.cueId))
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    // Pointer takes never move a file: it stays where the edition that made it keeps it.
    .where(and(eq(asset.projectId, projectId), inAnyStoryline(), isNull(clip.sourceClipId), segmentId ? eq(segment.id, segmentId) : undefined));
  if (uses.length === 0) return { undo: async () => undefined, moved: 0 };
  const appendixes = await appendixesByEdition(q, projectId);
  const roots = await storylineRootsOf(q, projectId);
  const byAsset = new Map<string, { folders: string[]; origin: string }>();
  for (const u of uses) {
    const folder = `${storylineFolder(chapterIndexLabel(u.chapterPos, u.appendix, appendixes.get(u.editionId) ?? []), u.chapterTitle, u.segPos, u.segTitle, roots.get(u.editionId) ?? STORYLINE)}/${sceneFolder(u.scenePos, u.sceneLabel)}`;
    const e = byAsset.get(u.assetId) ?? { folders: [], origin: u.origin };
    e.folders.push(folder);
    byAsset.set(u.assetId, e);
  }
  const wanted: Wanted[] = [];
  for (const a of files) {
    const e = byAsset.get(a.id);
    if (!e) continue;
    const dir = dirOf(a.path);
    const folder = e.folders.find((f) => lower(f) === lower(dir)) ?? e.folders[0]!;
    const { base } = splitName(a.path.slice(a.path.lastIndexOf('/') + 1));
    const next = migratedTakeName(base, e.origin) ?? base;
    if (folder !== dir || next !== base) wanted.push({ a, folder, base: next });
  }
  return { undo: await relocate(q, projectId, files, wanted), moved: wanted.length };
}

/** Startup task: every project's takes into their scene folders, under the current names (2026-12-01). */
export async function placeAllStorylineTakes(log?: { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }): Promise<void> {
  const ids = await withDb((db) => db.select({ id: project.id }).from(project));
  for (const { id } of ids) {
    let undo: (() => Promise<void>) | undefined;
    try {
      const moved = await inTransaction(async (tx) => { const r = await placeStorylineTakes(tx, id); undo = r.undo; return r.moved; });
      if (moved) log?.info({ project: id, moved }, 'Storyline takes moved into their scene folders');
    } catch (e) {
      await undo?.();
      log?.error({ project: id, err: e }, 'Could not move the Storyline takes into their scene folders');
    }
  }
}

/**
 * A cue's text changed: its takes' file names follow its first words (2026-12-20). A take is renamed when its file is
 * in a Storyline, is used by this cue only (not a pointer take), and its name is `{MMSS}.{kind}{n} - {lane} - {text}`
 * with the cue's current lane; only the text part changes, and only when it differs. Runs inside the change's
 * transaction; returns how many files were renamed and how to put the disk back.
 */
export async function renameTakesToText(q: Q, cueId: string): Promise<{ undo: () => Promise<void>; renamed: number }> {
  const none = { undo: async () => undefined, renamed: 0 };
  const row = (await q.select({ text: cue.textMd, lane: lane.title, projectId: chapter.projectId })
    .from(cue)
    .innerJoin(lane, eq(lane.id, cue.laneId))
    .innerJoin(scene, eq(scene.id, cue.sceneId))
    .innerJoin(segment, eq(segment.id, scene.segmentId))
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    .where(eq(cue.id, cueId))
    .limit(1))[0];
  if (!row) return none;
  const own = await q.selectDistinct({ assetId: clip.assetId }).from(clip).where(and(eq(clip.cueId, cueId), isNull(clip.sourceClipId)));
  if (own.length === 0) return none;
  const ids = own.map((o) => o.assetId);
  // A file other cues play too (a cue split in two, a file chosen in the Library) keeps its name.
  const shared = new Set((await q.select({ assetId: clip.assetId, cueId: clip.cueId }).from(clip).where(inArray(clip.assetId, ids)))
    .filter((c) => c.cueId !== cueId).map((c) => c.assetId));
  const lanePart = sanitizePart(row.lane);
  const textPart = sanitizePart(row.text, TEXT_PART_MAX);
  const files = await filesInStoryline(q, row.projectId);
  const wanted: Wanted[] = [];
  for (const a of files) {
    if (!ids.includes(a.id) || shared.has(a.id)) continue;
    const { base } = splitName(a.path.slice(a.path.lastIndexOf('/') + 1));
    const m = /^(\d{4}\.[RGU]\d+ - )(.*)$/.exec(base);
    if (!m || !m[2]!.startsWith(`${lanePart} - `)) continue;
    const was = m[2]!.slice(lanePart.length + 3).replace(/ \(\d+\)$/, '');
    if (was === textPart) continue;
    wanted.push({ a, folder: dirOf(a.path), base: `${m[1]}${lanePart} - ${textPart}` });
  }
  if (wanted.length === 0) return none;
  return { undo: await relocate(q, row.projectId, files, wanted), renamed: wanted.length };
}
