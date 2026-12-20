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

copilot_context_preflight() {
  local home=$1 checkout=$2 source_root=$3 instructions="$1/.copilot/copilot-instructions.md"
  local source name target link
  if [ -e "$instructions" ] || [ -L "$instructions" ]; then
    [ ! -L "$instructions" ] && [ -f "$instructions" ] \
      && [ "$(head -n 1 "$instructions")" = "$copilot_instructions_marker" ] \
      || fail "Refusing to replace unmanaged Copilot instructions: $instructions"
  fi
  for source in "$source_root"/harlan-agent-kit/skills/*/SKILL.md; do
    [ -f "$source" ] || fail "No personal Skills found: $source"
    name=$(basename "$(dirname "$source")")
    target="$checkout/harlan-agent-kit/skills/$name"
    [ -f "$target/SKILL.md" ] || fail "Copilot Skill source is missing: $target/SKILL.md"
    if [ -e "$home/.agents/skills/$name" ] || [ -L "$home/.agents/skills/$name" ]; then
      fail "Copilot Skill name already exists in shared Skills: $home/.agents/skills/$name"
    fi
    link="$home/.copilot/skills/$name"
    if [ -e "$link" ] || [ -L "$link" ]; then
      { [ -L "$link" ] && [ "$(readlink "$link")" = "$target" ]; } \
        || copilot_context_is_snapshot_link "$home" "$name" "$link" \
        || fail "Refusing to replace unmanaged Copilot Skill: $home/.copilot/skills/$name"
    fi
  done
}

copilot_context_install() {
  local home=$1 checkout=$2 rendered=$3 staging=$4 source_root=$5 source name target link
  mkdir -p "$home/.copilot/skills"
  { printf '%s\n' "$copilot_instructions_marker"; cat "$rendered"; } > "$staging/copilot-instructions.md"
  chmod 644 "$staging/copilot-instructions.md"
  mv "$staging/copilot-instructions.md" "$home/.copilot/copilot-instructions.md"
  for source in "$source_root"/harlan-agent-kit/skills/*/SKILL.md; do
    name=$(basename "$(dirname "$source")")
    target="$checkout/harlan-agent-kit/skills/$name"
    link="$home/.copilot/skills/$name"
    if [ -L "$link" ] && [ "$(readlink "$link")" != "$target" ]; then
      copilot_context_is_snapshot_link "$home" "$name" "$link" \
        || fail "Refusing to replace unmanaged Copilot Skill: $link"
      ln -s "$target" "$staging/copilot-skill-$name"
      mv -Tf "$staging/copilot-skill-$name" "$link"
    elif [ ! -L "$link" ]; then
      ln -s "$target" "$link"
    fi
  done
}
