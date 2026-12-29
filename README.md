<p align="center">
  <a href="https://github.com/harlan-zw/harlan-agent-kit">
    <img src=".github/banner.png" alt="harlan-agent-kit banner" width="100%">
  </a>
</p>

<h1>harlan-agent-kit</h1>

> 🤖 My agent kit for Nuxt and TypeScript work. Skills, Hooks, and a service that works my [GitHub](https://github.com) repos on its own.

It installs as a [Claude Code](https://claude.com/code) plugin. Codex reads the
same directory and picks up the Skills.

<p align="center">
<table>
<tbody>
<td align="center">
<sub>Made possible by my <a href="https://github.com/sponsors/harlan-zw">Sponsor Program 💖</a><br> Follow me <a href="https://twitter.com/harlan_zw">@harlan_zw</a> 🐦 • Join <a href="https://discord.gg/275MBUBvgP">Discord</a> for help</sub><br>
</td>
</tbody>
</table>
</p>

> [!IMPORTANT]
> These are my defaults, not general advice. Fork it and change what you disagree with.

## Features

- 🎨 **Nuxt frontends**: Build on Nuxt UI v4+, then review the result by running it, not by reading it
- 🧠 **Architecture review**: Separate rubrics for a Nuxt app and a plain TypeScript package
- 📦 **Package conformance**: One pass over workspace catalogs, [ESLint](https://eslint.org), [Vitest](https://vitest.dev), CI, and playgrounds
- ✍️ **Writing**: PRs, changelogs, tweets. Plus a pass that strips the AI tells back out
- 📋 **Triage**: Issues, open pull requests, [Sentry](https://sentry.io), and the inbox
- 🪝 **Hooks** keep agents on [pnpm](https://pnpm.io) and [Worktrunk](https://github.com/max-sixty/worktrunk). Claude Code also lints files after edits.
- 🤖 **GitHub agent**: A local service that opens the work on issues and PRs while I do something else

## How I use it

I keep my main checkout clean. Every task gets its own worktree with [Worktrunk](https://github.com/max-sixty/worktrunk). The [`pr` Skill](./harlan-agent-kit/skills/pr/SKILL.md) tells the agent to run [`check`](./bin/check) before pushing. It runs lint, typecheck and tests in parallel. The Plugin does not block a commit or push if the agent skips `check`.

The other part runs on its own. I've got [a service](./packages/harlan-github-agent/README.md) on my machine that checks my repos, finds an issue or pull request that's been sitting there, and gives it to [Codex](https://developers.openai.com/codex/sdk/) or [opencode](https://opencode.ai). It reviews the thing but [can't touch the code](./harlan-agent-kit/skills/adversarial-review/SKILL.md). If it finds something real, a second agent does the fix, then the whole thing gets reviewed again. I don't want the same agent marking its own homework.

The bit I still have to do is read all of it. That's the slow part, not the agents. So I make them show me something first: a test that was failing and now passes, a typecheck, or for frontend work [the page running in a browser](./harlan-agent-kit/skills/nuxt-frontend-review/SKILL.md). [Small stuff like dependency bumps](./harlan-agent-kit/references/auto-merge.md) merges without me. If there's a real decision in it, it waits.

## Get Started

### Claude Code

```bash
/plugin marketplace add harlan-zw/harlan-agent-kit
/plugin install harlan-agent-kit
```

Install a local checkout instead when you are changing the plugin:

```bash
/plugin install /path/to/harlan-agent-kit
```

Run `pnpm sync:context` on every managed host to install the agent PATH shims (`~/.local/bin/gh`, `~/.local/bin/himalaya`) that enforce public GitHub read routing, 60-second CI watch polling, pull request body invariants, and read-only email access across agent sessions.

### Codex

Codex installs the nested plugin directory, [`harlan-agent-kit/`](./harlan-agent-kit), from this checkout's marketplace.

```bash
codex plugin marketplace add "$PWD"
codex plugin add harlan-agent-kit@harlan-agent-kit
```

The plugin carries the Skills. Codex copies it into its cache, and `pnpm sync:context` refreshes that copy.
The guards run as user hooks from `~/.codex/hooks.json`, which `pnpm sync:context` writes. Trust them once in `/hooks`, or in **Settings > Hooks** in the desktop app.
Codex trusts a plugin hook against the whole plugin, so a plugin hook would need review after every kit change. A user hook keeps its trust until its definition or position changes. `pnpm sync:context` and `pnpm check:context` name any hook that Codex skips.

### GitHub Copilot app

Run `pnpm sync:context` from this checkout on the machine running the app.
It links the personal Skills from the stable checkout at `~/pkg/harlan-agent-kit`
into `~/.copilot/skills` and renders the shared CLI instructions into
`~/.copilot/copilot-instructions.md`. It refuses conflicting Skills or an
unmanaged instructions file instead of replacing them. Run `pnpm check:context`
to check for drift. Removed Skills' old links are not deleted automatically.
The sync migrates the marked snapshot installed before this sync was available.

The app also discovers portable Skills installed in `~/.agents/skills` by
`pnpm sync:skills`. Start a new session to pick up changed instructions; reload
Skills or start a new session after changes. App instructions in **Settings >
Sessions** are separate; verify CLI instruction discovery in a new app session.
The sync targets the default `~/.copilot` location,
not a custom `COPILOT_HOME`, and applies to local sessions on that host.
Cloud and remote sessions need their own configuration. Copilot hooks are not
installed: the Claude and Codex hook protocols are different. The Git hook and
PATH shims installed by `sync:context` still apply where the host uses them.
See GitHub's [app customization](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app)
and [CLI instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions) documentation.

## Skills

Personal Skills live in [`harlan-agent-kit/skills/`](./harlan-agent-kit/skills).
On the desktop, `pnpm sync:context` links personal Skills into OpenCode and Copilot from the same checkout.
Use `pnpm check:context` to find missing or changed links. The sync preserves unrelated Skills.
Portable Skills come from [Brundlefly](https://github.com/harlan-zw/brundlefly) and [Ripast](https://github.com/harlan-zw/ripast).
The [Ripast skill](https://github.com/harlan-zw/ripast/blob/main/packages/cli/skills/ripast/SKILL.md) lives in Ripast's repository.
The declaration pins its source commit.
Run `pnpm sync:skills` to install the declared Skills through skilld.
Use a skilld CLI that supports `skilld sync`.
Brundlefly delivery uses verified skilld artifacts from its public repository.
The command preserves unrelated installed Skills and refuses name conflicts.
It adopts existing links only when their files match the pinned source.
Run `pnpm check:skills` to check installed content, targets, and required Skills.
Skills reach Codex, Claude Code, and OpenCode through the same declaration.
The dedicated store lives at `~/.local/share/harlan-agent-kit/skilld`.
The existing skilld store keeps its files.
Service updates run the same restore before starting workers on either host.

| Brundlefly Skill | Use |
| --- | --- |
| `im-part-human` | Edit prose while preserving facts and voice. Replaces `im-not-a-fly`, `write-human`, and `humanize-writing`. |
| `technical-guide` | Research and verify individual technical articles. |
| `release-notes` | Write release notes that help readers decide whether to upgrade and understand required changes. |
| `im-not-a-human` | Compress agent text while preserving its meaning. Replaces `im-a-fly` and `agentify-text`. |
| `pull-request-summary` | Check a pull request description before `pr` posts it. |
| `glossary` | Create or audit GLOSSARY.md for names and vocabulary drift. |
| `copywriting` | Create or audit COPY.md for voice and canonical wording. |

[`skilld.json`](./.skills/skilld.json) declares exact sources, Agent targets, and required Skills.
The `pr` Skill uses Brundlefly's `pull-request-summary` to check the description. The `pr` Skill handles opening and updating the pull request.
`content-refresh` coordinates collections and uses `technical-guide` for each technical article.
Brundlefly's [`release-notes`](https://skilld.dev/gh/harlan-zw/brundlefly/release-notes) owns release text and its evidence.
The declaration installs it alongside the other portable writing Skills.
The personal kit does not bundle this Skill in its marketplace package. Run `pnpm sync:skills` from this checkout.

| Skill | Description |
|-------|-------------|
| [`adversarial-review`](./harlan-agent-kit/skills/adversarial-review/SKILL.md) | Review a pull request, send findings to Repair, and report the result on GitHub |
| [`lab`](./harlan-agent-kit/skills/lab/SKILL.md) | Build multi-variant mockups of pages, features, components, or brand directions inside the real Nuxt app |
| [`browser`](./harlan-agent-kit/skills/browser/SKILL.md) | Select Chrome identities, use prompt-free debugging, and clean up task tabs |
| [`community-replies`](./harlan-agent-kit/skills/community-replies/SKILL.md) | Find Reddit and X threads worth a reply, vet each venue's rules, and draft replies to post by hand |
| [`content-refresh`](./harlan-agent-kit/skills/content-refresh/SKILL.md) | Refresh articles through verified sources, reviewed briefs, screenshots, and publication checks |
| [`email-triage`](./harlan-agent-kit/skills/email-triage/SKILL.md) | Review inbox email with [Himalaya](https://github.com/pimalaya/himalaya) and propose actions |
| [`email-usage`](./harlan-agent-kit/skills/email-usage/SKILL.md) | Choose email addresses, Himalaya accounts, and mail permissions |
| [`harlan-github-agent`](./harlan-agent-kit/skills/harlan-github-agent/SKILL.md) | Drive or diagnose the local GitHub service |
| [`i-dont-know-just-keep-working`](./harlan-agent-kit/skills/i-dont-know-just-keep-working/SKILL.md) | Find related gaps, bugs, and improvements, then rank next steps by impact, effort, and confidence |
| [`improve-ts-pkg-architecture`](./harlan-agent-kit/skills/improve-ts-pkg-architecture/SKILL.md) | Find architecture improvements in a TypeScript package |
| [`issue-triage`](./harlan-agent-kit/skills/issue-triage/SKILL.md) | Rank open issues by impact and difficulty |
| [`nuxt-frontend-design`](./harlan-agent-kit/skills/nuxt-frontend-design/SKILL.md) | Build and polish Nuxt UI v4+ pages and design systems |
| [`nuxt-frontend-review`](./harlan-agent-kit/skills/nuxt-frontend-review/SKILL.md) | Run a Nuxt frontend and check it against its contract |
| [`nuxt-improve-codebase-architecture`](./harlan-agent-kit/skills/nuxt-improve-codebase-architecture/SKILL.md) | Find Nuxt-native architecture improvements |
| [`nuxt-4-minors-migration`](./harlan-agent-kit/skills/nuxt-4-minors-migration/SKILL.md) | Move a Nuxt 4 site to the latest 4.x release with compatibility version 5, and migrate what the minors changed. Also roll sites out to a Nuxt 5 prerelease with Nitro 3 |
| [`pkg-conform`](./harlan-agent-kit/skills/pkg-conform/SKILL.md) | Conform or scaffold a TypeScript package or Nuxt module |
| [`plan-ceo`](./harlan-agent-kit/skills/plan-ceo/SKILL.md) | Challenge scope and strategy before anyone writes code |
| [`pr`](./harlan-agent-kit/skills/pr/SKILL.md) | Create or update a pull request from current work |
| [`pr-lens`](./harlan-agent-kit/skills/pr-lens/SKILL.md) | Draw a change as animated architecture and data-flow diagrams with [PR Lens](https://prlens.dev) |
| [`pr-triage`](./harlan-agent-kit/skills/pr-triage/SKILL.md) | Review, fix, and prioritize open pull requests in your repositories |
| [`daily-checkin`](./harlan-agent-kit/skills/daily-checkin/SKILL.md) | Run nuxt-checkin and interpret site prompt items |
| [`dependency-updates`](./harlan-agent-kit/skills/dependency-updates/SKILL.md) | Attempt weekly dependency updates, including majors, in one pull request |
| [`ci-review`](./harlan-agent-kit/skills/ci-review/SKILL.md) | Review CI warnings and errors, then propose verified repairs |
| [`seo-review`](./harlan-agent-kit/skills/seo-review/SKILL.md) | Triage a Site's NuxtSEO actions and repair the ones the code owns |
| [`vitals-review`](./harlan-agent-kit/skills/vitals-review/SKILL.md) | File a Site's poor field vitals and persistent lab drops from NuxtSEO, then repair them |
| [`sentry-checkin`](./harlan-agent-kit/skills/sentry-checkin/SKILL.md) | Triage open Sentry issues and repair them with verified PRs |
| [`take-ownership`](./harlan-agent-kit/skills/take-ownership/SKILL.md) | Finish delivery, reconcile loose ends, and clean task-owned Git state |
| [`ts-design-patterns`](./harlan-agent-kit/skills/ts-design-patterns/SKILL.md) | Apply the Effect-inspired TypeScript design principles |
| [`tweet`](./harlan-agent-kit/skills/tweet/SKILL.md) | Find tweet ideas, plan launch posts, and draft tweets with visuals |
| [`unit-tests`](./harlan-agent-kit/skills/unit-tests/SKILL.md) | Write or review unit tests through exported behavior |

## Hooks

Claude Code reads the hooks from [`.claude-plugin/plugin.json`](./harlan-agent-kit/.claude-plugin/plugin.json).
Codex reads `~/.codex/hooks.json`, which `pnpm sync:context` renders from
[`hooks/codex.json`](./harlan-agent-kit/hooks/codex.json).
`pnpm test:codex-hooks` fails when its Bash guards differ from the Claude manifest.

| Event | Hook | Description |
|-------|------|-------------|
| SessionStart | [`session-start.sh`](./harlan-agent-kit/hooks/session-start.sh) | Detect the project type, print the Git state |
| PreToolUse (Bash) | [`pnpm-only.sh`](./harlan-agent-kit/hooks/pnpm-only.sh) | Rewrite leading `npm` and `yarn` to `pnpm`, and `npx` to `pnpm dlx` |
| PreToolUse (Bash) | [`wt-only.sh`](./harlan-agent-kit/hooks/wt-only.sh) | Keep every worktree owned by `wt` |
| WorktreeCreate | [`wt-worktree-create.sh`](./harlan-agent-kit/hooks/wt-worktree-create.sh) | Create Claude Code worktrees with `wt`, from the caller's HEAD |
| WorktreeRemove | [`wt-worktree-remove.sh`](./harlan-agent-kit/hooks/wt-worktree-remove.sh) | Remove them with `wt`, never with force |
| PreToolUse (Bash) | [`cf-d1-routing.sh`](./harlan-agent-kit/hooks/cf-d1-routing.sh) | Send remote D1 queries to `cf`, which keeps its login when the wrangler login expires |
| PreToolUse (Bash) | [`gh-event-listen.sh`](./harlan-agent-kit/hooks/gh-event-listen.sh) | Steer pull request polling (`gh pr checks --watch` and `sleep` loops) to `gh event listen` |
| PreToolUse (Bash) | [`irreversible-only.sh`](./harlan-agent-kit/hooks/irreversible-only.sh) | Deny `git reset --hard`, `git clean -f`, stash deletion, forced pushes without a lease, and package publishing |
| PostToolUse (Write, Edit) | [`eslint.sh`](./harlan-agent-kit/hooks/eslint.sh) | Autofix lint on the file that changed |

Two more scripts run outside the hook events:
[`check.sh`](./harlan-agent-kit/hooks/check.sh) runs the configured project
checks, and [`check-config.sh`](./harlan-agent-kit/hooks/check-config.sh) reads
the per-project config the others source.

Turn a hook off for one project with `.claude/hooks.json`.
This does not affect `irreversible-only`:

```json
{
  "disabled": ["eslint", "cf-d1-routing"]
}
```

## GitHub Agent

[`packages/harlan-github-agent`](./packages/harlan-github-agent/README.md) is a
local service. It watches my repositories, runs Agents on the issues and pull
requests it finds, and shows the result on a dashboard. Reviews are read only,
and every material finding goes to a fresh Repair Agent, so nothing merges on
the reviewer's own word.

```bash
pnpm service:status    # Show the service state
pnpm service:update    # Rebuild and restart
```

[Pulld](https://github.com/harlan-zw/pulld) runs standalone pull request reviews and automations via `.github/workflows/pulld.yml` and the Pulld relay.

## Reference

The Skills defer to these when the rules get long:

- [Worktree isolation](./harlan-agent-kit/references/worktree-isolation.md), how `wt` owns every worktree
- [Auto-merge](./harlan-agent-kit/references/auto-merge.md), what the agent may merge without me
- [Pulld personal defaults](./harlan-agent-kit/references/pulld-defaults.md), relay URL, fleet list, label override, and driver config
- [Code comments](./harlan-agent-kit/references/code-comments.md), when a comment earns its line

Design notes for the service live in [`docs/plans/`](./docs/plans).

## Development

No build step for the plugin itself: [bash hooks](./harlan-agent-kit/hooks) plus
[markdown Skills](./harlan-agent-kit/skills). The service in `packages/` does
build.

```bash
pnpm install
check                 # Parallel lint, typecheck, and test
pnpm lint:fix         # ESLint autofix
pnpm check:context    # Check the shared agent context for drift
pnpm release patch    # Bump the version, tag it, push it
```

## Sponsors

<p align="center">
  <a href="https://raw.githubusercontent.com/harlan-zw/static/main/sponsors.svg">
    <img src='https://raw.githubusercontent.com/harlan-zw/static/main/sponsors.svg'/>
  </a>
</p>

## License

Licensed under the [MIT license](./LICENSE.md).
