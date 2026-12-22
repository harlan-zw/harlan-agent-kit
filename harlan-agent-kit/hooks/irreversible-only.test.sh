#!/usr/bin/env bash
# Verifies the irreversible-only hook denies destructive calls and allows safe ones.
set -uo pipefail

# Hook decisions append to the hit log. Keep test runs out of the real one.
export XDG_STATE_HOME="$(mktemp -d)"
trap 'rm -rf "$XDG_STATE_HOME"' EXIT

hook="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/irreversible-only.sh"
fail=0

expect() {
  local want="$1" cmd="$2" out got=allow
  out=$(jq -nc --arg c "$cmd" '{tool_input:{command:$c}}' | bash "$hook")
  # Silent exit means the hook did not intervene.
  [ -z "$out" ] || got=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision')
  if [ "$got" != "$want" ]; then
    printf 'FAIL  expected %s, got %s for: %s\n' "$want" "$got" "$cmd"
    fail=1
  fi
}

expect deny 'git reset --hard'
expect deny 'git -C /repo reset --hard origin/main'
expect deny 'git -C "/my repo" reset --hard'
expect deny 'git reset -q HEAD~1 --hard'
expect deny 'pnpm test && git reset --hard'
expect deny 'FOO=1 git reset --hard'
expect deny '(git reset --hard)'
expect deny 'git clean -fdx'
expect deny 'git clean -d --force'
expect deny 'git stash drop stash@{0}'
expect deny 'git stash clear'
expect deny 'git push --force origin main'
expect deny 'git push -f'
expect deny 'git push -uf origin feat/x'
expect deny 'git push origin +main'
expect deny 'npm publish'
expect deny 'pnpm publish --access public --no-git-checks'
expect deny 'pnpm -r publish'
expect deny 'pnpm --filter kit publish'
expect deny 'yarn npm publish'

expect allow 'git reset HEAD~1'
expect allow 'git reset --keep origin/main'
expect allow 'git clean -n'
expect allow 'git clean -fdn'
expect allow 'git stash'
expect allow 'git stash pop'
expect allow 'git push -u origin feat/x'
expect allow 'git push --follow-tags'
expect allow 'git push --force-with-lease=refs/heads/x:abc origin x'
expect allow 'git push --force-with-lease --force-if-includes'
expect allow 'pnpm publish --dry-run'
expect allow 'pnpm run publish'
expect allow 'npm view pulldemon version'
expect allow 'cat .github/workflows/publish.yml'

# Prose that names a command is documentation, not a call.
expect allow "git commit -m 'never git push --force or git reset --hard'"
expect allow "rg -n 'git reset --hard' docs/"
expect allow "$(printf 'cat > notes.md <<EOF\ngit reset --hard\nEOF\n')"

# A comment passes nothing to the command.
expect deny 'git clean -fd # not --dry-run or -n here'
expect deny 'npm publish # skip --dry-run'
expect allow 'git reset HEAD~1 # not --hard here'
expect deny "$(printf 'git status # check\ngit reset --hard')"

# A quote or a heredoc marker in a comment never hides the next command.
expect deny "$(printf "# don't lose work\ngit reset --hard")"
expect deny "$(printf "ls # it's fine\ngit reset --hard")"
expect deny "$(printf 'ls;# say "hi\ngit reset --hard')"
expect deny "$(printf '# see <<EOF notes\ngit reset --hard')"
expect deny "$(printf '# ends with a backslash \\\ngit reset --hard')"
# A hash inside a word starts no comment.
expect deny 'echo a#b; git reset --hard'
expect allow '# git reset --hard'

# A quoted option value never hides the subcommand.
expect deny 'git -C "/my repo" -c "user.name=x y" reset --hard'
expect deny 'pnpm --filter "my kit" publish'

# A project cannot turn this guard off.
project=$(mktemp -d)
mkdir "$project/.claude"
printf '{"disabled":["irreversible-only"]}' > "$project/.claude/hooks.json"
cd "$project" || exit 1
expect deny 'git reset --hard'
cd / && rm -rf "$project"

[ "$fail" -eq 0 ] && echo 'irreversible-only hook tests passed'
exit "$fail"
