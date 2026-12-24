# Agent sandbox

Pi runs with no permission prompts, so cheap-model sessions run in this container. The container works in **its own clone** of the repo, on a Docker volume (`tactus-agent-workspace`), never in your host checkout. So Pi can't touch `C:\Code\tactus`, your other files, or your cached credentials, and the Windows and Linux `node_modules` never collide. Work reaches the host through git: a branch and a PR from the container, then a pull on the host once it's merged. The container has its own Docker engine for Testcontainers, and `.pi/extensions/guard/` adds path and git guards on top.

## Pre-push tests

Run all pre-push suites inside a Linux devcontainer, even when you edit on Windows. The worker shutdown tests exercise SIGTERM, which behaves differently on Windows. Only run tests on Windows for a development spike that specifically needs Windows.

The container has its own clone. If you edited on the host, bring the changes into a separate checkout in the container and check that the Git tree matches what you intend to push. Run `pnpm install --frozen-lockfile`, then `pnpm verify --all` and any applicable extra suites such as `pnpm --filter @tactus/synthetic test:scale` there. If the container is unavailable, restore it before testing.

## One-time setup (host)

1. Install Docker Desktop and VS Code's Dev Containers extension.
2. Create an OpenRouter key just for Tactus, with a credit limit, so usage is tracked per project and a runaway loop stops at the cap. Store it as the user environment variable `OPENROUTER_API_KEY_TACTUS` (the operator names keys `<SERVICE>_<PROJECT>`, so each service's keys sort together). Restart VS Code completely so it sees the variable.
3. Make `gh` git's credential helper for github.com on the host: run `gh auth setup-git` once. Git for Windows ships Git Credential Manager as the system helper, and its token has only `repo`, `workflow`, `gist`, and `read:org`. Without this step the container gets that token, and `agent-queue.ps1` (which reads and sets the Project's Status) fails with `INSUFFICIENT_SCOPES`, as it did in #58's session. Your `gh` token also has `project`. To check, run `pwsh scripts/agent-queue.ps1 -Briefed` in the container: it should list issues.

No GitHub token is configured. **The container uses the GitHub credentials VS Code forwards from the host**, through the host's git credential helper (your `gh` login, after step 3):
- git clones, pulls, and pushes through VS Code's forwarded helper;
- `gh` is a wrapper (`/usr/local/bin/gh`) that asks the same helper for `GH_TOKEN` on every call, so it works in Pi's non-interactive shells however the terminal was opened. Nothing is stored.

That's the operator's decision (2026-11-27): reuse the general token. Tactus's work is safe in-repo: a ruleset lets changes reach `main` only through a PR with green CI. No one can bypass that ruleset, so `gh pr merge --admin`, which a second ruleset needs (only an admin may update a branch, `renovate/**` aside), can't merge past a failing check. The token also reaches your other private repos. If that ever matters, give the container a fine-grained token for this repo only, by setting `GH_TOKEN` in `remoteEnv`. It can't edit user-owned Projects, so you'd set Status by hand.

Because the credentials come from VS Code, **this container is VS Code-only**. With the `devcontainer` CLI, git and `gh` have no credentials (they fail fast; `GIT_TERMINAL_PROMPT=0`).

## Each session

1. In VS Code on the host checkout, run **"Dev Containers: Reopen in Container"**. The first time, it builds the image, clones the repo into the volume, and runs `pnpm install`; that takes several minutes. Later attaches are quick.
2. Open a terminal and run `pi`. On first launch, trust the project. Then run `/issue <n>`.
3. Review diffs in the Source Control view. `/issue` asks before it pushes branch `pi/<n>` and opens a PR.
4. `pnpm agent:merge` merges every green agent PR that matches its brief (`--dry-run` to look first). Then, on the host, `git pull` (and `pnpm install` if the lockfile changed).

To let it work on its own instead, see "Driving".

## Unattended runs

