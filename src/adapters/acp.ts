// ACP (Agent Client Protocol) adapter: protocol version 1, newline-delimited JSON-RPC 2.0 over stdio.
// https://agentclientprotocol.com/protocol/v1/schema
//
// ACP has no "do not persist" switch on session/new, so an ephemeral run (the default) is
// "create, prompt, session/delete". An agent that does not advertise sessionCapabilities.delete
// cannot keep that promise, and an ephemeral run on it is refused before any session exists.
//
// The command comes from the adapter config or AGENTBRIDGE_ACP_COMMAND, e.g. "opencode acp"
// (or a JSON array when a path contains spaces).

import path from 'node:path';
import { spawnProc, resolveBinary } from '../core/spawn.js';
import { AgentError } from '../core/errors.js';
import { ev, parseJsonLine } from '../core/events.js';
import { VERSION } from '../core/version.js';
import { acpCommand } from '../core/config.js';
import { openCodeEnv } from '../core/cli-env.js';
import { validateOptions, rejectCompaction, rejectDisallowedTools } from '../index.js';
import { AgentAdapter, AgentEvent, RunOptions, RunResult } from '../types/index.js';

export interface AcpAdapterOptions {
  name?: string;
  command?: string;
  args?: string[];
}

const PROTOCOL_VERSION = 1;
const AUTH_REQUIRED = -32000;
const METHOD_NOT_FOUND = -32601;
/** How long cleanup waits for each answer (cancel/delete) and for the agent to exit. */
const CLEANUP_MS = 5000;
const EXIT_GRACE_MS = 1000;

const STOP = Symbol('stop');
const CLOSED = Symbol('closed');

class RpcError extends Error {
  constructor(readonly rpcCode: number | string, message: string) {
    super(message);
  }
}

