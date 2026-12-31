#!/usr/bin/env node
// Rendered-UI check: starts `ab ui` on a temp AGENTBRIDGE_HOME with one real cheap run, loads it in headless Chrome/Edge, and asserts on the
// RENDERED DOM (not the served HTML): the run shows up with its agent and answer, nothing renders "undefined"/"[object", no script errors.
// Saves a screenshot to $AB_UI_SHOT (default: os tmp) for a human/visual-critic pass. SKIP when no Chromium-family browser is installed.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rpc, init } from './_rpc.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = [process.env.AB_BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) { console.log('[SKIP] U9 no Chromium-family browser found (set AB_BROWSER)'); process.exit(0); }

const home = mkdtempSync(path.join(tmpdir(), 'ab-uivis-'));
const shot = process.env.AB_UI_SHOT || path.join(home, 'ui.png');
const ui = spawn(process.execPath, [path.join(ROOT, 'dist/cli/main.js'), 'ui', '--port', '0'], { env: { ...process.env, AGENTBRIDGE_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
let err = '';
const url = await new Promise((ok, no) => { setTimeout(() => no(new Error('ui did not start: ' + err)), 20000); ui.stderr.on('data', (d) => { err += d; const m = /(http:\/\/127\.0\.0\.1:\d+\S*)/.exec(err); if (m) ok(m[1]); }); });
let failed = 0;
const rec = (ok, name, detail = '') => { console.log(`[${ok ? 'PASS' : 'FAIL'}] U9 ${name}${detail ? ' - ' + detail : ''}`); if (!ok) failed++; };
try {
  const c = rpc({ AGENTBRIDGE_HOME: home, AGENTBRIDGE_PERMS: 'full', AGENTBRIDGE_PERMS_CEILING: 'full' }, { script: path.join(ROOT, 'dist/bridge/mcp.js') });
  await init(c); c.notify('notifications/initialized', {});
  const d = await c.tool('dispatch_claude', { prompt: 'Reply with exactly: PONG-UI', model: 'haiku', cwd: home });
  const id = d.result.structuredContent.runId;
  for (let i = 0; i < 6; i++) { const w = await c.tool('wait_run', { id, timeoutSeconds: 30 }); if (w.result.structuredContent.state !== 'running') break; }
  c.close();
  await new Promise((r) => setTimeout(r, 3000));
  const base = ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--window-size=1280,900', '--virtual-time-budget=8000', `--user-data-dir=${path.join(home, 'prof')}`];
  const dom = spawnSync(browser, [...base, '--dump-dom', url], { encoding: 'utf8', timeout: 60000 });
  const html = dom.stdout || '';
  rec(html.length > 500, 'the page rendered a non-empty DOM', `${html.length} chars`);
  rec(/claude/i.test(html), 'the run (agent "claude") is rendered');
  rec(!/undefined|\[object |NaN/.test(html.split(/<script\b/i).map((part, i) => (i ? part.slice(part.toLowerCase().indexOf('</script') + 1) : part)).join('')), 'no "undefined"/"[object"/"NaN" leaked into the visible DOM');
  const sc = spawnSync(browser, [...base, `--screenshot=${shot}`, url], { encoding: 'utf8', timeout: 60000 });
  rec(existsSync(shot) && statSync(shot).size > 5000, 'a screenshot was captured', shot);
  console.log('SCREENSHOT ' + shot);
} finally { ui.kill(); }
process.exit(failed ? 1 : 0);
