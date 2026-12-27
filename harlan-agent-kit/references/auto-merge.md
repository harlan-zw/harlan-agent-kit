# Auto merge

Pulldemon reads the review and merge policy from the repository's [`.pulld.yaml`](pulld-defaults.md).
Harlan's repositories use `autoMergeLabel: harlan-agent-auto-merge`.
GitHub enforces required checks. The label gives no permission to merge manually.

## When to add the label

Only add the label when the change needs no judgement.
If implementation involved any unprompted taste or design decision, leave the label off.
Check the full diff against the current base and head commits.
If evidence is incomplete or the policy is unclear, leave the label off.

Eligible changes include

- comments with no behaviour change
- Markdown that nothing executes, such as a README or blog post
- dependency updates that meet the rules below
- formatting, lint fixes, or generated files with no behaviour change
- changelog or version bumps

Never label changes to source behaviour, public APIs, configuration, CI, authentication, authorization, payments, migrations, or user-visible copy.
Leave deletions and [Protected paths](#protected-paths) for Harlan.
If the scope changes, remove the label and check the full diff again.

## Protected paths

Leave these paths for Harlan. Check both sides of a rename.

- `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, and `REVIEW.md`, in any directory
- all files under `.github/`, `.claude/`, `.codex*/`, or `agent-context/`, in any directory
- `CODEOWNERS` at the root or in `docs/`
- `.gitattributes`, in any directory
- `.gitmodules` at the root

## Dependency updates

Only label routine patch and minor updates in owned repositories.
Treat prereleases, minor updates to `0.x`, and patches to `0.0.x` as major updates.
Check that only dependency versions, catalog versions, and their lockfile entries change.
Keep the same version range prefixes, registry sources, and lockfile settings.
If an update changes scripts or needs a migration, leave it for Harlan.
