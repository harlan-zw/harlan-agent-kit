# Build Workflow: Scope, Dev Server, Verification

Applies to Phase 2 and Phase 3. Build continuously in one session, then verify in the browser.

## Confirm Scope Before Coding

For multi-page or ambiguous requests, list planned pages, components, key interactions, and out-of-scope items in chat and confirm before coding. For unambiguous single-page builds or small polish passes, proceed directly.

## Dev Server Setup

Start once when ready to verify (skip if `$DEV_PID` is already running):

```bash
# 1. Allocate a free random port (retry up to 3 times)
for i in 1 2 3; do
  DEV_PORT=$(shuf -i 10000-65535 -n 1)
  ss -tln 2>/dev/null | grep -q ":$DEV_PORT " || break
  DEV_PORT=""
done
[ -z "$DEV_PORT" ] && { echo "Could not find free port"; exit 1; }

# 2. Start the matching dev command
DEV_LOG="${TMPDIR:-/tmp}/nuxt-dev-$DEV_PORT.log"
if [ -d playground ]; then
  ( pnpm dev:prepare && pnpm --filter '*-playground' dev --port $DEV_PORT ) > "$DEV_LOG" 2>&1 &
elif [ -f nuxt.config.ts ] || [ -f vite.config.ts ]; then
  pnpm dev --port $DEV_PORT > "$DEV_LOG" 2>&1 &
fi
DEV_PID=$!
trap "kill $DEV_PID 2>/dev/null" EXIT
echo "Dev server PID=$DEV_PID PORT=$DEV_PORT LOG=$DEV_LOG"

# 3. Wait for ready
timeout 90 bash -c "until curl -sf http://localhost:$DEV_PORT/ > /dev/null 2>&1; do sleep 2; done" \
  || { echo "Dev server failed to start"; tail -100 "$DEV_LOG"; exit 1; }
```

Scan `$DEV_LOG` after major edits and fix any build, SSR, or hydration error before continuing:

```bash
grep -nE '^\s*(\[error\]|\[warn\]|ERROR|WARN|✖|✘|Hydration |Cannot find|Failed to (resolve|compile))' "$DEV_LOG" \
  || echo "dev server log clean"
```

## Build Continuously

Build every requested page and component in the current session with consistent tokens and loading, empty, and error states. Never write job-state, checkpoint, or handoff JSON files, and never pause mid-build to ask for a fresh conversation.

## Verify the Finished Result in the Browser

Before browser work, read [browser](../../browser/SKILL.md). Verify against `http://localhost:$DEV_PORT/`:

1. Confirm HTTP 200, expected SSR HTML, and a clean `$DEV_LOG`.
2. Open affected routes in the browser (`agent-browser` or Chrome); verify zero console errors, broken images, or hydration warnings.
3. Exercise key interactions (navigation, forms, toggles, modals, async loading, empty, and error states).
4. Capture and visually inspect desktop (`1280px`) and mobile (`375px`) screenshots in every supported theme (light/dark). Check above-the-fold framing, horizontal overflow, readability, tap targets, and clean asset seams.
5. Run the subtraction pass: remove any element without a clear job, then re-verify.

If browser automation is unavailable, verify SSR HTML with `curl`, run lint and typecheck, and report what was not browser-verified.

## Optional Independent Review

Invoke `nuxt-frontend-review` only when the user requests an independent adversarial review.
