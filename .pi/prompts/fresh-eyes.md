---
description: "Fresh-eyes Pi review of one build before its PR (scripts/pi-runs.ts --fresh-eyes; not a strong-model review)"
argument-hint: <issue number>
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree detached at the exact reviewed SHA from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

Review the build of issue #$1 on branch `$BRANCH` in worktree `$WORKTREE`, with fresh eyes, before it becomes a PR.

Read `.claude/agents/build-reviewer.md` now, in full, and follow it exactly, with these changes, which win over it:

1. **You are a Pi fresh-eyes reviewer, not a strong-model reviewer.** Your pass never counts as the strong-model review (`review-builds`); say so in your report if it matters. Never mark code as reviewed by a strong model.
2. **You have read and bash tools only.** Don't edit tracked files, commit, push, open or merge PRs, or change GitHub. If you need a throwaway test or probe, write it under `/tmp` and delete it before you finish.
3. **Never wait for anyone.** Nobody can answer a question until you end.
4. **Your final message** starts with exactly one of these lines, then the findings from `build-reviewer.md`:
   - `REVIEW: pass`
   - `REVIEW: fix (<count>)`
