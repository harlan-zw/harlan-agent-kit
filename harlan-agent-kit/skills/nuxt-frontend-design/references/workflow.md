# Build Workflow: Scope, Dev Server, Verification

Applies to Phase 2 and Phase 3. Build continuously in one session, then verify the finished result in the browser.

## Confirm Scope Before Coding

For multi-page or ambiguous requests, list the planned pages, components, key interactions, and out-of-scope items in chat and confirm with the user before writing code.

For unambiguous single-page requests or small polish passes, proceed directly without writing a contract file.

## Dev Server Setup

Start the dev server once when you are ready to smoke-test and verify. Skip this step if `$DEV_PID` is already running in this shell.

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

Scan the dev server log for Nuxt and Vite error markers after major edits:

```bash
grep -nE '^\s*(\[error\]|\[warn\]|ERROR|WARN|✖|✘|Hydration |Cannot find|Failed to (resolve|compile))' "$DEV_LOG" \
  || echo "dev server log clean"
```

Fix any matched build, SSR, or hydration error before continuing.

## Build Continuously

Build all requested pages and components in the current session. Keep token usage, state handling (loading, empty, error), and interaction quality consistent across pages.

Do not write job-state files, per-page checkpoint files, or handoff JSON. Do not stop after page 1 to ask for a fresh conversation or an intermediate review.

## Verify the Finished Result in the Browser

Before browser work, read [browser](../../browser/SKILL.md).

Verify the finished pages against the running dev server (`http://localhost:$DEV_PORT/`):

1. Confirm each affected route returns HTTP 200 with expected SSR HTML and a clean dev server log.
2. Open the affected routes in the browser (`dev-browser` or Chrome) and check for console errors, broken images, or hydration warnings.
3. Exercise key interactions (navigation, form submits, toggles, modals, async loading, empty, and error states).
4. Capture and visually inspect screenshots at desktop (`1280px`) and mobile (`375px`) viewports in both light and dark modes (when supported). Open each screenshot to verify above-the-fold framing, horizontal overflow, readable text, tap targets, and clean asset seams.
5. Run the subtraction pass: remove any element that has no clear job, then re-check the rendered page.

If browser automation is unavailable, verify SSR HTML with `curl`, run project lint and typecheck, and state clearly what was not browser-verified.

## Optional Independent Review

Invoke `nuxt-frontend-review` only when the user asks for an independent adversarial review. Do not require a review pass after every build.
