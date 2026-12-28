import { call, count0, cutOff, errorOf, events, parseArgs } from './http.js';
import { marksOf } from './marks.js';
import { HttpError } from '../server/http.js';
import type { Credit } from '../shared/llm.js';
import type { Answer, AskRequest, LlmClient, SystemPart, Turn } from './types.js';

type Item = Record<string, any>;
const HERE = 'openrouter' as const;
const part = (p: SystemPart, marks: ReadonlySet<SystemPart>) => ({ type: 'text', text: p.text, ...(marks.has(p) ? { cache_control: { type: 'ephemeral' } } : {}) });

function messages(t: Turn, marks: ReadonlySet<SystemPart>): Item[] {
  if (t.role === 'user') return [{ role: 'user', content: t.parts ? t.parts.filter((p) => p.text).map((p) => part(p, marks)) : t.text }];
  if (t.role === 'tool') return t.results.map((r) => ({ role: 'tool', tool_call_id: r.id, name: r.name, content: r.failed ? `Error: ${r.text}` : r.text }));
  if (t.raw?.provider === HERE) return [t.raw.content as Item];
  return [{ role: 'assistant', content: t.text || '(no text)' }];
}

/** OpenRouter, which passes prompts on to many providers. Only to those that do not train on them. */
export class OpenRouter implements LlmClient {
  constructor(private key: string, private url = 'https://openrouter.ai/api/v1') {}

  private headers() { return { authorization: `Bearer ${this.key}`, 'x-title': 'Blackbird Script Studio' }; }

  async check(): Promise<void> { await call(HERE, `${this.url}/key`, { method: 'GET', headers: this.headers(), timeoutMs: 30_000 }); }

  /** The account's balance, which OpenRouter reserves for management keys; with any other key, what the key's own limit leaves. */
  async credit(): Promise<Credit> {
    const read = async (path: string) => ((await (await call(HERE, this.url + path, { method: 'GET', headers: this.headers(), timeoutMs: 15_000 })).json()) as { data?: Item }).data ?? {};
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    try {
      const d = await read('/credits'), bought = num(d.total_credits), used = num(d.total_usage);
      if (bought !== null && used !== null) return { of: 'account', left: Math.max(0, bought - used), limit: null, resets: null };
    } catch (e) {
      if (!(e instanceof HttpError) || !['llm_key_invalid', 'llm_forbidden'].includes(e.code)) throw e;
    }
    const d = await read('/key'), left = num(d.limit_remaining);
    return { of: 'key', left: left === null ? null : Math.max(0, left), limit: num(d.limit), resets: typeof d.limit_reset === 'string' ? d.limit_reset : null };
  }

  /** OpenRouter does not count prompts. */
  async count(): Promise<null> { return null; }

