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
/** The amount of a sum, such as "$0.30". */
export function formatSum(sums: Partial<Record<Currency, number>>): string {
  const parts = CURRENCIES.filter((c) => sums[c] !== undefined).map((c) => formatMoney(sums[c]!, c));
  return parts.join(' + ') || '0';
}

export interface ModelSuggestion { provider: LlmProviderId; model: string; name: string; contextTokens: number | null; maxOutput: number | null; prices: (Price & { from?: string })[] }
const usd = (input: number, cached: number | null, cacheWrite: number | null, output: number, more: Partial<Price> & { from?: string } = {}): Price & { from?: string } =>
  ({ currency: 'USD', input, cached, cacheWrite, output, longFrom: null, long: null, webSearch: null, ...more });
const rates = (input: number, cached: number | null, cacheWrite: number | null, output: number): Rates => ({ input, cached, cacheWrite, output });
const GPT_LONG = 272_000;

/** Filled in for the admin when a known model is added. From the providers' price pages on PRICES_READ; they change. */
export const PRICES_READ = '2026-12-25';
export const MODEL_SUGGESTIONS: ModelSuggestion[] = [
  { provider: 'anthropic', model: 'claude-fable-5-2', name: 'Claude Fable 5.2', contextTokens: 1_000_000, maxOutput: 128_000, prices: [usd(8, 0.2, 10, 40, { webSearch: 10 })] },
  { provider: 'anthropic', model: 'claude-opus-5-6', name: 'Claude Opus 5.6', contextTokens: 1_000_000, maxOutput: 128_000, prices: [usd(4, 0.2, 5, 20, { webSearch: 10 })] },
  { provider: 'anthropic', model: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', contextTokens: 1_000_000, maxOutput: 128_000, prices: [usd(2, 0.1, 2.5, 10, { webSearch: 10 })] },
  { provider: 'anthropic', model: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', contextTokens: 1_000_000, maxOutput: 128_000, prices: [usd(0.1, 0.01, 0.125, 0.5, { longFrom: 100_000, long: rates(0.5, 0.05, 0.625, 2.5), webSearch: 10 })] },
  { provider: 'openai', model: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', contextTokens: null, maxOutput: null, prices: [usd(8, 0.4, 10, 40, { longFrom: GPT_LONG, long: rates(16, 0.8, 20, 60), webSearch: 10 })] },
  { provider: 'openai', model: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', contextTokens: null, maxOutput: null, prices: [usd(2, 0.1, 2.5, 10, { longFrom: GPT_LONG, long: rates(4, 0.2, 5, 15), webSearch: 10 })] },
  { provider: 'openai', model: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', contextTokens: null, maxOutput: null, prices: [usd(1, 0.05, 1.25, 5, { longFrom: GPT_LONG, long: rates(2, 0.1, 2.5, 7.5), webSearch: 10 })] },
  { provider: 'openai', model: 'gpt-6-luna', name: 'GPT-6 Luna', contextTokens: null, maxOutput: null, prices: [usd(0.1, 0.01, 0.125, 0.5, { longFrom: GPT_LONG, long: rates(0.2, 0.02, 0.25, 0.75), webSearch: 10 })] },
  { provider: 'google', model: 'gemini-4-argon', name: 'Gemini 4 Argon', contextTokens: null, maxOutput: null, prices: [usd(4, 0.2, null, 20)] },
  { provider: 'google', model: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', contextTokens: null, maxOutput: null, prices: [usd(0.75, 0.075, null, 3.75), usd(1.5, 0.15, null, 7.5, { from: '2027-01-01' })] },
  { provider: 'google', model: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (preview)', contextTokens: null, maxOutput: null, prices: [usd(2, 0.2, null, 12, { longFrom: 200_000, long: rates(4, 0.4, null, 18) })] },
];
