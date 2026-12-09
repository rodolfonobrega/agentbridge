# AgentBridge

![AgentBridge connecting coding agents](docs/img/hero.png)

### Your coding agents, working as one team.

Tell Claude Code to use Codex. Tell Codex to run OpenCode and Antigravity in parallel while Claude Code reviews as an advisor. Point any OpenAI or Anthropic client at the agents you already pay for, instead of buying API credits.

AgentBridge connects the coding-agent CLIs you already have installed and logged in to (Claude Code, Codex, OpenCode, Antigravity, pi, Ollama, and more). No API keys, no runtime dependencies, one setup command.

![A Codex session delegating to OpenCode, Antigravity and Claude Code in parallel](docs/img/orchestration.gif)

<sub>Illustrative animation of a real workflow. Every tool name in it is real.</sub>

```bash
npm install -g @rodolfonobrega/agentbridge
ab setup        # finds your agents, wires them together. About a minute.
```

Node.js 22 or newer. Linux, macOS and Windows. MIT licensed.

> **Coding agent reading this repository?** Read [README_AI.md](README_AI.md).

## Contents

[Just ask your agent](#just-ask-your-agent) · [Use agents instead of paid API calls](#use-your-agents-instead-of-paid-api-calls) · [Features](#features-that-make-the-difference) · [Install](#install) · [Command line](#command-line-and-library) · [Concepts](#key-concepts) · [Supported agents](#supported-agents) · [Security](#security-and-privacy) · [Docs](#documentation)

## Just ask your agent

This is the best part, and it takes no commands. After `ab setup`, every agent you use (Claude Code, Codex, OpenCode, Antigravity, pi) can call the others as tools. You talk to the one you like, in plain language, and it delegates.

**In Claude Code:**

> Ask Codex to review the diff I just made and tell me what it would change.

> Use OpenCode with a free model to write docstrings for every file in `src/utils`. Start one run per folder and run them in parallel.

> Get a second opinion from Antigravity on this migration plan. Read-only: it must not touch any file.

> Have Codex and OpenCode each try to fix the failing test, then compare their answers and apply the better one.

**In Codex** (GPT as the orchestrator):

> You are the lead. Have OpenCode implement the feature, have Antigravity write the tests, and ask Claude Code to act as an advisor on the design before you merge anything. Run the three at the same time.

**Tell the agent your quota rules. It handles the rest.** Say it in plain words, from Claude Code, Codex or any other agent:

> Use Codex for this review if it has quota. If not, use Antigravity. If neither has any, wait until one of them is back, then continue.

> Run this refactor on Claude Code while it has more than 95% quota left. Below that, pause, wait for the quota to reset, then carry on and tell me when it is done.

> Check how much quota I have left on Claude, Codex and Antigravity, give this job to whichever has the most room, and tell me which one you picked.

> Try Antigravity first. If it is under 50%, switch to Codex, then OpenCode. Keep going until the work is finished, even if that means waiting for a reset.

The agent reads your real remaining quota, picks who to call, waits when nobody is available and resumes on its own. You do not type a flag.

![Claude Code gets a plain-language quota rule and routes the job from Codex to Antigravity](docs/img/agent-routing.gif)

<sub>The tool calls and results are from a real run, shortened. Codex was under the 50% asked for, so the job went to Antigravity. The prompt shown is one example; the real run used a short test prompt.</sub>

**Stay safe while agents edit your code:**

> Create a checkpoint, let Codex do the refactor with edit permission, and roll back if the tests fail.

### What happens behind the scenes

1. `ab setup` registers an MCP server and a small skill with each agent you have. Nothing else to configure.
2. The host agent gets tools such as `ask_codex`, `dispatch_opencode`, `wait_run`, `check_quota` and the checkpoint tools. `dispatch_*` starts a run and returns at once, so the host can run several agents in parallel.
3. Each delegate is the real CLI, with its own login and its own strengths. Ask for `mode: "advisor"` and it gives a read-only critique; ask for `mode: "plan"` and it returns a plan.
4. Quota is a tool too. `check_quota` returns measured remaining quota, so the host can choose the agent itself. Or it passes a `quotaPolicy` (minimum percent remaining, optional `waitForReset`) and a `fallback` list, and AgentBridge routes and waits for it. Unknown quota never counts as available.
5. Permissions can only narrow down the chain, and delegation depth is capped (default 2), so a subagent never gets more power than the agent that called it.

Want the exact tool list? See [Agents calling agents](#agents-calling-agents-mcp-bridge) and [docs/EXAMPLES.md](docs/EXAMPLES.md).

## Use your agents instead of paid API calls

If you already pay for Claude Code or Codex, you hold a lot of capacity that normal API clients cannot use. `ab serve` opens it up: it turns your logged-in agents into an OpenAI-compatible and Anthropic-compatible server. Software that talks to those APIs keeps its code and changes one line.

![Real run: the same OpenAI SDK script answered by Claude, Codex and Antigravity](docs/img/proxy-demo.gif)

<sub>A real run. The script on the left is unchanged except for `base_url`; only the model name changes between agents.</sub>

![Software on the left talks to AgentBridge, which runs the agents you are logged in to](docs/img/proxy.svg)

### Use it in three steps

**1. Start the proxy.**

```bash
ab serve --port 8787 --token "$TOKEN"
```

**2. Point your client at it.** Any OpenAI or Anthropic client works. The token goes where the API key went.

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="your-token")
r = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Hello"}],
)
print(r.choices[0].message.content)
```

```python
import anthropic

