import { asc, and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiMessage, aiRun, assistant, cue, type AssistantContext } from '../db/schema.js';
import { roughTokens } from '../llm/context.js';
import { MAX_OUTPUT, correction } from '../llm/jobs.js';
import { projectModels } from '../llm/settings.js';
import { getUserSetting, putUserSetting } from '../settings/settings.js';
import { CURRENCIES, costParts, type CostParts, type Currency, type Price } from '../shared/llm.js';
import type { Suggestion } from '../shared/suggestions.js';
import { checkId, projectOf } from './access.js';
import { NO_CONTEXT, readiness, type AssistantRow } from './assistants.js';
import { HttpError, asBody, badRequest, notFound } from './http.js';
import { listModels, type ModelView } from './models.js';
import { projectOwner } from './owner.js';

/** What private chats and shared threads have in common: the message as shown, what a prompt reads, its estimate and the monthly limit. */

export type MessageRow = typeof aiMessage.$inferSelect;
export type RunRow = typeof aiRun.$inferSelect;
export interface MessageView {
  /** The changes an answer suggests, with what was decided about each. */
  suggestions: Suggestion[];
  id: string; kind: 'user' | 'assistant' | 'topic'; text: string; focusCueId: string | null; state: MessageRow['state']; ending: string | null; error: string | null; at: string;
  userId: string | null; assistantId: string | null; promptId: string | null; asLead: boolean;
  /** Taken from another talk, where it was written then and its cost is counted. */
  movedAt: string | null; removed: boolean;
  /** An answer marked as well done, and by whom (null: someone who left); false when it is not. */
  wellDone: false | { by: string | null };
  /** What the answer used and cost, once known. `guessed`: it was cut off, so this is an estimate. */
  used: { model: string; input: number; cached: number; cacheWrite: number; output: number; /** The part of `output` that was hidden reasoning; null when the provider does not say. */ reasoning: number | null; webSearches: number; provider: string; currency: Currency; cost: number; parts: CostParts | null; guessed: boolean } | null;
  /** What was sent and received is kept, and this reader may see it. */
  traced: boolean;
}
export const TEXT_MAX = 30_000;

export function viewMessage(m: MessageRow, r: RunRow | undefined, trace: boolean, /** The project hides prices from the reader. */ hideCosts: boolean): MessageView {
  return {
    id: m.id, kind: m.kind, text: m.text, suggestions: m.suggestions ?? [], focusCueId: m.focusCueId, state: m.state, ending: m.ending, error: m.error, at: m.createdAt.toISOString(),
    userId: m.userId, assistantId: m.assistantId, promptId: m.promptId, asLead: m.asLead, movedAt: m.movedAt?.toISOString() ?? null, removed: !!m.removedAt, wellDone: m.wellDone && { by: m.wellDoneBy },
    used: !hideCosts && r && r.cost !== null && r.currency ? { model: r.model, input: (r.input ?? 0) + (r.cached ?? 0) + (r.cacheWrite ?? 0), cached: r.cached ?? 0, cacheWrite: r.cacheWrite ?? 0, output: r.output ?? 0, reasoning: r.reasoning, webSearches: r.webSearches ?? 0, provider: r.provider, currency: r.currency as Currency, cost: r.cost, parts: r.costParts, guessed: r.guessed } : null,
    traced: trace && !!r?.traced,
  };
}
export const messagesOf = (q: Q, threadId: string) => q.select().from(aiMessage).where(eq(aiMessage.threadId, threadId)).orderBy(asc(aiMessage.createdAt), asc(aiMessage.id));
/** The newest run of each message: a retry makes another. */
export async function runsOf(q: Q, messageIds: string[]): Promise<Map<string, RunRow>> {
  if (!messageIds.length) return new Map();
  const rows = await q.select().from(aiRun).where(inArray(aiRun.messageId, messageIds)).orderBy(asc(aiRun.createdAt), asc(aiRun.id));
  return new Map(rows.map((r) => [r.messageId!, r]));
}
export const busy = async (q: Q, threadId: string): Promise<boolean> =>
  (await q.select({ id: aiMessage.id }).from(aiMessage).where(and(eq(aiMessage.threadId, threadId), inArray(aiMessage.state, ['waiting', 'running']))).limit(1)).length > 0;

