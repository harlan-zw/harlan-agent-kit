# Auto merge

One label decides who merges a pull request.

`harlan-agent-auto-merge` lets `harlan-github-agent` hand the pull request to GitHub's own auto-merge after a `READY` review. GitHub performs the merge once its branch protection is satisfied. Without the label, Harlan merges it.

The label never changes whether a pull request is reviewed. Automated review runs either way.

## When to add the label

Add it for a change with no judgement in it:

- comments or wording inside non-Markdown files, with no behaviour change
- Markdown that nothing executes: a README, docs, or a blog post
- dependency bump or lockfile refresh
- formatting, lint autofix, or generated file refresh
- changelog or version bump

Never add it for a change a reviewer must judge: source behaviour, public API, configuration, CI workflow, authentication, authorization, payments, data migrations, deletes, or user-visible copy.

Markdown an agent reads as instructions is source behaviour. That covers Skills, `agent-context/`, `CLAUDE.md`, `AGENTS.md`, `GLOSSARY.md`, `REVIEW.md`, and `.github` issue or pull request templates. A change there alters what every agent does in every repository, so Harlan merges it. The service enforces this: see [Protected paths](#protected-paths).

When unsure, leave it off. A missing label costs one human merge. A wrong label ships an unreviewed change.

Remove the label when a pull request grows past the change it was added for.

## Protected paths

Auto merge never merges a pull request that changes a Protected path. This holds in every scope: `labelled`, `every`, and `contained`. The label never overrides it. A `Contained` Merge risk never overrides it either.

The Protected paths are fixed in code. A repository cannot change them.

- `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, and `REVIEW.md`, in any directory
- every file under `.github/`, `.claude/`, `.codex*/`, or `agent-context/`, in any directory. This covers CI workflows and `.github/CODEOWNERS`.
- `CODEOWNERS` at the root or in `docs/`
- `.gitattributes`, in any directory
- `.gitmodules` at the root

An edit, an add, and a delete of a Protected path count. A rename away from one counts too, unless GitHub sends no patch for the file, as for a binary file.

Before the handover, the service asks GitHub to compare two exact commits: the last observed base branch commit and the reviewed head commit. Both SHAs bind the result, so a list from another head or base never counts. A new base commit gets a new comparison, because it can move the merge base. If the comparison is unavailable or empty, the pull request waits for Harlan. GitHub lists at most 300 files in one comparison, so a list of 300 may be incomplete, and that pull request waits for Harlan too.

The check runs before each handover. After GitHub's auto-merge takes over, a later base commit is not checked again.

GitHub's comparison carries no file mode. So the service cannot see a symlink or a submodule pointer bump outside these paths. A change to `.gitmodules` still catches a submodule that is added or removed.

## Dependency updates

The dependency-updates Routine files up to two issues for each repository: one for minor and patch updates, and one for major updates. A `0.x` minor, a `0.0.x` patch, and a prerelease count as major. Only the minor and patch pull request can qualify for the label. An open issue of one kind never stops a Candidate of the other kind. A combined issue from before the split holds both kinds until it closes.

The controller adds the label itself to a pull request from the dependency-updates Routine. It reads the published commit, never the Agent's description. It adds the label only when all of these hold:

- Every issue the pull request closes came from the dependency-updates Routine.
- The repository is `owned`.
- Every changed file is a modified `package.json`, `pnpm-lock.yaml`, or `pnpm-workspace.yaml`.
- A `package.json` changes only versions in `dependencies`, `devDependencies`, or `optionalDependencies`. A `pnpm-workspace.yaml` changes only versions in `catalog` or `catalogs`.
- Each changed version is a plain `x.y.z`, with the same `^`, `~`, or no prefix, and moves forward inside its major. A `0.x` minor and a `0.0.x` patch count as major.
- In `pnpm-lock.yaml`, the resolved version of each importer's direct dependency follows the same rule. Lockfile settings stay equal, and each new or changed package resolves from the registry with only an integrity hash. A lockfile refresh alone is checked the same way.

Otherwise the pull request publishes without the label. The Task evidence says why in one sentence. The Review still runs, and the bar for a labelled pull request still applies at merge time.

## Merge risk

A repository on `auto_merge.pull_requests: contained` does not need the label for a low risk code change. Every Review returns a Merge risk, and a `Contained` verdict merges on its own.

| Verdict | Means | Goes to |
| --- | --- | --- |
| `Contained` | a mistake costs one revert commit | Auto merge |
| `Reviewable` | a person should read it | Harlan |
| `Sensitive` | a mistake is expensive or hard to undo | Harlan |

Two independent answers produce it and the more dangerous wins, so `Contained` needs both. The controller computes a floor from the changed paths and counts. The Review Agent claims the rest from the diff, which is the only part that sees blast radius.

A Protected path is always `Sensitive`, and a repository cannot widen its own path list to cover one.

This changes what the label is for, on those repositories. The label used to be the only way a pull request merged itself. It is now an override a person applies when they have read the change and disagree with the verdict. The controller also applies it to a clean dependency update, as [Dependency updates](#dependency-updates) describes. Set `merge_risk.label_overrides_risk: false` to stop even that beating a `Sensitive` verdict. The label never beats a [Protected path](#protected-paths), whatever this setting says.

Merge risk routes the merge and never the Review. Every tracked pull request is still reviewed.

## Repository scope

A repository can set its own bar for labelled pull requests:

```yaml
- github: nuxt-modules/sitemap
  auto_merge:
    pull_requests: labelled
    minimum_confidence: 100
```

Without `minimum_confidence`, a labelled pull request clears the service-wide bar. Set a higher bar on a repository other people depend on, and a lower one on a site where a revert is cheap.

A repository can widen Auto merge from labelled pull requests to every pull request:

```yaml
- github: harlan-zw/melbjs-clone
  auto_merge:
    pull_requests: every
    minimum_confidence: 80
```

With `pull_requests: every`, no label is needed and the repository's own `minimum_confidence` replaces the service-wide one. Every other condition below still holds: owned repository, trusted author, published `READY` review for the exact head commit, no open finding. The block requires an owned repository with `pr_review: true`.

Use it only where a wrong merge costs little, such as a demo site. Leave it off every repository Harlan would want to read first. Without the block, or with `pull_requests: labelled`, the label decides.

## When the service hands over

The service enables GitHub auto-merge on a labelled pull request only when every
condition holds:

1. Auto merge is enabled in the service configuration.
2. The repository owner matches the authenticated GitHub login.
3. The pull request author is a trusted author for that repository.
4. Automated review returned `READY` for the exact current head commit.
5. Review confidence meets the configured minimum: the repository's own with `pull_requests: every`, else `auto_merge.minimum_confidence`.
6. The pull request is open, is not a draft, and GitHub reports it mergeable.
7. A complete comparison of the observed base commit and the exact head commit changes no [Protected path](#protected-paths).
8. No conflict resolution pushed the exact head commit with a check failing outside the merge. CI may never run that check, so a green head does not clear it. A later head commit does.

The handover pins the reviewed head commit as `expectedHeadOid`, so GitHub
cancels its own auto-merge when a new commit lands. A review can never merge a
commit it did not read.

GitHub refuses auto-merge on a pull request with nothing left to wait for, which
is what a repository with no required checks looks like. The service then merges
at the same pinned head commit, because GitHub has already said every
requirement it knows about is met.

Everything else waits for Harlan.

## When Auto merge holds

A candidate is a pull request with the label, or any pull request in a repository on `every` or `contained`.
If a candidate head has a published `READY` review and Auto merge still holds it, the service records why.

- It records one `auto_merge_hold` workflow event for each head commit and reason.
- A later check of the same head and reason records nothing.
- A merge records nothing. A pull request outside Auto merge records nothing.
- The record keeps a fixed reason name, such as `BelowConfidence` or `ProtectedPath`.
- It never keeps the reason text, because that text can name a path, a GitHub error, or review prose.
- For an unlabelled head, it also records whether the label alone would have merged it.

Trial 9 of the weekly trial report reads these records. Each week, it counts the heads newly held, the heads for each reason, and the heads held only by the confidence bar or only by the label. A head counts once for each reason. The trial only measures. It never changes what Auto merge merges.

## Label

```bash
gh label create harlan-agent-auto-merge --color 0e8a16 --description "Lets harlan-github-agent merge this after a READY review"
```

Pulld defaults to `pulld:auto-merge`. Set `autoMergeLabel: harlan-agent-auto-merge` in each Harlan repository's root `.pulld.yaml`. See [Pulld personal defaults](pulld-defaults.md).
