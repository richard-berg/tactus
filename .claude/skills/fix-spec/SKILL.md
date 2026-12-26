---
name: fix-spec
description: 'Answer a cheap builder''s SPEC QUESTION about a briefed Tactus issue: decide whether the provided test or the brief is wrong, or the builder is, fix specs/<n>/ or the brief when they are, and write the message the operator pastes back into the build. Use when the operator says "/fix-spec <n>" or pastes a SPEC QUESTION block.'
argument-hint: <issue number> (then paste the builder's SPEC QUESTION block)
model: sonnet
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

# Answer a builder's spec question

A Light brief isn't proven against a reference build (`.claude/skills/harden-spec`), so a test bug can reach the builder. The builder then stops with a **SPEC QUESTION** block (`.pi/prompts/issue.md`): the test, the assertion, what it got, the code it depends on, and what it thinks is wrong. Your job is a quick, correct ruling, so the build continues. You are the cheap path: if the question turns out to need judgment beyond the brief, hand it up instead of deciding.

## 1. Get the facts
- `gh issue view <n> --json body --jq .body`: read from `## Agent brief` on. `gh issue view <n> --comments` for decisions made while hardening.
- The test: `specs/<n>/<file>` on `origin/main` (`git fetch -q`, then `git show origin/main:specs/<n>/<file>`).
- The code the question names, at `origin/main`. The builder's own code isn't pushed; it's in the question block.
- `.agents/skills/tactus-domain/SKILL.md` for the canonical function involved.

## 2. Reproduce, then rule
Reproduce in a `git worktree` in your scratch directory (`git worktree add --detach <scratch>/fix-<unique-id> origin/main`, `pnpm install --frozen-lockfile`), never in the shared checkout: use only your own isolated tree. Rebuild just enough of the builder's code from the block, or probe the premise directly (a throwaway test). Then pick exactly one ruling:

| Ruling | When | What you do |
|---|---|---|
| **Test bug** | The test contradicts the brief's own Contracts, Steps, or Decisions, or rests on a premise that's false on `main` (a fixture doesn't hold that row, an error has another code). | Fix `specs/<n>/<file>` so it asserts what the brief says. Never loosen it beyond the brief: a weaker assertion is a decision, not a fix. |
| **Brief bug** | The brief names a symbol, path, or text that doesn't exist or doesn't match the file, and the right one is unambiguous. | Correct the brief (step 3). |
| **Builder error** | The test and brief agree, and the builder's code is what's wrong. | Change nothing. Explain the mismatch in one or two sentences, with the line of the brief or test that settles it. |
| **Needs a decision** | Fixing it means changing behavior the brief didn't settle, an ADR, an existing test the brief doesn't name, or the operator's earlier approval. | Change nothing. Tell the operator what has to be decided and the options; a strong-model session or the operator takes it from there. |

## 3. Land a fix (test or brief bug only)
- Run the fixed spec in the worktree against whatever stub or partial code you rebuilt. It must still fail for an unbuilt feature, fail at the stub or its own assertion, and compile against the brief's Contracts.
- Commit only `specs/<n>/` with explicit paths, as "Spec fix for #<n>: <what>", with the Co-Authored-By trailer, on branch `specs/<n>-fix-<id>`. Push it, open a PR, and merge it when CI is green. In a session with the operator, ask before pushing; the driver doesn't.
- Amend the brief: append to the issue body, under the brief, a line `**Amended <YYYY-MM-DD>:** <what changed and why>` (`gh issue view <n> --json body --jq .body > <scratch>/body.md`, edit, `gh issue edit <n> --body-file <scratch>/body.md`). Never rewrite the brief's text above it.
- Remove the worktree.

## 4. Reply
Give the operator, in this order:
1. The ruling and one line of why.
2. **The message to paste into the build**, as a fenced block, written for a literal reader. For a test fix, it says how to take the new test in place of the moved one:
   ```text
   Spec fix for #<n> (<ruling>): <what changed>.
   Run: git fetch -q && git show origin/main:specs/<n>/<file> > <target path>
   Then carry on from the step you stopped at. Don't edit the test.
   ```
   For a brief fix, quote the corrected brief text. For a builder error, say what to change and which line of the brief or test settles it.
3. If the bug is a pattern a hardener could have prevented, one line naming the harden-spec rule it suggests. The operator decides whether a strong-model session adds it.
