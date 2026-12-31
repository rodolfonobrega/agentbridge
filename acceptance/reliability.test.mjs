import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { agyEnv, openCodeEnv } from '../dist/core/cli-env.js';

process.env.AGENTBRIDGE_HOME = mkdtempSync(path.join(os.tmpdir(), 'ab-rel-home-'));
const { run, AgentError } = await import('../dist/index.js');
const { saveEndpoint } = await import('../dist/adapters/endpoint.js');
const { clearCooldowns } = await import('../dist/core/cooldown.js');
const { callAny, allTools, serve } = await import('../dist/bridge/mcp.js');

// Protocol-level fixtures: a real rate limit cannot be provoked on demand, so local HTTP endpoints answer 429 or succeed.
const hits = {};
const down = new Set();
let retryAfter;
const srv = http.createServer((q, r) => {
  const name = q.url.split('/')[1];
  hits[name] = (hits[name] || 0) + 1;
  q.resume();
  if (down.has(name)) {
    r.writeHead(429, { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}) });
    return r.end('{"error":{"message":"Rate limit exceeded"}}');
  }
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  r.end(`data: ${JSON.stringify({ choices: [{ delta: { content: name } }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
for (const n of ['a', 'b', 'c']) saveEndpoint(n, { baseUrl: `http://127.0.0.1:${srv.address().port}/${n}/v1`, defaultModel: 'm' });
test.after(() => srv.close());

async function drain(agent, opts) {
  const events = [];
  const it = run(agent, { prompt: 'x', ...opts });
  for (;;) {
    const { value, done } = await it.next();
    if (done) return { result: value, events };
    events.push(value);
  }
}

test.beforeEach(() => {
  clearCooldowns();
  down.clear();
  retryAfter = undefined;
  for (const k of Object.keys(hits)) delete hits[k];
});

test('a rate-limited agent is skipped by the next fallback chain', async () => {
  down.add('a');
  await drain('a', { fallback: ['b'] });
  const before = hits.a;
  const { result, events } = await drain('a', { fallback: ['b'] });
  assert.equal(hits.a, before);
  assert.equal(result.text, 'b');
  assert.equal(result.fallback.used, 'b');
  assert.equal(result.fallback.attempts[0].code, 'RATE_LIMITED');
  assert.ok(result.fallback.attempts[0].retryAfterMs > 0);
  assert.ok(events.some((e) => e.type === 'fallback'));
});

test('a cooling agent in the middle of the chain is skipped too', async () => {
  down.add('a').add('b');
  await drain('b', { fallback: ['c'] });
  const before = hits.b;
  const { result } = await drain('a', { fallback: ['b', 'c'] });
  assert.equal(hits.b, before);
  assert.equal(result.text, 'c');
  assert.deepEqual(result.fallback.attempts.map((x) => x.agent), ['a', 'b']);
});

test('when every agent is cooling down they are still tried', async () => {
  down.add('a').add('b');
  await assert.rejects(drain('a', { fallback: ['b'] }), { code: 'RATE_LIMITED' });
  const before = hits.a;
  await assert.rejects(drain('a', { fallback: ['b'] }), { code: 'RATE_LIMITED' });
  assert.ok(hits.a > before);
});

test('without fallback, or with another account, the agent is called again', async () => {
  down.add('a');
  await drain('a', { fallback: ['b'] });
  down.clear();
  assert.equal((await drain('a', { env: { ACCOUNT: '2' }, fallback: ['b'] })).result.text, 'a');
  assert.equal((await drain('a', {})).result.text, 'a');
});

test('the wait ends after the time the provider asked for', async () => {
  down.add('a');
  retryAfter = '1';
  await drain('a', { fallback: ['b'] });
  down.clear();
  assert.equal((await drain('a', { fallback: ['b'] })).result.text, 'b');
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await drain('a', { fallback: ['b'] })).result.text, 'a');
});

test('agy runs with auto-update off unless the user chose otherwise', () => {
  assert.equal(agyEnv({}).AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(agyEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: 'false' }).AGY_CLI_DISABLE_AUTO_UPDATE, 'false');
});

