#!/usr/bin/env bash
# The driver (ADR-020, "The driver"): one fresh driver session per iteration, repeated until stopped.
# Run it in the devcontainer, in a VS Code terminal (git and gh borrow VS Code's forwarded credentials):
#   pnpm drive [--driver claude|pi] [--agent pi|claude] [--parallel 2] [--allow-pi-specs]
# Stop it with: touch ~/.tactus/drive/STOP  (it finishes the session). Only one runs at a time: a second exits 1.
# --driver is who runs the loop: claude (the default, `/drive`) or pi (.pi/prompts/drive.md), for when Claude's usage
# is spent.
# --agent is who builds Agent issues: pi (the default, from briefs, pnpm pi:runs) or claude (Claude Code's own
# subagents, .claude/agents/builder.md and build-reviewer.md, on the driver's model, with no briefs). A Pi driver can't
# run those, so --driver pi --agent claude is refused.
# --parallel is how many Agent issues build at once. A Pi driver counts as one of them, so it starts one fewer.
# Between iterations, when a review is due (scripts/agent-merge.ts --review-due: 10 builds by Pi or the driver since
# the last one), a build is labeled needs-review, merged PRs wait for a deep review (scripts/deep-review.ts: 3 of them,
# or any when there's nothing else to do), or a Pi driver left a note, a Claude driver runs one `/review-builds`
# session on the review model instead. A Pi driver only records what's due in review-queue.json (scripts/drive-queue.ts),
# and exits when nothing else is left. It also exits when OpenRouter is down or out of credit.
# While a Claude usage limit lasts, a Claude driver goes on with what needs no model of its own: it merges green PRs
# (scripts/agent-merge.ts) and, with --agent pi, starts briefed builds (scripts/drive-wait.ts).
# Env: DRIVE_DRIVER, DRIVE_AGENT, DRIVE_PARALLEL, and DRIVE_ALLOW_PI_SPECS=1 (the same choices; the options win),
# DRIVE_MODEL (default sonnet), DRIVE_REVIEW_MODEL (default opus), DRIVE_MAX_USD (per-session API cap; only applies to
# API-key billing), PI_MODEL (default deepseek-flash-latest), and PI_DRIVER_MODEL, PI_BUILD_MODEL, and PI_REVIEW_MODEL
# (default PI_MODEL).
# Each session runs with permissions bypassed: the container is the sandbox, and scripts/driver-guard.ts refuses pushes
# to main, force-pushes, and operator-only gh calls. Claude loads it through .claude/driver-settings.json, and Pi
# through .pi/extensions/guard, which also keeps a Pi driver off the harness, the golden data, and (without
# --allow-pi-specs) specs/ and briefs.
# driver-settings.json also keeps what the driver never uses out of its context (claude.ai connectors, synced plugins
# and skills, bundled skills, spare tools and agents). A Claude feature a skill starts to need has to come off its lists.
set -u

usage() {
  echo "usage: pnpm drive [--driver claude|pi] [--agent pi|claude] [--parallel <builds at once, 1 to 9>] [--allow-pi-specs]" >&2
  exit 2
}
args=("$@")
driver="${DRIVE_DRIVER:-claude}"
agent="${DRIVE_AGENT:-pi}"
parallel="${DRIVE_PARALLEL:-2}"
allow_pi_specs="${DRIVE_ALLOW_PI_SPECS:-0}"
while [ $# -gt 0 ]; do
  case "$1" in
    --driver) [ $# -ge 2 ] || usage; driver="$2"; shift 2 ;;
    --driver=*) driver="${1#*=}"; shift ;;
    --agent) [ $# -ge 2 ] || usage; agent="$2"; shift 2 ;;
    --agent=*) agent="${1#*=}"; shift ;;
    --parallel) [ $# -ge 2 ] || usage; parallel="$2"; shift 2 ;;
    --parallel=*) parallel="${1#*=}"; shift ;;
    --allow-pi-specs) allow_pi_specs=1; shift ;;
    *) usage ;;
  esac
done
case "$driver" in claude | pi) ;; *) usage ;; esac
case "$agent" in claude | pi) ;; *) usage ;; esac
case "$parallel" in [1-9]) ;; *) usage ;; esac
case "$allow_pi_specs" in 0 | 1) ;; *) usage ;; esac
if [ "$driver" = pi ] && [ "$agent" = claude ]; then
  echo "drive: --driver pi --agent claude isn't supported: Pi can't run Claude Code's subagents" >&2
  exit 2
fi

LOGS="$HOME/.tactus/drive"
QUEUE="$LOGS/review-queue.json"
mkdir -p "$LOGS"

