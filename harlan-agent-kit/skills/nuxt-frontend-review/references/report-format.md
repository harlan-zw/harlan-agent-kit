# Report and Verdict Formats

## Finding format

```
#### [HARD REJECT] {category}: {description}
- **File**: `{path}:{line}`
- **Evidence**: {what you found}
- **Criterion violated**: {ID if applicable}

#### [RUBRIC] {category}: {description}
- **File**: `{path}:{line}`
- **Evidence**: {what you found}
```

## Presented verdict

Verdict as a single word at the top.

```
## {PASS|FAIL|PARTIAL}

**URL:** http://localhost:$REVIEW_PORT/{path}

### Acceptance Criteria (if supplied)
✅ PASS [C1]: {criterion}: {evidence}
❌ FAIL [C2]: {criterion}: {what is wrong}
⚠️ PARTIAL [C3]: {criterion}: {what is missing}

### Issues Found (if FAIL)
{finding blocks}

### What I verified
- {server starts and returns 200}
- {screenshot checks}
- {axe accessibility violations: {N}}
- {mobile emulation at 375px: {result}}

### Testing checklist
1. [ ] {specific interaction}: {what should happen}
...

### Areas I am less confident about
- {anything unverified}

### Next steps
{concrete next action based on verdict}
```

**If FAIL or PARTIAL:**
> Fix the listed `[HARD REJECT]` and `[RUBRIC]` items (for example with `/nuxt-frontend-design`), then re-run `/nuxt-frontend-review` for a differential re-review of the fixed areas and adjacent views.

**If PASS:**
> All criteria met. Ready to ship, or run `/nuxt-frontend-design polish` to refine further.

Call out design-system-level issues separately: "The contrast issues are design system tokens, not page code. Fix the tokens in `main.css` or `app.config.ts` before editing page code."

## Checklist rules

- Specific: "Click 'Save' with an empty form", not "test the form".
- Every item states the expected result.
- Happy path first, then edge cases.
- Include dark mode if anything visual changed, mobile if layout was touched.
- Cover each supplied criterion plus risky edge cases.
- List each affected route URL.
