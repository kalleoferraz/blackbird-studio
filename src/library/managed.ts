import { and, eq, sql } from 'drizzle-orm';
import { withDb, type Q } from '../db/client.js';
import { asset, chapter, character, edition, project } from '../db/schema.js';
import { blobStore } from '../storage/blob-store.js';
import { cleanFileName } from './files.js';

/**
 * The folders the app creates and manages in every media project's library. Their spelling lives here only:
 * the library routes, the picture upload and the startup normalisation all use these names.
 */
export const STORYLINE = 'Storyline';
export const CHARACTERS = 'Characters';
export const MANAGED_ROOTS = [STORYLINE, CHARACTERS] as const;
/** The uploads of documents, one folder per group. It exists once something was uploaded. */
export const DOCUMENTS = 'Documents';
/** Deleted files waiting to be erased (src/library/trash.ts). Not part of the library's own folders. */
export const TRASH = 'Trash';
export const isTrash = (p: string) => p.toLowerCase() === TRASH.toLowerCase() || p.toLowerCase().startsWith(TRASH.toLowerCase() + '/');
export const isDocumentsRoot = (p: string) => p.toLowerCase() === DOCUMENTS.toLowerCase();

const lower = (s: string) => s.toLowerCase();

/** `Storyline` itself or anything below it (any letter case, as the library treats names case-insensitively). */
export const isStoryline = (p: string) => lower(p) === lower(STORYLINE) || lower(p).startsWith(lower(STORYLINE) + '/')
  // An edition's Storyline (Editions/{folder}/Storyline) is managed the same way.
  || /^editions\/[^/]+\/storyline(\/|$)/.test(lower(p));
export const isCharactersRoot = (p: string) => lower(p) === lower(CHARACTERS);

/** The library folder of a character; its profile picture is the file `Profile.<ext>` in it. */
export const pictureFolder = (characterFolder: string) => `${CHARACTERS}/${characterFolder}`;

/** The library folder of a group of documents. */
export const documentFolder = (groupName: string) => `${DOCUMENTS}/${cleanFileName(groupName)}`;

/** The managed folder with a character's voice samples for cloning (Bible, decision log 2026-11-20). */
export const VOICE_SAMPLES = 'Voice Samples';
export const voiceSamplesFolder = (characterFolder: string) => `${CHARACTERS}/${characterFolder}/${VOICE_SAMPLES}`;

/**
 * Brings one project's managed folders to the current spelling: the folders on disk and the paths of the files in
 * them (`path` and `lightweight_path`). Safe to repeat. Returns what it changed.
 */
