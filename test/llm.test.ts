// The AI providers' adapters against a local fake server: what is sent, and streamed answers, tool calls, token counts
// and errors read into one form. No provider is called.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Anthropic } from '../src/llm/anthropic.js';
import type { AskRequest, Turn } from '../src/llm/types.js';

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
  const end = (stop_reason: string) => [{ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 42 } }, { type: 'message_stop' }];

  it('marks the stable parts for the cache and reads text and tokens as they arrive', async () => {
    next.events = [...answer, ...end('end_turn')];
    const pieces: string[] = [];
    const a = await claude().ask(ask({ onText: (p) => pieces.push(p) }));
    const b = seen[0]!.body;
    assert.equal(seen[0]!.headers['x-api-key'], 'k1');
    assert.deepEqual(b.system.map((s: any) => !!s.cache_control), [false, true, true]);
    assert.ok(b.cache_control && b.stream && b.max_tokens === 1000);
    assert.equal(b.temperature, undefined);
    assert.equal(a.text, 'Não é.');
    assert.deepEqual(pieces, ['Não ', 'é.']);
    assert.equal(a.stop, 'end');
    assert.deepEqual(a.usage, { input: 10, cached: 200, cacheWrite: 30, output: 42, reasoning: null, webSearches: 0 });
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
