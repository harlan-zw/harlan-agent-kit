#!/usr/bin/env bash
# Verifies installed Agent instructions match their tracked sources.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_HOME="${HARLAN_AGENT_CONTEXT_HOME:-$HOME}"
CLAUDE="$TARGET_HOME/.claude/CLAUDE.md"
CODEX="$TARGET_HOME/.codex/AGENTS.md"
GEMINI="$TARGET_HOME/.gemini/GEMINI.md"
WORKER_SOURCE="$REPO_ROOT/agent-context/worker.md"
WORKER_INSTALLED="$TARGET_HOME/.local/share/harlan-agent-kit/worker.md"
COMMIT_HOOK="$TARGET_HOME/.config/git/hooks/commit-msg"
SOURCE_HOOK="$REPO_ROOT/agent-context/git-hooks/commit-msg"
PLUGIN_HOOKS_DIR="$REPO_ROOT/harlan-agent-kit/hooks"
SOURCE_MANIFEST="$REPO_ROOT/harlan-agent-kit/.claude-plugin/plugin.json"
SOURCE_PLUGIN="$REPO_ROOT/harlan-agent-kit/plugins/opencode/harlan-hooks.ts"
INSTALLED_HOOKS_DIR="$TARGET_HOME/.local/share/harlan-agent-kit/hooks"
INSTALLED_MANIFEST="$TARGET_HOME/.local/share/harlan-agent-kit/.claude-plugin/plugin.json"
INSTALLED_PLUGIN="$TARGET_HOME/.config/opencode/plugins/harlan-hooks.ts"
SOURCE_ANTIGRAVITY="$REPO_ROOT/harlan-agent-kit/plugins/antigravity"
INSTALLED_ANTIGRAVITY="$TARGET_HOME/.gemini/config/plugins/harlan-agent-kit"
SKILLD_MANIFEST="$REPO_ROOT/.skills/skilld.json"
PLUGIN_CHECKOUT="${HARLAN_AGENT_PLUGIN_CHECKOUT:-$HOME/pkg/harlan-agent-kit}"
# The manifest owns the hook list, so this check derives it too.
source "$REPO_ROOT/scripts/agent-context-hooks.sh"
source "$REPO_ROOT/scripts/linked-skills.sh"
mapfile -t PLUGIN_HOOKS < <(agent_context_installed_hooks "$PLUGIN_HOOKS_DIR" "$SOURCE_MANIFEST")
SKILL="$REPO_ROOT/harlan-agent-kit/skills/ts-design-patterns/SKILL.md"
EXPECTED_HOME=$(mktemp -d)
trap 'rm -rf "$EXPECTED_HOME"' EXIT
EXPECTED_CLAUDE="$EXPECTED_HOME/.claude/CLAUDE.md"
EXPECTED_CODEX="$EXPECTED_HOME/.codex/AGENTS.md"
EXPECTED_GEMINI="$EXPECTED_HOME/.gemini/GEMINI.md"
EXPECTED_WORKER="$EXPECTED_HOME/.local/share/harlan-agent-kit/worker.md"

