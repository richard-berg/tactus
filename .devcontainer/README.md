# Agent sandbox

Pi runs with no permission prompts, so cheap-model sessions run in this container. It sees only this checkout and the GitHub token you give it, not your desktop's files or cached credentials. It has its own Docker engine for Testcontainers. `.pi/extensions/guard/` adds path and git guards on top.

## One-time setup (host)

1. Install Docker Desktop and VS Code's Dev Containers extension (or the CLI: `npm install -g @devcontainers/cli`).
2. Choose the GitHub token. The operator's decision (2026-11-27) is to reuse the general `gh` token: tactus's work is safe in-repo, and branch protection isn't available on a free private repo anyway. That token can also reach your other private repos, though. If that ever matters, use a fine-grained token for this repo only (Contents and Issues read and write; Actions and Metadata read). That token can't edit user-owned Projects, so you'd set Status by hand.
3. Create an OpenRouter key just for Tactus and give it a credit limit, so usage is tracked per project and a runaway loop stops at the cap.
4. Set both as user environment variables on the host: `TACTUS_AGENT_GH_TOKEN` and `TACTUS_OPENROUTER_API_KEY`.

Don't `/login` inside the container: a saved key (`~/.pi/agent/auth.json`) takes precedence over `OPENROUTER_API_KEY`, and usage would land on that key instead. Pi on the host keeps its own `/login` key for ad-hoc work. Other projects follow the same pattern with their own `<PROJECT>_OPENROUTER_API_KEY`.

## Usage

`pnpm pi:usage` reports cost, tokens, and cache-hit rate per issue, model, and day, from Pi's session logs (`--since YYYY-MM-DD`, `--all` for every project). Container sessions live on the container's volume, so run it inside the container. If the cache-hit rate drops sharply, something changed the prompt prefix (for example, an edit to `AGENTS.md`), or OpenRouter is routing away from DeepSeek.

## Each session

**VS Code:** run "Dev Containers: Reopen in Container", then open a terminal and run `pi` (then `/issue <n>`). Use the Source Control view to review diffs while pairing.

**CLI:** `devcontainer up --workspace-folder .`, then `devcontainer exec --workspace-folder . bash`, then `pi`.

**What VS Code forwards, and what that means:**
- **Your git credential helper and `.gitconfig`.** Harmless here: the container gets your GitHub token anyway, and `postCreateCommand` sets its own commit identity.
- **Your SSH agent, with every key it has loaded.** The container hides it (`SSH_AUTH_SOCK` is empty, since git uses HTTPS). Check once per rebuild: `ssh-add -l` inside the container should say it can't connect. If it lists keys, the override didn't take. Before opening the container, either empty the host agent (`ssh-add -D`; reload your keys with `ssh-add` afterward) or stop the Windows `ssh-agent` service.
- **VS Code's own integration with the container** (extensions running in the container, the `code` CLI). Treat VS Code as a convenience, not as a security boundary. The container still keeps Pi away from your files and cached credentials, which is the point.

## Model setup (first run, inside the container)

Pi 1.6.1 via OpenRouter. Pin dated or versioned IDs; the `~…-latest` aliases can change under you mid-epic. Put this in `~/.pi/agent/settings.json`, which is on the persisted volume, not in the repo:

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
