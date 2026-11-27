# Agent sandbox

Pi runs with no permission prompts, so cheap-model sessions run in this container. It sees only this checkout. It has its own Docker engine for Testcontainers, and it pushes with a token that can reach only this repo. `.pi/extensions/guard/` adds path and git guards on top.

## One-time setup (host)

1. Install Docker Desktop and the devcontainer CLI: `npm install -g @devcontainers/cli`.
2. Create a **fine-grained** GitHub token for `richard-berg/tactus` only, with:
   - Contents: read and write
   - Issues: read and write
   - Actions: read
   - Metadata: read

   `agent-queue.ps1 -SetStatus` also needs Projects access. User-owned Projects v2 needs a classic token with `project` scope, so either skip status changes in the sandbox or add that classic token as `GH_TOKEN` knowingly.
3. Create an OpenRouter key just for Tactus and give it a credit limit, so usage is tracked per project and a runaway loop stops at the cap.
4. Set both as user environment variables on the host: `TACTUS_AGENT_GH_TOKEN` and `TACTUS_OPENROUTER_API_KEY`.

Don't `/login` inside the container: a saved key (`~/.pi/agent/auth.json`) takes precedence over `OPENROUTER_API_KEY`, and usage would land on that key instead. Pi on the host keeps its own `/login` key for ad-hoc work. Other projects follow the same pattern with their own `<PROJECT>_OPENROUTER_API_KEY`.

## Usage

`pnpm pi:usage` reports cost, tokens, and cache-hit rate per issue, model, and day, from Pi's session logs (`--since YYYY-MM-DD`, `--all` for every project). Container sessions live on the container's volume, so run it inside the container. If the cache-hit rate drops sharply, something changed the prompt prefix (for example, an edit to `AGENTS.md`), or OpenRouter is routing away from DeepSeek.

## Each session

```sh
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . bash
# inside:
pi            # then: /issue <n>
```

Don't use VS Code's "Reopen in Container" for agent sessions: it copies your host git credentials and SSH agent into the container. Opening the folder in VS Code *on the host* to read the diffs is fine.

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