fail=0
note() { printf '%s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fail=1; }

for f in "$REPO_ROOT/agent-context/context.md" "$REPO_ROOT/agent-context/shared.md" "$WORKER_SOURCE" "$REPO_ROOT/agent-context/CLAUDE.md" "$REPO_ROOT/agent-context/AGENTS.md" "$REPO_ROOT/agent-context/GEMINI.md" "$SOURCE_MANIFEST" "$CLAUDE" "$CODEX" "$GEMINI" "$WORKER_INSTALLED" "$SKILL"; do
  [ -f "$f" ] || { bad "Missing file: $f"; }
done
[ "$fail" -eq 0 ] || exit 1

# Project memory is out of scope for this check. It compares installed files
# against tracked sources in this repository. Memory has no tracked source: it
# is Harlan's, it changes every session, so a difference is normal and reporting
# it as drift would make the check meaningless. The sandbox run skips it.
HARLAN_AGENT_CONTEXT_HOME="$EXPECTED_HOME" HARLAN_AGENT_CONTEXT_SKIP_MEMORY=1 \
  bash "$REPO_ROOT/scripts/sync-agent-context.sh" local >/dev/null

cmp -s "$EXPECTED_CLAUDE" "$CLAUDE" || bad "Claude instructions differ. Run pnpm sync:context."
cmp -s "$EXPECTED_CODEX" "$CODEX" || bad "Codex instructions differ. Run pnpm sync:context."
cmp -s "$EXPECTED_GEMINI" "$GEMINI" || bad "Gemini instructions differ. Run pnpm sync:context."
cmp -s "$EXPECTED_WORKER" "$WORKER_INSTALLED" || bad "Worker instructions differ. Run pnpm sync:context."
{ [ ! -L "$TARGET_HOME/.copilot/copilot-instructions.md" ] \
  && cmp -s "$EXPECTED_HOME/.copilot/copilot-instructions.md" "$TARGET_HOME/.copilot/copilot-instructions.md"; } \
  || bad "Copilot instructions differ. Run pnpm sync:context."
for source in "$REPO_ROOT"/harlan-agent-kit/skills/*/SKILL.md; do
  name=$(basename "$(dirname "$source")")
  target="$PLUGIN_CHECKOUT/harlan-agent-kit/skills/$name"
  for dir in "${linked_skill_dirs[@]}"; do
    link="$TARGET_HOME/$dir/$name"
    if [ ! -L "$link" ] || [ "$(readlink "$link")" != "$target" ] || [ ! -f "$link/SKILL.md" ]; then
      bad "Skill is missing or differs: $link. Run pnpm sync:context."
    fi
  done
  if [ -e "$TARGET_HOME/.agents/skills/$name" ] || [ -L "$TARGET_HOME/.agents/skills/$name" ]; then
    bad "Personal Skill conflicts with shared Skills: $name."
  fi
done

if [ ! -f "$COMMIT_HOOK" ]; then
  bad "The commit-msg hook is not installed. Run pnpm sync:context."
else
  cmp -s "$SOURCE_HOOK" "$COMMIT_HOOK" || bad "The commit-msg hook differs. Run pnpm sync:context."
  [ -x "$COMMIT_HOOK" ] || bad "The commit-msg hook is not executable. Run pnpm sync:context."
fi
[ "$(HOME="$TARGET_HOME" git config --global --get core.hooksPath)" = "$TARGET_HOME/.config/git/hooks" ] \
  || bad "core.hooksPath does not point at the installed hooks. Run pnpm sync:context."

# opencode reads the plugin hooks from a stable path, so drift there is silent.
[ "${#PLUGIN_HOOKS[@]}" -gt 0 ] || bad "The plugin manifest registers no hooks: $SOURCE_MANIFEST"
for hook_file in "${PLUGIN_HOOKS[@]}"; do
  if [ ! -f "$INSTALLED_HOOKS_DIR/$hook_file" ]; then
    bad "The hook is not installed: $hook_file. Run pnpm sync:context."
    continue
  fi
  cmp -s "$PLUGIN_HOOKS_DIR/$hook_file" "$INSTALLED_HOOKS_DIR/$hook_file" \
    || bad "The hook differs: $hook_file. Run pnpm sync:context."
  [ -x "$INSTALLED_HOOKS_DIR/$hook_file" ] \
    || bad "The hook is not executable: $hook_file. Run pnpm sync:context."
done
for installed in "$TARGET_HOME/.local/share/harlan-agent-kit/github-bin/gh" "$TARGET_HOME/.local/bin/agent-gh"; do
  cmp -s "$REPO_ROOT/scripts/github-public.sh" "$installed" \
    || bad "The public GitHub CLI differs. Run pnpm sync:context."
  [ -x "$installed" ] || bad "The public GitHub CLI is not executable. Run pnpm sync:context."
done
for shim_name in gh himalaya; do
  installed="$TARGET_HOME/.local/bin/$shim_name"
  cmp -s "$REPO_ROOT/scripts/agent-shims/$shim_name" "$installed" \
    || bad "The $shim_name PATH shim differs. Run pnpm sync:context."
  [ -x "$installed" ] || bad "The $shim_name PATH shim is not executable. Run pnpm sync:context."
done
cmp -s "$REPO_ROOT/scripts/agent-tools.ts" "$TARGET_HOME/.local/share/harlan-agent-kit/agent-tools.ts" \
  || bad "The Agent tool sync differs. Run pnpm sync:context."
cmp -s "$REPO_ROOT/scripts/agent-plugins.ts" "$TARGET_HOME/.local/share/harlan-agent-kit/agent-plugins.ts" \
  || bad "The plugin sync differs. Run pnpm sync:context."
# The check command shares the worker PATH with the public GitHub CLI.
for installed in "$TARGET_HOME/.local/share/harlan-agent-kit/github-bin/agent-check.ts" "$TARGET_HOME/.local/bin/agent-check.ts"; do
  cmp -s "$REPO_ROOT/scripts/agent-check.ts" "$installed" \
    || bad "The check command differs. Run pnpm sync:context."
  [ -x "$installed" ] || bad "The check command is not executable. Run pnpm sync:context."
done
# Check must be available to both the host and the worker.
for installed in "$TARGET_HOME/.local/share/harlan-agent-kit/github-bin/check" "$TARGET_HOME/.local/bin/check"; do
  cmp -s "$REPO_ROOT/bin/check" "$installed" \
    || bad "Check differs. Run pnpm sync:context."
  [ -x "$installed" ] || bad "Check is not executable. Run pnpm sync:context."
done

# The opencode plugin reads its hook list from the installed manifest.
for command in harlan-github-agent hw; do
  cmp -s "$REPO_ROOT/scripts/agent-cli.ts" "$TARGET_HOME/.local/bin/$command" \
    || bad "$command differs. Run pnpm sync:context."
  [ -x "$TARGET_HOME/.local/bin/$command" ] || bad "$command is not executable. Run pnpm sync:context."
done
cmp -s "$REPO_ROOT/scripts/agent-cli-plan.ts" "$TARGET_HOME/.local/bin/agent-cli-plan.ts" \
  || bad "The Agent command planner differs. Run pnpm sync:context."
for script in hw.ts plan.ts; do
  cmp -s "$REPO_ROOT/harlan-agent-kit/skills/hogwild/scripts/$script" "$TARGET_HOME/.local/share/harlan-agent-kit/hogwild/scripts/$script" \
    || bad "The Hogwild command differs: $script. Run pnpm sync:context."
done

if [ ! -f "$INSTALLED_MANIFEST" ]; then
  bad "The plugin manifest is not installed. Run pnpm sync:context."
else
  cmp -s "$SOURCE_MANIFEST" "$INSTALLED_MANIFEST" \
    || bad "The plugin manifest differs. Run pnpm sync:context."
fi
if [ ! -f "$INSTALLED_PLUGIN" ]; then
  bad "The opencode plugin is not installed. Run pnpm sync:context."
else
  cmp -s "$SOURCE_PLUGIN" "$INSTALLED_PLUGIN" || bad "The opencode plugin differs. Run pnpm sync:context."
fi
# Codex runs the guards from ~/.codex/hooks.json, rendered for this home.
agent_context_render_codex_hooks "$REPO_ROOT/harlan-agent-kit/hooks/codex.json" \
  "$TARGET_HOME/.local/share/harlan-agent-kit/hooks" "$EXPECTED_HOME/codex-hooks.json"
cmp -s "$EXPECTED_HOME/codex-hooks.json" "$TARGET_HOME/.codex/hooks.json" \
  || bad "The Codex hooks differ. Run pnpm sync:context."

for agy_file in plugin.json package.json hooks.json scripts/antigravity-hook.ts; do
  if [ ! -f "$INSTALLED_ANTIGRAVITY/$agy_file" ]; then
    bad "The Antigravity plugin file is missing: $agy_file. Run pnpm sync:context."
  else
    cmp -s "$SOURCE_ANTIGRAVITY/$agy_file" "$INSTALLED_ANTIGRAVITY/$agy_file" \
      || bad "The Antigravity plugin file differs: $agy_file. Run pnpm sync:context."
  fi
done
if [ -e "$INSTALLED_ANTIGRAVITY/rules/AGENTS.md" ]; then
  bad "Stale Antigravity plugin rules file exists. Run pnpm sync:context."
fi
agent_context_render_antigravity_skills "$SKILLD_MANIFEST" "$PLUGIN_CHECKOUT" \
  "$TARGET_HOME" "$EXPECTED_HOME/antigravity-skills.json"
if [ ! -f "$TARGET_HOME/.gemini/config/skills.json" ]; then
  bad "The Antigravity skills config is missing. Run pnpm sync:context."
else
  cmp -s "$EXPECTED_HOME/antigravity-skills.json" "$TARGET_HOME/.gemini/config/skills.json" \
    || bad "The Antigravity skills config differs. Run pnpm sync:context."
fi
agent_context_render_antigravity_plugins "$TARGET_HOME/.gemini/config/plugins" "$EXPECTED_HOME/antigravity-plugins.json"
for t3_config in "$TARGET_HOME"/.t3/userdata/providers/antigravity/*/config; do
  [ -d "$t3_config" ] || continue
  cmp -s "$EXPECTED_HOME/antigravity-skills.json" "$t3_config/skills.json" \
    || bad "A T3 Antigravity skills config differs: $t3_config/skills.json. Run pnpm sync:context."
  cmp -s "$EXPECTED_HOME/antigravity-plugins.json" "$t3_config/plugins.json" \
    || bad "A T3 Antigravity plugins config differs: $t3_config/plugins.json. Run pnpm sync:context."
done

# The Claude Code and Codex plugins live in the real home, so a sandbox run skips them.
if [ "$TARGET_HOME" = "$HOME" ]; then
  plugin_checkout="${HARLAN_AGENT_PLUGIN_CHECKOUT:-$HOME/pkg/harlan-agent-kit}"
  if [ -d "$plugin_checkout/.git" ]; then
    node --experimental-strip-types "$REPO_ROOT/scripts/agent-plugins.ts" --checkout "$plugin_checkout" --check || fail=1
  fi
  node --experimental-strip-types "$REPO_ROOT/scripts/codex-hook-trust.ts" || fail=1
fi

# Rendered instructions expand all partials and keep the pointer to ts-design-patterns.
for rendered in "$EXPECTED_CLAUDE" "$EXPECTED_CODEX" "$EXPECTED_GEMINI" "$EXPECTED_WORKER"; do
  if grep -Fq '{{>' "$rendered"; then
    bad "Rendered Agent instructions still contain a template tag: $rendered"
  fi
  if ! grep -Fq 'ts-design-patterns' "$rendered"; then
    bad "Rendered Agent instructions do not reference ts-design-patterns: $rendered"
  fi
done
cmp -s "$EXPECTED_CLAUDE" "$EXPECTED_CODEX" || bad "Rendered Claude and Codex instructions differ."
cmp -s "$EXPECTED_CLAUDE" "$EXPECTED_GEMINI" || bad "Rendered Claude and Gemini instructions differ."

[ "$fail" -eq 0 ] && note 'ok    Agent instructions match tracked sources'
exit "$fail"
