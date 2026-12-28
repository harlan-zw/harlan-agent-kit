#!/usr/bin/env bash
# Verifies the gh-event-listen hook steers pull request polling to gh event listen.
set -uo pipefail

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Hook decisions append to the hit log. Keep test runs out of the real one.
export XDG_STATE_HOME="$work/state"
unset GH_HOST

hook="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/gh-event-listen.sh"
fail=0

# Fake gh supporting `event listen --help` and fake old gh rejecting `event`.
mkdir -p "$work/bin-new" "$work/bin-old" "$work/home-empty" "$work/app"
cat > "$work/bin-new/gh" <<'EOF'
#!/usr/bin/env bash
if [ "${1:-}" = event ] && [ "${2:-}" = listen ] && [ "${3:-}" = --help ]; then
  exit 0
fi
exit 0
EOF
cat > "$work/bin-old/gh" <<'EOF'
#!/usr/bin/env bash
if [ "${1:-}" = event ]; then
  echo 'unknown command "event" for "gh"' >&2
  exit 1
fi
exit 0
EOF
chmod +x "$work/bin-new/gh" "$work/bin-old/gh"

with_new_gh="$work/bin-new:/usr/bin:/bin"
with_old_gh="$work/bin-old:/usr/bin:/bin"

run() {
  local path=$1 cmd=$2 cwd=${3:-$work/app} home_dir=${4:-$work/home-empty} out
  out="$(cd "$cwd" && jq -nc --arg c "$cmd" --arg cwd "$cwd" '{cwd:$cwd,tool_input:{command:$c}}' | HOME="$home_dir" PATH="$path" bash "$hook")"
  [ -n "$out" ] || { echo allow; return; }
  printf '%s' "$out" | jq -r '"\(.hookSpecificOutput.permissionDecision) \(.hookSpecificOutput.permissionDecisionReason)"'
}

expect() {
  local want=$1 cmd=$2 got
  got="$(run "$with_new_gh" "$cmd")"
  if [ "${got%% *}" != "$want" ]; then
    printf 'FAIL  expected %s, got %s for: %s\n' "$want" "$got" "$cmd"
    fail=1
  fi
}

# `gh pr checks --watch` is always pull request polling.
expect deny 'gh pr checks 123 --watch'
expect deny 'gh pr checks 123 --repo owner/repo --watch'
expect deny 'gh -R owner/repo pr checks 123 --watch=true'
expect deny 'agent-gh pr checks 123 --repo owner/repo --watch --interval 60'
expect deny 'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr checks 123 --repo owner/private --watch'
expect deny 'git status && gh pr checks 123 --watch'
expect deny "$(printf 'g\\\nh pr checks 123 --watch')"

# Hand-rolled sleep polling loops over PR or check state.
expect deny 'while true; do gh pr view 123 --json state; sleep 30; done'
expect deny 'while true; do state=$(gh pr view 123 --json state); sleep 30; done'
expect deny 'while true; do state="$(gh pr view 123 --json state)"; sleep 30; done'
expect deny 'while [ "$(gh pr view 123 --json state -q .state)" = OPEN ]; do sleep 30; done'
expect deny 'until gh pr checks 123; do sleep 15; done'
expect deny 'for i in 1 2 3; do agent-gh run list --commit abc123; sleep 60; done'
expect deny 'while true; do gh api repos/owner/repo/pulls/123; sleep 30; done'
expect deny 'while true; do gh api repos/owner/repo/pulls/123/reviews; sleep 30; done'
expect deny "$(printf 'while true; do\n  gh pr checks 123\n  sleep 20\ndone\n')"

