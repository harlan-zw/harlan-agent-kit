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

# Probe only trusted installation paths so an untrusted worktree binary on PATH can never run.
gh_supports_event_listen() {
  local candidate=''
  for candidate in \
    /run/agent/host-tools/gh \
    "${HOME:-}/.local/share/harlan-agent-kit/tools/bin/gh" \
    "${HOME:-}/.local/share/harlan-agent-kit/shim-real/gh" \
    "${HOME:-}/.local/bin/gh" \
    /usr/local/bin/gh \
    /usr/bin/gh \
    /bin/gh; do
    [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ] || continue
    "$candidate" event listen --help >/dev/null 2>&1 && return 0
    return 1
  done
  return 1
}

# Produces shell-aware command segments where:
# - comments and heredoc bodies are dropped;
# - top-level single-quoted strings are replaced with a space (bash never expands `$(...)` inside `'...'`);
# - double-quoted spans preserve `$var` and `$(...)` with `;|&` neutralized so segment boundaries match `command_code`;
# - single quotes inside `$(...)` keep their text intact (e.g., `"$(gh api 'repos/o/r/pulls/123')"`).
expandable_code() {
  printf '%s\n' "$1" | awk '
    function scan(line,   i, n, c, rest, opener, out) {
      out = ""
      cont = 0
      i = 1
      n = length(line)
      while (i <= n) {
        c = substr(line, i, 1)
        if (quote == 1) {
          if (c == "\047") quote = 0
          i++
          continue
        }
        if (c == "\\") {
          if (i == n) cont = 1
          else if (quote == 2) out = out substr(line, i + 1, 1)
          i += 2
          continue
        }
        if (quote == 2) {
          if (c == "\042") { quote = 0; i++; continue }
          if (substr(line, i, 2) == "$(") { subshell++; out = out "$("; i += 2; continue }
          if (subshell > 0 && c == ")") { subshell--; out = out ")"; i++; continue }
          if (subshell > 0 && c == "\047") { i++; continue }
          out = out (c ~ /[;|&]/ ? " " : c)
          i++
          continue
        }
        if (c == "#" && (i > 1 ? substr(line, i - 1, 1) : (held == "" ? " " : substr(held, length(held)))) ~ /[[:space:];|&()]/) break
        if (c == "\047") { quote = 1; out = out " "; i++; continue }
        if (c == "\042") { quote = 2; i++; continue }
        if (substr(line, i, 3) == "<<<") { i += 3; continue }
        if (substr(line, i, 2) == "<<") {
          rest = substr(line, i)
          if (match(rest, /^<<-?[[:space:]]*[\047\042]?[A-Za-z_][A-Za-z0-9_]*[\047\042]?/)) {
            opener = substr(rest, 1, RLENGTH)
            i += RLENGTH
            sub(/^<<-?[[:space:]]*/, "", opener)
            gsub(/[\047\042]/, "", opener)
            pending = opener
            continue
          }
          i += 2
          continue
        }
        out = out c
        i++
      }
      return out
    }
    BEGIN { quote = 0; subshell = 0; body = 0; pending = ""; held = "" }
    body == 1 {
      if ($0 ~ "^[[:space:]]*" marker "[[:space:]]*$") body = 0
      next
    }
    {
      held = held scan($0)
      if (cont == 1 || quote != 0) next
      print held
      held = ""
      if (pending != "") { marker = pending; pending = ""; body = 1 }
    }
    END { if (held != "") print held }
  ' | tr '\n' ';'
}

