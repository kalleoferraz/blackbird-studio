/**
 * Keeps the Storyline folders named after their chapter and segment when a title or the order changes
 * (Bible, section 6, Storyline naming).
 *
 * A folder belongs to the segment whose takes use its files. Folders made earlier may carry older names, so the
 * name alone decides only where it agrees with those takes, or where no take uses the files any more.
 * Files keep their names; only the folders they are in change.
 */
import { and, eq, like } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { asset, chapter, clip, cue, scene, segment } from '../db/schema.js';
import { blobStore, PATH_MAX } from '../storage/blob-store.js';
import { dirOf, join, renameDerived, splitName, type AssetRow } from './files.js';
import { STORYLINE, chapterIndexLabel } from './managed.js';
import { sanitizePart, storylineFolder } from './storyline.js';

const lower = (s: string) => s.toLowerCase();

/** Each segment's folder under the current rule, and the shorter spelling used before 2026-11-28. */
async function folderNames(q: Q, projectId: string): Promise<Map<string, { folder: string; short: string }>> {
  const rows = await q
    .select({ id: segment.id, segPos: segment.position, segTitle: segment.title, chapterPos: chapter.position, chapterTitle: chapter.title, intro: chapter.introductory })
    .from(segment)
    .innerJoin(chapter, eq(chapter.id, segment.chapterId))
    .where(eq(chapter.projectId, projectId));
  const introCount = (await q.select({ id: chapter.id }).from(chapter).where(and(eq(chapter.projectId, projectId), eq(chapter.introductory, true)))).length;
  return new Map(rows.map((r) => {
    const index = chapterIndexLabel(r.chapterPos, r.intro, introCount);
    const short = [STORYLINE, `${index} - ${sanitizePart(r.chapterTitle)}`, `${String(r.segPos).padStart(2, '0')} - ${sanitizePart(r.segTitle)}`].join('/');
    return [r.id, { folder: storylineFolder(index, r.chapterTitle, r.segPos, r.segTitle), short }];
  }));
}

const filesInStoryline = (q: Q, projectId: string) =>
  q.select().from(asset).where(and(eq(asset.projectId, projectId), like(asset.path, `${STORYLINE}/%`)));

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
    .where(and(eq(asset.projectId, projectId), like(asset.path, `${STORYLINE}/%`)));
  const votes = new Map<string, Map<string, number>>();
  for (const u of uses) {
    const key = lower(dirOf(u.path));
    const of = votes.get(key) ?? new Map<string, number>();
    of.set(u.segmentId, (of.get(u.segmentId) ?? 0) + 1);
    votes.set(key, of);
  }
  const owners = new Map<string, string>();
  for (const dir of new Set(files.map((f) => dirOf(f.path)))) {
    if (dir.split('/').length !== 3) continue;
    const key = lower(dir);
    const named = (id: string) => { const n = names.get(id); return !!n && (lower(n.folder) === key || lower(n.short) === key); };
    const users = [...(votes.get(key) ?? [])].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const owner = users.length ? users.find(named) ?? users[0] : [...names.keys()].find(named);
    if (owner) owners.set(key, owner);
  }
  return { names, owners };
}

interface Move { a: AssetRow; to: string; toLight: string | null }

/**
 * Moves the files of every segment whose folder name the change altered. Runs inside the change's transaction;
 * returns how to put the disk back should the transaction fail.
 */
export async function renameStorylineFolders(q: Q, projectId: string, before: StorylineState): Promise<() => Promise<void>> {
  const undone: (() => Promise<void>)[] = [];
  const undo = async () => { for (const step of undone.splice(0).reverse()) await step().catch(() => undefined); };
  if (before.owners.size === 0) return undo;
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
  const moving = files.filter((a) => target(a) !== null);
  if (moving.length === 0) return undo;

  // Names in use by the files that stay; a moved file that would clash gets " (2)", " (3)", ...
  const ids = new Set(moving.map((a) => a.id));
  const used = new Set(files.filter((a) => !ids.has(a.id)).flatMap((a) => [a.path, a.lightweightPath]).filter((p): p is string => !!p).map(lower));
  const moves: Move[] = moving.map((a) => {
    const folder = target(a)!;
    const { base, ext } = splitName(a.path.slice(a.path.lastIndexOf('/') + 1));
    for (let n = 1; ; n++) {
      const name = n === 1 ? base + ext : `${base} (${n})${ext}`;
      const to = join(folder, name);
      const light = a.lightweightPath
        ? n === 1 ? a.lightweightPath.slice(a.lightweightPath.lastIndexOf('/') + 1) : renameDerived(a.lightweightPath.slice(a.lightweightPath.lastIndexOf('/') + 1), to, a.mediaKind)
        : null;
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
  /** Removes the folders left empty, segment folders first. */
  const sweep = async (dirs: string[]) => {
    for (const d of [...new Set([...dirs, ...dirs.map(dirOf)])].sort((x, y) => y.length - x.length)) {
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
