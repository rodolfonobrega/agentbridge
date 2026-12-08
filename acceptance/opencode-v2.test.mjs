// OpenCode v2 adapter against a FAKE v2 CLI (no quota, no network): argv, stdin, injected config, events, errors.
// Live behaviour is covered by acceptance/live-smoke.mjs and live-criteria.mjs when opencode has a model available.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const bin = realpathSync(mkdtempSync(path.join(tmpdir(), 'ab-ocv2-bin-')));
const rec = path.join(bin, 'calls.jsonl');
writeFileSync(path.join(bin, 'fake.mjs'), `
import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(rec)}, JSON.stringify(o) + '\\n');
if (a[0] === '--version') { console.log('v2.4.6'); process.exit(0); }
if (a[0] === 'session') { log({ kind: 'session', args: a }); process.exit(0); }
if (a[0] === 'models') { console.log('opencode/m1'); process.exit(0); }
let stdin = ''; try { stdin = readFileSync(0, 'utf8'); } catch {}
const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
const sys = (cfg.instructions || []).map((f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } });
log({ kind: 'run', args: a, stdin, cfg, sys, envSkills: process.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS });
const mode = process.env.FAKE_MODE || 'ok';
const sid = 'ses_fake1';
const line = (type, part) => console.log(JSON.stringify({ type, sessionID: sid, part }));
if (mode === 'ratelimit') { line('error', {}); console.log(JSON.stringify({ type: 'error', error: { message: 'Free usage limit reached. Connect a provider.' } })); process.exit(1); }
if (mode === 'variant') { console.log(JSON.stringify({ type: 'error', error: { message: 'Variant unavailable for x: high' } })); process.exit(1); }
line('step_start', {});
line('reasoning', { text: 'thinking' });
line('tool_use', { tool: 'execute', state: { status: 'completed', input: { code: '1' }, output: 'ONE' } });
const turns = readFileSync(${JSON.stringify(rec)}, 'utf8').trim().split('\\n').filter((l) => JSON.parse(l).kind === 'run').length;
const text = mode === 'schema' ? (turns - Number(process.env.FAKE_BASE || 0) === 1 ? 'not json' : '{"n":1}') : 'PONG';
line('text', { text });
line('step_finish', { reason: 'stop', cost: 0.5, tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 3, write: 0 } } });
`);
writeFileSync(path.join(bin, 'opencode.cmd'), '@echo off\r\nnode "%~dp0fake.mjs" %*\r\n');
writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\nexec node "$(dirname "$0")/fake.mjs" "$@"\n', { mode: 0o755 });
process.env.PATH = bin + path.delimiter + process.env.PATH;
process.env.AGENTBRIDGE_HOME = mkdtempSync(path.join(tmpdir(), 'ab-ocv2-home-'));

