// The AI providers' adapters against a local fake server: what is sent, and streamed answers, tool calls, token counts
// and errors read into one form. No provider is called.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Anthropic } from '../src/llm/anthropic.js';
import { Google } from '../src/llm/google.js';
import { OpenAi, takesMarks } from '../src/llm/openai.js';
import { OpenRouter, openRouterModels } from '../src/llm/openrouter.js';
import type { Answer, AskRequest, Turn } from '../src/llm/types.js';

let server: Server, url = '';
let seen: { url: string; headers: Record<string, any>; body: any }[] = [];
let next: { status?: number; events?: unknown[]; json?: unknown; cut?: boolean } = {};
before(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ url: req.url!, headers: req.headers, body: b ? JSON.parse(b) : null });
      if (next.json !== undefined) { res.writeHead(next.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(next.json)); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const text = (next.events ?? []).map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
      // In two pieces that break in the middle of an event.
      const at = Math.floor(text.length / 2);
      res.write(text.slice(0, at));
      setTimeout(() => { if (next.cut) res.destroy(); else res.end(text.slice(at)); }, 5);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });
beforeEach(() => { seen = []; next = {}; });

const TOOL = { name: 'edit_cue', description: 'Edits a cue', schema: { type: 'object', properties: { ref: { type: 'string' } } } };
const ask = (more: Partial<AskRequest> = {}): AskRequest => ({
  model: 'm', maxOutput: 1000, system: [{ text: 'General.' }, { text: 'Script.', cache: true }, { text: 'You are Quill.', cache: true }],
  turns: [{ role: 'user', text: 'Olá' }], ...more,
});

describe('Claude', () => {
  const claude = () => new Anthropic('k1', url);
  const answer = [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 30, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'ping' },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Não ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'é.' } },
    { type: 'content_block_stop', index: 1 },
  ];
  const end = (stop_reason: string) => [{ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 42, output_tokens_details: { thinking_tokens: 7 } } }, { type: 'message_stop' }];

  it('marks the stable parts for the cache and reads text and tokens as they arrive', async () => {
    next.events = [...answer, ...end('end_turn')];
    const pieces: string[] = [];
    let begun = 0;
    const a = await claude().ask(ask({ onText: (p) => pieces.push(p), onBegin: () => { begun++; } }));
    assert.equal(begun, 1);
    const b = seen[0]!.body;
    assert.equal(seen[0]!.headers['x-api-key'], 'k1');
    assert.deepEqual(b.system.map((s: any) => !!s.cache_control), [false, true, true]);
    assert.ok(!b.cache_control && b.stream && b.max_tokens === 1000);
    assert.equal(b.temperature, undefined);
    assert.equal(a.text, 'Não é.');
    assert.deepEqual(pieces, ['Não ', 'é.']);
    assert.equal(a.stop, 'end');
    assert.deepEqual(a.usage, { input: 10, cached: 200, cacheWrite: 30, output: 42, reasoning: 7, webSearches: 0 });
  });

  it('reads tool calls and gives the turn back unchanged with their results', async () => {
    next.events = [...answer,
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'edit_cue', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"ref":' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"c4"}' } },
      { type: 'content_block_stop', index: 2 }, ...end('tool_use')];
    const a = await claude().ask(ask({ tools: [TOOL] }));
    assert.equal(a.stop, 'tools');
    assert.deepEqual(a.calls, [{ id: 't1', name: 'edit_cue', args: { ref: 'c4' } }]);
    assert.equal(seen[0]!.body.tools[0].input_schema.type, 'object');
    const turns: Turn[] = [{ role: 'user', text: 'Olá' }, { role: 'assistant', text: a.text, calls: a.calls, raw: a.raw }, { role: 'tool', results: [{ id: 't1', name: 'edit_cue', text: 'ok' }] }];
    next.events = [...answer, ...end('end_turn')];
    await claude().ask(ask({ turns }));
    const m = seen[1]!.body.messages;
    assert.equal(m[1].content[0].signature, 'sig');
    assert.deepEqual(m[1].content[2].input, { ref: 'c4' });
    assert.deepEqual(m[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] });
  });

  it('gives only the text of a turn that another provider wrote', async () => {
    next.events = [...answer, ...end('end_turn')];
    await claude().ask(ask({ turns: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b', raw: { provider: 'openai', content: [{ x: 1 }] } }, { role: 'user', text: 'c' }] }));
    assert.deepEqual(seen[0]!.body.messages[1], { role: 'assistant', content: 'b' });
  });

  it('tells a refusal and an answer cut short from a finished one', async () => {
    next.events = [...answer, ...end('refusal')];
    assert.equal((await claude().ask(ask())).stop, 'refused');
    next.events = [...answer, ...end('max_tokens')];
    assert.equal((await claude().ask(ask())).stop, 'length');
  });

  it('does not take an interrupted answer for a whole one', async () => {
    next.events = answer;
    await assert.rejects(claude().ask(ask()), (e: any) => e.code === 'llm_unreachable');
    next.cut = true;
    await assert.rejects(claude().ask(ask()), (e: any) => e.code === 'llm_unreachable');
    next = { events: [...answer, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }] };
    await assert.rejects(claude().ask(ask()), (e: any) => e.code === 'llm_busy');
  });

  it('counts a prompt, and names the common errors', async () => {
    next.json = { input_tokens: 321 };
    assert.equal(await claude().count(ask()), 321);
    assert.equal(seen[0]!.url, '/v1/messages/count_tokens');
    assert.equal(seen[0]!.body.max_tokens, undefined);
    for (const [status, message, code] of [[401, 'invalid x-api-key', 'llm_key_invalid'], [400, 'Your credit balance is too low', 'llm_no_credit'], [404, 'model: x', 'llm_model_unknown'],
      [429, 'rate limit', 'llm_busy'], [529, 'Overloaded', 'llm_busy'], [400, 'prompt is too long: 5 > 4', 'llm_too_long'], [500, 'oops', 'llm_failed']] as const) {
      next = { status, json: { type: 'error', error: { type: 'x', message } } };
      await assert.rejects(claude().check(), (e: any) => { assert.equal(e.code, code, message); assert.ok(!e.message.includes('k1')); return true; });
    }
  });

  it('can be stopped', async () => {
    next.events = [...answer, ...end('end_turn')];
    await assert.rejects(claude().ask(ask({ signal: AbortSignal.abort() })), (e: any) => e.code === 'llm_stopped');
  });
});

