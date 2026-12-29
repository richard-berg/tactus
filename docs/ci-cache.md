# Should PRs persist Turbo results?

**Keep the current PR checks and caches** (#207). The best observed opportunity
was a push with an identical source tree. Even there, instant package typecheck
and lint would save at most 134 runner-seconds and leave the image job finishing
last. For a web-only edit the ceiling was 19 runner-seconds **before** accounting
for misses. Changing web source invalidated both selected tasks in the probe.
The sample gives little reason to add a new trust boundary to required checks.

## Hosted baseline after #205 and #206

[CI selection](ci-selection.md) already narrows the work. The
[setup action](../.github/actions/setup/action.yml) restores the pnpm store
and installs from the frozen lockfile. [BuildKit](../.github/actions/build-image/action.yml)
reads its own layer cache. Neither restores Turbo results on another runner.

These are first attempts on 2026-12-29. Wall time runs from workflow creation to
the last job's completion. Active minutes sum all executed jobs' elapsed seconds
divided by 60, including failed jobs, excluding queue time and billing rounding.
Separate workflows are excluded. The final three columns show seconds in the
`pnpm exec turbo run` steps only. Test sums the four parallel shards.

| PR and CI run | Wall (s) | Active min | Last job | Typecheck | Lint | Test |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| [#331 prose](https://github.com/tactus-project/tactus/actions/runs/52443255754) | 66 | 1.90 | test | — | — | — |
| [#335 web only](https://github.com/tactus-project/tactus/actions/runs/52452101094/attempts/1) | 307 | 14.57 | e2e | 9 | 10 | 16 |
| [#327 first push](https://github.com/tactus-project/tactus/actions/runs/52428472911) | 189 | 18.32 | image | 53 | 73 | 299 |
| [#327 main merged](https://github.com/tactus-project/tactus/actions/runs/52429509692) | 168 | 17.05 | image | 61 | 73 | 275 |
| [#333 dependency change](https://github.com/tactus-project/tactus/actions/runs/52450913559) | 363 | 21.90 | e2e | 44 | 56 | 311 |
| [#334 group references](https://github.com/tactus-project/tactus/actions/runs/52452053990) | 294 | 20.82 | e2e | 53 | 65 | 362 |

- **Successive pushes.** #327's heads `4fdc8db` and `21c5b99` have the same
  Git tree. The second run repeated all 17 typecheck, 17 lint and 17 test
  hashes. All missed. Typecheck and lint finished at least 43 seconds before
  image on both pushes. The commands shard alone took 106 then 71 seconds
  in Turbo. Test results depend on more than the hash.
- **Separate branches.** #333 and #334 branched from `833d6df`. #333 added
  a workspace, dependencies and lockfile entries. No typecheck or lint hash
  matched across the two runs (18 versus 17 packages). This comparison mixes
  source and dependency changes. #333 and #335 also show the same PR base
  `cda858a` in the run metadata, with zero overlap for the one web task
  in each static job.
- **Small changes.** #335 ran affected CI. Web typecheck, lint and package
  tests passed. Both attempts failed on timeouts in the separate commands
  structure checks. The table includes just the first failed run. Caching
  package tests would not resolve those failures. #331 ran no Turbo steps.

The [typecheck setup on the first push](https://github.com/tactus-project/tactus/actions/runs/52428472911/job/162181856462)
took 13 seconds including a 4.6-second install (528 packages downloaded).
[Next push](https://github.com/tactus-project/tactus/actions/runs/52429509692/job/162185321780)
also took 13 seconds including a 3.0-second install (528 reused, zero downloaded)
and a 171,371,701-byte store restore. #333 downloaded 571 in a 3.0-second
install. #334 and #335 reused 560 in 3.2 seconds each. These are whole
workspace installs, including linking. Turbo step timings include launcher
overhead and exclude setup and the separate root commands.

To repeat, read the run's `created_at` and
`repos/tactus-project/tactus/actions/runs/<id>/attempts/1/jobs` in the GitHub API. Subtract `started_at`
from `completed_at` per job and per relevant step. In each job log compare
the sets of hashes after `cache miss, executing` by task and the `Cached`
totals. Use the install's last progress line and duration inside setup.
Ignore pnpm's own bootstrap downloads. One highly reusable pair and a few
different PRs cannot establish a typical hit rate.

## Local comparison

This prototype used a disposable, non-Git copy of the tracked files at
`1fe93d5` with private frozen dependencies on Linux x64. Node 26.13.1,
pnpm 12.15.0 and Turbo 2.11.17 ran on three logical CPUs under concurrent
load. The installed Turbo caching guide and run reference under
`node_modules/turbo/docs` describe automatic cache sharing across worktrees.
The experiment used an explicit directory, no remote backend and one
private gzip tar snapshot capped at 64 KiB.

The sample pairs web with one of its dependencies to show partial reuse.
It deliberately excludes the API consumer and root commands. These local
times include startup and archive operations and exclude the initial
installation. The tasks ran in sequence on one machine, so active minutes
are wall seconds divided by 60. Hosted timings and billing will differ.

| Run | Typecheck hits | Lint hits | Wall s | Active min |
| --- | ---: | ---: | ---: | ---: |
| No persistence | 0/2 | 0/2 | 133.714 | 2.229 |
| Cold, including save | 0/2 | 0/2 | 117.194 | 1.953 |
| Identical input, three restores | 2/2 each | 2/2 each | 0.833–1.446 | 0.014–0.024 |
| Web edit A | 1/2 | 1/2 | 75.064 | 1.251 |
| Web edit B | 1/2 | 1/2 | 66.352 | 1.106 |
| Web edit A, web filter alone | 0/1 | 0/1 | 83.702 | 1.395 |
| API client edit | 0/2 | 0/2 | 88.395 | 1.473 |
| Simulated outage, caching disabled | 0/2 | 0/2 | 98.533 | 1.642 |

Both cold runs executed four scripts. The baseline also included 10.1 seconds
of pnpm startup and lockfile policy validation with dependencies already up
to date. The remaining variation makes a precise savings estimate unreliable.
The save took 35 ms and the three identical restores took 13–21 ms. In 31
additional local unpack and repack cycles median times were 23 and 17 ms
respectively. These measure local transfer only. No hosted task cache was
published, so network latency, service availability and actual shared-cache
evictions remain unknown.

The four entries occupied 1,524 bytes in 12 files and 1,254 bytes archived.
After web edit A, retaining both web versions grew the directory to six
entries (2,256 bytes, 1,421 archived). No sample reached the limit. The
single saved snapshot was read-only for all restores. New results stayed
local and were discarded. Saving a new archive for every push would repeat
unchanged entries and compete with pnpm and Docker for storage. A one-slot
replacement instead loses older results absent from the new snapshot.

To reproduce in a fresh private copy with an empty sibling directory,
use `CI=true`, `TURBO_TELEMETRY_DISABLED=1`, `GOMAXPROCS=2` and
`RAYON_NUM_THREADS=2`. Time this pair with one fixed cache path.

```sh
for task in typecheck lint; do
  pnpm exec turbo run "$task" --concurrency=1 \
    --cache=local:rw --cache-dir=../slot \
    --filter=@tactus/web --filter=@tactus/api-client || exit 1
done
```

Start with an empty slot and discard it for the baseline. Repeat cold and
save the successful slot with `tar czf ../slot.tgz -C .. slot`. Discard
oversize archives. For each warm run use a fresh empty slot restored via
`tar xzf ../slot.tgz -C ..` from that same private snapshot. Use Turbo's
`Cached` lines for hits. Only unpack self-produced archives here.

Only the API client hit on the two web edits. For separate source changes
append `// A` or `// B` on a fresh line in
`apps/web/src/main.tsx`, always starting with the original source. For
the web-only run use edit A and omit the api-client filter. For a dependency
edit append `// C` instead to `packages/api-client/src/index.ts`. To
simulate an unavailable backend restore nothing and use `--cache=local:`
with the original sources. Both the empty-cache and
bypass runs executed all four scripts successfully. This exercises the
fallback command without inducing a real service failure.

## What invalidates results?

In a second disposable copy of the same tracked files, use the installed
Turbo binary with `run typecheck lint test --dry=json` and the same local-only
cache options. Compare `tasks[].hash` by `taskId` for the 51 scripts,
excluding scriptless `transit` nodes. Restore the original input after
each probe. No checks ran with modified dependency resolutions.

| Isolated change | Changed hashes out of 51 |
| --- | --- |
| Repeat with no change | 0 |
| Append a newline to `apps/web/src/main.tsx` | 3 (web) |
| Same in `packages/api-client/src/index.ts` | 9 (api-client, API, web) |
| Same in `packages/db/src/index.ts` | 36, including web via test-db |
| Same in `tsconfig.base.json`, `eslint.config.js` or `vitest.config.ts` individually | 51 each |
| Same in root `tsconfig.json` or `eslint.hard-rules.config.js` | 0 each |
| Synthetic lockfile resolution and package keys for openapi-fetch 0.17.0 → 0.17.1 | 9 (api-client, API, web) |
| Replace 3.10.3 with 3.10.4 in the lockfile (Prettier) | 51 |
| Root Node engine range `^26.0.0` → `^26.1.0` | 51 |
| Pin `.nvmrc` to 26.13.1 instead of 26 | 0 |
| Set `VITE_CACHE_PROBE` | 3 (web) |
| Set synthetic `DOCKER_HOST` and `TESTCONTAINERS_RYUK_DISABLED`, or flip `CI` | 0 |

[`turbo.json`](../turbo.json) uses `transit` for workspace source dependencies,
global files for the three shared configs and an extra input for the lint
plugin. Testcontainers variables pass through without invalidating results.
The engine and version-file probes did not switch runtimes. Any future
experiment should partition by exact Node, pnpm and Turbo versions, OS,
architecture, runner image, lockfile, shared configuration and task, then
check Turbo's hash. Explicitly account for all relevant non-secret
environment inputs. Bypass reuse when unsure.

## Checks and trust boundaries

- Keep all selected CI tests fresh. Database suites depend on Docker, real Postgres,
  migrations and fresh fixtures. The commands guards scan files outside
  their dependency graph. Keep script tests, the shard gate, root typecheck,
  root lint and hard rules, format, migrations, infra and action checks,
  browser, Compose, image, vulnerability and scale checks independent of
  Turbo cache success. Preserve the [workflow](../.github/workflows/ci.yml)
  selection rules and [local verification](../scripts/verify.ts), including
  `pnpm verify --all` before push.
- Typecheck and lint declare no file outputs. The prototype retained success
  metadata, manifests and compressed terminal logs. Even successful logs
  can reveal paths, values or diagnostics. Suppressing replay does not
  remove stored logs. Exclude builds (`dist/**`), test reports, credentials,
  real data and any task that might log sensitive inputs.
- Leave PRs without a persistent Turbo writer or reader. An untrusted PR
  can forge a success, poison a later push or supply unsafe archive paths.
  Task hashes and key prefixes alone cannot authenticate a producer.
  Never restore PR-produced results into main, merge groups, releases or
  another PR. Keep the static jobs unprivileged with read-only repository
  access and no secrets. Avoid privileged triggers on PR code.
- Revisit if repeated static work regularly delays completion or consumes
  material runner time. Get operator approval under [ADR-020](technical-design.md#adr-020-testing-and-the-agent-workflow) before changing
  trust or retention. Start with a non-gating, read-only comparison for
  typecheck against a separately authenticated trusted producer, with
  enforced writer isolation and reviewed log contents. Run actual checks
  regardless. Measure hosted transfer, churn, stale matches and savings
  across distinct pushes before considering any use in required checks.
- No rollout to undo. For a future trial, disable restore and save, retire
  its namespace and discard the local cache. On a miss or service failure,
  run the selected commands in a clean directory with persistence disabled.
  Propagate command failures and never retry a failed check as a cache miss.
