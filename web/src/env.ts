// Where this app runs, as its server says (src/server/env.ts). Until that is known, and offline, it counts as live.
import type { AppEnv } from '../../src/server/env.ts';

export interface EnvInfo { env: AppEnv; commit?: string | null }
let now: EnvInfo = { env: 'live' };
/** Asked again when someone signs in: the commit is told to developers in the live app too. */
export async function loadEnv(): Promise<void> {
  try {
    const r = await fetch('/api/env', { cache: 'no-store' });
    if (r.ok) now = await r.json() as EnvInfo;
  } catch { /* offline */ }
}
export const envInfo = () => now;