  async ask(r: AskRequest): Promise<Answer> {
    const marks = marksOf(r);
    const body = {
      model: r.model, max_tokens: r.maxOutput, stream: true, provider: { data_collection: 'deny' },
      ...(r.format ? { response_format: { type: 'json_schema', json_schema: { name: r.format.name, strict: true, schema: r.format.schema } } } : {}),
      messages: [
        { role: 'system', content: r.system.filter((p) => p.text).map((p) => part(p, marks)) },
        ...r.turns.flatMap((t) => messages(t, marks)),
      ],
      ...(r.tools?.length ? { tools: r.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) } : {}),
    };
    r.onSent?.(body);
    const res = await call(HERE, `${this.url}/chat/completions`, { headers: this.headers(), signal: r.signal, json: body });
    let text = '', finish: string | null = null, u: Record<string, any> | null = null;
    const calls: { id: string; name: string; args: string }[] = [];
    const reasoning: Item[] = [];
    let begun = false;
    for await (const e of events(HERE, res, r.signal)) {
      if (!begun && !e.error) { begun = true; r.onBegin?.(); }
      if (e.usage) u = e.usage;
      const c = e.choices?.[0], err = e.error ?? c?.error;
      if (err) throw errorOf(HERE, Number(err.code) || 502, String(err.message ?? ''));
      const d = c?.delta ?? {};
      if (d.content) { text += d.content; r.onText?.(d.content); }
      for (const t of d.tool_calls ?? []) {
        const x = (calls[t.index ?? 0] ??= { id: '', name: '', args: '' });
        if (t.id) x.id = t.id;
        if (t.function?.name) x.name = t.function.name;
        x.args += t.function?.arguments ?? '';
      }
      for (const p of (d.reasoning_details ?? []) as Item[]) {
        const before = reasoning.at(-1);
        // Pieces of one passage are put together; signatures and encrypted passages come whole.
        if (before && before.type === p.type && before.index === p.index && p.type !== 'reasoning.encrypted') {
          for (const k of ['text', 'summary']) if (typeof p[k] === 'string') before[k] = (before[k] ?? '') + p[k];
          for (const k of ['signature', 'id', 'format']) if (p[k]) before[k] = p[k];
        } else reasoning.push({ ...p });
      }
      if (c?.finish_reason) finish = c.finish_reason;
    }
    if (!finish) throw cutOff(HERE);
    const made = calls.filter(Boolean);
    const message = { role: 'assistant', content: text || null, ...(made.length ? { tool_calls: made.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) } : {}), ...(reasoning.length ? { reasoning_details: reasoning } : {}) };
    const cached = count0(u?.prompt_tokens_details?.cached_tokens), cacheWrite = count0(u?.prompt_tokens_details?.cache_write_tokens);
    return {
      text, calls: made.map((c) => ({ id: c.id, name: c.name, args: parseArgs(c.args) })),
      stop: finish === 'content_filter' ? 'refused' : finish === 'length' ? 'length' : made.length ? 'tools' : 'end',
      usage: {
        input: Math.max(0, count0(u?.prompt_tokens) - cached - cacheWrite), cached, cacheWrite, output: count0(u?.completion_tokens),
        reasoning: u?.completion_tokens_details?.reasoning_tokens ?? null, webSearches: count0(u?.server_tool_use_details?.web_search_requests),
      },
      // With the account's own provider key, `cost` is only OpenRouter's fee and the provider charges the rest.
      ...(typeof u?.cost === 'number' ? { charged: { currency: 'USD' as const, amount: u.cost + (u.is_byok ? count0(u.cost_details?.upstream_inference_cost) : 0) } } : {}),
      raw: { provider: HERE, content: message }, received: { choices: [{ message, finish_reason: finish }], usage: u },
    };
  }
}

export interface OpenRouterModel { model: string; name: string; contextTokens: number | null; maxOutput: number | null; price: import('../shared/llm.js').Price }

/** OpenRouter's public list of models with their prices, for filling in the admin's form. Only models that can use tools. */
export async function openRouterModels(url = 'https://openrouter.ai/api/v1'): Promise<OpenRouterModel[]> {
  const res = await call(HERE, `${url}/models`, { method: 'GET', headers: {}, timeoutMs: 30_000 });
  const list = ((await res.json()) as { data?: Item[] }).data ?? [];
  // Listed per token, as text; kept per million.
  const rate = (v: unknown): number | null => (v === undefined || v === null || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Math.round(Number(v) * 1e12) / 1e6);
  return list.flatMap((m) => {
    const p = m.pricing ?? {}, input = rate(p.prompt), output = rate(p.completion);
    if (input === null || output === null || !(m.supported_parameters ?? []).includes('tools')) return [];
    const long = ((p.overrides ?? []) as Item[]).find((o) => count0(o.min_prompt_tokens) > 0);
    return [{
      model: String(m.id), name: String(m.name ?? m.id).slice(0, 100), contextTokens: m.context_length || null, maxOutput: m.top_provider?.max_completion_tokens || null,
      price: {
        currency: 'USD' as const, input, cached: rate(p.input_cache_read), cacheWrite: rate(p.input_cache_write), output, webSearch: rate(p.web_search) === null ? null : Number(p.web_search) * 1000,
        longFrom: long ? long.min_prompt_tokens : null,
        long: long ? { input: rate(long.prompt) ?? input, cached: rate(long.input_cache_read) ?? rate(p.input_cache_read), cacheWrite: rate(long.input_cache_write) ?? rate(p.input_cache_write), output: rate(long.completion) ?? output } : null,
      },
    }];
  });
}
