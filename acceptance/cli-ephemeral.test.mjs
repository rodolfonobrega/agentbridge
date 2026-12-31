// Ephemeral runs on cursor, gemini and grok are deleted afterwards. Fake CLIs on PATH: no model, no quota.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agents } from '../dist/index.js';

const T = { timeout: 30000 };

// History is one directory per session, in Cursor's layout for all three fakes.
const FAKE = `
import { mkdirSync, rmSync, appendFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const root = process.env.FAKE_ROOT;
const chat = (id) => path.join(root, '.cursor', 'chats', 'hash', id);
appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
const out = (o) => console.log(JSON.stringify(o));
const after = (flag) => args[args.indexOf(flag) + 1];
if (args[0] === '--delete-session' || (args[0] === 'sessions' && args[1] === 'delete')) {
  if (process.env.FAKE_DELETE === 'fails') { console.log('Invalid session identifier'); process.exit(NAME === 'grok' ? 1 : 0); }
  rmSync(chat(args.at(-1)), { recursive: true });
  console.log('Deleted session 1');
  process.exit(0);
}
const id = args.includes('--session-id') ? after('--session-id') : 'abcdef01-0000-4000-8000-000000000000';
mkdirSync(chat(id), { recursive: true });
if (NAME === 'gemini') out({ type: 'init', session_id: id });
if (NAME === 'cursor') out({ type: 'system', session_id: id });
if (NAME === 'gemini') out({ type: 'message', role: 'assistant', delta: true, content: 'ok' });
if (NAME === 'grok') out({ type: 'text', data: 'ok' });
if (NAME === 'cursor') out({ type: 'result', result: 'ok', session_id: id });
if (process.env.FAKE_RUN === 'hang') setInterval(() => {}, 1000);
else if (process.env.FAKE_RUN === 'fails') process.exitCode = 2;
else if (NAME === 'grok') out({ type: 'end', sessionId: id });
`;

const BINS = { gemini: 'gemini', grok: 'grok', cursor: 'cursor-agent' };

function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ab-eph-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  for (const [name, bin] of Object.entries(BINS)) {
    writeFileSync(path.join(root, `${bin}.mjs`), `const NAME = '${name}';\n${FAKE}`);
    if (process.platform === 'win32') writeFileSync(path.join(root, `${bin}.cmd`), `@node "%~dp0\\${bin}.mjs" %*\r\n`);
    else {
      writeFileSync(path.join(root, bin), `#!/bin/sh\nexec "${process.execPath}" "${path.join(root, `${bin}.mjs`)}" "$@"\n`);
      chmodSync(path.join(root, bin), 0o755);
    }
  }
  const env = { PATH: root + path.delimiter + process.env.PATH, FAKE_ROOT: root, HOME: root, USERPROFILE: root };
  const calls = () => readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const chats = path.join(root, '.cursor', 'chats', 'hash');
  const left = async () => (existsSync(chats) ? (await import('node:fs')).readdirSync(chats) : []);
  return { root, env, calls, left };
}

async function run(s, name, extra = {}, opts = {}) {
  const gen = (await agents.get(name)).run({ prompt: 'hi', cwd: s.root, env: { ...s.env, ...extra }, ...opts });
  const events = [];
  for (;;) {
    const n = await gen.next();
    if (n.done) return { events, result: n.value };
    events.push(n.value);
  }
}

for (const name of Object.keys(BINS)) {
  test(`${name}: an ephemeral run leaves no session behind`, T, async (t) => {
    const s = setup(t);
    const { events, result } = await run(s, name);
    assert.equal(result.text, 'ok');
    assert.equal(result.sessionId, undefined);
    assert.ok(!events.some((e) => e.type === 'session' || e.type === 'error'), JSON.stringify(events));
    assert.deepEqual(await s.left(), []);
  });

  test(`${name}: session mode "new" keeps the session`, T, async (t) => {
    const s = setup(t);
    const { result } = await run(s, name, {}, { session: { mode: 'new' } });
    assert.ok(result.sessionId);
    assert.deepEqual(await s.left(), [result.sessionId]);
    assert.ok(!s.calls()[0].includes('--session-id'));
  });

  test(`${name}: failures and timeouts also delete the session`, T, async (t) => {
    const failed = setup(t);
    await assert.rejects(run(failed, name, { FAKE_RUN: 'fails' }), (e) => e.code === 'AGENT_FAILED');
    assert.deepEqual(await failed.left(), []);
    const slow = setup(t);
    await assert.rejects(run(slow, name, { FAKE_RUN: 'hang' }, { timeoutMs: 3000 }), (e) => e.code === 'TIMEOUT');
    assert.deepEqual(await slow.left(), []);
  });
}

for (const name of ['gemini', 'grok']) {
  test(`${name}: a failed delete is reported and the answer is kept`, T, async (t) => {
    const s = setup(t);
    const { events, result } = await run(s, name, { FAKE_DELETE: 'fails' });
    assert.equal(result.text, 'ok');
    assert.ok(events.some((e) => e.type === 'error' && /may remain/.test(e.message)));
  });
}

// Through the MCP tools, as an agent driving AgentBridge calls them.
const mcp = async (s, name, args = {}, extra = {}) => {
  const { callAny } = await import('../dist/bridge/mcp.js');
  const env = { ...process.env, ...s.env, ...extra, AGENTBRIDGE_HOME: path.join(s.root, 'ab-home') };
  const saved = { ...process.env };
  Object.assign(process.env, s.env, extra); // the adapter's child inherits the bridge's environment
  try {
    return await callAny(`ask_${name}`, { prompt: 'hi', cwd: s.root, ...args }, { env });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
};

test('MCP: a session that could not be deleted is reported to the caller', T, async (t) => {
  const r = await mcp(setup(t), 'grok', {}, { FAKE_DELETE: 'fails' });
  assert.match(r.structuredContent.warnings[0], /may remain/);
  assert.ok(r.content.some((c) => /^\[agentbridge\] WARNING: .*may remain/.test(c.text)));
});

for (const name of ['gemini', 'cursor']) {
  test(`MCP: ${name} accepts role modes and subdelegation:false although it has no system prompt`, T, async (t) => {
    for (const args of [{ mode: 'advisor' }, { mode: 'plan' }, { subdelegation: false }]) {
      const s = setup(t);
      assert.equal((await mcp(s, name, args)).structuredContent.text, 'ok', JSON.stringify(args));
      assert.match(JSON.stringify(s.calls()[0]), args.mode ? /ROLE|advis|plan/i : /Do this task yourself/);
    }
    await assert.rejects(mcp(setup(t), name, { systemPrompt: 'mine' }), { code: 'BAD_OPTION' });
  });
}
