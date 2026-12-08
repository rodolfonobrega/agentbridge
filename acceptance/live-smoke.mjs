#!/usr/bin/env node
// Live smoke test against the REAL installed agent CLIs, with the cheapest models. It spends a few tiny requests.
//   npm run smoke:live                      # every installed agent
//   AB_SMOKE_AGENTS=claude,agy npm run smoke:live
//   AB_SMOKE_MODEL_CLAUDE=haiku AB_SMOKE_MODEL_CODEX=gpt-6-luna AB_SMOKE_MODEL_AGY=hydrogen AB_SMOKE_MODEL_PI=<provider/model>
// Per agent it checks, through this repo's own build (dist/), never a globally installed copy:
//   1. MCP bridge, ask_<agent> with NO model and NO session option -> the built-in default model works (this is what
//      broke ask_agy when its default id was removed upstream) and the agent's history store did not get this run
//   2. CLI (`ab ask`, cheap model, no session flag)                 -> same isolation guarantee
//   3. session {mode:'new'}                                         -> DOES create a session (proves the detector works) + continue
// History detection is scoped to each run's own unique temp cwd, so other terminals and this very Claude Code session are never
// counted. Only files belonging to those temp cwds are removed afterwards. Exit 1 on any FAIL; SKIP (not installed / no login) is fine.
import { readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rpc, init } from './_rpc.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli', 'main.js');
const H = homedir();
const CODEX_HOME = process.env.CODEX_HOME || path.join(H, '.codex');

const walk = (d, out = []) => {
  try {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      e.isDirectory() ? walk(p, out) : out.push(p);
    }
  } catch {}
  return out;
};
const ABHOME = process.env.AGENTBRIDGE_HOME || path.join(H, '.agentbridge');
const STORES = {
  claude: [path.join(H, '.claude', 'projects')],
  codex: [path.join(CODEX_HOME, 'sessions')],
  pi: [path.join(H, '.pi', 'agent', 'sessions')],
  agy: [path.join(ABHOME, 'agy-store', 'conversations')], // agy runs in a private HOME; this is where 'new' persists
  opencode: [],
};
const snap = (a) => new Set((STORES[a] || []).flatMap((d) => walk(d)));
const firstLine = (f) => { try { return readFileSync(f, 'utf8').split('\n', 1)[0]; } catch { return ''; } };
/** New files that belong to THIS run: path carries the unique temp-cwd name (claude, pi), or codex's first line does. agy's AgentBridge store is ours alone. */
const added = (a, before, runCwd) => {
  const base = path.basename(runCwd);
  return [...snap(a)].filter((f) => !before.has(f) && (a === 'agy' || f.includes(base) || (a === 'codex' && firstLine(f).includes(base.replace(/\\/g, '\\\\')))));
};
const tmpHomes = () => { try { return readdirSync(tmpdir()).filter((n) => n.startsWith('ab-agy-')); } catch { return []; } };

function codexCheapest() {
  try {
    const j = JSON.parse(readFileSync(path.join(CODEX_HOME, 'models_cache.json'), 'utf8'));
    const m = j.models.filter((x) => x.visibility === 'list').map((x) => x.slug);
    return m.find((s) => /luna/.test(s)) || m.find((s) => /mini|nano/.test(s));
  } catch { return undefined; }
}

const MODEL = {
  claude: process.env.AB_SMOKE_MODEL_CLAUDE || 'haiku',
  codex: process.env.AB_SMOKE_MODEL_CODEX || codexCheapest(),
  agy: process.env.AB_SMOKE_MODEL_AGY || 'hydrogen', // short alias of gemini-4-hydrogen, with effort low below
  pi: process.env.AB_SMOKE_MODEL_PI,
  opencode: process.env.AB_SMOKE_MODEL_OPENCODE || 'opencode/deepseek-v4.1-flash-free',
};
const EFFORT = { agy: 'low' };
const agents = (process.env.AB_SMOKE_AGENTS || 'claude,codex,agy,pi,opencode').split(',').map((s) => s.trim()).filter(Boolean);

