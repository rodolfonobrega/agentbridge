// `ab update`: one explicit command that moves the package AND every AgentBridge-owned copy (skills, Claude subagent
// roster files) to the same version, so a host agent never runs a skill written for a different AgentBridge.
// AgentBridge never does this on its own (README promise): it only happens when the user runs this command.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { projectSkillDirs } from '../core/shared-resources.js';
import { loadEndpoints } from '../adapters/endpoint.js';
import { VERSION } from '../core/version.js';
import { agentFile } from './install.js';

const PKG = '@rodolfonobrega/agentbridge';
export const BUNDLED_SKILL = fileURLToPath(new URL('../../skills/agentbridge-delegate/SKILL.md', import.meta.url));
const VERSION_MARK = /<!--\s*agentbridge-version:\s*([0-9A-Za-z.+-]+)\s*-->/;

export const skillVersion = (text: string): string | null => VERSION_MARK.exec(text)?.[1] ?? null;

export function skillRootDirs(cwd: string, home = homedir()): string[] {
  return [
    path.join(home, '.agents', 'skills'),
    path.join(home, '.claude', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.pi', 'agent', 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    ...projectSkillDirs(cwd),
  ];
}

/** Installed copies of agentbridge-delegate/SKILL.md that exist on disk. */
export function findSkillCopies(cwd: string, home = homedir()): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of skillRootDirs(cwd, home)) {
    const f = path.join(root, 'agentbridge-delegate', 'SKILL.md');
    const key = path.resolve(f).toLowerCase();
    if (!seen.has(key) && existsSync(f)) {
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/** Claude Code subagent files written by `ab install claude` (<name>-agent.md that call mcp__agentbridge__ask_<name>). */
export function findRosterFiles(cwd: string, home = homedir(), env: NodeJS.ProcessEnv = process.env): { file: string; name: string }[] {
  const dirs = [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'agents'), path.join(cwd, '.claude', 'agents')];
  const out: { file: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const d of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      continue;
    }
    for (const f of names) {
      const m = /^(.+)-agent\.md$/.exec(f);
      if (!m) continue;
      const file = path.join(d, f);
      const key = path.resolve(file).toLowerCase();
      if (seen.has(key)) continue;
      try {
        if (readFileSync(file, 'utf8').includes(`mcp__agentbridge__ask_${m[1]}`)) {
          seen.add(key);
          out.push({ file, name: m[1] });
        }
      } catch {
        /* unreadable: leave alone */
      }
    }
  }
  return out;
}

export interface RefreshItem {
  file: string;
  kind: 'skill' | 'roster';
  status: 'updated' | 'current' | 'would-update';
  from?: string | null;
}

/** Rewrite only files AgentBridge installed, and only when they differ from what this version ships. */
export function refreshInstalled(opts: { cwd?: string; home?: string; dryRun?: boolean } = {}): RefreshItem[] {
  const cwd = opts.cwd || process.cwd();
  const home = opts.home || homedir();
  const items: RefreshItem[] = [];
  const bundled = readFileSync(BUNDLED_SKILL);
  for (const f of findSkillCopies(cwd, home)) {
    const cur = readFileSync(f);
    if (cur.equals(bundled)) items.push({ file: f, kind: 'skill', status: 'current' });
    else {
      if (!opts.dryRun) {
        writeFileSync(`${f}.bak`, cur); // keep what was there (it may have been customized)
        writeFileSync(f, bundled);
      }
      items.push({ file: f, kind: 'skill', status: opts.dryRun ? 'would-update' : 'updated', from: skillVersion(cur.toString('utf8')) });
    }
  }
  const eps = loadEndpoints();
  for (const { file, name } of findRosterFiles(cwd, home)) {
    const want = agentFile(name, eps[name]);
    if (readFileSync(file, 'utf8') === want) items.push({ file, kind: 'roster', status: 'current' });
    else {
      if (!opts.dryRun) {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(`${file}.bak`, readFileSync(file));
        writeFileSync(file, want);
      }
      items.push({ file, kind: 'roster', status: opts.dryRun ? 'would-update' : 'updated' });
    }
  }
  return items;
}

const npm = 'npm';
// Arguments are constants plus a version string read from npm itself; on Windows npm is a .cmd shim, which needs a shell.
const sh = (args: string[], timeout = 120_000) =>
  process.platform === 'win32'
    ? spawnSync(`npm ${args.map((a) => (/^[\w@./:^-]+$/.test(a) ? a : JSON.stringify(a))).join(' ')}`, { encoding: 'utf8', timeout, shell: true })
    : spawnSync(npm, args, { encoding: 'utf8', timeout });

const newer = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

export const UPDATE_USAGE = 'usage: ab update [--check] [--no-package] [--dry-run]';

export async function cmdUpdate(flags: Record<string, any>, out: (s: string) => void): Promise<number> {
  const check = !!flags.check;
  const dryRun = check || !!flags['dry-run'];
  const cwd = process.cwd();
  out(`AgentBridge ${VERSION}`);

  if (!flags['no-package']) {
    const latest = sh(['view', PKG, 'version'], 30_000);
    const latestV = latest.status === 0 ? latest.stdout.trim() : '';
    if (!latestV) out('could not reach the npm registry; skipping the package update (refreshing installed copies of this version)');
    else if (!newer(latestV, VERSION)) out(`package is up to date (latest ${latestV})`);
    else if (dryRun) out(`update available: ${VERSION} -> ${latestV} (run \`ab update\`)`);
    else {
      const root = sh(['root', '-g'], 30_000).stdout.trim();
      const here = fileURLToPath(import.meta.url);
      const globalMain = root ? path.join(root, PKG, 'dist', 'cli', 'main.js') : '';
      if (!root || !path.resolve(here).toLowerCase().startsWith(path.resolve(root).toLowerCase())) {
        out(`this copy is not a global npm install (npx or source checkout); update it yourself, then run \`ab update --no-package\`. Latest: ${latestV}`);
      } else {
        out(`updating ${VERSION} -> ${latestV} ...`);
        const r = sh(['install', '-g', `${PKG}@${latestV}`], 300_000);
        if (r.status !== 0) {
          out(`npm install failed:\n${(r.stderr || r.stdout || '').trim().slice(-800)}`);
          return 1;
        }
        // Refresh with the NEW code: this process still has the old bundled skill in memory/disk paths.
        const re = spawnSync(process.execPath, [globalMain, 'update', '--no-package'], { stdio: 'inherit' });
        return re.status ?? 1;
      }
    }
  }

  const items = refreshInstalled({ cwd, dryRun });
  if (!items.length) out('no installed AgentBridge skill or subagent files found (run `ab setup` to install them)');
  for (const i of items)
    out(`  ${i.status.padEnd(12)} ${i.kind.padEnd(6)} ${i.file}${i.from ? ` (was ${i.from})` : ''}`);
  const changed = items.filter((i) => i.status !== 'current').length;
  out(changed ? (dryRun ? `${changed} file(s) would be updated` : `${changed} file(s) updated (previous contents kept next to each as *.bak). Restart your agents so they reload the skill.`) : 'everything is on this version');
  return check && changed ? 1 : 0;
}
