---
name: review-builds
description: 'Adversarially review commits that a cheap builder (DeepSeek via Pi) landed from Agent briefs, then feed the findings back into the harness and open follow-up issues. Use when the operator says "review the last N commits", "review the build of #N", or for the weekly review of main.'
argument-hint: <number of commits, or issue numbers>
---

# Review cheap-builder commits

A brief leaves nothing to judge, so a build goes wrong in one of two ways: it drifts from the brief, or it follows a brief that was wrong. Check the first mechanically. Spend your time on the second.

## 1. Collect
- `git log --stat -<n>`. Each build commit names its issue as `(#n)`. The spec commit ("Acceptance tests for #n") comes before it.
- For each issue: `gh issue view <n>` (the brief is at the end of the body) and `gh issue view <n> --comments` (decisions, and any stops by the builder).
- CI for each commit by its SHA: `gh run list --commit <full sha>`. Don't trust the newest run on `main`: it's the previous commit's until GitHub starts the new one. The builders used to watch `--limit 1` and dodged that race only with an improvised `sleep`. Also check that each issue is closed and Done on the Project (`gh issue view <n> --json state,projectItems`).
- **The Pi session logs** are on the `tactus-pi-home` Docker volume. Copy them into the scratchpad (Git Bash; `MSYS_NO_PATHCONV=1` stops it rewriting the container paths), then condense each one:
  ```bash
  MSYS_NO_PATHCONV=1 docker run --rm -v tactus-pi-home:/v -v "<scratchpad, as C:/…>:/out" alpine \
    sh -c 'cp /v/agent/sessions/--workspaces-tactus--/*.jsonl /out/'
  node .claude/skills/review-builds/condense.mjs <scratchpad>/<session>.jsonl > <scratchpad>/<session>.txt
  ```
  The header gives the model, the cost, the cache-hit rate, each operator turn, every tool error, and every guard refusal. Read the whole transcript. Every stop, workaround, and operator question is a gap upstream (step 4). A long gap between a CALL and its RESULT on an edit is usually the guard waiting for the operator, so report it apart from the builder's time. When builders disagree about one instruction (honest-onions: one pushed on "ok", the next refused it), the instruction is ambiguous.

## 2. Check fidelity (mechanical)
- Every `specs/<n>/` file moved unchanged: `git show --stat -M <sha>` shows `{specs/<n> => …}` with no `+` or `-`. Any edit to a provided test is a finding, whatever its reason.
- Extract each Contract and Docs block that the brief gives verbatim into the scratchpad, and `diff` it against the committed file.
- Every file outside the brief's **Files** list, and every "Spec adaptations:" paragraph in the commit, needs a reason.
- The commit message's claims (test counts, "no runtime file is exempt") match the diff.
- Comments the builder wrote describe the code beside them. In honest-onions, #134's builder put the description of the *waiting* draws on the field that holds every rest taker, and its self-review missed it.

## 3. Review adversarially (where the time goes)
When a build matches its brief, what you're really reviewing is the brief's design. Until now, only its hardener has read that code critically.
- For every control the issue adds (a lint rule, a type guarantee, redaction, a guard, a constraint, a policy), write bypass attempts and **run** them:
  - for types, a probe `.ts` file in the scratchpad, compiled with `node_modules/.bin/tsc --ignoreConfig --noEmit --strict --target es2022 <file>`;
  - for lint rules, a temporary `*.test.ts` in the plugin that feeds snippets to ESLint's `Linter` with the rule. Delete it, then confirm `git status` is clean.

  harden-spec's "Red-team every control" step lists the forms to try.
- Read the control's consumer, such as `redact()` for error rules: what does it actually emit, and which paths reach that output without passing the check?
- Prove each fix you propose: apply it, run `pnpm -s turbo run typecheck --output-logs=errors-only` or the package's tests, then `git checkout` the file.
- Then do the usual review: AGENTS.md hard rules, tenancy, data classes, error and log text, and tests that pass for the wrong reason.

## 4. Act on the findings
- **Follow-up issues:** open one per finding, with:
  - the repro;
  - what isn't affected;
  - the verified fix, or the options the operator must decide between;
  - the size.

  Search for duplicates first (`gh issue list --state all --search …`). Use the original issue's labels, and add each new issue to the project with `gh project item-add 1 --owner richard-berg --url <url>`. Leave Status and Executor to the operator.
- **The harness:** turn a finding the brief should have caught into a step or trap in `.claude/skills/harden-spec/SKILL.md`. Phrase it as an action, and cite the issue as evidence. Prefer a mechanical gate (lint, a type, a test) over more prose for the builder. Change `.pi/prompts/issue.md` only when the builder itself went wrong.
- Add non-obvious lessons to memory (`harden-spec-lessons`).
- **Report:** fidelity and CI for each commit; then the findings, most severe first, with issue links; then the harness changes. Commit harness edits only when the operator asks.
