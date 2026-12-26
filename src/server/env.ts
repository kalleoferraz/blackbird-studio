import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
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

/** The commit the code is at, read from the repository beside it; null where there is none. */
async function commit(): Promise<string | null> {
  const read = (path: string) => readFile(path, 'utf8').catch(() => '');
  const head = (await read('.git/HEAD')).trim(), ref = head.match(/^ref: (.+)$/)?.[1];
  const sha = !ref ? head : (await read(`.git/${ref}`)).trim() || (await read('.git/packed-refs')).split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] || '';
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** Everyone outside the live app; in it, developers. */
const seesCommit = async (request: FastifyRequest, env: AppEnv): Promise<boolean> => env !== 'live' || !!(await signedIn(request))?.developer;

export function registerEnvRoutes(app: FastifyInstance): void {
  app.get('/api/env', async (request, reply) => {
    const env = envOf(request);
    return reply.header('cache-control', 'no-store').send(await seesCommit(request, env) ? { env, commit: await commit() } : { env });
  });
}
