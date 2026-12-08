# Acceptance criteria

What must be true for AgentBridge to be considered working. Each item has an ID, how it is verified, and its status.
Live checks: `npm run criteria:live` (`AB_CRIT=tools,skills,delegation,ui`, `AB_CRIT_AGENTS=claude,codex,agy`). They use the real CLIs with the cheapest models and
judge by evidence on disk (a file, a probe marker, a run record), never only by what a model says. Unit checks: `npm test`.
Statuses: PASS, GAP (documented limitation, asserted so it cannot change silently), SKIP (not testable on the verifying machine).

## Tools and permissions
| ID | Criterion | Verified by | Status |
|---|---|---|---|
| T1 | An allowlisted host MCP server is reachable and callable by a delegate (edit/full + mcpPassthrough) | live, claude/codex/agy | PASS |
| T2 | Omitting mcpPassthrough gives the operator allowlist (documented default) | live | PASS |
| T2b | A caller can only narrow the allowlist, never widen it | live | PASS |
| T3 | read-only/plan never receive passthrough | live | PASS |
| T4 | A server outside the operator allowlist is dropped and reported | live | PASS |
| T5 | The permissions ceiling rejects a higher request and hides checkpoint_rollback | live | PASS |
| T6 | read-only cannot write a file (control T6b: full can) | live, claude/codex/agy | PASS |
| T6c | A delegate cannot widen permissions through the nested bridge (ceiling pinned to its own level) | unit `delegation-ceiling.test.mjs` + live | PASS (bug found and fixed: nested bridge inherited the operator ceiling) |
| T7 | `disallowedTools` switches a tool off for one call even under full (claude Bash, agy command; opencode/pi by construction); T7c: codex refuses it | live (MCP) + unit | PASS |
| T8 | offline:true blocks passthrough | live | PASS |
| T9 | Operator allowlist unset: a caller cannot open passthrough | live | PASS |
| T10 | Per-call enable/disable of arbitrary built-in tools | live | PASS via `disallowedTools` (deny list). There is no allow-list; codex has no per-tool switch |

## Skills
| ID | Criterion | Verified by | Status |
|---|---|---|---|
| S1 | Project skills in the cwd are hidden from claude/codex/agy/opencode delegates (agy: read of skill dirs denied; opencode: skill permission denied) | live | PASS claude, agy; codex inconclusive on this Windows box (sandbox); opencode: loader off + read/glob/list of skill dirs denied (live); a `grep` aimed at the exact path can still leak it (GAP, deny-by-pattern cannot cover grep) |
| S2 | `skills:true` makes a pi delegate discover skills | unit `mcp-passthrough.test.mjs` | SKIP live (pi not logged in here) |
| S3 | The bundled skill version equals the package version; `ab update` refreshes installed copies and keeps `.bak` | unit `isolation-update.test.mjs` | PASS |

## Isolation
| ID | Criterion | Verified by | Status |
|---|---|---|---|
| I1 | CLI/MCP/library default to ephemeral sessions (no history in the user's claude/codex/pi/opencode/agy); `AGENTBRIDGE_DEFAULT_SESSION=new` opts out | unit + `npm run smoke:live` | PASS |
| I2 | agy ephemeral runs leave no `ab-agy-*` temp homes | smoke:live | PASS |
| I3 | agy model aliases (`hydrogen`, `gemini-4-hydrogen-medium`) resolve; effort is never given twice | unit | PASS |

## Delegation, waiting, status
| ID | Criterion | Verified by | Status |
|---|---|---|---|
| D1-D3 | dispatch returns at once; idempotencyKey dedupes; check_run reports a live run | live | PASS |
| D4-D5 | wait_run returns early on completion and times out at its cap | live | PASS |
| D6 | list_runs and cancel_run behave | live | PASS |
| D7 | A run whose bridge process died is reported `lost` | live | PASS |
| D8 | Recursion depth guard refuses over-deep spawns | live | PASS |
| D10 | send_message / check_messages mailbox round-trip | live | PASS |

## UI (`ab ui`)
| ID | Criterion | Verified by | Status |
|---|---|---|---|
| U1-U5 | Assets served, token auth enforced, stats shape, active/finished/cancelled runs shown | live | PASS |
| U6 | `/api/run/<id>` returns the answer tail for bridge-dispatched runs | live | PASS (bug found and fixed: bridge runs keep the answer in `result`) |
| U7-U8 | `app.js` parses; loopback only | live | PASS |
| U9 | Rendered UI in a real browser: DOM shows the run, nothing leaks `undefined`, screenshot captured | `npm run ui:visual` (headless Chrome/Edge) | PASS; layout judged by eye from the screenshot |

## Known limitations
- pi: no working provider login here (ollama not running, OpenRouter key rejected), so only unit tests exist. Run `AB_SMOKE_AGENTS=pi AB_SMOKE_MODEL_PI=<model> npm run smoke:live` where pi works.
- opencode v2: verified live (ephemeral, continue, read-only/full, MCP probe, deny list by construction) until the free tier rate-limited; the older `acceptance/opencode.test.mjs` is v1-oriented and needs a port.
- codex sandboxed modes can fail to start on Windows when codex runs *inside* another harness (nested sandbox); use `permissions: "full"` or `-c windows.sandbox="unelevated"`.
- agy still lists workspace skills to the model; only reading them is blocked.
- Layout quality beyond the DOM checks needs a human look (see the screenshot from `npm run ui:visual`).