test('OpenCode gets the PTY workaround on Windows only', () => {
  assert.ok(openCodeEnv({}, 'win32').OPENCODE_PTY_BIN.startsWith(os.devNull));
  assert.equal(openCodeEnv({ OPENCODE_PTY_BIN: 'mine' }, 'win32').OPENCODE_PTY_BIN, 'mine');
  assert.equal(openCodeEnv({}, 'linux').OPENCODE_PTY_BIN, undefined);
});

test('adapter objects are never skipped: two of them may share a name', async () => {
  const limited = { name: 'fake', calls: 0, async *run() { limited.calls++; throw new AgentError('RATE_LIMITED', '429'); } };
  await drain(limited, { fallback: ['b'] });
  await drain(limited, { fallback: ['b'] });
  assert.equal(limited.calls, 2);
});

// The same behaviour through the MCP tools, which is what an agent driving AgentBridge actually calls.
const ask = (name, args = {}) => callAny(`ask_${name}`, { prompt: 'x', ...args }, { env: { ...process.env } });

test('MCP: a fallback chain skips the agent that was just rate limited', async () => {
  down.add('a');
  await ask('a', { fallback: ['b'] });
  const before = hits.a;
  const r = (await ask('a', { fallback: ['b'] })).structuredContent;
  assert.equal(hits.a, before);
  assert.equal(r.text, 'b');
  assert.equal(r.fallback.used, 'b');
  assert.equal(r.fallback.attempts[0].code, 'RATE_LIMITED');
});

test('MCP: a limit hit without fallback is remembered; calling without fallback still tries', async () => {
  down.add('a');
  await assert.rejects(ask('a'), { code: 'RATE_LIMITED' });
  const before = hits.a;
  assert.equal((await ask('a', { fallback: ['b'] })).structuredContent.text, 'b');
  assert.equal(hits.a, before);
  down.clear();
  assert.equal((await ask('a')).structuredContent.text, 'a');
});

test('MCP: tool schemas tell the caller what each agent cannot do', () => {
  const tools = Object.fromEntries(allTools({}).map((t) => [t.name, t]));
  for (const name of ['cursor', 'grok', 'gemini', 'devin', 'acp']) {
    assert.doesNotMatch(tools[`ask_${name}`].inputSchema.properties.session.description, /mode:"continue"/);
    assert.match(tools[`dispatch_${name}`].description, /continue\/fork/);
  }
  assert.match(tools.ask_devin.description, /STAYS in the Devin history/);
  assert.match(tools.ask_claude.inputSchema.properties.session.description, /continue/);
});


test('a fallback from a resumable session starts a new resumable one', async () => {
  const seen = [];
  const limited = { name: 'fake', async *run() { throw new AgentError('RATE_LIMITED', '429'); } };
  const { saveEndpoint: save } = await import('../dist/adapters/endpoint.js');
  save('s', { baseUrl: `http://127.0.0.1:${srv.address().port}/s/v1`, defaultModel: 'm' });
  for (const mode of ['continue', 'fork', 'new']) {
    const { result } = await drain(limited, { session: { mode, ...(mode === 'new' ? {} : { id: 'abc' }) }, fallback: ['s'] });
    seen.push(Boolean(result.sessionId && result.sessionId !== 'abc'));
  }
  assert.deepEqual(seen, [true, true, true]);
});

test('MCP: the RATE_LIMITED error says what to do next', async () => {
  down.add('a');
  retryAfter = '600';
  const out = new PassThrough();
  const input = new PassThrough();
  const reply = new Promise((ok) => out.once('data', (d) => ok(JSON.parse(String(d)))));
  serve({ input, output: out, env: { ...process.env } });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_a', arguments: { prompt: 'x' } } }) + '\n');
  const text = (await reply).result.content[0].text;
  assert.match(text, /^RATE_LIMITED/);
  assert.match(text, /do not call a again for about 600s/);
  assert.match(text, /fallback/);
});

