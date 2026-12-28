# Linux development and verification

Use a separate host worktree for each change. With Docker and the Dev Container CLI installed, run these commands from that worktree. The container has a private Docker engine for Testcontainers and an empty workspace volume. The host tree is not mounted.

```sh
devcontainer up --workspace-folder . --frozen-lockfile
devcontainer exec --workspace-folder . git clone https://github.com/tactus-project/tactus.git .
devcontainer exec --workspace-folder . pnpm install --frozen-lockfile
```

For interactive development, open a shell with `devcontainer exec --workspace-folder . bash` or attach your editor. Create a unique topic branch from freshly fetched main inside the private clone before editing. Keep credentials and production data out of automated jobs. Editor integrations can forward host credentials, so use the CLI without forwarding for verification.

**Before pushing**, run `pnpm verify --all` and applicable extra suites inside the container, such as `pnpm --filter @tactus/synthetic test:scale`. The worker shutdown tests require Linux signal behavior. Windows testing is reserved for a Windows-specific development spike.

If you edited on the host, transfer your candidate to this private checkout with a Git bundle or patch including deletions and new files. Set `VERIFY_BASE` to the pinned base SHA if it differs from the container's `origin/main`. Check that `git write-tree` matches after staging the intended paths in both locations. A frozen install may prune old release-age exclusions from `pnpm-workspace.yaml`. Inspect that diff and undo incidental pruning in the private test copy before verification. Verification can format files, so check for unstaged and untracked changes afterward. Recheck after any revision.

The volume belongs to one container. Preserve any unpublished work before rebuilding or removing it. Use GitHub for synchronization between sessions.