export interface Ready { model: ModelView; price: Price; payerId: string }
/** The model the assistant answers with and whose key pays, or a 409 that says what is missing. */
export async function ready(q: Q, a: AssistantRow): Promise<Ready> {
  const { model, problem } = readiness(a, await projectModels(q, a.projectId), await listModels(q));
  const payerId = await projectOwner(q, a.projectId);
  if (problem || !model?.price || !payerId) throw new HttpError(409, 'assistant_not_ready', `${a.nickname}: ${problem ?? 'cannot answer now.'}`);
  return { model, price: model.price as Price, payerId };
}

/** What this prompt reads: what is chosen for the talk (`own`), or for once another part of the script. The talk's documents stay. */
export async function contextFor(q: Q, projectId: string, own: AssistantContext | null, v: unknown): Promise<AssistantContext> {
  const base = own ?? NO_CONTEXT;
  if (v === undefined || v === null) return base;
  const b = asBody(v);
  if (b.kind === 'none') return { ...base, script: false, parts: [], index: undefined }; // only the titles: then with them
  if (b.kind === 'script') return { ...base, script: true, parts: [] };
  if (b.kind !== 'chapter' && b.kind !== 'segment' && b.kind !== 'scene') throw badRequest('invalid_context');
  const id = checkId(b.id);
  if ((await projectOf(q, b.kind, id)) !== projectId) throw notFound();
  return { ...base, script: false, parts: [{ kind: b.kind, id }] };
}
export async function focusOf(q: Q, projectId: string, v: unknown): Promise<string | null> {
  if (v === undefined || v === null) return null;
  const id = checkId(v);
  return (await q.select({ id: cue.id }).from(cue).where(eq(cue.id, id)).limit(1)).length && (await projectOf(q, 'cue', id)) === projectId ? id : null;
}

/** Everything that may name a part of the script in a message. */
export const textsIn = (m: Pick<MessageRow, 'text' | 'suggestions'>): string[] => [m.text, ...(m.suggestions ?? []).flatMap((s) => [s.link, s.beside, s.created ?? '', s.reason])];

/** One end of an estimate, by token category. */
export interface EstimateSide { read: number; written: number; input: number; output: number; parts: CostParts }
/** `least` and `most`: what `low` and `high` are made of. */
export interface Estimate { model: string; input: number; currency: Currency; low: number; high: number; least: EstimateSide; most: EstimateSide; tooLong: boolean }
/**
 * What a prompt will about cost, before it is sent: at least with everything kept in the provider's cache and a short
 * answer, at most with nothing kept and a long one, by what this model's answers were like. `kept`: what may be in the
 * cache already, in rough tokens; `others`: how many answers of others a lead reads as well; `fresh`: what is sent anew each time.
 */
export async function estimateOf(q: Q, { model, price }: Ready, kept: number, text: string, others = 0, fresh = 0): Promise<Estimate> {
  const factor = await correction(model.id);
  const outputs = (await q.select({ o: aiRun.output }).from(aiRun).where(and(eq(aiRun.modelId, model.id), eq(aiRun.state, 'done'))).orderBy(desc(aiRun.createdAt)).limit(30)).map((r) => r.o ?? 0).filter((n) => n > 0).sort((x, y) => x - y);
  const cap = Math.min(MAX_OUTPUT, model.maxOutput ?? MAX_OUTPUT);
  const at = (share: number, none: number) => Math.min(cap, outputs.length >= 5 ? outputs[Math.min(outputs.length - 1, Math.floor(share * outputs.length))]! : none);
  const old = Math.round(kept * factor), said = Math.max(1, Math.round((roughTokens(text) + fresh) * factor)), few = said + others * 150, many = said + others * 2000;
  const side = (read: number, written: number, input: number, output: number): EstimateSide => ({ read, written, input, output, parts: costParts(price, { input, cached: read, cacheWrite: written, output, reasoning: null, webSearches: 0 }) });
  const sum = (x: EstimateSide) => x.parts.input + x.parts.cacheRead + x.parts.cacheWrite + x.parts.output, long = at(0.9, 4000);
  // Written to the cache or not, whichever costs more.
  const plain = side(0, 0, old + many, long), written = side(0, old, many, long), least = side(old, 0, few, at(0.1, 150)), most = sum(plain) > sum(written) ? plain : written;
  return { model: model.name, input: old + few, currency: price.currency, low: sum(least), high: sum(most), least, most, tooLong: model.contextTokens !== null && old + many + cap > model.contextTokens };
}