client = anthropic.Anthropic(base_url="http://127.0.0.1:8787", api_key="your-token")
r = client.messages.create(model="haiku", max_tokens=200,
                           messages=[{"role": "user", "content": "Hello"}])
```

```bash
# or just environment variables, for tools and SDKs that read them
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1 OPENAI_API_KEY=your-token
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787  ANTHROPIC_API_KEY=your-token

curl http://127.0.0.1:8787/v1/chat/completions \
  -H "authorization: Bearer your-token" -H "content-type: application/json" \
  -d '{"model":"codex","messages":[{"role":"user","content":"Hello"}]}'
```

**3. Choose the agent with the model name.**

| Model name | Runs |
|---|---|
| `claude/haiku`, `claude/sonnet` | Claude Code |
| `codex`, `codex/gpt-6-luna` | Codex |
| `agy/gemini-4-hydrogen-low` | Antigravity |
| `opencode/<provider>/<model>` | OpenCode |
| `pi/<provider>/<model>` | pi |
| `ollama/<model>` | Ollama |

Run `ab models <agent>` for the exact ids. Endpoints served: `/v1/chat/completions` and `/v1/responses` (OpenAI), `/v1/messages` (Anthropic).

### What it unlocks

- **No new API bill for the same job.** Scripts, notebooks, evaluation and optimizer frameworks, and editors that only speak the OpenAI or Anthropic protocol run on the subscriptions and free tiers you already have.
- **Real agents, not just models.** Agent mode (`/agent/v1`) lets the harness edit files in an isolated git worktree and returns a diff you apply yourself. It requires `--token`.
- **It keeps going.** The same fallback and quota policy as the CLI applies: when one agent hits its limit, the next one answers.
- **Sessions that resume.** Send `x-ab-session: <id>` and the proxy continues the CLI session and sends only the new turns.

Know the trade-offs: latency includes CLI start-up (seconds), sampling parameters such as `temperature` are accepted and ignored, and replies with client tool calls are buffered instead of streamed. If you need a high-throughput gateway to raw model endpoints, use a provider proxy. This is a **harness proxy**: it routes to an installed agent, not to a model endpoint. Full reference: [docs/PROXY.md](docs/PROXY.md).

> **Check your provider's terms.** Some providers restrict automated use of consumer or subscription plans. Use this for personal, local work and do not expose the proxy to other people. See [Terms of service](#terms-of-service).

## Features that make the difference

| | |
|---|---|
| **Agents calling agents** | Ask any agent to use another, in plain language. GPT can lead OpenCode and Antigravity while Claude Code advises. [Jump to it](#just-ask-your-agent) |
| **Never stop at a rate limit** | `--fallback codex,pi`: when the first agent is rate limited, the next one takes over. Quota-aware routing checks remaining quota before it picks an agent. |
| **Know your quota** | Remaining 5-hour and weekly quota for Claude Code, Codex and Antigravity, in the CLI (`ab quota`), in the MCP tools and in the dashboard. |
| **Race, vote, review** | `ab race` (first accepted answer wins), `ab fanout` (all answers), `ab ensemble` (agents vote, a judge decides), `ab review` (one agent codes, another reviews). |
| **Safe to let loose** | Read-only by default. `--worktree` runs an agent in a throwaway copy. Checkpoints snapshot your repo in hidden git refs and roll back in one command. |
| **Self-healing tests** | `ab fix codex "npm test"` edits until the tests pass, and rolls back if it cannot. |
| **Workflows as data** | `ab pipeline` runs a graph of agent steps in parallel waves, with a checkpoint and optional rollback per wave. |
| **A dashboard you will keep open** | `ab ui`: live runs, activity by agent, tokens, context pressure and quota. Every agent keeps its own colour. |
| **Plan and advise on demand** | `ab plan` and `ab advise` give you a plan or a critical second opinion from any agent, read-only. |
| **Your own models too** | Any OpenAI- or Anthropic-compatible URL becomes a tool: `ab endpoint add`. Ollama is built in. |

### Dashboard

![Dashboard](docs/img/dashboard.png)

<sub>`ab ui`, shown with sample data from `scripts/demo-data.mjs`. More in [docs/TELEMETRY.md](docs/TELEMETRY.md).</sub>

### Fallback and quota routing

Most of the time you never touch these options: you tell your agent the rule in plain words (see [Just ask your agent](#just-ask-your-agent)) and it sets them for you through the MCP tools. They are here for scripts, CI and the command line, and so you know what is happening underneath.

![Real run: Claude is skipped because it has less than the 95% quota requested, and Antigravity answers](docs/img/quota-routing.gif)

<sub>A real run of the command-line form. Claude had about 67% left and the rule asked for 95%, so AgentBridge routed to Antigravity.</sub>

```bash
# on RATE_LIMITED, try the next agent
ab ask codex "Refactor the auth flow" --fallback claude,pi,ollama:qwen2.5-coder:14b

