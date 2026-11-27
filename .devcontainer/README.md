# Agent sandbox

Pi runs with no permission prompts, so cheap-model sessions run in this container. The container works in **its own clone** of the repo, on a Docker volume (`tactus-agent-workspace`), never in your host checkout. So Pi can't touch `C:\Code\tactus`, your other files, or your cached credentials, and the Windows and Linux `node_modules` never collide. Work reaches the host through git: commit and push in the container, then pull on the host. The container has its own Docker engine for Testcontainers, and `.pi/extensions/guard/` adds path and git guards on top.

## One-time setup (host)

1. Install Docker Desktop and VS Code's Dev Containers extension.
2. Create an OpenRouter key just for Tactus, with a credit limit, so usage is tracked per project and a runaway loop stops at the cap. Store it as the user environment variable `OPENROUTER_API_KEY_TACTUS` (the operator names keys `<SERVICE>_<PROJECT>`, so each service's keys sort together). Restart VS Code completely so it sees the variable.
3. Make `gh` git's credential helper for github.com on the host: run `gh auth setup-git` once. Git for Windows ships Git Credential Manager as the system helper, and its token has only `repo`, `workflow`, `gist`, and `read:org`. Without this step the container gets that token, and `agent-queue.ps1` (which reads and sets the Project's Status) fails with `INSUFFICIENT_SCOPES`, as it did in #58's session. Your `gh` token also has `project`. To check, run `pwsh scripts/agent-queue.ps1 -Briefed` in the container: it should list issues.

No GitHub token is configured. **The container uses the GitHub credentials VS Code forwards from the host**, through the host's git credential helper (your `gh` login, after step 3):
- git clones, pulls, and pushes through VS Code's forwarded helper;
- `gh` is a wrapper (`/usr/local/bin/gh`) that asks the same helper for `GH_TOKEN` on every call, so it works in Pi's non-interactive shells however the terminal was opened. Nothing is stored.

That's the operator's decision (2026-11-27): reuse the general token. Tactus's work is safe in-repo, and branch protection isn't available on a free private repo anyway. The token also reaches your other private repos. If that ever matters, give the container a fine-grained token for this repo only, by setting `GH_TOKEN` in `remoteEnv`. It can't edit user-owned Projects, so you'd set Status by hand.

Because the credentials come from VS Code, **this container is VS Code-only**. With the `devcontainer` CLI, git and `gh` have no credentials (they fail fast; `GIT_TERMINAL_PROMPT=0`).

## Each session

1. In VS Code on the host checkout, run **"Dev Containers: Reopen in Container"**. The first time, it builds the image, clones the repo into the volume, and runs `pnpm install`; that takes several minutes. Later attaches are quick.
2. Open a terminal and run `pi`. On first launch, trust the project. Then run `/issue <n>`.
3. Review diffs in the Source Control view. Approve the push when `/issue` asks.
4. Back on the host, `git pull` (and `pnpm install` if the lockfile changed).

**Inside the container, after pulling others' work:** `git pull --rebase && pnpm install --frozen-lockfile`. `/issue` pulls before it starts, but only you run `pnpm install`.

**To start fresh** (for example, the clone is in a bad state): close the container window, then remove the container and its workspace volume in PowerShell on the host, and reopen. Any unpushed work in the clone is lost. Docker won't delete a volume while any container uses it, even a stopped one.
```powershell
docker rm -f (docker ps -aq --filter "label=devcontainer.local_folder=c:\Code\tactus")
docker volume rm tactus-agent-workspace
```

**What VS Code forwards, and what that means:**
- **Your git credentials:** intended, as described above.
- **Your `.gitconfig`:** harmless. The clone sets its own commit identity ("Tactus agent (Pi)"), so you can tell agent commits from yours.
- **Your SSH agent, with every key it has loaded.** The container hides it (`SSH_AUTH_SOCK` is empty; git uses HTTPS). Check once per rebuild: `ssh-add -l` inside the container should say it can't connect. If it lists keys, the override didn't take. Before opening the container, empty the host agent (`ssh-add -D`, and reload your keys afterward) or stop the Windows `ssh-agent` service.
- **VS Code's own integration with the container** (extensions running there, the `code` CLI). Treat VS Code as a convenience, not as a security boundary. What the container guarantees is that Pi only ever sees the clone.

Don't `/login` inside the container: a saved key (`~/.pi/agent/auth.json`) takes precedence over `OPENROUTER_API_KEY`, and usage would land on that key instead. Pi on the host keeps its own `/login` key for ad-hoc work. Other projects follow the same pattern with their own `OPENROUTER_API_KEY_<PROJECT>`.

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
