// plan / advisor modes can only narrow permissions and are always ephemeral.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOptions } from '../dist/index.js';

const v = (o) => validateOptions({ prompt: 'x', ...o });
test('advisor clamps full -> read-only, plan clamps full -> plan', () => {
  assert.equal(v({ mode: 'advisor', permissions: 'full' }).permissions, 'read-only');
  assert.equal(v({ mode: 'plan', permissions: 'full' }).permissions, 'plan');
  assert.equal(v({ mode: 'plan', permissions: 'edit' }).permissions, 'plan');
});
test('a mode never widens: read-only stays read-only under plan', () => {
  assert.equal(v({ mode: 'plan', permissions: 'read-only' }).permissions, 'read-only');
});
test('modes are ephemeral, add a role prompt, keep the caller prompt', () => {
  const o = v({ mode: 'advisor', systemPrompt: 'EXTRA', session: { mode: 'new' } });
  assert.equal(o.session.mode, 'ephemeral');
  assert.match(o.systemPrompt, /ROLE: advisor[\s\S]*EXTRA/);
  assert.throws(() => v({ mode: 'plan', session: { mode: 'continue' } }), { code: 'BAD_OPTION' });
  assert.throws(() => v({ mode: 'bogus' }), { code: 'BAD_OPTION' });
});
test('compaction validation', () => {
  assert.throws(() => v({ compaction: { windowTokens: 5 } }), { code: 'BAD_OPTION' });
  assert.throws(() => v({ compaction: { x: 1 } }), { code: 'BAD_OPTION' });
  assert.equal(v({ compaction: { auto: false } }).compaction.auto, false);
});
