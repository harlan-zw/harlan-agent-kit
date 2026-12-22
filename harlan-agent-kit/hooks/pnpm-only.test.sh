#!/usr/bin/env bash
# Verifies that a rewrite never approves the command on Claude Code.
set -uo pipefail

# Hook decisions append to the hit log. Keep test runs out of the real one.
export XDG_STATE_HOME="$(mktemp -d)"
trap 'rm -rf "$XDG_STATE_HOME"' EXIT

hook="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pnpm-only.sh"
fail=0

# Usage: expect <surface> <decision> <command> <rewritten command>
expect() {
  local got want
  got=$(jq -nc --arg c "$3" '{tool_input:{command:$c}}' \
    | env -u CLAUDE_PROJECT_DIR -u PLUGIN_ROOT HARLAN_AGENT_HOOK_SURFACE="$1" bash "$hook" \
    | jq -r '.hookSpecificOutput | "\(.permissionDecision // "none") \(.updatedInput.command)"')
  want="$2 $4"
  if [ "$got" != "$want" ]; then
    printf 'FAIL  %s: expected %s, got %s\n' "$1" "$want" "$got"
    fail=1
  fi
}

expect claude none 'npm install' 'pnpm install'
expect claude none 'yarn build' 'pnpm build'
expect claude none 'npx eslint .' 'pnpm dlx eslint .'
expect claude none 'npm test && git reset --hard' 'pnpm test && git reset --hard'
# An unnamed surface may be Claude Code, so it must not approve either.
expect '' none 'npm install' 'pnpm install'

# These surfaces apply a rewrite only when it carries an allow.
for surface in codex opencode antigravity; do
  expect "$surface" allow 'npm install' 'pnpm install'
done

[ "$fail" -eq 0 ] && echo 'pnpm-only hook tests passed'
exit "$fail"