const { run, ask } = await import('../dist/index.js');
const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'ab-ocv2-cwd-')));
const calls = () => (existsSync(rec) ? readFileSync(rec, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const lastRun = () => calls().filter((c) => c.kind === 'run').at(-1);
async function collect(opts) { const ev = []; const g = run('opencode', { cwd, model: 'opencode/m1', prompt: 'hi', ...opts }); let x; while (!(x = await g.next()).done) ev.push(x.value); return { ev, r: x.value }; }
const withMode = async (m, fn) => { process.env.FAKE_MODE = m; try { return await fn(); } finally { delete process.env.FAKE_MODE; } };

test('v2 argv: standalone, json, auto, thinking, model#variant, prompt on stdin', async () => {
  const { r } = await collect({ effort: 'high', prompt: 'hello world' });
  const c = lastRun();
  for (const f of ['--standalone', '--format', 'json', '--auto', '--thinking']) assert.ok(c.args.includes(f), f);
  assert.equal(c.args[c.args.indexOf('-m') + 1], 'opencode/m1#high');
  assert.equal(c.stdin, 'hello world');
  assert.equal(r.text, 'PONG');
});

test('v2 events: session, thinking, tool start then completion with output, text, usage; ephemeral hides the id', async () => {
  const { ev, r } = await collect({});
  const types = ev.map((e) => e.type);
  assert.deepEqual(types.filter((t) => t !== 'raw').slice(0, 2), ['session', 'thinking']);
  const tools = ev.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 2);
  assert.equal(tools[0].output, undefined);
  assert.equal(tools[1].output, 'ONE');
  assert.equal(r.sessionId, undefined, 'ephemeral: no session id returned');
  assert.deepEqual({ i: r.usage.input, o: r.usage.output, c: r.usage.cost }, { i: 13, o: 3, c: 0.5 });
});

test('ephemeral runs are archived and then deleted; new keeps the session', async () => {
  const before = calls().length;
  await collect({ session: { mode: 'ephemeral' } });
  const mine = calls().slice(before);
  assert.ok(mine.find((c) => c.kind === 'run').args.includes('--archived'));
  const del = mine.find((c) => c.kind === 'session');
  assert.deepEqual(del.args.slice(0, 3), ['session', 'delete', 'ses_fake1']);
  assert.ok(del.args.includes('--standalone'));
  const b2 = calls().length;
  const { r } = await collect({ session: { mode: 'new' } });
  assert.equal(r.sessionId, 'ses_fake1');
  assert.ok(!calls().slice(b2).some((c) => c.kind === 'session'), 'new sessions are not deleted');
  assert.ok(!lastRun().args.includes('--archived'));
});

test('continue / fork pass --session (+ --fork)', async () => {
  await collect({ session: { mode: 'continue', id: 'ses_x' } });
  assert.equal(lastRun().args[lastRun().args.indexOf('--session') + 1], 'ses_x');
  await collect({ session: { mode: 'fork', id: 'ses_x' } });
  assert.ok(lastRun().args.includes('--fork'));
});

test('permissions, disallowedTools, skills, compaction, systemPrompt reach the injected config', async () => {
  await collect({ permissions: 'read-only', disallowedTools: ['WebFetch'], compaction: { auto: false }, systemPrompt: 'BE TERSE' });
  const c = lastRun();
  assert.equal(c.cfg.permission.edit, 'deny');
  assert.equal(c.cfg.permission.bash, 'deny');
  assert.equal(c.cfg.permission.webfetch, 'deny', 'disallowedTools');
  for (const k of ['task', 'lsp', 'todowrite', 'skill']) assert.equal(c.cfg.permission[k], 'deny', k);
  assert.equal(c.cfg.mcp.servers.agentbridge.disabled, true, "the user's global agentbridge MCP is disabled");
  assert.deepEqual(c.cfg.compaction, { auto: false });
  assert.deepEqual(c.sys, ['BE TERSE']);
  assert.equal(c.envSkills, '1');
  await collect({ permissions: 'full', skills: true });
  const f = lastRun();
  assert.equal(f.cfg.permission.bash, 'allow');
  assert.equal(f.cfg.permission.skill, undefined);
  assert.equal(f.envSkills, undefined);
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('ab-oc-sys-')).length, 0, 'system prompt temp file removed');
});

test('mcpServers become v2 mcp.servers; compaction.windowTokens is refused', async () => {
  await collect({ permissions: 'full', mcpServers: { probe: { command: 'node', args: ['p.mjs'], env: { A: '1' } } } });
  assert.deepEqual(lastRun().cfg.mcp.servers.probe, { type: 'local', command: ['node', 'p.mjs'], environment: { A: '1' } });
  await assert.rejects(collect({ compaction: { windowTokens: 50000 } }), { code: 'BAD_OPTION' });
});

test('errors map: free-tier limit -> RATE_LIMITED, unknown variant -> BAD_OPTION', async () => {
  await withMode('ratelimit', () => assert.rejects(collect({}), { code: 'RATE_LIMITED' }));
  await withMode('variant', () => assert.rejects(collect({ effort: 'high' }), { code: 'BAD_OPTION' }));
});

test('jsonSchema: invalid first reply triggers one repair turn on the same session', async () => {
  const before = calls().filter((c) => c.kind === 'run').length;
  process.env.FAKE_BASE = String(before);
  const { r } = await withMode('schema', () => collect({ jsonSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] } }));
  delete process.env.FAKE_BASE;
  assert.deepEqual(r.json, { n: 1 });
  const runs = calls().filter((c) => c.kind === 'run').slice(before);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].args[runs[1].args.indexOf('--session') + 1], 'ses_fake1');
});