/** A one-shot "stop waiting" signal: a time limit and/or an AbortSignal. */
function deadline(ms?: number, signal?: AbortSignal) {
  let wake: (() => void) | undefined;
  const d = {
    reason: undefined as 'timeout' | 'aborted' | undefined,
    onHit(fn?: () => void) {
      wake = fn;
    },
    clear() {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
  const hit = (reason: 'timeout' | 'aborted') => {
    d.reason ??= reason;
    wake?.();
  };
  const onAbort = () => hit('aborted');
  const timer = ms ? setTimeout(() => hit('timeout'), ms) : undefined;
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  return d;
}

type Deadline = ReturnType<typeof deadline>;

/** Which tool kinds each permission level lets the agent run when it asks. */
function allows(permissions: string | undefined, kind: string): boolean {
  if (permissions === 'full') return true;
  if (['read', 'search', 'think', 'fetch'].includes(kind)) return true;
  return permissions === 'edit' && ['edit', 'delete', 'move'].includes(kind);
}

/** Pick the agent's "once" option when it has one: never widen what it remembers without need. */
function chooseOption(options: any[], approve: boolean): string | undefined {
  const prefix = approve ? 'allow' : 'reject';
  const found = options.find((x) => x?.kind === `${prefix}_once`) ?? options.find((x) => String(x?.kind).startsWith(prefix));
  return found?.optionId;
}

export function makeAcpAdapter(config: AcpAdapterOptions = {}): AgentAdapter {
  const name = config.name || 'acp';

  return {
    name,
    async models(): Promise<string[]> {
      return ['default'];
    },
    async *run(opts: RunOptions): AsyncGenerator<AgentEvent, RunResult, void> {
      const o = validateOptions(opts);
      rejectDisallowedTools(o, name);
      rejectCompaction(o, name);
      const bad = (m: string) => new AgentError('BAD_OPTION', m, { agent: name });
      const mode = o.session?.mode;
      if (mode === 'continue' || mode === 'fork') throw bad(`ACP adapter does not support session mode "${mode}"`);
      if (o.offline) throw bad('Offline mode is not supported by the ACP adapter');
      const ephemeral = mode !== 'new';

      const t0 = Date.now();
      const env: NodeJS.ProcessEnv = openCodeEnv({ ...process.env, ...(o.env || {}) });
      const cwd = path.resolve(o.cwd || process.cwd());
      const [command, ...args] = config.command ? [config.command, ...(config.args || [])] : acpCommand(env) ?? ['acp-agent', ...(config.args || [])];
      const mcpServers = Object.entries(o.mcpServers || {}).map(([serverName, s]) => ({
        name: serverName,
        command: resolveBinary(s.command, env) ?? s.command,
        args: s.args || [],
        env: Object.entries(s.env || {}).map(([k, v]) => ({ name: k, value: String(v) })),
      }));

      // Timeout and abort are handled here, not by spawnProc: killing the process first would leave the session in history.
      const run = deadline(o.timeoutMs, o.signal);
      if (run.reason) {
        run.clear();
        throw new AgentError('ABORTED', 'ACP process execution was aborted', { agent: name });
      }
      let p: ReturnType<typeof spawnProc>;
      try {
        p = spawnProc(command, args, { cwd, env, keepStdinOpen: true, agent: name });
      } catch (e) {
        run.clear();
        throw e;
      }

      const lines = p.lines[Symbol.asyncIterator]();
      let pending: Promise<IteratorResult<string>> | null = null;
      const read = (d: Deadline) =>
        new Promise<string | typeof STOP | typeof CLOSED>((resolve, reject) => {
          if (d.reason) return resolve(STOP);
          let settled = false;
          d.onHit(() => {
            settled = true;
            resolve(STOP);
          });
          if (!pending) {
            pending = lines.next();
            pending.catch(() => {});
          }
          pending.then(
            (r) => {
              if (settled) return; // the next read takes this line
              settled = true;
              pending = null;
              resolve(r.done ? CLOSED : r.value);
            },
            (e) => {
              if (!settled) reject(e);
            }
          );
        });

      let reqId = 0;
      const write = (message: Record<string, unknown>) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
      const send = (method: string, params: unknown) => {
        write({ id: ++reqId, method, params });
        return reqId;
      };

      let text = '';
      let sessionId: string | undefined;
      const answered = new Set<number>();
      let newSessionReq: number | undefined;
      let promptReq: number | undefined;
      let cost: number | null = null;
      const toolKinds = new Map<string, string>();

      // Requests and notifications coming from the agent.
      function* incoming(j: any): Generator<AgentEvent> {
        const params = j.params || {};
        if (j.id != null) {
          if (j.method !== 'session/request_permission') {
            write({ id: j.id, error: { code: METHOD_NOT_FOUND, message: `Method not supported by this client: ${j.method}` } });
            return;
          }
          const call = params.toolCall || {};
          const kind = call.kind || toolKinds.get(call.toolCallId) || 'other';
          const approve = allows(o.permissions, kind);
          const optionId = chooseOption(params.options || [], approve);
          write({ id: j.id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
          yield ev.tool('acp:approval', params, { approved: approve && !!optionId }) as AgentEvent;
          return;
        }
        if (j.method !== 'session/update') return;
        const u = params.update || {};
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
          text += u.content.text;
          yield ev.text(u.content.text) as AgentEvent;
        } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') {
          yield ev.thinking(u.content.text) as AgentEvent;
        } else if (u.sessionUpdate === 'tool_call') {
          if (u.kind) toolKinds.set(u.toolCallId, u.kind);
          yield ev.tool(u.name || u.title || u.kind || 'tool', u.rawInput) as AgentEvent;
        } else if (u.sessionUpdate === 'tool_call_update') {
          if (u.kind) toolKinds.set(u.toolCallId, u.kind);
        } else if (u.sessionUpdate === 'usage_update' && u.cost?.currency === 'USD') {
          cost = u.cost.amount;
        }
      }

      async function* answer(id: number): AsyncGenerator<AgentEvent, any, void> {
        for (;;) {
          const line = await read(run);
          if (line === STOP || line === CLOSED) throw line;
          const j = parseJsonLine(line);
          if (!j) continue;
          yield ev.raw(j) as AgentEvent;
          if (typeof j.method === 'string') yield* incoming(j);
          else if (j.id === id) {
            answered.add(id);
            if (j.error !== undefined) throw new RpcError(j.error?.code ?? 'unknown', j.error?.message || JSON.stringify(j.error));
            return j.result ?? {};
          }
        }
      }

      /** Wait for one answer during cleanup, when events can no longer be delivered. */
      const settle = async (id: number): Promise<any> => {
        const d = deadline(CLEANUP_MS);
        try {
          for (;;) {
            const line = await read(d);
            if (line === STOP || line === CLOSED) return null;
            const j = parseJsonLine(line);
            if (!j) continue;
            if (typeof j.method === 'string') {
              if (j.id != null) write({ id: j.id, result: { outcome: { outcome: 'cancelled' } } });
            } else if (j.id === id) return j;
          }
        } finally {
          d.clear();
        }
      };

      let disposed: Promise<string | undefined> | undefined;
      /** Cancel a running turn and, for ephemeral runs, delete the session. Resolves to a warning if it may remain. */
      const dispose = () =>
        (disposed ??= (async () => {
          try {
            if (promptReq !== undefined && !answered.has(promptReq)) {
              write({ method: 'session/cancel', params: { sessionId } });
              await settle(promptReq);
            }
            if (!ephemeral) return undefined;
            // Interrupted while session/new was in flight: its answer still names the session to delete.
            if (!sessionId && newSessionReq !== undefined && !answered.has(newSessionReq)) sessionId = (await settle(newSessionReq))?.result?.sessionId;
            if (!sessionId) return undefined;
            const reply = await settle(send('session/delete', { sessionId }));
            if (reply && reply.error === undefined) return undefined;
            return `The ephemeral ACP session ${sessionId} may remain in the agent history: ${reply?.error?.message || 'session/delete got no answer'}`;
          } catch (e: any) {
            return `The ephemeral ACP session ${sessionId ?? ''} may remain in the agent history: ${e?.message || e}`;
          }
        })());

      let stopped: Promise<{ exitCode: number | null; stderr: string }> | undefined;
      const shutdown = () =>
        (stopped ??= (async () => {
          p.stdin.end();
          const timer = setTimeout(p.kill, EXIT_GRACE_MS);
          try {
            return await p.wait();
          } catch {
            return { exitCode: null, stderr: '' };
          } finally {
            clearTimeout(timer);
          }
        })());

      try {
        const init = yield* answer(
          send('initialize', {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: 'agentbridge', version: VERSION },
          })
        );
        if (init.protocolVersion !== PROTOCOL_VERSION) {
          throw new AgentError('AGENT_FAILED', `ACP agent speaks protocol version ${init.protocolVersion}; only ${PROTOCOL_VERSION} is supported`, { agent: name });
        }
        const capabilities = init.agentCapabilities || {};
        if (ephemeral && !capabilities.sessionCapabilities?.delete) {
          throw bad('This ACP agent cannot delete sessions, so an ephemeral run would stay in its history. Use session mode "new" to accept that.');
        }
        if (o.images?.length && !capabilities.promptCapabilities?.image) throw bad('This ACP agent does not accept images');

        newSessionReq = send('session/new', { cwd, mcpServers });
        const session = yield* answer(newSessionReq);
        sessionId = session.sessionId;
        if (!sessionId) throw new AgentError('AGENT_FAILED', 'ACP agent returned no sessionId', { agent: name });
        if (!ephemeral) yield ev.session(sessionId) as AgentEvent;

        if (o.model && o.model !== 'default') {
          const option = (session.configOptions || []).find((c: any) => c.category === 'model' && c.type === 'select');
          const choices = (option?.options || []).flatMap((c: any) => c.options ?? [c]);
          const choice = choices.find((c: any) => c.value === o.model || c.name === o.model);
          if (!choice) throw bad(`This ACP agent does not offer model "${o.model}"`);
          yield* answer(send('session/set_config_option', { sessionId, configId: option.id, value: choice.value }));
        }

        // ACP v1 has no portable system prompt or read-only switch: both travel in the prompt.
        const guard =
          o.permissions === 'read-only'
            ? '[READ-ONLY MODE: Do NOT edit files or run modifying commands]'
            : o.permissions === 'plan'
              ? '[PLAN-ONLY MODE: Formulate a plan only; do NOT edit files]'
              : '';
        const prompt: any[] = [{ type: 'text', text: [o.systemPrompt, guard, o.prompt].filter(Boolean).join('\n\n') }];
        for (const image of o.images || []) prompt.push({ type: 'image', mimeType: image.mediaType, data: image.data });

        promptReq = send('session/prompt', { sessionId, prompt });
        const result = yield* answer(promptReq);
        promptReq = undefined;

        const warning = await dispose();
        if (warning) yield ev.error(warning) as AgentEvent;
        const usage: any = { input: result.usage?.inputTokens || 0, output: result.usage?.outputTokens || 0, cost };
        yield ev.usage(usage.input, usage.output) as AgentEvent;
        const exit = await shutdown();

        return {
          text,
          sessionId: ephemeral ? undefined : sessionId,
          usage,
          stopReason: result.stopReason,
          exitCode: exit.exitCode,
          model: o.model || 'default',
          durationMs: Date.now() - t0,
          timedOut: false,
          ...(warning ? { warnings: [warning] } : {}),
        };
      } catch (e) {
        const warning = await dispose();
        const exit = await shutdown();
        const note = warning ? `. ${warning}` : '';
        const partial = text.trim() || undefined;
        const stderr = String(exit.stderr || '').trim();
        const extra = { agent: name, partial, stderr };
        if (e === STOP) {
          if (run.reason === 'timeout') throw new AgentError('TIMEOUT', `ACP process timed out after ${o.timeoutMs}ms${note}`, { ...extra, timedOut: true });
          throw new AgentError('ABORTED', `ACP process execution was aborted${note}`, extra);
        }
        if (e === CLOSED) {
          throw new AgentError('AGENT_FAILED', `ACP process exited with code ${exit.exitCode}${stderr ? `: ${stderr}` : ''}${note}`, { ...extra, exitCode: exit.exitCode });
        }
        if (e instanceof RpcError) {
          const code = e.rpcCode === AUTH_REQUIRED ? 'NOT_LOGGED_IN' : 'AGENT_FAILED';
          throw new AgentError(code, `ACP agent error ${e.rpcCode}: ${e.message}${stderr ? `. stderr: ${stderr}` : ''}${note}`, extra);
        }
        if (e instanceof AgentError && warning) e.message += note;
        throw e;
      } finally {
        // Also covers a consumer that stops iterating early.
        await dispose();
        await shutdown();
        run.clear();
      }
    },
  };
}

const defaultAcpAdapter: AgentAdapter = makeAcpAdapter();
export default defaultAcpAdapter;
