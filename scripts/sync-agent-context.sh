#!/usr/bin/env bash

set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$script_dir/.." && pwd)
shared_context="$repo_root/agent-context/context.md"
shared_partial="$repo_root/agent-context/shared.md"
worker_context="$repo_root/agent-context/worker.md"
template_claude="$repo_root/agent-context/CLAUDE.md"
template_codex="$repo_root/agent-context/AGENTS.md"
template_gemini="$repo_root/agent-context/GEMINI.md"
commit_hook="$repo_root/agent-context/git-hooks/commit-msg"
plugin_hooks_dir="$repo_root/harlan-agent-kit/hooks"
plugin_manifest="$repo_root/harlan-agent-kit/.claude-plugin/plugin.json"
opencode_plugin="$repo_root/harlan-agent-kit/plugins/opencode/harlan-hooks.ts"
antigravity_plugin_dir="$repo_root/harlan-agent-kit/plugins/antigravity"
codex_hooks_source="$repo_root/harlan-agent-kit/hooks/codex.json"
skilld_manifest="$repo_root/.skills/skilld.json"
# The manifest registers every hook, so the list below is derived, never typed.
if [ ! -f "$script_dir/agent-context-hooks.sh" ]; then
  printf '%s\n' "The hook list library is missing: $script_dir/agent-context-hooks.sh" >&2
  exit 1
fi
source "$script_dir/agent-context-hooks.sh"
installed_hook_files=()
# The stable paths the opencode plugin resolves the hooks and the manifest from.
hooks_install_suffix='.local/share/harlan-agent-kit/hooks'
manifest_install_suffix='.local/share/harlan-agent-kit/.claude-plugin/plugin.json'
worker_context_install_suffix='.local/share/harlan-agent-kit/worker.md'
plugin_install_suffix='.config/opencode/plugins/harlan-hooks.ts'
antigravity_install_suffix='.gemini/config/plugins/harlan-agent-kit'
antigravity_skills_suffix='.gemini/config/skills.json'
github_wrapper="$script_dir/github-public.sh"
github_install_suffix='.local/share/harlan-agent-kit/github-bin/gh'
github_worker_cli_suffix='.local/share/harlan-agent-kit/github-bin/agent-gh'
github_cli_suffix='.local/bin/agent-gh'
gh_shim="$script_dir/agent-shims/gh"
gh_shim_suffix='.local/bin/gh'
himalaya_shim="$script_dir/agent-shims/himalaya"
himalaya_shim_suffix='.local/bin/himalaya'
shim_real_dir_suffix='.local/share/harlan-agent-kit/shim-real'
tools_sync="$script_dir/agent-tools.ts"
tools_sync_suffix='.local/share/harlan-agent-kit/agent-tools.ts'
plugins_sync="$script_dir/agent-plugins.ts"
plugins_sync_suffix='.local/share/harlan-agent-kit/agent-plugins.ts'
# dev-browser 0.2 ships idle cleanup disabled, so each task browser lives until
# the daemon dies. The leak used every inotify instance on the desktop.
# The daemon reads this file on each request, so no restart is needed.
dev_browser_config="$script_dir/dev-browser-config.json"
dev_browser_config_suffix='.dev-browser/config.json'
# Plugins read one fixed checkout on every host. A run from a worktree or the service clone
# must not move them, because wt removes worktrees and the service clone moves on deploy.
plugin_checkout="${HARLAN_AGENT_PLUGIN_CHECKOUT:-$HOME/pkg/harlan-agent-kit}"
check_runner="$script_dir/agent-check.ts"
check_install_suffix='.local/share/harlan-agent-kit/github-bin/agent-check.ts'
check_cli_suffix='.local/bin/agent-check.ts'
shared_check="$repo_root/bin/check"
shared_check_install_suffix='.local/share/harlan-agent-kit/github-bin/check'
shared_check_cli_suffix='.local/bin/check'
agent_cli="$script_dir/agent-cli.ts"
agent_cli_plan="$script_dir/agent-cli-plan.ts"
hogwild_scripts="$repo_root/harlan-agent-kit/skills/hogwild/scripts"
# The site inventory the sentry-checkin skill reads first. The desktop owns it;
# a worker on Hogwild starts without one and every routine run reports that.
sites_inventory="${HARLAN_AGENT_CONTEXT_SITES_FILE:-$HOME/sites/SITES.md}"
sites_install_suffix='sites/SITES.md'
target_home="${HARLAN_AGENT_CONTEXT_HOME:-$HOME}"
hogwild_host="${HARLAN_AGENT_CONTEXT_HOGWILD_HOST:-hogwild}"
hogwild_home="${HARLAN_AGENT_CONTEXT_HOGWILD_HOME:-/home/harlan}"
hogwild_checkout="${HARLAN_AGENT_CONTEXT_HOGWILD_CHECKOUT:-$hogwild_home/pkg/harlan-agent-kit}"
# Every file reaches Hogwild the same way: stage it, check its digest, then move
# it into place, so nothing unchecked is ever installed. That only holds while
# no other run can touch the staged file. The service updates itself on merge
# and a person can deploy by hand in the same minute, so each run stages under
# its own name. A shared name let one run move the file another run staged.
stage_token="next.$(date +%s%N).$$.$RANDOM"
local_staging=''
# Remote paths this run staged, single-quoted and space separated. Each scp
# records its path before it runs, so the EXIT trap reclaims the file on every
# exit path, including the ones set -e takes with no cleanup branch in sight.
staged_remote=''

