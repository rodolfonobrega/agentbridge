// Shared runner for the JSON-lines CLI adapters (cursor, devin, gemini, grok).
// These four CLIs are driven the same way: validate options, optionally prefix
// the prompt for permission modes, spawn the binary, stream one JSON event per
// line, then classify the exit (TIMEOUT / ABORTED / NOT_LOGGED_IN / AGENT_FAILED).
// Everything that differs between them -- argv order, model list, auth regex,
// event field names -- is carried by the config below. The dispatch branch order
// mirrors the originals (text, tool when mapped, session, usage, error): the
// type-based branches are mutually exclusive, so only the truthy-`delta` text
// branch ever needs to come first, as it does in every original. Non-JSON lines
// fall through to plain text, and `for await (const line of p.lines)` stays
// inside the generator body so a consumer return/throw finalizes via spawnProc.

import { randomUUID } from 'node:crypto'
import { spawnProc, runCollect } from '../core/spawn.js'
import { AgentError } from '../core/errors.js'
import { ev, parseJsonLine } from '../core/events.js'
import { validateOptions, rejectCompaction, rejectDisallowedTools } from '../index.js'
import { AgentAdapter, AgentEvent, RunOptions, RunResult } from '../types/index.js'

const CLEANUP_MS = 15000
// Ids reach argv and file paths: letters, digits, _ and - only, never a leading dash.
const SESSION_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{7,}$/

export interface SessionContext {
  cwd: string | undefined
  env: NodeJS.ProcessEnv
}

/** Run the CLI's own delete command. `success` is for CLIs that exit 0 even when nothing was deleted. */
export async function deleteWithCli(cmd: string, args: string[], ctx: SessionContext, success?: RegExp): Promise<void> {
  const r = await runCollect(cmd, args, { cwd: ctx.cwd, env: ctx.env, timeoutMs: CLEANUP_MS, maxBuffer: 16 * 1024 })
  const output = `${r.stdout}\n${r.stderr}`.trim()
  if (r.exitCode !== 0 || (success && !success.test(output))) {
    throw new Error(output.slice(-500) || `${cmd} exited with code ${r.exitCode}`)
  }
}

export interface CliJsonLinesAdapterConfig {
  /** Registry name; also the AgentError `agent` extra and the display prefix in messages. */
  name: string
  /** Binary to spawn (resolved on PATH by spawnProc). */
  cmd: string
  /** Model list reported by models(). */
  models: string[]
  /** Result model when o.model is unset. */
  defaultModel: string
  /** Full argument list; `prompt` is the effective prompt (permission prefixes applied). */
  buildArgs(o: RunOptions, prompt: string, newSessionId?: string): string[]
  /** How an ephemeral run is removed from the CLI's history. Without it the run stays there. */
  ephemeral?: {
    /** The CLI accepts an id for the new session, so it is known even if the run dies before reporting one. */
    chooseId?: boolean
    remove(sessionId: string, ctx: SessionContext): Promise<void>
  }
  /** Matched against the failure blob (errMsg + stderr) when the exit is non-zero with no output. */
  authRe?: RegExp
  /** NOT_LOGGED_IN message; default `<Name> CLI is not authenticated: <blob>`. */
  authMessage?(blob: string): string
  /** Text-branch condition (first dispatch branch); default `j.type === 'text' || j.delta`. */
  textMatch?(j: any): boolean
  /** Text-branch delta source; default `j.delta || j.text || ''`. */
  textOf?(j: any): string
  /** Tool-branch mapping; a returned payload emits a tool event, null skips (cursor: types 'tool'/'tool_call'). */
  toolEvent?(j: any): { name: string; input: any } | null
  /** Usage event source fields; default `{ input: j.input, output: j.output, cost: j.cost }`. */
  usageOf?(j: any): { input: number; output: number; cost: any }
  usageMatch?(j: any): boolean
  /** Extract session ID from provider-specific event shapes. */
  sessionOf?(j: any): string | undefined
  /** Extract provider error messages from provider-specific event shapes. */
  errorOf?(j: any): string | undefined
  /** Identify provider events that indicate a failed run even with exit code zero. */
  fatalErrorMatch?(j: any): boolean
  /** Treat each output line as plain text instead of attempting JSONL decoding. */
  plainText?: boolean
  /** Reject `systemPrompt` instead of silently ignoring it. */
  unsupportedSystemPrompt?: boolean
  /** Images rejection message; default `Multimodal images are not supported by <Name> CLI adapter`. */
  imagesMessage?: string
}

