// Unit tests (no real agent runs): session default, agy model aliases, ab update refresh, skill/version sync.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultSessionMode } from '../dist/core/config.js';
import { resolveModel } from '../dist/adapters/agy.js';
import { refreshInstalled, skillVersion, BUNDLED_SKILL, findSkillCopies } from '../dist/cli/update.js';
import { VERSION } from '../dist/core/version.js';

test('sessions default to ephemeral; AGENTBRIDGE_DEFAULT_SESSION=new opts back in; junk is rejected', () => {
  assert.equal(defaultSessionMode({}), 'ephemeral');
  assert.equal(defaultSessionMode({ AGENTBRIDGE_DEFAULT_SESSION: 'new' }), 'new');
  assert.equal(defaultSessionMode({ AGENTBRIDGE_DEFAULT_SESSION: 'EPHEMERAL' }), 'ephemeral');
  assert.throws(() => defaultSessionMode({ AGENTBRIDGE_DEFAULT_SESSION: 'forever' }), /ephemeral/);
});

test('agy short model names expand; real ids and unknown names pass through', () => {
  assert.equal(resolveModel('hydrogen'), 'gemini-4-hydrogen');
  assert.equal(resolveModel('Hydrogen-medium'), 'gemini-4-hydrogen-medium');
  assert.equal(resolveModel('neon-xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(resolveModel('gemini-4-carbon-low'), 'gemini-4-carbon-low');
  assert.equal(resolveModel('claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(resolveModel('gemini-pro-orchestrator-neon'), 'gemini-pro-orchestrator-neon');
  assert.equal(resolveModel(undefined), undefined);
});

test('the bundled skill carries the same version marker as the package', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(skillVersion(readFileSync(BUNDLED_SKILL, 'utf8')), pkg.version);
});

test('ab update refresh rewrites only stale AgentBridge copies and leaves unrelated files alone', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'ab-upd-'));
  const cwd = mkdtempSync(path.join(tmpdir(), 'ab-upd-cwd-'));
  const skill = path.join(home, '.agents', 'skills', 'agentbridge-delegate', 'SKILL.md');
  mkdirSync(path.dirname(skill), { recursive: true });
  writeFileSync(skill, '---\nname: agentbridge-delegate\n---\n<!-- agentbridge-version: 0.0.1 -->\nold');
  const agentsDir = path.join(home, '.claude', 'agents');
  mkdirSync(agentsDir, { recursive: true });
  writeFileSync(path.join(agentsDir, 'codex-agent.md'), 'old relay using mcp__agentbridge__ask_codex');
  writeFileSync(path.join(agentsDir, 'mine-agent.md'), 'my own agent, nothing to do with the bridge');

  assert.deepEqual(findSkillCopies(cwd, home), [skill]);
  const dry = refreshInstalled({ cwd, home, dryRun: true });
  assert.ok(dry.every((i) => i.status === 'would-update'));
  assert.match(readFileSync(skill, 'utf8'), /old$/, 'dry run must not write');

  const done = refreshInstalled({ cwd, home });
  assert.equal(done.filter((i) => i.status === 'updated').length, 2);
  assert.equal(done.find((i) => i.kind === 'skill').from, '0.0.1');
  assert.equal(skillVersion(readFileSync(skill, 'utf8')), VERSION);
  assert.match(readFileSync(skill + '.bak', 'utf8'), /old$/, 'previous skill is kept as .bak');
  assert.match(readFileSync(path.join(agentsDir, 'codex-agent.md'), 'utf8'), /^---\nname: codex-agent/);
  assert.equal(readFileSync(path.join(agentsDir, 'mine-agent.md'), 'utf8'), 'my own agent, nothing to do with the bridge');

  assert.ok(refreshInstalled({ cwd, home }).every((i) => i.status === 'current'), 'second run is a no-op');
});

test('library default is ephemeral; explicit session wins; env opt-out', async () => {
  const { validateOptions } = await import('../dist/index.js');
  assert.equal(validateOptions({ prompt: 'x' }).session.mode, 'ephemeral');
  assert.equal(validateOptions({ prompt: 'x', session: { mode: 'new' } }).session.mode, 'new');
});

test('disallowedTools: validated, merged into agy deny rules, refused for codex', async () => {
  const { validateOptions, rejectDisallowedTools } = await import('../dist/index.js');
  const { settingsFor } = await import('../dist/adapters/agy.js');
  assert.throws(() => validateOptions({ prompt: 'x', disallowedTools: ['a,b'] }), /disallowedTools/);
  assert.throws(() => validateOptions({ prompt: 'x', disallowedTools: 'Bash' }), /disallowedTools/);
  const deny = settingsFor('full', [], false, ['command', 'write_file(a/)']).permissions.deny;
  assert.deepEqual(deny, ['command(*)', 'write_file(a/)']);
  assert.throws(() => rejectDisallowedTools({ disallowedTools: ['bash'] }, 'codex'), /not supported for codex/);
  assert.doesNotThrow(() => rejectDisallowedTools({}, 'codex'));
});
