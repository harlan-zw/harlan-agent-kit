#!/usr/bin/env bash
# Tests the agent-scoped PATH shims for gh and himalaya.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
shim_src="$script_dir/agent-shims"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fake_home="$work/home"
shim_bin="$work/shim-bin"
shim_no_agent_bin="$work/shim-no-agent-bin"
real_bin="$work/real-bin"
untrusted_bin="$work/untrusted-bin"
trusted_tools_bin="$fake_home/.local/share/harlan-agent-kit/tools/bin"
link_bin="$work/link-bin"
log_dir="$work/logs"
mkdir -p "$fake_home" "$shim_bin" "$shim_no_agent_bin" "$real_bin" "$untrusted_bin" "$trusted_tools_bin" "$link_bin" "$log_dir"

install -m 755 "$shim_src/gh" "$shim_bin/gh"
install -m 755 "$shim_src/gh" "$shim_no_agent_bin/gh"
install -m 755 "$shim_src/himalaya" "$shim_bin/himalaya"
ln -s "$shim_bin/gh" "$link_bin/gh"
ln -s "$shim_bin/himalaya" "$link_bin/himalaya"

real_gh_log="$log_dir/real-gh.log"
trusted_gh_log="$log_dir/trusted-gh.log"
untrusted_gh_log="$log_dir/untrusted-gh.log"
real_himalaya_log="$log_dir/real-himalaya.log"
agent_gh_log="$log_dir/agent-gh.log"

cat > "$real_bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$REAL_GH_LOG"
exit "${REAL_GH_EXIT:-0}"
EOF

cat > "$trusted_tools_bin/gh" <<'EOF'
#!/usr/bin/env bash
printf 'token=%s args=%s\n' "${GH_TOKEN:-}" "$*" >> "$TRUSTED_GH_LOG"
exit 0
EOF

cat > "$untrusted_bin/gh" <<'EOF'
#!/usr/bin/env bash
printf 'gh:%s\n' "$*" >> "$UNTRUSTED_GH_LOG"
exit 0
EOF

for helper in readlink dirname grep; do
  cat > "$untrusted_bin/$helper" <<EOF
#!/usr/bin/env bash
printf '$helper:token=%s args=%s\n' "\${GH_TOKEN:-}" "\$*" >> "\$UNTRUSTED_GH_LOG"
exec /usr/bin/$helper "\$@"
EOF
  chmod +x "$untrusted_bin/$helper"
done

cat > "$real_bin/himalaya" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$REAL_HIMALAYA_LOG"
exit "${REAL_HIMALAYA_EXIT:-0}"
EOF

cat > "$shim_bin/agent-gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$AGENT_GH_LOG"
if [ "${AGENT_GH_CALL_SHIM:-0}" = 1 ]; then
  GH_CONFIG_DIR="$HOME/.config/harlan-agent-kit/gh-public" exec "$SHIM_BIN/gh" "$@"
fi
if [ "${AGENT_GH_CALL_SHIM_NO_CONFIG:-0}" = 1 ]; then
  exec "$SHIM_BIN/gh" "$@"
fi
exit "${AGENT_GH_EXIT:-0}"
EOF

chmod +x "$real_bin/gh" "$trusted_tools_bin/gh" "$untrusted_bin/gh" "$real_bin/himalaya" "$shim_bin/agent-gh"

