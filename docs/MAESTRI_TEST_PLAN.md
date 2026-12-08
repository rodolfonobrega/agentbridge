# Maestri cross-harness test plan

Goal: every harness runs in its own Maestri terminal with the *installed* AgentBridge (current build, `ab update` run so skills match) and exercises every other harness through it. Cheap models only.

Harnesses and models: claude `haiku` · codex `gpt-6-luna` · agy `gemini-4-hydrogen-low` · pi `meta/muse-ember` · opencode `opencode/deepseek-v4.1-flash-free` (blocked while the free tier is exhausted; mark SKIP, not PASS).

## 0. Preflight (once, outside the terminals)
- P1 `npm run build`, `npm test` green; global install of the local build; `ab update` refreshed skills in every harness (versions equal).
- P2 each harness logged in: `ab ask <agent> "Reply PONG"`.

## 1. Per terminal (each harness as the *caller*)
- C1 skill present and current (`agentbridge-delegate` version == package version); the harness lists/uses it.
- C2 MCP bridge connected (tools ask_*, dispatch_*, wait_run, check_run, cancel_run, list_runs, send_message, check_messages visible).
- C3 ask each *other* harness (matrix below) and get the answer back.
- C4 dispatch + wait_run + check_run + cancel_run against one other harness.
- C5 nested depth: A -> B -> C returns; the depth guard refuses a deeper chain.

## 2. Pair matrix (caller -> callee), each cell: ask returns PONG, no entry left in callee history
claude, codex, agy, pi, opencode: 5x4 = 20 cells. Known: agy->codex on Windows needs permissions:"full".

## 3. Option controls (per callee, from any caller)
- O1 model switch (`model`) and effort (`effort` low/medium/high/xhigh/max; `ultra` must be BAD_OPTION; opencode `#variant`).
- O2 permissions: read-only cannot write, edit/full can; callee cannot widen through the nested bridge (ceiling).
- O3 `disallowedTools` (claude Bash, agy command, pi, opencode); codex/endpoint/acp refuse.
- O4 `skills:true/false`: skills hidden by default, visible when asked.
- O5 `mcpPassthrough` allowlist: narrow only; offline blocks.
- O6 `compaction`: auto:false and windowTokens accepted by claude/codex; auto by pi/opencode; agy refuses.
- O7 session modes: ephemeral (no id, no history), new, continue, fork; AGENTBRIDGE_DEFAULT_SESSION=new.
- O8 `jsonSchema` result + repair turn; `systemPrompt`; `timeoutMs`; `fallback` on RATE_LIMITED.
- O9 `mode: plan` and `mode: advisor` (`ab plan`, `ab advise`): read-only/plan clamp, role answer, cannot be widened by passing permissions:"full".

## 4. Bridge algorithms
- D1-D10 from docs/ACCEPTANCE_CRITERIA.md (dispatch, idempotencyKey, wait cap, cancel, lost, depth, mailbox) run from a non-claude caller too.
- F1 fanout and race across 3 harnesses; quota/routing commands.

## 5. Surfaces
- X1 `ab serve` proxy: OpenAI chat/responses and Anthropic messages for claude/codex/agy/pi/opencode (non-stream + stream).
- X2 `ab ui`: runs from the terminals above appear (agent, model, tail, cost), `npm run ui:visual`.
- X3 `ab update` idempotent, keeps .bak, refreshes skills for all harnesses.
- X4 `ab models <agent>`, `ab sessions`, `ab ps`.

## 6. Reporting
One table: cell id, harness, result (PASS / FAIL / SKIP + reason), evidence. Separate live-verified, fake-CLI-verified, and blocked (opencode quota, pi nested sandbox, etc.). Failures become bugs fixed before release.