record_staged() {
  staged_remote="$staged_remote '$1'"
}

cleanup() {
  if [ -n "$local_staging" ] && [ -d "$local_staging" ]; then
    rm -rf "$local_staging"
  fi
  if [ -n "$staged_remote" ]; then
    ssh -o BatchMode=yes "$hogwild_host" "rm -f$staged_remote" >/dev/null 2>&1 || true
    staged_remote=''
  fi
}
trap cleanup EXIT

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

require_sources() {
  [ -f "$shared_context" ] || fail "Shared Agent instructions are missing: $shared_context"
  [ -f "$shared_partial" ] || fail "Shared Agent partial is missing: $shared_partial"
  [ -f "$worker_context" ] || fail "Worker Agent instructions are missing: $worker_context"
  [ -f "$template_claude" ] || fail "Claude template is missing: $template_claude"
  [ -f "$template_codex" ] || fail "Codex template is missing: $template_codex"
  [ -f "$template_gemini" ] || fail "Gemini template is missing: $template_gemini"
  [ -f "$commit_hook" ] || fail "The commit-msg hook is missing: $commit_hook"
  [ -f "$github_wrapper" ] || fail "The public GitHub CLI is missing: $github_wrapper"
  [ -f "$gh_shim" ] || fail "The GitHub CLI shim is missing: $gh_shim"
  [ -f "$himalaya_shim" ] || fail "The Himalaya CLI shim is missing: $himalaya_shim"
  [ -f "$tools_sync" ] || fail "The Agent tool sync is missing: $tools_sync"
  [ -f "$codex_hooks_source" ] || fail "The Codex hook file is missing: $codex_hooks_source"
  [ -f "$plugins_sync" ] || fail "The plugin sync is missing: $plugins_sync"
  [ -f "$dev_browser_config" ] || fail "The dev-browser config is missing: $dev_browser_config"
  [ -f "$check_runner" ] || fail "The check command is missing: $check_runner"
  [ -f "$shared_check" ] || fail "Check is missing: $shared_check"
  for source in "$agent_cli" "$agent_cli_plan" "$hogwild_scripts/hw.ts" "$hogwild_scripts/plan.ts"; do
    [ -f "$source" ] || fail "An Agent command source is missing: $source"
  done
  [ -f "$opencode_plugin" ] || fail "The opencode plugin is missing: $opencode_plugin"
  for source in \
    "$antigravity_plugin_dir/plugin.json" \
    "$antigravity_plugin_dir/package.json" \
    "$antigravity_plugin_dir/hooks.json" \
    "$antigravity_plugin_dir/scripts/antigravity-hook.ts"; do
    [ -f "$source" ] || fail "An Antigravity plugin source is missing: $source"
  done
  [ -f "$skilld_manifest" ] || fail "The skilld manifest is missing: $skilld_manifest"
  [ -f "$plugin_manifest" ] || fail "The plugin manifest is missing: $plugin_manifest"
  mapfile -t installed_hook_files < <(agent_context_installed_hooks "$plugin_hooks_dir" "$plugin_manifest")
  [ "${#installed_hook_files[@]}" -gt 0 ] || fail "The plugin manifest registers no hooks: $plugin_manifest"
  local hook_file
  for hook_file in "${installed_hook_files[@]}"; do
    [ -f "$plugin_hooks_dir/$hook_file" ] || fail "A plugin hook is missing: $plugin_hooks_dir/$hook_file"
  done
}

