#!/bin/bash
source "$(dirname "$0")/hit-log.sh"

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')

# On Claude Code an allow approves the whole command, including anything chained
# after it. Without a decision, Claude Code applies its normal permission rules.
# The other surfaces apply updatedInput only beside an allow.
rewrite() {
  local decision=""
  case "$(hook_surface "$input")" in
    codex | opencode | antigravity) decision=allow ;;
  esac
  jq -nc --arg cmd "$1" --arg reason "$2" --arg decision "$decision" '{hookSpecificOutput:({hookEventName:"PreToolUse",permissionDecisionReason:$reason,updatedInput:{command:$cmd}} + if $decision == "" then {} else {permissionDecision:$decision} end)}'
  log_hook_hit rewrite "$2" "$input"
  exit 0
}

# npm/yarn -> pnpm
if [[ "$command" =~ ^npm[[:space:]] ]]; then
  rewrite "${command/#npm/pnpm}" "Rewritten: npm → pnpm"
fi
if [[ "$command" =~ ^yarn[[:space:]] ]]; then
  rewrite "${command/#yarn/pnpm}" "Rewritten: yarn → pnpm"
fi

# npx -> pnpm dlx
if [[ "$command" =~ ^npx[[:space:]] ]]; then
  rewrite "pnpm dlx${command#npx}" "Rewritten: npx → pnpm dlx"
fi
