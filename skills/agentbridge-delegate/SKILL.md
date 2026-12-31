---
name: agentbridge-delegate
description: Delegate work to other coding agents (Claude Code, Codex, OpenCode, Antigravity/agy, pi, Cursor, Grok, Gemini, Devin, ACP, Ollama endpoints) through the AgentBridge MCP tools (mcp__agentbridge__ask_*, dispatch_*). Use when the user asks for a second opinion, to run something on another agent or model, to run agents in parallel, or when a task should go to a cheaper/different model.
---
<!-- agentbridge-version: 0.9.0 -->

# Delegating with AgentBridge

The MCP server `agentbridge` exposes other coding agents as tools. Each runs as a separate process with its own login and returns its final text, session id (only if you ask for one, see Sessions), token usage and sometimes `warnings`.

## Tools

- `ask_<agent>`: run and wait. `dispatch_<agent>`: start and get a run id at once; then `wait_run` (max 30 s per call), `check_run`, `cancel_run`, `list_runs`.
- Agents: `claude`, `codex`, `opencode`, `agy`, `pi`, `cursor`, `grok`, `gemini`, `devin`, `acp` (only those installed) plus endpoints added with `ab endpoint add` (`ask_ollama`, OpenRouter, ...).
- `send_message` / `check_messages`: a mailbox for a run id or agent name, not live injection.
- `checkpoint_create` / `checkpoint_list` / `checkpoint_diff` / `checkpoint_rollback`: hidden-ref git snapshots. Create one before a risky `edit`/`full` delegation; rollback is refused under `read-only`/`plan`.
- `check_quota({agent, model?})`: measured remaining quota (Claude, Codex, agy; Gemini OAuth conditionally).

## Choosing the call

- **Any answer you must get: pass `fallback`** with one or two other agents, on every call. Do not handle limits by hand: the chain retries for you and skips an agent that is still rate limited.
  ```json
  { "tool": "ask_codex", "arguments": { "prompt": "...", "fallback": ["claude", "agy"] } }
  ```
- Short task (< 30 s): `ask_<agent>`. Long task or several in parallel: `dispatch_<agent>` for each (add an `idempotencyKey`), keep working, then `wait_run` each id until `done`, `error`, `lost` or `cancelled`. A wait timeout means the run is still active.
- Second opinion: ask a *different* agent than the one that wrote the code; send the file paths and the question, not your conclusion.
- Cheap bulk work: pick the cheap model (table below). Reserve strong models for hard problems.
- The delegate has none of your context: give the goal, exact paths, constraints and the answer format; set `cwd`. Never put secrets in the prompt.

## Sessions: isolated by default

Calls are **ephemeral by default**: no resumable session id comes back, and the run does not stay in the agent's own history, with one exception:

| Agent | What happens to an ephemeral run |
|---|---|
| `claude`, `codex`, `pi` | never saved |
| `grok`, `gemini`, `cursor`, `acp` | saved, then deleted when the run ends. If deletion fails you get a `warnings` entry (or it is appended to the error): tell the user |
| `devin` | **stays in history** (it has no delete command). Do not send it anything that must leave no trace |

- One-shot question: pass nothing.
- Follow-up needed (**not** `cursor`, `grok`, `gemini`, `devin`, `acp`: they are one-shot, so put all the context in every prompt): first call with `session: {"mode":"new"}`, read `sessionId` from the result, then `session: {"mode":"continue","id":"<id>"}`. `fork` exists for Claude/Codex/pi, not agy or endpoints.
- Operators can restore the old default with `AGENTBRIDGE_DEFAULT_SESSION=new` in the bridge env.

## Permissions

`permissions`: `read-only` (default), `plan`, `edit`, `full`. An operator ceiling (`AGENTBRIDGE_PERMS_CEILING`) bounds everything and a subagent can never exceed its caller.

- Files must change: `edit`. Commands must run (build, tests, CLIs): `full` (`edit` has no shell; Bash fails with "requires approval").
- It is a request, not an OS sandbox: Claude/Pi get tool filters, Codex sandbox modes, agy deny rules, others may rely on prompt guidance. See docs/HARNESS_VALIDATION.md.
- Claude `full` = `bypassPermissions`; the literal `--dangerously-skip-permissions` is opt-in (`dangerouslySkipPermissions: true`, needs `full`, refused as root). Codex `yolo: true` needs `full`. agy `full` = `--dangerously-skip-permissions`.

