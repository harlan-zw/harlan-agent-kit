#!/usr/bin/env bash
# Shared by the local sync and drift check.

copilot_instructions_marker='<!-- Managed by Harlan Agent Kit sync. -->'

copilot_context_is_snapshot_link() {
  local home=$1 name=$2 link=$3
  # This is the one snapshot installed before the normal sync was available.
  local snapshot="$home/.local/share/harlan-agent-kit/copilot-snapshot.b8e92b3ba.Nhyspq"
  [ -d "$snapshot" ] && [ ! -L "$snapshot" ] \
    && [ -f "$snapshot/.harlan-copilot-snapshot" ] \
    && [ ! -L "$snapshot/.harlan-copilot-snapshot" ] \
    && [ "$(cat "$snapshot/.harlan-copilot-snapshot")" = 'Harlan Agent Kit Copilot snapshot b8e92b3ba' ] \
    && [ -L "$link" ] \
    && [ "$(readlink "$link")" = "$snapshot/harlan-agent-kit/skills/$name" ]
}

# These clients discover personal Skills through links to the stable checkout.
linked_skill_dirs=(.copilot/skills .config/opencode/skills)

managed_skill_link() {
  local home=$1 name=$2 link=$3 target=$4
  [ -L "$link" ] || return 1
  [ "$(readlink "$link")" != "$target" ] || return 0
  case "$link" in
    "$home/.copilot/skills/$name")
      copilot_context_is_snapshot_link "$home" "$name" "$link" ;;
    "$home/.config/opencode/skills/$name")
      [ "$(readlink "$link")" = "$home/.local/share/harlan-github-agent/service/harlan-agent-kit/skills/$name" ] ;;
    *) return 1 ;;
  esac
}

linked_skills_preflight() {
  local home=$1 checkout=$2 source_root=$3 instructions="$1/.copilot/copilot-instructions.md"
  local source name target link dir
  if [ -e "$instructions" ] || [ -L "$instructions" ]; then
    [ ! -L "$instructions" ] && [ -f "$instructions" ] \
      && [ "$(head -n 1 "$instructions")" = "$copilot_instructions_marker" ] \
      || fail "Refusing to replace unmanaged Copilot instructions: $instructions"
  fi
  for source in "$source_root"/harlan-agent-kit/skills/*/SKILL.md; do
    [ -f "$source" ] || fail "No personal Skills found: $source"
    name=$(basename "$(dirname "$source")")
    target="$checkout/harlan-agent-kit/skills/$name"
    [ -f "$target/SKILL.md" ] || fail "Skill source is missing: $target/SKILL.md"
    if [ -e "$home/.agents/skills/$name" ] || [ -L "$home/.agents/skills/$name" ]; then
      fail "Skill name already exists in shared Skills: $home/.agents/skills/$name"
    fi
    for dir in "${linked_skill_dirs[@]}"; do
      link="$home/$dir/$name"
      if [ -e "$link" ] || [ -L "$link" ]; then
        managed_skill_link "$home" "$name" "$link" "$target" || fail "Refusing to replace unmanaged Skill: $link"
      fi
    done
  done
}

linked_skills_install() {
  local home=$1 checkout=$2 rendered=$3 staging=$4 source_root=$5 source name target link dir
  mkdir -p "$home/.copilot"
  { printf '%s\n' "$copilot_instructions_marker"; cat "$rendered"; } > "$staging/copilot-instructions.md"
  chmod 644 "$staging/copilot-instructions.md"
  mv "$staging/copilot-instructions.md" "$home/.copilot/copilot-instructions.md"
  for dir in "${linked_skill_dirs[@]}"; do
    mkdir -p "$home/$dir"
    for source in "$source_root"/harlan-agent-kit/skills/*/SKILL.md; do
      name=$(basename "$(dirname "$source")")
      target="$checkout/harlan-agent-kit/skills/$name"
      link="$home/$dir/$name"
      if [ -L "$link" ]; then
        [ "$(readlink "$link")" != "$target" ] || continue
        managed_skill_link "$home" "$name" "$link" "$target" || fail "Refusing to replace unmanaged Skill: $link"
        ln -s "$target" "$staging/skill-$name"
        mv -Tf "$staging/skill-$name" "$link"
      else
        ln -sT "$target" "$link"
      fi
    done
  done
}