# One driver at a time: two would share this checkout, the STOP file, and the same issues. flock runs this script
# again and holds the lock until it ends, however it ends. -o keeps the lock from the detached Pi builds, which
# outlive the driver and would otherwise block the next one.
if [ -z "${DRIVE_LOCKED:-}" ]; then
  DRIVE_LOCKED=1 flock --nonblock --close --conflict-exit-code 75 "$LOGS/lock" bash "$0" ${args[@]+"${args[@]}"}
  code=$?
  [ "$code" -eq 75 ] || exit "$code"
  echo "drive: another driver is already running. To stop it after its session: touch $LOGS/STOP" >&2
  exit 1
fi
unset DRIVE_LOCKED # or a driver started from inside a session would skip the lock

cd "$(git rev-parse --show-toplevel)"

STOP="$LOGS/STOP"
rm -f "$STOP"

export TACTUS_DRIVER=1
# How many merged PRs must wait for a deep review before one starts. A Pi driver only records them, so it counts any.
DEEP_REVIEWS=3
deep_min=$DEEP_REVIEWS
[ "$driver" = claude ] || deep_min=1
# By default `claude -p` drops a subagent that is still working 10 minutes after the main session has nothing else to do.
# A build takes longer; an hour still ends one that hangs.
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000

say() { echo "$(date -u +%FT%TZ) drive: $*" | tee -a "$LOGS/drive.log"; }

# Runs one Claude Code session: $1 the model, $2 the prompt, $3 the log's suffix. Sets $code and $tail_text.
session_claude() {
  local model="$1" prompt="$2" suffix="$3" who_name who_email
  log="$LOGS/$(date -u +%Y%m%dT%H%M%SZ)$suffix.log"
  IFS=$'\t' read -r who_name who_email < <(node scripts/identity.ts claude driver "$model")
  say "session (claude:$model) -> $log"
  env GIT_AUTHOR_NAME="$who_name" GIT_AUTHOR_EMAIL="$who_email" \
    GIT_COMMITTER_NAME="$who_name" GIT_COMMITTER_EMAIL="$who_email" \
    TACTUS_DRIVER="$([ "$suffix" = -review ] && echo review || echo 1)" \
    claude -p "$prompt" \
    --model "$model" \
    --dangerously-skip-permissions \
    --settings .claude/driver-settings.json \
    ${DRIVE_MAX_USD:+--max-budget-usd "$DRIVE_MAX_USD"} \
    --output-format stream-json --verbose >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
}

# Runs one Pi driver session. Sets $code and $tail_text.
session_pi() {
  local model="${PI_DRIVER_MODEL:-${PI_MODEL:-deepseek-flash-latest}}" who_name who_email stamp builds prompt
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  log="$LOGS/$stamp.log"
  builds=$((parallel > 1 ? parallel - 1 : 1))
  prompt="Driver: pi. Agent: pi. Build limit: $builds. Allow-pi-specs: $allow_pi_specs."$'\n\n'"$(sed '1,/^---$/d' .pi/prompts/drive.md)"
  IFS=$'\t' read -r who_name who_email < <(node scripts/identity.ts pi driver "$model")
  say "session (pi:$model) -> $log"
  env TACTUS_PI_DRIVER=1 TACTUS_ALLOW_PI_SPECS="$allow_pi_specs" \
    GIT_AUTHOR_NAME="$who_name" GIT_AUTHOR_EMAIL="$who_email" \
    GIT_COMMITTER_NAME="$who_name" GIT_COMMITTER_EMAIL="$who_email" \
    pi --approve -e .pi/extensions/guard/index.ts -p \
    --session-dir "$HOME/.pi/agent/sessions/drive/$stamp" \
    --model "$model" \
    "$prompt" >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
}

# A Pi outage is not a build failure: stop and tell the operator instead of looping.
pi_outage() {
  [ "$code" -eq 127 ] ||
    grep -qiE '402 Payment Required|insufficient.?credit|out of credit|credit balance|rate.?limit|too many requests|overloaded|"(errorMessage|error)":"[^"]*(402|429|5[0-9][0-9])|ENOTFOUND|ECONNREFUSED|ECONNRESET|socket hang up' <<<"$tail_text"
}

# Gets this checkout onto an up-to-date main. A session can end mid-edit (the usage limit ends it at any moment): keep
# what it left, out of the way; its committed work is on its drive/<n> branch, where the next session finds it.
update_main() {
  if [ -n "$(git status --porcelain)" ]; then
    git stash push -q --include-untracked -m "drive.sh: left uncommitted on $(git branch --show-current) before $(date -u +%FT%TZ)" &&
      say "the last session left uncommitted changes: stashed (git stash list)"
  fi
  git switch -q main && git pull -q --rebase && pnpm install --frozen-lockfile --silent
}