const stable = [{ text: 'General.' }, { text: 'Script.', cache: true }, { text: 'You are Quill.', cache: true }];
const followUp = (a: Answer): Turn[] => [{ role: 'user', text: 'Olá' }, { role: 'assistant', text: a.text, calls: a.calls, raw: a.raw }, { role: 'tool', results: a.calls.map((c) => ({ id: c.id, name: c.name, text: 'ok' })) }];

describe('the pieces of a prompt', () => {
  const parts = [{ text: 'Q1', cache: true }, { text: 'A1' }, { text: 'Q2', cache: true }, { text: 'You are Quill.' }, { text: '' }];
  const format = { name: 'answer', schema: { type: 'object', properties: {}, required: [], additionalProperties: false } };
  const sent = async (c: { ask: (r: AskRequest) => Promise<unknown> }, model: string) => { await c.ask(ask({ model, system: stable, turns: [{ role: 'user', text: 'x', parts }], format })).catch(() => undefined); return seen.at(-1)!.body; };
  it('go to every provider in one order, with at most four marks and none after the talk, and with the form of the answer', async () => {
    next.events = [];
    const a = await sent(new Anthropic('k', url), 'claude-x'), o = await sent(new OpenAi('k', url), 'gpt-6-luna'), g = await sent(new Google('k', url), 'gemini-x'), r = await sent(new OpenRouter('k', url), 'x/y');
    assert.deepEqual(a.messages[0].content.map((x: any) => [x.text, !!x.cache_control]), [['Q1', true], ['A1', false], ['Q2', true], ['You are Quill.', false]]);
    assert.deepEqual(o.input[1].content.map((x: any) => [x.text, !!x.prompt_cache_breakpoint]), [['Q1', true], ['A1', false], ['Q2', true], ['You are Quill.', false]]);
    assert.equal(o.prompt_cache_options.mode, 'explicit');
    assert.deepEqual(g.contents[0].parts.map((x: any) => x.text), ['Q1', 'A1', 'Q2', 'You are Quill.']);
    assert.equal(r.messages[1].content.filter((x: any) => x.cache_control).length, 2);
    assert.deepEqual([a.output_config.format.schema, o.text.format.schema, g.generationConfig.responseFormat.text.schema, r.response_format.json_schema.schema], Array(4).fill(format.schema));
  });
});

