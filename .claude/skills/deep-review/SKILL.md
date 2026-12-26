---
name: deep-review
description: 'Go through the deep-review queue with the operator: merged PRs that touch code-owned paths or sensitive data, which a strong model has already reviewed. Interviews the operator on each, records the decisions, and files what they want changed. Use when the operator says "/deep-review", "deep reviews", or "what sensitive changes have landed".'
argument-hint: "[PR number]"
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

# Interview the operator on a sensitive change

The driver merges everything that's green (ADR-020, "Deep reviews"), so this conversation is the operator's review of the changes ADR-021 cares about. Only run it with the operator there: `scripts/driver-guard.ts` refuses its last step to the driver.

1. **Pick.** `pnpm deep-review` lists the queue. Take the PR in the argument, else those waiting for the operator, riskiest first: auth and permissions, then migrations and the audience compiler, then the rest. One still labeled `deep-review` has had no strong-model review: do that first (`.claude/skills/review-builds`, "Deep reviews").
2. **Prepare,** before you say anything: read the `## Deep review` comment, the diff, and the code on `main` today, since later work may have changed it. Check that the fixes the comment promised have landed.
3. **Explain** the change in a few sentences for someone who hasn't seen it: what it does, why it's sensitive, what the review found. Show the few lines that matter most, not the diff.
4. **Interview,** one question at a time, with your recommendation: first the comment's questions, then your own. Ask what only the operator can judge: whether the trade-off is right for a choir's data, whether the default is safe, what they'd expect to happen in a case you name. Follow up on what they answer. Never push for a yes.
5. **Record** it as a PR comment headed `## Operator review`: the decisions, in the operator's words where they matter. A decision that settles a rule goes in its ADR or `docs/domain-model.md`. For each change they want, file an issue, and ask whether to set it Ready. If something is unsafe as it stands, offer to fix or revert it now.
6. **Finish,** once the operator says they're satisfied: `gh pr edit <pr> --remove-label operator-interview --add-label deep-reviewed`. If they want to wait for a fix, leave the label and say what it waits for.

Do as many as the operator has time for, then say how many are left. The queue must be empty before the first import of real Cantori data (#83).