// ---- consumption -----------------------------------------------------------------------------------

/** Per month (UTC) and currency, over all projects of an owner (`user_setting`). */
const AI_LIMITS = 'AI_LIMITS';
export type Limits = Partial<Record<Currency, number>>;
export async function limitsOf(q: Q, ownerId: string): Promise<Limits> {
  try { return JSON.parse((await getUserSetting(q, ownerId, AI_LIMITS)) ?? '{}') as Limits; } catch { return {}; }
}
export async function setLimits(q: Q, ownerId: string, v: unknown): Promise<void> {
  const b = asBody(v), out: Limits = {};
  for (const c of CURRENCIES) {
    const n = b[c];
    if (n === undefined || n === null) continue;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e6) throw badRequest('invalid_limit');
    out[c] = n;
  }
  await putUserSetting(q, ownerId, AI_LIMITS, Object.keys(out).length ? JSON.stringify(out) : null);
}
/** The month's first and last moment; `month` as "2026-12", the present one when left out. */
export function monthRange(month?: unknown): { month: string; from: Date; to: Date } {
  const m = typeof month === 'string' && month ? month : new Date().toISOString().slice(0, 7);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(m)) throw badRequest('invalid_month');
  const [y, n] = m.split('-').map(Number) as [number, number];
  return { month: m, from: new Date(Date.UTC(y, n - 1, 1)), to: new Date(Date.UTC(y, n, 1)) };
}
export async function spentBy(q: Q, ownerId: string, month?: string): Promise<Limits> {
  const { from, to } = monthRange(month);
  const rows = await q.select({ c: aiRun.currency, s: sql<string>`SUM(${aiRun.cost})` }).from(aiRun).where(and(eq(aiRun.payerId, ownerId), gte(aiRun.createdAt, from), lt(aiRun.createdAt, to))).groupBy(aiRun.currency);
  return Object.fromEntries(rows.filter((r) => r.c && r.s !== null).map((r) => [r.c!, Number(r.s)]));
}
/** Refuses a prompt once the owner's limit for the month is reached. An answer already being written may still go a little over. */
export async function withinLimit(q: Q, ownerId: string, currencies: Currency[]): Promise<void> {
  const limits = await limitsOf(q, ownerId);
  if (!currencies.some((c) => limits[c] !== undefined)) return;
  const spent = await spentBy(q, ownerId);
  for (const c of new Set(currencies)) if (limits[c] !== undefined && (spent[c] ?? 0) >= limits[c]!)
    throw new HttpError(409, 'ai_limit', `This month's limit for the AI assistants is reached. The project's owner can raise it.`);
}

/** The size of a prompt stays, for whoever may not see what it costs. */
export function withoutCosts<E extends Estimate>(e: E): E {
  const bare = (x: EstimateSide): EstimateSide => ({ ...x, parts: { ...x.parts, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } });
  return { ...e, low: 0, high: 0, least: bare(e.least), most: bare(e.most) };
}

export const assistantRow = async (q: Q, id: string): Promise<AssistantRow | undefined> => (await q.select().from(assistant).where(eq(assistant.id, id)).limit(1))[0];