# require 30% quota left on the primary, 15% on agy, 20% on codex
ab run claude "Implement the change" --permissions edit --min-remaining-percent 30 \
  --fallback 'agy@15:gemini-4-hydrogen-low,codex@20,ollama:qwen2.5-coder:14b'

# pause until Claude has 95% quota again (up to 5 hours), then run
ab run claude "Review the release" --min-remaining-percent 95 --wait-for-quota --max-quota-wait 18000
```

- HTTP 429/529 and provider quota errors map to `RATE_LIMITED`. Change the triggers with `--fallback-on`.
- Measured quota exists for Claude, Codex, Antigravity and, conditionally, Gemini OAuth ([support matrix](docs/PROVIDER_QUOTA_SUPPORT.md)). Unknown quota never counts as available.
- Without a quota flag or `@N` threshold, only errors trigger fallback. `--wait-for-quota` alone defaults the primary threshold to 20%.
- A run is not retried on another agent after tools already ran under `edit` or `full`, because work may be half applied. The result reports `fallback: { used, attempts, contextLost }`.
- The same policy exists in the library, the proxy and the MCP tools. From an agent it is the `quotaPolicy` argument (`minRemainingPercent`, `waitForReset`, `maxWaitMs`) plus `fallback`, and `check_quota` for deciding by hand.

## Install

```bash
npm install -g @rodolfonobrega/agentbridge     # provides `ab` and `agentbridge`
# or, without installing:
npx @rodolfonobrega/agentbridge setup
```

You need at least one supported agent CLI installed and logged in, or a reachable Ollama server. Missing agents are skipped. To build from source: `git clone`, then `npm ci && npm run build && npm link`.

```bash
ab setup            # finds installed agents, installs the MCP bridge and skill, sets a permission ceiling
ab doctor           # checks each CLI, login and model list; add --live for one tiny real call per agent
ab ask claude "Reply with exactly: PONG"
```

To update, run `ab update`. It updates the package and the skill and subagent files AgentBridge installed, so they stay on the same version. Details: [docs/EXAMPLES.md](docs/EXAMPLES.md#updating).

## Command line and library

The same power without an agent in the middle:

```bash
ab ask claude "Review src/auth.ts for security bugs"
ab ask codex  "Write tests for it" --permissions edit
ab ask claude "Large refactor" --fallback codex,pi        # the next agent takes over on a rate limit
ab race "Fix the flaky test" claude:haiku codex opencode   # first accepted answer wins
ab plan claude "Design a token refresh flow for the API"   # read-only plan
```

```js
import { ask, race, fanout } from '@rodolfonobrega/agentbridge';

const r = await ask('claude', { prompt: 'Say hi', model: 'haiku' });
console.log(r.text, r.usage, r.sessionId);

