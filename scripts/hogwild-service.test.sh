#!/usr/bin/env bash

set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
test_root=$(mktemp -d)
trap 'rm -rf "$test_root"' EXIT

test_home="$test_root/home"
rendered_home="$test_root/rendered"
export HOGWILD_SERVICE_TEST_RENDERED_HOME="$rendered_home"
export HARLAN_AGENT_CONTEXT_MEMORY_ROOT="$test_home/.claude/projects"
export HARLAN_AGENT_CONTEXT_CHECKOUT_ROOTS="$test_home/sites"
export HARLAN_GITHUB_AGENT_PASSWORD_FILE="$test_home/.config/harlan-github-agent/dashboard-password"
export HOGWILD_SERVICE_TEST_CALLS="$test_root/calls"
export HOGWILD_SERVICE_TEST_CLAUDE_HASH=''
export HOGWILD_SERVICE_TEST_CODEX_HASH=''
export HOGWILD_SERVICE_TEST_OVERRIDE_HASH=''
export HOGWILD_SERVICE_TEST_WORKTRUNK_HASH=''
export HOGWILD_SERVICE_TEST_ENV_TOOL_HASH=''
export HOGWILD_SERVICE_TEST_ENV_MANIFEST_HASH=''
export HOGWILD_SERVICE_TEST_ENV_STAGE=/home/harlan/.cache/harlan-repository-env.fixture
export HOGWILD_SERVICE_TEST_RESTART_AFTER=1
export HOGWILD_SERVICE_TEST_STATE_POLLS="$test_root/state-polls"
export HOGWILD_SERVICE_TEST_TASKS='[{"id":"task-review","repository":"fixture/site","pullRequestNumber":287,"progress":{"label":"Editing files"},"state":{"_tag":"Running"}},{"id":"task-issue","repository":"fixture/package","issueNumber":91,"state":{"_tag":"Publishing"}},{"id":"task-queued","repository":"fixture/queued","pullRequestNumber":5,"state":{"_tag":"Queued"}},{"id":"task-done","repository":"fixture/done","pullRequestNumber":6,"state":{"_tag":"Completed"}}]'
# Present once this deploy files its own Restart request. Before that, the
# controller reports whatever restart an earlier deploy left behind.
export HOGWILD_SERVICE_TEST_RESTART_FILED="$test_root/restart-filed"
export HOGWILD_SERVICE_TEST_UPDATE_PENDING="$test_root/update-pending"
export HOGWILD_SERVICE_TEST_UPDATE_READY="$test_root/update-ready"
export HOGWILD_SERVICE_TEST_DEPLOYED_SHA=1c2b3a49f5d60e7b8a9c0d1e2f3a4b5c6d7e8f90
# The commit the Service runs now, and the paths from it to the target. A
# paired file by default, so the update tests below reach the Service.
export HOGWILD_SERVICE_TEST_RUNNING_SHA=0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d
export HOGWILD_SERVICE_TEST_CHANGED_PATHS=$'packages/harlan-github-agent/src/service.ts\nscripts/desktop-agent.service'
export HOGWILD_SERVICE_TEST_LEGACY=false
export HOGWILD_SERVICE_TEST_LEGACY_SAFE_AFTER=1
export HOGWILD_SERVICE_TEST_LEGACY_STATE="$test_root/legacy-state"
export HARLAN_REPOSITORY_ENV_HOME="$test_home"
export HARLAN_REPOSITORY_ENV_MANIFEST="$test_root/repository-env-files"
export HARLAN_HOGWILD_ENV_OVERRIDES="$test_root/hogwild-env-overrides"
# Without this the script reads the real ~/sites/SITES.md. A machine that has
# one failed, and CI passed only because it has none, so the sites sync was
# never covered anywhere.
export HARLAN_AGENT_CONTEXT_SITES_FILE="$test_root/SITES.md"
# The desktop step moves a checkout and restarts a unit on the machine running
# the deploy. Point all three at fixtures, or the tests update the real client.
export HARLAN_GITHUB_AGENT_DESKTOP_UNIT=harlan-desktop-agent-fixture
export HARLAN_GITHUB_AGENT_SERVICE_SCRIPT="$test_root/bin/service-fixture.sh"
export HARLAN_GITHUB_AGENT_CHECKOUT="$test_home/sites/example"
export HARLAN_GITHUB_AGENT_BIN_DIR="$test_home/.local/bin"
export HARLAN_GITHUB_AGENT_INDICATORS_DIR="$test_home/.local/share/harlan-github-agent/indicators"
export XDG_CONFIG_HOME="$test_home/.config"
export XDG_STATE_HOME="$test_home/.local/state"
export HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED="$test_root/desktop-restarted"
export HOGWILD_SERVICE_TEST_DESKTOP_POLLS="$test_root/desktop-polls"

mkdir -p "$test_home/.config/harlan-github-agent" "$test_home/sites/example/packages/harlan-github-agent/bin" "$test_home/sites/example/packages/harlan-github-agent/assets" "$HARLAN_GITHUB_AGENT_BIN_DIR" "$test_root/bin"
printf '%s\n' '#!/usr/bin/python3' > "$test_home/sites/example/packages/harlan-github-agent/bin/harlan-github-agent-indicator"
printf '%s\n' '#!/usr/bin/python3' > "$test_home/sites/example/packages/harlan-github-agent/bin/harlan-github-runner-indicator"
printf 'png' > "$test_home/sites/example/packages/harlan-github-agent/assets/github-app-icon.png"
printf 'svg' > "$test_home/sites/example/packages/harlan-github-agent/assets/github-runner-icon.svg"
touch "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-agent-indicator" "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-runner-indicator"
printf '%s\n' 'password' > "$HARLAN_GITHUB_AGENT_PASSWORD_FILE"
git init --quiet --initial-branch=main "$test_home/sites/example"
printf '%s\n' '.env' > "$test_home/sites/example/.gitignore"
printf '%s\n' 'SECRET=fixture' > "$test_home/sites/example/.env"
git -C "$test_home/sites/example" add .gitignore
git -C "$test_home/sites/example" -c user.name=Fixture -c user.email=fixture@example.com commit --quiet -m fixture
git -C "$test_home/sites/example" remote add origin git@github.com:fixture/example.git
printf '%s\n' 'fixture/example sites/example/.env' > "$HARLAN_REPOSITORY_ENV_MANIFEST"
printf '%s\n' '# Sites' 'fixture/example' > "$HARLAN_AGENT_CONTEXT_SITES_FILE"
HARLAN_AGENT_CONTEXT_HOME="$rendered_home" HARLAN_AGENT_PLUGIN_CHECKOUT="$(cd "$script_dir/.." && pwd)" \
  bash "$script_dir/sync-agent-context.sh" local >/dev/null
