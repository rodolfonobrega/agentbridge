# Harness permission and compatibility guide

Permission options map to provider-specific CLI controls. Their behavior and limits differ by harness; this guide summarizes the supported mappings and points out where a mode does not provide a strict system-level boundary.

## Permission controls

AgentBridge's `read-only`, `plan`, `edit`, and `full` values are normalized requests. The exact enforcement comes from each harness. A permission ceiling limits what AgentBridge accepts from a caller, but it does not turn every provider into an operating-system sandbox.

| Harness | Requested mode/control | Verification and limits |
|---|---|---|
| Claude Code | `full` maps to `bypassPermissions`; optional `dangerouslySkipPermissions` adds `--dangerously-skip-permissions` and requires explicit `full`. Restricted modes use tool restrictions. | Provider configuration and hooks remain outside a blanket OS isolation guarantee. |
| Codex | Native sandbox modes for restricted/edit runs; `full` uses unrestricted sandbox mode. Optional `yolo: true` / CLI `--yolo` requests native bypass and requires explicit `full`. | `--yolo` is Codex-only. |
| OpenCode | `full` configures native `allow` permissions and answers permission requests once. | Behavior depends on the installed OpenCode version and its configuration. |
| Antigravity (`agy`) | `full` uses `--dangerously-skip-permissions`; restricted execution uses AgentBridge's disposable profile and deny rules. | Project-level MCP/hooks can initialize before the permission rules; restricted runs in affected projects are rejected. |
| Pi | Restricted modes filter tools; `full` allows its tool set. There is no dedicated native YOLO flag. | Tool filtering is not an OS process sandbox. |
| Grok | `full` requests `--permission-mode bypassPermissions`; `plan` requests `plan`, and other non-full modes explicitly request `default` to avoid inheriting a stored bypass. Output uses `--output-format streaming-json`. | `default` does not guarantee strict read-only/edit isolation. |
| Cursor | Uses `cursor-agent --print --output-format stream-json`; `read-only` maps to `--mode ask`, `plan` to `--mode plan`, and `full` to `--force`. | Mappings follow [Cursor CLI parameters](https://cursor.com/docs/cli/reference/parameters) and [output formats](https://cursor.com/docs/cli/reference/output-format). |
| Gemini CLI | Uses `--output-format stream-json`; `full` adds `--yolo`, while non-full modes explicitly request `--approval-mode default`. No native `--cwd` or `--system` flag is passed; spawn working directory is supported, and a requested `systemPrompt` is rejected. | Mappings follow [headless mode](https://geminicli.com/docs/cli/headless/), [configuration](https://geminicli.com/docs/reference/configuration/), and the [official non-interactive event snapshot](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/__snapshots__/nonInteractiveCli.test.ts.snap). |
| Devin | Uses `-p` with a positional prompt; `full` adds `--permission-mode dangerous`, other permission levels use `normal`. Output is treated as plain text. Working directory is set through process spawn options rather than a native `--cwd` argument; `systemPrompt` is rejected. | Mappings follow [Devin CLI commands](https://docs.devin.ai/cli/reference/commands) and [permission modes](https://docs.devin.ai/cli/reference/permissions). |

Grok, Gemini, and Devin's non-full permission modes do not provide an AgentBridge-enforced filesystem/process sandbox. Prompt guidance or the provider's native mode/default may reduce actions, but should not be treated as a hard boundary. Cursor's ask/plan modes and the controls in other harnesses are also not a blanket guarantee against side effects from provider configuration, hooks, MCP servers, or subprocesses.

The CLI protocol and feature set can change. Recheck the installed command's help and its official documentation when updating an adapter; do not copy flags between harnesses. In particular, AgentBridge's `--yolo` option remains Codex-only. For quota reader availability and limitations, see [Provider quota support](PROVIDER_QUOTA_SUPPORT.md).

## Compaction and deny list

`compaction` (`--compact-window` for `windowTokens`, `--no-auto-compact` for `auto: false`) and `disallowedTools` (`--disallowed-tools a,b`) are rejected, not ignored, when the harness has no switch for them.

| Harness | `compaction.auto` | `compaction.windowTokens` | `disallowedTools` |
|---|---|---|---|
| Claude Code | yes | yes | yes (CLI tool names) |
| Codex (exec) | yes | yes | no (rejected) |
| Codex (app-server) | no (rejected) | no (rejected) | no (rejected) |
| OpenCode (v1 and v2) | yes | no (rejected) | yes |
| agy | no (rejected) | no (rejected) | yes (`command(*)`, `write_file(*)`) |
| pi | yes | no (rejected) | yes |
| Cursor, Grok, Gemini, Devin, ACP, HTTP endpoints | no (rejected) | no (rejected) | no (rejected) |

`windowTokens` must be an integer of at least 10000. Codex has no native off switch, so `auto: false` is emulated with a `model_auto_compact_token_limit` value above any window. `disallowedTools` can only narrow what `permissions` allows; it never widens it.

`mode: "plan"` and `mode: "advisor"` (CLI `--mode`, `ab plan` / `ab advise`) only narrow permissions: `plan` caps at `plan`, `advisor` caps at `read-only`. Both force `ephemeral` and prepend the ROLE prompt. They are available on every harness because the cap and prompt are applied by AgentBridge before the adapter runs, even when the harness itself has no plan mode.

## History isolation and background services (verified 2026-12-08)

Default calls from the CLI and MCP bridge use `session: ephemeral`. Measured on Windows with the real CLIs, in a fresh temp cwd, before/after the run (`npm run smoke:live` repeats this):

| Agent | Default (`new`) writes to the agent's own history | `ephemeral` | Mechanism |
|---|---|---|---|
| claude | yes: `~/.claude/projects/<cwd>/<id>.jsonl` | nothing | `--no-session-persistence` |
| codex (`exec`) | yes: `~/.codex/sessions/.../rollout-*.jsonl` | nothing | `--ephemeral` |
| agy | never in the real home (private `HOME`); `new` persists only in `<AGENTBRIDGE_HOME>/agy-store` | nothing | no store is linked into the private home |
| pi | n/a | not measured: no logged-in provider on the test machine | `--no-session` |
| opencode | `--archived` + `opencode session delete --standalone` (v2); session deleted after the run (v1) | verified live on v2.4.6 (`npm run smoke:live`) | session deleted after the run |

Background services (do we need `--no-daemon`?):

- **claude**: `claude daemon status` stays `not running` after `-p` runs. Nothing to disable.
- **codex exec**: `--no-daemon` exists only on the top-level `codex` command; `codex exec` rejects it and runs in-process (it only talks to a shared app-server if `--remote` is passed). The `codex app-server` transport spawns its own private stdio server and does not attach to `~/.codex/app-server-daemon`.
- **opencode v2**: `opencode run` attaches to a shared background service (`opencode service status`) unless `--standalone` is passed. The adapter detects the major version: v1 uses its own `opencode serve`; v2 uses `opencode run --standalone --format json` with config injected via `OPENCODE_CONFIG_CONTENT`, so it never touches the shared service. The user's global `agentbridge` MCP entry is force-disabled for delegates (it is usually configured with full permissions and would let a read-only delegate escape).
- **agy / pi**: no background service.
