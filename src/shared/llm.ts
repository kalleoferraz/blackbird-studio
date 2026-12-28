/**
 * AI providers, models and prices (Bible, decision log 2026-12-25), used by the server and the web app. The admin lists
 * the models and their prices; each project's owner holds the keys.
 */
export const LLM_PROVIDERS = [
  { id: 'anthropic', name: 'Claude (Anthropic)', keyHint: 'sk-ant-…', billing: 'https://platform.claude.com/settings/billing' },
  { id: 'openai', name: 'OpenAI', keyHint: 'sk-…', billing: 'https://platform.openai.com/settings/organization/billing/overview' },
  { id: 'google', name: 'Gemini (Google)', keyHint: 'AIza…', billing: 'https://aistudio.google.com/billing' },
  { id: 'openrouter', name: 'OpenRouter', keyHint: 'sk-or-…', billing: 'https://openrouter.ai/settings/credits' },
] as const;
export type LlmProviderId = (typeof LLM_PROVIDERS)[number]['id'];
export const isLlmProvider = (x: unknown): x is LlmProviderId => LLM_PROVIDERS.some((p) => p.id === x);
export const llmProviderName = (id: string): string => LLM_PROVIDERS.find((p) => p.id === id)?.name ?? id;

/** What is left to spend, in US dollars, where the provider tells it to a key (only OpenRouter does, 2026-12-28). */
export interface Credit {
  /** `account`: the whole balance. `key`: only what the key's own limit leaves, or null when it has none. */
  of: 'account' | 'key';
  left: number | null;
  limit: number | null;
  /** When the key's limit starts anew: daily, weekly, monthly or never (null). */
  resets: string | null;
}

/** Every provider charges in US dollars (2026-12-25). Prices and runs still record it, should one ever charge otherwise. */
export const CURRENCIES = ['USD'] as const;
export type Currency = (typeof CURRENCIES)[number];
const SIGN: Record<Currency, string> = { USD: '$' };

/** Prices per million tokens. A rate that is null is charged like plain input. */
export interface Rates { input: number; cached: number | null; cacheWrite: number | null; output: number }
export interface Price extends Rates {
  currency: Currency;
  /** Prompts of more input tokens than this pay `long` for all their tokens. */
  longFrom: number | null;
  long: Rates | null;
  /** Per 1,000 web searches. */
  webSearch: number | null;
}

/** What one answer used, in one form for every provider: the three kinds of input never overlap. */
export interface Usage {
  /** Input charged at the plain rate. */
  input: number;
  cached: number;
  cacheWrite: number;
  /** Everything written, hidden reasoning included. */
  output: number;
  /** The part of `output` that was hidden reasoning, when the provider says so. */
  reasoning: number | null;
  webSearches: number;
}
export const totalInput = (u: Usage): number => u.input + u.cached + u.cacheWrite;

/** Google writes the start of every prompt from this size on to its cache by itself. */
const GOOGLE_CACHE_FROM = 4096;
/**
 * What an answer is charged for. Google does not say how much it wrote to its cache, and charges for it from 2027-01-12:
 * where the price has a rate for that, all input that did not come from the cache counts as written, which is the most it can be.
 */
export function chargedUsage(provider: string, p: Price, u: Usage): Usage {
  if (provider !== 'google' || p.cacheWrite === null || u.cacheWrite > 0 || totalInput(u) < GOOGLE_CACHE_FROM) return u;
  return { ...u, input: 0, cacheWrite: u.input };
}

/** What an answer cost, by what it was paid for. */
export interface CostParts { input: number; cacheRead: number; cacheWrite: number; output: number; webSearch: number }
export function costParts(p: Price, u: Usage): CostParts {
  const r: Rates = p.long && p.longFrom !== null && totalInput(u) > p.longFrom ? p.long : p;
  return { input: (u.input * r.input) / 1e6, cacheRead: (u.cached * (r.cached ?? r.input)) / 1e6, cacheWrite: (u.cacheWrite * (r.cacheWrite ?? r.input)) / 1e6, output: (u.output * r.output) / 1e6, webSearch: (u.webSearches * (p.webSearch ?? 0)) / 1000 };
}
const sumOf = (c: CostParts): number => c.input + c.cacheRead + c.cacheWrite + c.output + c.webSearch;
export const costOf = (p: Price, u: Usage): number => sumOf(costParts(p, u));
/** The parts of an amount the provider charged itself (OpenRouter): shared out as by the listed price. */
export function shareOut(total: number, parts: CostParts): CostParts | null {
  const sum = sumOf(parts);
  if (!(sum > 0)) return null;
  const of = (n: number) => (n * total) / sum;
  return { input: of(parts.input), cacheRead: of(parts.cacheRead), cacheWrite: of(parts.cacheWrite), output: of(parts.output), webSearch: of(parts.webSearch) };
}

/** "$0.034", with more digits for very small amounts. */
export function formatMoney(amount: number, currency: Currency): string {
  if (amount > 0 && amount < 0.00001) return `under ${SIGN[currency]}0.00001`;
  const digits = amount === 0 ? 2 : amount < 0.001 ? 5 : amount < 0.01 ? 4 : amount < 1 ? 3 : 2;
  return SIGN[currency] + amount.toFixed(digits);
}
/** A list price without empty cents: "$8", "$0.20", "$0.075". */
export const formatRate = (n: number, currency: Currency = 'USD'): string => SIGN[currency] + (Number.isInteger(n) ? String(n) : n.toFixed(Math.max(2, (String(n).split('.')[1] ?? '').length)));
/** The amount of a sum, such as "$0.30". */
export function formatSum(sums: Partial<Record<Currency, number>>): string {
  const parts = CURRENCIES.filter((c) => sums[c] !== undefined).map((c) => formatMoney(sums[c]!, c));
  return parts.join(' + ') || '0';
}
