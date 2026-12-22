#!/usr/bin/env bash
# Starts a Claude Code session in a new worktree space: the one way in for programs outside the
# app (the herdr-new / herdr-fork skills, fanout-run-step's spawn.sh), and the git half of the
# Claude New / Claude Fork dialogs (the worktree-request mod runs it with --prepare).
# The branch is made here; Herdr's worktree dialog makes the checkout (through the
# worktree-request mod), so the project's projects.json setup runs before Claude starts.
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
usage: worktree.sh [options] [-- prompt...]
       worktree.sh --args-stdin <<'EOF'
       [options] [-- prompt...]
       EOF
       worktree.sh --prepare [-C <folder>] [--machine <name>] [-b <branch>] [-B <base-ref>] [-n <name>] [--no-fetch]
       worktree.sh --prepare --move [-C <folder>] [--machine <name>]

Fork the current Claude Code session (or start a fresh one with --fresh, or resume
another one by its id with --resume) in a new worktree of the session's repo: a new
Herdr space made by Herdr's worktree dialog, so the project's projects.json setup
runs before Claude starts.
  -b, --branch  branch for the worktree; one that exists is checked out, and one
                already checked out only gets its space shown (no session starts)
                (default: the --name, else <current-branch>_fork; numbered when taken)
  -B, --base    base ref for a new branch (default: origin's default branch, origin/HEAD)
  --no-fetch    don't run `git fetch origin` before making a new branch, which then
                starts from the last fetch
  -n, --name    tab name and Claude session name
  -C, --folder  a folder of the repo (default: the folder Claude started in, else .)
  --machine     the machine that folder is on (`hc machine ls`; default: this one)
  --fresh       start a new Claude session instead of forking this one's history
  -r, --resume  resume that Claude session (its id) instead of forking this one, e.g. a
                removed worktree's session with -b <its branch>; it must be in this
                session's Claude config dir (on --machine, that machine's)
  -m, --model   model for the new session (passed as claude --model, e.g. opus)
  --effort      effort level for the new session (passed as claude --effort)
  --background  keep the shown space: the new worktree space opens without being shown
                (default: it's shown)
  -- prompt...  free text sent to the new session as its first message;
                any words that are not options are taken as the prompt too
                (a fork without one starts with "this is a new session, new focus"
                in its prompt box, not sent)
  --args-stdin  read the whole argument string from stdin instead, so shell
                metacharacters in the prompt reach the session verbatim;
                options before the first standalone `--` are split on
                whitespace, everything after it is the prompt
  --prepare     only make the branch and print {folder, branch} as JSON, or
                {show, checkouts} when it's already checked out; opens nothing
                (the worktree-request mod, for the Claude New / Claude Fork dialogs)
  --move        with --prepare: the branch is the one the folder's checkout has out,
                freed for a worktree by detaching the checkout at the commit the branch
                left origin's default branch; refused with uncommitted changes
USAGE
  exit 2
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

unquote() {
  local s="$1"
  case "$s" in
    \"*\") s="${s#\"}"; s="${s%\"}" ;;
    \'*\') s="${s#\'}"; s="${s%\'}" ;;
  esac
  printf '%s' "$s"
}

if [ "${1:-}" = "--args-stdin" ]; then
  RAW=" $(cat) "
  ARGV=()
  case "$RAW" in
    *[[:space:]]--[[:space:]]*)
      read -r -d "" -a ARGV <<<"${RAW%%[[:space:]]--[[:space:]]*}" || true
      ARGV+=(-- "$(unquote "$(trim "${RAW#*[[:space:]]--[[:space:]]}")")")
      ;;
    *)
      read -r -d "" -a ARGV <<<"$RAW" || true
      ;;
  esac
  set -- ${ARGV[@]+"${ARGV[@]}"}
fi

NAME="" PROMPT="" FRESH="" RESUME="" MODEL="" EFFORT="" BRANCH="" BASE="" FOLDER="" MACHINE="" NO_FETCH="" PREPARE="" MOVE="" BACKGROUND=""
while [ $# -gt 0 ]; do
  case "$1" in
    -b|--branch) BRANCH="$2"; shift 2 ;;
    -B|--base) BASE="$2"; shift 2 ;;
    -n|--name) NAME="$2"; shift 2 ;;
    -C|--folder) FOLDER="$2"; shift 2 ;;
    --machine) MACHINE="$2"; shift 2 ;;
    --no-fetch) NO_FETCH=1; shift ;;
    --prepare) PREPARE=1; shift ;;
    --move) MOVE=1; shift ;;
    --fresh) FRESH=1; shift ;;
    -r|--resume) RESUME="$2"; shift 2 ;;
    -m|--model) MODEL="$2"; shift 2 ;;
    --effort) EFFORT="$2"; shift 2 ;;
    --background) BACKGROUND=1; shift ;;
    -h|--help) usage ;;
    --) shift; PROMPT="$*"; break ;;
    -*) usage ;;
    *) PROMPT="$*"; break ;;
  esac
