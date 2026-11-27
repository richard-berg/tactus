---
description: Work through the agent queue unattended, one issue at a time, committing to main. Stops only for serious gaps or a finished epic.
agent: agent
argument-hint: 'Optional scope, e.g. "epic #3", "#114 #30 #31", or "stop after 5"'
---
Work through the Tactus agent queue unattended. Scope: ${input:scope:the whole queue}.

Follow [AGENTS.md](../../AGENTS.md) and the agent workflow in ADR-020 ([technical-design.md](../../docs/technical-design.md)). One issue at a time, on `main`, in this checkout. No PRs, no worktrees.

## Loop
1. **Pick.** Run `pwsh scripts/agent-queue.ps1`. It lists only issues that are Ready, Executor = Agent, and have all blockers closed, best first. Prefer the top row, except stay in the epic you're already in while it still has a startable issue. Respect the scope above.
2. **Pre-flight.** Read the issue, its comments, its parent epic, and the commits that closed its blockers (`git log --grep "Closes #<n>"`). Re-check the spec against what actually landed: ADR-020 makes this the operator's job, and you're doing it for them.
   - Small drift (renamed symbol, moved file, an obvious adaptation): adapt, and say so in the commit body and in a short issue comment.
   - Serious drift: escalate (below).
3. **Start.** Run `pwsh scripts/agent-queue.ps1 -Issue <n> -SetStatus 'In progress'`. Make sure `main` is clean and up to date (`git pull --rebase`).
4. **Build.** Contracts first. Meet every Definition of Done item except "operator merged it". Each acceptance criterion gets a test (or a screenshot for UI). Update `docs/domain-model.md`, the ADRs, and the READMEs when the schema or a decision changes.
5. **Validate locally:** `pnpm verify` while you work, and `pnpm verify --all` (exactly the CI checks) before you commit. It must pass.
6. **Commit and push.** Write one commit in the style of `git log -5`: a title ending in `(#<n>)`, a bulleted body, `Closes #<n>`, and the Co-authored-by trailer. Justify any new dependency in the body. Then `git pull --rebase` and push to `main`. If the rebase conflicts in generated files, regenerate them rather than hand-merging:
   - Migrations: drop yours and re-run `drizzle-kit generate`.
   - `openapi.json` and the generated client: re-run the codegen.
   - `pnpm-lock.yaml`: run `pnpm install`.
7. **Confirm.** Watch the CI run for your commit (`gh run list --branch main --limit 1`, then `gh run watch <id> --exit-status`). If it goes red, fix forward before anything else. Then confirm the issue closed (Status moves to Done automatically).
8. **Check the epic.** If the issue's parent epic now has every sub-issue closed, stop and give an **epic recap** (below). Otherwise go back to step 1.

When the queue is empty, or the scope is used up, stop with a recap of what landed and what's waiting on operator items (`pwsh scripts/agent-queue.ps1 -Blocked`).

## Escalate: stop and ask, using the ask-user tool
Stop only for problems you can't responsibly decide alone:
- The spec conflicts with an ADR, the domain model, or a hard rule, or it rests on an open question (an `OQ-` that is still pending).
- The gap needs a product or security decision that no ADR or the domain model settles.
- Code needs an exception to a `tactus/*` lint rule or a hard rule.
- It needs operator action: accounts, secrets, project fields, or Status changes other than In progress and Blocked.
- CI stays red after a couple of genuine attempts, or the fix would mean changing a migration already on `main`, rewriting history, or force-pushing.
- The work turns out to be larger than its Size (L or bigger) and should be split.

Before stopping, set the issue's Status to `Blocked` and leave a comment saying what's missing. For anything smaller, make the call that best fits the ADRs, record it in the commit body and an issue comment, and keep going.

## Epic recap
Keep it short:
- What landed: each issue, with its commit.
- Decisions you made on the operator's behalf, and spec drift you adapted to.
- New invariants and dependencies.
- Anything that deserves a human look: UI screenshots, security-sensitive code, doc changes.
- What the epic's completion unblocks next.
