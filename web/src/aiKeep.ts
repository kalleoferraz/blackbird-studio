// The assistants, chats and threads seen since the app was opened, so that they can be read again without a connection.
// Only in memory, and only for the person signed in; with a connection the server's answer always replaces what is here.
const kept = new Map<string, unknown>();
let owner = '';
const MOST = 60;

/** Whoever is signed in: what another person saw is forgotten. */
export function keepFor(userId: string): void { if (userId !== owner) { owner = userId; kept.clear(); } }
export function keep(key: string, value: unknown): void {
  kept.delete(key); kept.set(key, value);
  if (kept.size > MOST) kept.delete(kept.keys().next().value!);
}
export const keptOf = <T>(key: string): T | null => (kept.get(key) as T | undefined) ?? null;
export const threadKey = (id: string) => `thread:${id}`;
