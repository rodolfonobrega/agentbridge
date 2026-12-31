import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAcpAdapter } from '../dist/adapters/acp.js';

const T = { timeout: 30000 };
const FAKE = fileURLToPath(new URL('./_fake_acp_agent.mjs', import.meta.url));

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ab-acp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = (f) => path.join(dir, f);
  return {
    dir,
    adapter: makeAcpAdapter({ command: process.execPath, args: [FAKE, dir] }),
    history: () => (existsSync(json('history.json')) ? JSON.parse(readFileSync(json('history.json'), 'utf8')) : []),
    log: () => readFileSync(json('log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse),
  };
}

async function drain(gen) {
  const events = [];
  for (;;) {
    const n = await gen.next();
    if (n.done) return { events, result: n.value };
    events.push(n.value);
  }
}

const run = (s, flags, opts = {}) => drain(s.adapter.run({ prompt: 'hi', cwd: s.dir, env: { FAKE_ACP: flags }, ...opts }));

test('acp: speaks protocol v1 and leaves nothing in history by default', T, async (t) => {
  const s = setup(t);
  const { events, result } = await run(s, '');
  assert.equal(result.text, 'hello world');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.sessionId, undefined);
  assert.ok(!events.some((e) => e.type === 'session' || e.type === 'error'));
  assert.ok(events.some((e) => e.type === 'thinking'));
  assert.ok(events.some((e) => e.type === 'tool' && e.name === 'Read file'));
  assert.deepEqual(s.log().map((m) => m.method), ['initialize', 'session/new', 'session/prompt', 'session/delete']);
  assert.deepEqual(s.history(), []);
});

test('acp: session mode "new" keeps the session and returns its id', T, async (t) => {
  const s = setup(t);
  const { result } = await run(s, 'nodelete', { session: { mode: 'new' } });
  assert.equal(result.sessionId, 's1');
  assert.deepEqual(s.history(), ['s1']);
});

test('acp: refuses an ephemeral run when the agent cannot delete sessions', T, async (t) => {
  const s = setup(t);
  await assert.rejects(run(s, 'nodelete'), (e) => e.code === 'BAD_OPTION' && /history/.test(e.message));
  assert.deepEqual(s.log().map((m) => m.method), ['initialize']);
  assert.deepEqual(s.history(), []);
});

test('acp: a failed delete is reported and the answer is kept', T, async (t) => {
  const s = setup(t);
  const { events, result } = await run(s, 'deletefails');
  assert.equal(result.text, 'hello world');
  assert.ok(events.some((e) => e.type === 'error' && /may remain.*disk full/.test(e.message)));
});

test('acp: timeout and abort cancel the turn and delete the session', T, async (t) => {
  for (const [code, opts] of [['TIMEOUT', () => ({ timeoutMs: 1500 })], ['ABORTED', () => ({ signal: AbortSignal.timeout(1500) })]]) {
    const s = setup(t);
    await assert.rejects(run(s, 'hang', opts()), (e) => e.code === code && e.partial === 'partial');
    assert.deepEqual(s.log().map((m) => m.method).slice(-2), ['session/cancel', 'session/delete']);
    assert.deepEqual(s.history(), []);
  }
});

test('acp: a consumer that stops early still deletes the session', T, async (t) => {
  const s = setup(t);
  for await (const e of s.adapter.run({ prompt: 'hi', cwd: s.dir, env: { FAKE_ACP: 'hang' } })) {
    if (e.type === 'text') break;
  }
  assert.deepEqual(s.history(), []);
});

test('acp: permission answers follow the permission level and never pick "always"', T, async (t) => {
  for (const [permissions, kind, picked] of [
    ['read-only', 'read', 'yes'],
    ['read-only', 'edit', 'no'],
    ['edit', 'edit', 'yes'],
    ['edit', 'execute', 'no'],
    ['full', 'execute', 'yes'],
  ]) {
    const s = setup(t);
    const { result } = await run(s, `permission=${kind}`, { permissions });
    assert.equal(result.text, `hello picked:${picked}`, `${permissions}/${kind}`);
  }
});

test('acp: model selection uses the session config options', T, async (t) => {
  const s = setup(t);
  await run(s, '', { model: 'B' });
  const set = s.log().find((m) => m.method === 'session/set_config_option');
  assert.deepEqual([set.params.configId, set.params.value], ['m', 'b']);
  const other = setup(t);
  await assert.rejects(run(other, '', { model: 'nope' }), (e) => e.code === 'BAD_OPTION');
  assert.deepEqual(other.history(), []);
});

test('acp: auth, RPC and crash errors are classified', T, async (t) => {
  const failed = setup(t);
  await assert.rejects(run(failed, 'rpcerror'), (e) => e.code === 'AGENT_FAILED' && /-32603: model exploded/.test(e.message));
  assert.deepEqual(failed.history(), []);
  await assert.rejects(run(setup(t), 'auth'), (e) => e.code === 'NOT_LOGGED_IN');
  const s = setup(t);
  await assert.rejects(run(s, 'crash'), (e) => e.code === 'AGENT_FAILED' && /code 3.*may remain/.test(e.message));
});

test('acp: AGENTBRIDGE_ACP_COMMAND sets the command', T, async (t) => {
  const s = setup(t);
  const env = { AGENTBRIDGE_ACP_COMMAND: JSON.stringify([process.execPath, FAKE, s.dir]) };
  const { result } = await drain(makeAcpAdapter().run({ prompt: 'hi', cwd: s.dir, env }));
  assert.equal(result.text, 'hello world');
});
