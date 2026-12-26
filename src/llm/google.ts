import { call, count0, cutOff, errorOf, events } from './http.js';
import type { Answer, AskRequest, LlmClient, ToolCall, Turn } from './types.js';

type Part = Record<string, any>;
const HERE = 'google' as const;
/** Gemini may leave a call without an ID; then it gets one of ours, which is not sent back. */
const OURS = 'call-';

function content(t: Turn): { role: 'user' | 'model'; parts: Part[] } {
  if (t.role === 'user') return { role: 'user', parts: t.parts ? t.parts.filter((p) => p.text).map((p) => ({ text: p.text })) : [{ text: t.text }] };
  if (t.role === 'tool') return { role: 'user', parts: t.results.map((r) => ({ functionResponse: { ...(r.id.startsWith(OURS) ? {} : { id: r.id }), name: r.name, response: r.failed ? { error: r.text } : { result: r.text } } })) };
  if (t.raw?.provider === HERE) return { role: 'model', parts: t.raw.content as Part[] };
  return { role: 'model', parts: [{ text: t.text || '(no text)' }] };
}

/** Gemini, through the Gemini API (not Vertex). It finds repeated beginnings by itself; there is nothing to mark. */
export class Google implements LlmClient {
  constructor(private key: string, private url = 'https://generativelanguage.googleapis.com') {}

  private headers() { return { 'x-goog-api-key': this.key }; }
  private path(model: string, what: string) { return `${this.url}/v1beta/models/${encodeURIComponent(model)}:${what}`; }

  private body(r: Pick<AskRequest, 'system' | 'turns' | 'tools'>): Record<string, unknown> {
    return {
      systemInstruction: { parts: r.system.filter((p) => p.text).map((p) => ({ text: p.text })) },
      contents: r.turns.map(content),
      ...(r.tools?.length ? { tools: [{ functionDeclarations: r.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.schema })) }] } : {}),
    };
  }

  async check(): Promise<void> { await call(HERE, `${this.url}/v1beta/models?pageSize=1`, { method: 'GET', headers: this.headers(), timeoutMs: 30_000 }); }

  async count(r: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>): Promise<number> {
    const res = await call(HERE, this.path(r.model, 'countTokens'), { headers: this.headers(), json: { generateContentRequest: { model: `models/${r.model}`, ...this.body(r) } }, timeoutMs: 60_000 });
    return count0((await res.json() as { totalTokens?: number }).totalTokens);
  }

  async ask(r: AskRequest): Promise<Answer> {
    const body = { ...this.body(r), generationConfig: { maxOutputTokens: r.maxOutput, ...(r.format ? { responseFormat: { text: { mimeType: 'application/json', schema: r.format.schema } } } : {}) } };
    r.onSent?.({ model: r.model, ...body }); // the model goes in the address
    const res = await call(HERE, `${this.path(r.model, 'streamGenerateContent')}?alt=sse`, { headers: this.headers(), signal: r.signal, json: body });
    const parts: Part[] = [];
    let u: Record<string, any> = {}, finish: string | null = null, blocked = false, searches = 0;
    let begun = false;
    for await (const e of events(HERE, res, r.signal)) {
      if (!begun && !e.error) { begun = true; r.onBegin?.(); }
      if (e.error) throw errorOf(HERE, Number(e.error.code) || 502, String(e.error.message ?? ''));
      if (e.promptFeedback?.blockReason) blocked = true;
      const c = e.candidates?.[0];
      for (const p of (c?.content?.parts ?? []) as Part[]) {
        const before = parts.at(-1);
        // Pieces of one text are put together; a piece with a signature stays as it came.
        if (typeof p.text === 'string' && !p.thoughtSignature && before && typeof before.text === 'string' && !before.thoughtSignature && !!before.thought === !!p.thought) before.text += p.text;
        else parts.push({ ...p });
        if (typeof p.text === 'string' && p.text && !p.thought) r.onText?.(p.text);
      }
      if (c?.finishReason) finish = c.finishReason;
      if (c?.groundingMetadata?.webSearchQueries) searches = c.groundingMetadata.webSearchQueries.length;
      if (e.usageMetadata) u = { ...u, ...e.usageMetadata };
    }
    if (!finish && !blocked) throw cutOff(HERE);
    const calls: ToolCall[] = parts.filter((p) => p.functionCall).map((p, i) => ({ id: p.functionCall.id ?? OURS + i, name: p.functionCall.name, args: p.functionCall.args ?? {} }));
    const cached = count0(u.cachedContentTokenCount);
    return {
      text: parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join(''), calls,
      stop: finish === 'MAX_TOKENS' ? 'length' : blocked || (finish !== 'STOP' && !calls.length) ? 'refused' : calls.length ? 'tools' : 'end',
      usage: {
        // The prompt's count includes what came from the cache; the answer's leaves the hidden reasoning out.
        input: Math.max(0, count0(u.promptTokenCount) - cached) + count0(u.toolUsePromptTokenCount), cached, cacheWrite: 0,
        output: count0(u.candidatesTokenCount) + count0(u.thoughtsTokenCount), reasoning: u.thoughtsTokenCount ?? null, webSearches: searches,
      },
      raw: { provider: HERE, content: parts }, received: { candidates: [{ content: { role: 'model', parts }, finishReason: finish }], usageMetadata: u },
    };
  }
}