export async function normalizeManagedFolders(q: Q, projectId: string): Promise<{ folders: number; files: number }> {
  let folders = 0;
  let files = 0;
  const blobs = blobStore();
  for (const canonical of [...MANAGED_ROOTS, DOCUMENTS]) {
    const n = canonical.length;
    // The path columns compare without regard to case, so BINARY tells the spellings apart.
    for (const col of ['path', 'lightweight_path'] as const) {
      const c = sql.raw('`' + col + '`');
      const r = await q.execute(
        sql`UPDATE ${asset} SET ${c} = CONCAT(${canonical}, SUBSTRING(${c}, ${n + 1}))
            WHERE ${asset.projectId} = ${projectId} AND ${c} IS NOT NULL
              AND (${c} = ${canonical} OR ${c} LIKE ${canonical + '/%'})
              AND BINARY LEFT(${c}, ${n}) <> BINARY ${canonical}`,
      );
      if (col === 'path') files += Number((r as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
    }
    const spelled = (await blobs.listDirs(projectId, '')).filter((d) => lower(d) === lower(canonical));
    // Two spellings side by side can only happen on a case-sensitive disk; merging them is left to a person.
    if (spelled.length === 1 && spelled[0] !== canonical) {
      // A case-only change is two renames, because the disk may treat both spellings as one name.
      await blobs.rename(projectId, spelled[0]!, `${canonical}.renaming`);
      await blobs.rename(projectId, `${canonical}.renaming`, canonical);
      folders++;
    }
  }
  return { folders, files };
}

/** Startup task: normalises every project's managed folders. A failure in one project does not stop the others. */
export async function normalizeAllManagedFolders(log?: { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }): Promise<void> {
  const ids = await withDb((db) => db.select({ id: project.id }).from(project));
  for (const { id } of ids) {
    try {
      const done = await withDb((db) => normalizeManagedFolders(db, id));
      if (done.folders || done.files) log?.info({ project: id, ...done }, 'Managed library folders renamed');
    } catch (e) {
      log?.error({ project: id, err: e }, 'Could not normalise the managed library folders');
    }
  }
}

/** A chapter's index in file and folder names: `00A` to `00Z` for introductory chapters, `01` to `99` for the others. */
export function chapterIndexLabel(position: number, introductory: boolean, introCount: number): string {
  if (introductory) return `00${String.fromCharCode(64 + position)}`;
  return String(position - introCount).padStart(2, '0');
}

/** How many introductory chapters an edition has (chapter indexes count within the chapter's edition). */
export async function introCountOf(q: Q, editionId: string | null, projectId: string): Promise<number> {
  const rows = await q.select({ n: sql<number>`COUNT(*)` }).from(chapter)
    .where(and(editionId ? eq(chapter.editionId, editionId) : eq(chapter.projectId, projectId), eq(chapter.introductory, true)));
  return Number(rows[0]?.n ?? 0);
}

/** The number of introductory chapters of every edition of a project, by edition id. */
export async function introCountsOf(q: Q, projectId: string): Promise<Map<string | null, number>> {
  const rows = await q.select({ editionId: chapter.editionId, n: sql<number>`COUNT(*)` }).from(chapter)
    .where(and(eq(chapter.projectId, projectId), eq(chapter.introductory, true))).groupBy(chapter.editionId);
  return new Map(rows.map((r) => [r.editionId, Number(r.n)]));
}

/**
 * Removes the empty Voice Samples folders that were made with every character before 2026-12-04; the folder now
 * comes with the first sample. Safe to repeat: a folder with anything in it stays.
 */
export async function removeEmptyVoiceSampleFolders(log?: { info(o: unknown, m?: string): void; error(o: unknown, m?: string): void }): Promise<void> {
  const rows = await withDb((db) => db.select({ projectId: character.projectId, folder: character.folder }).from(character));
  let removed = 0;
  for (const r of rows) {
    try {
      if (await blobStore().removeEmptyDir(r.projectId, voiceSamplesFolder(r.folder))) removed++;
    } catch (e) {
      log?.error({ project: r.projectId, err: e }, 'Could not check a Voice Samples folder');
    }
  }
  if (removed) log?.info({ removed }, 'Empty Voice Samples folders removed');
}

/** The folder of the editions other than the original, in the library (Bible, section 5, Editions). */
export const EDITIONS = 'Editions';

/** The Storyline folder of an edition: the root one for the original, `Editions/{folder}/Storyline` for the others. */
export const storylineRootOf = (ed: { isOriginal: boolean; folder: string | null } | null | undefined): string =>
  !ed || ed.isOriginal || !ed.folder ? STORYLINE : `${EDITIONS}/${ed.folder}/${STORYLINE}`;

/** Each edition's Storyline folder, by edition id (null: chapters made before editions use the root one). */
export async function storylineRootsOf(q: Q, projectId: string): Promise<Map<string | null, string>> {
  const rows = await q.select({ id: edition.id, isOriginal: edition.isOriginal, folder: edition.folder }).from(edition).where(eq(edition.projectId, projectId));
  const m = new Map<string | null, string>([[null, STORYLINE]]);
  for (const r of rows) m.set(r.id, storylineRootOf(r));
  return m;
}

/** The Storyline folder a library path is in (the root one or an edition's), or null. */
export function storylineRootOfPath(path: string): string | null {
  const l = lower(path);
  if (l.startsWith(lower(STORYLINE) + '/')) return path.slice(0, STORYLINE.length);
  const m = /^(Editions\/[^/]+\/Storyline)\//i.exec(path);
  return m ? m[1]! : null;
}
