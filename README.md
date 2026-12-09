# AgentBridge

![AgentBridge connecting coding agents](docs/img/hero.png)

One interface for the coding-agent CLIs you already have installed and logged in to: Claude Code, Codex, OpenCode, Antigravity (`agy`), pi and Ollama, plus Cursor, Grok, Gemini, Devin and any Agent Client Protocol agent.

AgentBridge starts the real CLI, normalizes its events, results, errors, sessions and permissions, and gives you the result as a command line, a TypeScript library, an MCP server and an OpenAI/Anthropic-compatible HTTP proxy. It uses each tool's own login, needs no API keys and has no runtime dependencies.

```bash
ab ask claude "Review src/auth.ts for security bugs"
ab ask codex  "Write tests for it" --permissions edit
ab ask claude "Large refactor" --fallback codex,pi       # the next agent takes over on a rate limit
ab race "Fix the flaky test" claude:haiku codex opencode  # first accepted answer wins
```

Node.js 22 or newer. Linux, macOS and Windows. MIT licensed.

> **Coding agent reading this repository?** Read [README_AI.md](README_AI.md).

## Contents

[Why](#why-agentbridge) · [Install](#install) · [Quickstart](#quickstart) · [What you can do](#what-you-can-do) · [Three ways to use it](#three-ways-to-use-it) · [Key concepts](#key-concepts) · [Supported agents](#supported-agents) · [Security](#security-and-privacy) · [Docs](#documentation)

## Why AgentBridge

Every coding-agent CLI has its own flags, config directories, session model, permission model and output format. Combining them means shell glue, and when one hits a usage limit mid-task you start over in another tool.

AgentBridge puts one contract in front of all of them:

- One command, library call or MCP tool drives any agent with the same options (`model`, `effort`, `permissions`, `session`, `timeoutMs`, `cwd`).
- An agent can hand work to another agent as a subagent, and permissions can only narrow along the way.
- A task moves to the next agent in a chain when the first one is rate limited or out of quota.
- Software that speaks the OpenAI or Anthropic API can use an agent harness as its backend.
- A local dashboard shows what ran, what it cost and how much subscription quota is left.

## Install

```bash
npm install -g @rodolfonobrega/agentbridge     # provides `ab` and `agentbridge`
# or, without installing:
npx @rodolfonobrega/agentbridge setup
```

You need at least one supported agent CLI installed and logged in, or a reachable Ollama server. Missing agents are skipped, not errors. To build from source: `git clone`, then `npm ci && npm run build && npm link`.

To update, run `ab update`. It updates the package and the skill and subagent files AgentBridge installed, so they never drift apart. Details: [docs/EXAMPLES.md](docs/EXAMPLES.md#updating).

## Quickstart

```bash
ab setup            # finds installed agents, installs the MCP bridge and skill, sets a permission ceiling
ab doctor           # checks each CLI, login and model list; add --live for one tiny real call per agent
ab ask claude "Reply with exactly: PONG"
ab run opencode "Explain main.js" --stream
```

From code:

```js
import { ask, race, fanout } from '@rodolfonobrega/agentbridge';

const r = await ask('claude', { prompt: 'Say hi', model: 'haiku' });
console.log(r.text, r.usage, r.sessionId);

const { winner } = await race(['claude:haiku', 'codex', 'opencode'], { prompt: 'Name three primes' });
const { results } = await fanout(['claude:haiku', 'codex'], { prompt: 'Review src/auth.ts' });
```

More copy-paste recipes: [docs/EXAMPLES.md](docs/EXAMPLES.md).

## What you can do

| I want to | Use |
|---|---|
| Ask one agent | `ab ask <agent> "..."`, `ab run <agent> "..." --stream` |
| Get a plan or a second opinion | `ab plan <agent> "..."`, `ab advise <agent> "..."` (read-only, ephemeral) |
| Ask several agents at once | `ab fanout` (all answers), `ab race` (first accepted answer) |
| Cross-check agents | `ab review` (review loop), `ab ensemble` (vote with a judge) |
| Survive rate limits | `--fallback a,b`, `--min-remaining-percent`, `--wait-for-quota` ([details](#fallback-and-quota-routing)) |
| Check subscription quota | `ab quota <agent>`, or the dashboard |
| Keep my working tree safe | `--worktree`, `ab checkpoint create\|list\|diff\|rollback` |
| Fix failing tests automatically | `ab fix <agent> "<test command>"` |
| Run a multi-step workflow | `ab pipeline pipeline.json` (DAG of steps, optional checkpoints) |
| Limit cost and time | `--max-cost`, `--max-tokens`, `--max-time` |
| Continue a chat in another agent | `ab handoff <session> --to <agent>` |
| Add my own HTTP model | `ab endpoint add <name> <url>` (Ollama is built in) |
| Use separate logins | `ab account ...` (isolated config per login) |
| Share project conventions | `ab memory ...` (injected into prompts) |
| Watch what is running | `ab ps`, `ab top`, `ab stats`, `ab ui` ([dashboard](#dashboard)) |

Every command and option: [docs/REFERENCE.md](docs/REFERENCE.md).

### Dashboard

`ab ui` opens a local dashboard: live runs, activity by agent, tokens, context pressure, tools, a runs table and your remaining subscription quota. Each agent keeps its own colour everywhere.

![Dashboard](docs/img/dashboard.png)

<sub>Shown with sample data from `scripts/demo-data.mjs`. More in [docs/TELEMETRY.md](docs/TELEMETRY.md).</sub>

## Three ways to use it

### 1. Command line and library

The commands above. Same options everywhere, typed errors, streaming events, structured output validated against a JSON schema.

### 2. Agents calling agents (MCP bridge)

`ab install <target>` registers an MCP server with Claude Code, Codex, OpenCode, Antigravity, pi, Cursor, VS Code, Zed, Windsurf or Claude Desktop (`ab install all` for every installed one). The host agent then gets `ask_<agent>` (blocking) and `dispatch_<agent>` (returns a run id) tools, plus `wait_run`, `check_run`, `cancel_run`, `check_quota` and others.

- Install scope defaults to the current project; `--scope user` installs globally.
- Delegation depth is capped by `AGENTBRIDGE_MAX_DEPTH` (default 2). A subagent never exceeds its caller's permissions.
- `wait_run` blocks for at most 30 seconds per call. A wait timeout does not stop the run; poll until `done`, `error`, `lost` or `cancelled`.
- Subagents do not inherit the host's MCP servers or skills by default ([README_AI.md](README_AI.md#6-harness-isolation-mcps-skills--tool-readiness-check)).

The bundled `agentbridge-delegate` skill teaches host agents to use these tools. MCP examples: [docs/EXAMPLES.md](docs/EXAMPLES.md).

### 3. HTTP proxy (`ab serve`)

```bash
ab serve --port 8787 --token "$TOKEN"
```

It exposes the agent CLIs as an OpenAI-compatible (`/v1/chat/completions`, `/v1/responses`) and Anthropic-compatible (`/v1/messages`) server. Pick the harness with the model name: `claude/haiku`, `codex/gpt-6-luna`, `agy/gemini-4-hydrogen-low`, `pi/<provider>/<model>`, `opencode/<provider>/<model>`, `ollama/<model>`.

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="local")
client.chat.completions.create(model="claude/haiku", messages=[{"role": "user", "content": "Hello"}])
```

**This is a harness proxy, not a provider proxy.** Gateways like LiteLLM translate one API into many providers' HTTP APIs and need a key per provider. AgentBridge runs the installed CLI for each request, with the login that CLI already has. That gives you:

- **Subscription logins.** Plans that work through a CLI but not through the raw API (read [Terms of service](#terms-of-service) first).
- **Harness behaviour.** Each CLI brings its own agent loop, tools and sandbox. Agent mode (`/agent/v1`) lets the harness edit files in an isolated git worktree and returns a diff you apply yourself. It requires `--token`.
- **Sessions.** Send `x-ab-session: <id>` and the proxy resumes the CLI session and sends only the new turns.

Limits: latency includes CLI start-up (seconds); `temperature`, `top_p`, `seed` and penalties are accepted and ignored (listed in the `x-agentbridge-ignored` header); client tool calls work, but replies are buffered, not streamed. If you have API keys and want a high-throughput gateway, use a provider proxy. Full reference: [docs/PROXY.md](docs/PROXY.md).

## Key concepts

- **One option set for every agent.** `model`, `effort`, `permissions`, `cwd`, `timeoutMs`, `systemPrompt`, `jsonSchema`, `session`, `mcpServers`, `env`, `extraArgs`, `fallback`, `mode`, `compaction`, `disallowedTools`. Each adapter maps them to the CLI's own flags. An option an agent cannot honor is rejected, never silently dropped.
- **Permissions.** `read-only` (default), `plan`, `edit`, `full`. `edit` changes files but runs no shell commands; `full` is for tasks that must run commands. An operator-set ceiling bounds everything, subagents included. Enforcement differs by agent and `read-only` is not an operating-system sandbox ([harness validation](docs/HARNESS_VALIDATION.md)).
- **Sessions.** `ephemeral` (default for the CLI, MCP, library and proxy), `new`, `continue` and `fork` where the agent supports it. Ephemeral runs write nothing to the agent's own history. Use `--session new` for follow-ups, or set `AGENTBRIDGE_DEFAULT_SESSION=new`.
- **Output and errors.** Streaming events (`text`, `tool`, `usage`, `fallback`) and a final result (`text`, `sessionId`, `usage`, `model`, `structured`). Failures are typed: `NOT_INSTALLED`, `NOT_LOGGED_IN`, `TIMEOUT`, `ABORTED`, `BAD_OPTION`, `RATE_LIMITED`, `AGENT_FAILED`.
- **Telemetry stays local.** Runs, tokens, cost and context pressure are stored under `~/.agentbridge/`.

### Fallback and quota routing

```bash
# on RATE_LIMITED, try the next agent
ab ask codex "Refactor the auth flow" --fallback claude,pi,ollama:qwen2.5-coder:14b

# require 30% quota left on the primary, 15% on agy, 20% on codex
ab run claude "Implement the change" --permissions edit --min-remaining-percent 30 \
  --fallback 'agy@15:gemini-4-hydrogen-low,codex@20,ollama:qwen2.5-coder:14b'

# wait up to 45 minutes for a measured quota reset
ab run claude "Review the release" --wait-for-quota --max-quota-wait 2700
```

- HTTP 429/529 and provider quota errors map to `RATE_LIMITED`. Change the triggers with `--fallback-on`.
- Measured quota exists for Claude, Codex, Antigravity and, conditionally, Gemini OAuth ([support matrix](docs/PROVIDER_QUOTA_SUPPORT.md)). Unknown quota never counts as available.
- Without a quota flag or `@N` threshold, only errors trigger fallback. `--wait-for-quota` alone defaults the primary threshold to 20%.
- A run is not retried on another agent after tools already ran under `edit` or `full`, because work may be half applied. The result reports `fallback: { used, attempts, contextLost }`.
- The same policy exists in the library (`quotaPolicy`), the MCP dispatch tools and the proxy.

## Supported agents

| Agent | Permissions enforced by | Sessions | Network and web tools |
|---|---|---|---|
| Claude Code | CLI permission modes | new, continue, fork, ephemeral | `WebSearch`/`WebFetch` in all modes |
| Codex | CLI sandbox modes | new, continue, fork, ephemeral | Blocked in `read-only` and `edit`; `full` unrestricts |
| OpenCode | AgentBridge and CLI | new, continue, fork, ephemeral | `webfetch`/`websearch` in all modes; shell needs `full` |
| Antigravity (`agy`) | AgentBridge (private HOME, deny rules) | new, continue, ephemeral | Web fetch in all modes; shell needs `full` |
| pi | AgentBridge (tool denylist) | new, continue, fork, ephemeral | Enabled by default |
| Ollama and HTTP endpoints | Plain chat, or a harness (`--harness claude\|pi`) for tools | emulated | None unless a harness is used |

**Also included, less exercised:** Cursor, Grok, Gemini, Devin and generic ACP agents work through their CLIs when installed. They accept `new` and `ephemeral` sessions only, and reject `offline`, `compaction` and `disallowedTools`. Their live test suites run only when the CLI is present, so treat them as less proven than the table above.

OpenCode v2 is detected by major version (v1 uses `opencode serve`; v2 uses `opencode run --standalone --format json`). Pass `--offline` to disable network tools where the harness allows it. Details: [docs/REFERENCE.md](docs/REFERENCE.md#web-search-tools-and-network-permissions-across-agents--modes).

## Security and privacy

- **Local only.** No remote analytics. History, stats and checkpoints live under `~/.agentbridge/` and in your repository. The only network traffic is what the agent CLIs and your endpoints send to their providers.
- **Loopback by default.** The dashboard and proxy bind to loopback, check the `Host` header against DNS rebinding and accept an optional bearer token (`--token` or `AGENTBRIDGE_TOKEN`).
- **Conservative defaults.** Permissions start at `read-only`; widening is explicit. The attestation key reaches subagents through the environment only, never on disk or in argv.
- **Process supervision.** On timeout or abort the whole process tree is killed.

Threat model and reporting: [SECURITY.md](SECURITY.md).

### Terms of service

AgentBridge drives the CLIs with your own logins. Providers may restrict automated use of consumer or subscription plans. Use it for personal, local work, do not expose the proxy to other people, and use API keys where your provider requires them. The account pool (`--accept-tos-risk`) is off by default and is your responsibility.

## Documentation

| Document | Contents |
|---|---|
| [docs/EXAMPLES.md](docs/EXAMPLES.md) | Copy-paste recipes for the CLI, library and MCP bridge |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Every command, option, event, error code, agent and environment variable |
| [docs/PROXY.md](docs/PROXY.md) | Routes, parameter mapping, sessions, agent mode, tool calling, limits |
| [docs/TELEMETRY.md](docs/TELEMETRY.md) | Telemetry, dashboard, context policy, compaction, handoff |
| [docs/PROVIDER_QUOTA_SUPPORT.md](docs/PROVIDER_QUOTA_SUPPORT.md) | Which providers expose measurable quota |
| [docs/HARNESS_VALIDATION.md](docs/HARNESS_VALIDATION.md) | Per-harness permission controls and limits |
| [docs/EXTENDING.md](docs/EXTENDING.md) | Adding an agent CLI or HTTP provider |
| [README_AI.md](README_AI.md) | Operational guide for coding agents |
| [CONTRACT.md](CONTRACT.md) | The adapter contract |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

## Development

```bash
npm ci && npm run build
npm test            # offline suites; no agent or login required
npm run accept      # drives the real, logged-in CLIs you have installed; others are skipped
```

Contributions, especially new adapters, are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) (also covers releases) and [docs/EXTENDING.md](docs/EXTENDING.md).

## License

[MIT](LICENSE)
