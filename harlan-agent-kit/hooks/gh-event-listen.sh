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

call_targets_non_github_host() {
  local text=$1 host_val=''
  if [[ "$text" =~ (^|[[:space:]])GH_HOST=([^[:space:]&;|]+) ]]; then
    host_val="${BASH_REMATCH[2]}"
    [ "$host_val" != github.com ] && return 0
  fi
  if [[ "$text" =~ (^|[^A-Za-z0-9_-])(--hostname|--host)(=|[[:space:]]+)([^[:space:]&;|]+) ]]; then
    host_val="${BASH_REMATCH[4]}"
    [ "$host_val" != github.com ] && return 0
  fi
  # Host-qualified repo selector: HOST/OWNER/REPO (space-separated, `=`, or attached `-RHOST/OWNER/REPO`).
  if [[ "$text" =~ (^|[[:space:]])((-R|--repo)(=|[[:space:]]+)|-R)([A-Za-z0-9._-]+)/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+ ]]; then
    host_val="${BASH_REMATCH[5]}"
    [ "$host_val" != github.com ] && return 0
  fi
  if [[ "$text" =~ https?://([^/[:space:]&;|]+)/ ]]; then
    host_val="${BASH_REMATCH[1]}"
    [ "$host_val" != github.com ] && return 0
  fi
  return 1
}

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
# Quote-preserving segments keep quoted hosts, `$var` arguments, and `"$(gh ...)"` command substitutions visible
# while preserving identical `;|&` command boundaries with `$code`.
code_quoted=$(command_code "$command" true)

lead_item='[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|env|command|exec|time|timeout[[:space:]]+[^[:space:]]+|do|then|else|!'
gh_bin='([^[:space:]\(\`]*\/)?(agent-)?gh'
repo_opt='((-R|--repo)[[:space:]]+[^[:space:]]+|--repo=[^[:space:]]+|-R[^[:space:]]+)'
gh_prefix="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*${gh_bin}([[:space:]]+${repo_opt})*"
pr_checks_re="${gh_prefix}[[:space:]]+pr[[:space:]]+checks([[:space:]]|$)"
# Match gh/agent-gh PR or check reads at command position or inside `$(...)` / backticks.
gh_poll_read_re="(^|[[:space:]\(\`=])${gh_bin}([[:space:]]+${repo_opt})*[[:space:]]+(pr[[:space:]]+(view|checks|list|status|diff)|run[[:space:]]+list|api[[:space:]]+[^[:space:]]*(pulls(/[0-9]+)?|check-runs|check-suites|reviews|comments|status))([[:space:]\)\`]|$)"
gh_subshell_read_re="(\\\$\(|\\\$[[:space:]]+|\`)[[:space:]]*((${lead_item})[[:space:]]+)*${gh_bin}([[:space:]]+${repo_opt})*[[:space:]]+(pr[[:space:]]+(view|checks|list|status|diff)|run[[:space:]]+list|api[[:space:]]+[^[:space:]]*(pulls(/[0-9]+)?|check-runs|check-suites|reviews|comments|status))([[:space:]\)\`]|$)"
sleep_re="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*([^[:space:]]*/)?sleep[[:space:]]+"
loop_start_re="^[[:space:]\(\`]*(while|until|for)[[:space:]]+"
for_var_re="^[[:space:]\(\`]*for[[:space:]]+([A-Za-z_][A-Za-z0-9_]*)[[:space:]]+in([[:space:]]|$)"
loop_end_re="^[[:space:]\(\`]*done([[:space:]\)]|$)"

IFS=';|&' read -r -a calls <<< "$code"
IFS=';|&' read -r -a quoted_calls <<< "$code_quoted"
for i in "${!calls[@]}"; do
  call="${calls[$i]}"
  qcall="${quoted_calls[$i]:-$call}"
  if [[ "$call" =~ $pr_checks_re ]] && [[ "$call" =~ [[:space:]]--watch(=true)?([[:space:]]|$) ]]; then
    call_targets_non_github_host "$qcall" && continue
    gh_supports_event_listen || exit 0
    deny 'Use gh event listen instead of polling gh pr checks --watch. Run: gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1 --timeout 15m. Start the listener first, then read current checks once after attach and again after each event. If Event Streams is unavailable for this account, fall back to agent-gh run watch RUN_ID --interval 60 --compact.'
  fi
done

# Detect hand-rolled shell polling loops that sleep and repeatedly query GitHub PR or check state.
loop_depth=0
loop_has_sleep=false
loop_has_gh_read=false
loop_non_github=false
loop_for_var=''
loop_uses_for_var=false
for i in "${!calls[@]}"; do
  call="${calls[$i]}"
  qcall="${quoted_calls[$i]:-$call}"
  if [[ "$call" =~ $loop_start_re ]]; then
    loop_kind="${BASH_REMATCH[1]}"
    if [ "$loop_depth" -eq 0 ]; then
      loop_has_sleep=false
      loop_has_gh_read=false
      loop_non_github=false
      loop_for_var=''
      loop_uses_for_var=false
      if [[ "$call" =~ $for_var_re ]]; then
        loop_for_var="${BASH_REMATCH[1]}"
      fi
    fi
    loop_depth=$((loop_depth + 1))
    # `while`/`until` condition headers run on every iteration; a `for ... in $(gh ...)` header runs once.
    if [ "$loop_kind" != for ]; then
      header_cmd="${call#*"$loop_kind"}"
      qheader_cmd="${qcall#*"$loop_kind"}"
      if [[ "$header_cmd" =~ $gh_poll_read_re ]] || [[ "$qheader_cmd" =~ $gh_subshell_read_re ]]; then
        loop_has_gh_read=true
        call_targets_non_github_host "$qheader_cmd" && loop_non_github=true
      fi
    fi
    continue
  fi
  if [ "$loop_depth" -gt 0 ]; then
    if [[ "$call" =~ $sleep_re ]]; then
      loop_has_sleep=true
    fi
    if [[ "$call" =~ $gh_poll_read_re ]] || [[ "$qcall" =~ $gh_subshell_read_re ]]; then
      loop_has_gh_read=true
      call_targets_non_github_host "$qcall" && loop_non_github=true
      if [ -n "$loop_for_var" ] && [[ "$qcall" =~ \$\{?${loop_for_var}\}?([^A-Za-z0-9_]|$) ]]; then
        loop_uses_for_var=true
      fi
    fi
    if [[ "$call" =~ $loop_end_re ]]; then
      loop_depth=$((loop_depth - 1))
      if [ "$loop_depth" -eq 0 ] && [ "$loop_has_sleep" = true ] && [ "$loop_has_gh_read" = true ] && [ "$loop_non_github" = false ] && [ "$loop_uses_for_var" = false ]; then
        gh_supports_event_listen || exit 0
        deny 'Avoid sleep polling loops for GitHub pull requests. Start gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1 --timeout 15m first, then read current state after attach and after each event. For non-PR workflow runs or accounts without Event Streams, use agent-gh run watch RUN_ID --interval 60 --compact.'
      fi
    fi
  fi
done
exit 0
