# Examples

Copy-paste examples for the CLI, the library and the MCP bridge. Each uses only flags that `ab --help` and `src/index.ts` define. The full option list is in [REFERENCE.md](REFERENCE.md).

```bash
# plan and advisor (read-only, ephemeral)
ab plan claude "Design token refresh for src/auth.ts"
ab advise codex "Review this migration plan, list the risks"
ab run claude "Sketch the API change" --mode plan --model haiku --effort medium

# single runs, sessions and budgets
ab run claude "Implement cache invalidation" --model haiku --permissions edit --session new
ab run claude "Answer in the same session" --session continue --session-id <id-from-previous>
ab ask codex "Fix the flaky test" --permissions full --yolo --worktree --max-cost 0.5 --max-tokens 100000 --max-time 300
ab run opencode "Explain main.js" --stream --model opencode/deepseek-v4.1-flash-free

# structured output, deny list, compaction control
ab run claude "Return the result as JSON" --json-schema '{"type":"object","required":["name","age"],"properties":{"name":{"type":"string"},"age":{"type":"number"}}}'
ab run claude "Review without shell or writes" --disallowed-tools Bash,Write --compact-window 200000 --no-auto-compact

# parallel and multi-agent loops
ab fanout "Review src/auth.ts" claude:haiku codex --json
ab race "Summarize README.md" claude:haiku codex --concurrency 2
ab review codex claude "Add retry with backoff to the fetch logic" --max-turns 3 --strict
ab ensemble "Propose a migration plan" claude codex agy --judge claude --judge-mode synthesize
ab pipeline pipeline.json --checkpoint-each --auto-rollback

# quota checks, routing and fallback
ab quota agy --threshold 80
ab quota claude --json --account work
ab run claude "Implement the change" --permissions edit --min-remaining-percent 20 --wait-for-quota --max-quota-wait 600 --fallback codex@15

# models and maintenance
ab models agy
ab sessions prune --older-than 30d --dry-run
ab update --check
```

From an agent through the MCP bridge:

```js
// short task, blocking
const r = await ask_claude({
  prompt: "Review src/auth.ts for security bugs",
  permissions: "read-only",
  session: { mode: "ephemeral" },
});

// long task, poll in 30-second waits
const d = await dispatch_codex({ prompt: "Refactor the auth flow", permissions: "edit", timeoutSeconds: 600 });
const { runId } = d.structuredContent ?? JSON.parse(d.content[0].text);
let state;
do {
  const w = await wait_run({ id: runId, timeoutSeconds: 30 });
  state = (w.structuredContent ?? {}).state;
} while (!["done", "error", "cancelled", "lost"].includes(state));
```



## Plan and advisor modes

`ab plan <agent> "task"` returns a step-by-step implementation plan. `ab advise <agent> "question"` returns a short critical second opinion. Both are the same as `--mode plan|advisor` on `ab run`/`ab ask` and as `mode: "plan"|"advisor"` in the library and MCP tools. `plan` caps permissions at `plan`, `advisor` caps them at `read-only`, and both run ephemeral. A `--session continue` or `--session fork` with a mode is rejected.

```bash
ab plan claude "Design a token refresh flow for the API"
ab advise codex "Should we split src/auth.ts before adding MFA?"
ab run claude "Outline the migration steps" --mode plan --model haiku
```

## Updating

Run `ab update`. It updates the global package and then rewrites, with the new version's files, only the `agentbridge-delegate` skill copies and `*-agent.md` subagent files that AgentBridge installed, so package, skill and subagents stay on the same version. `ab update --check` only reports; add `--no-package` to refresh installed copies without touching the package, or `--dry-run` to preview the refresh. The previous contents are kept next to each file as `*.bak`. A plain `npm update -g` does not touch installed skills; AgentBridge warns on stderr, in interactive use, when a copy is stale, and never updates skills or agent configuration unless you run `ab update`.