describe('OpenAI', () => {
  const gpt = () => new OpenAi('k2', url);
  const done = (output: unknown[], more: object = {}) => ({ type: 'response.completed', response: { output, usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 700, cache_write_tokens: 200 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 30 } }, ...more } });
  const said = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Sim.' }] };

  it('stores nothing there, marks the stable parts on models that take marks, and splits the tokens', async () => {
    next.events = [{ type: 'response.output_text.delta', delta: 'Sim.' }, done([said])];
    const a = await gpt().ask(ask({ model: 'gpt-6.2-sol', system: stable, cacheKey: 'p1' }));
    const b = seen[0]!.body;
    assert.equal(seen[0]!.headers.authorization, 'Bearer k2');
    assert.equal(b.store, false);
    assert.equal(b.prompt_cache_key, 'p1');
    assert.deepEqual(b.input[0].content.map((c: any) => !!c.prompt_cache_breakpoint), [false, true, true]);
    assert.equal(a.text, 'Sim.');
    assert.deepEqual(a.usage, { input: 100, cached: 700, cacheWrite: 200, output: 50, reasoning: 30, webSearches: 0 });
    next.events = [done([said])];
    await gpt().ask(ask({ model: 'gpt-5.5', system: stable }));
    assert.ok(!JSON.stringify(seen[1]!.body).includes('prompt_cache_breakpoint'));
    assert.deepEqual(['gpt-5.6-sol', 'gpt-6-luna', 'gpt-10', 'gpt-4.1', 'o3'].map(takesMarks), [true, true, true, false, false]);
  });

  it('gives hidden reasoning back with the result of a tool', async () => {
    const thought = { type: 'reasoning', encrypted_content: 'xyz' }, made = { type: 'function_call', call_id: 'c1', name: 'edit_cue', arguments: '{"ref":"c4"}' };
    next.events = [done([thought, made])];
    const a = await gpt().ask(ask({ tools: [TOOL] }));
    assert.equal(a.stop, 'tools');
    assert.deepEqual(a.calls, [{ id: 'c1', name: 'edit_cue', args: { ref: 'c4' } }]);
    next.events = [done([said])];
    await gpt().ask(ask({ turns: followUp(a) }));
    assert.deepEqual(seen[1]!.body.input.slice(2), [thought, made, { type: 'function_call_output', call_id: 'c1', output: 'ok' }]);
  });

  it('reads cut, refused, failed and interrupted answers', async () => {
    next.events = [{ ...done([said], { incomplete_details: { reason: 'max_output_tokens' } }), type: 'response.incomplete' }];
    assert.equal((await gpt().ask(ask())).stop, 'length');
    next.events = [done([{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }])];
    assert.equal((await gpt().ask(ask())).stop, 'refused');
    next.events = [{ type: 'response.failed', response: { error: { code: 'server_error', message: 'x' } } }];
    await assert.rejects(gpt().ask(ask()), (e: any) => e.code === 'llm_failed');
    next.events = [{ type: 'response.output_text.delta', delta: 'Si' }];
    await assert.rejects(gpt().ask(ask()), (e: any) => e.code === 'llm_unreachable');
    next = { status: 429, json: { error: { message: 'You exceeded your current quota' } } };
    await assert.rejects(gpt().check(), (e: any) => e.code === 'llm_no_credit');
    next = { json: { input_tokens: 12 } };
    assert.equal(await gpt().count(ask()), 12);
  });
});

describe('Gemini', () => {
  const gemini = () => new Google('k3', url);
  const chunk = (parts: unknown[], more: object = {}) => ({ candidates: [{ content: { role: 'model', parts }, ...more }] });
  const usageMetadata = { promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 20, thoughtsTokenCount: 80 };

  it('puts the pieces together and counts reasoning as output', async () => {
    next.events = [chunk([{ text: 'hm', thought: true }]), chunk([{ text: 'Tal' }]), { ...chunk([{ text: 'vez.' }], { finishReason: 'STOP' }), usageMetadata }];
    const a = await gemini().ask(ask({ model: 'gemini-x' }));
    assert.equal(seen[0]!.url, '/v1beta/models/gemini-x:streamGenerateContent?alt=sse');
    assert.equal(seen[0]!.headers['x-goog-api-key'], 'k3');
    assert.equal(a.text, 'Talvez.');
    assert.equal(a.stop, 'end');
    assert.deepEqual(a.usage, { input: 400, cached: 600, cacheWrite: 0, output: 100, reasoning: 80, webSearches: 0 });
  });

  it('gives the signature back with the call, and the result by name', async () => {
    const made = { functionCall: { name: 'edit_cue', args: { ref: 'c4' } }, thoughtSignature: 'sig' };
    next.events = [chunk([made], { finishReason: 'STOP' })];
    const a = await gemini().ask(ask({ tools: [TOOL] }));
    assert.equal(a.stop, 'tools');
    next.events = [chunk([{ text: 'ok' }], { finishReason: 'STOP' })];
    await gemini().ask(ask({ turns: followUp(a) }));
    assert.deepEqual(seen[1]!.body.contents.slice(1), [{ role: 'model', parts: [made] }, { role: 'user', parts: [{ functionResponse: { name: 'edit_cue', response: { result: 'ok' } } }] }]);
  });

  it('reads blocked and interrupted answers and a wrong key', async () => {
    next.events = [{ promptFeedback: { blockReason: 'SAFETY' } }];
    assert.equal((await gemini().ask(ask())).stop, 'refused');
    next.events = [chunk([{ text: 'x' }])];
    await assert.rejects(gemini().ask(ask()), (e: any) => e.code === 'llm_unreachable');
    next = { status: 400, json: { error: { message: 'API key not valid. Please pass a valid API key.' } } };
    await assert.rejects(gemini().check(), (e: any) => e.code === 'llm_key_invalid');
    next = { json: { totalTokens: 7 } };
    assert.equal(await gemini().count(ask({ model: 'g' })), 7);
    assert.equal(seen.at(-1)!.body.generateContentRequest.model, 'models/g');
  });
});