const { winner } = await race(['claude:haiku', 'codex', 'opencode'], { prompt: 'Name three primes' });
const { results } = await fanout(['claude:haiku', 'codex'], { prompt: 'Review src/auth.ts' });
```

| I want to | Use |
|---|---|
| Ask one agent | `ab ask <agent> "..."`, `ab run <agent> "..." --stream` |
| Limit cost and time | `--max-cost`, `--max-tokens`, `--max-time` |
| Keep my working tree safe | `--worktree`, `ab checkpoint create\|list\|diff\|rollback` |
| Continue a chat in another agent | `ab handoff <session> --to <agent>` |
| Use separate logins | `ab account ...` (isolated config per login) |
| Share project conventions | `ab memory ...` (injected into prompts) |
| Watch what is running | `ab ps`, `ab top`, `ab stats`, `ab ui` |

Every command and option: [docs/REFERENCE.md](docs/REFERENCE.md). Copy-paste recipes: [docs/EXAMPLES.md](docs/EXAMPLES.md).

### Agents calling agents (MCP bridge)

`ab install <target>` registers the MCP server with Claude Code, Codex, OpenCode, Antigravity, pi, Cursor, VS Code, Zed, Windsurf or Claude Desktop (`ab install all` for every installed one). `ab setup` does this for you.

- The host agent gets `ask_<agent>` (blocking) and `dispatch_<agent>` (returns a run id), plus `wait_run`, `check_run`, `cancel_run`, `check_quota` and others.
- Install scope defaults to the current project; `--scope user` installs globally.
- Delegation depth is capped by `AGENTBRIDGE_MAX_DEPTH` (default 2). A subagent never exceeds its caller's permissions.
- `wait_run` blocks for at most 30 seconds per call. A wait timeout does not stop the run; poll until `done`, `error`, `lost` or `cancelled`.
- Subagents do not inherit the host's MCP servers or skills by default ([README_AI.md](README_AI.md#6-harness-isolation-mcps-skills--tool-readiness-check)).

## Key concepts

- One option set for every agent. `model`, `effort`, `permissions`, `cwd`, `timeoutMs`, `systemPrompt`, `jsonSchema`, `session`, `mcpServers`, `env`, `extraArgs`, `fallback`, `mode`, `compaction`, `disallowedTools`. Each adapter maps them to the CLI's own flags. An option an agent cannot honor is reported as an error, never silently dropped.
- Permissions. `read-only` (default), `plan`, `edit`, `full`. `edit` changes files but runs no shell commands; `full` is for tasks that must run commands. An operator-set ceiling bounds everything, subagents included. Enforcement differs by agent and `read-only` is not an operating-system sandbox ([harness validation](docs/HARNESS_VALIDATION.md)).
- Sessions. `ephemeral` (default for the CLI, MCP, library and proxy), `new`, `continue` and `fork` where the agent supports it. Ephemeral runs write nothing to the agent's own history. Use `--session new` for follow-ups, or set `AGENTBRIDGE_DEFAULT_SESSION=new`.
- Output and errors. Streaming events (`text`, `tool`, `usage`, `fallback`) and a final result (`text`, `sessionId`, `usage`, `model`, `structured`). Failures are typed: `NOT_INSTALLED`, `NOT_LOGGED_IN`, `TIMEOUT`, `ABORTED`, `BAD_OPTION`, `RATE_LIMITED`, `AGENT_FAILED`.
- Telemetry stays local. Runs, tokens, cost and context pressure are stored under `~/.agentbridge/`.

## Supported agents

| Agent | Permissions enforced by | Sessions | Network and web tools |
|---|---|---|---|
| Claude Code | CLI permission modes | new, continue, fork, ephemeral | `WebSearch`/`WebFetch` in all modes |
| Codex | CLI sandbox modes | new, continue, fork, ephemeral | Blocked in `read-only` and `edit`; `full` unrestricts |
| OpenCode | AgentBridge and CLI | new, continue, fork, ephemeral | `webfetch`/`websearch` in all modes; shell needs `full` |
| Antigravity (`agy`) | AgentBridge (private HOME, deny rules) | new, continue, ephemeral | Web fetch in all modes; shell needs `full` |
| pi | AgentBridge (tool denylist) | new, continue, fork, ephemeral | Enabled by default |
| Ollama and HTTP endpoints | Plain chat, or a harness (`--harness claude\|pi`) for tools | emulated | None unless a harness is used |

Also included, less exercised: Cursor, Grok, Gemini, Devin and generic ACP agents work through their CLIs when installed. They accept `new` and `ephemeral` sessions only, and reject `offline`, `compaction` and `disallowedTools`. Their live test suites run only when the CLI is present, so treat them as less proven than the table above.

OpenCode v2 is detected by major version (v1 uses `opencode serve`; v2 uses `opencode run --standalone --format json`). Pass `--offline` to disable network tools where the harness allows it. Details: [docs/REFERENCE.md](docs/REFERENCE.md#web-search-tools-and-network-permissions-across-agents--modes).

## Security and privacy

- Local only. No remote analytics. History, stats and checkpoints live under `~/.agentbridge/` and in your repository. The only network traffic is what the agent CLIs and your endpoints send to their providers.
- Loopback by default. The dashboard and proxy bind to loopback, check the `Host` header against DNS rebinding and accept an optional bearer token (`--token` or `AGENTBRIDGE_TOKEN`).
- Conservative defaults. Permissions start at `read-only`; widening is explicit. The attestation key reaches subagents through the environment only, never on disk or in argv.
- Process supervision. On timeout or abort the whole process tree is killed.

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