expected_claude_hash=$(/usr/bin/sha256sum "$rendered_home/.claude/CLAUDE.md" | cut -d' ' -f1)
expected_codex_hash=$(/usr/bin/sha256sum "$rendered_home/.codex/AGENTS.md" | cut -d' ' -f1)
expected_override_hash=$(/usr/bin/sha256sum "$script_dir/hogwild-service.conf" | cut -d' ' -f1)
expected_worktrunk_hash=$(/usr/bin/sha256sum "$script_dir/worktrunk.toml" | cut -d' ' -f1)
expected_env_tool_hash=$(/usr/bin/sha256sum "$script_dir/repository-env.sh" | cut -d' ' -f1)
expected_env_manifest_hash=$(/usr/bin/sha256sum "$HARLAN_REPOSITORY_ENV_MANIFEST" | cut -d' ' -f1)
expected_sites_hash=$(/usr/bin/sha256sum "$HARLAN_AGENT_CONTEXT_SITES_FILE" | cut -d' ' -f1)
export HOGWILD_SERVICE_TEST_CLAUDE_HASH="$expected_claude_hash"
export HOGWILD_SERVICE_TEST_CODEX_HASH="$expected_codex_hash"
# Hogwild gets the Codex hook file rendered for its own home.
source "$script_dir/agent-context-hooks.sh"
agent_context_render_codex_hooks "$script_dir/../harlan-agent-kit/hooks/codex.json" /home/harlan/.local/share/harlan-agent-kit/hooks "$test_root/hogwild-hooks.json"
export HOGWILD_SERVICE_TEST_CODEX_HOOKS_HASH="$(/usr/bin/sha256sum "$test_root/hogwild-hooks.json" | cut -d' ' -f1)"
export HOGWILD_SERVICE_TEST_OVERRIDE_HASH="$expected_override_hash"
export HOGWILD_SERVICE_TEST_WORKTRUNK_HASH="$expected_worktrunk_hash"
export HOGWILD_SERVICE_TEST_ENV_TOOL_HASH="$expected_env_tool_hash"
export HOGWILD_SERVICE_TEST_INSTALL_TOOL_HASH=$(/usr/bin/sha256sum "$script_dir/worktrunk-install.ts" | cut -d' ' -f1)
export HOGWILD_SERVICE_TEST_ENV_MANIFEST_HASH="$expected_env_manifest_hash"
export HOGWILD_SERVICE_TEST_SITES_HASH="$expected_sites_hash"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
printf '%s\n' 'Running' > "$HOGWILD_SERVICE_TEST_LEGACY_STATE"

printf '%s\n' \
  '#!/usr/bin/env bash' \
  'printf '\''ssh %s\n'\'' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"' \
  'if [[ "$*" == *mktemp*-d* ]]; then printf '\''%s\n'\'' "$HOGWILD_SERVICE_TEST_ENV_STAGE"; exit; fi' \
  'if [[ "$*" == *sha256sum*hogwild.conf.next* ]]; then printf '\''%s  hogwild.conf.next\n'\'' "$HOGWILD_SERVICE_TEST_OVERRIDE_HASH"; elif [[ "$*" == *sha256sum*harlan-repository-env.next* ]]; then printf '\''%s  harlan-repository-env.next\n'\'' "$HOGWILD_SERVICE_TEST_ENV_TOOL_HASH"; elif [[ "$*" == *sha256sum*repository-env-files.next* ]]; then printf '\''%s  repository-env-files.next\n'\'' "$HOGWILD_SERVICE_TEST_ENV_MANIFEST_HASH"; elif [[ "$*" == *sha256sum*worktrunk/config.toml.next* ]]; then printf '\''%s  config.toml.next\n'\'' "$HOGWILD_SERVICE_TEST_WORKTRUNK_HASH"; elif [[ "$*" == *sha256sum*CLAUDE.md.next* ]]; then printf '\''%s  CLAUDE.md.next\n'\'' "$HOGWILD_SERVICE_TEST_CLAUDE_HASH"; elif [[ "$*" == *sha256sum*AGENTS.md.next* ]]; then printf '\''%s  AGENTS.md.next\n'\'' "$HOGWILD_SERVICE_TEST_CODEX_HASH"; elif [[ "$*" == *sha256sum*SITES.md.next* ]]; then printf '\''%s  SITES.md.next\n'\'' "$HOGWILD_SERVICE_TEST_SITES_HASH"; elif [[ "$*" == *sha256sum*hooks.json.next* ]]; then printf '\''%s  hooks.json.next\n'\'' "$HOGWILD_SERVICE_TEST_CODEX_HOOKS_HASH"; fi' \
  > "$test_root/bin/ssh"
cat >> "$test_root/bin/ssh" <<'FAKE_SSH'
if [[ "$*" == *sha256sum*harlan-worktrunk-install.ts.next* ]]; then
  printf '%s  harlan-worktrunk-install.ts\n' "$HOGWILD_SERVICE_TEST_INSTALL_TOOL_HASH"
  exit
fi
# Hogwild reports the commit it landed on, so the desktop can be pinned to it.
if [[ "$*" == *"-- 'revision'"* || "$*" == *"-- 'resolve-update'"* ]]; then
  printf '%s\n' "$HOGWILD_SERVICE_TEST_DEPLOYED_SHA"
  exit
fi
if [[ "$*" == *"-- 'changed-paths'"* ]]; then
  printf '%s\n' "$HOGWILD_SERVICE_TEST_CHANGED_PATHS"
  exit
