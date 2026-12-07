#!/bin/bash
# Claude Code with the config dir projects.json gives this folder's repo (claude.configDir, via
# ./config-dir.mjs) as CLAUDE_CONFIG_DIR; without one the environment is left as it is. The repo's
# git.email, when set, becomes its local user.email (worktrees share it), so commits use it.
# Every Claude session Herdr starts on this computer goes through here: claude-new (Board Start,
# Cmd+Shift+N, New worktree), claude-fork, and programs.json's claude entry (the + menu, git-graph).
# It also loads the folder's direnv (.envrc), e.g. a repo's bin/claude shim on PATH.
# An invalid projects.json stops here with its error rather than start Claude with the wrong config.
out=$(node "$(dirname "$0")/config-dir.mjs" --email "$PWD") || exit 1
{ IFS= read -r dir; IFS= read -r email; } <<<"$out"
if [ -n "$dir" ]; then export CLAUDE_CONFIG_DIR="$dir"; fi
# Written only when it differs: a write takes git's config lock, which another session starting at once would hit.
if [ -n "$email" ] && [ "$(git config --local --get user.email)" != "$email" ]; then
  git config --local user.email "$email" || exit 1
fi
# Herdr runs this before the shell's first prompt, so direnv's prompt hook hasn't loaded this folder's .envrc yet.
if command -v direnv >/dev/null; then eval "$(direnv export bash)"; fi
exec claude "$@"
