#!/usr/bin/env bash
# Verifies merged-branch-guard.sh caches unmerged branches for local mutations,
# re-checks on git push or TTL expiry, and prefers agent-gh over gh.
set -uo pipefail

work="$(mktemp -d)"
session="merged-guard-test-$RANDOM-$RANDOM"
cleanup() {
  rm -rf "$work" "/tmp/claude-merged-branch-$session" "/tmp/claude-merged-branch-unmerged-$session"
}
trap cleanup EXIT

export XDG_STATE_HOME="$work/state"
hook="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/merged-branch-guard.sh"
fail=0
bad() { printf 'FAIL  %s\n' "$1"; fail=1; }

repo="$work/repo"
git init -q -b feat/active "$repo"

# Fake agent-gh and gh that record calls and read response from a control file.
bin_both="$work/bin-both"
bin_gh_only="$work/bin-gh-only"
mkdir -p "$bin_both" "$bin_gh_only"
call_log="$work/calls.log"
state_file="$work/merged-pr"
: > "$call_log"
: > "$state_file"

cat > "$bin_both/agent-gh" <<EOF
#!/usr/bin/env bash
printf 'agent-gh %s\n' "\$*" >> "$call_log"
cat "$state_file"
EOF
cat > "$bin_both/gh" <<EOF
#!/usr/bin/env bash
printf 'gh %s\n' "\$*" >> "$call_log"
cat "$state_file"
EOF
cp "$bin_both/gh" "$bin_gh_only/gh"
chmod +x "$bin_both/agent-gh" "$bin_both/gh" "$bin_gh_only/gh"

run_guard() {
  local path_prefix=$1 cmd=$2 ttl=${3:-300}
  (
    cd "$repo" || exit 1
    jq -nc --arg s "$session" --arg c "$cmd" '{session_id:$s,tool_input:{command:$c}}' \
      | PATH="$path_prefix:/usr/bin:/bin" HARLAN_MERGED_BRANCH_CACHE_TTL="$ttl" bash "$hook"
  )
}

call_count() {
  wc -l < "$call_log" | tr -d ' '
}

# 1. First local commit queries agent-gh (not gh) and caches unmerged status.
out=$(run_guard "$bin_both" 'git commit -m "feat: first"')
[ -z "$out" ] || bad "first commit should allow, got: $out"
[ "$(call_count)" = 1 ] || bad "expected 1 call after first commit, got $(call_count)"
grep -q '^agent-gh pr list' "$call_log" || bad "expected agent-gh to be preferred, log: $(cat "$call_log")"

# 2. Subsequent local mutations within TTL hit the negative cache without calling GitHub.
for cmd in 'git commit -m "feat: second"' 'git rebase main' 'git cherry-pick abc123' 'git merge main' 'git reset --soft HEAD~1'; do
  out=$(run_guard "$bin_both" "$cmd")
  [ -z "$out" ] || bad "$cmd should allow from negative cache, got: $out"
done
[ "$(call_count)" = 1 ] || bad "expected still 1 call after cached local mutations, got $(call_count)"

# 3. git push always checks fresh even while the negative cache is warm.
out=$(run_guard "$bin_both" 'git push origin feat/active')
[ -z "$out" ] || bad "push on unmerged branch should allow, got: $out"
[ "$(call_count)" = 2 ] || bad "expected 2 calls after git push, got $(call_count)"

# 4. Expired TTL causes a fresh check on local commit.
out=$(run_guard "$bin_both" 'git commit -m "feat: after ttl"' 0)
[ -z "$out" ] || bad "commit after TTL on unmerged branch should allow, got: $out"
[ "$(call_count)" = 3 ] || bad "expected 3 calls after TTL expiry, got $(call_count)"

# 5. If PR is merged before git push, git push checks fresh, denies, and caches the merged branch.
printf '42\n' > "$state_file"
out=$(run_guard "$bin_both" 'git push origin feat/active')
decision=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // empty')
[ "$decision" = "deny" ] || bad "push on newly merged branch should deny, got: $out"
[ "$(call_count)" = 4 ] || bad "expected 4 calls after push detected merge, got $(call_count)"

# 6. Once merged, positive cache denies subsequent commits without calling GitHub.
out=$(run_guard "$bin_both" 'git commit -m "feat: after merge"')
decision=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // empty')
[ "$decision" = "deny" ] || bad "commit on cached merged branch should deny, got: $out"
[ "$(call_count)" = 4 ] || bad "expected still 4 calls from positive cache, got $(call_count)"

# 7. Falls back to gh when agent-gh is not installed.
rm -f "/tmp/claude-merged-branch-$session" "/tmp/claude-merged-branch-unmerged-$session"
: > "$call_log"
: > "$state_file"
out=$(run_guard "$bin_gh_only" 'git commit -m "feat: fallback"')
[ -z "$out" ] || bad "gh fallback on unmerged branch should allow, got: $out"
grep -q '^gh pr list' "$call_log" || bad "expected gh fallback call, log: $(cat "$call_log")"

# 8. Private repo: agent-gh returns 404 / repo not found -> falls back to gh and blocks merged branch.
bin_private="$work/bin-private"
mkdir -p "$bin_private"
cat > "$bin_private/agent-gh" <<EOF
#!/usr/bin/env bash
printf 'agent-gh %s\n' "\$*" >> "$call_log"
printf 'GraphQL: Could not resolve to a Repository with the name owner/private.\n' >&2
exit 1
EOF
cat > "$bin_private/gh" <<EOF
#!/usr/bin/env bash
printf 'gh %s\n' "\$*" >> "$call_log"
printf '99\n'
EOF
chmod +x "$bin_private/agent-gh" "$bin_private/gh"
rm -f "/tmp/claude-merged-branch-$session" "/tmp/claude-merged-branch-unmerged-$session"
: > "$call_log"
out=$(run_guard "$bin_private" 'git push origin feat/active')
decision=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // empty')
[ "$decision" = "deny" ] || bad "private repo merged branch should deny via gh fallback, got: $out"
grep -q '^gh pr list' "$call_log" || bad "expected gh fallback on private repo 404, log: $(cat "$call_log")"

# 9. Transient or auth failure on agent-gh does NOT fall back to gh and does NOT cache unmerged.
bin_auth_err="$work/bin-auth-err"
mkdir -p "$bin_auth_err"
cat > "$bin_auth_err/agent-gh" <<EOF
#!/usr/bin/env bash
printf 'agent-gh %s\n' "\$*" >> "$call_log"
printf 'The public GitHub token is missing\n' >&2
exit 1
EOF
cat > "$bin_auth_err/gh" <<EOF
#!/usr/bin/env bash
printf 'gh %s\n' "\$*" >> "$call_log"
printf '99\n'
EOF
chmod +x "$bin_auth_err/agent-gh" "$bin_auth_err/gh"
rm -f "/tmp/claude-merged-branch-$session" "/tmp/claude-merged-branch-unmerged-$session"
: > "$call_log"
out=$(run_guard "$bin_auth_err" 'git commit -m "feat: offline"')
[ -z "$out" ] || bad "auth error should fail open, got: $out"
if grep -q '^gh ' "$call_log"; then
  bad "agent-gh auth failure must not fall back to gh, log: $(cat "$call_log")"
fi
if [ -f "/tmp/claude-merged-branch-unmerged-$session" ]; then
  bad "failed lookup must not populate negative cache"
fi

[ "$fail" -eq 0 ] && echo 'ok    merged-branch-guard'
exit "$fail"