done
[ -z "$FRESH" ] || [ -z "$RESUME" ] || { echo "error: --fresh and --resume don't go together" >&2; exit 2; }
[ -z "$MOVE" ] || [ -n "$PREPARE" ] || { echo "error: --move needs --prepare" >&2; exit 2; }
[ -z "$MOVE" ] || [ -z "$BRANCH$BASE" ] || { echo "error: --move takes the checkout's own branch, not -b or -B" >&2; exit 2; }

command -v jq >/dev/null 2>&1 || { echo "error: jq not found on PATH" >&2; exit 1; }

if [ -z "$PREPARE" ]; then
  command -v herdr-app >/dev/null 2>&1 || { echo "error: herdr-app not found on PATH" >&2; exit 1; }
  [ -n "${HC_TERMINAL_ID:-}" ] || {
    echo "error: HC_TERMINAL_ID is unset; run this inside a Herdr terminal" >&2
    exit 1
  }
  SPACE=$(hc get "$HC_TERMINAL_ID" --json | jq -r '.labels["herdr.space"] // empty')
  [ -n "$SPACE" ] || {
    echo "error: terminal $HC_TERMINAL_ID has no herdr.space label; is it shown in Herdr?" >&2
    exit 1
  }

  # The session file records the folder Claude started in: the worktree branches from its checkout.
  CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  SID="" STARTED_IN=""
  if [ -n "${CLAUDE_PID:-}" ] && [ -r "$CFG/sessions/$CLAUDE_PID.json" ]; then
    SID=$(jq -r '.sessionId // empty' "$CFG/sessions/$CLAUDE_PID.json")
    STARTED_IN=$(jq -r '.cwd // empty' "$CFG/sessions/$CLAUDE_PID.json")
  fi
  [ -n "$SID" ] || SID="${CLAUDE_CODE_SESSION_ID:-}"
  [ -n "$FRESH" ] || [ -n "$RESUME" ] || [ -n "$SID" ] || {
    echo "error: could not resolve the current Claude session id (run from inside a Claude Code session)" >&2
    exit 1
  }
  [ -n "$FOLDER" ] || FOLDER="$STARTED_IN"

  CMD=(claude)
  # The new terminal doesn't inherit this session's environment: --resume looks for the session in
  # this config dir. Another machine has its own. Unset, Claude's default is ~/.claude with
  # ~/.claude.json: setting it to ~/.claude would move the latter.
  [ -n "$MACHINE" ] || [ -z "${CLAUDE_CONFIG_DIR:-}" ] || CMD=(env "CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR" claude)
  if [ -n "$RESUME" ]; then
    CMD+=(--resume "$RESUME")
  elif [ -z "$FRESH" ]; then
    CMD+=(--resume "$SID" --fork-session)
    # --prefill (not in claude --help) leaves the text in the prompt box, unsent. Same text as claude-fork's.
    [ -n "$PROMPT" ] || CMD+=(--prefill "this is a new session, new focus")
  fi
  [ -z "$MODEL" ] || CMD+=(--model "$MODEL")
  [ -z "$EFFORT" ] || CMD+=(--effort "$EFFORT")
  [ -z "$NAME" ] || CMD+=(--name "$NAME")
  # `--` keeps a prompt that starts with "-" from being read as an option.
  [ -z "$PROMPT" ] || CMD+=(-- "$PROMPT")
  # The terminal starts Claude before any shell prompt, so direnv's hook never runs: load .envrc here.
  # shellcheck disable=SC2016
  CMD=(bash -c 'if command -v direnv >/dev/null; then eval "$(direnv export bash)"; fi; exec "$@"' bash "${CMD[@]}")
fi
[ -n "$FOLDER" ] || FOLDER="$PWD"

