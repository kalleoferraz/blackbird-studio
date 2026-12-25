import { HttpError } from '../server/http.js';
import { llmProviderName, type LlmProviderId } from '../shared/llm.js';

/** What every adapter shares: the call, the reading of a streamed answer, and errors in words for the app. */

interface CallOptions { method?: 'GET' | 'POST'; headers: Record<string, string>; json?: unknown; signal?: AbortSignal; timeoutMs?: number }

/** An answer may take this long in all. */
const ANSWER_MS = 30 * 60_000;

/** The message of a provider's error body: `{ error: { message } }`, for Gemini sometimes inside a list. */
function messageOf(body: unknown): string {
  const b = (Array.isArray(body) ? body[0] : body) as { error?: unknown; message?: unknown } | null;
  const e = b?.error;
  if (typeof e === 'string') return e;
  const m = (e as { message?: unknown } | undefined)?.message ?? b?.message;
  return typeof m === 'string' ? m : '';
}

export function errorOf(provider: LlmProviderId, status: number, said: string): HttpError {
  const name = llmProviderName(provider), lc = said.toLowerCase(), tail = said ? ` ${name} says: ${said.slice(0, 500)}` : '';
  if (status === 401 || (status === 403 && lc.includes('key')) || lc.includes('api key not valid') || lc.includes('api_key_invalid'))
    return new HttpError(502, 'llm_key_invalid', `${name} does not accept the API key.${tail}`);
  if (status === 402 || lc.includes('credit balance') || lc.includes('insufficient_quota') || lc.includes('exceeded your current quota') || lc.includes('insufficient credits'))
    return new HttpError(402, 'llm_no_credit', `The ${name} account has no credit left for this.${tail}`);
  if (status === 403) return new HttpError(502, 'llm_forbidden', `The ${name} account may not do this.${tail}`);
  if (status === 404) return new HttpError(502, 'llm_model_unknown', `${name} does not know this model, or the account may not use it.${tail}`);
  if (status === 413 || lc.includes('context window') || lc.includes('context length') || lc.includes('prompt is too long') || lc.includes('maximum context') || lc.includes('token count exceeds'))
    return new HttpError(400, 'llm_too_long', `The prompt is too long for this model: choose a smaller context.${tail}`);
  if (status === 429 || status === 503 || status === 529) return new HttpError(429, 'llm_busy', `${name} is busy or its request limit was reached. Try again shortly.${tail}`);
  if (status >= 400 && status < 500) return new HttpError(400, 'llm_invalid', `${name} did not accept the prompt.${tail}`);
  return new HttpError(502, 'llm_failed', `${name} failed.${tail}`);
}

export async function call(provider: LlmProviderId, url: string, o: CallOptions): Promise<Response> {
  const limit = AbortSignal.timeout(o.timeoutMs ?? ANSWER_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: o.method ?? 'POST',
      headers: { ...o.headers, ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: o.json !== undefined ? JSON.stringify(o.json) : undefined,
      signal: o.signal ? AbortSignal.any([o.signal, limit]) : limit,
    });
  } catch (e) { throw broken(provider, e, o.signal); }
  if (!res.ok) {
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    throw errorOf(provider, res.status, messageOf(body));
  }
  return res;
}

/** A call that ended without an answer: stopped by the app, too slow, or the connection was lost. */
function broken(provider: LlmProviderId, e: unknown, signal?: AbortSignal): HttpError {
  if (e instanceof HttpError) return e;
  const name = llmProviderName(provider);
  if (signal?.aborted) return new HttpError(499, 'llm_stopped', 'The answer was stopped.');
  if ((e as Error)?.name === 'TimeoutError') return new HttpError(504, 'llm_timeout', `${name} took too long to answer.`);
  return new HttpError(504, 'llm_unreachable', `The connection to ${name} failed or was lost.`);
}

/**
 * The events of a streamed answer (server-sent events), each `data:` read as JSON. Answers are always streamed: Node ends
 * a request whose answer has not begun after five minutes, and a long one takes longer.
 */
export async function* events(provider: LlmProviderId, res: Response, signal?: AbortSignal): AsyncGenerator<any> {
  if (!res.body) throw errorOf(provider, 502, 'an empty answer');
  const decoder = new TextDecoder();
  let rest = '';
  const read = function* (block: string): Generator<any> {
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return;
    try { yield JSON.parse(data); } catch { throw errorOf(provider, 502, 'an answer that cannot be read'); }
  };
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      rest = (rest + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
      for (let end = rest.indexOf('\n\n'); end >= 0; end = rest.indexOf('\n\n')) {
        yield* read(rest.slice(0, end));
        rest = rest.slice(end + 2);
      }
    }
  } catch (e) { throw broken(provider, e, signal); }
  yield* read(rest);
}

/** An answer whose stream ended before the provider said it was finished. */
export const cutOff = (provider: LlmProviderId): HttpError => new HttpError(504, 'llm_unreachable', `The connection to ${llmProviderName(provider)} was lost before the answer was complete.`);

/** The arguments of a tool call, written by the model as JSON; unreadable ones are passed on as text for the tool to refuse. */
export function parseArgs(json: string): unknown {
  if (!json.trim()) return {};
  try { return JSON.parse(json); } catch { return { unreadable: json }; }
}
export const count0 = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);
