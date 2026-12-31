import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { desc, like } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { withDb, type Db } from '../db/client.js';
import { appSetting } from '../db/schema.js';
import { putSetting } from '../settings/settings.js';
import { signedIn } from './auth-routes.js';
import { builtEntry } from './ui.js';

/**
 * Where the app runs, told by the address it was opened with (Bible, decision log 2026-12-26): each environment has its own.
 * What is neither a developer's computer nor GoDaddy's Preview counts as live, whatever its domain.
 */
export type AppEnv = 'local' | 'preview' | 'live';
export function envOfHost(host: string): AppEnv {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.localhost') || h.endsWith('.local') || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(h)) return 'local';
  return h.includes('.preview.') ? 'preview' : 'live';
}
const envOf = (request: FastifyRequest): AppEnv => envOfHost(request.hostname);

/** The commit the code is at, read from the repository beside it, or from what its archive says; null when neither does. */
async function commitHere(): Promise<string | null> {
  const read = (path: string) => readFile(path, 'utf8').catch(() => '');
  const head = (await read('.git/HEAD')).trim(), ref = head.match(/^ref: (.+)$/)?.[1];
  const sha = !ref ? head : (await read(`.git/${ref}`)).trim() || (await read('.git/packed-refs')).split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] || '';
  // A host gets the files without the repository, as an archive: git writes the commit into COMMIT there (.gitattributes).
  const known = sha || (await read('COMMIT')).trim();
  return /^[0-9a-f]{40}$/.test(known) ? known : null;
}

/**
 * What the app runs from: the same files in Preview and in the app published from it. The built web files with a hash
 * in their name (`assets`) are left out: `index.html` and `precache.json` name them, so they tell one build from another.
 */
const RUNS_FROM = ['src', 'public/app', 'drizzle', 'package.json'];
const LEFT_OUT = 'public/app/assets';

async function filesUnder(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
  if (!entries) return [path];
  return (await Promise.all(entries.filter((e) => !e.name.startsWith('.') && `${path}/${e.name}` !== LEFT_OUT).map((e) => filesUnder(`${path}/${e.name}`)))).flat();
}

/** A short hash of a file's content, or null when it is not here. */
const hashOf = (file: string): Promise<string | null> =>
  readFile(file).then((body) => createHash('sha1').update(body).digest('hex').slice(0, 12), () => null);

/** The files of a commit, each with its hash, as Preview notes them. */
type Noted = Record<string, string>;
const KEY = 'commit:';
/** How many commits are remembered: the published app may be some behind Preview. */
const KEPT = 30;

async function filesHere(): Promise<Noted> {
  const files = (await Promise.all(RUNS_FROM.map(filesUnder))).flat().sort();
  const noted: Noted = {};
  for (const file of files) {
    const hash = await hashOf(file);
    if (hash) noted[file] = hash;
  }
  return noted;
}

const notes = (db: Db) => db.select({ key: appSetting.key, value: appSetting.value }).from(appSetting).where(like(appSetting.key, `${KEY}%`)).orderBy(desc(appSetting.updatedAt));

let lastNote = '';
/** Where the commit can be read, keeps it with its files in the database. Writes only when something changed since the last time. */
export async function noteCommit(): Promise<string | null> {
  const here = await commitHere();
  if (!here) return null;
  const value = JSON.stringify(await filesHere());
  if (lastNote === here + value) return here;
  await withDb(async (db) => {
    await putSetting(db, KEY + here, value);
    for (const old of (await notes(db)).slice(KEPT)) await putSetting(db, old.key, null);
  });
  lastNote = here + value;
  return here;
}

/**
 * The noted commit whose files are all here, the latest first. Only its own files are compared: publishing leaves files
 * of earlier versions behind, which say nothing. Without a match, `why` names what the closest one differs in.
 */
async function commitByFiles(): Promise<{ commit: string | null; why?: string }> {
  const rows = await withDb(notes), hashes = new Map<string, string | null>();
  let closest: { commit: string; differ: string[] } | null = null;
  for (const { key, value } of rows) {
    let noted: Noted;
    try { noted = JSON.parse(value) as Noted; } catch { continue; } // the first form of these notes had only the hash
    const commit = key.slice(KEY.length), differ: string[] = [];
    for (const [file, hash] of Object.entries(noted)) {
      if (!hashes.has(file)) hashes.set(file, await hashOf(file));
      const own = hashes.get(file);
      if (own !== hash) differ.push(own ? file : `${file} (missing)`);
    }
    if (!Object.keys(noted).length) continue;
    if (!differ.length) return { commit };
    if (!closest || differ.length < closest.differ.length) closest = { commit, differ };
  }
  return { commit: null, why: closest ? `closest is ${closest.commit.slice(0, 7)}, ${closest.differ.length} files differ: ${closest.differ.slice(0, 8).join(', ')}` : 'Preview has noted no commit yet' };
}

/**
 * The commit the app runs. The published app has neither the repository nor a filled COMMIT, but Preview, which runs
 * the same files first, can read it, and notes it with its files in the database they share.
 */
export async function commit(): Promise<string | null> {
  const here = await commitHere();
  if (!here) return commitByFiles().then((r) => r.commit, () => null);
  await noteCommit().catch(() => {});
  return here;
}

let looked: { at: number; page: number; commit: string | null } | null = null;
/**
 * The same for pages that ask every few seconds (`GET /api/version`): nothing is noted, and where the commit has to be
 * found by comparing files, that is done again only for another page, or once a minute (every ten seconds while unknown).
 */
async function commitNow(): Promise<string | null> {
  const here = await commitHere();
  if (here) return here;
  const page = await stat('public/app/index.html').then((s) => s.mtimeMs, () => 0), now = Date.now();
  if (looked && looked.page === page && now - looked.at < (looked.commit ? 60_000 : 10_000)) return looked.commit;
  looked = { at: now, page, commit: looked?.page === page ? looked.commit : null }; // others who ask meanwhile do not start it again
  looked = { at: now, page, commit: await commitByFiles().then((r) => r.commit, () => null) };
  return looked.commit;
}

/**
 * At startup, and then every minute where the commit can be read: an update that changes only the web app does not
 * restart Preview. Where it cannot be read and is not known either, the log says why.
 */
export async function watchCommit(log: FastifyBaseLogger): Promise<void> {
  try {
    if (await noteCommit()) {
      setInterval(() => { void noteCommit().catch(() => {}); }, 60_000).unref();
      return;
    }
    const { commit: known, why } = await commitByFiles();
    if (known) log.info(`Commit ${known}`);
    else log.warn(`Commit unknown: ${why}`);
  } catch (err) {
    log.warn(err, 'The commit could not be noted or looked up');
  }
}

/** Everyone outside the live app; in it, developers. */
const seesCommit = async (request: FastifyRequest, env: AppEnv): Promise<boolean> => env !== 'live' || !!(await signedIn(request))?.developer;

export function registerEnvRoutes(app: FastifyInstance): void {
  app.get('/api/env', async (request, reply) => {
    const env = envOf(request);
    return reply.header('cache-control', 'no-store').send(await seesCommit(request, env) ? { env, commit: await commit() } : { env });
  });
  // What the open page compares itself with (web/src/UpdateWatch.tsx). Empty for those who are not told the commit.
  app.get('/api/version', async (request, reply) => reply.header('cache-control', 'no-store')
    .send(await seesCommit(request, envOf(request)) ? { commit: await commitNow(), entry: await builtEntry() } : {}));
}