export function cliJsonLinesAdapter(cfg: CliJsonLinesAdapterConfig): AgentAdapter {
  const Name = cfg.name[0].toUpperCase() + cfg.name.slice(1)
  return {
    name: cfg.name,
    async models(): Promise<string[]> {
      return [...cfg.models]
    },
    async *run(opts: any): AsyncGenerator<AgentEvent, RunResult, void> {
      const o = validateOptions(opts)
      rejectDisallowedTools(o, cfg.name)
      rejectCompaction(o, cfg.name);
      rejectDisallowedTools(o, cfg.name);
      if (o.session?.mode === 'continue' || o.session?.mode === 'fork') {
        throw new AgentError('BAD_OPTION', `${Name} adapter does not support session mode "${o.session.mode}"`, { agent: cfg.name })
      }
      if (o.offline) {
        throw new AgentError('BAD_OPTION', `Offline mode is not supported by ${Name} CLI adapter`, { agent: cfg.name })
      }
      // A role (mode plan/advisor) is carried in the prompt; a caller's own systemPrompt is refused.
      if (o.systemPrompt && cfg.unsupportedSystemPrompt && !o.mode) {
        throw new AgentError('BAD_OPTION', `${Name} CLI adapter does not support systemPrompt`, { agent: cfg.name })
      }
      if (o.images?.length) {
        throw new AgentError('BAD_OPTION', cfg.imagesMessage ?? `Multimodal images are not supported by ${Name} CLI adapter`, { agent: cfg.name })
      }

      const t0 = Date.now()
      let effectivePrompt = cfg.unsupportedSystemPrompt && o.systemPrompt ? `${o.systemPrompt}\n\n${o.prompt}` : o.prompt
      if (o.permissions === 'read-only') {
        effectivePrompt = `[READ-ONLY MODE: Do NOT edit files or run modifying commands]\n\n${effectivePrompt}`
      } else if (o.permissions === 'plan') {
        effectivePrompt = `[PLAN-ONLY MODE: Formulate a plan only; do NOT edit files]\n\n${effectivePrompt}`
      }
      const ephemeral = o.session?.mode === 'ephemeral'
      const chosenId = ephemeral && cfg.ephemeral?.chooseId ? randomUUID() : undefined
      const args = cfg.buildArgs(o, effectivePrompt, chosenId)

      const env: NodeJS.ProcessEnv = { ...process.env, ...(o.env || {}) }
      const p = spawnProc(cfg.cmd, args, {
        cwd: o.cwd,
        env,
        timeoutMs: o.timeoutMs,
        signal: o.signal,
        agent: cfg.name,
      })

      const textMatch = cfg.textMatch ?? ((j: any) => j.type === 'text' || j.delta)
      const textOf = cfg.textOf ?? ((j: any) => j.delta || j.text || '')
      const usageOf = cfg.usageOf ?? ((j: any) => ({ input: j.input || 0, output: j.output || 0, cost: j.cost ?? null }))

      let text = '', sessionId: string | undefined = chosenId
      let usage: any = { input: 0, output: 0, cost: null }
      let errMsg: string | undefined, fatalError: string | undefined
      let started = false // the CLI printed an event, so a session may exist

      let removal: Promise<string | undefined> | undefined
      /** Delete an ephemeral session once. Resolves to a warning if it may remain. */
      const remove = () =>
        (removal ??= (async () => {
          const eph = cfg.ephemeral
          if (!ephemeral || !eph) return undefined
          // Nothing to delete when the CLI never started a session.
          if (!sessionId) return undefined
          try {
            if (!SESSION_ID.test(sessionId)) throw new Error('unexpected session id')
            await eph.remove(sessionId, { cwd: o.cwd, env })
            return undefined
          } catch (e: any) {
            // A CLI that died before its first event (no login, bad flag) created nothing to warn about.
            if (!started) return undefined
            return `The ephemeral ${Name} session ${sessionId} may remain in its history: ${e?.message || e}`
          }
        })())

      try {
        for await (const line of p.lines) {
          if (cfg.plainText) {
            text += line + '\n'
            yield ev.text(line + '\n') as any
            continue
          }
          const j = parseJsonLine(line)
          if (j) {
            started = true
            yield ev.raw(j) as any
            const session = cfg.sessionOf?.(j)
            if (session && session !== sessionId) {
              sessionId = session
              if (!ephemeral) yield ev.session(session) as any
            }
            const error = cfg.errorOf?.(j) ?? (j.type === 'error' ? j.message : undefined)
            if (error) {
              errMsg = error || errMsg
              if (cfg.fatalErrorMatch?.(j)) fatalError = error
              yield ev.error(error) as any
            }
            if (textMatch(j)) {
              const delta = textOf(j)
              text += delta
              yield ev.text(delta) as any
            } else {
              const tool = cfg.toolEvent ? cfg.toolEvent(j) : null
              if (tool) {
                yield ev.tool(tool.name, tool.input) as any
              } else if (j.type === 'session') {
                sessionId = j.id
                if (!ephemeral) yield ev.session(j.id) as any
              } else if ((cfg.usageMatch?.(j) ?? j.type === 'usage')) {
                usage = usageOf(j)
                yield ev.usage(usage.input, usage.output) as any
              }
            }
          } else {
            text += line + '\n'
            yield ev.text(line + '\n') as any
          }
        }

        const r = await p.wait()
        if (r.timedOut) {
          throw new AgentError('TIMEOUT', `${Name} CLI timed out after ${o.timeoutMs}ms`, {
            agent: cfg.name,
            partial: text.trim(),
            timedOut: true,
          })
        }
        if (r.aborted) {
          throw new AgentError('ABORTED', `${Name} CLI execution was aborted`, {
            agent: cfg.name,
            partial: text.trim(),
          })
        }

        if (fatalError) {
          throw new AgentError('AGENT_FAILED', `${Name} reported failure: ${fatalError}`, {
            agent: cfg.name,
            exitCode: r.exitCode,
            stderr: r.stderr,
            partial: text.trim(),
          })
        }

        if (r.exitCode !== 0) {
          const blob = `${errMsg || ''}\n${r.stderr}`.trim()
          if (!text && cfg.authRe?.test(blob)) {
            throw new AgentError('NOT_LOGGED_IN', cfg.authMessage ? cfg.authMessage(blob) : `${Name} CLI is not authenticated: ${blob}`, { agent: cfg.name })
          }
          throw new AgentError('AGENT_FAILED', `${Name} exited with code ${r.exitCode}: ${blob}`, {
            agent: cfg.name,
            exitCode: r.exitCode,
            stderr: r.stderr,
            partial: text.trim(),
          })
        }

        const warning = await remove()
        if (warning) yield ev.error(warning) as any

        return {
          text: text.trim(),
          sessionId: ephemeral ? undefined : sessionId,
          usage,
          exitCode: r.exitCode,
          model: o.model || cfg.defaultModel,
          durationMs: Date.now() - t0,
          timedOut: false,
          ...(warning ? { warnings: [warning] } : {}),
        }
      } catch (e) {
        const warning = await remove()
        if (warning && e instanceof AgentError) e.message += `. ${warning}`
        throw e
      } finally {
        // Also covers a consumer that stops iterating early: the process must be gone first.
        p.kill()
        await p.wait().catch(() => {})
        await remove()
      }
    },
  }
}
