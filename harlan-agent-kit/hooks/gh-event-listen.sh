#!/usr/bin/env bash
# PreToolUse (Bash): prefer `gh event listen` over polling loops for GitHub pull requests.
#
# `gh pr checks --watch` and shell `sleep` loops poll GitHub on a timer instead of
# receiving push events. `gh event listen` streams pull request events in real time
# on github.com when the CLI and account support Event Streams.
#
# Non-PR workflow watches (`gh run watch`, such as post-merge deploys on main) stay
# allowed because `gh event listen` subscribes only to pull request URLs.
source "$(dirname "$0")/check-config.sh"
source "$(dirname "$0")/hit-log.sh"
is_hook_disabled "gh-event-listen" && exit 0

input=$(cat)

deny() {
  jq -nc --arg reason "$1" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$reason}}'
  log_hook_hit deny "$1" "$input"
  exit 0
}

command=$(printf '%s' "$input" | jq -r '.tool_input.command // .tool_input.cmd // empty')
[ -n "$command" ] || exit 0
# Skip command parsing unless gh appears or a backslash could split it across lines.
[[ "$command" == *\\* || "$command" == *gh* ]] || exit 0

# GitHub Event Streams only supports github.com.
if [ -n "${GH_HOST:-}" ] && [ "${GH_HOST}" != github.com ]; then
  exit 0
fi
if [[ "$command" =~ (^|[^A-Za-z0-9_-])(--hostname|--host)(=|[[:space:]]+)[\'\"]?([^[:space:]\'\"&;|]+) ]]; then
  host_val="${BASH_REMATCH[4]}"
  if [ "$host_val" != github.com ]; then
    exit 0
  fi
fi

gh_supports_event_listen() {
  local candidate=''
  if [ -n "${HOME:-}" ] && [ -x "${HOME}/.local/share/harlan-agent-kit/tools/bin/gh" ]; then
    candidate="${HOME}/.local/share/harlan-agent-kit/tools/bin/gh"
  elif command -v gh >/dev/null 2>&1; then
    candidate="$(command -v gh)"
  else
    return 1
  fi
  "$candidate" event listen --help >/dev/null 2>&1
}

source "$(dirname "$0")/command-text.sh"
code=$(command_code "$command")

lead_item='[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|env|command|exec|time|timeout[[:space:]]+[^[:space:]]+|do|then|else|!'
gh_bin='([^[:space:]]*/)?(agent-)?gh'
repo_opt='((-R|--repo)[[:space:]]+[^[:space:]]+|--repo=[^[:space:]]+|-R[^[:space:]]+)'
gh_prefix="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*${gh_bin}([[:space:]]+${repo_opt})*"
pr_checks_re="${gh_prefix}[[:space:]]+pr[[:space:]]+checks([[:space:]]|$)"
gh_poll_read_re="${gh_prefix}[[:space:]]+(pr[[:space:]]+(view|checks|list|status|diff)|run[[:space:]]+list|api[[:space:]]+[^[:space:]]*(pulls|check-runs|check-suites|reviews|comments|status))([[:space:]]|$)"
sleep_re="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*([^[:space:]]*/)?sleep[[:space:]]+"
loop_start_re="^[[:space:]\(\`]*(while|until|for)[[:space:]]+"
loop_end_re="^[[:space:]\(\`]*done([[:space:]\)]|$)"

IFS=';|&' read -r -a calls <<< "$code"
for call in "${calls[@]}"; do
  if [[ "$call" =~ $pr_checks_re ]] && [[ "$call" =~ [[:space:]]--watch(=true)?([[:space:]]|$) ]]; then
    gh_supports_event_listen || exit 0
    deny 'Use gh event listen instead of polling gh pr checks --watch. Run: gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1 --timeout 15m. Read current checks once after the stream attaches and again after each event.'
  fi
done

# Detect hand-rolled shell polling loops that sleep and repeatedly query GitHub PR or check state.
loop_depth=0
loop_has_sleep=false
loop_has_gh_read=false
for call in "${calls[@]}"; do
  if [[ "$call" =~ $loop_start_re ]]; then
    if [ "$loop_depth" -eq 0 ]; then
      loop_has_sleep=false
      loop_has_gh_read=false
    fi
    loop_depth=$((loop_depth + 1))
    # `until gh pr checks ...` puts the read right inside the loop header.
    header_cmd="${call#*"${BASH_REMATCH[1]}"}"
    if [[ "$header_cmd" =~ $gh_poll_read_re ]]; then
      loop_has_gh_read=true
    fi
    continue
  fi
  if [ "$loop_depth" -gt 0 ]; then
    if [[ "$call" =~ $sleep_re ]]; then
      loop_has_sleep=true
    fi
    if [[ "$call" =~ $gh_poll_read_re ]]; then
      loop_has_gh_read=true
    fi
    if [[ "$call" =~ $loop_end_re ]]; then
      loop_depth=$((loop_depth - 1))
      if [ "$loop_depth" -eq 0 ] && [ "$loop_has_sleep" = true ] && [ "$loop_has_gh_read" = true ]; then
        gh_supports_event_listen || exit 0
        deny 'Avoid sleep polling loops for GitHub pull requests. Use gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1 --timeout 15m, and read current state after attach and after each event. For non-PR workflow runs, use agent-gh run watch RUN_ID --interval 60 --compact.'
      fi
    fi
  fi
done
exit 0