# Allowed commands: event listen itself, one-shot snapshots, non-PR run watches, unrelated loops, prose.
expect allow 'gh event listen --resource https://github.com/owner/repo/pull/123 --event com.github.pull_request.check_suite.status.changed.v1 --timeout 15m'
expect allow 'gh pr checks 123 --repo owner/repo'
expect allow 'agent-gh pr checks 123 --repo owner/repo'
expect allow 'gh run watch 456 --repo owner/repo --interval 60 --compact'
expect allow 'agent-gh run watch 456 --repo owner/repo --exit-status --interval 60 --compact'
expect allow 'gh pr view 123 --json headRefOid'
expect allow 'gh pr view 123 && for i in 1 2; do sleep 1; echo "$i"; done'
expect allow 'for pr in 1 2 3; do gh pr view $pr --json state; sleep 1; done'
expect allow 'for pr in 1 2 3; do gh pr view "$pr" --json state; sleep 1; done'
expect allow 'for pr in 1 2 3; do gh pr view ${pr} --json state; sleep 1; done'
expect allow 'for pr in $(gh pr list --json number -q ".[].number"); do echo "$pr"; sleep 1; done'
expect allow 'while true; do echo waiting; sleep 5; done'
expect allow 'gh pr checks 123 --watch --hostname ghe.example.com'
expect allow 'GH_HOST=ghe.example.com gh pr checks 123 --watch'
expect allow 'GH_HOST="ghe.example.com" gh pr checks 123 --watch'
expect allow 'gh pr checks 123 --repo ghe.example.com/owner/repo --watch'
expect allow 'gh pr checks 123 --repo "ghe.example.com/owner/repo" --watch'
expect allow 'gh pr checks 123 -Rghe.example.com/owner/repo --watch'
expect allow 'gh pr checks https://ghe.example.com/owner/repo/pull/123 --watch'
expect allow 'gh pr checks "https://ghe.example.com/owner/repo/pull/123" --watch'
expect allow 'while true; do GH_HOST=ghe.example.com gh pr view 123 --json state; sleep 30; done'
expect allow 'while true; do GH_HOST="ghe.example.com" gh pr view 123 --json state; sleep 30; done'
expect allow 'gh pr checks 123 # --watch'
expect allow 'echo "gh pr checks 123 --watch"'
expect allow 'rg -n "gh pr checks --watch" docs/'
expect allow "$(printf 'cat > notes.md <<EOF\ngh pr checks 123 --watch\nEOF\n')"

# Non-github.com GH_HOST allows fallback polling.
got="$(jq -nc --arg cwd "$work/app" '{cwd:$cwd,tool_input:{command:"gh pr checks 123 --watch"}}' | HOME="$work/home-empty" GH_HOST=ghe.example.com PATH="$with_new_gh" bash "$hook")"
[ -z "$got" ] || { printf 'FAIL  expected allow with non-github GH_HOST, got %s\n' "$got"; fail=1; }

# Older gh without `event listen` allows fallback polling.
got="$(run "$with_old_gh" 'gh pr checks 123 --watch')"
[ "$got" = allow ] || { printf 'FAIL  expected allow with old gh, got %s\n' "$got"; fail=1; }

# Managed tools/bin/gh is detected even when PATH has an older gh.
home_managed="$work/home-managed"
mkdir -p "$home_managed/.local/share/harlan-agent-kit/tools/bin"
cp "$work/bin-new/gh" "$home_managed/.local/share/harlan-agent-kit/tools/bin/gh"
chmod +x "$home_managed/.local/share/harlan-agent-kit/tools/bin/gh"
got="$(run "$with_old_gh" 'gh pr checks 123 --watch' "$work/app" "$home_managed")"
[ "${got%% *}" = deny ] || { printf 'FAIL  expected deny when tools/bin/gh supports event listen, got %s\n' "$got"; fail=1; }

# Per-project disable via .claude/hooks.json works.
mkdir -p "$work/disabled/.claude"
printf '{"disabled":["gh-event-listen"]}\n' > "$work/disabled/.claude/hooks.json"
got="$(run "$with_new_gh" 'gh pr checks 123 --watch' "$work/disabled")"
[ "$got" = allow ] || { printf 'FAIL  expected allow when disabled, got %s\n' "$got"; fail=1; }

# Deny reasons include both the gh event listen command and the run watch fallback.
got="$(run "$with_new_gh" 'gh pr checks 123 --watch')"
[[ "$got" == *'gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER'* ]] || { printf 'FAIL  reason lacks gh event listen guidance: %s\n' "$got"; fail=1; }
[[ "$got" == *'agent-gh run watch RUN_ID --interval 60 --compact'* ]] || { printf 'FAIL  reason lacks run watch fallback: %s\n' "$got"; fail=1; }

[ "$fail" -eq 0 ] && echo 'ok    gh-event-listen'
exit "$fail"