const rows = [];
const log = (a, step, status, detail = '') => {
  rows.push({ a, step, status });
  console.log(`[${status}] ${a} / ${step}${detail ? ' - ' + String(detail).slice(0, 220) : ''}`);
};
const SKIP_RE = /NOT_INSTALLED|NOT_LOGGED_IN|ECONNREFUSED|not supported by this adapter|not found on PATH|Connection error/i;
const newCwd = () => mkdtempSync(path.join(tmpdir(), 'ab-smoke-'));
const text = (r) => (r?.result?.content || []).map((c) => c.text || '').filter((t) => !t.startsWith('[agentbridge]')).join('\n');
const cleanup = (agent, files, sid) => {
  for (const f of files) { try { rmSync(f, { force: true }); } catch {} }
  if (agent === 'agy' && sid) { // our own store: remove only this conversation
    for (const f of [path.join(ABHOME, 'agy-store', 'conversations', `${sid}.db`), path.join(ABHOME, 'agy-store', 'meta', `${sid}.json`)]) { try { rmSync(f, { force: true }); } catch {} }
  }
};

async function viaMcp(agent, cwd, args) {
  const c = rpc({ AGENTBRIDGE_PERMS: 'read-only', AGENTBRIDGE_PERMS_CEILING: 'read-only' }, { script: path.join(ROOT, 'dist', 'bridge', 'mcp.js') });
  try {
    await init(c);
    c.notify('notifications/initialized', {});
    return await c.tool(`ask_${agent}`, { prompt: 'Reply with exactly: PONG', cwd, timeoutSeconds: 180, ...args });
  } finally { c.close(); }
}
function viaCli(agent, cwd, extra = []) {
  const m = MODEL[agent];
  const r = spawnSync(process.execPath, [CLI, 'ask', agent, 'Reply with exactly: PONG', ...(m ? ['--model', m] : []), ...(EFFORT[agent] ? ['--effort', EFFORT[agent]] : []), '--cwd', cwd, '--timeout', '180', ...extra], { encoding: 'utf8', timeout: 240000 });
  return { out: (r.stdout || '').trim(), err: (r.stderr || '').trim(), code: r.status };
}

for (const agent of agents) {
  const homesBefore = tmpHomes();
  // 1. MCP, no model and no session option: the built-in defaults
  let cwd = newCwd();
  let before = snap(agent);
  let r;
  try { r = await viaMcp(agent, cwd, {}); } catch (e) { r = { error: e }; }
  const t = r.error ? String(r.error) : text(r);
  if (r.error || r.result?.isError) {
    log(agent, 'mcp default model + default session', SKIP_RE.test(t) ? 'SKIP' : 'FAIL', t);
    if (SKIP_RE.test(t)) continue;
  } else {
    log(agent, 'mcp default model answers PONG', /PONG/.test(t) ? 'PASS' : 'FAIL', t);
    const n = added(agent, before, cwd);
    log(agent, 'mcp default leaves no history', n.length === 0 ? 'PASS' : 'FAIL', n.join(', '));
    cleanup(agent, n);
  }
  // 2. CLI, cheap model, no session flag
  cwd = newCwd();
  before = snap(agent);
  const c = viaCli(agent, cwd);
  log(agent, 'cli answers PONG', /PONG/.test(c.out) ? 'PASS' : 'FAIL', c.out || c.err);
  const n2 = added(agent, before, cwd);
  log(agent, 'cli default leaves no history', n2.length === 0 ? 'PASS' : 'FAIL', n2.join(', '));
  cleanup(agent, n2);
  // 3. explicit new + continue
  if (STORES[agent].length) {
    cwd = newCwd();
    before = snap(agent);
    const n = viaCli(agent, cwd, ['--session', 'new', '--json']);
    let sid; try { sid = JSON.parse(n.out).sessionId; } catch {}
    const made = added(agent, before, cwd);
    log(agent, "session 'new' persists (detector sanity)", sid && made.length ? 'PASS' : 'FAIL', sid || n.err);
    if (sid) {
      const k = viaCli(agent, cwd, ['--session', 'continue', '--session-id', sid, '--json']);
      let sid2; try { sid2 = JSON.parse(k.out).sessionId; } catch {}
      log(agent, 'continue keeps same session', sid2 === sid ? 'PASS' : 'FAIL', sid2 || k.err);
    }
    cleanup(agent, added(agent, before, cwd), sid);
  }
  if (agent === 'agy') {
    const leaked = tmpHomes().filter((h) => !homesBefore.includes(h));
    log(agent, 'temp ab-agy-* homes removed', leaked.length === 0 ? 'PASS' : 'FAIL', leaked.join(', '));
  }
}
const fail = rows.filter((r) => r.status === 'FAIL').length;
console.log(`\n${rows.filter((r) => r.status === 'PASS').length} pass, ${fail} fail, ${rows.filter((r) => r.status === 'SKIP').length} skip`);
process.exit(fail ? 1 : 0);