render_template() {
  local template=$1
  local output=$2
  local expected_tag=${3:-}
  if [ -n "$expected_tag" ]; then
    local tag_count
    tag_count=$(grep -Fxc "{{> $expected_tag}}" "$template" || true)
    [ "$tag_count" -eq 1 ] || fail "The template needs one {{> $expected_tag}} tag: $template"
  fi
  awk -v dir="$repo_root/agent-context" '
    function render(file, depth,    line, name, target, rc, probe) {
      if (depth > 8) {
        print "Template partial recursion limit exceeded: " file > "/dev/stderr"
        exit 1
      }
      if (file in active) {
        print "Template partial cycle detected: " file > "/dev/stderr"
        exit 1
      }
      active[file] = 1
      while ((rc = (getline line < file)) > 0) {
        if (line ~ /^\{\{>/) {
          if (line !~ /^\{\{> [A-Za-z0-9._-]+\}\}$/) {
            print "Unsupported template partial syntax: " line > "/dev/stderr"
            exit 1
          }
          name = substr(line, 5, length(line) - 6)
          if (index(name, "..") > 0) {
            print "Unsupported template partial name: " name > "/dev/stderr"
            exit 1
          }
          target = dir "/" name
          if ((getline probe < target) < 0) {
            print "Template partial is missing: " target > "/dev/stderr"
            exit 1
          }
          close(target)
          render(target, depth + 1)
          continue
        }
        print line
      }
      if (rc < 0) {
        print "Template file could not be read: " file > "/dev/stderr"
        exit 1
      }
      close(file)
      delete active[file]
    }
    BEGIN {
      render(ARGV[1], 0)
      exit 0
    }
  ' "$template" > "$output"
}

render_sources() {
  local staging=$1
  local context_tag_count
  context_tag_count=$(grep -Fxc '{{> shared.md}}' "$shared_context" || true)
  [ "$context_tag_count" -eq 1 ] || fail "The template needs one {{> shared.md}} tag: $shared_context"
  render_template "$template_claude" "$staging/CLAUDE.md" "context.md"
  render_template "$template_codex" "$staging/AGENTS.md" "context.md"
  render_template "$template_gemini" "$staging/GEMINI.md" "context.md"
  render_template "$worker_context" "$staging/worker.md" "shared.md"
}

validate_local_home() {
  [[ "$target_home" == /* ]] || fail 'The local home path must be absolute.'
}

validate_hogwild() {
  [[ "$hogwild_host" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || fail 'The Hogwild host name contains unsupported characters.'
  [[ "$hogwild_home" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail 'The Hogwild home path contains unsupported characters.'
}

preserve_real_shim_target() {
  local target=$1 backup=$2
  if [ ! -e "$target" ] && [ ! -L "$target" ]; then
    return 0
  fi
  if [ -f "$target" ] && grep -q '^# harlan-agent-kit-shim:' "$target" 2>/dev/null; then
    return 0
  fi
  mkdir -p "$(dirname "$backup")"
  if [ -L "$target" ]; then
    local resolved
    resolved=$(readlink -f "$target")
    [ -x "$resolved" ] || fail "Cannot preserve broken symlink at $target"
    ln -sfn "$resolved" "$backup"
  elif [ -f "$target" ] && [ -x "$target" ]; then
    cp -p "$target" "$backup.$stage_token"
    mv "$backup.$stage_token" "$backup"
  else
    fail "Refusing to replace non-executable file at $target"
  fi
  [ -x "$backup" ] || fail "Failed to preserve executable from $target to $backup"
}

sync_local() {
  validate_local_home
  mkdir -p "$target_home/.claude" "$target_home/.codex" "$target_home/.gemini" \
    "$target_home/$(dirname "$worker_context_install_suffix")"
  local_staging=$(mktemp -d "$target_home/.agent-context.XXXXXX")
  render_sources "$local_staging"
  chmod 644 "$local_staging/CLAUDE.md" "$local_staging/AGENTS.md" "$local_staging/GEMINI.md" "$local_staging/worker.md"
  mv "$local_staging/CLAUDE.md" "$target_home/.claude/CLAUDE.md"
  mv "$local_staging/AGENTS.md" "$target_home/.codex/AGENTS.md"
  mv "$local_staging/GEMINI.md" "$target_home/.gemini/GEMINI.md"
  mv "$local_staging/worker.md" "$target_home/$worker_context_install_suffix"
  rmdir "$local_staging"
  local_staging=''
  mkdir -p "$target_home/.config/git/hooks"
  install -m 755 "$commit_hook" "$target_home/.config/git/hooks/commit-msg"
  # A repository with its own hook manager sets core.hooksPath locally, and that
  # local value wins. This only reaches repositories that set none.
  # HOME decides which global config git writes. The check script points
  # target_home at a sandbox, and this keeps that run out of the real config.
  HOME="$target_home" git config --global core.hooksPath "$target_home/.config/git/hooks"
  # opencode loads no Claude Code plugin, so it reads the same hooks from here.
  # The manifest travels with them, because the opencode plugin reads its hook
  # list, its order, and its timeouts from the manifest at runtime.
  mkdir -p "$target_home/$hooks_install_suffix" \
    "$target_home/$(dirname "$manifest_install_suffix")" \
    "$target_home/$(dirname "$plugin_install_suffix")"
  local hook_file
  for hook_file in "${installed_hook_files[@]}"; do
    install -m 755 "$plugin_hooks_dir/$hook_file" "$target_home/$hooks_install_suffix/$hook_file"
  done
  install -m 644 "$plugin_manifest" "$target_home/$manifest_install_suffix"
  install -m 644 "$opencode_plugin" "$target_home/$plugin_install_suffix"
  # Antigravity reads global rules from ~/.gemini/GEMINI.md, plugins and skills from
  # ~/.gemini/config, plus per-instance config under ~/.t3/userdata/providers/antigravity/*/config.
  mkdir -p "$target_home/$antigravity_install_suffix/scripts"
  install -m 644 "$antigravity_plugin_dir/plugin.json" "$target_home/$antigravity_install_suffix/plugin.json"
  install -m 644 "$antigravity_plugin_dir/package.json" "$target_home/$antigravity_install_suffix/package.json"
  install -m 644 "$antigravity_plugin_dir/hooks.json" "$target_home/$antigravity_install_suffix/hooks.json"
  install -m 644 "$antigravity_plugin_dir/scripts/antigravity-hook.ts" "$target_home/$antigravity_install_suffix/scripts/antigravity-hook.ts"
  # Remove the legacy plugin rules copy so Antigravity does not inject context.md twice.
  rm -f "$target_home/$antigravity_install_suffix/rules/AGENTS.md"
  rmdir "$target_home/$antigravity_install_suffix/rules" 2>/dev/null || true
  agent_context_render_antigravity_skills "$skilld_manifest" "$plugin_checkout" "$target_home" "$target_home/$antigravity_skills_suffix.next"
  chmod 644 "$target_home/$antigravity_skills_suffix.next"
  mv "$target_home/$antigravity_skills_suffix.next" "$target_home/$antigravity_skills_suffix"
  for t3_config in "$target_home"/.t3/userdata/providers/antigravity/*/config; do
    [ -d "$t3_config" ] || continue
    install -m 644 "$target_home/$antigravity_skills_suffix" "$t3_config/skills.json"
    agent_context_render_antigravity_plugins "$target_home/.gemini/config/plugins" "$t3_config/plugins.json.next"
    chmod 644 "$t3_config/plugins.json.next"
    mv "$t3_config/plugins.json.next" "$t3_config/plugins.json"
  done
  # Codex runs the same installed scripts as user hooks, which keep their trust across kit updates.
  agent_context_codex_hooks_owned "$target_home/.codex/hooks.json" \
    || fail "$target_home/.codex/hooks.json holds hooks this sync does not manage. Move them into harlan-agent-kit/hooks/codex.json, then delete the file."
  agent_context_render_codex_hooks "$codex_hooks_source" "$target_home/$hooks_install_suffix" "$target_home/.codex/hooks.json.next"
  chmod 644 "$target_home/.codex/hooks.json.next"
  mv "$target_home/.codex/hooks.json.next" "$target_home/.codex/hooks.json"
  mkdir -p "$target_home/$(dirname "$github_install_suffix")" "$target_home/.local/bin"
  install -m 755 "$github_wrapper" "$target_home/$github_install_suffix"
  install -m 755 "$github_wrapper" "$target_home/$github_worker_cli_suffix"
  install -m 755 "$github_wrapper" "$target_home/$github_cli_suffix"
  preserve_real_shim_target "$target_home/$gh_shim_suffix" "$target_home/$shim_real_dir_suffix/gh"
  # Ensure sandboxed workers (which bind tools/bin/gh before .local/bin/gh) still resolve the preserved real gh binary.
  if [ -x "$target_home/$shim_real_dir_suffix/gh" ] && [ ! -x "$target_home/.local/share/harlan-agent-kit/tools/bin/gh" ]; then
    mkdir -p "$target_home/.local/share/harlan-agent-kit/tools/bin"
    ln -sfn "$target_home/$shim_real_dir_suffix/gh" "$target_home/.local/share/harlan-agent-kit/tools/bin/gh"
  fi
  preserve_real_shim_target "$target_home/$himalaya_shim_suffix" "$target_home/$shim_real_dir_suffix/himalaya"
  install -m 755 "$gh_shim" "$target_home/$gh_shim_suffix"
  install -m 755 "$himalaya_shim" "$target_home/$himalaya_shim_suffix"
  install -m 644 "$tools_sync" "$target_home/$tools_sync_suffix"
  install -m 644 "$plugins_sync" "$target_home/$plugins_sync_suffix"
  mkdir -p "$target_home/$(dirname "$dev_browser_config_suffix")"
  install -m 644 "$dev_browser_config" "$target_home/$dev_browser_config_suffix"
  install -m 755 "$check_runner" "$target_home/$check_install_suffix"
  install -m 755 "$check_runner" "$target_home/$check_cli_suffix"
  install -m 755 "$shared_check" "$target_home/$shared_check_install_suffix"
  install -m 755 "$shared_check" "$target_home/$shared_check_cli_suffix"
  mkdir -p "$target_home/.local/share/harlan-agent-kit/hogwild/scripts"
  install -m 755 "$agent_cli" "$target_home/.local/bin/harlan-github-agent"
  install -m 755 "$agent_cli" "$target_home/.local/bin/hw"
  install -m 644 "$agent_cli_plan" "$target_home/.local/bin/agent-cli-plan.ts"
  install -m 644 "$hogwild_scripts/hw.ts" "$target_home/.local/share/harlan-agent-kit/hogwild/scripts/hw.ts"
  install -m 644 "$hogwild_scripts/plan.ts" "$target_home/.local/share/harlan-agent-kit/hogwild/scripts/plan.ts"
  # The desktop is a client. Its old server.allowed_origin may name a stopped
  # local controller, so keep the Control API target separate from that policy.
  mkdir -p "$target_home/.config/harlan-github-agent"
  if [ ! -e "$target_home/.config/harlan-github-agent/control-url" ]; then
    printf '%s\n' "${HARLAN_GITHUB_AGENT_HOGWILD_ORIGIN:-https://hogwild.tailcad325.ts.net}" > "$target_home/.config/harlan-github-agent/control-url"
    chmod 644 "$target_home/.config/harlan-github-agent/control-url"
  fi
  if [ -f "$sites_inventory" ] && [ "$sites_inventory" != "$target_home/$sites_install_suffix" ]; then
    mkdir -p "$target_home/$(dirname "$sites_install_suffix")"
    install -m 644 "$sites_inventory" "$target_home/$sites_install_suffix"
  fi
  # Rendering into a temporary HOME must never upgrade the real host's tools.
  if [ "$target_home" = "$HOME" ] && [ -f "$target_home/.config/harlan-github-agent/worker.json" ] \
    && [ "${HARLAN_AGENT_TOOLS_UPDATE:-1}" = 1 ]; then
    (umask 077; flock -w 180 "$target_home/.local/share/harlan-agent-kit/tools.lock" node --experimental-strip-types "$target_home/$tools_sync_suffix")
  fi
  # A temporary HOME must never change the real host's Claude Code or Codex plugins.
  if [ "$target_home" = "$HOME" ] && [ "${HARLAN_AGENT_PLUGINS_UPDATE:-1}" = 1 ] && [ -d "$plugin_checkout/.git" ]; then
    node --experimental-strip-types "$target_home/$plugins_sync_suffix" --checkout "$plugin_checkout" --update-checkout
  fi
  printf '%s\n' 'Synced local Agent instructions.'
}

# Remote paths the hook files land on, in the order sha256sum reads them.
opencode_remote_targets() {
  local hook_file
  for hook_file in "${installed_hook_files[@]}"; do
    printf '%s\n' "$hogwild_home/$hooks_install_suffix/$hook_file"
  done
  printf '%s\n' "$hogwild_home/$manifest_install_suffix"
  printf '%s\n' "$hogwild_home/$worker_context_install_suffix"
  printf '%s\n' "$hogwild_home/$plugin_install_suffix"
  printf '%s\n' "$hogwild_home/$github_install_suffix"
  printf '%s\n' "$hogwild_home/$github_worker_cli_suffix"
  printf '%s\n' "$hogwild_home/$github_cli_suffix"
  printf '%s\n' "$hogwild_home/$gh_shim_suffix"
  printf '%s\n' "$hogwild_home/$himalaya_shim_suffix"
  printf '%s\n' "$hogwild_home/$tools_sync_suffix"
  printf '%s\n' "$hogwild_home/$plugins_sync_suffix"
  printf '%s\n' "$hogwild_home/$dev_browser_config_suffix"
  printf '%s\n' "$hogwild_home/$check_install_suffix"
  printf '%s\n' "$hogwild_home/$check_cli_suffix"
  printf '%s\n' "$hogwild_home/$shared_check_install_suffix"
  printf '%s\n' "$hogwild_home/$shared_check_cli_suffix"
  printf '%s\n' "$hogwild_home/.local/bin/harlan-github-agent" "$hogwild_home/.local/bin/hw" "$hogwild_home/.local/bin/agent-cli-plan.ts" \
    "$hogwild_home/.local/share/harlan-agent-kit/hogwild/scripts/hw.ts" "$hogwild_home/.local/share/harlan-agent-kit/hogwild/scripts/plan.ts"
}

# Local sources in the same order, so the two hash lists line up.
opencode_local_sources() {
  local staging=$1
  local hook_file
  for hook_file in "${installed_hook_files[@]}"; do
    printf '%s\n' "$plugin_hooks_dir/$hook_file"
  done
  printf '%s\n' "$plugin_manifest"
  printf '%s\n' "$staging/worker.md"
  printf '%s\n' "$opencode_plugin"
  printf '%s\n' "$github_wrapper"
  printf '%s\n' "$github_wrapper"
  printf '%s\n' "$github_wrapper"
  printf '%s\n' "$gh_shim"
  printf '%s\n' "$himalaya_shim"
  printf '%s\n' "$tools_sync"
  printf '%s\n' "$plugins_sync"
  printf '%s\n' "$dev_browser_config"
  printf '%s\n' "$check_runner"
  printf '%s\n' "$check_runner"
  printf '%s\n' "$shared_check"
  printf '%s\n' "$shared_check"
  printf '%s\n' "$agent_cli" "$agent_cli" "$agent_cli_plan" "$hogwild_scripts/hw.ts" "$hogwild_scripts/plan.ts"
}

sync_hogwild() {
  local claude_hash codex_hash hook_hash remote_claude_hash remote_codex_hash remote_hook_hash
  local codex_hooks_hash remote_codex_hooks_hash
  local source target mode staged_list activation opencode_hashes remote_opencode_hashes
  validate_hogwild
  local_staging=$(mktemp -d "${TMPDIR:-/tmp}/agent-context.XXXXXX")
  render_sources "$local_staging"
  claude_hash=$(sha256sum "$local_staging/CLAUDE.md" | cut -d' ' -f1)
  codex_hash=$(sha256sum "$local_staging/AGENTS.md" | cut -d' ' -f1)
  hook_hash=$(sha256sum "$commit_hook" | cut -d' ' -f1)
  agent_context_render_codex_hooks "$codex_hooks_source" "$hogwild_home/$hooks_install_suffix" "$local_staging/hooks.json"
  codex_hooks_hash=$(sha256sum "$local_staging/hooks.json" | cut -d' ' -f1)

  ssh -o BatchMode=yes "$hogwild_host" \
    "mkdir -p '$hogwild_home/.claude' '$hogwild_home/.codex' '$hogwild_home/.config/git/hooks' '$hogwild_home/$hooks_install_suffix' '$hogwild_home/$(dirname "$manifest_install_suffix")' '$hogwild_home/$(dirname "$plugin_install_suffix")' '$hogwild_home/$(dirname "$github_install_suffix")' '$hogwild_home/$shim_real_dir_suffix' '$hogwild_home/.local/share/harlan-agent-kit/tools/bin' '$hogwild_home/.local/bin' '$hogwild_home/.local/share/harlan-agent-kit/hogwild/scripts' '$hogwild_home/$(dirname "$dev_browser_config_suffix")'"
  record_staged "$hogwild_home/.claude/CLAUDE.md.$stage_token"
  if ! scp "$local_staging/CLAUDE.md" "$hogwild_host:$hogwild_home/.claude/CLAUDE.md.$stage_token"; then
    fail 'Hogwild did not receive Claude instructions.'
  fi
  record_staged "$hogwild_home/.codex/AGENTS.md.$stage_token"
  if ! scp "$local_staging/AGENTS.md" "$hogwild_host:$hogwild_home/.codex/AGENTS.md.$stage_token"; then
    fail 'Hogwild did not receive Codex instructions.'
  fi
  record_staged "$hogwild_home/.config/git/hooks/commit-msg.$stage_token"
  if ! scp "$commit_hook" "$hogwild_host:$hogwild_home/.config/git/hooks/commit-msg.$stage_token"; then
    fail 'Hogwild did not receive the commit-msg hook.'
  fi
  if ! ssh -o BatchMode=yes "$hogwild_host" "[ ! -e '$hogwild_home/.codex/hooks.json' ] || jq -e --arg marker '$agent_context_codex_hooks_marker' '(.description // \"\") | startswith(\$marker)' '$hogwild_home/.codex/hooks.json' >/dev/null"; then
    fail "Hogwild $hogwild_home/.codex/hooks.json holds hooks this sync does not manage. Move them into harlan-agent-kit/hooks/codex.json, then delete the file."
  fi
  record_staged "$hogwild_home/.codex/hooks.json.$stage_token"
  if ! scp "$local_staging/hooks.json" "$hogwild_host:$hogwild_home/.codex/hooks.json.$stage_token"; then
    fail 'Hogwild did not receive the Codex hooks.'
  fi

  staged_list=''
  activation=''
  while read -r source && read -r target <&3; do
    record_staged "$target.$stage_token"
    if ! scp "$source" "$hogwild_host:$target.$stage_token"; then
      fail "Hogwild did not receive $(basename "$source")."
    fi
    case "$target" in
      "$hogwild_home/$manifest_install_suffix" | "$hogwild_home/$worker_context_install_suffix" | "$hogwild_home/$plugin_install_suffix" | "$hogwild_home/$plugins_sync_suffix" | "$hogwild_home/$dev_browser_config_suffix" | "$hogwild_home/.local/bin/agent-cli-plan.ts" | "$hogwild_home/.local/share/harlan-agent-kit/hogwild/scripts/"*) mode=644 ;;
      *) mode=755 ;;
    esac
    staged_list="$staged_list '$target.$stage_token'"
    case "$target" in
      "$hogwild_home/$gh_shim_suffix")
        local shim_backup="$hogwild_home/$shim_real_dir_suffix/gh"
        local tools_gh="$hogwild_home/.local/share/harlan-agent-kit/tools/bin/gh"
        activation="$activation && if [ -L '$target' ] || [ -e '$target' ]; then if ! grep -q '^# harlan-agent-kit-shim:' '$target' 2>/dev/null; then if [ -L '$target' ]; then real=\$(readlink -f '$target') && [ -x \"\$real\" ] && ln -sfn \"\$real\" '$shim_backup'; else [ -f '$target' ] && [ -x '$target' ] && cp -p '$target' '$shim_backup.$stage_token' && mv '$shim_backup.$stage_token' '$shim_backup'; fi && [ -x '$shim_backup' ]; fi; fi && if [ -x '$shim_backup' ] && [ ! -x '$tools_gh' ]; then ln -sfn '$shim_backup' '$tools_gh' && [ -x '$tools_gh' ]; fi"
        ;;
      "$hogwild_home/$himalaya_shim_suffix")
        local shim_backup="$hogwild_home/$shim_real_dir_suffix/himalaya"
        activation="$activation && if [ -L '$target' ] || [ -e '$target' ]; then if ! grep -q '^# harlan-agent-kit-shim:' '$target' 2>/dev/null; then if [ -L '$target' ]; then real=\$(readlink -f '$target') && [ -x \"\$real\" ] && ln -sfn \"\$real\" '$shim_backup'; else [ -f '$target' ] && [ -x '$target' ] && cp -p '$target' '$shim_backup.$stage_token' && mv '$shim_backup.$stage_token' '$shim_backup'; fi && [ -x '$shim_backup' ]; fi; fi"
        ;;
    esac
    activation="$activation && chmod $mode '$target.$stage_token' && mv '$target.$stage_token' '$target'"
  done < <(opencode_local_sources "$local_staging") 3< <(opencode_remote_targets)

  opencode_hashes=$(while read -r source; do
    sha256sum "$source" | cut -d' ' -f1
  done < <(opencode_local_sources "$local_staging"))
  remote_opencode_hashes=$(ssh -o BatchMode=yes "$hogwild_host" "sha256sum$staged_list" | cut -d' ' -f1)

  remote_claude_hash=$(ssh -o BatchMode=yes "$hogwild_host" \
    "sha256sum '$hogwild_home/.claude/CLAUDE.md.$stage_token'" | cut -d' ' -f1)
  remote_codex_hash=$(ssh -o BatchMode=yes "$hogwild_host" \
    "sha256sum '$hogwild_home/.codex/AGENTS.md.$stage_token'" | cut -d' ' -f1)
  remote_hook_hash=$(ssh -o BatchMode=yes "$hogwild_host" \
    "sha256sum '$hogwild_home/.config/git/hooks/commit-msg.$stage_token'" | cut -d' ' -f1)
  remote_codex_hooks_hash=$(ssh -o BatchMode=yes "$hogwild_host" \
    "sha256sum '$hogwild_home/.codex/hooks.json.$stage_token'" | cut -d' ' -f1)
  if [ "$claude_hash" != "$remote_claude_hash" ] || [ "$codex_hash" != "$remote_codex_hash" ] \
    || [ "$hook_hash" != "$remote_hook_hash" ] || [ "$codex_hooks_hash" != "$remote_codex_hooks_hash" ]; then
    fail 'Hogwild received different Agent instructions.'
  fi
  if [ "$opencode_hashes" != "$remote_opencode_hashes" ]; then
    fail 'Hogwild received different hook files.'
  fi

  ssh -o BatchMode=yes "$hogwild_host" \
    "chmod 644 '$hogwild_home/.claude/CLAUDE.md.$stage_token' '$hogwild_home/.codex/AGENTS.md.$stage_token' && mv '$hogwild_home/.claude/CLAUDE.md.$stage_token' '$hogwild_home/.claude/CLAUDE.md' && mv '$hogwild_home/.codex/AGENTS.md.$stage_token' '$hogwild_home/.codex/AGENTS.md' && chmod 644 '$hogwild_home/.codex/hooks.json.$stage_token' && mv '$hogwild_home/.codex/hooks.json.$stage_token' '$hogwild_home/.codex/hooks.json' && chmod 755 '$hogwild_home/.config/git/hooks/commit-msg.$stage_token' && mv '$hogwild_home/.config/git/hooks/commit-msg.$stage_token' '$hogwild_home/.config/git/hooks/commit-msg'$activation && git config --global core.hooksPath '$hogwild_home/.config/git/hooks'"
  # Activation moved every staged file to its final name, so there is nothing
  # left for the EXIT trap to reclaim.
  staged_remote=''
  if [ "${HARLAN_AGENT_TOOLS_UPDATE:-1}" = 1 ]; then
    ssh -o BatchMode=yes "$hogwild_host" "if [ -f '$hogwild_home/.config/harlan-github-agent/worker.json' ]; then export PATH='$hogwild_home/.local/bin':\$PATH; umask 077; flock -w 180 '$hogwild_home/.local/share/harlan-agent-kit/tools.lock' node --experimental-strip-types '$hogwild_home/$tools_sync_suffix'; fi"
  fi
  # Claude Code reads the Hogwild checkout in place, so it moves to origin/main first when it is clean.
  if [ "${HARLAN_AGENT_PLUGINS_UPDATE:-1}" = 1 ]; then
    ssh -o BatchMode=yes "$hogwild_host" "export PATH='$hogwild_home/.local/bin':\$PATH; node --experimental-strip-types '$hogwild_home/$plugins_sync_suffix' --checkout '$hogwild_checkout' --update-checkout"
  fi
  printf '%s\n' 'Synced Hogwild Agent instructions.'
}

# The site inventory goes the same way as the instructions: stage, verify the
# digest, then one mv. A missing inventory is reported, never invented.
sync_hogwild_sites() {
  local local_hash remote_hash target
  validate_hogwild
  if [ ! -f "$sites_inventory" ]; then
    printf 'No site inventory at %s. Hogwild keeps its current one.\n' "$sites_inventory"
    return 0
  fi
  target="$hogwild_home/$sites_install_suffix"
  local_hash=$(sha256sum "$sites_inventory" | cut -d' ' -f1)
  ssh -n -o BatchMode=yes "$hogwild_host" "mkdir -p '$(dirname "$target")'" \
    || fail 'Hogwild did not accept the site inventory directory.'
  record_staged "$target.$stage_token"
  if ! scp "$sites_inventory" "$hogwild_host:$target.$stage_token"; then
    fail 'Hogwild did not receive the site inventory.'
  fi
  remote_hash=$(ssh -n -o BatchMode=yes "$hogwild_host" "sha256sum '$target.$stage_token'" | cut -d' ' -f1)
  if [ "$local_hash" != "$remote_hash" ]; then
    fail 'Hogwild received a different site inventory.'
  fi
  ssh -n -o BatchMode=yes "$hogwild_host" "chmod 644 '$target.$stage_token' && mv '$target.$stage_token' '$target'" \
    || fail 'Hogwild did not activate the site inventory.'
  staged_remote=''
  printf '%s\n' 'Synced Hogwild site inventory.'
}

# ---------------------------------------------------------------------------
# Project memory
#
# Harlan's desktop records per-repository memory under ~/.claude/projects. A
# worker on Hogwild starts cold without it. This section copies it out.
#
# One direction only. The desktop owns memory. Workers read it and never write
# it back, and nothing here ever copies from Hogwild to the desktop.
#
# Integrity: every single file above is verified by sha256 before its mv. A
# directory sync cannot do that per file. rsync checks a digest of each file it
# transfers and retries a mismatch, so a transferred file is whole or the run
# fails. The tar fallback relies on tar's own exit status. Neither is atomic, so
# a worker reading memory mid-sync can see a partly updated tree. Memory is
# reference material a turn checks against the code, so a stale or missing note
# costs context and never correctness.
# ---------------------------------------------------------------------------
memory_root="${HARLAN_AGENT_CONTEXT_MEMORY_ROOT:-$HOME/.claude/projects}"
memory_checkout_roots="${HARLAN_AGENT_CONTEXT_CHECKOUT_ROOTS:-$HOME/pkg:$HOME/sites}"

# Claude Code names a project directory after the checkout path. Every
# character outside a-z, A-Z and 0-9 becomes one hyphen.
project_slug() {
  printf '%s' "$1" | tr -c 'A-Za-z0-9' '-'
}

# Prints the slug of every primary checkout that has memory, one per line.
# A wt worktree carries a .git file, not a directory, so it never matches. A
# project directory with no matching checkout is never copied.
memory_slugs() {
  local root checkout slug
  [ -d "$memory_root" ] || return 0
  while IFS= read -r root; do
    [ -n "$root" ] && [ -d "$root" ] || continue
    for checkout in "$root"/*; do
      [ -d "$checkout/.git" ] || continue
      slug=$(project_slug "$checkout")
      [ -d "$memory_root/$slug/memory" ] || continue
      printf '%s\n' "$slug"
    done
  done < <(printf '%s\n' "$memory_checkout_roots" | tr ':' '\n')
}

memory_enabled() {
  [ "${HARLAN_AGENT_CONTEXT_SKIP_MEMORY:-0}" != 1 ]
}

# Mirrors one memory directory onto a local path.
copy_memory_tree() {
  local source=$1 destination=$2
  mkdir -p "$destination"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete "$source/" "$destination/"
    return
  fi
  # tar has no delete, so the destination starts empty. Every slug matches
  # [A-Za-z0-9-], so the path this removes is always inside the memory tree.
  rm -rf "${destination:?}"
  mkdir -p "$destination"
  tar -C "$source" -cf - . | tar -C "$destination" -xf -
}

sync_local_memory() {
  local destination_root slug count
  memory_enabled || return 0
  validate_local_home
  destination_root="$target_home/.claude/projects"
  if [ "$memory_root" = "$destination_root" ]; then
    printf '%s\n' 'Local project memory is already the source. Nothing to copy.'
    return 0
  fi
  count=0
  while IFS= read -r slug; do
    mkdir -p "$destination_root/$slug"
    copy_memory_tree "$memory_root/$slug/memory" "$destination_root/$slug/memory"
    count=$((count + 1))
  done < <(memory_slugs)
  printf 'Synced project memory for %s repositories.\n' "$count"
}

sync_hogwild_memory() {
  local slug source remote count remote_rsync
  memory_enabled || return 0
  validate_hogwild
  count=0
  remote_rsync=''
  if command -v rsync >/dev/null 2>&1; then
    remote_rsync=$(ssh -n -o BatchMode=yes "$hogwild_host" 'command -v rsync' 2>/dev/null || true)
  fi

  # Every ssh below runs with -n. Without it the first one reads the rest of
  # the slug list from stdin, and the loop copies exactly one repository.
  while IFS= read -r slug; do
    source="$memory_root/$slug/memory"
    remote="$hogwild_home/.claude/projects/$slug/memory"
    if [ -n "$remote_rsync" ]; then
      ssh -n -o BatchMode=yes "$hogwild_host" "mkdir -p '$remote'" \
        || fail "Hogwild did not accept the memory directory for $slug."
      rsync -a --delete -e 'ssh -o BatchMode=yes' "$source/" "$hogwild_host:$remote/" \
        || fail "Hogwild did not receive the project memory for $slug."
    else
      # tar has no delete, so the remote directory starts empty. Every slug
      # matches [A-Za-z0-9-], so this removes a path inside the memory tree.
      ssh -n -o BatchMode=yes "$hogwild_host" "rm -rf '$remote' && mkdir -p '$remote'" \
        || fail "Hogwild did not accept the memory directory for $slug."
      tar -C "$source" -czf - . | ssh -o BatchMode=yes "$hogwild_host" "tar -C '$remote' -xzf -" \
        || fail "Hogwild did not receive the project memory for $slug."
    fi
    count=$((count + 1))
  done < <(memory_slugs)
  printf 'Synced project memory for %s repositories to Hogwild.\n' "$count"
}

require_sources

case "${1:-local}" in
  local)
    sync_local
    sync_local_memory
    ;;
  hogwild)
    sync_hogwild
    sync_hogwild_sites
    sync_hogwild_memory
    ;;
  all)
    sync_local
    sync_local_memory
    sync_hogwild
    sync_hogwild_sites
    sync_hogwild_memory
    ;;
  *)
    fail 'Use local, hogwild, or all.'
    ;;
esac