fi
FAKE_SSH
cat >> "$test_root/bin/ssh" <<'FAKE_SSH'
# Context sync also verifies the commit hook and the installed opencode files.
if [[ "$*" == *sha256sum* && ( "$*" == *commit-msg.next* || "$*" == *harlan-hooks.ts.next* ) ]]; then
  for token in $*; do
    if [[ "$token" == *.next* ]]; then
      remote_path=${token//\'/}
      local_path="$HOGWILD_SERVICE_TEST_RENDERED_HOME${remote_path#/home/harlan}"
      /usr/bin/sha256sum "${local_path%%.next*}"
    fi
  done
fi
FAKE_SSH
cat >> "$test_root/bin/ssh" <<'FAKE_SSH'
# A dropped connection dies on the verification call after staging, on a path
# with no explicit cleanup branch.
if [[ -n "$HOGWILD_SERVICE_TEST_SSH_DIE" && "$*" == *sha256sum*config.toml.next* ]]; then exit 42; fi
FAKE_SSH
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'printf '\''scp %s\n'\'' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"' \
  > "$test_root/bin/scp"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'printf '\''rsync %s\n'\'' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"' \
  > "$test_root/bin/rsync"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'printf '\''curl %s\n'\'' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"' \
  'if [[ "$*" == *api/state* && -e "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED" && -n "${HOGWILD_SERVICE_TEST_DESKTOP_MODE:-}" ]]; then' \
  '  polls=$(($(cat "$HOGWILD_SERVICE_TEST_DESKTOP_POLLS") + 1)); printf '\''%s\n'\'' "$polls" > "$HOGWILD_SERVICE_TEST_DESKTOP_POLLS"' \
  '  case "${HOGWILD_SERVICE_TEST_DESKTOP_MODE:-ready}" in' \
  '    unavailable) exit 42 ;;' \
  '    missing) printf '\''{}\n'\''; exit ;;' \
  '    malformed) printf '\''invalid JSON\n'\''; exit ;;' \
  '    invalid-time) printf '\''{"desktop":{"connected":true,"current":true,"seenAt":"now"}}\n'\''; exit ;;' \
  '    disconnected) printf '\''{"desktop":{"connected":false,"current":true,"seenAt":%s}}\n'\'' "$polls"; exit ;;' \
  '    incompatible) printf '\''{"desktop":{"connected":true,"current":false,"seenAt":%s}}\n'\'' "$polls"; exit ;;' \
  '    stale) printf '\''{"desktop":{"connected":true,"current":true,"seenAt":1}}\n'\''; exit ;;' \
  '  esac' \
  '  seen=1; if ((polls >= 3)); then seen=2; fi' \
  '  printf '\''{"desktop":{"connected":true,"current":true,"seenAt":%s}}\n'\'' "$seen"; exit' \
  'fi' \
  'if [ "$HOGWILD_SERVICE_TEST_LEGACY" = true ]; then' \
  '  if [[ "$*" == *api/agents/pause* ]]; then printf '\''Paused\n'\'' > "$HOGWILD_SERVICE_TEST_LEGACY_STATE"; printf '\''{"_tag":"Paused"}\n'\''; exit; fi' \
  '  if [[ "$*" == *api/agents/resume* ]]; then printf '\''Running\n'\'' > "$HOGWILD_SERVICE_TEST_LEGACY_STATE"; printf '\''{"_tag":"Running"}\n'\''; exit; fi' \
  '  if [[ "$*" == *api/state* ]]; then' \
  '    control=$(cat "$HOGWILD_SERVICE_TEST_LEGACY_STATE")' \
  '    safe=false' \
  '    if [ "$control" = Paused ]; then' \
  '      polls=$(($(cat "$HOGWILD_SERVICE_TEST_STATE_POLLS") + 1))' \
  '      printf '\''%s\n'\'' "$polls" > "$HOGWILD_SERVICE_TEST_STATE_POLLS"' \
  '      if ((polls >= HOGWILD_SERVICE_TEST_LEGACY_SAFE_AFTER)); then safe=true; fi' \
  '    fi' \
  '    printf '\''{"agentControl":{"_tag":"%s","safeToRestart":%s}}\n'\'' "$control" "$safe"' \
  '    exit' \
  '  fi' \
  'fi' \
  'if [[ "$*" == *api/service/update/preparation* ]]; then' \
  '  if [[ "$*" != *POST* ]]; then printf '\''{"supported":true}\n'\''; exit; fi' \
  '  if [[ "$*" == *Failed* ]]; then rm -f "$HOGWILD_SERVICE_TEST_UPDATE_PENDING" "$HOGWILD_SERVICE_TEST_UPDATE_READY"; printf '\''{"_tag":"ActionRequired"}\n'\''; exit; fi' \
  '  : > "$HOGWILD_SERVICE_TEST_UPDATE_READY"; printf '\''{"_tag":"Requested"}\n'\''; exit' \
  'fi' \
  'if [[ "$*" == *api/service/update* ]]; then : > "$HOGWILD_SERVICE_TEST_RESTART_FILED"; : > "$HOGWILD_SERVICE_TEST_UPDATE_PENDING"; printf '\''{"_tag":"Requested","id":"restart-1","operation":{"_tag":"Update","targetCommit":"%s","preparation":"Pending"}}\n'\'' "$HOGWILD_SERVICE_TEST_DEPLOYED_SHA"; exit; fi' \
  'if [[ "$*" == *api/service/restart* ]]; then : > "$HOGWILD_SERVICE_TEST_RESTART_FILED"; printf '\''{"_tag":"Requested","id":"restart-1","source":"helper","requestedAt":"2026-08-29T01:00:00.000Z"}\n'\''; exit; fi' \
  'if [[ "$*" == *api/state* && ! -e "$HOGWILD_SERVICE_TEST_RESTART_FILED" ]]; then' \
  '  printf '\''{"agentControl":{"_tag":"Running"},"serviceUpdate":{"_tag":"Current","deployedCommit":"%s"},"restartRequest":{"_tag":"%s","id":"restart-0","source":"helper","requestedAt":"2026-08-29T00:00:00.000Z"}}\n'\'' "$HOGWILD_SERVICE_TEST_RUNNING_SHA" "${HOGWILD_SERVICE_TEST_PRIOR_RESTART:-Completed}"' \
  '  exit' \
  'fi' \
  'if [[ "$*" == *api/state* ]]; then' \
  '  polls=$(($(cat "$HOGWILD_SERVICE_TEST_STATE_POLLS") + 1))' \
  '  printf '\''%s\n'\'' "$polls" > "$HOGWILD_SERVICE_TEST_STATE_POLLS"' \
  '  if [ "${HOGWILD_SERVICE_TEST_TRUNCATED_POLL:-0}" = "$polls" ]; then printf '\''{"desktop":{"connected":tru'\''; exit; fi' \
  '  status=Requested' \
  '  if ((polls >= HOGWILD_SERVICE_TEST_RESTART_AFTER)); then status=Completed; fi' \
  '  if [ "$status" = Completed ] && [ -e "$HOGWILD_SERVICE_TEST_UPDATE_READY" ]; then printf '\''controller prepare-update\n'\'' >> "$HOGWILD_SERVICE_TEST_CALLS"; rm -f "$HOGWILD_SERVICE_TEST_UPDATE_READY" "$HOGWILD_SERVICE_TEST_UPDATE_PENDING"; fi' \
  '  tasks=$HOGWILD_SERVICE_TEST_TASKS' \
  '  if [[ "${HOGWILD_SERVICE_TEST_TASK_CHANGE:-}" == replace ]] && ((polls >= 2)); then tasks=$(jq '\''.[0].id="task-new" | .[0].pullRequestNumber=288'\'' <<< "$tasks"); fi' \
  '  if [[ "${HOGWILD_SERVICE_TEST_TASK_CHANGE:-}" == reorder ]] && ((polls % 2 == 0)); then tasks=$(jq '\''reverse'\'' <<< "$tasks"); fi' \
  '  printf '\''{"desktop":{"connected":true,"current":true,"seenAt":%s},"agentControl":{"_tag":"Running"},"serviceUpdate":{"_tag":"Current","deployedCommit":"%s"},"hostCapacity":{"localActive":2,"desktopActive":1},"tasks":%s,"restartRequest":{"_tag":"%s","id":"restart-1","source":"helper","requestedAt":"2026-08-29T01:00:00.000Z"}}\n'\'' "$polls" "$HOGWILD_SERVICE_TEST_RUNNING_SHA" "$tasks" "$status"' \
  'fi' \
  > "$test_root/bin/curl"
printf '%s\n' '#!/usr/bin/env bash' \
  'if [ -n "${HOGWILD_SERVICE_TEST_SLEEP_SECONDS:-}" ]; then /usr/bin/sleep "$HOGWILD_SERVICE_TEST_SLEEP_SECONDS"; fi' \
  'exit 0' > "$test_root/bin/sleep"
cat > "$test_root/bin/systemctl" <<'FAKE_SYSTEMCTL'
#!/usr/bin/env bash
printf 'systemctl %s\n' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"
if [[ "$*" == *list-unit-files* ]]; then
  printf '%s.service enabled enabled\n' "$HARLAN_GITHUB_AGENT_DESKTOP_UNIT"
fi
if [[ "$*" == *"restart $HARLAN_GITHUB_AGENT_DESKTOP_UNIT"* ]]; then
  : > "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
  printf '%s\n' 0 > "$HOGWILD_SERVICE_TEST_DESKTOP_POLLS"
fi
if [[ "$*" == *is-active* && "${HOGWILD_SERVICE_TEST_DESKTOP_MODE:-}" == inactive ]]; then exit 3; fi
if [[ "$*" == *is-active*indicator.service* && "${HOGWILD_SERVICE_TEST_INDICATOR_UNITS_INACTIVE:-}" == 1 ]]; then exit 3; fi
FAKE_SYSTEMCTL
cat > "$test_root/bin/service-fixture.sh" <<'FAKE_SERVICE'
#!/usr/bin/env bash
printf 'service %s\n' "$*" >> "$HOGWILD_SERVICE_TEST_CALLS"
if [ -n "${HOGWILD_SERVICE_TEST_DESKTOP_GATE:-}" ]; then
  : > "$HOGWILD_SERVICE_TEST_DESKTOP_ENTERED"
  read -r release < "$HOGWILD_SERVICE_TEST_DESKTOP_GATE"
fi
FAKE_SERVICE
chmod +x "$test_root/bin/systemctl" "$test_root/bin/service-fixture.sh"
chmod +x "$test_root/bin/ssh" "$test_root/bin/scp" "$test_root/bin/rsync" "$test_root/bin/curl" "$test_root/bin/sleep"
# The Update gate runs in Node, which the narrowed PATH below may not reach.
ln -s "$(node --print process.execPath)" "$test_root/bin/node"

PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update > "$test_root/update.log"
grep -Fx "Desktop client: $(git -C "$test_home/sites/example" log --oneline -1)" "$test_root/update.log" >/dev/null

claude_copy_line=$(grep -n '^scp .*CLAUDE.md hogwild:/home/harlan/.claude/CLAUDE.md.next\.[0-9.]*$' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
codex_copy_line=$(grep -n '^scp .*AGENTS.md hogwild:/home/harlan/.codex/AGENTS.md.next\.[0-9.]*$' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
install_line=$(grep -nE "mv '/home/harlan/.codex/AGENTS.md.next\.[0-9.]+' '/home/harlan/.codex/AGENTS.md'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
limits_copy_line=$(grep -n '^scp .*hogwild-service.conf .*hogwild:/home/harlan/.config/systemd/user/harlan-github-agent.service.d/hogwild.conf.next\.[0-9.]*$' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
limits_install_line=$(grep -nE "mv '/home/harlan/.config/systemd/user/harlan-github-agent.service.d/hogwild.conf.next\.[0-9.]+' '/home/harlan/.config/systemd/user/harlan-github-agent.service.d/hogwild.conf'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
env_tool_install_line=$(grep -nE "mv '/home/harlan/.local/bin/harlan-repository-env.next\.[0-9.]+' '/home/harlan/.local/bin/harlan-repository-env'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
env_manifest_install_line=$(grep -nE "mv '/home/harlan/.config/harlan-agent-kit/repository-env-files.next\.[0-9.]+' '/home/harlan/.config/harlan-agent-kit/repository-env-files'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
worktrunk_install_line=$(grep -nE "mv '/home/harlan/.config/worktrunk/config.toml.next\.[0-9.]+' '/home/harlan/.config/worktrunk/config.toml'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
env_copy_line=$(grep -n '^rsync ' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
env_install_line=$(grep -nF "install-staged '/home/harlan/.cache/harlan-repository-env.fixture'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
resolve_line=$(grep -nF "bash -s -- 'resolve-update' 'origin/main'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
compare_line=$(grep -nF "bash -s -- 'changed-paths' '$HOGWILD_SERVICE_TEST_RUNNING_SHA..$HOGWILD_SERVICE_TEST_DEPLOYED_SHA'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
prepare_line=$(grep -n '^controller prepare-update$' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
restart_line=$(grep -n 'api/service/update$' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)

# An empty capture reads as 0 inside (( )), so a pattern that matched nothing
# would still satisfy the ordering below. Refuse that before comparing.
for step in claude_copy_line codex_copy_line install_line limits_copy_line limits_install_line \
  env_tool_install_line env_manifest_install_line worktrunk_install_line env_copy_line \
  env_install_line resolve_line compare_line prepare_line restart_line; do
  if [ -z "${!step}" ]; then
    printf '%s\n' "Hogwild update never logged the step this test orders: $step." >&2
    exit 1
  fi
done
if ! ((resolve_line < compare_line && compare_line < restart_line && restart_line < claude_copy_line && claude_copy_line < codex_copy_line && codex_copy_line < install_line && install_line < limits_copy_line && limits_copy_line < limits_install_line && limits_install_line < env_tool_install_line && env_tool_install_line < env_manifest_install_line && env_manifest_install_line < worktrunk_install_line && worktrunk_install_line < env_copy_line && env_copy_line < env_install_line && env_install_line < prepare_line)); then
  printf '%s\n' 'Hogwild prepared the checkout before its durable Update request.' >&2
  exit 1
fi
if grep -F "bash -s -- 'prepare-update'" "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The helper prepared Hogwild outside the durable Update.' >&2
  exit 1
fi
if grep -F 'tools.lock' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The update replaced Agent tools before the durable drain.' >&2
  exit 1
fi
if grep -E '/api/agents/(pause|resume)' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Hogwild update changed manual Pause.' >&2
  exit 1
fi
if grep -F "bash -s -- 'restart'" "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Hogwild update used a client-owned restart.' >&2
  exit 1
fi

if ! grep -q "sites/SITES.md" "$HOGWILD_SERVICE_TEST_CALLS"; then
  printf '%s\n' 'The site inventory never reached Hogwild.' >&2
  exit 1
fi

# The desktop client moves with Hogwild, and its unit moves with the client, or
# the new code runs in the old environment.
if ! grep -q "^service prepare-update" "$HOGWILD_SERVICE_TEST_CALLS" \
  || ! grep -q "^systemctl --user restart" "$HOGWILD_SERVICE_TEST_CALLS"; then
  printf '%s\n' 'The deploy did not update the desktop client.' >&2
  exit 1
fi
# A merge landing mid-deploy moves origin/main, so the desktop takes the commit
# Hogwild reported rather than resolving the name a second time.
if ! grep -qx "service prepare-update $HOGWILD_SERVICE_TEST_DEPLOYED_SHA" "$HOGWILD_SERVICE_TEST_CALLS"; then
  printf '%s\n' 'The desktop client did not move to the commit Hogwild deployed.' >&2
  grep '^service prepare-update' "$HOGWILD_SERVICE_TEST_CALLS" >&2
  exit 1
fi
if [ ! -f "$XDG_CONFIG_HOME/systemd/user/$HARLAN_GITHUB_AGENT_DESKTOP_UNIT.service" ]; then
  printf '%s\n' 'The deploy did not install the desktop unit.' >&2
  exit 1
fi
for indicator_name in harlan-github-agent-indicator harlan-github-runner-indicator; do
  if [ "$(readlink "$HARLAN_GITHUB_AGENT_BIN_DIR/$indicator_name")" != "$HARLAN_GITHUB_AGENT_INDICATORS_DIR/$HOGWILD_SERVICE_TEST_DEPLOYED_SHA/bin/$indicator_name" ]; then
    printf '%s\n' "The deploy did not update $indicator_name to $HOGWILD_SERVICE_TEST_DEPLOYED_SHA." >&2
    exit 1
  fi
  if ! grep -qx "systemctl --user restart $indicator_name.service" "$HOGWILD_SERVICE_TEST_CALLS"; then
    printf '%s\n' "The deploy did not restart active $indicator_name.service." >&2
    exit 1
  fi
done
if ! grep -Fx 'Paired files changed: scripts/desktop-agent.service' "$test_root/update.log" >/dev/null; then
  printf '%s\n' 'The deploy did not name the paired file that let it run.' >&2
  exit 1
fi

# The nightly Update ships controller code. On 2026-11-24 eight helper Updates
# changed no paired file, and each drained new Tasks for minutes.
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
: > "$HOGWILD_SERVICE_TEST_CALLS"
if HOGWILD_SERVICE_TEST_CHANGED_PATHS=packages/harlan-github-agent/src/service.ts PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" update > "$test_root/unpaired.log" 2>&1; then
  printf '%s\n' 'Hogwild update shipped a range that changes no paired file.' >&2
  exit 1
fi
if ! grep -F 'the nightly Update ships this commit' "$test_root/unpaired.log" >/dev/null \
  || ! grep -F -- "--reason 'WHY'" "$test_root/unpaired.log" >/dev/null; then
  printf '%s\n' 'Hogwild refused an unpaired update, but did not name the nightly Update and the override.' >&2
  cat "$test_root/unpaired.log" >&2
  exit 1
fi
if grep -E 'api/service/update$|^(scp|rsync) ' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Hogwild update filed an Update or copied files before it refused.' >&2
  exit 1
fi

# The override ships the same range and prints why, so the reason is on record.
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
: > "$HOGWILD_SERVICE_TEST_CALLS"
HOGWILD_SERVICE_TEST_CHANGED_PATHS=packages/harlan-github-agent/src/service.ts PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" update --reason 'Harlan asked' origin/main > "$test_root/override.log"
if ! grep -Fx 'Update override: Harlan asked' "$test_root/override.log" >/dev/null; then
  printf '%s\n' 'The override Update did not print its reason.' >&2
  exit 1
fi
if ! grep -F "bash -s -- 'resolve-update' 'origin/main'" "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null \
  || ! grep -E 'api/service/update$' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The override Update did not file the Update for its ref.' >&2
  exit 1
fi

: > "$HOGWILD_SERVICE_TEST_CALLS"
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" sync-env >/dev/null
if ! grep -q '^rsync ' "$HOGWILD_SERVICE_TEST_CALLS" \
  || ! grep -q 'install-staged' "$HOGWILD_SERVICE_TEST_CALLS"; then
  printf '%s\n' 'Manual repository environment sync did not install the files.' >&2
  exit 1
fi
if grep '^rsync ' "$HOGWILD_SERVICE_TEST_CALLS" | grep -qF " $test_home/ "; then
  printf '%s\n' 'Repository environment sync sent the desktop files without Hogwild overrides.' >&2
  exit 1
fi
if grep -E "^controller prepare-update|api/service/restart" "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Manual repository environment sync changed the service.' >&2
  exit 1
fi

: > "$HOGWILD_SERVICE_TEST_CALLS"
export HOGWILD_SERVICE_TEST_ENV_STAGE=/tmp/unsafe
if PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" sync-env >/dev/null 2>&1; then
  printf '%s\n' 'Repository environment sync accepted an unsafe Hogwild stage.' >&2
  exit 1
fi
if grep -q '^rsync ' "$HOGWILD_SERVICE_TEST_CALLS"; then
  printf '%s\n' 'Repository environment sync copied files to an unsafe Hogwild stage.' >&2
  exit 1
fi
export HOGWILD_SERVICE_TEST_ENV_STAGE=/home/harlan/.cache/harlan-repository-env.fixture

: > "$HOGWILD_SERVICE_TEST_CALLS"
export HOGWILD_SERVICE_TEST_CODEX_HASH='different'
if PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update >/dev/null 2>&1; then
  printf '%s\n' 'Hogwild update accepted a context hash mismatch.' >&2
  exit 1
fi
if grep -E "prepare-update|api/service/restart" "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Hogwild updated or restarted after a context hash mismatch.' >&2
  exit 1
fi
if ! grep -F 'Failed' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The helper did not release its failed Update preparation.' >&2
  exit 1
fi

: > "$HOGWILD_SERVICE_TEST_CALLS"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_CODEX_HASH="$expected_codex_hash"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=61
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" restart >/dev/null
if [ "$(cat "$HOGWILD_SERVICE_TEST_STATE_POLLS")" -lt 61 ]; then
  printf '%s\n' 'Hogwild stopped observing before the Restart request completed.' >&2
  exit 1
fi
if grep -E '/api/agents/(pause|resume)' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'Hogwild restart changed manual Pause.' >&2
  exit 1
fi

: > "$HOGWILD_SERVICE_TEST_CALLS"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
printf '%s\n' 'Running' > "$HOGWILD_SERVICE_TEST_LEGACY_STATE"
export HOGWILD_SERVICE_TEST_LEGACY=true
export HOGWILD_SERVICE_TEST_LEGACY_SAFE_AFTER=3
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" restart >/dev/null
legacy_pause_line=$(grep -n '/api/agents/pause' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
legacy_restart_line=$(grep -nF "bash -s -- 'restart'" "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
legacy_resume_line=$(grep -n '/api/agents/resume' "$HOGWILD_SERVICE_TEST_CALLS" | cut -d: -f1)
if ! ((legacy_pause_line < legacy_restart_line && legacy_restart_line < legacy_resume_line)); then
  printf '%s\n' 'The compatibility restart did not drain, restart, and restore Agent control.' >&2
  exit 1
fi
if [ "$(cat "$HOGWILD_SERVICE_TEST_LEGACY_STATE")" != Running ]; then
  printf '%s\n' 'The compatibility restart did not restore Running Agent control.' >&2
  exit 1
fi
if grep -F '/api/service/restart' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The compatibility restart called an unavailable endpoint.' >&2
  exit 1
fi

: > "$HOGWILD_SERVICE_TEST_CALLS"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
printf '%s\n' 'Paused' > "$HOGWILD_SERVICE_TEST_LEGACY_STATE"
export HOGWILD_SERVICE_TEST_LEGACY_SAFE_AFTER=1
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" restart >/dev/null
if grep -E '/api/agents/(pause|resume)' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
  printf '%s\n' 'The compatibility restart changed an existing manual Pause.' >&2
  exit 1
fi
if [ "$(cat "$HOGWILD_SERVICE_TEST_LEGACY_STATE")" != Paused ]; then
  printf '%s\n' 'The compatibility restart did not preserve manual Pause.' >&2
  exit 1
fi
# Every test below runs against a current controller. Leaving this true made
# each later test silently run against a legacy one, which reports no Restart
# request at all, so a test about restarts could not fail.
export HOGWILD_SERVICE_TEST_LEGACY=false

# A sync_verified_file run that dies between staging and activation must not
# strand its staged file on Hogwild. The fake ssh dies on the verification
# call, so set -e ends the run with no explicit cleanup branch reached.
: > "$HOGWILD_SERVICE_TEST_CALLS"
export HOGWILD_SERVICE_TEST_SSH_DIE=1
if PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" sync-worktrunk >/dev/null 2>&1; then
  printf '%s\n' 'Hogwild worktrunk sync reported success on a dying verification ssh.' >&2
  exit 1
fi
unset HOGWILD_SERVICE_TEST_SSH_DIE
stranded_stage=$(grep -oE 'hogwild:/home/harlan/\.config/worktrunk/config\.toml\.next[^ ]*' "$HOGWILD_SERVICE_TEST_CALLS" | tail -n 1 || true)
if [ -z "$stranded_stage" ]; then
  printf '%s\n' 'The stranded-stage test never staged the Worktrunk configuration.' >&2
  exit 1
fi
reclaim_call=$(grep -F 'rm -f' "$HOGWILD_SERVICE_TEST_CALLS" | tail -n 1 || true)
if [ -z "$reclaim_call" ]; then
  printf '%s\n' 'A sync_verified_file run that died after staging left no cleanup behind.' >&2
  exit 1
fi
if [ "$reclaim_call" != "$(tail -n 1 "$HOGWILD_SERVICE_TEST_CALLS")" ]; then
  printf '%s\n' 'The interrupted update recorded a call after its cleanup.' >&2
  exit 1
fi
if ! printf '%s' "$reclaim_call" | grep -F "'${stranded_stage#hogwild:}'" >/dev/null; then
  printf '%s\n' "An interrupted update left ${stranded_stage#hogwild:} on Hogwild." >&2
  exit 1
fi

# Two deploys must never overlap while an earlier one is still draining. Every
# deploy files a Restart request and then waits, often for many minutes, for the
# last Agent to finish. A second deploy started in that window moves the service
# checkout under a pending restart and files a second request. On 2026-09-16 two
# Claude Code sessions in this repository did exactly that. The rule used to be a
# line in a memory file that every session had to remember.
for pending in Requested Restarting; do
  rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED"
  printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
  : > "$HOGWILD_SERVICE_TEST_CALLS"
  refused_log="$test_root/refused-$pending.log"
  if HOGWILD_SERVICE_TEST_PRIOR_RESTART="$pending" PATH="$test_root/bin:/usr/bin:/bin" \
    bash "$script_dir/hogwild-service.sh" update >"$refused_log" 2>&1; then
    printf '%s\n' "Hogwild update started while a Restart request was $pending." >&2
    exit 1
  fi
  if ! grep -F 'Restart request' "$refused_log" >/dev/null; then
    printf '%s\n' "Hogwild refused an update while $pending, but did not say why." >&2
    exit 1
  fi
  if grep -E '^(scp|rsync) ' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
    printf '%s\n' "Hogwild update copied files before refusing a $pending restart." >&2
    exit 1
  fi
  if grep -F 'api/service/restart' "$HOGWILD_SERVICE_TEST_CALLS" >/dev/null; then
    printf '%s\n' "Hogwild update filed a second Restart request over a $pending one." >&2
    exit 1
  fi
done

# The retired override cannot bypass an owned Restart request.
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
: > "$HOGWILD_SERVICE_TEST_CALLS"
if HOGWILD_SERVICE_TEST_PRIOR_RESTART=Restarting HOGWILD_DEPLOY_DESPITE_PENDING_RESTART=1 \
  PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update >/dev/null 2>&1; then
  printf '%s\n' 'The retired override bypassed durable Update ownership.' >&2
  exit 1
fi

# Hold the desktop after Hogwild reports Completed. A second update must fail
# before it reaches a network or checkout boundary.
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED"
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=1
export HOGWILD_SERVICE_TEST_DESKTOP_GATE="$test_root/desktop-gate"
export HOGWILD_SERVICE_TEST_DESKTOP_ENTERED="$test_root/desktop-entered"
mkfifo "$HOGWILD_SERVICE_TEST_DESKTOP_GATE"
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update > "$test_root/first-update.log" 2>&1 &
first_update=$!
for attempt in $(seq 1 1000); do
  [ -e "$HOGWILD_SERVICE_TEST_DESKTOP_ENTERED" ] && break
  if ! kill -0 "$first_update" 2>/dev/null; then
    wait "$first_update"
    printf '%s\n' 'The first update did not reach desktop preparation.' >&2
    exit 1
  fi
  /usr/bin/sleep 0.01
done
if [ ! -e "$HOGWILD_SERVICE_TEST_DESKTOP_ENTERED" ]; then
  kill "$first_update"
  wait "$first_update" || true
  printf '%s\n' 'The first update did not reach its desktop gate.' >&2
  exit 1
fi
regression_failures=0
for command in update restart; do
  second_status=0
  HOGWILD_SERVICE_TEST_DESKTOP_GATE='' HOGWILD_SERVICE_TEST_CALLS="$test_root/second-$command-calls" \
    PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" "$command" > "$test_root/second-$command.log" 2>&1 || second_status=$?
  if [ "$second_status" = 0 ] || [ -s "$test_root/second-$command-calls" ]; then
    printf '%s\n' "A second $command reached the Service while the desktop still updated." >&2
    regression_failures=$((regression_failures + 1))
  fi
  if ! grep -F 'Another Hogwild update or restart is running.' "$test_root/second-$command.log" >/dev/null; then
    printf '%s\n' "The second $command did not explain its lock refusal." >&2
    regression_failures=$((regression_failures + 1))
  fi
done
printf '%s\n' 'finish' > "$HOGWILD_SERVICE_TEST_DESKTOP_GATE"
wait "$first_update"
unset HOGWILD_SERVICE_TEST_DESKTOP_GATE HOGWILD_SERVICE_TEST_DESKTOP_ENTERED
# Process exit must release the lock for the next update.
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update >/dev/null

printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=3
PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" restart > "$test_root/progress.log"
if ! grep -E '2 active Tasks.*3 occupied Agent slots.*Elapsed: [0-9]+s' "$test_root/progress.log" >/dev/null; then
  printf '%s\n' 'Restart did not report active work and elapsed time.' >&2
  regression_failures=$((regression_failures + 1))
fi
if [ "$(grep -c 'Waiting for Restart' "$test_root/progress.log")" != 1 ]; then
  printf '%s\n' 'Restart repeated unchanged progress on every poll.' >&2
  regression_failures=$((regression_failures + 1))
fi
if ! grep -F 'Task task-review: fixture/site pull request #287, Running, Editing files' "$test_root/progress.log" >/dev/null ||
  ! grep -F 'Task task-issue: fixture/package issue #91, Publishing' "$test_root/progress.log" >/dev/null; then
  printf '%s\n' 'Restart did not identify the Tasks holding the drain.' >&2
  regression_failures=$((regression_failures + 1))
fi
if grep -E 'task-queued|task-done' "$test_root/progress.log" >/dev/null; then
  printf '%s\n' 'Restart listed Tasks that do not hold the drain.' >&2
  regression_failures=$((regression_failures + 1))
fi

printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
HOGWILD_SERVICE_TEST_TASK_CHANGE=replace PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" restart > "$test_root/changed-task.log"
if ! grep -F 'Task task-new: fixture/site pull request #288' "$test_root/changed-task.log" >/dev/null; then
  printf '%s\n' 'Restart hid a changed Task when counts stayed equal.' >&2
  regression_failures=$((regression_failures + 1))
fi

printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
HOGWILD_SERVICE_TEST_TASK_CHANGE=reorder PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" restart > "$test_root/reordered-tasks.log"
if [ "$(grep -c 'Waiting for Restart' "$test_root/reordered-tasks.log")" != 1 ]; then
  printf '%s\n' 'Restart repeated progress when only Task order changed.' >&2
  regression_failures=$((regression_failures + 1))
fi

printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
HOGWILD_SERVICE_TEST_TASKS=$(jq '.[0].progress.label="Editing\nfiles"' <<< "$HOGWILD_SERVICE_TEST_TASKS") \
  PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" restart > "$test_root/task-label.log"
if ! grep -F 'Task task-review: fixture/site pull request #287, Running, Editing files' "$test_root/task-label.log" >/dev/null; then
  printf '%s\n' 'Restart did not keep the Task progress label on one line.' >&2
  regression_failures=$((regression_failures + 1))
fi

# Keep counts unchanged for over 30 seconds to exercise the real heartbeat.
printf '%s\n' '0' > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=8
HOGWILD_SERVICE_TEST_SLEEP_SECONDS=6 PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" restart > "$test_root/heartbeat.log"
if [ "$(grep -c 'Waiting for Restart' "$test_root/heartbeat.log")" -lt 2 ]; then
  printf '%s\n' 'Restart did not send a heartbeat during an unchanged drain.' >&2
  regression_failures=$((regression_failures + 1))
fi

[ "$regression_failures" = 0 ] || exit 1

# A successful unit restart must not hide a disconnected, old, or incompatible client.
export HOGWILD_SERVICE_TEST_RESTART_AFTER=1
for mode in disconnected incompatible stale missing malformed invalid-time unavailable inactive; do
  rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
  printf '%s\n' 0 > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
  if HOGWILD_SERVICE_TEST_DESKTOP_MODE="$mode" PATH="$test_root/bin:/usr/bin:/bin" \
    bash "$script_dir/hogwild-service.sh" update > "$test_root/desktop-$mode.log" 2>&1; then
    printf '%s\n' "Update reported success with a $mode desktop client." >&2
    exit 1
  fi
  case "$mode" in
    disconnected) reason='The desktop is disconnected.' ;;
    incompatible) reason='The desktop protocol does not match the Service.' ;;
    stale) reason='The desktop sent no fresh report.' ;;
    unavailable) reason='The Service did not answer.' ;;
    inactive) reason='Desktop client stopped after restart.' ;;
    *) reason='The Service returned no valid desktop report time.' ;;
  esac
  if ! grep -F "$reason" "$test_root/desktop-$mode.log" >/dev/null; then
    printf '%s\n' "Update did not explain the $mode desktop failure." >&2
    exit 1
  fi
done
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
printf '%s\n' 0 > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
HOGWILD_SERVICE_TEST_DESKTOP_MODE=ready PATH="$test_root/bin:/usr/bin:/bin" bash "$script_dir/hogwild-service.sh" update > "$test_root/desktop-ready.log"
if [ "$(cat "$HOGWILD_SERVICE_TEST_DESKTOP_POLLS")" -lt 3 ] \
  || ! grep -F 'Desktop client connected with the current protocol.' "$test_root/desktop-ready.log" >/dev/null; then
  printf '%s\n' 'Update did not wait for a fresh desktop report.' >&2
  exit 1
fi
printf '%s\n' 'Desktop connection tests passed'

# A reply cut off while Hogwild restarts is not an answer. The helper waits
# for the next one; it used to exit before updating the desktop client.
rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
printf '%s\n' 0 > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=3
if ! HOGWILD_SERVICE_TEST_TRUNCATED_POLL=2 HOGWILD_SERVICE_TEST_DESKTOP_MODE=ready PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" update > "$test_root/truncated.log" 2>&1; then
  printf '%s\n' 'Update stopped on a truncated Service reply.' >&2
  cat "$test_root/truncated.log" >&2
  exit 1
fi
if [ ! -e "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED" ]; then
  printf '%s\n' 'Update skipped the desktop client after a truncated Service reply.' >&2
  exit 1
fi
printf '%s\n' 'Truncated reply tests passed'

# Cinnamon autostart fallback: when systemd user indicator units are inactive,
# reload any running desktop indicator process while preserving its session env,
# and stay a no-op for indicators that are not running.
indicator_env_record="$test_root/reloaded-indicator-env.json"
indicator_pid_file="$test_root/reloaded-indicator.pid"
cat > "$test_home/sites/example/packages/harlan-github-agent/bin/harlan-github-agent-indicator" <<EOF
#!/usr/bin/python3
import json, os, signal, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
with open(${indicator_pid_file@Q}, 'w') as fh:
    fh.write(str(os.getpid()))
with open(${indicator_env_record@Q}, 'w') as fh:
    json.dump({
        'pid': os.getpid(),
        'sid': os.getsid(0),
        'DISPLAY': os.environ.get('DISPLAY'),
        'DBUS_SESSION_BUS_ADDRESS': os.environ.get('DBUS_SESSION_BUS_ADDRESS'),
        'XDG_RUNTIME_DIR': os.environ.get('XDG_RUNTIME_DIR'),
        'XAUTHORITY': os.environ.get('XAUTHORITY'),
        'HARLAN_GITHUB_RUNNER_HOSTS': os.environ.get('HARLAN_GITHUB_RUNNER_HOSTS'),
    }, fh)
while True:
    time.sleep(0.2)
EOF
chmod +x "$test_home/sites/example/packages/harlan-github-agent/bin/harlan-github-agent-indicator"
cp "$test_home/sites/example/packages/harlan-github-agent/bin/harlan-github-agent-indicator" "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-agent-indicator"
chmod +x "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-agent-indicator"

env -i PATH="/usr/bin:/bin" \
  DISPLAY=":99" \
  DBUS_SESSION_BUS_ADDRESS="unix:path=$test_root/dbus" \
  XDG_RUNTIME_DIR="$test_root/runtime" \
  XAUTHORITY="$test_root/xauth" \
  HARLAN_GITHUB_RUNNER_HOSTS="Hogwild=ssh://hogwild|system:hogwild-github-runner.service,Desktop=unix:///var/run/docker.sock" \
  "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-agent-indicator" &
old_indicator_pid=$!
for _ in $(seq 1 50); do
  [ -s "$indicator_env_record" ] && break
  /usr/bin/sleep 0.05
done
rm -f "$indicator_env_record" "$indicator_pid_file"

# An unrelated process that only passes the indicator path as an argument (e.g. a viewer)
# must not be terminated during reload.
/bin/sh -c 'sleep 30' _ "$HARLAN_GITHUB_AGENT_BIN_DIR/harlan-github-agent-indicator" &
unrelated_pid=$!

rm -f "$HOGWILD_SERVICE_TEST_RESTART_FILED" "$HOGWILD_SERVICE_TEST_DESKTOP_RESTARTED"
printf '%s\n' 0 > "$HOGWILD_SERVICE_TEST_STATE_POLLS"
export HOGWILD_SERVICE_TEST_RESTART_AFTER=1
HOGWILD_SERVICE_TEST_INDICATOR_UNITS_INACTIVE=1 HOGWILD_SERVICE_TEST_DESKTOP_MODE=ready \
  env -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XDG_RUNTIME_DIR -u XAUTHORITY -u HARLAN_GITHUB_RUNNER_HOSTS \
  PATH="$test_root/bin:/usr/bin:/bin" \
  bash "$script_dir/hogwild-service.sh" update > "$test_root/autostart-reload.log" 2>&1

for _ in $(seq 1 50); do
  [ -s "$indicator_env_record" ] && break
  /usr/bin/sleep 0.05
done
wait "$old_indicator_pid" 2>/dev/null || true

new_indicator_pid=$(cat "$indicator_pid_file" 2>/dev/null || true)
cleanup_reloaded_indicator() {
  if [ -n "${new_indicator_pid:-}" ]; then
    kill "$new_indicator_pid" 2>/dev/null || true
  fi
  if [ -n "${unrelated_pid:-}" ]; then
    kill "$unrelated_pid" 2>/dev/null || true
  fi
}
trap 'cleanup_reloaded_indicator; rm -rf "$test_root"' EXIT

if ! kill -0 "$unrelated_pid" 2>/dev/null; then
  printf '%s\n' 'Autostart fallback terminated an unrelated process mentioning the indicator path.' >&2
  exit 1
fi

if [ -z "$new_indicator_pid" ] || [ "$new_indicator_pid" = "$old_indicator_pid" ]; then
  printf '%s\n' 'Autostart fallback did not respawn the running indicator with a new PID.' >&2
  cat "$test_root/autostart-reload.log" >&2
  exit 1
fi
if ! grep -F "Reloaded desktop indicator process: harlan-github-agent-indicator (pid $old_indicator_pid -> $new_indicator_pid)" "$test_root/autostart-reload.log" >/dev/null; then
  printf '%s\n' 'Autostart fallback did not log the reloaded indicator PID transition.' >&2
  cat "$test_root/autostart-reload.log" >&2
  exit 1
fi
if grep -F "Reloaded desktop indicator process: harlan-github-runner-indicator" "$test_root/autostart-reload.log" >/dev/null; then
  printf '%s\n' 'Autostart fallback spawned an indicator that was not running.' >&2
  exit 1
fi
python3 - "$indicator_env_record" "$test_root" <<'PY'
import json, sys
record = json.load(open(sys.argv[1]))
root = sys.argv[2]
assert record['DISPLAY'] == ':99', record
assert record['DBUS_SESSION_BUS_ADDRESS'] == f'unix:path={root}/dbus', record
assert record['XDG_RUNTIME_DIR'] == f'{root}/runtime', record
assert record['XAUTHORITY'] == f'{root}/xauth', record
assert record['HARLAN_GITHUB_RUNNER_HOSTS'] == 'Hogwild=ssh://hogwild|system:hogwild-github-runner.service,Desktop=unix:///var/run/docker.sock', record
assert record['sid'] == record['pid'], record
PY
cleanup_reloaded_indicator
printf '%s\n' 'Autostart indicator reload tests passed'
printf '%s\n' 'Hogwild service tests passed'