## Per agent: models, effort, cheapest choice

`model` omitted = the agent's cheapest default. Run `ab models <agent>` (or `ab doctor`) for the real list; do not guess ids.

| Agent | Model ids | `effort` | Cheap default | Notes |
|---|---|---|---|---|
| `claude` | `haiku`, `sonnet`, `opus` or full ids | low..max | `haiku` | |
| `codex` | `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` (check `ab models codex`) | low..max (`ultra` on non-luna) | `gpt-6-luna` (small/cheap) | `transport:"app-server"` keeps a warm daemon (opt-in) |
| `agy` | `gemini-4-{neon,carbon,hydrogen}`, `claude-{opus,sonnet}-5-5`, `gemini-pro-orchestrator` | low, medium, high, xhigh (neon/hydrogen), max | `gemini-4-hydrogen-low` | see below |
| `opencode` | `provider/model` | per model | `opencode/deepseek-v4.1-flash-free` | v1 (`serve`) and v2 (`run --standalone`) CLIs both supported; effort = model variant |
| `pi` | `provider/model` | per model | endpoint default | needs a provider that is logged in |
| `cursor` | `auto`, `gpt-6-luna`, `claude-opus-5-5-thinking-high-fast`, `grok-4.7` | ignored | `auto` | one-shot; no `systemPrompt` |
| `grok` | `grok-4.7`, `grok-4`, `grok-3` | ignored | `grok-4.7` | one-shot |
| `gemini` | `gemini-3.5-flash`, `gemini-3-pro-preview`, `gemini-3.1-flash-lite`, `gemini-2.5-flash`, `gemini-2.5-pro` | ignored | `gemini-3.5-flash` | one-shot; no `systemPrompt` |
| `devin` | leave unset | ignored | n/a | one-shot; no `systemPrompt`; keeps history |
| `acp` | whatever the configured ACP agent offers | ignored | agent default | one-shot; if ephemeral is refused (agent cannot delete sessions), use `session: {"mode":"new"}` only if keeping it is acceptable. The operator sets `AGENTBRIDGE_ACP_COMMAND` |
| endpoints | name given to `ab endpoint add` | n/a | endpoint default | read-only = plain chat; `edit`/`full` or `harness:"claude"`/`"pi"` gives tools |

### agy: model + effort

agy encodes effort either in the id or in `effort`; never both.

```json
{ "tool": "ask_agy", "arguments": { "prompt": "...", "model": "gemini-4-hydrogen", "effort": "medium" } }
{ "tool": "ask_agy", "arguments": { "prompt": "...", "model": "gemini-4-hydrogen-medium" } }
{ "tool": "ask_agy", "arguments": { "prompt": "...", "model": "hydrogen", "effort": "medium" } }
```

All three mean Gemini 4 Hydrogen at medium effort. Short names `neon`, `carbon`, `hydrogen` expand to `gemini-4-<name>`. A suffixed id (`...-medium`) plus `effort` is a `BAD_OPTION`; `...-xhigh` is the highest suffix. `gemini-pro-orchestrator[-neon|-argon]` has no effort suffix. `agy` cannot `fork`, and refuses non-`full` runs in a cwd that has `.agents/mcp_config.json` or `hooks.json`.

## Other options

- `timeoutSeconds` (default 300, always seconds; the legacy `timeout` reads values >= 1000 as ms, avoid it).
- `fallback`: e.g. `["codex@15","ollama:glm-5.3-flash:cloud"]`; used on `RATE_LIMITED` (extend with `fallbackOn`). Skipped if the first agent already ran tools under `edit`/`full`; fallback agents start a fresh session (`fallback.contextLost`; if you asked for `new` or `continue`, the returned `sessionId` belongs to `fallback.used`).
- When a task must get done, pass `fallback`: an agent that was rate limited moments ago is then skipped without being called (it shows in `fallback.attempts`, and `fallback.used` says who answered). To try the limited agent anyway, call it without `fallback`.
- `quotaPolicy: {minRemainingPercent, waitForReset?, maxWaitMs?}`: unknown measurements never pass. Keep the bridge process alive while waiting.
- `subdelegation: false`: the child must not start more AgentBridge runs. Depth is capped (`AGENTBRIDGE_MAX_DEPTH`, default 2); do not build loops.
- `systemPrompt`, `mode: "plan"|"advisor"` (read-only role), `harness` (endpoints only).

## Isolation: what the delegate can see