call_targets_non_github_host() {
  local text=$1 host_val=''
  if [[ "$text" =~ (^|[[:space:]\(\`])GH_HOST=([^[:space:]\)\`&;|]+) ]]; then
    host_val="${BASH_REMATCH[2]}"
    [ "$host_val" != github.com ] && return 0
  fi
  if [[ "$text" =~ (^|[^A-Za-z0-9_-])(--hostname|--host)(=|[[:space:]]+)([^[:space:]\)\`&;|]+) ]]; then
    host_val="${BASH_REMATCH[4]}"
    [ "$host_val" != github.com ] && return 0
  fi
  # Host-qualified repo selector: HOST/OWNER/REPO (space-separated, `=`, or attached `-RHOST/OWNER/REPO`).
  if [[ "$text" =~ (^|[[:space:]\(\`])((-R|--repo)(=|[[:space:]]+)|-R)([A-Za-z0-9._-]+)/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+ ]]; then
    host_val="${BASH_REMATCH[5]}"
    [ "$host_val" != github.com ] && return 0
  fi
  # Only pull request URLs identify a target host (avoids matching arbitrary URLs in --search queries).
  if [[ "$text" =~ https?://([^/[:space:]\)\`&;|]+)/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+ ]]; then
    host_val="${BASH_REMATCH[1]}"
    [ "$host_val" != github.com ] && return 0
  fi
  return 1
}

source "$(dirname "$0")/command-text.sh"
code=$(command_code "$command")
code_quoted=$(command_code "$command" true)
code_exp=$(expandable_code "$command")

lead_item='[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|env|command|exec|time|timeout[[:space:]]+[^[:space:]]+|do|then|else|!'
gh_bin='([^[:space:]\(\`]*\/)?(agent-)?gh'
repo_opt='((-R|--repo)[[:space:]]+[^[:space:]]+|--repo=[^[:space:]]+|-R[^[:space:]]+)'
gh_prefix="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*${gh_bin}([[:space:]]+${repo_opt})*"
pr_checks_re="${gh_prefix}[[:space:]]+pr[[:space:]]+checks([[:space:]]|$)"
gh_poll_read_re="(^|[[:space:]\(\`=])${gh_bin}([[:space:]]+${repo_opt})*[[:space:]]+(pr[[:space:]]+(view|checks|list|status|diff)|run[[:space:]]+list|api[[:space:]]+[^[:space:]]*(pulls(/[0-9]+)?|check-runs|check-suites|reviews|comments|status))([[:space:]\)\`]|$)"
gh_subshell_read_re="(\\\$\(|\`)[[:space:]]*((${lead_item})[[:space:]]+)*${gh_bin}([[:space:]]+${repo_opt})*[[:space:]]+(pr[[:space:]]+(view|checks|list|status|diff)|run[[:space:]]+list|api[[:space:]]+[^[:space:]]*(pulls(/[0-9]+)?|check-runs|check-suites|reviews|comments|status))([[:space:]\)\`]|$)"
sleep_re="^[[:space:]\(\`]*((${lead_item})[[:space:]]+)*([^[:space:]]*/)?sleep[[:space:]]+"
loop_start_re="^[[:space:]\(\`]*((do|then|else)[[:space:]]+)*(while|until|for)[[:space:]]+"
for_var_re="^[[:space:]\(\`]*((do|then|else)[[:space:]]+)*for[[:space:]]+([A-Za-z_][A-Za-z0-9_]*)[[:space:]]+in([[:space:]]|$)"
loop_end_re="^[[:space:]\(\`]*done([[:space:]\)]|$)"

IFS=';|&' read -r -a calls <<< "$code"
IFS=';|&' read -r -a quoted_calls <<< "$code_quoted"
IFS=';|&' read -r -a exp_calls <<< "$code_exp"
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
  ecall="${exp_calls[$i]:-$call}"
  if [[ "$call" =~ $loop_start_re ]]; then
    loop_kind="${BASH_REMATCH[3]}"
    if [ "$loop_depth" -eq 0 ]; then
      loop_has_sleep=false
      loop_has_gh_read=false
      loop_non_github=false
      loop_for_var=''
      loop_uses_for_var=false
      if [[ "$call" =~ $for_var_re ]]; then
        loop_for_var="${BASH_REMATCH[3]}"
      fi
    fi
    loop_depth=$((loop_depth + 1))
    # Outer `for ... in $(gh ...)` runs its header once; `while`/`until` and any nested `for` header run every iteration.
    if [ "$loop_kind" != for ] || [ "$loop_depth" -gt 1 ]; then
      header_cmd="${call#*"$loop_kind"}"
      eheader_cmd="${ecall#*"$loop_kind"}"
      qheader_cmd="${qcall#*"$loop_kind"}"
      if [[ "$header_cmd" =~ $gh_poll_read_re ]] || [[ "$eheader_cmd" =~ $gh_subshell_read_re ]]; then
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
    if [[ "$call" =~ $gh_poll_read_re ]] || [[ "$ecall" =~ $gh_subshell_read_re ]]; then
      loop_has_gh_read=true
      call_targets_non_github_host "$qcall" && loop_non_github=true
      if [ -n "$loop_for_var" ] && [[ "$ecall" =~ \$\{?${loop_for_var}\}?([^A-Za-z0-9_]|$) ]]; then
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
