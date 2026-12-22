#!/bin/bash
# PreToolUse (Bash): deny commands that destroy work or publish a package.
# Codex runs without approval prompts here, so a shared Hook covers every surface.
#
# `git push --force-with-lease` stays allowed. It refuses to overwrite unseen commits.
#
# There is no inline override, and `.claude/hooks.json` cannot turn this Hook off.
# An Agent that reads about an override uses it.
#
# This stops accidents. It is not a security boundary: it reads command text only,
# so a script, an alias, or `sh -c '...'` gets past it.
source "$(dirname "$0")/command-text.sh"
source "$(dirname "$0")/hit-log.sh"

input=$(cat)
command=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
[[ "$command" =~ reset|clean|stash|push|publish ]] || exit 0

deny() {
  local reason="$1 If Harlan asked for this exact action, give Harlan the command to run."
  jq -nc --arg reason "$reason" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$reason}}'
  log_hook_hit deny "$reason" "$input"
  exit 0
}

lead='^[[:space:]({]*(([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|sudo|env|command|exec|time|timeout[[:space:]]+[^[:space:]]+|do|then|else|!)[[:space:]]+)*'
end='([[:space:])]|$)'
git_call="${lead}git[[:space:]]+((-[Cc][[:space:]]+[^[:space:]]+|-[^[:space:]]+)[[:space:]]+)*"
package_call="${lead}(npm|pnpm|yarn)[[:space:]]+(((--filter|-F|-C|--dir)[[:space:]]+[^[:space:]]+|-[^[:space:]]+|npm)[[:space:]]+)*"

# A shell comment passes nothing to the command, so it drops out per command line.
code=$(printf '%s\n' "$command" | drop_prose | sed -E 's/(^|[[:space:]])#.*$//' | tr '\n' ';')
IFS=';|&' read -r -a calls <<< "$code"
for call in "${calls[@]}"; do
  if [[ "$call" =~ ${git_call}reset[[:space:]](.*[[:space:]])?--hard${end} ]]; then
    deny 'git reset --hard discards uncommitted work. Commit first, or use git reset --keep.'
  fi
  if [[ "$call" =~ ${git_call}clean[[:space:]](.*[[:space:]])?(-[A-Za-z]*f[A-Za-z]*|--force)${end} ]] \
    && [[ ! "$call" =~ [[:space:]](-[A-Za-z]*n[A-Za-z]*|--dry-run)${end} ]]; then
    deny 'git clean deletes untracked files for good. List them with git clean -n, then remove the files you own by name.'
  fi
  if [[ "$call" =~ ${git_call}stash[[:space:]]+(drop|clear)${end} ]]; then
    deny 'git stash drop and clear discard saved work, and a stash may belong to another task. Leave it in place.'
  fi
  if [[ "$call" =~ ${git_call}push[[:space:]](.*[[:space:]])?(-[A-Za-z]*f[A-Za-z]*|--force|\+[^[:space:]]+)${end} ]]; then
    deny 'A forced git push can overwrite commits you have not seen. Push a new commit, or use --force-with-lease=<ref>:<expected-head>.'
  fi
  if [[ "$call" =~ ${package_call}publish${end} ]] && [[ ! "$call" =~ [[:space:]]--dry-run${end} ]]; then
    deny 'A published version cannot be replaced. Release through the repository release workflow, or add --dry-run.'
  fi
done
exit 0
