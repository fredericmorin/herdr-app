#!/bin/bash
# Resumes a moved Claude session here: ends the terminal it still runs in, then runs the command.
# Runs in the new worktree's terminal, so a worktree that couldn't be made leaves the session alone.
# usage: take-over.sh <terminal> <Claude's sessions/<pid>.json> <command...>
terminal="$1" file="$2"
shift 2
command=("$@")

give_up() {
  echo "Couldn't move the Claude session: $1" >&2
  printf 'Once it has ended, resume it here with:\n ' >&2
  printf ' %q' "${command[@]}" >&2
  echo >&2
  exit 1
}

# It was idle when the move was asked for, but making the worktree takes a while.
status=$(jq -r .status "$file") || give_up "can't read $file"
[ "$status" = idle ] || give_up "it's $status again in $terminal"
pid=$(jq -r .pid "$file")
hc kill "$terminal" >/dev/null || give_up "hc kill $terminal failed"
for _ in $(seq 150); do
  kill -0 "$pid" 2>/dev/null || exec "${command[@]}"
  sleep 0.1
done
give_up "Claude (pid $pid) is still running"
