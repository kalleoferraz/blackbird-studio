// Where this app runs, as its server says (src/server/env.ts). Until that is known, and offline, it counts as live.
import { useSyncExternalStore } from 'react';
import type { AppEnv } from '../../src/server/env.ts';

export interface EnvInfo { env: AppEnv; commit?: string | null }
let now: EnvInfo = { env: 'live' };
const heard = new Set<() => void>();
export async function loadEnv(): Promise<void> {
  try {
    const r = await fetch('/api/env', { cache: 'no-store' });
    if (r.ok) { now = await r.json() as EnvInfo; for (const f of heard) f(); }
  } catch { /* offline */ }
}
export const envInfo = () => now;
export const useEnv = (): EnvInfo => useSyncExternalStore((f) => { heard.add(f); return () => heard.delete(f); }, envInfo);
