// Runs the real SDKs against local servers that speak each provider's streaming format.
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AnthropicConversation, forHistory, listAnthropic } from '../src/main/providers/anthropic.ts';
import { ChatConversation } from '../src/main/providers/chat.ts';
import { explain } from '../src/main/providers/index.ts';
import { OpenAIConversation } from '../src/main/providers/openai.ts';
import { TurnCut, type ToolCall } from '../src/main/providers/types.ts';
import { tools } from '../src/main/agent/tools.ts';

type Event = Record<string, any> | number | 'hangup';
const servers: { close(): void }[] = [];
after(() => servers.forEach((s) => s.close()));

async function serve(...replies: (Event[] | { status: number; body: object })[]) {
  const seen: { url: string; body: any; headers: IncomingHttpHeaders }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.push({ url: req.url!, body: raw ? JSON.parse(raw) : null, headers: req.headers });
    const reply = replies.shift()!;
    if (!Array.isArray(reply)) {
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const e of reply) {
      if (typeof e === 'number') await sleep(e);
      else if (e === 'hangup') return void res.destroy();
      else res.write(`${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
    }
    if (req.url!.includes('chat')) res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push({ close: () => (server.closeAllConnections(), server.close()) });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}
const setup = (url: string, model: string) => ({ system: 'sys', tools, model, effort: 'low' as const, apiKey: 'k', baseURL: url });
const options = (calls: ToolCall[] = [], signal = new AbortController().signal) => ({ signal, onText() {}, onCall: (c: ToolCall) => void calls.push(c) });

const start = { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } };
const blockOf = (index: number, content_block: object, ...deltas: object[]) => [
  { type: 'content_block_start', index, content_block },
  ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
  { type: 'content_block_stop', index },
];
const thinking = (i: number) => blockOf(i, { type: 'thinking', thinking: '', signature: '' }, { type: 'signature_delta', signature: 'sig' });
const use = (i: number, name: string, input: object) => {
  const json = JSON.stringify(input);
  return blockOf(i, { type: 'tool_use', id: `t${i}`, name, input: {} }, { type: 'input_json_delta', partial_json: json.slice(0, 5) }, { type: 'input_json_delta', partial_json: json.slice(5) });
};
const end = (stop_reason: string) => [{ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } }, { type: 'message_stop' }];

test('Claude: hands out each call as it is written, and only ever adds to the history', async () => {
  const s = await serve(
    [start, ...thinking(0), ...use(1, 'open', { target: 'Notepad' }), 80, ...use(2, 'type', { text: 'héllo "x"' }), ...end('tool_use')],
    [start, ...blockOf(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'All ' }, { type: 'text_delta', text: 'set.' }), ...end('end_turn')],
  );
  const c = new AnthropicConversation(setup(s.url, 'claude-opus-5-6'));
  c.user([{ type: 'text', text: 'go' }, { type: 'image', jpeg: 'AAAA' }]);
  const calls: ToolCall[] = [];
  const turn = c.turn(options(calls));
  while (calls.length === 0) await sleep(5);
  assert.deepEqual(calls, [{ id: 't1', name: 'open', input: { target: 'Notepad' } }], 'the first call arrives before the second is written');
  const first = await turn;
  assert.equal(first.stop, 'calls');
  assert.deepEqual(first.calls[1]!.input, { text: 'héllo "x"' });
  c.results([{ id: 't1', text: 'ok' }, { id: 't2', text: 'bad', error: true }], [{ type: 'image', jpeg: 'BBBB' }]);
  assert.deepEqual(await c.turn(options()), { text: 'All set.', calls: [], stop: 'done' });

  const [a, b] = s.seen.map((r) => r.body);
  assert.deepEqual(b.messages.slice(0, a.messages.length), a.messages);
  assert.equal(b.messages[1].content[0].signature, 'sig', 'thinking goes back unchanged');
  assert.equal(b.messages[2].content[1].content[1].source.data, 'BBBB', 'the picture sits in the last result');
  assert.equal(b.messages[2].content[1].is_error, true);
  assert.deepEqual([a.thinking, a.output_config, a.fallbacks], [{ type: 'adaptive' }, { effort: 'low' }, 'default']);
  assert.match(s.seen[0]!.headers['anthropic-beta'] as string, /server-side-fallback-2026-07-01/);
  assert.equal(a.temperature, undefined);
});

test('Claude: model quirks', async () => {
  const s = await serve([start, ...end('end_turn')], [start, ...end('end_turn')]);
  for (const model of ['claude-haiku-5-5', 'claude-haiku-4-5']) {
    const c = new AnthropicConversation(setup(s.url, model));
    c.user([{ type: 'text', text: 'x' }]);
    await c.turn(options());
  }
  assert.equal(s.seen[0]!.body.fallbacks, undefined, 'Haiku has no fallback');
  assert.deepEqual(s.seen[0]!.body.output_config, { effort: 'low' });
  assert.equal(s.seen[1]!.body.thinking, undefined, 'older Haiku rejects adaptive thinking');
  assert.equal(s.seen[1]!.body.output_config, undefined);
});

test('Claude: a refusal, a cut-off call and a mid-turn model switch are never mistaken for success', async () => {
  const s = await serve(
    [start, ...end('refusal')],
    [start, ...use(0, 'keys', { combo: 'a' }), ...end('max_tokens')],
    [start, ...use(0, 'keys', { combo: 'a' }), ...blockOf(1, { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } }), ...use(2, 'keys', { combo: 'a' }), ...end('tool_use')],
  );
  const c = new AnthropicConversation(setup(s.url, 'claude-opus-5-6'));
  c.user([{ type: 'text', text: 'x' }]);
  assert.equal((await c.turn(options())).stop, 'refused');
  await assert.rejects(c.turn(options()), TurnCut);
  const calls: ToolCall[] = [];
  await assert.rejects(c.turn(options(calls)), TurnCut);
  assert.equal(calls.length, 1);
  assert.equal(s.seen[2]!.body.messages.length, 1, 'broken turns stay out of the history');
  const kept = forHistory([{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'a' }, { type: 'fallback' } as any, { type: 'text', text: 'b' }]);
  assert.deepEqual(kept.map((b) => b.type), ['text', 'fallback', 'text']);
});

test('Claude: a dropped line and an abort both reject', async () => {
  const s = await serve([start, ...use(0, 'keys', { combo: 'a' }), 60, 'hangup'], [start, 5000]);
  const c = new AnthropicConversation(setup(s.url, 'claude-opus-5-6'));
  c.user([{ type: 'text', text: 'x' }]);
  await assert.rejects(c.turn(options()));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(c.turn(options([], stop.signal)));
});

test('Claude: lists models and explains a bad key', async () => {
  const s = await serve({ status: 200, body: { data: [{ id: 'claude-opus-5-6', type: 'model' }], has_more: false } }, { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
  assert.deepEqual(await listAnthropic('k', s.url), ['claude-opus-5-6']);
  await assert.rejects(listAnthropic('k', s.url), (e) => (assert.match(explain(e), /did not accept your key/), true));
});

test('OpenAI: calls, pictures in results, and reasoning carried forward', async () => {
  const call = (id: string, name: string, args: object) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: JSON.stringify(args), status: 'completed' });
  const reasoning = { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'enc' };
  const [one, two] = [call('c1', 'open', { target: 'Paint' }), call('c2', 'keys', { combo: 'ctrl+n' })];
  const s = await serve(
    [{ type: 'response.output_item.done', item: reasoning }, { type: 'response.output_item.done', item: one }, 80, { type: 'response.output_item.done', item: two }, { type: 'response.completed', response: { output: [reasoning, one, two] } }],
    [{ type: 'response.output_text.delta', delta: 'Done.' }, { type: 'response.completed', response: { output: [] } }],
    [{ type: 'response.output_item.done', item: one }],
  );
  const c = new OpenAIConversation(setup(s.url, 'gpt-6.1-terra'));
  c.user([{ type: 'text', text: 'go' }]);
  const calls: ToolCall[] = [];
  const turn = c.turn(options(calls));
  while (calls.length === 0) await sleep(5);
  assert.equal(calls.length, 1);
  assert.equal((await turn).calls.length, 2);
  c.results([{ id: 'c1', text: 'ok' }, { id: 'c2', text: 'no', error: true }], [{ type: 'image', jpeg: 'BBBB' }]);
  assert.equal((await c.turn(options())).text, 'Done.');
  const [a, b] = s.seen.map((r) => r.body);
  assert.deepEqual(a.reasoning, { effort: 'low' });
  assert.equal(a.store, false);
  assert.deepEqual(b.input.slice(1, 4), [reasoning, one, two]);
  assert.equal(b.input[4].output, 'ok');
  assert.equal(b.input[5].output[1].image_url, 'data:image/jpeg;base64,BBBB');
  await assert.rejects(c.turn(options()), TurnCut, 'a stream that just ends is not a finished reply');
});

test('Chat Completions: split arguments, Gemini signatures, and servers that reuse index 0', async () => {
  const chunk = (delta: object, finish_reason: string | null = null) => ({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] });
  const s = await serve(
    [
      chunk({ role: 'assistant', content: 'Sure.' }),
      chunk({ tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'type', arguments: '{"te' }, extra_content: { google: { thought_signature: 'sig' } } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: 'xt":"hi"}' } }] }),
      chunk({ tool_calls: [{ index: 0, id: 'b', type: 'function', function: { name: 'keys', arguments: '{"combo":"enter"}' } }] }),
      chunk({}, 'tool_calls'),
    ],
    [chunk({ content: 'Done.' }), chunk({}, 'stop')],
  );
  const c = new ChatConversation(setup(s.url, 'gemini'));
  c.user([{ type: 'text', text: 'go' }]);
  const calls: ToolCall[] = [];
  const first = await c.turn(options(calls));
  assert.deepEqual(first.calls.map((x) => [x.id, x.input]), [['a', { text: 'hi' }], ['b', { combo: 'enter' }]]);
  assert.deepEqual(calls, first.calls);
  c.results([{ id: 'a', text: 'ok' }, { id: 'b', text: 'ok' }], [{ type: 'image', jpeg: 'BBBB' }]);
  assert.deepEqual(await c.turn(options()), { text: 'Done.', calls: [], stop: 'done' });
  const m = s.seen[1]!.body.messages;
  assert.deepEqual(m.map((x: any) => x.role), ['system', 'user', 'assistant', 'tool', 'tool', 'user']);
  assert.equal(m[2].tool_calls[0].extra_content.google.thought_signature, 'sig');
  assert.equal(m[2].tool_calls[0].function.arguments, '{"text":"hi"}');
  assert.match(m[5].content[0].image_url.url, /BBBB$/);
});
