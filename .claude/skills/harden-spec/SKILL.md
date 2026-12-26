---
name: harden-spec
description: 'Turn a Ready Tactus issue into an Agent brief that a cheap model (DeepSeek via Pi) can build without judgment calls, by verifying every contract against the code, resolving every decision, and writing the acceptance tests up front. Use when the operator says "harden #N", "brief #N", or "prepare the next issues for Pi".'
argument-hint: <issue number> [more issue numbers]
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

# Harden a spec for a cheap builder

The builder will be a cheap model. Assume it:
- follows instructions literally and fills any gap with a confident guess;
- doesn't know the domain, and reads everyday meanings into domain words;
- will re-derive a rule inline rather than find the canonical function;
- stops reading long documents early.

So the brief must leave **nothing to judge**. Every name, path, signature, and decision is settled, and every acceptance criterion is a test that already exists. Your job is to do all the thinking the original spec delegated: "use the real names", "if X doesn't export Y", "adapt to drift", "keep the semantics".

## Pick the tier

| Tier | When | What it holds |
|---|---|---|
| **Light** | `type:task` or `type:bug`, at most about 5 files, with none of the Full tier's triggers. The default when the driver briefs. | The goal, the files, the canonical functions to call, the signatures the tests import, and acceptance tests run once on `main`. No steps, no fix text, no reference build. |
| **Full** (steps 1–7 below) | Anything labeled `migration`, `sensitive-data`, or `contract-change`; row-level security, permissions, or redaction; exact text for a protected path; a new control (a lint rule, a type guarantee); or the operator asks. | Everything below. |

Honest-onions found that a cheap model builds well from a goal, a contract, and tests, and that writing the code into the brief only moves the work to the strong model. The Full tier stays for what's costly to get wrong here: tenancy, privacy, and schema.

**Light tier, start to finish:**
1. Do step 1 (the gate). Read the issue and the code it names. Name the canonical functions the builder must call.
2. Settle every decision the spec leaves open.
3. Write the acceptance tests to `specs/<n>/<name>.test.ts`, by step 5's rules, without the reference build and the red-team. Cover the issue's criteria, the tenancy case, and the case that must not change.
4. In a scratch `git worktree`, copy each to its target and run it once on `main`: a new-behavior test must fail at its own assertion, or at a missing export that **Contracts** names. Then run typecheck and lint there: every error must come from such an export. Throw the worktree away.
5. Write the brief: the structure in step 6, headed `## Agent brief (light)`, with only **Read**, **Files**, **Contracts** (omit it when the tests import nothing new), **Reuse**, **Acceptance tests**, **Stop and ask if**, and **Commit**, after a one-sentence **Goal**.
6. Land it (step 7).

`pnpm agent:merge` checks each PR against its brief (`scripts/review-check.ts`) and holds one that doesn't match. So put in the **Contracts** fence only lines the code will hold word for word, describe a Zod shape in prose, lead old and new text with "Replace:" and "With:", and name every file the build changes under **Files**.

## Run by the driver
When `/drive` runs this skill, nobody is there to say yes (ADR-020, "The driver"):
- Skip every "show the operator" and "get a yes". A conflict with an ADR, or a decision that is the operator's, goes to a `needs-operator` label on the issue with your question; then brief something else.
- Land the specs through a PR from branch `specs/<n>-<m>-<id>`, merged when CI is green, before you add the briefs to the issues.
- `packages/audience/`, `apps/api/src/auth/`, `infra/`, and the harness are refused to an unattended Pi, whatever the brief says: don't brief those issues.

# The Full tier
Do one issue at a time. For each issue:

## 1. Gate
- `pwsh scripts/agent-queue.ps1 -Blocked`, `gh issue view <n>` (the body), and `gh issue view <n> --comments`. Outside a terminal, `--comments` prints only the comments: nothing at all when there are none. Harden only issues that are Ready, Executor = Agent, and **have every blocker closed**. Contracts can't be verified against unlanded code. If blockers are open, say so and skip the issue.
- Skip `external` issues.
- If it already has `agent-brief`, check whether `main` has moved under the brief (step 2); refresh the brief or leave it.