fail=0
pass() { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1" >&2; fail=1; }

reset_logs() {
  : > "$real_gh_log"
  : > "$trusted_gh_log"
  : > "$untrusted_gh_log"
  : > "$real_himalaya_log"
  : > "$agent_gh_log"
}

run_clean() {
  local extra_path="${TEST_PATH:-$shim_bin:$real_bin:/usr/bin:/bin}"
  env -i \
    PATH="$extra_path" \
    HOME="$fake_home" \
    SHIM_BIN="$shim_bin" \
    REAL_GH_LOG="$real_gh_log" \
    TRUSTED_GH_LOG="$trusted_gh_log" \
    UNTRUSTED_GH_LOG="$untrusted_gh_log" \
    REAL_HIMALAYA_LOG="$real_himalaya_log" \
    AGENT_GH_LOG="$agent_gh_log" \
    "$@"
}

# 1. Personal shell passthrough: no agent env vars -> untouched real binaries.
reset_logs
run_clean himalaya message send --to test@example.com
run_clean himalaya message delete 42
run_clean himalaya envelope list
if [ "$(wc -l < "$real_himalaya_log" | tr -d ' ')" = 3 ]; then
  pass 'personal shell himalaya passthrough'
else
  bad "personal shell himalaya passthrough: $(cat "$real_himalaya_log")"
fi

reset_logs
run_clean gh pr view 1 --repo owner/public
run_clean gh api repos/owner/public/issues
run_clean gh run watch 123
run_clean gh pr create --title x
if [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 4 ] && [ ! -s "$agent_gh_log" ]; then
  pass 'personal shell gh passthrough'
else
  bad "personal shell gh passthrough: real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
fi

# HARLAN_AGENT_SHIM=0 keeps personal passthrough.
reset_logs
run_clean HARLAN_AGENT_SHIM=0 himalaya message delete 42
run_clean HARLAN_AGENT_SHIM=0 gh pr view 1
if [ "$(wc -l < "$real_himalaya_log" | tr -d ' ')" = 1 ] && [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 1 ] && [ ! -s "$agent_gh_log" ]; then
  pass 'HARLAN_AGENT_SHIM=0 stays in personal mode'
else
  bad 'HARLAN_AGENT_SHIM=0 did not stay in personal mode'
fi

# 2. Every documented agent env var activates agent mode.
for env_pair in \
  CLAUDECODE=1 \
  CLAUDE_CODE_ENTRYPOINT=cli \
  CODEX_CI=1 \
  CODEX_SANDBOX=seatbelt \
  CODEX_THREAD_ID=thread-1 \
  OPENCODE=1 \
  ANTIGRAVITY_AGENT=1 \
  ANTIGRAVITY_CLI_ALIAS=agy \
  HARLAN_GITHUB_AGENT=1 \
  HARLAN_AGENT_SHIM=1; do
  reset_logs
  run_clean "$env_pair" gh pr view 1 --repo owner/public
  if grep -qxF 'pr view 1 --repo owner/public' "$agent_gh_log" && [ ! -s "$real_gh_log" ]; then
    pass "agent detection ($env_pair)"
  else
    bad "agent detection failed for $env_pair"
  fi
done

# 3. Agent session himalaya allowlist.
himalaya_allow() {
  reset_logs
  if run_clean HARLAN_AGENT_SHIM=1 himalaya "$@" >/dev/null 2>&1 \
    && [ "$(wc -l < "$real_himalaya_log" | tr -d ' ')" = 1 ]; then
    pass "himalaya allows: $*"
  else
    bad "himalaya should allow: $*"
  fi
}

himalaya_block() {
  local err
  reset_logs
  if err=$(run_clean HARLAN_AGENT_SHIM=1 himalaya "$@" 2>&1); then
    bad "himalaya should block: $*"
  elif [ -s "$real_himalaya_log" ]; then
    bad "himalaya invoked real binary while blocking: $*"
  elif [[ "$err" != *'read only'* ]] || [[ "$err" != *'Blocked `himalaya'* ]]; then
    bad "himalaya block stderr lacked clear reason for '$*': $err"
  else
    pass "himalaya blocks: $*"
  fi
}

himalaya_allow --help
himalaya_allow --version
himalaya_allow help
himalaya_allow message --help
himalaya_allow account list
himalaya_allow folder list
himalaya_allow mailbox list
himalaya_allow envelope list
himalaya_allow envelope list --folder INBOX
himalaya_allow envelope thread 42
himalaya_allow envelope watch
himalaya_allow message read --preview 42
himalaya_allow message read -p 42
himalaya_allow message read --help
himalaya_allow message export 42
himalaya_allow attachment download 42
himalaya_allow -c /tmp/cfg.toml -o json envelope list
himalaya_allow -a harlanzw message read --preview 42
himalaya_allow manual /tmp/man
himalaya_allow completion bash

himalaya_block message read 42
himalaya_block -a harlanzw message read 42
himalaya_block message read -- -p 42
himalaya_block message read -f --preview 42
himalaya_block message send
himalaya_block message reply 42
himalaya_block message forward 42
himalaya_block message write
himalaya_block message save -a harlanzw -f Drafts
himalaya_block message delete 42
himalaya_block message move 42 Archive
himalaya_block message copy 42 Archive
himalaya_block flag add 42 Seen
himalaya_block flag remove 42 Seen
himalaya_block folder create Archive
himalaya_block folder add Archive
himalaya_block folder delete Archive
himalaya_block folder expunge INBOX
himalaya_block folder purge INBOX
himalaya_block mailbox delete Archive
himalaya_block template send
himalaya_block template save
himalaya_block template write
himalaya_block account configure harlanzw
himalaya_block send
himalaya_block -a harlanzw message delete 42
himalaya_block message -f INBOX delete 42

# A global email.json setting never grants a draft-save exception.
mkdir -p "$work/mail-config/harlan-agent-kit"
printf '%s\n' '{"allowZohoDrafts":true}' > "$work/mail-config/harlan-agent-kit/email.json"
reset_logs
if run_clean HARLAN_AGENT_SHIM=1 XDG_CONFIG_HOME="$work/mail-config" himalaya message save -a harlanzw -f Drafts >/dev/null 2>&1; then
  bad 'himalaya should block draft save even with allowZohoDrafts=true'
elif [ -s "$real_himalaya_log" ]; then
  bad 'himalaya invoked real binary while blocking draft save'
else
  pass 'himalaya blocks draft save regardless of allowZohoDrafts config'
fi

# Agent-controlled env variables cannot bypass read-only email enforcement.
reset_logs
if run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_ALLOW_MAIL_WRITE=1 himalaya message delete 42 >/dev/null 2>&1; then
  bad 'HARLAN_AGENT_ALLOW_MAIL_WRITE=1 should not bypass read-only enforcement in agent sessions'
elif [ -s "$real_himalaya_log" ]; then
  bad 'HARLAN_AGENT_ALLOW_MAIL_WRITE=1 invoked real himalaya in an agent session'
else
  pass 'HARLAN_AGENT_ALLOW_MAIL_WRITE=1 cannot bypass read-only enforcement in agent sessions'
fi

# 4. Agent session gh public read routing.
gh_routes_public() {
  reset_logs
  run_clean HARLAN_AGENT_SHIM=1 gh "$@"
  if [ "$(wc -l < "$agent_gh_log" | tr -d ' ')" = 1 ] && [ ! -s "$real_gh_log" ]; then
    pass "gh routes public read: $*"
  else
    bad "gh should route public read ($*): agent=$(cat "$agent_gh_log") real=$(cat "$real_gh_log")"
  fi
}

gh_uses_real() {
  reset_logs
  run_clean HARLAN_AGENT_SHIM=1 gh "$@"
  if [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 1 ] && [ ! -s "$agent_gh_log" ]; then
    pass "gh passes to real gh: $*"
  else
    bad "gh should use real gh ($*): real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
  fi
}

gh_routes_public pr view 1 --repo owner/public
gh_routes_public pr list --repo owner/public
gh_routes_public pr checks 1 --repo owner/public
gh_routes_public pr diff 1 --repo owner/public
gh_routes_public issue view 1 --repo owner/public
gh_routes_public issue list --repo owner/public
gh_routes_public repo view owner/public
gh_routes_public repo list owner
gh_routes_public run view 123 --repo owner/public
gh_routes_public run list --repo owner/public
gh_routes_public run watch 123 --repo owner/public
gh_routes_public run download 123 --repo owner/public
gh_routes_public release view v1.0.0 --repo owner/public
gh_routes_public release list --repo owner/public
gh_routes_public release download v1.0.0 --repo owner/public
gh_routes_public search issues foo
gh_routes_public search prs foo
gh_routes_public api repos/owner/public/issues
gh_routes_public api repos/owner/public/issues -X GET -f state=open
gh_routes_public api repos/owner/public/issues -X=GET -f state=open
gh_routes_public api repos/owner/public/contents/graphql

# -X=GET normalizes to --method=GET for github-public.sh compatibility.
reset_logs
run_clean HARLAN_AGENT_SHIM=1 gh api repos/owner/public/issues -X=GET -f state=open
if grep -qxF 'api repos/owner/public/issues --method=GET -f state=open' "$agent_gh_log" && [ ! -s "$real_gh_log" ]; then
  pass 'gh normalizes -X=GET to --method=GET for agent-gh'
else
  bad "gh -X=GET normalization failed: agent=$(cat "$agent_gh_log") real=$(cat "$real_gh_log")"
fi

# Leading -R/--repo is normalized after subcommand for agent-gh compatibility.
reset_logs
run_clean HARLAN_AGENT_SHIM=1 gh -R owner/public pr view 1
if grep -qxF 'pr view -R owner/public 1' "$agent_gh_log" && [ ! -s "$real_gh_log" ]; then
  pass 'gh normalizes leading -R for agent-gh'
else
  bad "gh leading -R failed: agent=$(cat "$agent_gh_log") real=$(cat "$real_gh_log")"
fi

# Never fall back to personal gh when agent-gh fails.
reset_logs
status=0
run_clean HARLAN_AGENT_SHIM=1 AGENT_GH_EXIT=4 gh pr view 1 --repo owner/private || status=$?
if [ "$status" = 4 ] && [ "$(wc -l < "$agent_gh_log" | tr -d ' ')" = 1 ] && [ ! -s "$real_gh_log" ]; then
  pass 'gh never falls back to personal gh when agent-gh fails'
else
  bad "gh fallback check failed: status=$status agent=$(cat "$agent_gh_log") real=$(cat "$real_gh_log")"
fi

# Never fall back to personal gh when agent-gh is missing.
reset_logs
if TEST_PATH="$shim_no_agent_bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 gh pr view 1 --repo owner/public >/dev/null 2>&1; then
  bad 'missing agent-gh should fail closed for public reads'
elif [ -s "$real_gh_log" ]; then
  bad 'missing agent-gh fell back to ordinary gh'
else
  pass 'gh fails closed when agent-gh is missing'
fi

# Mutating and personal commands pass straight to real gh.
gh_uses_real pr create --title x --body y
gh_uses_real pr merge 1 --squash
gh_uses_real pr edit 1 --title y
gh_uses_real pr comment 1 --body hi
gh_uses_real issue create --title x
gh_uses_real release create v1.0.0
gh_uses_real auth status
gh_uses_real api user --jq .login
gh_uses_real api repos/owner/public/issues -X POST -f title=hi
gh_uses_real api repos/owner/public/issues -f title=hi
gh_uses_real api repos/owner/public/issues/1 -X PATCH --input body.json

# Unsupported public API read options and raw GraphQL fail closed instead of falling through to ordinary gh.
reject_public_api() {
  local label=$1
  shift
  reset_logs
  if run_clean HARLAN_AGENT_SHIM=1 gh "$@" >/dev/null 2>&1; then
    bad "unsupported public API read should fail closed ($label)"
  elif [ -s "$real_gh_log" ] || [ -s "$agent_gh_log" ]; then
    bad "unsupported public API read leaked ($label): real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
  else
    pass "unsupported public API read fails closed: $label"
  fi
}

reject_public_api 'custom header without private exception' api repos/owner/public/issues -H 'Accept: application/vnd.github+json'
reject_public_api 'hostname override without private exception' api --hostname evil.example repos/owner/public/issues
reject_public_api 'full URL endpoint without private exception' api https://api.github.com/repos/owner/public/issues
reject_public_api 'explicit GET with --input' api repos/owner/public/issues -X GET --input /dev/null
reject_public_api 'unknown HTTP method fails closed' api repos/owner/public/issues -X=OPTIONS
reject_public_api 'graphql without explicit -X POST' api graphql -f query=query
reject_public_api 'graphql with explicit -X POST' api graphql -X POST -f query=query
reject_public_api 'graphql with query string' api 'graphql?foo=bar' -X POST -f query=query
reject_public_api 'graphql full URL with query string' api 'https://api.github.com/graphql?foo=bar' -X POST -f query=query
reject_public_api 'graphql uppercase' api GRAPHQL -X POST -f query=query
reject_public_api 'api path traversal' api 'repos/owner/repo/../../graphql' -X POST -f query=query

# HARLAN_AGENT_GITHUB_PRIVATE validates exact repository match and bounds CI watch polling.
reset_logs
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/private
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh -R owner/private pr view 2
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view https://github.com/owner/private/pull/3
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh repo view owner/private
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh repo view --json name owner/private
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh repo view -- owner/private
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh search issues foo --repo owner/private
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh api repos/owner/private/issues
run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh api repos/owner/private/issues -H 'Accept: application/vnd.github+json'
if [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 9 ] && [ ! -s "$agent_gh_log" ]; then
  pass 'HARLAN_AGENT_GITHUB_PRIVATE allows matching repositories'
else
  bad "HARLAN_AGENT_GITHUB_PRIVATE matching failed: real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
fi

reject_private_mismatch() {
  local label=$1 private_val=$2
  shift 2
  reset_logs
  if run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE="$private_val" gh "$@" >/dev/null 2>&1; then
    bad "private mismatch should fail ($label)"
  elif [ -s "$real_gh_log" ] || [ -s "$agent_gh_log" ]; then
    bad "private mismatch ran gh ($label): real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
  else
    pass "private mismatch refused: $label"
  fi
}

reject_private_mismatch 'wrong repo flag' owner/private pr view 1 --repo owner/public
reject_private_mismatch 'missing repo flag' owner/private pr view 1
reject_private_mismatch 'mixed repo flags' owner/private pr view 1 --repo owner/private --repo owner/public
reject_private_mismatch 'PR URL repo overrides matching --repo' owner/private pr view https://github.com/owner/public/pull/1 --repo owner/private
reject_private_mismatch 'non-github host URL' owner/private pr view https://ghe.example/owner/private/pull/1 --repo owner/private
reject_private_mismatch 'search --jq repo qualifier cannot satisfy exception' owner/private search issues foo --jq '"repo:owner/private"'
reject_private_mismatch 'search URL text cannot satisfy exception' owner/private search issues https://github.com/owner/private/pull/1
reject_private_mismatch 'search --repo after -- cannot satisfy exception' owner/private search issues foo -- --repo owner/private
reject_private_mismatch 'search --jq consuming --repo cannot satisfy exception' owner/private search issues --jq --repo=owner/private foo
reject_private_mismatch 'search repos has no single-repo flag' owner/private search repos --repo owner/private
reject_private_mismatch 'search widening --owner flag rejected' owner/private search issues foo --owner owner --repo owner/private
reject_private_mismatch 'search mismatched repo: qualifier rejected' owner/private search issues 'repo:owner/public foo' --repo owner/private
reject_private_mismatch 'search org: qualifier rejected' owner/private search issues 'org:owner foo' --repo owner/private
reject_private_mismatch 'wrong api repo' owner/private api repos/owner/public/issues
reject_private_mismatch 'api hostname override' owner/private api repos/owner/private/issues --hostname evil.example
reset_logs
if run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private GH_HOST=ghe.example gh api repos/owner/private/issues >/dev/null 2>&1; then
  bad 'inherited non-github GH_HOST should be rejected on private API read'
elif [ -s "$real_gh_log" ] || [ -s "$agent_gh_log" ]; then
  bad 'inherited non-github GH_HOST ran gh'
else
  pass 'private mismatch refused: inherited non-github GH_HOST'
fi
reject_private_mismatch 'wrong repo view target' owner/private repo view owner/public
reject_private_mismatch 'wrong repo view target after option' owner/private repo view --json name owner/public
reject_private_mismatch 'wrong repo view target after --' owner/private repo view -- owner/public
reject_private_mismatch 'invalid exception format' not-a-repo pr view 1 --repo owner/private

check_private_watch() {
  local label=$1 expected=$2
  shift 2
  reset_logs
  run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh "$@"
  if grep -qxF "$expected" "$real_gh_log" && [ ! -s "$agent_gh_log" ]; then
    pass "private watch: $label"
  else
    bad "private watch ($label): expected '$expected', got '$(cat "$real_gh_log")'"
  fi
}

check_private_watch 'missing interval injects 60' 'run watch 123 --repo owner/private --interval 60' run watch 123 --repo owner/private
check_private_watch 'low --interval upgrades to 60' 'run watch 123 --interval 60 --repo owner/private' run watch 123 --interval 5 --repo owner/private
check_private_watch 'low --interval= upgrades to 60' 'run watch 123 --interval=60 --repo owner/private' run watch 123 --interval=10 --repo owner/private
check_private_watch 'low -i upgrades to 60' 'run watch 123 -i 60 --repo owner/private' run watch 123 -i 3 --repo owner/private
check_private_watch 'low -iN upgrades to 60' 'run watch 123 -i60 --repo owner/private' run watch 123 -i15 --repo owner/private
check_private_watch 'interval >= 60 preserved' 'run watch 123 --interval 120 --repo owner/private' run watch 123 --interval 120 --repo owner/private
check_private_watch 'pr checks --watch injects 60' 'pr checks 1 --watch --repo owner/private --interval 60' pr checks 1 --watch --repo owner/private
check_private_watch 'pr checks without --watch untouched' 'pr checks 1 --repo owner/private' pr checks 1 --repo owner/private

reset_logs
if run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh run watch 123 --interval nope --repo owner/private >/dev/null 2>&1; then
  bad 'invalid private watch interval should fail'
elif [ -s "$real_gh_log" ]; then
  bad 'invalid private watch interval called real gh'
else
  pass 'invalid private watch interval refused'
fi

# Public CI watches enforce the same >= 60s polling interval before routing to agent-gh.
check_public_watch() {
  local label=$1 expected=$2
  shift 2
  reset_logs
  run_clean HARLAN_AGENT_SHIM=1 gh "$@"
  if grep -qxF "$expected" "$agent_gh_log" && [ ! -s "$real_gh_log" ]; then
    pass "public watch: $label"
  else
    bad "public watch ($label): expected '$expected', got agent='$(cat "$agent_gh_log")' real='$(cat "$real_gh_log")'"
  fi
}

check_public_watch 'missing interval injects 60' 'run watch 123 --repo owner/public --interval 60' run watch 123 --repo owner/public
check_public_watch 'leading -R with missing interval injects 60' 'run watch -R owner/public 123 --interval 60' -R owner/public run watch 123
check_public_watch 'low --interval upgrades to 60' 'run watch 123 --interval 60 --repo owner/public' run watch 123 --interval 5 --repo owner/public
check_public_watch 'low --interval= upgrades to 60' 'run watch 123 --interval=60 --repo owner/public' run watch 123 --interval=10 --repo owner/public
check_public_watch 'low -i upgrades to 60' 'run watch 123 -i 60 --repo owner/public' run watch 123 -i 3 --repo owner/public
check_public_watch 'low -iN upgrades to 60' 'run watch 123 -i60 --repo owner/public' run watch 123 -i15 --repo owner/public
check_public_watch 'repeated low interval also upgrades to 60' 'run watch 123 --interval 60 --interval 60 --repo owner/public' run watch 123 --interval 60 --interval 3 --repo owner/public
check_public_watch 'interval 60 passes cleanly' 'run watch 123 --interval 60 --repo owner/public' run watch 123 --interval 60 --repo owner/public
check_public_watch 'interval >= 60 preserved' 'run watch 123 --interval 120 --repo owner/public' run watch 123 --interval 120 --repo owner/public
check_public_watch 'pr checks --watch injects 60' 'pr checks 1 --watch --repo owner/public --interval 60' pr checks 1 --watch --repo owner/public
check_public_watch 'pr checks --watch --interval 60 passes cleanly' 'pr checks 1 --watch --interval 60 --repo owner/public' pr checks 1 --watch --interval 60 --repo owner/public
check_public_watch 'pr checks without --watch untouched' 'pr checks 1 --repo owner/public' pr checks 1 --repo owner/public

reset_logs
if run_clean HARLAN_AGENT_SHIM=1 gh run watch 123 --interval nope --repo owner/public >/dev/null 2>&1; then
  bad 'invalid public watch interval should fail'
elif [ -s "$agent_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'invalid public watch interval invoked gh'
else
  pass 'invalid public watch interval refused'
fi

reset_logs
if run_clean HARLAN_AGENT_SHIM=1 gh run watch 123 --repo owner/public --interval >/dev/null 2>&1; then
  bad 'missing public watch interval value should fail'
elif [ -s "$agent_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'missing public watch interval value invoked gh'
else
  pass 'missing public watch interval value refused'
fi

# 5. End-to-end integration with real scripts/github-public.sh, recursion safety, and no config-dir bypass.
reset_logs
mkdir -p "$fake_home/.local/bin" "$fake_home/.config/harlan-agent-kit"
install -m 755 "$shim_src/gh" "$fake_home/.local/bin/gh"
install -m 755 "$script_dir/github-public.sh" "$fake_home/.local/bin/agent-gh"
printf '%s' 'github_pat_e2e_secret' > "$fake_home/.config/harlan-agent-kit/github-public-token"
chmod 600 "$fake_home/.config/harlan-agent-kit/github-public-token"
TEST_PATH="$fake_home/.local/bin:$untrusted_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 gh pr view 1 --repo owner/public
if grep -qxF 'token=github_pat_e2e_secret args=pr view 1 --repo owner/public' "$trusted_gh_log" \
  && ! grep -q 'github_pat_e2e_secret' "$untrusted_gh_log" \
  && ! grep -q '^gh:' "$untrusted_gh_log"; then
  pass 'end-to-end shim -> github-public.sh skips shim and passes GH_TOKEN only to trusted gh'
else
  bad "end-to-end public routing failed: trusted=$(cat "$trusted_gh_log") untrusted=$(cat "$untrusted_gh_log")"
fi

reset_logs
if run_clean HARLAN_AGENT_SHIM=1 AGENT_GH_CALL_SHIM_NO_CONFIG=1 gh pr view 1 --repo owner/public >/dev/null 2>&1; then
  bad 'recursion through misconfigured agent-gh should fail'
elif [ -s "$real_gh_log" ] || [ -s "$trusted_gh_log" ]; then
  bad 'recursion through misconfigured agent-gh leaked to real gh'
else
  pass 'recursion through misconfigured agent-gh fails closed'
fi

# Caller-set GH_CONFIG_DIR cannot bypass agent routing.
reset_logs
run_clean HARLAN_AGENT_SHIM=1 GH_CONFIG_DIR="$fake_home/.config/harlan-agent-kit/gh-public" gh pr view 1 --repo owner/public
if grep -qxF 'pr view 1 --repo owner/public' "$agent_gh_log" && [ ! -s "$real_gh_log" ] && [ ! -s "$trusted_gh_log" ]; then
  pass 'GH_CONFIG_DIR cannot bypass agent read routing'
else
  bad "GH_CONFIG_DIR bypass check failed: agent=$(cat "$agent_gh_log") real=$(cat "$real_gh_log") trusted=$(cat "$trusted_gh_log")"
fi

reset_logs
TEST_PATH="$link_bin:$shim_bin:$real_bin:/usr/bin:/bin" run_clean gh --version
if grep -qxF -- '--version' "$real_gh_log"; then
  pass 'symlinked shim resolves real binary without recursion'
else
  bad "symlinked shim failed: real=$(cat "$real_gh_log")"
fi

reset_logs
status=0
TEST_PATH="$shim_bin:/usr/bin:/bin" run_clean himalaya --version >/dev/null 2>&1 || status=$?
if [ "$status" = 127 ] && [ ! -s "$real_himalaya_log" ]; then
  pass 'missing real binary exits 127 without recursion'
else
  bad "missing real binary test failed: status=$status"
fi

[ "$fail" -eq 0 ] || exit 1
printf '\nAll agent shim tests passed.\n'
