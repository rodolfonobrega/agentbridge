# README_AI.md — The AI Agent Guide for AgentBridge

> Target audience: AI agents (Claude Code, OpenAI Codex, Antigravity, OpenCode, Pi, Cursor, Devin) and autonomous frameworks like GEPA that run in or against this codebase. This is how to use the CLI and MCP tools, how to delegate work to subagents, and which mistakes to avoid.

---

## 1. Core Philosophy: "O Agent Pode Tudo" (Full Freedom by Default)

Permissions default to `read-only`. That is the rule in this doc:

- `permissions` defaults to `read-only`. AgentBridge requests the provider's read-only controls where available. Enforcement differs by harness; for some generic CLI adapters, read-only/plan restrictions are prompt guidance or native defaults, not a guaranteed OS-level filesystem or process sandbox. Check the harness validation notes before relying on a boundary.
- Request `permissions: "edit"` or `"full"` explicitly when a task needs it, or configure a persistent default via `AGENTBRIDGE_DEFAULT_PERMS` (the installer's `--default-permissions`). The ceiling (`AGENTBRIDGE_PERMS` / `AGENTBRIDGE_PERMS_CEILING`, default `full`) is the limit no request can exceed.
- For risky refactors, take a git checkpoint first (`ab checkpoint`) or run in a worktree (`--worktree`). Both let you roll back.

---

## 2. What AgentBridge Is & What It Does

AgentBridge connects every coding agent and LLM installed on the machine. One CLI, one MCP bridge, one proxy, one set of git checkpoints cover the lot:

```
                      ┌────────────────────────────────────────┐
                      │   Orchestrator Agent (You) / Scripts   │
                      └───────────────────┬────────────────────┘
                                          │
                      ┌───────────────────▼────────────────────┐
                      │              agentbridge               │
                      │  CLI · MCP Bridge · Compat Proxy · Git │
                      └─┬─────────┬─────────┬────────┬────────┬┘
                        │         │         │        │        │
                     Claude     Codex    OpenCode   pi     Ollama /
                      Code      (OAI)               (Dev)  Endpoints
```

### Key capabilities:
1. No API keys. AgentBridge drives the locally installed agent CLIs (`claude`, `codex`, `opencode`, `agy`, `pi`) with the user's existing logins.
2. Agent-to-agent delegation through the MCP bridge. Any agent can run any other as a subagent (`ask_codex`, `ask_claude`, `ask_pi`, `ask_cursor`, `ask_ollama`, etc.).
3. OpenAI and Anthropic compatible proxy (`ab serve`). Local subscriptions are exposed as an HTTP API on `http://127.0.0.1:8787/v1` for apps and frameworks that speak those APIs.
4. Fallbacks. Rate limits and quota lockouts (`RATE_LIMITED`) hand the task to the next agent in the chain.
5. Git checkpoints. Snapshots live in hidden git refs (`refs/agentbridge/checkpoints/...`) and roll back in about a second.

---

## 3. Quick Reference for Agents

### CLI Commands You Can Run

| Command | What it does | When to run it |
|---|---|---|
| `ab doctor` | Probes every built-in agent CLI and configured endpoint; missing ones are `[skip]` (optional), exit 1 only on real problems or if nothing is usable | First diagnostic step if a delegation fails |
| `ab doctor --live` | Probes CLIs and performs a real live test ping on each | Verify that tokens and accounts are currently working |
| `ab ask <agent> "<prompt>"` | Executes a synchronous run on `<agent>` and prints the output | Quick second opinion or targeted subtask |
| `ab run <agent> "<prompt>" --stream` | Runs `<agent>` streaming live tokens and tool events | Interactive or detailed executions |
| `ab run claude "<prompt>" --min-remaining-percent 20 --fallback codex,pi` | Routes through the ordered chain using measured quota | Avoid starting on a provider below the threshold |
| `ab run claude "<prompt>" --min-remaining-percent 30 --fallback 'codex@15,ollama:qwen2.5-coder:14b'` | Gives Codex its own 15% threshold; leaves Ollama unmetered | Route-specific quota rules |
| `ab run codex "<prompt>" --permissions full --yolo` | Requests Codex's native bypass mode | Explicit full permissions; permission ceiling still applies |
| `ab run claude "<prompt>" --permissions full --dangerously-skip-permissions` | Explicitly adds Claude's literal bypass flag | Only when that extra bypass is intended; rejected up front when running as root (`BAD_OPTION`) |
| `ab race "<prompt>" <agent1> <agent2>` | First agent with an accepted answer wins, cancels others | Hedging fast models against complex prompts |
| `ab fanout "<prompt>" <agent1> <agent2>` | Runs prompt across multiple agents and collects all answers | Code reviews, contrasting architecture plans |
| `ab fix <agent> "<test-cmd>"` | Autonomous TDD auto-repair loop with rollback on failure | Self-healing broken code or tests automatically |
| `ab review <coder> <reviewer> "<task>"` | Two-agent implementer/reviewer loop with git diff inspection | High-assurance code generation with peer critique |
| `ab ensemble "<task>" <a1> <a2>...` | Parallel multi-agent execution with plurality voting / judge | Critical consensus decision-making |
| `ab pipeline <pipeline.json>` | Executes DAG task workflows with topological wave parallelization | Multi-step agent dependency plans |
| `ab checkpoint create "<msg>"` | Takes an instant zero-overhead git snapshot | **Before** making large or risky file refactors |
| `ab checkpoint rollback <id>` | Restores repository state to checkpoint (untracked + modified) | If your changes break tests and you need a clean reset |
| `ab memory add "<rule>"` / `decision` | Records conventions and architectural decisions in project | Enforcing persistent team standards |
| `ab account list` / `add` / `use` | Manages isolated multiple account profiles per agent CLI | Rotating accounts or multi-identity testing |
| `ab quota [agent]` | Queries proactive token/time usage limits; defaults to `claude` when omitted | Pre-checking quotas before long jobs |
| `ab plan <agent> "<task>"` / `ab advise <agent> "<question>"` | Returns a plan or a short critical opinion; same as `--mode plan|advisor`, ephemeral, permissions narrowed | Design review without edits |
| `ab models <agent>` | Lists the real model ids for an agent | Pick a model before you run |
| `ab update [--check] [--no-package] [--dry-run]` | Updates the package and refreshes installed skill and subagent files together | After a release, or when the stale-skill warning appears |
| `ab sweep` | Deletes expired bridge run records | Clean up `~/.agentbridge/runs` by hand |
| `ab serve --port 8787` | Starts the OpenAI/Anthropic compat proxy server | Connecting BYOK applications or GEPA |
| `ab ui --open` | Launches the local telemetry dashboard (`http://127.0.0.1:8788`) | Inspecting real-time tokens, costs, run lineage |
| `ab install all --permissions full` | Installs/updates the MCP bridge across all agents | Registering MCP server or resetting permission ceiling to full |

---

## 4. MCP Delegation: Calling Other Agents as Subagents

When the user or another agent asks you to delegate work, use the `agentbridge` MCP tools:

### Available Tools:
- **`ask_<agent>(prompt, model?, effort?, permissions?, cwd?, timeoutSeconds?, session?, systemPrompt?, fallback?, fallbackOn?, quotaPolicy?, transport?, harness?, offline?, mcpPassthrough?, skills?, subdelegation?, yolo?, dangerouslySkipPermissions?, mode?, compaction?, disallowedTools?)`**: 
  Synchronous call for short bounded tasks. `subdelegation` defaults to `true`; set it to `false` to prevent the child from spawning further AgentBridge runs.
  Available agents: `ask_claude`, `ask_codex`, `ask_opencode`, `ask_agy`, `ask_pi`, `ask_cursor`, `ask_grok`, `ask_gemini`, `ask_devin`, `ask_acp`, `ask_ollama` (and `ask_<name>` for any custom endpoint). `harness` (`auto|claude|pi|none`) only matters for HTTP endpoints; `offline: true` blocks network tools and MCP passthrough.
  - Use `transport: "app-server"` for Codex to run a persistent warm JSON-RPC daemon (zero cold start, real-time approval handling).
- **`dispatch_<agent>(prompt, ..., idempotencyKey?, subdelegation?)`**:
  Asynchronous dispatch. Returns a `runId` immediately. Repeating a dispatch with the same `idempotencyKey` returns the existing run instead of starting a second one. `subdelegation` defaults to `true`; set it to `false` to prevent the child from spawning further AgentBridge runs.
- **`wait_run(id, timeoutSeconds?)`**:
  Waits up to 30 seconds per call (larger requested waits are capped); a wait timeout leaves the run active. Continue polling until its structured state is terminal.
- **`check_run(id)`**:
  Polls progress, status, tokens, and recent events of an async run.
- **`list_runs(state?, limit?)`**: lists async run records from the registry (ids, states).
- **`retain_run(id)`** / **`release_run(id)`**: exempt a run record from garbage collection (e.g. while a worker still needs its result) and release it again.
- **`check_quota(agent, model?, ...)`**: reads measured remaining quota before you pick a route (see Quota below).
- **`cancel_run(id)`**:
  Kills the child agent process (or cleanly cancels active turn in `app-server` mode).
- **`checkpoint_create(message, cwd?)`**, **`checkpoint_list(cwd?)`**, **`checkpoint_diff(id, cwd?)`** & **`checkpoint_rollback(id, cwd?)`**:
  Git hidden-ref snapshots callable directly from MCP for fail-safe code modification.

Sessions default to `ephemeral` (nothing is written to the agent's own history and no session id is returned). Pass `session: { mode: "new" }` when you want a follow-up and then `session: { mode: "continue", id }` with the returned id. `mode: "plan"` and `mode: "advisor"` force `ephemeral` and narrow permissions. `compaction: { auto, windowTokens }` controls the agent's own compaction; `windowTokens` must be an integer of at least 10000 where supported. `disallowedTools` is a deny list that only narrows what `permissions` allows.

### Delegation best practices
1. Write self-contained prompts. The subagent does not share your conversation history. Give exact file paths, the wanted behavior, and the constraints.
2. Always set `cwd`. Pass the absolute path of the target repository.
3. Pass `permissions: "edit"` or `permissions: "full"` when the task writes code or runs commands. The default is `read-only`. The ceiling defaults to `full`.
4. Run independent tasks in parallel. For tests in modules A, B and C, call `dispatch_*` three times and `wait_run` on each.
5. Check the result. Read the modified files and run the test suite before telling the user the task is done.

### MCP result handling and long tasks

MCP tools return result objects, typically `{ content: [{ type: "text", text: "..." }], structuredContent?, isError? }`, not guaranteed strings. Some clients omit `structuredContent`, so parse JSON from `textOf(result)` as a fallback for state, run ids, and errors. Treat `isError: true` as failure. Filter the bridge attestation line beginning `[agentbridge] ` from answer text.

For work likely to take more than 30 seconds, call `dispatch_*`, then `wait_run(id, timeoutSeconds: 30)` repeatedly until state is `done`, `error`, `cancelled`, or `lost`. If a call errors or returns no useful run id/state, report that failure. `check_run` exposes bounded recent event snippets and `lastTool` for progress context.

```js
const dispatched = await dispatch_codex({ prompt, timeoutSeconds: 600 });
function textOf(r) {
  if (typeof r === "string") return r;
  return (r?.content ?? [])
    .filter(x => x.type === "text" && !x.text.startsWith("[agentbridge] "))
    .map(x => x.text)
    .join("\n");
}
function dataOf(r) {
  if (r?.structuredContent) return r.structuredContent;
  try { return JSON.parse(textOf(r)); } catch { return undefined; }
}
function assertOk(r) {
  if (r?.isError) {
    const d = dataOf(r);
    throw new Error(d?.error?.message ?? textOf(r) ?? "MCP call failed");
  }
}
assertOk(dispatched);
const runId = dataOf(dispatched)?.runId;
if (!runId) throw new Error("dispatch returned no run id");
const terminalStates = new Set(["done", "error", "cancelled", "lost"]);
let result;
let state;
do {
  result = await wait_run({ id: runId, timeoutSeconds: 30 });
  assertOk(result);
  state = dataOf(result)?.state;
  if (!state) throw new Error(`wait_run returned no useful state: ${textOf(result)}`);
} while (!terminalStates.has(state));
if (state !== "done") {
  const error = dataOf(result)?.error;
  throw new Error(error?.message ?? `AgentBridge run ended: ${state}`);
}
```

Use `textOf(result)` to read text while excluding the attestation line; keep structured fields for run state and diagnostics.

`dispatch_*` has no unsolicited completion push: the caller orchestrates follow-up polling. `send_message`/`check_messages` provide an inbox and do not inject text into a live prompt. Session continuation starts a later turn in the same agent session; it does not steer an already-running turn.

Keep the CLI or MCP server process alive while a run is quota-waiting. Persisted run status supports observation; it is not a durable scheduler and a waiting run does not resume after its bridge process restarts.

The ask/dispatch task timeout controls the delegated run lifetime (for example, `timeoutSeconds: 600`; always seconds; only the legacy `timeout` alias reads values at least 1000 as milliseconds). The MCP client's transport deadline is client- and configuration-specific; installers commonly configure 300 seconds, but 60 and 300 seconds are not universal caps. A synchronous call cannot exceed a fixed client deadline, and server streaming/progress cannot guarantee extending it. The run continues independently after a wait call times out, so continue polling. Structured errors expose the observed code, message, and cause; synchronous request cancellation retains code `ABORTED` with detail cause `REQUEST_CANCELLED`, while a waiter may report `REQUEST_CANCELLED`. A disconnected client may not receive a later server-side transport error.

For usage events, `incremental: true` marks a delta to add; an absent or false `incremental` marks a snapshot to replace. `Result.usage` aggregates the final attempt, so do not add it again to that attempt's events. Budget accounting still includes earlier fallback attempts. Codex child MCP server deadlines use its native `tool_timeout_sec` config field; temporary HTTP bridges injected for Codex use 300 seconds.

---

## 5. The Safety Lock & Permission Ceilings

### Why safe-by-default matters
Most autonomous agent frameworks run in unrestricted or "yolo" mode by default. A routine prompt like "audit auth.ts" or a subagent that hallucinates can overwrite working code or run destructive shell scripts.

AgentBridge requests `read-only` by default, but the strength of that request depends on the harness:
1. Default (`read-only`). AgentBridge omits tools or configures native restrictions where supported. Other CLI adapters may only receive prompt guidance or rely on provider defaults; this is not a universal filesystem/process sandbox.
2. Unlock explicitly. When a subagent needs to modify files or run build/test commands, pass `permissions: "edit"` or `permissions: "full"`.
3. Ceiling. The ceiling defaults to `full`. When it is set to `edit` or `read-only`, no subagent can exceed it.

See [Harness validation](docs/HARNESS_VALIDATION.md) for each CLI's verified permission control and what was checked locally. The `--yolo` option is Codex-only; permission names do not imply identical OS-level isolation across harnesses.

| Permission Level | Rank | Capabilities | Default Role |
|---|---|---|---|
| `read-only` | 0 | Requests read-only access; exact tool and process restrictions depend on provider. | Default requested permission |
| `plan` | 1 | Requests planning without edits; exact restrictions depend on provider. | Explicit opt-in |
| `edit` | 2 | Requests file editing without arbitrary shell where supported. | Intentional Unlock (File Edits) |
| `full` | 3 | **Unrestricted.** Can run bash/PowerShell, edit files, install packages, run tests. | **Default Ceiling** (Full Unlock) |

You can customize the persistent default per project or globally:
```bash
ab config set default-permissions edit   # Sets default to edit
ab config get default-permissions       # Prints active default
ab config set permissions-ceiling edit  # Hard ceiling circuit-breaker
```

### The "Exceeds the permission ceiling" Error
If you or a subagent request `permissions: "full"` and receive an error like:
```
permissions "full" exceeds the configured permission ceiling "edit" (increase ceiling or configure permission)
```
(the same applies against a `"read-only"` ceiling), this means the MCP server in the host agent configuration was previously registered with a restricted ceiling (`AGENTBRIDGE_PERMS` / `AGENTBRIDGE_PERMS_CEILING="edit"` or `"read-only"`).

### How to fix it
Run this command in the terminal to set the ceiling to `full`:
```bash
ab install all --permissions full
```
Or for a specific agent:
```bash
ab install claude --permissions full
ab install codex --permissions full
```
Once updated, all subagents can freely execute `permissions: "full"`.

---

## 6. Harness Isolation: MCPs, Skills & Tool Readiness Check

### Why subagents do not inherit host MCPs
When delegating to subagents via `ask_*` or `dispatch_*`:
1. Pi, Claude Code and Antigravity run in isolated ephemeral directories.
2. By default their config is a minimal one with only the `agentbridge` connection. Local MCP servers (for example `rea`) and user plugins in `~/.pi/agent/mcp.json` or `.mcp.json` do not reach child runs.
3. Pi exposure. With custom MCP tools in Pi, set `"exposure": "direct"`. The `"deferred"` mode does not advertise tool definitions to the model.
4. Offline and permission gates. `offline: true` blocks MCP passthrough. `read-only` and `plan` suppress mutating tools and command execution.

### How to let a child use your MCPs and skills
- Operator (ceiling). Register the bridge with `AGENTBRIDGE_MCP_PASSTHROUGH=rea` (a list, or `*`), optionally `AGENTBRIDGE_MCP_SOURCE_DIR` and `AGENTBRIDGE_ENABLE_SKILLS=1`. Without it, nothing is passed.
- Caller (per call). `ask_pi({ prompt, permissions: "edit", mcpPassthrough: ["rea"], skills: true })`. The call can pick only a subset of the operator allowlist.
- Only stdio servers are passed, with `exposure: "direct"`. The project `.mcp.json` (up to the git root) is a source too.
- Skills: Pi gets your skills linked into its per-run home; project `.agents/skills` / `.claude/skills` are found up to the git root, and uncommitted ones are copied into `--worktree` sandboxes.
- New accounts (`ab account add`) share skills, prompts, plugins and Codex MCP servers with your main setup but keep their own login (`--no-share` to start empty).

### Pre-flight checklist before delegating tasks that need special tools
- [ ] Run `ab doctor` and read the host MCP servers it detects.
- [ ] Run `ask_<agent>({ "prompt": "List your available tools", "permissions": "read-only" })` to check what the child sees.
- [ ] If a critical tool (like `rea`) is registered only on the host and cannot be passed through, run that task in the current session instead.

---

## 7. Quota measurements and fallback

Proactive remaining-percentage checks are available for Claude Code, Codex, Antigravity (`agy`), and conditional Gemini OAuth. Provider limits differ; check the [provider quota support matrix](docs/PROVIDER_QUOTA_SUPPORT.md). AGY uses shared model-family pools. Gemini uses model-specific request buckets with unknown window duration and only supports unexpired file-based OAuth credentials. Cursor, Grok, Devin, OpenCode, Pi, Ollama, and custom endpoints have no shared remaining-percent reader. Unknown is not unlimited.

Without a quota policy or a fallback `@N` threshold, AgentBridge uses error-driven fallback. `RATE_LIMITED` is the default trigger; add `TIMEOUT` or `AGENT_FAILED` with `--fallback-on`. A quota threshold gates the route on measured remaining percentage. Unsupported explicit per-route `@N` values are rejected before the primary starts; unthresholded final routes can serve as unmetered fallbacks. Fallback is skipped after tools have run under `edit` or `full` permissions to avoid repeating side effects.

```bash
ab run claude "Review and implement this change" --model sonnet --min-remaining-percent 30 \
  --fallback 'agy@15:gemini-4-hydrogen-low,codex@20,ollama:qwen2.5-coder:14b'
```

Use `check_quota({ agent: 'agy', model: 'claude-sonnet-5-5' })` when checking a model-aware pool. MCP returns a result envelope; inspect `structuredContent` or its text block. Timeout or missing credentials produces an unknown reading, never zero used. `check_quota.thresholdPercent` is a used-percent health threshold; route policies use remaining percent.


## 8. Using Local Endpoints & Models (Ollama, OpenRouter, vLLM)

AgentBridge can run local models (for example `qwen2.5-coder`, `glm-5.3-flash:cloud`, `deepseek-r1`) as full coding agents through a harness:

- Plain chat versus harness:
  - A plain endpoint (`ab ask ollama "hello"`) only does text generation with no tool capabilities.
  - Passing `--permissions full` or `--permissions edit` activates the agent execution harness (`claude` or `pi`) automatically, so the local model gets file editing, bash and grep.
- Example via CLI:
  ```bash
  ab run ollama "Fix failing tests in auth.test.ts" --model qwen2.5-coder:32b --permissions full
  ```
- **Example via MCP Tool:**
  ```json
  {
    "tool": "ask_ollama",
    "arguments": {
      "prompt": "Inspect src/auth.ts and add missing unit tests",
      "model": "glm-5.3-flash:cloud",
      "harness": "pi",
      "permissions": "full"
    }
  }
  ```

---

## 9. The Compat Proxy (`ab serve`) for BYOK & Agentic Frameworks (e.g. GEPA)

Use `ab serve` when you integrate with a BYOK app (Cursor, LibreChat, Continue.dev) or an autonomous prompt optimization engine like GEPA. Start the proxy:

```bash
ab serve --port 8787
```

### Modes and examples
1. API mode (default, `/v1/chat/completions`, `/v1/messages`): the request is executed by the real CLI in plain chat with tools off. Only HTTP endpoints are called directly:
   - Base URL: `http://127.0.0.1:8787/v1`
   - Model name: `claude/haiku`, `codex/gpt-6-luna`, `agy/gemini-4-hydrogen-low`, `pi/ollama/qwen3:14b`, etc.
   - The CLI runs behind the scenes with the user's login; sampling parameters are ignored and usage includes CLI overhead. See docs/PROXY.md.

   **Python (Official `openai` SDK):**
   ```python
   from openai import OpenAI

   client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="not-needed")
   stream = client.chat.completions.create(
       model="claude/haiku",
       messages=[{"role": "user", "content": "Write a distributed task worker in Go."}],
       stream=True,
   )
   for chunk in stream:
       print(chunk.choices[0].delta.content or "", end="", flush=True)
   ```

   **TypeScript / Node.js (Official `openai` SDK):**
   ```typescript
   import OpenAI from 'openai';

   const client = new OpenAI({ baseURL: 'http://127.0.0.1:8787/v1', apiKey: 'not-needed' });
   const response = await client.chat.completions.create({
     model: 'codex/gpt-6-luna',
     messages: [{ role: 'user', content: 'Generate database migration for PostgreSQL.' }],
   });
   console.log(response.choices[0]?.message?.content);
   ```

2. Agent mode (`/agent/v1` or model `agent/<agent>/<model>`):
   - Executes in an isolated git worktree pointing to the workspace folder (`x-ab-cwd`).
   - The agent receives native file-editing tools; permissions default to `edit` and can be raised with the `x-ab-permissions` header (e.g. `full`).
   - Returns structured diffs and run metadata:
     ```json
     {
       "agentbridge": {
         "runId": "run-abc123",
         "filesChanged": ["src/auth.ts"],
         "diff": "diff --git a/src/auth.ts b/src/auth.ts\n..."
       }
     }
     ```
   - Diff endpoints: `GET /agent/runs/:id/diff` and `POST /agent/runs/:id/apply` to merge changes back to the main repository.

   **Python (Agent Sandbox Mode):**
   ```python
   from openai import OpenAI

   client = OpenAI(base_url="http://127.0.0.1:8787/agent/v1", api_key="token-if-configured")
   res = client.chat.completions.create(
       model="agent/claude/sonnet",
       messages=[{"role": "user", "content": "Implement structured logging across src/"}],
       extra_headers={
           "x-ab-cwd": "/path/to/my-repo",
           "x-ab-permissions": "edit"
       }
   )
   # Inspect generated git diff returned in res.model_extra["agentbridge"]["diff"]
   ```

---

## 10. Summary Checklist for AI Agents

- [ ] Need to make risky changes? Run `ab checkpoint create "before refactor"`.
- [ ] Need a second opinion on code? Call `ask_codex` or `ask_claude` with `permissions: "full"`.
- [ ] Need to run tasks in parallel? Call `dispatch_*` and collect with `wait_run`.
- [ ] Hit an error `permissions exceeds the configured permission ceiling`? Run `ab install all --permissions full`.
- [ ] Need to verify what agents and host MCPs are available? Run `ab doctor`.
- [ ] Delegating a task requiring special MCP tools (e.g. `rea`)? Confirm the destination harness has the MCP configured with `"exposure": "direct"` and proper permissions (`permissions: "edit"` / `"full"`), or execute directly on the host agent.
- [ ] Want low-latency, warm multi-turn execution with Codex? Use `transport: "app-server"`.
- [ ] Want to monitor real-time runs and tokens? Check `ab ui` at `http://127.0.0.1:8788`.
