import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withDb } from '../db/client.js';
import { getSetting, putSetting } from '../settings/settings.js';
import { signedIn } from './auth-routes.js';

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

/** What the app runs from: the same files in Preview and in the app published from it. */
const RUNS_FROM = ['src', 'public/app', 'drizzle', 'package.json'];

async function filesUnder(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
  if (!entries) return [path];
  return (await Promise.all(entries.filter((e) => !e.name.startsWith('.')).map((e) => filesUnder(`${path}/${e.name}`)))).flat();
}

/** One hash of those files, by their names and contents. */
async function fingerprint(): Promise<string> {
  const hash = createHash('sha1');
  for (const file of (await Promise.all(RUNS_FROM.map(filesUnder))).flat().sort()) {
    const body = await readFile(file).catch(() => null);
    if (body) hash.update(`${file}\0${body.length}\0`).update(body);
  }
  return hash.digest('hex');
}

/**
 * The commit the app runs. The published app has neither the repository nor a filled COMMIT, but Preview, which runs
 * the same files first, can read it: there it is kept in the database they share, under the files' fingerprint.
 * Asked at startup too, so that opening Preview is not needed before publishing.
 */
export async function commit(): Promise<string | null> {
  const key = `commit:${await fingerprint()}`, here = await commitHere();
  if (!here) return withDb((db) => getSetting(db, key)).catch(() => null);
  await withDb((db) => putSetting(db, key, here)).catch(() => {});
  return here;
}

/** Everyone outside the live app; in it, developers. */
const seesCommit = async (request: FastifyRequest, env: AppEnv): Promise<boolean> => env !== 'live' || !!(await signedIn(request))?.developer;

export function registerEnvRoutes(app: FastifyInstance): void {
  app.get('/api/env', async (request, reply) => {
    const env = envOf(request);
    return reply.header('cache-control', 'no-store').send(await seesCommit(request, env) ? { env, commit: await commit() } : { env });
  });
}