`pnpm pi:runs <issue> [<issue> …]` builds briefed issues with nobody at the keyboard, one issue after another: one attempt, and one retry if the build fails (`--attempts 2` by default), each `pi -p` with `.pi/prompts/build.md`, in its own git worktree (`~/runs/<issue>-<k>`, branch `run/<issue>-<k>`). Run it in a terminal in this container with VS Code attached (git and `gh` borrow its credentials). Attempts never push; the runner pushes the one that passes as `pi/<issue>` and opens its PR (`--no-push` to skip that).
- **The guard refuses instead of asking.** It lets a protected edit through only when the edit's text is exactly the brief's fenced text (`.pi/extensions/guard/brief.ts`), so a well-hardened brief needs no one, and anything else ends that attempt with a STOP.
- When an attempt has finished (or hit `--timeout-min 45`), it's checked with `pnpm verify --all`, twice if the first run fails, since tests time out on a busy machine. It passes with one commit, a passing verify, and no question. If it failed, the retry starts afresh from the same commit, told why; if it stopped with a question, there's no retry until someone answers it. The summary (`~/.pi/agent/runs/<issue>-<time>/summary.txt`, with each attempt's final message beside it as `<k>.out`) links the PR, or says what to do next. Merge green PRs in batches with `pnpm agent:merge` (here or on the host), or let the driver; it checks each against its brief first (`scripts/review-check.ts`) and says when a strong-model batch review is due.
- Sessions are in `~/.pi/agent/sessions/runs/<issue>/`, for `review-builds`.
- **Several issues:** `pnpm pi:runs 140 141 142`. Each branches from `origin/main` as it was when that issue started, so two issues that touch the same files conflict at merge: `agent:merge` holds the second; rebuild it once the first is on `main`.
- It exits 0 when every issue got a passing build, 1 when one didn't, and 2 for a wrong command line.

| Option | Default | |
|---|---|---|
| `--attempts <n>` | 2 | The most attempts per issue. `1` means no retry. |
| `--model <id>` | `deepseek-flash-latest` (`PI_BUILD_MODEL`, else `PI_MODEL`) | The model, as `<provider/model>`. |
| `--fresh-eyes` | | Runs a second Pi session, with `.pi/prompts/fresh-eyes.md`, to review a passing build before it wins; `REVIEW: fix`, or no verdict in two tries, counts as that attempt failing; an outage doesn't. The Pi driver passes it. |
| `--timeout-min <n>` | 45 | Stops an attempt after this many minutes. |
| `--no-push` | | Leaves the passing build on its local branch, with no PR. |
| `--dry-run` | | Prints the prompt without running Pi. |
| `--clean <issue>` | | Builds nothing: removes that issue's worktrees and branches. Needed before building it again. |
| `--keep <k>` | | With `--clean`: keeps attempt `k`. |

- A SPEC QUESTION in an attempt's `<k>.out` goes to `/fix-spec <issue>` in Claude Code on the host; once the fixed spec is on `main`, clean up and run the retry with `--attempts 1`.
- Pi model defaults: builds use `PI_BUILD_MODEL`, else `PI_MODEL`, else `deepseek-flash-latest`; fresh-eyes reviews use `PI_REVIEW_MODEL`, else `PI_MODEL`, else `deepseek-flash-latest`. Commits use the harness-and-model identity (`pi-deepseek-flash@jointactus.com` with the default).

## Merging
`pnpm agent:merge` merges every open `pi/<n>` PR, in order, whose CI is green, that has no conflict, and that matches its brief, as one squashed commit, and sets the issue Done. It prints a HOLD line, with the reasons, for each one it leaves. Then it says how many builds have landed since the last strong-model review.
- `--dry-run` prints what it would merge, and merges nothing.
- `--drive-prs` also merges the driver's own green PRs (`drive/<n>`), which have no brief to check. It leaves drafts, conflicts, and any PR that is labeled, or whose issue is labeled, `needs-operator`, `needs-review`, or `external`. `drive.sh` uses it while Claude's usage limit lasts.
- `--review-due` merges nothing and prints only the last review's commit (or `start`) when 10 builds have landed since, else nothing. `drive.sh` uses it.

## Driving
An autonomous session, the **driver**, works through the queue without you: it briefs Agent issues and runs Pi on them (`pnpm pi:runs`), builds what Pi can't, merges green PRs (`pnpm agent:merge` and its own), and files what needs you. Each iteration is a fresh session, so context never fills up. A Claude driver runs `claude -p "/drive ..."` on Sonnet (`.claude/skills/drive`); a Pi driver runs `pi -p` with `.pi/prompts/drive.md` (which reads the same shared skill) on `PI_DRIVER_MODEL`, else `PI_MODEL`, else `deepseek-flash-latest`. Reviews run on Claude Opus in sessions of their own. To watch it and find what needs you: [driving.md](driving.md).

**Once:** rebuild the container (it installs Claude Code and adds the `tactus-claude-home` and `tactus-state` volumes), then run `claude` in a container terminal and `/login` with your Claude account. The login lives on the volume, so it survives rebuilds. Pi uses its own login or `OPENROUTER_API_KEY`.

**Run it** in a VS Code terminal attached to the container (git and gh borrow VS Code's forwarded credentials, so the window must stay open):
```
pnpm drive                         # driver claude, agent pi (the default)
pnpm drive --driver claude --agent claude   # Claude Code subagents build, no briefs and no Pi
pnpm drive --driver pi --agent pi            # all-Pi: Claude reviews are queued for later
pnpm drive --driver pi --allow-pi-specs      # Pi driver may also write specs and briefs
touch ~/.tactus/drive/STOP            # stop after the current session
```

| Option or variable | Default | |
|---|---|---|
| `--driver claude\|pi` | `claude` | Who runs the driver loop. A Pi driver queues reviews for Claude, keeps specs and briefs read-only unless `--allow-pi-specs`, builds only code that isn't security-sensitive, leaves failed builds and SPEC QUESTIONs for Claude or the operator, prefers Ready coding work over review work, and counts as one of the `--parallel` sessions. `--driver pi --agent claude` is refused. |
| `--agent pi\|claude` | `pi` | Who builds Agent issues: Pi from a brief, or Claude Code subagents straight from the issue. |
| `--parallel <n>` | 2 | How many Agent issues build at once, 1 to 9. Each build runs the full checks, so watch the CPU as you raise it: tests time out on an overloaded machine. With `--agent claude`, more builds also use up your plan's limit sooner. A Pi driver counts as one of them, so it starts one fewer (at least one). |
| `--allow-pi-specs` | off | Lets a Pi driver write `specs/` and issue briefs (the guard refuses them otherwise). |
| `DRIVE_DRIVER` | `claude` | The same as `--driver`, as a variable. The option wins. |
| `DRIVE_AGENT` | `pi` | The same as `--agent`, as a variable. The option wins. |
| `DRIVE_PARALLEL` | `2` | The same as `--parallel`, as a variable. The option wins. |
| `DRIVE_ALLOW_PI_SPECS` | `0` | `1` is the same as `--allow-pi-specs`. |
| `DRIVE_MODEL` | `sonnet` | The Claude driver's model, and its subagents'. |
| `DRIVE_REVIEW_MODEL` | `opus` | The Claude model for the reviews between iterations. |
| `DRIVE_MAX_USD` | none | A spending cap per Claude session. It only applies when Claude Code is billed by API key, not to a plan. |
| `PI_MODEL` | `deepseek-flash-latest` | The default Pi model for the driver, Agent builds, and fresh-eyes reviews. |
| `PI_DRIVER_MODEL` | `PI_MODEL` | The Pi driver session's model. |
| `PI_BUILD_MODEL` | `PI_MODEL` | The Pi Agent build model (`pnpm pi:runs`). |
| `PI_REVIEW_MODEL` | `PI_MODEL` | The fresh-eyes Pi reviewer model. |

- **One driver at a time:** a second `pnpm drive` in this container exits 1 and leaves the first alone. To go faster, raise `--parallel`.
- **One attempt, one retry:** an Agent issue that fails both is labeled `needs-review` for the Opus review.
- **Deep reviews:** every merged PR that touches a `.github/CODEOWNERS` path, or whose issue is `sensitive-data`, joins a queue (ADR-020). `drive.sh` starts an Opus review once 3 wait, or fewer when there's nothing else to do, and then they wait for you: `pnpm deep-review` lists them, and `/deep-review` in Claude Code goes through them with you. `pnpm deep-review --due <n>` prints the PRs that wait for the strong model, when there are at least `n`; `drive.sh` uses it.
- **Reviews:** in Claude driver mode, between iterations `drive.sh` runs `review-builds` on Opus when 10 builds by Pi or the driver have landed since the last review (`node scripts/agent-merge.ts --review-due`), or when an issue is labeled `needs-review` (a build that failed twice). A review lands through its own PR. One that fails twice on the same scope is skipped until the scope changes: `drive.log` says so. A Pi driver **never** runs them: `review-queue.json` shows what is due, plus notes for any other oversight work it came across (`node scripts/drive-queue.ts list ~/.tactus/drive/review-queue.json`). It exits when nothing but reviews is left, and the next `--driver claude` run does them first, notes included. It also exits on a Pi outage, instead of sleeping through it.
- **Attribution:** commits use harness-and-model identities on `@jointactus.com`, e.g. `pi-deepseek-flash@jointactus.com` and `claude-opus@jointactus.com` (versions and `-latest` omitted). Pi fresh-eyes pre-PR reviews are cheap reviews, never full strong-model reviews, and never write `Reviewed-through:`.
- Logs and state are harness-neutral: `~/.tactus/drive/drive.log` (one line per session), `review-queue.json`, and one `<time>.log` transcript per session (`<time>-review.log` for reviews; Pi transcripts also stay under `~/.pi/agent/sessions/drive/`). They are on the `tactus-state` volume, so they survive a rebuild.
- It runs with permissions bypassed: the container is the sandbox, and `scripts/driver-guard.ts` (also imported by the Pi guard in driver mode) refuses pushes to `main`, force-pushes, operator-only `gh` calls (finishing a deep review included), lint suppressions, piping `pnpm verify`, and other repositories. A Pi driver also can't change the harness or security-sensitive code, nor specs and briefs without `--allow-pi-specs`: the guard checks what a branch changes when Pi pushes it, so the change is caught however it was made. That stops mistakes, not an adversary with a shell. Your general `gh` token still reaches your other repos for reads.
- **What it asks you:** issues labeled `needs-operator` (`gh issue list --label needs-operator`), each with a question, options, and a recommendation, plus the Operator-executor issues (`pwsh scripts/agent-queue.ps1 -Executor Operator`). It never waits on them; it works on something else.
- In Claude driver mode, when your usage limit is reached it waits until the limit resets (an hour, if the message gives no time) and tries again. Meanwhile, every 5 minutes, it merges green PRs (`agent:merge --drive-prs`) and, with `--agent pi`, starts briefed builds up to `--parallel` (`scripts/drive-wait.ts`). It starts only first builds, of a brief whose files no running build or open PR changes, and none for 6 hours after an OpenRouter outage. It touches nothing while `main`'s CI is red. Retries, held PRs, and `specs/` and `review/` PRs wait for Claude. When nothing is workable it waits up to 30 minutes, less if a running Pi build finishes.

## Looking after the container

**Inside the container, after pulling others' work:** `git pull --rebase && pnpm install --frozen-lockfile`. `/issue` pulls before it starts, but only you run `pnpm install`.

**To start fresh** (for example, the clone is in a bad state): close the container window, then remove the container and its workspace volume in PowerShell on the host, and reopen. Any unpushed work in the clone is lost. Docker won't delete a volume while any container uses it, even a stopped one.
```powershell
docker rm -f (docker ps -aq --filter "label=devcontainer.local_folder=c:\Code\tactus")
docker volume rm tactus-agent-workspace
```

**What VS Code forwards, and what that means:**
- **Your git credentials:** intended, as described above.
- **Your `.gitconfig`:** harmless. The clone sets its own commit identity ("Tactus agent (Pi, deepseek-flash)"), so you can tell agent commits from yours. The host's `gh.exe` credential sections come along with it, and `postAttachCommand` removes them on every attach.
- **Your SSH agent, with every key it has loaded.** The container hides it (`SSH_AUTH_SOCK` is empty; git uses HTTPS). Check once per rebuild: `ssh-add -l` inside the container should say it can't connect. If it lists keys, the override didn't take. Before opening the container, empty the host agent (`ssh-add -D`, and reload your keys afterward) or stop the Windows `ssh-agent` service.
- **VS Code's own integration with the container** (extensions running there, the `code` CLI). Treat VS Code as a convenience, not as a security boundary. What the container guarantees is that Pi only ever sees the clone.

Don't `/login` to Pi inside the container (Claude Code's `/login` is fine): a saved key (`~/.pi/agent/auth.json`) takes precedence over `OPENROUTER_API_KEY`, and usage would land on that key instead. Pi on the host keeps its own `/login` key for ad-hoc work. Other projects follow the same pattern with their own `OPENROUTER_API_KEY_<PROJECT>`.

## Model setup (first run, inside the container)

Pi is a **managed install** (pi.dev's installer: the latest release, with its dependencies pinned), on the `tactus-pi-home` volume. The first create installs it; after that, upgrade with `pi update`, and the upgrade survives rebuilds. The guard extension's API was checked against 1.6.1 and 1.7.0. After an upgrade, check that the guard still refuses a snapshot read (`head -c 40 packages/db/migrations/meta/0056_snapshot.json` in a Pi session).

Pi talks to OpenRouter. Pin dated or versioned IDs; the `~…-latest` aliases can change under you mid-epic. Put this in `~/.pi/agent/settings.json`, which is on the persisted `tactus-pi-home` volume, not in the repo:

```json
{
  "defaultProvider": "openrouter",
  "defaultModel": "deepseek/deepseek-v4-pro-0813",
  "enabledModels": [
    "openrouter/deepseek/deepseek-v4-pro-0813",
    "openrouter/deepseek/deepseek-v4.1-flash-1017"
  ]
}
```

- Ctrl+P switches models. Use Pro (high thinking, the repo default) to plan and build, and Flash for mechanical fixes: formatting, renames, a failing import.
- **Caching through OpenRouter.** Cheap input depends on DeepSeek's prompt cache, which you only get when OpenRouter routes to DeepSeek's own endpoint. If Pi's cache-miss notices fire on every turn, set DeepSeek as the preferred provider in your OpenRouter account settings.
- `pi --list-models deepseek` shows what's available after a Pi upgrade.

## Usage

`pnpm pi:usage` reports cost, tokens, and cache-hit rate per issue, model, and day, from Pi's session logs (`--since YYYY-MM-DD`, `--all` for every project). Container sessions live on the `tactus-pi-home` volume, so run it inside the container. If the cache-hit rate drops sharply, something changed the prompt prefix (for example, an edit to `AGENTS.md`), or OpenRouter is routing away from DeepSeek.

## Codex CLI (`codex`)

Each container build or rebuild installs `@openai/codex@latest` globally and prints `codex --version`. Run `codex login` in a container terminal once. The `tactus-codex-home` volume keeps `~/.codex` (credentials, settings, and sessions) across rebuilds.

## Antigravity CLI (`agy`)

`agy` is installed into `~/.gemini/bin` on the persisted `tactus-gemini-home` volume (separate from `agy`'s own `~/.gemini/antigravity-cli/bin`), and `~/.gemini/bin` is on `PATH` in `remoteEnv` so it works in every shell after a rebuild.
- On container rebuild, `postCreateCommand` runs `agy update` if the binary already exists (warning without failing the rebuild if the updater can't be reached), or runs the official installer otherwise. `agy` also self-updates in the background during regular runs, and upgrades persist on the volume.
- Sign in inside the container with `agy login --no-browser`. Settings (`~/.gemini/antigravity-cli/settings.json`), MCP config, and conversations persist on `tactus-gemini-home`.
