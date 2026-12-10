# UX Writing

Clear, actionable interface copy.

## Two-Tier Voice Split

Split copy into two registers so personality never slows down a task:

- **Plain Speech (default)**: Clear, literal wording across UI controls, pricing tables, docs, CLI output, and error messages.
- **Brand Voice (selective)**: Playful quips and personality only in hero lines, 404 pages, empty states, and release notes.

Never put humor in errors, billing flows, or destructive confirmations.

## Button Labels

Use specific verb-object pairs (`OK` → `Save changes`, `Submit` → `Create account`, `Yes` → `Delete 5 items`, `Cancel` → `Keep editing`). Name what destructive actions remove and state confirmation outcomes directly.

## Error Messages

Include three parts (what happened, why, how to fix) without blaming the user:

| Bad | Good |
|-----|------|
| Invalid input | Email address is invalid; include an `@` symbol |
| Error 403 | You do not have permission. Ask your admin for access |
| Something went wrong | Could not save. Check your connection and try again |

## Empty States

Use `<UEmpty>` to acknowledge the state, explain its value, and give one clear next action:

```vue
<UEmpty
  icon="i-lucide-inbox"
  title="No messages yet"
  description="When customers reach out, their messages appear here."
  :actions="[{ label: 'Import contacts', click: importContacts }]"
/>
```

## Microcopy & Internationalization

- **Loading**: Specific (`"Uploading 3 files..."`, never `"Loading..."`).
- **Confirmations**: Brief (`"Saved"`, never `"Your changes have been successfully saved"`).
- **Tooltips & Popovers**: Tooltips stay one line; longer definitions, data caveats, and formulas belong in a `?` popover, disclosure, or modal, never dumped inline on the page.
- **Links**: Standalone meaning (`"Read the migration guide"`, never `"Click here"`).
- **Pluralization & i18n**: Use proper plurals (`"3 items"`), ICU/i18n templates instead of string concatenation, locale-aware formats, zero text baked into images, and room for ~30% expansion (German).
- **Terminology**: One word per concept across every screen (`GLOSSARY.md`). Never ship walls of text in modals, bare error codes, or vague `"Are you sure?"` dialogs.
