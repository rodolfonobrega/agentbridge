// Regression: a delegate must never be able to widen its permissions through the nested bridge it is handed.
// Found live: a read-only claude delegate called mcp__agentbridge__ask_claude with permissions "edit" and wrote a file, because the
// nested bridge inherited AGENTBRIDGE_PERMS_CEILING=full from the process env (config reads CEILING before PERMS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpConfigFor } from '../dist/bridge/attach.js';
import { prepare } from '../dist/bridge/mcp.js';

test('nested bridge env pins the ceiling to the caller permissions, for every level', () => {
  for (const permissions of ['read-only', 'plan', 'edit', 'full']) {
    const cfg = mcpConfigFor('claude', { permissions, depth: 1 });
    assert.equal(cfg.agentbridge.env.AGENTBRIDGE_PERMS, permissions);
    assert.equal(cfg.agentbridge.env.AGENTBRIDGE_PERMS_CEILING, permissions);
  }
});

test('ask_* hands the child a ceiling equal to the effective permissions (not the operator ceiling)', () => {
  const env = { AGENTBRIDGE_PERMS: 'full', AGENTBRIDGE_PERMS_CEILING: 'full' };
  const { opts, perms } = prepare('claude', { prompt: 'x', permissions: 'read-only' }, env);
  assert.equal(perms, 'read-only');
  assert.equal(opts.env.AGENTBRIDGE_PERMS_CEILING, 'read-only');
});
