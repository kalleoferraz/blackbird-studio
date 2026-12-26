import { and, desc, eq, gte, isNotNull, ne } from 'drizzle-orm';
import type { Q } from '../db/client.js';
import { aiRun, aiTrace, user } from '../db/schema.js';
import { roughTokens } from '../llm/context.js';
import { correction } from '../llm/jobs.js';
import { chargedUsage, costOf, type Currency, type Price, type Usage } from '../shared/llm.js';
import { HttpError } from './http.js';
import { projectOwner } from './owner.js';
import { listModels } from './models.js';
import type { RunRow } from './prompts.js';

const isDeveloper = async (q: Q, userId: string): Promise<boolean> => !!(await q.select({ d: user.developer }).from(user).where(eq(user.id, userId)).limit(1))[0]?.d;
/** Who may see what was sent for an answer: a developer, in their own projects, as it holds the owner's prompts. The same in every environment. */
export const mayTrace = async (q: Q, userId: string, projectId: string): Promise<boolean> => (await projectOwner(q, projectId)) === userId && isDeveloper(q, userId);
/** Whether it is kept at all: only where there is someone to see it. `asker`: whose private chat it is, which nobody else reads. */
export const keepsTrace = async (q: Q, ownerId: string, asker: string = ownerId): Promise<boolean> => asker === ownerId && isDeveloper(q, ownerId);

/** What was sent for an answer and what came back, with what the providers' caches should have made of it. For developing the prompts. */
export interface TraceView {
  provider: string; model: string; at: string; request: unknown; response: unknown;
  /** The pieces of the text sent, `kept`: up to the last cache mark. Null for what was kept before 2026-12-26. */
  parts: { title: string; text: string; tokens: number; kept: boolean }[] | null;
  /** The request without its text. */
  settings: unknown;
  tokens: { kept: number; fresh: number };
  currency: Currency | null;
  /** The input's estimated cost when nothing of it is in the cache yet, and when the same beginning was sent just before. */
  first: InputGuess | null; second: InputGuess | null;
  /** This request, by what had been sent shortly before it; and what the provider then reported. */
  expected: InputGuess | null; reported: InputGuess | null;
  /** Estimated from the text one sees; reported by the provider, hidden reasoning included. */
  output: { estimated: OutputCost; reported: OutputCost | null };
}
export interface OutputCost { tokens: number; /** How much of it was hidden reasoning; null when not told. */ reasoning: number | null; cost: number | null }
export interface InputGuess { read: number; written: number; fresh: number; cost: number }

type Body = Record<string, any>;
const words = (l: unknown): string[] => (Array.isArray(l) ? l.map((x) => String(x?.text ?? '')) : []);
function textsOf(b: Body): string[] {
  if (b.systemInstruction) return [...words(b.systemInstruction.parts), ...words(b.contents?.[0]?.parts)]; // Gemini
  if (b.input) return [...words(b.input[0]?.content), ...words(b.input[1]?.content)]; // OpenAI
  if (Array.isArray(b.system)) return [...words(b.system), ...words(b.messages?.[0]?.content)]; // Claude
  return [...words(b.messages?.[0]?.content), ...words(b.messages?.[1]?.content)]; // OpenRouter
}
/** The words of an answer, without its hidden reasoning. */
function answerOf(b: Body | null): string {
  if (!b) return '';
  if (Array.isArray(b.candidates)) return (b.candidates[0]?.content?.parts ?? []).filter((x: any) => !x?.thought).map((x: any) => x?.text ?? '').join(''); // Gemini
  if (Array.isArray(b.output)) return b.output.filter((x: any) => x?.type === 'message').flatMap((x: any) => words(x.content)).join(''); // OpenAI
  if (Array.isArray(b.content)) return b.content.filter((x: any) => x?.type === 'text').map((x: any) => x.text ?? '').join(''); // Claude
  return String(b.choices?.[0]?.message?.content ?? b.text ?? ''); // OpenRouter, or one that was cut off
}
/** How long a beginning stays in the cache, in minutes; Gemini and OpenRouter do not promise a time. */
const KEPT_MIN: Record<string, number> = { anthropic: 5, openai: 30, google: 5, openrouter: 5 };

