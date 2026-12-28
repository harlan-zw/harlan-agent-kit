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
if [ -n "${REAL_GH_CAPTURE_STDIN:-}" ]; then
  cat > "$REAL_GH_CAPTURE_STDIN"
fi
if [ -n "${REAL_GH_CAPTURE_BODY_FILE:-}" ]; then
  prev=''
  last_bf=''
  for a in "$@"; do
    if [ "$prev" = bf ]; then
      last_bf=$a
      prev=''
      continue
    fi
    case "$a" in
      -F|--body-file) prev=bf ;;
      --body-file=*) last_bf=${a#--body-file=} ;;
      -F=*) last_bf=${a#-F=} ;;
      -F?*) last_bf=${a#-F} ;;
    esac
  done
  if [ -n "$last_bf" ]; then
    cat -- "$last_bf" > "$REAL_GH_CAPTURE_BODY_FILE"
  fi
fi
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
  if [ -s "$real_gh_log" ] && [ ! -s "$agent_gh_log" ]; then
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
pr_disclosure='> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).'
valid_pr_body=$(printf '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nFixes the issue.\n\n%s' "$pr_disclosure")

gh_uses_real pr create --title x --body "$valid_pr_body"
gh_uses_real pr merge 1 --squash
gh_uses_real pr edit 1 --title y
gh_uses_real pr edit 1 --add-label ready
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

# 6. Agent session PR body invariants on gh pr create / new / edit.
pr_work="$work/pr-guard"
mkdir -p "$pr_work"
valid_body_file="$pr_work/valid-pr.md"
printf '%s\n' "$valid_pr_body" > "$valid_body_file"

bad_no_disclosure="$pr_work/no-disclosure.md"
printf '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nFixes the issue.\n\n*Drafted with Antigravity AI assistance.*\n' > "$bad_no_disclosure"

bad_verification="$pr_work/with-verification.md"
printf '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nFixes the issue.\n\n## Verification\n\n- tests passed\n\n%s\n' "$pr_disclosure" > "$bad_verification"

pr_allow_in() {
  local dir=$1 label=$2
  shift 2
  reset_logs
  if (cd "$dir" && run_clean HARLAN_AGENT_SHIM=1 gh "$@") >/dev/null 2>&1 \
    && [ -s "$real_gh_log" ] \
    && [ ! -s "$agent_gh_log" ]; then
    pass "pr body allows: $label"
  else
    bad "pr body should allow ($label): real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
  fi
}

pr_block_in() {
  local dir=$1 label=$2 expect_substr=$3
  shift 3
  local err=''
  reset_logs
  if err=$(cd "$dir" && run_clean HARLAN_AGENT_SHIM=1 gh "$@" 2>&1); then
    bad "pr body should block ($label)"
  elif [ -s "$real_gh_log" ] || [ -s "$agent_gh_log" ]; then
    bad "pr body invoked gh while blocking ($label): real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
  elif [ -n "$expect_substr" ] && [[ "$err" != *"$expect_substr"* ]]; then
    bad "pr body block stderr missing '$expect_substr' ($label): $err"
  else
    pass "pr body blocks: $label"
  fi
}

# Personal shells bypass PR body validation completely.
reset_logs
(cd "$pr_work" && run_clean gh pr create --fill)
(cd "$pr_work" && run_clean gh pr edit 42 --body "wrong")
if [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 2 ]; then
  pass 'personal shell bypasses PR body validation'
else
  bad "personal shell PR body bypass failed: $(cat "$real_gh_log")"
fi

# Help flags pass straight through in agent sessions.
pr_allow_in "$pr_work" 'pr create --help' pr create --help
pr_allow_in "$pr_work" 'pr create -h' pr create -h
pr_allow_in "$pr_work" 'pr edit --help' pr edit --help
pr_allow_in "$pr_work" 'pr create bundled -dh' pr create -dh

# Missing body on create / new fails closed with PR skill guidance.
expected_missing_body='Pass --body or --body-file formatted with the Harlan Agent Kit PR skill (`pr`) instead of --fill or an empty body.'
pr_block_in "$pr_work" 'create --fill' "$expected_missing_body" pr create --fill
pr_block_in "$pr_work" 'create --fill-first' "$expected_missing_body" pr create --fill-first
pr_block_in "$pr_work" 'create --draft without body' "$expected_missing_body" pr create --draft --title "feat: missing body"
pr_block_in "$pr_work" 'create --title without body' "$expected_missing_body" pr create --title "feat: missing body"
pr_block_in "$pr_work" 'new alias --fill' "$expected_missing_body" pr new --fill

# Flag edge cases fail closed.
pr_block_in "$pr_work" 'missing --body value' '--body requires a value' pr create --title "fix: x" --body
pr_block_in "$pr_work" 'missing --body-file value' '--body-file requires a path' pr create --title "fix: x" --body-file
pr_block_in "$pr_work" 'both --body and --body-file' 'not both' pr create --title "fix: x" --body "$valid_pr_body" --body-file "$valid_body_file"
pr_block_in "$pr_work" 'unreadable --body-file' 'PR body file cannot be read' pr edit 42 --body-file "$pr_work/does-not-exist.md"
pr_block_in "$pr_work" 'unreadable -F' 'PR body file cannot be read' pr edit 42 -F "$pr_work/does-not-exist.md"

# Inline --body and -b forms, plus bundled short flags.
pr_allow_in "$pr_work" 'create --body valid' pr create --title "fix: example" --body "$valid_pr_body"
pr_allow_in "$pr_work" 'create --body= valid' pr create --title "fix: example" "--body=$valid_pr_body"
pr_allow_in "$pr_work" 'create -b valid' pr create --title "fix: example" -b "$valid_pr_body"
pr_allow_in "$pr_work" 'create bundled -db valid' pr create --title "fix: example" -db "$valid_pr_body"
pr_allow_in "$pr_work" 'new alias --body valid' pr new --title "fix: example" --body "$valid_pr_body"
pr_allow_in "$pr_work" 'edit --body valid' pr edit 42 --body "$valid_pr_body"
pr_allow_in "$pr_work" 'edit without body flag' pr edit 42 --add-label ready
pr_block_in "$pr_work" 'create --body missing disclosure' 'AI disclosure' pr create --title "fix: example" --body "wrong"
pr_block_in "$pr_work" 'create bundled -db invalid' 'AI disclosure' pr create --title "fix: example" -db "wrong"
pr_block_in "$pr_work" 'edit --body missing disclosure' 'AI disclosure' pr edit 42 --body "wrong"

# --body-file and -F forms (absolute, relative, directory with spaces, bundled -dF).
pr_allow_in "$pr_work" 'create --body-file relative' pr create --title "fix: example" --body-file valid-pr.md
pr_allow_in "$pr_work" 'create --body-file= absolute' pr create --title "fix: example" "--body-file=$valid_body_file"
pr_allow_in "$pr_work" 'edit -F absolute' pr edit 42 -F "$valid_body_file"
pr_allow_in "$pr_work" 'create bundled -dF valid' pr create --title "fix: example" -dF "$valid_body_file"
quoted_dir="$pr_work/nested dir name"
mkdir -p "$quoted_dir"
printf '%s\n' "$valid_pr_body" > "$quoted_dir/named-body.md"
pr_allow_in "$quoted_dir" 'create --body-file in spaced dir' pr create --title "fix: example" --body-file named-body.md
pr_block_in "$pr_work" 'create --body-file missing disclosure' 'AI disclosure' pr create --title "fix: example" --body-file "$bad_no_disclosure"
pr_block_in "$pr_work" 'edit -F missing disclosure' 'AI disclosure' pr edit 42 -F "$bad_no_disclosure"
pr_block_in "$pr_work" 'create --body-file verification heading' 'Verification' pr create --title "fix: example" --body-file "$bad_verification"

# Works with HARLAN_AGENT_PR_SKILL=1 and HARLAN_AGENT_GITHUB_PRIVATE set.
reset_logs
if (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_PR_SKILL=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/repo gh pr create --title "fix: x" --body "$valid_pr_body") >/dev/null 2>&1 \
  && [ -s "$real_gh_log" ] && [ ! -s "$agent_gh_log" ]; then
  pass 'pr create valid passes with HARLAN_AGENT_PR_SKILL and HARLAN_AGENT_GITHUB_PRIVATE'
else
  bad 'pr create valid failed with HARLAN_AGENT_PR_SKILL and HARLAN_AGENT_GITHUB_PRIVATE'
fi

# Stdin (--body-file - / -F -): buffers once and delivers exact stdin to real gh.
stdin_capture="$pr_work/stdin-capture.md"
reset_logs
if printf '%s\n' "$valid_pr_body" | (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 REAL_GH_CAPTURE_STDIN="$stdin_capture" gh pr create --title "fix: x" --body-file -) >/dev/null 2>&1 \
  && [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 1 ] \
  && cmp -s "$valid_body_file" "$stdin_capture"; then
  pass 'pr create --body-file - buffers and forwards exact stdin to real gh'
else
  bad "pr create --body-file - failed: real=$(cat "$real_gh_log") captured=$(cat "$stdin_capture" 2>/dev/null || true)"
fi

rm -f "$stdin_capture"
reset_logs
if printf '%s\n' "$valid_pr_body" | (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 REAL_GH_CAPTURE_STDIN="$stdin_capture" gh pr edit 42 -F -) >/dev/null 2>&1 \
  && [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 1 ] \
  && cmp -s "$valid_body_file" "$stdin_capture"; then
  pass 'pr edit -F - buffers and forwards exact stdin to real gh'
else
  bad "pr edit -F - failed: real=$(cat "$real_gh_log")"
fi

reset_logs
if printf '## Summary\n\nNo disclosure.\n' | (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 gh pr create --title "fix: x" --body-file -) >/dev/null 2>&1; then
  bad 'pr create --body-file - with invalid body should fail'
elif [ -s "$real_gh_log" ]; then
  bad 'pr create --body-file - invoked real gh on invalid body'
else
  pass 'pr create --body-file - blocks invalid stdin body'
fi

# Process substitution (FIFO) for --body-file preserves body and unrelated bundled flags.
fifo_capture="$pr_work/fifo-capture.md"
reset_logs
if (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 REAL_GH_CAPTURE_BODY_FILE="$fifo_capture" gh pr create --title "fix: x" --body-file <(printf '%s\n' "$valid_pr_body")) >/dev/null 2>&1 \
  && [ "$(wc -l < "$real_gh_log" | tr -d ' ')" = 1 ] \
  && cmp -s "$valid_body_file" "$fifo_capture"; then
  pass 'pr create --body-file <(...) forwards exact body to real gh'
else
  bad "pr create --body-file <(...) failed: real=$(cat "$real_gh_log")"
fi

rm -f "$fifo_capture"
reset_logs
if (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 REAL_GH_CAPTURE_BODY_FILE="$fifo_capture" gh pr create -dtFix --body-file <(printf '%s\n' "$valid_pr_body")) >/dev/null 2>&1 \
  && grep -Fq -- ' -dtFix ' "$real_gh_log" \
  && cmp -s "$valid_body_file" "$fifo_capture"; then
  pass 'pr create -dtFix --body-file <(...) preserves -dtFix and forwards FIFO body'
else
  bad "pr create -dtFix --body-file <(...) failed: real=$(cat "$real_gh_log")"
fi

rm -f "$fifo_capture"
reset_logs
if (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 REAL_GH_CAPTURE_BODY_FILE="$fifo_capture" gh pr create --title "fix: x" -F "$bad_no_disclosure" -F <(printf '%s\n' "$valid_pr_body")) >/dev/null 2>&1 \
  && grep -Fq -- "-F $bad_no_disclosure -F " "$real_gh_log" \
  && cmp -s "$valid_body_file" "$fifo_capture"; then
  pass 'repeated -F with trailing FIFO rewrites only the effective last argument'
else
  bad "repeated -F trailing FIFO failed: real=$(cat "$real_gh_log")"
fi

# Dash-prefixed body filenames are read as files, never treated as cat flags or stdin.
dash_bad_file="$pr_work/-bad-pr.md"
dash_valid_file="$pr_work/-valid-pr.md"
cp "$bad_no_disclosure" "$dash_bad_file"
cp "$valid_body_file" "$dash_valid_file"
reset_logs
if printf '%s\n' "$valid_pr_body" | (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 gh pr create --title "fix: x" --body-file -bad-pr.md) >/dev/null 2>&1; then
  bad 'dash-prefixed invalid body file should not validate stdin'
elif [ -s "$real_gh_log" ]; then
  bad 'dash-prefixed invalid body file invoked real gh'
else
  pass 'dash-prefixed invalid body file fails instead of reading stdin'
fi
pr_allow_in "$pr_work" 'dash-prefixed valid body file' pr create --title "fix: x" --body-file -valid-pr.md

# Exact replay of a drifted PR body (PR #323 shape).
drifted_body=$(cat <<'EOF'
## Why

Reason here.

## Summary

- Change here.

## Verification

- `pnpm test`: passed

---
*Drafted with Antigravity AI assistance.*
EOF
)
pr_block_in "$pr_work" 'drifted PR #323 shape' 'AI disclosure' pr create --title "feat(analysis): add fuzzy folding" --body "$drifted_body"

# Forbidden verification/testing/QA headings even with exact disclosure.
for heading in '## Verification' '### Verification' '## Test Plan' '### test plan' '## Testing' '## QA'; do
  heading_body=$(printf '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nFixes x.\n\n%s\n\n- ran tests\n\n%s\n' "$heading" "$pr_disclosure")
  pr_block_in "$pr_work" "forbidden heading ($heading)" 'Verification' pr create --title "fix: x" --body "$heading_body"
done

# Fenced code blocks quoting a forbidden heading pass (both backticks and tildes).
fenced_body=$(printf '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nBlocks headings like:\n\n```markdown\n## Verification\n```\n\n~~~markdown\n## QA\n~~~\n\n%s\n' "$pr_disclosure")
pr_allow_in "$pr_work" 'fenced forbidden heading example' pr create --title "fix: x" --body "$fenced_body"

# Template enforcement in harlan-zw repositories (inherited org template).
harlan_repo="$pr_work/harlan-repo"
git init -q "$harlan_repo"
git -C "$harlan_repo" remote add origin https://github.com/harlan-zw/gscdump.git
summary_with_disclosure=$(printf '## Summary\n\nSomething.\n\n%s\n' "$pr_disclosure")
pr_block_in "$harlan_repo" 'harlan-zw repo missing template headings' '### ❓ Type of change' pr create --title "fix: x" --body "$summary_with_disclosure"
pr_allow_in "$harlan_repo" 'harlan-zw repo with template headings' pr create --title "fix: x" --body "$valid_pr_body"

# Multiple failures reported together in a single denial.
multi_bad_body=$(cat <<'EOF'
## Summary

Missing template headings and disclosure.

## Verification

- ran tests
EOF
)
reset_logs
multi_err=$(cd "$harlan_repo" && run_clean HARLAN_AGENT_SHIM=1 gh pr create --title "fix: x" --body "$multi_bad_body" 2>&1 || true)
multi_ok=true
for expected_part in 'AI disclosure' 'Verification' '### ❓ Type of change' 'PR skill'; do
  if [[ "$multi_err" != *"$expected_part"* ]]; then
    bad "multi-failure stderr missing '$expected_part': $multi_err"
    multi_ok=false
  fi
done
if [ "$multi_ok" = true ] && [ ! -s "$real_gh_log" ]; then
  pass 'multi-failure PR body reports all failures together'
fi

# Custom local template overrides the org template headings.
custom_repo="$pr_work/custom-repo"
git init -q "$custom_repo"
git -C "$custom_repo" remote add origin https://github.com/harlan-zw/custom.git
mkdir -p "$custom_repo/.github"
printf '## Summary\n\nDescribe the change.\n' > "$custom_repo/.github/PULL_REQUEST_TEMPLATE.md"
pr_allow_in "$custom_repo" 'custom local template overrides org template' pr create --title "fix: x" --body "$summary_with_disclosure"

# External repo without harlan-zw template allows custom headings when disclosure is present.
ext_repo="$pr_work/ext-repo"
git init -q "$ext_repo"
git -C "$ext_repo" remote add origin https://github.com/other/repo.git
pr_allow_in "$ext_repo" 'external repo without template' pr create --title "fix: x" --body "$summary_with_disclosure"

# External repo with a local template matching harlan-zw headings enforces them.
ext_templated="$pr_work/ext-templated"
git init -q "$ext_templated"
git -C "$ext_templated" remote add origin https://github.com/nuxt/example.git
mkdir -p "$ext_templated/.github"
printf '### ❓ Type of change\n\n### 📚 Description\n' > "$ext_templated/.github/pull_request_template.md"
pr_block_in "$ext_templated" 'external repo with harlan template missing headings' '### ❓ Type of change' pr create --title "fix: x" --body "$summary_with_disclosure"
pr_allow_in "$ext_templated" 'external repo with harlan template valid body' pr create --title "fix: x" --body "$valid_pr_body"

# Explicit -R / leading -R / positional URL / GH_REPO overrides local repo detection.
pr_block_in "$pr_work" 'explicit -R harlan-zw enforces template outside repo' '### ❓ Type of change' pr create -R harlan-zw/gscdump --title "fix: x" --body "$summary_with_disclosure"
pr_block_in "$pr_work" 'leading -R harlan-zw enforces template outside repo' '### ❓ Type of change' -R harlan-zw/gscdump pr create --title "fix: x" --body "$summary_with_disclosure"
pr_block_in "$pr_work" 'positional harlan-zw PR URL enforces template' '### ❓ Type of change' pr edit https://github.com/harlan-zw/gscdump/pull/42 --body "$summary_with_disclosure"
pr_block_in "$custom_repo" 'explicit -R harlan-zw/gscdump ignores custom-repo local template' '### ❓ Type of change' pr create -R harlan-zw/gscdump --title "fix: x" --body "$summary_with_disclosure"
pr_allow_in "$harlan_repo" 'explicit -R other/repo overrides local harlan-zw origin' pr create -R other/repo --title "fix: x" --body "$summary_with_disclosure"
reset_logs
if (cd "$pr_work" && run_clean HARLAN_AGENT_SHIM=1 GH_REPO=harlan-zw/gscdump gh pr create --title "fix: x" --body "$summary_with_disclosure") >/dev/null 2>&1; then
  bad 'GH_REPO=harlan-zw/gscdump should enforce template'
elif [ -s "$real_gh_log" ]; then
  bad 'GH_REPO=harlan-zw/gscdump invoked real gh'
else
  pass 'GH_REPO=harlan-zw/gscdump enforces template'
fi

# 7. Installed ~/.local/bin/gh prefers managed tools/bin/gh over stale shim-real/gh and scopes gh event commands.
reset_logs
mkdir -p "$fake_home/.local/share/harlan-agent-kit/shim-real"
cat > "$fake_home/.local/share/harlan-agent-kit/shim-real/gh" <<'EOF'
#!/usr/bin/env bash
printf 'stale-shim-real:%s\n' "$*" >> "$REAL_GH_LOG"
exit 1
EOF
chmod +x "$fake_home/.local/share/harlan-agent-kit/shim-real/gh"

# Fake agent-gh in fake_home/.local/bin reports owner/public as public and rejects private repos.
cat > "$fake_home/.local/bin/agent-gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$AGENT_GH_LOG"
if [ "${1:-}" = api ] && [ "${2:-}" = repos/owner/public ]; then
  printf 'false\n'
  exit 0
fi
if [ "${1:-}" = api ] && [ "${2:-}" = repos/owner/private ]; then
  printf 'true\n'
  exit 0
fi
exit 1
EOF
chmod +x "$fake_home/.local/bin/agent-gh"

# Verified public PR succeeds and resolves tools/bin/gh over stale shim-real/gh.
TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 \
  gh event listen --resource https://github.com/owner/public/pull/12 --event com.github.pull_request.review.submitted.v1 --timeout 5m
if grep -qxF 'token= args=event listen --resource https://github.com/owner/public/pull/12 --event com.github.pull_request.review.submitted.v1 --timeout 5m' "$trusted_gh_log" \
  && grep -qxF 'api repos/owner/public --jq .private' "$agent_gh_log" \
  && [ ! -s "$real_gh_log" ]; then
  pass 'installed gh shim verifies public repo via agent-gh and prefers tools/bin/gh for gh event listen'
else
  bad "installed gh shim event listen routing failed: trusted=$(cat "$trusted_gh_log") real=$(cat "$real_gh_log") agent=$(cat "$agent_gh_log")"
fi

# Private PR without HARLAN_AGENT_GITHUB_PRIVATE is refused before invoking real gh.
reset_logs
if TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 \
  gh event listen --resource https://github.com/owner/private/pull/12 --event com.github.pull_request.review.submitted.v1 >/dev/null 2>&1; then
  bad 'gh event listen on private repo without exception should fail'
elif [ -s "$trusted_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'gh event listen on private repo without exception invoked real gh'
else
  pass 'gh event listen refuses private repo without HARLAN_AGENT_GITHUB_PRIVATE'
fi

# Private PR with matching HARLAN_AGENT_GITHUB_PRIVATE passes to tools/bin/gh.
reset_logs
TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/private \
  gh event listen --resource https://github.com/owner/private/pull/12 --event com.github.pull_request.review.submitted.v1
if grep -qxF 'token= args=event listen --resource https://github.com/owner/private/pull/12 --event com.github.pull_request.review.submitted.v1' "$trusted_gh_log" \
  && [ ! -s "$agent_gh_log" ]; then
  pass 'gh event listen allows verified private repo with matching HARLAN_AGENT_GITHUB_PRIVATE'
else
  bad "private gh event listen failed: trusted=$(cat "$trusted_gh_log") agent=$(cat "$agent_gh_log")"
fi

# Private PR with mismatched HARLAN_AGENT_GITHUB_PRIVATE is refused.
reset_logs
if TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 HARLAN_AGENT_GITHUB_PRIVATE=owner/other \
  gh event listen --resource https://github.com/owner/private/pull/12 --event com.github.pull_request.review.submitted.v1 >/dev/null 2>&1; then
  bad 'gh event listen with mismatched HARLAN_AGENT_GITHUB_PRIVATE should fail'
elif [ -s "$trusted_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'gh event listen with mismatched exception invoked real gh'
else
  pass 'gh event listen refuses mismatched HARLAN_AGENT_GITHUB_PRIVATE'
fi

# --subscription and `gh event subscription` are refused in agent sessions.
reset_logs
if TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 \
  gh event listen --subscription sub-123 >/dev/null 2>&1; then
  bad 'gh event listen --subscription should fail in agent sessions'
elif [ -s "$trusted_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'gh event listen --subscription invoked real gh'
else
  pass 'gh event listen --subscription refused in agent sessions'
fi

reset_logs
if TEST_PATH="$fake_home/.local/bin:$real_bin:/usr/bin:/bin" run_clean HARLAN_AGENT_SHIM=1 gh event subscription list >/dev/null 2>&1; then
  bad 'gh event subscription list should fail in agent sessions'
elif [ -s "$trusted_gh_log" ] || [ -s "$real_gh_log" ]; then
  bad 'gh event subscription list invoked real gh'
else
  pass 'gh event subscription list refused in agent sessions'
fi

[ "$fail" -eq 0 ] || exit 1
printf '\nAll agent shim tests passed.\n'
