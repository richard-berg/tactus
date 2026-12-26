---
description: "Build one hardened issue with the operator, plan first. Usage: /issue <number>"
argument-hint: <issue number>
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

Build GitHub issue #$1 with me. Follow AGENTS.md exactly. Work in these phases, and **stop where it says STOP**.

Only this explicitly invoked builder workflow uses the brief and branch procedure below. Do not invoke it inside a supervisor job.

Build only authorized code tasks. Never push to `main` or merge. Push only your assigned `pi/<n>-<id>` branch and open its PR.

**Environment.** Pi sessions run in a Linux devcontainer, under bash.
- `pwsh` is there only for `scripts/agent-queue.ps1`.
- Use `node -e` for JSON. `python3` is unusable.
- `gh` is logged in, and reading GitHub is normal work: `gh issue view <n>` (the body), `gh issue view <n> --comments` (comments only, and empty output when there are none), `gh run …`.
- When the guard refuses a command, its message quotes the exact part it refused; nothing else in that command ran. Run the other parts on their own.

When the brief gives exact text for a doc edit, copy its fenced text byte for byte: the guard lets that through to `docs/` and `.agents/skills/` without asking.

You *should* update `docs/domain-model.md` and the package READMEs when the brief says so. In a doc the brief lists, you may also fix nearby lines that your change makes wrong (a table's columns, a list of constraints) without asking; name each one in self-review.

For an unattended build, stop and report any missing authorization. Follow the specific scope and limits of the invocation.

## 1. Check it's buildable
Run these three commands:
- `gh issue view $1`: the title, labels, and body (the brief is at the end of the body).
- `gh issue view $1 --comments`: the comments **only**. It prints nothing when there are none; that's normal.
- `pwsh scripts/agent-queue.ps1 -Briefed`.
- If #$1 isn't in that list (not Ready, not Executor = Agent, has open blockers, or no `agent-brief` label), say why and STOP. Don't build an issue without an Agent brief.
- The **Agent brief** at the end of the body is your spec. It wins over anything above it. Use the text above it only for details the brief points to.

## 2. Load context (read; don't skim)
1. `.agents/skills/tactus-domain/SKILL.md`, always.
2. Every skill and file listed under **Read** in the brief.
3. Every file under **Files → modify**, in full.

## 3. Plan, then STOP
Reply with:
- each file you'll create or change, and for each, the exported names and signatures;
- the order you'll work in (contracts → schema/migration → logic → commands/routes → tests → docs);
- for each acceptance criterion, the test that covers it (by file and test name);
- anything in the brief that's unclear or contradicts the code. Don't guess: ask.

Then STOP and wait for my OK.

## 4. Build
1. Confirm your private worktree was created with `bash scripts/agent-worktree.sh pi/$1` before starting Pi. Verify that the current branch matches `pi/$1-<id>` and the initial HEAD matches the fetched GitHub main SHA. Otherwise STOP. Run `pwsh scripts/agent-queue.ps1 -Issue $1 -SetStatus 'In progress'`.
2. If the brief lists files in `specs/$1/`, `git mv` each into its target path first. They are the contract: make them pass, and never weaken, skip, or delete them.
3. Follow the brief's **Steps** in order. After each step that compiles, run `pnpm verify` exactly as written, with no pipe and no redirect. Until every export a moved spec imports exists, `verify` fails on that spec's typecheck and lint; if a step's check says "`pnpm verify` passes" before then, check that the only failures are in the moved spec, and say so in your report.
4. Before each edit to a protected path (AGENTS.md), say in one line which **Files** or **Docs** item of the brief it is. The guard then asks me, and I approve against the brief's text.
5. STOP and explain what you tried if the same check fails 3 times in a row, or a fix would need anything under **Stop and ask** in the brief or AGENTS.md.
6. Also STOP before you change a file that isn't in the brief's **Files** list (only include nearby corrections authorized under the documentation rule above). If a provided test fails and the fix would be in shared code the brief doesn't name, such as `runCommand`, error mapping, or a test harness, the test may be wrong. Show me the failing assertion and the code it depends on, and let me decide.

## 5. Self-review, then STOP
Run `pnpm verify` (it formats what you changed), then `pnpm verify --all`, `git diff origin/main --stat`, and `git diff origin/main`, and check every item:
- Every acceptance criterion has a test, and `pnpm verify --all` passes.
- No rule is re-derived inline where `tactus-domain` lists a canonical function.
- No `Date`, `console`, `any`, non-null `!`, `as` casts to silence errors, `TODO`, or commented-out code.
- No error message, log line, or event payload contains an input value or personal data.
- Docs named in the brief's **Docs** list are updated. List any nearby lines you also fixed so they match (only within the authorized scope).
- Every comment you wrote says what the code beside it does.
- Nothing outside the brief's file list changed (explain any exception).

Then show me the summary and the draft commit message, and STOP for my OK to push. A reply that approves and says nothing else ("ok", "push", "OK to push") is that OK. Anything more, such as a question, a fix, or news that a tool works again, isn't: deal with it, then ask again.

## 6. Land
Commit in the style of `git log -5`: a title ending in `(#$1)`, a bulleted body, a "Spec adaptations:" paragraph if anything differed from the brief, `Closes #$1`, and the trailer `Co-authored-by: Pi <noreply@pi.dev>`. Stage **only the paths you changed, by name** (`git mv` already staged each moved spec, both paths). Leave a blank line after the title. Replace <id> below with your actual 16-character hex suffix. Push your branch and open a PR. Never push `main`, and never merge.
```bash
git push -u origin pi/$1-<id>
gh pr create --base main --head pi/$1-<id> --title "$(git log -1 --format=%s)" --body "<the self-review summary>

Closes #$1"
```
Watch CI for **your** commit; GitHub takes a few seconds to start the run:
```bash
sha=$(git rev-parse HEAD); id=""
for i in $(seq 60); do id=$(gh run list --commit "$sha" --json databaseId --jq '.[0].databaseId // empty'); [ -n "$id" ] && break; sleep 5; done
if [ -n "$id" ]; then timeout 10m gh run watch --exit-status "$id"; else echo "no CI run for $sha after 5 minutes"; fi
```
If CI goes red, fix forward on the branch (a new commit, then `git push origin pi/$1-<id>`). When it's green, run `pwsh scripts/agent-queue.ps1 -Issue $1 -SetStatus 'In review'`, and report the commit, the PR, and the run id.
