# Which checks run on a pull request?

Open the [CI workflow](../.github/workflows/ci.yml) run summary and look for the
`select` job's explanation. Only pull requests targeting `main` qualify for
reduced checks. Merge groups, pushes to `main` and PRs targeting other branches
run full CI. Keep running `pnpm verify --all` before pushing.

## How to read the selection

CI uses the [selector](../scripts/select-ci.ts) from the PR's **base revision**.
It checks both the author's changes since the merge base and the diff from the
PR event's base SHA to the merge commit under test. A rename counts as a
deletion and an addition, so both paths matter.

Every selection keeps `infra`, `action-pins`, `migrations` and script tests.
Those tests include checks on the review guidance in `README.md`, `AGENTS.md`
and `docs/technical-design.md`. [Code scanning](../.github/workflows/code-scanning.yml)
runs independently.

| Selection | Changes in both diffs | Additional checks |
| --- | --- | --- |
| Prose | Only allowlisted Markdown, including this guide, root instructions, skill files and workspace READMEs | None. Prettier ignores Markdown. |
| Tooling | Allowlisted test specs under `specs/<number>/` or local scripts such as `scripts/verify.ts`, optionally with prose | Full typecheck, lint, format and the commands structure test that checks imports in scripts |
| Affected workspaces | Only eligible `.ts`, `.tsx` or `.css` files under `src/` in existing apps or packages | All jobs, with Turbo filtering package typecheck, lint and tests |
| Full | Everything else, including docs mixed with API source, new scripts, workflows, lockfiles and shared configuration | All jobs and packages |

Prose and tooling skip the package test matrix, browser tests, Compose smoke
test and image build. Check the selector for exact filename patterns. An empty
or unreadable diff, unsupported file mode such as a symlink, or missing base
selector falls back to full CI.

Affected selection requires complete history, the base as an ancestor of the
tested merge, and every PR path present in the merge diff. Look in the Turbo
logs for the workspaces in scope. Turbo compares the base with the tested
merge and includes transitive dependents, which can bring in the entire repo.
Each test shard intersects that scope with its own filters. A shard can run
zero package tasks and still succeed. Root TypeScript, lint including hard
rules, formatting and cross-package structure checks still run.

## Reading the required checks

The required `test` job checks that `select` succeeded. For full and affected
runs it requires a successful shard matrix, with script tests in the `rest`
shard. For prose and tooling PRs to `main` it requires a skipped matrix and
runs script tests itself, plus the tooling structure test when applicable.
A failed selector, failed matrix or unexpected matrix skip fails `test`.

Check the other results separately. On a successful prose PR, `typecheck`,
`lint` and `format` show as skipped. Both `action-pins` and `migrations` should
still pass.

## Hosted CI baseline

These application PRs and their merge groups all ran full CI on 2026-12-29.
Each link shows elapsed seconds and active runner minutes for one successful run.

| Change | PR (s / min) | Merge group (s / min) |
| --- | ---: | ---: |
| #326 As-of API requests | [192 / 18.32](https://github.com/tactus-project/tactus/actions/runs/52427417807) | [182 / 16.58](https://github.com/tactus-project/tactus/actions/runs/52428598909) |
| #328 Web navigation | [257 / 18.15](https://github.com/tactus-project/tactus/actions/runs/52429844893) | [267 / 21.15](https://github.com/tactus-project/tactus/actions/runs/52430580046) |
| #329 API isolation tests | [198 / 19.20](https://github.com/tactus-project/tactus/actions/runs/52430724845) | [260 / 18.62](https://github.com/tactus-project/tactus/actions/runs/52431864980) |
| #335 Web source changes | [325 / 20.98](https://github.com/tactus-project/tactus/actions/runs/52473303320) | [339 / 20.28](https://github.com/tactus-project/tactus/actions/runs/52482278282) |

Elapsed time runs from workflow creation to the last successful job's completion,
including queueing. Active minutes sum successful jobs' start-to-finish seconds
and divide by 60, counting parallel jobs separately without billing rounding.
Separate workflows and earlier attempts are excluded. The #329 merge group
succeeded on retry after a web lint timeout. An [earlier merge group for #335](https://github.com/tactus-project/tactus/actions/runs/52474274783)
also hit a web lint timeout.

The last job was `image` or `e2e` in every run. Both still run for source-only
PRs. These samples show how much elapsed time can vary even at full scope.
They cannot establish savings from workspace filtering or predict prose PR times.

### Why #335 ran full CI

The PR changed only four web source files. But `main` advanced from the event
base (`efdd9ec3`) to the first parent (`d0456e32`) of the tested merge
(`60f1583b`). The diff from the event base to that merge also included the
Dockerfile, docs, the lockfile and a new secrets package, triggering full CI.

Both runs logged the same Turbo scopes. Times below cover each entire job.

| Job or test shard | Packages in scope | PR (s) | Merge group (s) |
| --- | --- | ---: | ---: |
| `typecheck` | All 18 | 86 | 60 |
| `lint` | All 18 | 91 | 115 |
| `commands` | `commands`, `audience` | 140 | 103 |
| `db` | `test-db` | 83 | 88 |
| `synthetic` | `synthetic` | 86 | 99 |
| `rest` | Remaining 14, including `db` and `web` | 99 | 126 |

`e2e` finished last in both runs. That job alone took 307 s on the PR and
322 s in the merge group, exceeding the 90 s goal for small changes.