## 2. Verify against the code at `origin/main`
- Read the issue, its parent epic, and each blocker's closing commit (`git log --grep "Closes #<b>" --stat`, then `git show` the relevant parts).
- For **every** symbol, table, column, file, and package the spec names or assumes, grep for it and record the real name, path, and signature. Where the spec says "assumed contracts", replace each assumption with what actually landed.
- Read the canonical rule functions the work depends on (`.agents/skills/tactus-domain/SKILL.md` lists them). Name exactly which ones the builder must call.
- Check the spec against AGENTS.md hard rules, the ADRs it cites, and `docs/domain-model.md`. On a real conflict, **stop and ask the operator**; don't paper over it.
- **Find what the change will break.** Grep existing tests, fixtures, and migrations for values the new constraint, trigger, or rule forbids. Name each breakage in the brief, along with the exact fix, or the builder will either stall or "fix" your new code. (#58: a new trigger turned an existing test's `23514` into `P0001`.)
- **Then run the suite against the change; grepping isn't enough.** On a scratch branch, apply the new migration (or the minimal code the change needs), run `pnpm verify` over the affected packages, and put every failure in the brief, with its fix. A `BEFORE` trigger fires ahead of CHECK constraints, so it also changes the error for values that were already invalid. #58's brief fixed the `'live'` insert and missed the `'closed'` one beside it; the builder had to stop and ask.
- **Probe environment assumptions** that tests will rely on (role privileges, locks, settings, what counts as a write) with a throwaway `dbTest`, then delete it. Don't hand the builder a test technique you haven't seen work.
- **Note when a package can't use a helper.** For example, `@tactus/test-db` can't import `@tactus/observability`, so it can't use `canary()`.
- **Protected paths** (AGENTS.md) that the work must touch: give the builder the exact text to add. The guard will ask the operator, who approves verbatim text, not a judgment.
- Anything that's the operator's to do (editing other issues, accounts) goes in an "Operator, after landing" line, never in the builder's steps.
- **A harness line the change makes stale or needs** (a skill under `.agents/skills/`, an `AGENTS.md` command row) goes in the brief's **Docs** with exact text, like any other doc. In honest-onions, #17 put a skill line under "Operator, after landing"; the operator handed it back to the builder, which wrote its own wording in a second commit after another round trip.

## 3. Decide everything
Turn every conditional, option, and judgment in the spec into a decision. Record any decision that goes beyond the spec under "Decisions made while hardening", and post those as an issue comment too.

## 4. Size
The brief must fit about 8 steps and about 12 files. If it doesn't, propose a split to the operator (new issues, blocked-by links) instead of writing a brief.

## 5. Write the acceptance tests
- Write real Vitest files to `specs/<n>/<name>.test.ts`. Each file's first line is `// Target: <repo path where the builder must git mv it>`. Write them **as they'll exist at the target**: imports relative to the target path, the real fixtures from `@tactus/test-db/fixtures`, and the real helpers.
- Cover every acceptance criterion, the tenancy and privacy cases, time boundaries, and each rejection code. Name each test after its criterion.
- Assert behavior through public exports only, so the builder has room to implement.
- **A test that holds a transaction open releases it in a `finally`**, then awaits the held promise with `.catch(() => undefined)`. These tests fail first against a half-built implementation, and a failed assertion that skips the release leaves the transaction open. (#58's concurrency tests did that, and `pnpm verify` hung for 20 minutes until `freshDb` cleanup learned to time out.)
- **Assert errors the way existing tests do.** A Postgres error that `runCommand()`'s `mapError` doesn't translate stays wrapped by Drizzle, so its SQLSTATE is on `.cause`: `rejects.toMatchObject({ cause: { code } })`, as in `packages/test-db/src/policy-binding.test.ts`. #58's lock tests expected `code` on the error itself, and the builder changed shared error mapping to fit them.
- **Raw SQL in a test runs with that role's privileges.** `tactus_app` can't execute `public.tactus_now()` (0006 revokes it); use `current_setting('tactus.now')::timestamptz`. #58's app-role cases all died with `42501` before reaching the trigger they tested.
- **Prove the tests against a reference implementation before you publish.** On a scratch branch, `git mv` the tests to their targets and build the brief yourself, quickly, from its own contracts, SQL, and steps. Run `pnpm verify` until it passes. Every change you needed beyond the brief is a bug in the brief or the tests: fix it there. Then throw the branch away, and commit only `specs/<n>/`. Compiling the tests against unbuilt symbols isn't enough: all four of #58's spec bugs (the `'closed'` insert, the unreleased lock, `tactus_now()` as the app, and the `.cause` code) compiled fine and failed only at run time, each costing the operator a round trip. `specs/` is outside every typecheck and test glob, so committing it keeps CI green.
- **A step's check must be able to pass at that step.** Once step 1 moves the specs into place, `pnpm verify` fails on their typecheck and lint until every export they import exists. So a check before then names something narrower: "`pnpm vitest run <existing test>` passes, and typecheck fails only in the moved spec". In honest-onions, #39's step 3 said "`pnpm verify` passes" with the spec already moved, and the builder had to judge what to check instead.
- **A test that loops or skips must show it ran.** When a test iterates over fixtures or rows, or `continue`s past cases it can't judge, assert how many it checked (at least one), or a data change can make it pass vacuously.
- **A claim that one check accepts at least what another does is tested by generating inputs, not by listing them.** A hand list covers only the cases its author thought of. (Honest-onions #17's JSON Schema patterns were checked against 15 hand-picked strings; the generated test came later, in review.)
- **Red-team every control before you publish.** When the issue adds a guard, such as a lint rule, a type-level guarantee like `Message<M>`, redaction, or a tenancy or auth check, tests drawn from the spec's own examples cover only what its author thought of. And when the brief gives the code verbatim, the builder copies it byte for byte, so this pass is the only critical read the code gets before it lands. Try to get a forbidden value past the guard, and **run** each attempt: a probe file under `tsc --ignoreConfig --strict`, or snippets fed to ESLint's `Linter`. Try:
  - every expression that can reach the guarded slot: a conditional with one allowed and one forbidden branch, an inferred generic, `const` or alias indirection, spreads, and options objects (`cause`, `details`);
  - writes after construction: `Object.assign(x, { message })`, `x.message = …`, a subclass's class field;
  - the guard's exemptions: grandchild and generic subclasses, renamed imports;
  - malformed input to every parser the check calls: it must return a verdict, never throw (honest-onions #137: a Zod `refine` that called a throwing parser made `safeParse` throw);
  - the consumer: read what it actually emits (for error rules, `redact()`'s `#error`) and find each path to that field that skips the check.

  Each attempt that gets through becomes an invalid test case, a fix to the contract, or a "Known limits" line the operator approves. #104's type tests and #163's 74 cases all passed, yet `log.info(cond ? 'saved' : \`no member ${email}\`)` compiled, and `Object.assign(new Error('x'), { message: email })`, the idiom the docs recommend, linted clean (#164, #165).

## 6. Write the brief
Append it to the issue body with `gh issue edit <n> --body-file <file>`. Keep the original spec above it, unchanged, followed by a line `---`. Use exactly this structure:

```markdown
## Agent brief
Hardened against `<short sha of origin/main>` on <YYYY-MM-DD>. This brief wins over anything above it.

**Read** (in full, before planning):
- `.agents/skills/tactus-domain/SKILL.md`
- `.agents/skills/<other skills this needs>/SKILL.md`
- `<canonical example file to copy the shape of>`: <why>
- `<doc path>#<anchor>`: <only if truly needed; say which paragraph>

**Files**
- create: `<path>`: <what goes in it>
- modify: `<path>`: <what changes>
- move: `specs/<n>/<file>` → `<target>`
- do not touch: <anything nearby that's tempting but out of scope>

**Contracts** (exact; copy them):
```ts
<every new exported type, const list, Zod schema, and function signature>
```

**Reuse; don't re-derive:** `<fn>` from `<@tactus/pkg>` for <rule>; …

**Steps**
1. <one small, checkable action, naming its files>. Check: `pnpm verify` passes, or "tests in X now compile".
2. …

**Acceptance tests:** `specs/<n>/…` (N tests). All must pass unmodified. Also: <any criterion only a screenshot or manual step can show>.

**Traps**: specific ways a literal reader would get this wrong:
- <e.g. "expected" means on_roster at the event's starts_at, not "has RSVP yes">
- …

**Docs:** <exact sections to update: package README section, domain-model "Built" note, invariant list>.

**Stop and ask if:** <conditions specific to this issue>, plus the AGENTS.md list.

**Commit:** `<title> (#<n>)`. Labels to confirm: <migration / sensitive-data / contract-change>.

**Operator, after landing:** <edits to other issues, account steps; omit if none>
```

Also give the builder **exact SQL** for every custom migration, and **exact text** for every doc or protected-path edit. Exact text costs you a few lines, and paraphrased instructions are where cheap builders drift.

## 7. Land the brief
- Show the operator the brief and the test list, and get a yes before writing to GitHub.
- Commit `specs/<n>/` as "Acceptance tests for #<n> (agent brief)", with the Co-Authored-By trailer, on branch `specs/<n>-<id>`, and merge it through a PR once CI is green.
- Append the brief: `gh issue view <n> --json body --jq .body > /tmp/body.md`, append the brief file, then `gh issue edit <n> --body-file /tmp/body.md --add-label agent-brief`.
- Tell the operator what you decided and which traps you think are most likely, in a few lines.
- If you amend a brief after a builder has started on it, the builder won't re-read the issue. Record the update on GitHub and request a fresh build of the new revision.

## Writing style for briefs
- Imperative, concrete, one fact per bullet. Name files and symbols in backticks. No "consider", "ideally", "if appropriate", or "as needed".
- Prefer "call `effectiveRosterCategory()`" over "determine whether the person is on the roster".
- Never assume the builder remembers anything from another issue. Repeat what it needs.