# git in the repo, on --machine when given. Nothing may stop to ask for a login (there may be no
# terminal to ask in): saved credentials still work, a fetch that needs more fails. Same as
# git-graph's FETCH; git tries askpass before GIT_TERMINAL_PROMPT, so an empty GIT_ASKPASS goes with it.
TOP="$FOLDER"
g() {
  if [ -n "$MACHINE" ]; then
    hc exec --on "$MACHINE" --timeout 600 --env GCM_INTERACTIVE=0 --env GIT_TERMINAL_PROMPT=0 --env GIT_ASKPASS= \
      -- git -C "$TOP" "$@"
  else
    GCM_INTERACTIVE=0 GIT_TERMINAL_PROMPT=0 GIT_ASKPASS= git -C "$TOP" "$@"
  fi
}

taken() { g show-ref --verify --quiet "refs/heads/$1"; }

# The checkout a branch is checked out in, if any.
worktree_of() {
  g worktree list --porcelain | awk -v ref="branch refs/heads/$1" '
    /^worktree / { path = substr($0, 10) }
    $0 == ref && !found { print path; found = 1 }'
}

# Every checkout's path, as a JSON array (the mod's show() skips spaces in nested ones).
checkouts() {
  g worktree list --porcelain | jq -Rn '[inputs | select(startswith("worktree ")) | .[9:]]'
}

# Origin's default branch, as origin/<name>.
default_base() {
  g symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || {
    echo "error: origin's default branch isn't known in $TOP: run \`git remote set-head origin --auto\` there (or pass -B)" >&2
    return 1
  }
}

TOP=$(g rev-parse --show-toplevel 2>/dev/null) || { echo "error: $FOLDER isn't inside a git checkout" >&2; exit 1; }

# The checkout's own branch, freed for the worktree: git has a branch out in one checkout only.
if [ -n "$MOVE" ]; then
  [ "$(g rev-parse --path-format=absolute --git-common-dir)" = "$(g rev-parse --absolute-git-dir)" ] || {
    echo "error: $TOP is already a worktree of its own" >&2; exit 1; }
  BRANCH=$(g symbolic-ref --quiet --short HEAD) || { echo "error: $TOP has no branch checked out to move" >&2; exit 1; }
  DEFAULT=$(default_base) || exit 1
  [ "$BRANCH" != "${DEFAULT#origin/}" ] || { echo "error: $TOP is on $BRANCH, the default branch: there is no branch to move" >&2; exit 1; }
  CHANGES=$(g -c core.quotePath=false status --porcelain) || { echo "error: git status failed in $TOP" >&2; exit 1; }
  [ -z "$CHANGES" ] || { echo "error: $TOP has uncommitted changes, commit or stash them first:"$'\n'"$CHANGES" >&2; exit 1; }
  LEFT=$(g merge-base "$DEFAULT" HEAD) || { echo "error: $BRANCH has no commit in common with $DEFAULT" >&2; exit 1; }
  g switch --quiet --detach "$LEFT" || { echo "error: couldn't detach $TOP from $BRANCH" >&2; exit 1; }
fi

# The branch: an existing one is reused (SHOWN: the checkout it's already out in), a new one is
# made at the base after a fetch (MADE, START: the commit it starts at).
MADE="" START="" SHOWN=""
if [ -n "$BRANCH" ] && taken "$BRANCH"; then
  SHOWN=$(worktree_of "$BRANCH")
else
  if [ -z "$BRANCH" ]; then
    STEM="$NAME"
    if [ -z "$STEM" ]; then
      CUR=$(g rev-parse --abbrev-ref HEAD 2>/dev/null || true)
      if [ -z "$CUR" ] || [ "$CUR" = "HEAD" ]; then STEM="fork_$(date +%Y%m%d_%H%M%S)"; else STEM="${CUR}_fork"; fi
    fi
    BRANCH="$STEM" N=2
    while taken "$BRANCH"; do
      BRANCH="${STEM}${N}"; N=$((N + 1))
    done
  fi
  if [ -z "$BASE" ]; then
    BASE=$(default_base) || exit 1
  fi
  if [ -z "$NO_FETCH" ]; then
    g fetch --quiet origin || { echo "error: git fetch origin failed in $TOP (--no-fetch skips it)" >&2; exit 1; }
  fi
  g branch --no-track "$BRANCH" "$BASE" >/dev/null || { echo "error: couldn't make branch $BRANCH at $BASE" >&2; exit 1; }
  MADE=1
  START=$(g rev-parse --verify "refs/heads/$BRANCH")
fi

