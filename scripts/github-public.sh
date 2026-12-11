#!/usr/bin/env bash
# Public GitHub reads use the machine account. Controller writes use ordinary gh.
set -euo pipefail
fail() { printf '%s\n' "$1" >&2; exit 1; }

if [ "${1:-}" = --help ]; then
  printf '%s\n' 'Usage: agent-gh <GitHub CLI read command>' 'Public reads use harlan-agent-beep. The controller owns writes.'
  exit 0
fi
case "${1:-} ${2:-}" in
  'api '*)
    endpoint="${2:-}"
    [ -n "$endpoint" ] && [[ "$endpoint" != -* ]] || fail 'Provide the API endpoint before its options.'
    [[ "$endpoint" != *:* && "$endpoint" != *//* && "$endpoint" != *\\* ]] || fail 'Use a GitHub API path.'
    [ "${endpoint#/}" != graphql ] || fail 'Use GitHub CLI read commands instead of raw GraphQL.'
    previous=''
    for arg in "${@:3}"; do
      if [ "$previous" = method ]; then
        [ "$arg" = GET ] || fail 'Agents may only read GitHub.'
        previous=''
        continue
      fi
      case "$arg" in
        -X|--method) previous=method ;;
        -XGET|-X=GET|--method=GET) ;;
        -X*|--method*) fail 'Agents may only read GitHub.' ;;
        -H*|--header*|--hostname*|--input*) fail 'This API option is not allowed for public reads.' ;;
      esac
    done
    [ -z "$previous" ] || fail 'The API method needs a value.'
    set -- api "$endpoint" --method GET "${@:3}"
    ;;
  'pr view'|'pr list'|'pr checks'|'pr diff'|\
  'issue view'|'issue list'|'repo view'|'repo list'|\
  'search code'|'search commits'|'search issues'|'search prs'|'search repos'|\
  'run view'|'run list'|'run watch'|'run download'|'release view'|'release list'|'release download') ;;
  *) fail 'Agents may only read public GitHub data. The controller owns GitHub writes.' ;;
esac
for arg in "$@"; do
  case "$arg" in
    --web|-w|--hostname*|--host*) fail 'Use the GitHub API without opening a browser or changing hosts.' ;;
  esac
done

# Enforce >= 60s polling interval on CI watches across direct agent-gh and Worker gh calls.
is_watch=false
if [ "${1:-}" = run ] && [ "${2:-}" = watch ]; then
  is_watch=true
elif [ "${1:-}" = pr ] && [ "${2:-}" = checks ]; then
  for arg in "$@"; do
    case "$arg" in
      --) break ;;
      --watch|--watch=true) is_watch=true; break ;;
    esac
  done
fi
if [ "$is_watch" = true ]; then
  watch_args=()
  found_interval=false
  pending_flag=''
  after_dd=false
  for arg in "$@"; do
    if [ "$after_dd" = true ]; then
      watch_args+=("$arg")
      continue
    fi
    if [ -n "$pending_flag" ]; then
      [[ "$arg" =~ ^[0-9]{1,9}$ ]] || fail 'CI watching requires a numeric --interval of at least 60 seconds.'
      if (( 10#$arg < 60 )); then
        watch_args+=("$pending_flag" 60)
      else
        watch_args+=("$pending_flag" "$arg")
      fi
      pending_flag=''
      found_interval=true
      continue
    fi
    case "$arg" in
      --)
        if [ "$found_interval" = false ]; then
          watch_args+=(--interval 60)
          found_interval=true
        fi
        after_dd=true
        watch_args+=("$arg")
        ;;
      --interval|-i)
        pending_flag=$arg
        ;;
      --interval=*)
        val=${arg#--interval=}
        [[ "$val" =~ ^[0-9]{1,9}$ ]] || fail 'CI watching requires a numeric --interval of at least 60 seconds.'
        if (( 10#$val < 60 )); then
          watch_args+=(--interval=60)
        else
          watch_args+=("$arg")
        fi
        found_interval=true
        ;;
      -i?*)
        val=${arg#-i}
        [[ "$val" =~ ^[0-9]{1,9}$ ]] || fail 'CI watching requires a numeric --interval of at least 60 seconds.'
        if (( 10#$val < 60 )); then
          watch_args+=(-i60)
        else
          watch_args+=("$arg")
        fi
        found_interval=true
        ;;
      *)
        watch_args+=("$arg")
        ;;
    esac
  done
  [ -z "$pending_flag" ] || fail 'CI watching requires a numeric --interval of at least 60 seconds.'
  if [ "$found_interval" = false ]; then
    watch_args+=(--interval 60)
  fi
  set -- "${watch_args[@]}"
fi

is_shim_file() {
  [ -f "$1" ] || return 1
  local line1='' line2=''
  {
    IFS= read -r line1 || true
    IFS= read -r line2 || true
  } < "$1" 2>/dev/null || return 1
  [[ "$line2" == '# harlan-agent-kit-shim:'* ]]
}

# Resolve the verified host binary before loading GH_TOKEN so no helper or
# PATH-installed shim can ever inherit the token.
readlink_bin=''
for tool_candidate in /usr/bin/readlink /bin/readlink; do
  if [ -x "$tool_candidate" ]; then
    readlink_bin=$tool_candidate
    break
  fi
done
self="${BASH_SOURCE[0]}"
if [ -n "$readlink_bin" ]; then
  self=$("$readlink_bin" -f "$self")
fi
real_gh=''
for binary in \
  /run/agent/host-tools/gh \
  "$HOME/.local/share/harlan-agent-kit/tools/bin/gh" \
  "$HOME/.local/share/harlan-agent-kit/shim-real/gh" \
  "$HOME/.local/bin/gh" \
  /usr/local/bin/gh \
  /usr/bin/gh \
  /bin/gh; do
  [ -x "$binary" ] || continue
  candidate=$binary
  if [ -n "$readlink_bin" ]; then
    candidate=$("$readlink_bin" -f "$binary")
  fi
  [ "$candidate" != "$self" ] || continue
  # Skip wrapper copies and the agent PATH shim.
  case "$candidate" in
    "$HOME/.local/share/harlan-agent-kit/github-bin/gh"|\
    "$HOME/.local/share/harlan-agent-kit/github-bin/agent-gh"|\
    "$HOME/.local/bin/agent-gh") continue ;;
  esac
  is_shim_file "$candidate" && continue
  real_gh=$candidate
  break
done
[ -n "$real_gh" ] || fail 'The GitHub CLI is missing.'

token_file="$HOME/.config/harlan-agent-kit/github-public-token"
[ -f "$token_file" ] && [ ! -L "$token_file" ] || fail "The public GitHub token is missing: $token_file"
[ "$(stat -c '%a:%u' "$token_file")" = "600:$(id -u)" ] || fail 'The public GitHub token needs owner-only access. Run chmod 600 on its file.'
gh_token=$(< "$token_file")
[[ "$gh_token" = github_pat_* ]] || fail 'Use a fine-grained token with Public repositories access and no account permissions.'
unset GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GH_DEBUG
GH_TOKEN="$gh_token" \
  GH_HOST=github.com \
  GH_PROMPT_DISABLED=1 \
  GH_CONFIG_DIR="$HOME/.config/harlan-agent-kit/gh-public" \
  exec "$real_gh" "$@"
