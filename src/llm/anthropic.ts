import { call, count0, cutOff, errorOf, events, parseArgs } from './http.js';
import { marksOf } from './marks.js';
import type { Answer, AskRequest, LlmClient, SystemPart, ToolCall, Turn } from './types.js';

type Block = Record<string, any>;
const HERE = 'anthropic' as const;
const part = (p: SystemPart, marks: ReadonlySet<SystemPart>) => ({ type: 'text', text: p.text, ...(marks.has(p) ? { cache_control: { type: 'ephemeral' } } : {}) });

function message(t: Turn, marks: ReadonlySet<SystemPart>): { role: 'user' | 'assistant'; content: unknown } {
  if (t.role === 'user') return { role: 'user', content: t.parts ? t.parts.filter((p) => p.text).map((p) => part(p, marks)) : t.text };
  if (t.role === 'tool') return { role: 'user', content: t.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text, ...(r.failed ? { is_error: true } : {}) })) };
  if (t.raw?.provider === HERE) return { role: 'assistant', content: t.raw.content };
  return { role: 'assistant', content: t.text || '(no text)' };
}

/** Claude, through the Messages API. Sampling and thinking are left to the model: the newer ones refuse to be told. */
export class Anthropic implements LlmClient {
  constructor(private key: string, private url = 'https://api.anthropic.com') {}

  private headers() { return { 'x-api-key': this.key, 'anthropic-version': '2023-06-01' }; }

  private body(r: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>): Record<string, unknown> {
    const marks = marksOf(r);
    return {
      model: r.model,
      system: r.system.filter((p) => p.text).map((p) => part(p, marks)),
      messages: r.turns.map((t) => message(t, marks)),
      ...(r.tools?.length ? { tools: r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) } : {}),
    };
  }

  async check(): Promise<void> { await call(HERE, `${this.url}/v1/models?limit=1`, { method: 'GET', headers: this.headers(), timeoutMs: 30_000 }); }

  async count(r: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>): Promise<number> {
    const res = await call(HERE, `${this.url}/v1/messages/count_tokens`, { headers: this.headers(), json: this.body(r), timeoutMs: 60_000 });
    return count0((await res.json() as { input_tokens?: number }).input_tokens);
  }

  async ask(r: AskRequest): Promise<Answer> {
    const body = { ...this.body(r), max_tokens: r.maxOutput, stream: true, ...(r.format ? { output_config: { format: { type: 'json_schema', schema: r.format.schema } } } : {}) };
    r.onSent?.(body);
    const res = await call(HERE, `${this.url}/v1/messages`, { headers: this.headers(), signal: r.signal, json: body });
    const blocks: Block[] = [];
    const json: string[] = [];
    let head: Record<string, any> = {}, usage: Record<string, any> = {}, stop: string | null = null, done = false;
    let begun = false;
    for await (const e of events(HERE, res, r.signal)) {
      if (!begun && !e.error) { begun = true; r.onBegin?.(); }
      if (e.type === 'message_start') { head = { ...e.message }; usage = { ...e.message?.usage }; }
      else if (e.type === 'content_block_start') { blocks[e.index] = { ...e.content_block }; json[e.index] = ''; }
      else if (e.type === 'content_block_delta') {
        const b = blocks[e.index], d = e.delta;
        if (!b) continue;
        if (d.type === 'text_delta') { b.text = (b.text ?? '') + d.text; r.onText?.(d.text); }
        else if (d.type === 'input_json_delta') json[e.index] += d.partial_json;
        else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking;
        else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature;
        else if (d.type === 'citations_delta') b.citations = [...(b.citations ?? []), d.citation];
      } else if (e.type === 'content_block_stop') {
        const b = blocks[e.index];
        if (b?.type === 'tool_use' && json[e.index]) b.input = parseArgs(json[e.index]!);
      } else if (e.type === 'message_delta') { stop = e.delta?.stop_reason ?? stop; usage = { ...usage, ...e.usage }; }
      else if (e.type === 'message_stop') done = true;
      else if (e.type === 'error') throw errorOf(HERE, e.error?.type === 'overloaded_error' ? 529 : 502, String(e.error?.message ?? ''));
    }
    if (!done) throw cutOff(HERE);
    const content = blocks.filter((b) => b && !(b.type === 'text' && !b.text)); // an empty text is refused when given back
    const calls: ToolCall[] = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input }));
    return {
      text: content.filter((b) => b.type === 'text').map((b) => b.text).join(''), calls,
      stop: stop === 'refusal' ? 'refused' : stop === 'max_tokens' || stop === 'model_context_window_exceeded' ? 'length' : calls.length ? 'tools' : 'end',
      usage: {
        input: count0(usage.input_tokens), cached: count0(usage.cache_read_input_tokens), cacheWrite: count0(usage.cache_creation_input_tokens), output: count0(usage.output_tokens),
        reasoning: usage.output_tokens_details?.thinking_tokens ?? null, webSearches: count0(usage.server_tool_use?.web_search_requests),
      },
      raw: { provider: HERE, content }, received: { ...head, content, stop_reason: stop, usage },
    };
  }
}