# One round of what needs no Claude session: merge the green PRs, then start one briefed build if there's room.
# The details go to wait.log. Returns 0 when it started a build, so the next one can follow soon.
work_without_claude() {
  local issue merged
  echo "$(date -u +%FT%TZ)" >>"$LOGS/wait.log"
  if ! node scripts/drive-wait.ts main 2>>"$LOGS/wait.log"; then
    # Merging and building on a broken main would only burn attempts, and nobody is there to fix it.
    echo "main's CI is red, or can't be read: merging and starting nothing" >>"$LOGS/wait.log"
    return 1
  fi
  merged=$(node scripts/agent-merge.ts --drive-prs 2>&1 | tee -a "$LOGS/wait.log" | grep '^MERGE ')
  [ -z "$merged" ] || while IFS= read -r line; do say "  $line"; done <<<"$merged"
  [ "$agent" = pi ] || return 1
  issue=$(node scripts/drive-wait.ts next "$parallel" 2>>"$LOGS/wait.log")
  [ -n "$issue" ] || return 1
  say "  building #$issue"
  mkdir -p "$HOME/.pi/agent/runs"
  setsid nohup pnpm pi:runs "$issue" >"$HOME/.pi/agent/runs/launch-$issue.log" 2>&1 </dev/null &
}

# Waits $1 seconds, or until STOP, doing that work every 5 minutes (a minute after starting a build).
wait_working() {
  local end now pause updated=""
  end=$(($(date -u +%s) + $1))
  while [ ! -e "$STOP" ]; do
    pause=300
    if [ -z "$updated" ]; then
      if update_main; then updated=1; else say "couldn't update main; retrying in 5 min"; fi
    fi
    if [ -n "$updated" ] && work_without_claude; then pause=60; fi
    now=$(date -u +%s)
    [ "$now" -lt "$end" ] || return 0
    sleep $((end - now < pause ? end - now : pause))
    [ "$(date -u +%s)" -lt "$end" ] || return 0
  done
}

# Out of credits or throttled (Claude): wait until the reset time the message gives ("resets 2:40am (UTC)"), plus
# a minute, or an hour when it gives none. Returns 1 when that wasn't the problem.
limited() {
  grep -qiE 'usage.?limit|rate.?limit|hit your [^ ]+ limit|overloaded|credit balance' <<<"$tail_text" || return 1
  local reset at now wait=3600
  reset=$(grep -oE 'resets [0-9]{1,2}(:[0-9]{2})?[ap]m \(UTC\)' <<<"$tail_text" | tail -1 | sed -E 's/^resets (.*) \(UTC\)$/\1/')
  if [ -n "$reset" ] && at=$(date -u -d "$reset" +%s 2>/dev/null); then
    now=$(date -u +%s)
    # Just past (a clock a little off): try again in a minute. Long past: it means that time tomorrow.
    if [ "$at" -le "$now" ] && [ $((now - at)) -lt 3600 ]; then at=$now; elif [ "$at" -le "$now" ]; then at=$((at + 86400)); fi
    wait=$((at - now + 60))
  fi
  say "usage limit or throttling; waiting $((wait / 60)) min, landing what's ready meanwhile"
  wait_working "$wait"
}

# The merged PRs that wait for a strong model's deep review, when there are at least $1. This also adds new ones to it.
deep_due() { node scripts/deep-review.ts --due "$1" 2>>"$LOGS/deep-review.log"; }

# What a review must cover now: a due batch ("the builds since <sha>"), the issues labeled needs-review, and deep
# reviews. Prints nothing when no review is needed.
due_scope() {
  local since failed deep scope
  since=$(node scripts/agent-merge.ts --review-due 2>/dev/null) || since=""
  failed=$(gh issue list --label needs-review --state open --json number --jq 'map("#\(.number)") | join(" ")' 2>/dev/null) || failed=""
  deep=$(deep_due "$deep_min") || deep=""
  scope="${since:+the builds since $since}${since:+${failed:+, and }}${failed:+the failed builds of $failed}"
  echo "$scope${scope:+${deep:+, and }}${deep:+the deep reviews of PRs $deep}"
}

# The same, plus the notes a Pi driver left: the review takes each off the queue, so they also change the scope.
review_scope() {
  local due notes
  due=$(due_scope)
  notes=$(node scripts/drive-queue.ts notes "$QUEUE" 2>/dev/null) || notes=0
  if [ "${notes:-0}" -gt 0 ]; then notes="the $notes note(s) in $QUEUE"; else notes=""; fi
  echo "$due${due:+${notes:+, and }}$notes"
}

