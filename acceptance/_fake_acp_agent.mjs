// Fake ACP v1 agent for tests. No model, no quota.
// argv[2]: state directory. It gets history.json (sessions a "resume" list would show) and log.jsonl (messages received).
// FAKE_ACP: comma-separated behaviours: nodelete, deletefails, hang, auth, permission=<kind>, crash, rpcerror.
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.argv[2];
const flags = (process.env.FAKE_ACP || '').split(',').filter(Boolean);
const has = (f) => flags.includes(f);
const historyFile = path.join(dir, 'history.json');
const history = () => (existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, 'utf8')) : []);
const save = (h) => writeFileSync(historyFile, JSON.stringify(h));

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const reply = (id, result) => send({ id, result });
const fail = (id, code, message) => send({ id, error: { code, message } });
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const chunk = (sessionId, text) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

let promptId;
let permission;

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  appendFileSync(path.join(dir, 'log.jsonl'), line + '\n');
  const { id, method, params } = m;

  if (!method) {
    // Answer to our permission request: report which option the client picked.
    if (id === 'perm') {
      chunk(permission, `picked:${m.result.outcome.optionId ?? m.result.outcome.outcome}`);
      reply(promptId, { stopReason: 'end_turn' });
    }
    return;
  }
  if (method === 'initialize') {
    if (params.protocolVersion !== 1) return fail(id, -32602, 'protocolVersion must be the integer 1');
    return reply(id, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: has('nodelete') ? {} : { delete: {} } },
    });
  }
  if (method === 'session/new') {
    if (has('auth')) return fail(id, -32000, 'Authentication required');
    if (!path.isAbsolute(params.cwd) || !Array.isArray(params.mcpServers)) return fail(id, -32602, 'bad session/new');
    const sessionId = `s${history().length + 1}`;
    save([...history(), sessionId]);
    return reply(id, {
      sessionId,
      configOptions: [{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }],
    });
  }
  if (method === 'session/set_config_option') return reply(id, { configOptions: [] });
  if (method === 'session/prompt') {
    if (!params.sessionId || !Array.isArray(params.prompt)) return fail(id, -32602, 'bad session/prompt');
    promptId = id;
    if (has('crash')) process.exit(3);
    if (has('rpcerror')) return fail(id, -32603, 'model exploded');
    chunk(params.sessionId, has('hang') ? 'partial' : 'hello ');
    if (has('hang')) return;
    const kind = flags.find((f) => f.startsWith('permission='))?.split('=')[1];
    if (kind) {
      permission = params.sessionId;
      return send({
        id: 'perm',
        method: 'session/request_permission',
        params: {
          sessionId: params.sessionId,
          toolCall: { toolCallId: 't1', kind },
          options: [
            { optionId: 'always', name: 'Always', kind: 'allow_always' },
            { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
            { optionId: 'no', name: 'No', kind: 'reject_once' },
          ],
        },
      });
    }
    update(params.sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
    update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read file', kind: 'read', rawInput: { path: 'a' } });
    chunk(params.sessionId, 'world');
    return reply(id, { stopReason: 'end_turn' });
  }
  if (method === 'session/cancel') return reply(promptId, { stopReason: 'cancelled' });
  if (method === 'session/delete') {
    if (has('deletefails')) return fail(id, -32603, 'disk full');
    save(history().filter((s) => s !== params.sessionId));
    return reply(id, {});
  }
  if (id != null) fail(id, -32601, 'Method not found');
});
