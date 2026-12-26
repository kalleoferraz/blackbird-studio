import { call, count0, cutOff, errorOf, events, parseArgs } from './http.js';
import { NO_MARKS, marksOf } from './marks.js';
import type { Answer, AskRequest, LlmClient, SystemPart, ToolCall, Turn } from './types.js';

type Item = Record<string, any>;
const HERE = 'openai' as const;
/** GPT-5.6 and later keep a beginning only where a mark stands; older models find it themselves and do not know the mark. */
export const takesMarks = (model: string): boolean => { const m = /^gpt-(\d+)(?:\.(\d+))?/.exec(model); return !!m && (Number(m[1]) > 5 || (m[1] === '5' && Number(m[2] ?? 0) >= 6)); };
const part = (p: SystemPart, marks: ReadonlySet<SystemPart>) => ({ type: 'input_text', text: p.text, ...(marks.has(p) ? { prompt_cache_breakpoint: { mode: 'explicit' } } : {}) });

function items(t: Turn, marks: ReadonlySet<SystemPart>): Item[] {
  if (t.role === 'user') return [{ role: 'user', content: t.parts ? t.parts.filter((p) => p.text).map((p) => part(p, marks)) : [{ type: 'input_text', text: t.text }] }];
  if (t.role === 'tool') return t.results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.failed ? `Error: ${r.text}` : r.text }));
  if (t.raw?.provider === HERE) return t.raw.content as Item[];
  return [{ role: 'assistant', content: [{ type: 'output_text', text: t.text || '(no text)' }] }];
}

/** OpenAI, through the Responses API. Nothing is stored there: hidden reasoning comes back encrypted and is given back with a tool's result. */
export class OpenAi implements LlmClient {
  constructor(private key: string, private url = 'https://api.openai.com') {}

  private headers() { return { authorization: `Bearer ${this.key}` }; }

  private body(r: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>, marks: boolean): Record<string, unknown> {
    const set = marks && takesMarks(r.model) ? marksOf(r) : NO_MARKS;
    return {
      model: r.model,
      input: [
        { role: 'developer', content: r.system.filter((p) => p.text).map((p) => part(p, set)) },
        ...r.turns.flatMap((t) => items(t, set)),
      ],
      // Only at the marks: what stands after the last one is new every time, and writing it would cost more for nothing.
      ...(set.size ? { prompt_cache_options: { mode: 'explicit' } } : {}),
      ...(r.tools?.length ? { tools: r.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false })) } : {}),
    };
  }

  async check(): Promise<void> { await call(HERE, `${this.url}/v1/models`, { method: 'GET', headers: this.headers(), timeoutMs: 30_000 }); }

  async count(r: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>): Promise<number> {
    const res = await call(HERE, `${this.url}/v1/responses/input_tokens`, { headers: this.headers(), json: this.body(r, false), timeoutMs: 60_000 });
    return count0((await res.json() as { input_tokens?: number }).input_tokens);
  }

  async ask(r: AskRequest): Promise<Answer> {
    const body = { ...this.body(r, true), max_output_tokens: r.maxOutput, stream: true, store: false, include: ['reasoning.encrypted_content'], ...(r.format ? { text: { format: { type: 'json_schema', name: r.format.name, strict: true, schema: r.format.schema } } } : {}), ...(r.cacheKey ? { prompt_cache_key: r.cacheKey.slice(0, 64) } : {}) };
    r.onSent?.(body);
    const res = await call(HERE, `${this.url}/v1/responses`, { headers: this.headers(), signal: r.signal, json: body });
    let last: Item | null = null;
    let begun = false;
    for await (const e of events(HERE, res, r.signal)) {
      // The first events only say that the prompt has arrived.
      if (!begun && String(e.type).startsWith('response.output')) { begun = true; r.onBegin?.(); }
      if (e.type === 'response.output_text.delta') r.onText?.(e.delta);
      else if (e.type === 'response.completed' || e.type === 'response.incomplete') last = e.response;
      else if (e.type === 'response.failed' || e.type === 'error') {
        const err = e.response?.error ?? e.error ?? e;
        throw errorOf(HERE, err.code === 'rate_limit_exceeded' ? 429 : 502, String(err.message ?? ''));
      }
    }
    if (!last) throw cutOff(HERE);
    const output: Item[] = last.output ?? [];
    const said = output.filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
    const calls: ToolCall[] = output.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id, name: o.name, args: parseArgs(o.arguments ?? '') }));
    const why = last.incomplete_details?.reason;
    const u = last.usage ?? {}, cached = count0(u.input_tokens_details?.cached_tokens), cacheWrite = count0(u.input_tokens_details?.cache_write_tokens);
    return {
      text: said.map((c) => (c.type === 'refusal' ? c.refusal : c.text) ?? '').join(''), calls,
      stop: why === 'content_filter' || said.some((c) => c.type === 'refusal') ? 'refused' : why ? 'length' : calls.length ? 'tools' : 'end',
      usage: {
        input: Math.max(0, count0(u.input_tokens) - cached - cacheWrite), cached, cacheWrite, output: count0(u.output_tokens),
        reasoning: u.output_tokens_details?.reasoning_tokens ?? null, webSearches: output.filter((o) => o.type === 'web_search_call').length,
      },
      raw: { provider: HERE, content: output }, received: last,
    };
  }
}
