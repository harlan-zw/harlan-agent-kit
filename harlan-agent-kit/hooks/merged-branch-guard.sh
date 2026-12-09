#!/bin/bash
# PreToolUse (Bash): block modifications to branches with merged PRs
# Prevents accidental pushes/commits to already-merged branches

source "$(dirname "$0")/check-config.sh"
source "$(dirname "$0")/hit-log.sh"
is_hook_disabled "merged-branch-guard" && exit 0

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')

[ -z "$command" ] && exit 0

# Only check git mutation commands
if ! [[ "$command" =~ ^git[[:space:]]+(push|commit|rebase|cherry-pick|merge|reset) ]]; then
  exit 0
fi
git_subcmd="${BASH_REMATCH[1]}"

deny() {
  jq -nc --arg reason "$1" '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":$reason}}'
  log_hook_hit deny "$1" "$input"
  exit 0
}

# Get current branch
branch=$(git branch --show-current 2>/dev/null)
[ -z "$branch" ] && exit 0
[ "$branch" = "main" ] || [ "$branch" = "master" ] && exit 0

# Check if branch has a merged PR (cache per session)
# Claude Code sends session_id on stdin. The opencode plugin sets CLAUDE_SESSION_ID.
session=$(echo "$input" | jq -r '.session_id // empty')
session_key="${session:-${CLAUDE_SESSION_ID:-$$}}"
CACHE_FILE="/tmp/claude-merged-branch-${session_key}"
UNMERGED_CACHE_FILE="/tmp/claude-merged-branch-unmerged-${session_key}"

if [ -f "$CACHE_FILE" ] && grep -qxF "$branch" "$CACHE_FILE"; then
  deny "Branch \`$branch\` has a merged PR. Switch to a new branch or main before making changes."
fi

repo_root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
now=$(date +%s)
ttl="${HARLAN_MERGED_BRANCH_CACHE_TTL:-300}"

# Skip live GitHub lookup for local git mutations when this branch was recently confirmed unmerged.
# Always check fresh on git push or after the short TTL expires.
if [ "$git_subcmd" != "push" ] && [ -f "$UNMERGED_CACHE_FILE" ]; then
  last_ts=""
  while IFS=$'\t' read -r ts cached_repo cached_branch; do
    if [ "$cached_repo" = "$repo_root" ] && [ "$cached_branch" = "$branch" ]; then
      last_ts="$ts"
    fi
  done < "$UNMERGED_CACHE_FILE"
  if [[ "$last_ts" =~ ^[0-9]+$ ]] && (( now - last_ts < ttl )); then
    exit 0
  fi
fi

# Prefer agent-gh when available, falling back to gh.
if command -v agent-gh &>/dev/null; then
  gh_bin="agent-gh"
elif command -v gh &>/dev/null; then
  gh_bin="gh"
else
  exit 0
fi

merged_pr=$("$gh_bin" pr list --head "$branch" --state merged --json number --jq '.[0].number' 2>/dev/null)

if [ -n "$merged_pr" ]; then
  echo "$branch" >> "$CACHE_FILE"
  deny "Branch \`$branch\` has a merged PR (#$merged_pr). Switch to a new branch or main before making changes."
fi

printf '%s\t%s\t%s\n' "$now" "$repo_root" "$branch" >> "$UNMERGED_CACHE_FILE"