if [ -n "$PREPARE" ]; then
  if [ -n "$SHOWN" ]; then
    jq -n --arg show "$SHOWN" --argjson checkouts "$(checkouts)" '{show: $show, checkouts: $checkouts}'
  else
    jq -n --arg folder "$TOP" --arg branch "$BRANCH" '{folder: $folder, branch: $branch}'
  fi
  exit 0
fi

# herdr-app do can't pass props to a dialog: the worktree-request mod opens my-worktree with these.
REQUEST="$HOME/.cache/herdr/worktree-request.json"
mkdir -p "$(dirname "$REQUEST")"
if [ -n "$SHOWN" ]; then
  jq -n --arg space "$SPACE" --arg show "$SHOWN" --argjson checkouts "$(checkouts)" \
    '{created: (now * 1000 | floor), space: $space, show: $show, checkouts: $checkouts}' > "$REQUEST"
  herdr-app do mod.open --name worktree-request >/dev/null
  echo "error: branch $BRANCH is already checked out in $SHOWN: showed its space, no session started" >&2
  exit 1
fi

# Deletes the branch made here when no checkout came of it, so a rerun retries instead of
# finding it taken. Kept if it moved off its start.
fail() {
  if [ -n "$MADE" ] && [ "$(g rev-parse -q --verify "refs/heads/$BRANCH")" = "$START" ] && [ -z "$(worktree_of "$BRANCH")" ]; then
    g branch -D "$BRANCH" >/dev/null 2>&1 || true
  fi
  echo "error: $1" >&2
  exit 1
}

# Whether Herdr's worktree dialog (or worktree-request, which opens it) is up. When status
# can't be read, assume it is, so only a dialog seen closed counts.
dialog_open() {
  local status
  status=$(herdr-app status 2>/dev/null) || return 0
  printf '%s' "$status" | jq -e 'any(.overlays[]?; . == "worktree-request" or . == "my-worktree")' >/dev/null
}

# Whether a branch's `git worktree add` is still running: git locks the checkout with the
# reason "initializing" until it's done.
initializing() {
  g worktree list --porcelain | awk -v ref="branch refs/heads/$1" '
    /^worktree / { hit = 0 }
    $0 == ref { hit = 1 }
    hit && $0 == "locked initializing" { found = 1 }
    END { exit !found }'
}

jq -n --arg space "$SPACE" --arg folder "$TOP" --arg branch "$BRANCH" --arg name "$NAME" --arg bg "$BACKGROUND" \
  --argjson argv "$(printf '%s\0' "${CMD[@]}" | jq -Rs 'split("\u0000")[:-1]')" \
  '{created: (now * 1000 | floor), space: $space, folder: $folder, branch: $branch, argv: $argv}
   + (if $name != "" then {tab: $name} else {} end)
   + (if $bg != "" then {focus: false} else {} end)' > "$REQUEST"
herdr-app do mod.open --name worktree-request >/dev/null || fail "herdr-app couldn't open worktree-request"

# The dialog queues the creation and closes; the queued job registers the checkout within
# seconds. A dialog closed for 15s with no checkout was dismissed before it queued anything.
WT_PATH="" CLOSED=0
while :; do
  WT_PATH=$(worktree_of "$BRANCH")
  [ -z "$WT_PATH" ] || break
  if dialog_open; then CLOSED=0; else CLOSED=$((CLOSED + 1)); fi
  [ "$CLOSED" -lt 15 ] || fail "the worktree dialog closed without creating a checkout of $BRANCH; see Herdr's toasts"
  sleep 1
done
# git worktree add can take a while on a big repo (worktree-jobs gives it 600s).
for _ in $(seq 600); do
  initializing "$BRANCH" || break
  sleep 1
done
initializing "$BRANCH" && { echo "error: git worktree add still running after 600s in $WT_PATH" >&2; exit 1; }
[ -n "$(worktree_of "$BRANCH")" ] || fail "git worktree add failed for $BRANCH; see Herdr's toasts"

if [ -n "$RESUME" ]; then
  echo "session:        $RESUME (resumed)"
elif [ -n "$FRESH" ]; then
  echo "session:        fresh"
else
  echo "forked session: $SID"
fi
if [ -n "$MADE" ]; then
  echo "branch:         $BRANCH (from $BASE, $START)"
else
  echo "branch:         $BRANCH (an existing branch)"
fi
echo "worktree:       $WT_PATH"
echo "space:          a new space, under the repo's space${BACKGROUND:+, in the background}"
echo "command:        $(printf '%q ' "${CMD[@]}")"