running_builds() { pgrep -fc '^node scripts/pi-runs.ts' || true; }

# Running builds, plus open PRs whose checks haven't finished: work that will need a driver soon.
pending_work() {
  local prs
  prs=$(gh pr list --state open --limit 100 --json statusCheckRollup --jq \
    '[.[] | select(any(.statusCheckRollup[]?; (.status // .state) | IN("QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED", "EXPECTED")))] | length' 2>/dev/null) || prs=0
  echo $(($(running_builds) + ${prs:-0}))
}

# Nothing workable: wait up to 30 minutes, but go again as soon as $1 (a count: running_builds, or pending_work) drops,
# since a finished build or check is new work. Builds run detached (pnpm pi:runs), so they outlive sessions.
idle() {
  local before now
  before=$("$1")
  for _ in $(seq 60); do
    sleep 30
    now=$("$1")
    [ "$now" -lt "$before" ] && return
  done
}

if [ "$driver" = pi ]; then
  say "driver: pi (allow-pi-specs: $allow_pi_specs), agent: pi, up to $parallel Pi sessions at once, this one included"
else
  say "driver: claude, agent: $agent, up to $parallel builds at once"
fi
idles=0 # Pi sessions in a row that found nothing to do while only a review waited
failed_scope="" failures=0
while [ ! -e "$STOP" ]; do
  if ! update_main; then
    say "couldn't update main; retrying in 10 min"
    sleep 600
    continue
  fi

  node scripts/drive-queue.ts due "$QUEUE" "$(due_scope)"
  if [ "$driver" = pi ]; then
    session_pi
    # The prompt ends every iteration with one DRIVE: line.
    status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
    say "exit $code, ${status:-no DRIVE line}"
    if [ "$status" = "DRIVE: OUTAGE" ] || { [ -z "$status" ] && pi_outage; }; then
      say "Pi or OpenRouter is unavailable: exiting for the operator"
      exit 1
    fi
    if [ "$status" != "DRIVE: IDLE" ]; then
      idles=0
      [ "$status" = "DRIVE: CONTINUE" ] || sleep 300
      continue
    fi
    waiting=$(node scripts/drive-queue.ts list "$QUEUE")
    if [ -z "$waiting" ] || [ "$(pending_work)" -gt 0 ]; then
      idles=0
      idle pending_work
      continue
    fi
    # Only a review is left. A check may have finished after the session looked, so ask once more before exiting.
    idles=$((idles + 1))
    [ "$idles" -ge 2 ] || continue
    say "only reviews are left, and they wait for Claude:"
    while IFS= read -r line; do say "  $line"; done <<<"$waiting"
    say "exiting for the operator: pnpm drive --driver claude runs them first"
    exit 0
  fi

  scope=$(review_scope)
  # A review of the same scope that failed twice is skipped until the scope changes, so it can't burn the review model.
  if [ -n "$scope" ] && { [ "$scope" != "$failed_scope" ] || [ "$failures" -lt 2 ]; }; then
    session_claude "${DRIVE_REVIEW_MODEL:-opus}" \
      "/review-builds $scope. You were started by scripts/drive.sh: follow \"Run by the driver\"." "-review"
    git pull -q --rebase
    if [ "$(review_scope)" != "$scope" ]; then
      say "review exit $code: landed"
    elif ! limited; then
      if [ "$scope" = "$failed_scope" ]; then failures=$((failures + 1)); else failures=1 failed_scope=$scope; fi
      say "review exit $code, but $scope still needs one (failure $failures)"
      [ "$failures" -ge 2 ] && say "skipping reviews of that scope until it changes: read the -review logs"
      sleep 300
    fi
    continue
  fi

  session_claude "${DRIVE_MODEL:-sonnet}" "/drive $agent $parallel" ""
  # The skill ends every iteration with one DRIVE: line (.claude/skills/drive/SKILL.md, "End").
  status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
  say "exit $code, ${status:-no DRIVE line}"
  was=$deep_min
  deep_min=$DEEP_REVIEWS
  case "$status" in
    "DRIVE: IDLE") # nothing workable: everything left waits on the operator, CI, or a build
      if [ "$was" = "$DEEP_REVIEWS" ] && [ -n "$(deep_due 1)" ]; then
        deep_min=1 # a good time for a deep review, however few wait
      else
        idle running_builds
      fi
      ;;
    "DRIVE: CONTINUE") ;;      # go again right away
    *) limited || sleep 300 ;; # a crash or a missing DRIVE line: back off, then try again
  esac
done
say "stopped ($STOP)"