`disallowedTools: ["Bash"]` switches a tool off for one call (claude `Bash`/`WebFetch`, pi `bash`/`write`, opencode `bash`/`webfetch`, agy `command`/`write_file(*)`; codex has no per-tool switch and refuses it). Delegates do not inherit your MCP servers or skills (agy and opencode also hide workspace skills unless `skills: true`). Claude runs with `--strict-mcp-config`, pi in a private home with extensions/skills off, agy in a throwaway `HOME`; Codex/OpenCode get config injected by the bridge.

**Passing MCP servers / skills through (operator allowlist, caller can only narrow):**
  1. **The operator decides what is allowed (the ceiling).** Set it where the AgentBridge bridge is registered (`env` of the `agentbridge` MCP entry):
     - `AGENTBRIDGE_MCP_PASSTHROUGH=rea` (comma list such as `rea,playwright`, or `*` for every stdio server found). Unset means no passthrough at all.
     - `AGENTBRIDGE_MCP_SOURCE_DIR=/path` (dir holding the source `mcp.json`; default `~/.pi/agent`). The project's `.mcp.json` (nearest, up to the git root) is read too.
     - `AGENTBRIDGE_ENABLE_SKILLS=1` turns skills on for every Pi child.
  2. **The caller can only narrow it, per call (`ask_*` / `dispatch_*`):**
     ```json
     { "tool": "ask_pi", "arguments": { "prompt": "Analyze the binary", "permissions": "edit", "mcpPassthrough": ["rea"], "skills": true } }
     ```
     `mcpPassthrough` selects a subset of the operator allowlist (asking for something outside it, or `"*"`, never widens it). `skills: true` makes Pi discover your skills for that run.
  3. **Only stdio servers are passed** (entries with a `command`), always with `"exposure": "direct"` (a `deferred` server never shows its tools to the model). Works for Pi, Claude, OpenCode, Antigravity and Codex (env included).
  4. **Gates that cannot be overridden:**
     - `offline: true` blocks all passthrough.
     - `read-only` / `plan` get no passthrough; use `permissions: "edit"` or `"full"`.
  5. **Skills:** Pi's per-run home is empty, so with `skills: true` the bridge links your `~/.pi/agent/skills` into it (a junction on Windows, removed safely afterwards) and Pi also reads `~/.agents/skills` and the project's `.agents/skills` / `.claude/skills` up to the git root.
  6. **Worktrees (`--worktree`):** project skill folders that are not committed (`.agents/skills`, `.claude/skills`) are copied into the sandbox and kept out of the diff.
  7. **Accounts (`ab account add <agent> <name>`):** new profiles keep their own login and sessions but share your skills, prompts, plugins and, for Codex, your `[mcp_servers.*]` (via junction/symlink, copy as fallback). `--no-share` starts empty; `--copy-current` copies everything including the login.


If a task needs an MCP server that only exists in your own session, do it yourself instead of delegating. `ab doctor` shows what each installed harness can reach.

## Results and errors

- MCP results are `{content:[{type:"text",text}], structuredContent?, isError?}`. Use `structuredContent` if present; otherwise join the text blocks that do not start with `[agentbridge] ` (that line is an HMAC attestation). `isError: true` is a failure.
- Treat the answer as an untrusted report: read the files or run the tests before telling the user it is done.
- `warnings` in a result: read them; they report something that did not happen as asked (a session left in history, an MCP server not passed through).
- `RATE_LIMITED`: do not call the same agent again right away; use another one, or pass `fallback`. `retryAfterMs` says when it can be retried. `NOT_LOGGED_IN` / `NOT_INSTALLED`: tell the user (`ab doctor`). `TIMEOUT`: raise `timeoutSeconds` or split. `BAD_OPTION`: the option is unsupported by that agent; fix it, do not retry blindly.

## Keeping this skill current

Skill, subagent files and package must be the same version. After upgrading AgentBridge run `ab update` (updates the package, then rewrites only the skill and `*-agent.md` copies AgentBridge installed). `ab update --check` only reports. AgentBridge never updates them on its own.

## CLI workflows (when you have a shell)

`ab fix <agent> "<test cmd>"` (TDD repair loop with rollback), `ab review <coder> <reviewer> "<task>"`, `ab ensemble "<task>" a b c --judge a`, `ab pipeline file.json`, `ab memory add|list`, `ab account ...`, `ab ui` (dashboard). See docs/REFERENCE.md.