describe('OpenRouter', () => {
  const router = () => new OpenRouter('k4', url);
  const usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 700, cache_write_tokens: 200 }, completion_tokens_details: { reasoning_tokens: 5 }, cost: 0.0123 };

  it('asks only providers that do not train on prompts, and takes the cost it reports', async () => {
    next.events = [{ choices: [{ delta: { content: 'Oi' } }] }, { choices: [{ delta: { content: '!' }, finish_reason: 'stop' }] }, { choices: [], usage }, '[DONE]'];
    const a = await router().ask(ask());
    assert.equal(seen[0]!.body.provider.data_collection, 'deny');
    assert.equal(a.text, 'Oi!');
    assert.deepEqual(a.charged, { currency: 'USD', amount: 0.0123 });
    assert.deepEqual(a.usage, { input: 100, cached: 700, cacheWrite: 200, output: 50, reasoning: 5, webSearches: 0 });
    assert.equal(await router().count(), null);
  });

  it('puts streamed tool calls and reasoning together and gives them back', async () => {
    next.events = [
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'a' }] } }] }, { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'b', signature: 's' }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 't9', function: { name: 'edit_cue', arguments: '{"re' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'f":"c4"}' } }] }, finish_reason: 'tool_calls' }] }];
    const a = await router().ask(ask({ tools: [TOOL] }));
    assert.deepEqual(a.calls, [{ id: 't9', name: 'edit_cue', args: { ref: 'c4' } }]);
    next.events = [{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }];
    await router().ask(ask({ turns: followUp(a) }));
    const m = seen[1]!.body.messages;
    assert.deepEqual(m[2].reasoning_details, [{ type: 'reasoning.text', index: 0, text: 'ab', signature: 's' }]);
    assert.deepEqual(m[3], { role: 'tool', tool_call_id: 't9', name: 'edit_cue', content: 'ok' });
  });

  it('reads an error inside the answer', async () => {
    next.events = [{ choices: [{ delta: { content: 'x' } }] }, { error: { code: 402, message: 'Insufficient credits' }, choices: [] }];
    await assert.rejects(router().ask(ask()), (e: any) => e.code === 'llm_no_credit');
  });

  it('lists its models with prices per million', async () => {
    next.json = { data: [
      { id: 'a/b', name: 'A: B', context_length: 1000, top_provider: { max_completion_tokens: 100 }, supported_parameters: ['tools'], pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001', overrides: [{ min_prompt_tokens: 200000, prompt: '0.000004' }] } },
      { id: 'no/tools', supported_parameters: [], pricing: { prompt: '1', completion: '1' } }] };
    const l = await openRouterModels(url);
    assert.equal(l.length, 1);
    assert.deepEqual([l[0]!.price.input, l[0]!.price.cached, l[0]!.price.output, l[0]!.price.longFrom, l[0]!.price.long!.input, l[0]!.price.long!.output], [2, 0.1, 10, 200000, 4, 10]);
  });
});

describe('what goes and comes, for whoever develops the prompts', () => {
  const cases: [string, { ask(r: AskRequest): Promise<Answer> }, unknown[]][] = [
    ['Claude', new Anthropic('secret', ''), [{ type: 'message_start', message: { id: 'x', usage: { input_tokens: 1 } } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Sim.' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' }]],
    ['OpenAI', new OpenAi('secret', ''), [{ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Sim.' }] }], usage: { input_tokens: 1, output_tokens: 2 } } }]],
    ['Google', new Google('secret', ''), [{ candidates: [{ content: { parts: [{ text: 'Sim.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } }]],
    ['OpenRouter', new OpenRouter('secret', ''), [{ choices: [{ delta: { content: 'Sim.' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } }]],
  ];
  for (const [name, client, events] of cases) it(`${name}: the body as sent, without the key, and the whole answer`, async () => {
    (client as unknown as { url: string }).url = url;
    next.events = events;
    let sent: any;
    const a = await client.ask(ask({ onSent: (b) => { sent = JSON.parse(JSON.stringify(b)); } }));
    assert.deepEqual(name === 'Google' ? { model: 'm', ...seen[0]!.body } : seen[0]!.body, sent);
    const all = JSON.stringify({ sent, got: a.received });
    assert.ok(all.includes('You are Quill.') && JSON.stringify(a.received).includes('Sim.') && !all.includes('secret'));
  });
});
