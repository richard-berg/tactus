#!/usr/bin/env bash
# Print the private directory so callers can cd there before starting an agent.
set -eu
topic=${1:-agent}
[[ "$topic" =~ ^(agent|pi/[1-9][0-9]*|drive/[1-9][0-9]*|review|specs)$ ]] || exit 2
id=$(node -p 'require("node:crypto").randomBytes(8).toString("hex")')
ref=$(git ls-remote --exit-code origin refs/heads/main)
base=${ref%%[[:space:]]*}
[[ "$base" =~ ^[a-f0-9]{40}$ ]] || exit 1
git fetch -q --no-tags --no-write-fetch-head origin "$base"
dir=$(mktemp -d "$HOME/tactus-agent.XXXXXXXX")
git worktree add -q --no-track -b "$topic-$id" "$dir" "$base"
printf '%s\n' "$dir"