export async function traceView(q: Q, run: RunRow): Promise<TraceView> {
  const row = (await q.select().from(aiTrace).where(eq(aiTrace.runId, run.id)).limit(1))[0];
  if (!row) throw new HttpError(404, 'not_kept', 'This is no longer kept: it stays for two weeks.');
  const request = JSON.parse(row.request ?? 'null') as Body | null, texts = request ? textsOf(request) : [], named = row.parts && row.parts.length === texts.length ? row.parts : null;
  const counted = run.output !== null && !run.guessed;
  const rough = texts.reduce((n, t) => n + roughTokens(t), 0), real = counted ? (run.input ?? 0) + (run.cached ?? 0) + (run.cacheWrite ?? 0) : 0;
  const factor = rough > 0 && real > 0 ? real / rough : await correction(run.modelId);
  const parts = named && texts.map((text, i) => ({ title: named[i]!.title, text, tokens: Math.round(roughTokens(text) * factor), kept: named[i]!.kept }));
  const sum = (l: { tokens: number }[]) => l.reduce((n, x) => n + x.tokens, 0);
  const kept = parts ? sum(parts.filter((x) => x.kept)) : 0, fresh = parts ? sum(parts.filter((x) => !x.kept)) : Math.round(rough * factor);
  const price = ((await listModels(q)).find((m) => m.id === run.modelId)?.price ?? null) as Price | null;
  const none = { output: 0, reasoning: null, webSearches: 0 };
  const guess = (read: number, written: number, plain: number): InputGuess | null => price && { read, written, fresh: plain, cost: costOf(price, chargedUsage(run.provider, price, { ...none, input: plain, cached: read, cacheWrite: written } as Usage)) };

  // The longest beginning that an earlier request had left in the cache.
  let read = 0;
  if (parts && run.modelId) {
    const start = run.createdAt.getTime(), since = new Date(start - (KEPT_MIN[run.provider] ?? 5) * 60_000);
    const earlier = await q.select({ id: aiRun.id, request: aiTrace.request, parts: aiTrace.parts, done: aiRun.finishedAt }).from(aiRun).innerJoin(aiTrace, eq(aiTrace.runId, aiRun.id))
      .where(and(eq(aiRun.modelId, run.modelId), eq(aiRun.payerId, run.payerId!), ne(aiRun.id, run.id), isNotNull(aiRun.finishedAt), gte(aiRun.finishedAt, since))).orderBy(desc(aiRun.finishedAt)).limit(12);
    // A lead begins once the others are done; everyone else when asked.
    const until = run.after && run.finishedAt ? run.finishedAt.getTime() - 1 : start;
    for (const e of earlier) {
      if ((e.done!.getTime() > until && e.id !== run.follows) || !e.parts || !e.request) continue;
      const theirs = textsOf(JSON.parse(e.request) as Body);
      let same = 0;
      while (same < parts.length && parts[same]!.kept && e.parts[same]?.kept && theirs[same] === texts[same]) same++;
      if (run.provider === 'anthropic' || run.provider === 'openai') while (same > 0 && !e.parts[same - 1]!.mark) same--;
      read = Math.max(read, sum(parts.slice(0, same)));
    }
  }
  const response = JSON.parse(row.response ?? 'null') as Body | null, seen = roughTokens(answerOf(response));
  const outCost = (n: number) => price && (n * (price.long && price.longFrom !== null && kept + fresh > price.longFrom ? price.long.output : price.output)) / 1e6;
  const { system: _s, messages: _m, input: _i, contents: _c, systemInstruction: _x, ...settings } = request ?? {};
  return {
    provider: run.provider, model: run.model, at: row.createdAt.toISOString(), request, response, parts, settings, tokens: { kept, fresh }, currency: price?.currency ?? null,
    first: guess(0, kept, fresh), second: guess(kept, 0, fresh), expected: parts && guess(read, kept - read, fresh), reported: counted ? guess(run.cached ?? 0, run.cacheWrite ?? 0, run.input ?? 0) : null,
    output: { estimated: { tokens: seen, reasoning: null, cost: outCost(seen) },
      // Answers from before 2026-12-26 did not note Claude's reasoning; what came back has it.
      reported: counted ? { tokens: run.output!, reasoning: run.reasoning ?? response?.usage?.output_tokens_details?.thinking_tokens ?? null, cost: run.costParts?.output ?? outCost(run.output!) } : null },
  };
}
