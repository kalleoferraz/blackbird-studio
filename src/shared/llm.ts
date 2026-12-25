/**
 * AI providers, models and prices (Bible, decision log 2026-12-25), used by the server and the web app. The admin lists
 * the models and their prices; each project's owner holds the keys.
 */
export const LLM_PROVIDERS = [
  { id: 'anthropic', name: 'Claude (Anthropic)', keyHint: 'sk-ant-…' },
  { id: 'openai', name: 'OpenAI', keyHint: 'sk-…' },
  { id: 'google', name: 'Gemini (Google)', keyHint: 'AIza…' },
  { id: 'openrouter', name: 'OpenRouter', keyHint: 'sk-or-…' },
] as const;
export type LlmProviderId = (typeof LLM_PROVIDERS)[number]['id'];
export const isLlmProvider = (x: unknown): x is LlmProviderId => LLM_PROVIDERS.some((p) => p.id === x);
export const llmProviderName = (id: string): string => LLM_PROVIDERS.find((p) => p.id === id)?.name ?? id;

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

export function costOf(p: Price, u: Usage): number {
  const r: Rates = p.long && p.longFrom !== null && totalInput(u) > p.longFrom ? p.long : p;
  return (u.input * r.input + u.cached * (r.cached ?? r.input) + u.cacheWrite * (r.cacheWrite ?? r.input) + u.output * r.output) / 1e6
    + (u.webSearches * (p.webSearch ?? 0)) / 1000;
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
