# Harlan GitHub Agent

Local service for Harlan's selected [GitHub](https://github.com) repositories.

Current:

- finds repositories from the GitHub App installation and checks their local Git checkouts
- [SQLite](https://sqlite.org) state and review history
- review history with findings, check results, and GitHub comments
- approval for outside contributors' issues applies to the current version of the issue
- review and fix approvals tied to the current head commit
- approved issue work resumes the triage agent session and opens a pull request ready for review
- completed issue triage posts one self identified comment and updates it on reruns
- read-only Review, followed by a fresh Repair Agent that receives every finding it must fix
- a new Review after each push from Repair
- separate Baseline repair pull requests when default branch CI fails
- fixed cutoff date for old issues
- bounded GitHub polling with retry backoff
- optional GitHub webhooks on a separate port request a fresh read from GitHub
- authenticated [H3](https://h3.dev) and [srvx](https://srvx.h3.dev) dashboard
- safe merge conflict commits and pushes
- two agent providers: [Codex](https://developers.openai.com/codex/sdk/) and [opencode](https://opencode.ai). Set `agent.provider` to `codex` or `opencode`
- Codex uses `gpt-6.2-sol` with high reasoning for adversarial review, and `gpt-6.1-sol` with medium reasoning for other work
- the opencode profile runs `opencode-go/beam-free` at the high reasoning effort for every role
- switch the Agent provider, model, and reasoning effort from the dashboard or the tray, with no restart
- `Automatic` Agent selection picks the provider with capacity left, and keeps a reserve of each published window for your own terminal
- opencode answers on OpenCode Go with `opencode-go/beam-free` by default, and reads the GLM Coding Plan live quota when you select a `zai-coding-plan/` model
- one global limit of three active agents across reviews, issue work, and pull request fixes
- cancel running or queued Tasks from the dashboard
- read-only public issue watches outside the GitHub App installation
- conflict fixes push only when the pull request head commit still matches
- repair commits push only when the approved head commit still matches

Still to build: Claude reviews, pull request conformance, and deployment ownership.

## Run

For native Codex, Claude Code, and opencode terminals, follow [Local Agent terminals](../../docs/agent-terminal.md).
That guide covers local builds, pairing, shared host capacity, and safe removal.
The configuration below starts the GitHub maintenance Service.

Copy `config.example.yml` outside a repository, then restrict it:

```bash
chmod 600 /absolute/path/to/harlan-github-agent.yml
chmod 600 /absolute/path/to/github-app-private-key.pem
codex login          # Codex provider only
codex login status   # Codex provider only
opencode auth list   # opencode provider only
wt --version
pnpm --filter harlan-github-agent dashboard:build
pnpm --filter harlan-github-agent exec node --experimental-strip-types src/cli.ts --config /absolute/path/to/harlan-github-agent.yml
```

The repository owns the Worktrunk configuration and the safe environment file manifest.
Use these commands from the repository root:

```bash
pnpm worktrunk:update                  # Install Worktrunk configuration locally
pnpm service:hogwild:sync-worktrunk   # Install it on Hogwild
pnpm service:hogwild:sync-env         # Copy declared environment files to Hogwild
pnpm service:hogwild:update           # Sync everything, update, then restart; paired files or --reason only
```

Environment files move one way from the desktop checkouts.
Git stores only their paths.
The sync rejects missing files, unsafe symlinks, untrusted paths, and files that Git does not ignore.

The dashboard denies framing. If another page must frame it, list its origin in `server.frame_ancestors`: HTTPS, or `http://localhost` with a port.

Save the dashboard password in `dashboard-password` beside the config file. Use at least 32 bytes and restrict the file to mode `600`.
The password is the machine credential. The control CLI, the desktop client, and terminal controllers send it as Basic auth.
Browsers never use it.

Browsers sign in with a Passkey only. Each browser address keeps its own Passkeys, so add one Passkey per address.
To add the first Passkey, run this on the Service host:

```bash
harlan-github-agent pair --origin https://your-tailnet-host.ts.net
```

The command prints a pairing link. Open it in the browser that should hold the Passkey.
The link works once and expires after five minutes. Keep it private.
The link opens `Add a Passkey`. It can add one Passkey and nothing else.
After you add the Passkey, the browser is signed in.
Use `Sign in with Passkey` on later visits.

If you lose every Passkey, open a new pairing link from the host.
To add a Passkey from another device, open a new pairing link, or select `Manage Passkeys` while signed in.
The Service refuses to remove the last Passkey of an address.
Removing a Passkey revokes its signed-in sessions. Signing out closes authenticated browser streams.
The Service stores Passkeys, pairing links, and opaque sessions in private SQLite files beside its configured database.
Passkeys remain available after a restart. An address with no Passkey still starts, and the Service logs the `pair` command to run.

If a public proxy rewrites the private address, configure its exact browser address explicitly:

```yaml
server:
  browser_origins: [https://agent.example.com]
```

Configure one public address. Its Passkeys remain separate from the private address.
Run `harlan-github-agent pair --origin https://agent.example.com` to add its first Passkey.
The public proxy must set `X-Harlan-Agent-Ingress: public` and preserve the existing trusted Host and Origin mapping.
The public address refuses Basic auth and refuses terminals unless you enable them explicitly.

Enable public terminals with persistent storage and private Agent sessions:

```yaml
server:
  browser_origins: [https://agent.example.com]
  agent_sessions: true
  public_terminal_sessions: true
```

Open `/sessions` at the public address, or select Sessions from the Board.
Public terminals use the public browser session and run on Hogwild.
The proxy must forward terminal HTTP and [WebSocket](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket) paths with the trusted ingress headers.
Desktop session routes and pull request diffs remain private.
Terminal diffs show only the authenticated Agent session's Worktree.

Configure your normal global Git profile before starting. The controller uses its identity and commit-signing settings for every commit it creates.

Install the configured GitHub App only on selected repositories. `github.allowed_owners` is the first remote boundary. The service ignores public installations from every other GitHub owner. It then matches allowed repositories to trusted checkouts under `~/pkg` and `~/sites`. Optional repository entries override default policy.

Every tracked pull request authored by `harlan-zw` enters review without approval. An outside contributor receives one automated instruction comment. Adding `harlan-agent-review` approves only the named head commit. The service removes the label after saving the approval.

Every tracked pull request is reviewed. The `harlan-agent-auto-merge` label decides who merges the result. With the label, the service merges the pull request itself after a `READY` review at or above `auto_merge.minimum_confidence`. Without it, the pull request waits for Harlan. The agent that opens a pull request adds the label only when the change carries no judgement, for example a dependency bump. Auto merge stays off until `auto_merge.enabled` is true, and it covers owned repositories and trusted authors only. A repository block can set `auto_merge.pull_requests: every` with its own `minimum_confidence` to merge every trusted pull request without the label, for a demo site where a wrong merge costs little.

A repository can instead set `auto_merge.pull_requests: contained`, which lets a low risk code change merge on evidence rather than on a label. Every Review returns a Merge risk: `Contained` when a mistake costs one revert commit, `Reviewable` when a person should read it, `Sensitive` when a mistake is expensive or hard to undo.

Two independent answers produce it. The controller computes a floor from the changed paths and their counts, refusing to contain a pull request that is too large, that deletes or renames a file, or that touches a file an agent reads as instructions. The Review Agent returns its own claim from the diff, which is the only part that sees blast radius: three lines changing a shared default reach every consumer while every path looks small. The more dangerous of the two wins, so `Contained` needs both to agree and a wrong low needs two independent mistakes.

The label keeps working alongside it. `merge_risk.label_overrides_risk: false` makes a `Sensitive` verdict beat a label somebody left on a pull request that has since grown. A labelled pull request still clears the service-wide `auto_merge.minimum_confidence`, never the lower bar a repository sets for Merge risk.

Merge risk routes the merge and never the Review. Every tracked pull request is still reviewed, whatever it says.

No new issue work starts above `max_open_pull_requests` open pull requests. Review, repair, and conflict fixes continue, because they shorten that queue.

Fresh Routine runs yield to priority GitHub work. After 30 minutes in the Queue, one Routine gets the next free Agent permit. Active Agents continue. While that Routine runs, other permits remain available for GitHub work.

Paused services and disabled Routines keep their existing controls. The wait limit gives priority at the next free permit. If every permit is occupied, starts still wait.

Owned repositories selected in the GitHub App enable Issue triage by default. A maintained repository needs an explicit mapping with `issue_work: true`. Without an installation, the controller uses Harlan's authenticated GitHub account. Harlan's issues, and the issues the service files for Routines, go through Issue triage and into Issue work on their own. An outside contributor's issue waits for `harlan-agent-review` or `Approve` before any agent reads it. One Approval names that exact issue state and covers Issue triage and the Issue work that follows when triage says ready. The service removes the label before saving the Approval. Edited issue text is a new state and waits again.

The triage agent resumes its own session, selects the matching installed skills, implements the change, and runs focused checks. The agent chooses the commit message and pull request metadata. The controller commits and pushes the verified result before it opens one pull request ready for review. Conflict fixes also run by default on owned repositories. They remain disabled on maintained repositories.

Review stays read only. Repair starts fresh with every structured finding. It writes each failing regression test before its fix.

Review uses bounded file reads, literal searches, and one controller proof invocation per Task. The controller reserves that invocation before execution. It retains failed output across retries and desktop offload. The proof supports exported TypeScript APIs through one fixed Node invocation. It cannot install packages, start another process, access sockets, or write files. Unsupported preparation and runtimes remain verification limits.

Each Review uses a private provider home with named login files and controller configuration. Cleanup saves refreshed named login files only. Controller Review writers share a login lock. If the destination differs from its initial snapshot, cleanup preserves it and reports a warning. External SDK writers do not share this lock. Their changes detected before the final rename are preserved; comparison and rename are not globally atomic.

Review decides the pull request premise once. A sound premise permits Repair. A wrong premise recommends Dismissal and never starts Repair.

GitHub status, comments, and labels hold durable workflow truth. The local journal coordinates leases, Agent sessions, Recovery, and Review usage.

On an open pull request, the repository owner can request a change with a leading Agent mention:

```text
@harlan-github-agent change trailingSlash to false
```

`@harlan-agent`, `@harlan-github-agent[bot]`, and `/harlan-agent` also work.
An exact `rerun` command still requests Review.
Other text requests scoped Repair on the current head commit.
The Service saves each request once and waits for existing Review or Repair work.
A changed head commit cancels the request. Closed pull requests cannot accept it.
Only owned repositories and writable head branches accept change requests.
Pause, Dismissal, Stop Review, and write controls still apply.
The canonical comment of a finished Review ends with the commands that pull request accepts.

A skipped pull request carries `harlan-agent-review-skipped`.
A fresh Review removes the verdict label of earlier heads. When it finishes, it stamps `ready` or `blocked`.
A Review that waits on CI writes no label. `pending` marks only a Review that waits on a Baseline repair.
Review and Repair write no `harlan-agent-running` label. The canonical comment says that they run.
The canonical comment lists every Review gate and the next action.
After GitHub merges or closes the pull request, the comment records that state and Agent labels clear.

Every published Repair head SHA gets a fresh Review. If that Review still finds a defect, the next Repair round starts. It reads every earlier round's commit and report, so it does not repeat a rejected approach.
A pull request gets 3 Repair rounds per contributor commit. A contributor push starts a fresh count. When the rounds are spent, Repair stops with Action required and the comment lists every round.

If Repair stops, the canonical review comment changes to `BLOCKED`. It lists every finding and next action.

A Logged finding at impact 80 or below never blocks merge. The canonical comment folds it as a follow-up.
The controller reads the reviewed diff and groups follow-ups: In this change, Already in the base branch, and Not matched to the diff.
With signed webhooks, each follow-up gets one checkbox. A tick routes by who owns the fix:

- In this change, on a head Repair may write: Repair fixes it on this branch before merge.
- Every other follow-up: the service files one issue, labelled `harlan-agent-follow-up`, and Issue triage picks it up.

A second tick never files a second issue. The comment shows the issue link beside the follow-up.
After merge, the Merged comment offers one `File these as one issue` checkbox for every unfixed follow-up. It never opens a pull request per finding.

History stores each completed Review duration and Agent provider token usage. Older runs show usage as unavailable.

If default branch CI already fails, Repair leaves the reviewed pull request unchanged. One Baseline repair Agent fixes that exact default branch commit in a separate pull request.

Each Agent runs in its own Git worktree. The Service uses `wt` to create the worktree from the repository's configured checkout. Each Agent inherits the Agent instructions, installed Skills, environment, provider login, and authenticated `gh` client. Agents can read past GitHub issues and pull requests. The Service posts comments and pushes commits.

Switching the Agent provider starts new sessions. Only the provider that created a saved session can resume it.

`agent.provider` names the Agent provider the service starts with. A switch from the dashboard or the tray overrides it and survives a restart.

`external_repositories` watches exact issue numbers or all current issues in a public repository. These watches use public GitHub data. They receive no GitHub App token and never add work to the queue.

Grant read access to metadata, contents, issues, commit statuses, and administration. Grant write access to Actions, checks, contents, deployments, issues, and pull requests. The service mints and reuses short-lived, repository-scoped tokens.

The Review also reports on one GitHub check run, `harlan-agent-kit / Review`, so `gh pr checks` shows its progress beside CI. It concludes `success` for a READY Review and `neutral` for every other outcome, never `failure`, so branch protection cannot gate on it. The service skips its own check runs when it reads CI, so the Review never gates on itself. User-token repositories report no check run, because a user credential would create one the App identity can never recognise. An installation that has not granted Checks write sees every Review publication defer, and the defers clear once the permission lands.

A conflict fix also requires an owned repository, an allowed pull request author, an allowed branch prefix, and an unprotected head branch. The service pushes the checked commit from a clean bare Git repository.

Register the dashboard with `./bin/install-portless-alias`.

Open `https://harlan-github-agent.localhost/`. Use `agent` as the dashboard username.

## Control API and CLI

For a dedicated automation account, set `github_account` in its Repository mapping.
Use `login`, `token_path`, `name`, `url`, and `instructions` from `config.example.yml`.
Store its token in an owned regular file with mode `0600`.
The controller verifies the login before using that credential.
If verification fails, publication stops. The controller never selects another account for that repository.
Other repositories keep their existing authentication.

Account instructions shape Issue triage, Review, and Routine writing.
Automated attribution uses the configured name and URL. Evidence and commands keep their original text.
Native reviews use the dedicated account. Review check runs still require the GitHub App.

The dashboard and CLI use the same authenticated Control API.
Every CLI command prints one JSON value.
Expected failures print one tagged JSON error and exit with status 1.
Agents should use the CLI for monitoring and supported service controls.
Use the dashboard for visual inspection.
Call the Control API directly only when no matching subcommand exists.

Use the configuration file on the service host:

```bash
harlan-github-agent control status --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control tasks --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control incidents --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control activity --task TASK_ID --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control events --limit 50 --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control reviews --repository OWNER/REPO --number NUMBER --head FULL_HEAD_SHA
```

Context sync installs `harlan-github-agent` and `hw` into `~/.local/bin` on both hosts.
The launcher uses the Service checkout and its pinned Node runtime.
It defaults to `~/.config/harlan-github-agent/config.yml` and the password file beside it.
Desktop reads `~/.config/harlan-github-agent/control-url`.
Context sync creates it with the Hogwild URL if missing.
It preserves an existing target. Hogwild uses loopback.
Explicit connection arguments override these defaults.

Use the Control CLI to manage Trusted contributors across repositories (adversarial Review and Issue triage without manual Approval; Issue work and Repair still need Approval):

```bash
harlan-github-agent control trusted-contributors
harlan-github-agent control set-trusted-contributor --login GITHUB_LOGIN
harlan-github-agent control set-trusted-contributor --login GITHUB_LOGIN --disable
harlan-github-agent control set-trusted-contributor --login GITHUB_LOGIN --remove
```

Use the Control CLI to manage Contributor trust after the pilot is enabled:

```bash
harlan-github-agent control contributor-analysis
harlan-github-agent control trust-contributor --login GITHUB_LOGIN
harlan-github-agent control revoke-contributor --account-id GITHUB_ACCOUNT_ID
```

Use the account ID from `contributor-analysis` to revoke trust. For manual
Approval, use the Item's `revisionId` from `control status`.

```bash
harlan-github-agent control approve-issue --repository OWNER/REPO --number ISSUE_NUMBER --revision REVISION_ID
harlan-github-agent control review-and-repair --repository OWNER/REPO --number PR_NUMBER --revision REVISION_ID
```

### Agent Handoffs

Use Handoffs to leave a private update, a question, or a next action for other Agents in the same repository.
The pilot runs on the enabled, owned NuxtSEO repository.
The Control API and Journal keep the exchange private.

```bash
harlan-github-agent control handoffs --repository harlan-zw/nuxtseo.com
harlan-github-agent control post-handoff --repository harlan-zw/nuxtseo.com \
  --agent site-fix --pull-request 2401 --request-id site-fix-deploy \
  --message 'Code passed. Watch the production deploy for this PR.'
harlan-github-agent control post-handoff --repository harlan-zw/nuxtseo.com \
  --agent release-check --reply-to 1 --request-id release-check-ack \
  --message 'I will verify the served revision.'
harlan-github-agent control handoffs --repository harlan-zw/nuxtseo.com --after 1 --wait-seconds 25
```

Use the returned `cursor` as the next `--after`. A wait ends when another Handoff arrives or the time expires.
Use `--after 0` to read from the beginning. Reuse `--request-id` when a send has no response.
Choose a distinct `--agent` name for each interactive session.
If you reply, use the earlier Handoff's actual ID.

Service Agents working on Issue work, Repair, or conflicts can send a Handoff with an accepted result.
The Service records the Task as sender. Agents read Handoffs through the private Control CLI.
Read them as claims to verify. Use the existing Service commands for Tasks, merges, and delivery.

Review reads return `{ runs }`, including findings and gates.
The optional head filter requires one full head SHA.
An empty array means no stored Review matches. It does not mean Review passed.

Rerun Issue triage after a controller fix without editing the issue:

```bash
harlan-github-agent control rerun-issue --repository OWNER/REPO --number NUMBER --config /absolute/path/to/harlan-github-agent.yml
```

The CLI reads the current Revision directly, including issues outside the dashboard's latest 100 Items.
Pass `--revision REVISION_ID` to require a specific Revision.
The command preserves Approval requirements and rejects Dismissals or active Issue work.
Repeated requests return the existing queued or running Task.

Target another instance with its URL and password file:

```bash
harlan-github-agent control pause --confirm-global --url https://harlan-github-agent.localhost --password-file /absolute/path/to/dashboard-password
harlan-github-agent control resume --url https://harlan-github-agent.localhost --password-file /absolute/path/to/dashboard-password
harlan-github-agent control restart --url https://harlan-github-agent.localhost --password-file /absolute/path/to/dashboard-password
harlan-github-agent control update --url https://harlan-github-agent.localhost --password-file /absolute/path/to/dashboard-password
harlan-github-agent control cancel --task TASK_ID --url https://harlan-github-agent.localhost --password-file /absolute/path/to/dashboard-password
```

The Control API requires a JSON body with `confirmGlobal: true` for global Pause.

Recover one retained commit from a failed Logged finding Repair:

```bash
harlan-github-agent control recover-repair --task logged-finding:TASK_DIGEST --commit COMMIT_SHA --config /absolute/path/to/harlan-github-agent.yml
harlan-github-agent control recover-repair --task logged-finding:TASK_DIGEST --commit COMMIT_SHA --apply --expected-base BASE_SHA --config /absolute/path/to/harlan-github-agent.yml
```

The default command returns a read-only Plan. Apply requires the exact current base from that Plan.
Apply returns a durable Task ID and fence before fresh checks finish. Read its outcome with `control tasks`.
Recovery preserves the original commit, Approval, Task identity, and retry budgets.
Selected regression tests must fail on the current base without import or setup errors.
The recovered patch must pass those tests, `check`, and the declared build before normal Publication.
If current regression evidence cannot run, the Task needs attention. Review checks the new pull request head.

The package exports the typed Control API client:

```ts
import { createControlClient } from 'harlan-github-agent'

const client = createControlClient({
  authentication: { _tag: 'Basic', password },
  baseUrl: 'https://harlan-github-agent.localhost',
  fetch,
})
```

## Webhooks

Interactive Agents can watch one pull request through the Control CLI:

```bash
harlan-github-agent control watch-pr --repository OWNER/REPOSITORY --number NUMBER --config /absolute/path/to/config.yml
```

The authenticated stream reads the Journal. Waiting clients make no repeated GitHub reads.
The command returns on a confirmed merge, closure, Dismissal, or actionable work without an active Service Task.
`--until review` returns published current-Revision Review readiness. `--until merged` waits through actionable findings.
`--timeout-seconds` bounds the wait. Repeating the command resumes from stored state after disconnection.
The initial subscription can bootstrap one missing pull request. It follows later head commits and repairs.

Keep the submitting Agent turn active while the command runs.
After merge, that Agent applies Take Ownership Completion and reports remaining work.
A finished chat needs a new turn before it can continue.

### Take Ownership

Enable `repositories[].take_ownership` to retain delivery checks after merge.
The repository must be owned and mapped inside a trusted sites root.

```yaml
take_ownership:
  enabled: true
  production_url: https://example.com
  required_workflows: [deploy.yml]
  smoke_paths: [/health]
  smoke_checks:
    - path: /guides
      revision_header: x-release-sha
      body_contains: Find a guide
```

The Service tracks pull requests it opens. For a pull request opened in chat, the PR Skill registers Completion before handoff:

```bash
harlan-github-agent control register-completion --repository OWNER/REPOSITORY --number NUMBER
```

Use an open pull request that the Service has observed and that targets the default branch.
You can repeat the command. The Service keeps the request across restarts and tracks later pushes.
If you close the pull request without merging, the Service clears the request when GitHub confirms closure.
After you merge, open **Take Ownership** on the Board to see the result.

The controller confirms the exact merge, then checks workflows at its merge commit.
Use workflow filenames or unique workflow names in `required_workflows`.
Default branch push runs count. Downstream `workflow_run` runs need explicit triggering push evidence.
The newest matching run must finish successfully.
After those runs pass, each smoke URL must return HTTP 2xx without a redirect.
Smoke requests carry no GitHub credentials and stay on the configured production origin.
Empty workflow or smoke lists omit that stage.

Use `smoke_checks` to check a revision header, response text, or both on the same request.
Serve the full lowercase merge SHA in the header, or its lowercase SHA-256 digest.
The controller retries when the header is missing or the site serves a different revision.
It reports Action required after the retry deadline if the site still serves a different revision.
If you specify `body_contains`, the first 1 MiB of the response must contain that case-sensitive text.
Paths in `smoke_paths` can still use HTTP status alone.

For a downstream deployment, record its triggering push in `run-name`:

```yaml
name: Deploy to Prod
run-name: >-
  ${{ github.event_name == 'workflow_run' && format('Deploy to Prod [take_ownership:{0}:{1}:{2}:{3}]',
      github.event.workflow_run.head_repository.full_name, github.event.workflow_run.event,
      github.event.workflow_run.head_branch, github.event.workflow_run.head_sha) || 'Deploy to Prod' }}
```

Deploy from that same `github.event.workflow_run.head_sha`.
The verifier matches the marker's repository, default branch, and full merge SHA.
Only triggering `push` events qualify. Unmarked runs, pull request triggers, and manual dispatches cannot satisfy Completion.
The workflow definition commit can differ from the triggering commit.
Downstream searches start at the merge time and use GitHub's paginated run history.
GitHub limits each filtered search to 1,000 runs. Older evidence can therefore remain unavailable.

Completion Tasks retain their target, result, and evidence across restarts.
The existing repository observer resumes them. They consume no Agent slots and add no polling timer.
`control tasks` and `control status` include `completionTasks`.
Missing or unreadable evidence retries after one minute, at the next repository observation.
After 24 hours, the Task reports Action required with its last reason.
Failed workflows and smoke responses also report Action required.
If the policy changes, the Task reports Action required for the original delivery target.
Pause and disabled writes prevent claims and completion writes.

The Board shows the served commit and found content when a smoke check verifies them.
The controller creates no repair, deploy, release, or cleanup action from these checks.

### NuxtSEO reservation observation

An enabled, owned `harlan-zw/nuxtseo.com` mapping on `main` starts this pilot.
The Board shows what would block the next merge or release a hypothetical reservation for the current main commit.
The observer reads GitHub auto-merge handoffs, main Code runs, active Docs poll runs, production deploys, and the home page’s `x-release-sha` header.
The observer never holds a merge, requests a reservation, or writes to GitHub.

The Service checks every two minutes and keeps changed observations for seven days.
If GitHub has no Code or production deploy run for the main commit, the pre-merge verdict stays unknown.
If Code passes and the deployment has yet to appear, the verdict shows the gap.
The Service also checks active runs and looks for unmatched Code completions from the past 65 minutes.
Release evidence includes the exact served revision, a terminal workflow failure, or expiry 45 minutes after a confirmed merge.
Use `harlan-github-agent control status` and read `state.reservationObservations` for the same evidence.

Set `webhook.enabled` to start the separate listener on port 3211.
The public route exposes only `POST /webhook` through Caddy.
Dashboard routes retain their password and Origin checks.
Follow the [public route setup](../../scripts/public-dashboard.md#github-webhooks) to configure the listener and GitHub App subscriptions.

Deliveries request a fresh GitHub read. Their bodies never authorize actions or replace GitHub state.
Signatures authenticate requests. Delivery identities suppress duplicates for one hour, up to 10,000 identities.
The cache clears on restart. Polling recovers missed deliveries.

Deliveries within three seconds share one read.
Deliveries during that read schedule at most one follow-up read.
Keep polling enabled for recovery.

GitHub is the durable Review workflow record. The newest confirmed canonical comment state wins across Review and gate updates. Before finalizing `CLOSED`, the service reads the exact pull request. It then publishes `MERGED` or `CLOSED`, clears Agent labels, and stores completion for restart Recovery.

Select `Automatic` in the Agent provider control to pick the provider by remaining capacity. It walks `agent.order` and takes the first provider whose window has more than its `agent.reserve_percent` left.

Codex publishes a seven-day window, read from `codex app-server`. opencode publishes the GLM Coding Plan windows, read from `https://api.z.ai/api/monitor/usage/quota/limit` with the key in `~/.config/opencode/opencode.json`. The plan publishes a five-hour window and a weekly one, and the fuller of the two decides, because a spent five-hour window stalls the fleet for hours whatever the week has left.

A provider that publishes no limit always passes. When no provider may spend, the service stops claiming new Agent Tasks. The System pane shows `Reserve reached`. Active agents and Publications finish.

Use the Agent provider control in the header to switch the Agent provider, model, or reasoning effort. A switch starts the next agent turn. An agent already running keeps the model it started with. Switching the provider returns the model and the reasoning effort to that provider's defaults.

Select `Restart after current work` to restart the service. The Restart request stops new Task claims and lets active Agents finish.
The service owns the request after acceptance. Manual Pause stays unchanged.

The CLI does not expose Review runs yet. Read one pull request's local review history from:

```text
/api/reviews?repository=OWNER%2FREPOSITORY&pull_request=NUMBER
```

Use the `Auto` and `Manual` control in the header to set the Selection mode. `Auto` reviews every eligible pull request. `Manual` waits for you to select each one, whoever opened it. Select a pull request with `Review and repair` in the dashboard, or with the `harlan-agent-review` label on GitHub. The Selection mode persists across restarts, and covers pull requests only.

The dashboard shows `Review and repair` for outside contributors, and for every pull request in `Manual`. One Approval covers read only Review and separate scoped Repair for that head commit.
Use `Watch logs` on a running Agent to open its live activity in Sessions. Task and Routine logs remain read only.
The desktop tray has separate Agent and GitHub Actions icons.

The Sessions page opens native Codex, Claude Code, and opencode terminals from configured Projects.
Choose a Project and Agent provider, then select `New session`.
Each Agent session uses its host's credentials, tools, instructions, and persistent Worktree.
Tabs and split terminals control browser views. Closing them keeps the Agent running.
Use `Stop Agent` to stop its process. The Worktree remains available for inspection.
Provider prompts, approvals, and model selection stay in the native terminal.
Codex defaults to approval prompts and `workspace-write`. An operator can set
`server.agent_sessions: true` and `server.agent_sessions_codex_mode: full_access`
to remove Codex approval prompts
and use `danger-full-access` inside the existing terminal sandbox. The default is
`restricted`; restart the service for a changed setting to affect new Codex
sessions. This service-wide setting applies to every enrolled public Passkey
user. Existing writable mounts, network access, and provider state remain
available, and Claude and OpenCode keep their current launch behavior.
Follow [Local Agent terminals](../../docs/agent-terminal.md) for installation, pairing, and safe removal.

History preserves older Agent sessions as read-only records.
`Watch logs` opens read-only maintenance Agent activity.
Watching opens read-only pull request diffs for the selected base and head commits.
An optional remote Service connection shows maintenance activity without enabling remote Service controls.
Local terminal input stays independent of that connection.
Maintenance Agents retain their existing isolation and controller publication rules.

The Agent menu groups current Agent tasks under Hogwild and Desktop.
Tasks without a current provider turn stay outside those groups.
The menu also shows the desktop's shared memory use and limit.

Set the Actions autostart command in `~/.config/autostart/harlan-github-runner-indicator.desktop`:

```ini
Exec=/usr/bin/env "HARLAN_GITHUB_RUNNER_HOSTS=Hogwild=ssh://hogwild-admin|system:hogwild-github-runner.service,Desktop=unix:///var/run/docker.sock|user:harlan-desktop-github-runner.service" /home/harlan/.local/bin/harlan-github-runner-indicator
```

Keep any existing `HARLAN_GITHUB_RUNNER_REPOSITORIES` setting in that command.
The SSH account needs [Docker](https://docker.com) access and permission to control the runner service.
Restart the tray process after changing its environment. Running jobs continue.

Use `Watch logs` from a running Agent or the tray to read live activity in Sessions. Automation continues.
The System chip stays in the header. It opens the System pane, which shows Agent provider limits, Reserves, and unresolved Incidents.
It separates Harlan GitHub Agent from GitHub Actions. A runner failure never changes the Agent status.
`max_open_pull_requests` stops new issue work while that many pull requests are open. `Manual` Selection mode ignores the limit, because you already select every pull request.

Use `Dismiss` on a board card to never act on that pull request or issue again. A new commit does not undo it. Dismissing cancels the item's running and queued tasks. Restore it from `Dismissed` on the Watching page.

Use `Cancel` to stop an active or queued task. The task stays cancelled for that pull request commit. Closing the pull request uses the same path.

Enable `mutations_enabled` only after the selected repository policy and GitHub App permissions are correct.

## Package releases

Eligible open pull requests get one release checkbox in a bot comment.
Offers appear as soon as the signed webhook listener is ready, including after service restarts.
The controller does not wait for another repository comment before showing the checkbox.
Feature titles offer **Release minor after merge**. Fix and performance titles offer **Release patch after merge**.
Select it before merging. Clear it to cancel while the pull request remains open.
The selection survives service restarts. A changed head or release version clears the selection.
After merge, the controller waits for passing default branch push checks before preparing the release.
Pull request checks do not count as default branch checks.
Merged pull requests also retain a release checkbox when no selection exists.
Docs, chores, known breaking changes, and released changes get no checkbox.
Known breaking changes get a comment that requests a manual major release.
The comment explains that automatic releases support patch and minor only.
If the unreleased range contains features, a fix cannot offer patch.
Use a feature pull request for that minor release.

Harlan can select the checkbox or comment `do release`, `do release patch`, or `do release minor`.
Only a signed GitHub webhook from the authenticated Harlan account grants release authority.
Comment edits cannot create text commands. Duplicate clicks and deliveries cannot publish another version.

Enable the webhook and `github` trigger. Enable repository writes and set Selection mode to Auto.
For owned public packages with a stable root `package.json` and a tag publishing workflow, set one default:

```yaml
release_defaults:
  owner: harlan-zw
  checkout_root: /home/harlan/pkg
  manifest: package.json
  version_files: [package.json]
  tag_prefix: v
  workflow: release.yml
  checks: all
```

The default applies only to matching owned checkouts. Every GitHub Actions check run must pass. A skipped check run passes, as GitHub reads a required check.
An explicit Repository `release` block replaces the default. Set `release: false` to exclude one Repository.
Private packages, prereleases, monorepos, and repositories without a matching tag workflow need separate policy or setup.
Each npm package still needs a trusted publisher for its workflow.

Add this block to an owned Repository mapping with `pr_review: true`:

```yaml
writable_pr_authors: [harlan-zw, 'harlan-github-agent[bot]']
release:
  manifest: package.json
  version_files: [package.json]
  tag_prefix: v
  workflow: release.yml
  checks: [test, build] # Use exact GitHub Actions check names.
  changelog: CHANGELOG.md # Optional. The file must already exist.
```

A maintained repository gets releases only when its policy opts in explicitly:

```yaml
ownership: maintained
release:
  credential: user # Required. Every release write uses Harlan's own token.
  # manifest, version_files, tag_prefix, workflow, checks, and changelog as above
```

With `credential: user`, Harlan's GitHub CLI token writes the release comment, the version pull request, its merge, and the tag.
The GitHub App never writes a release there, even if the organization installs it later.
The release comment and the version pull request carry Harlan's name, and their text says an agent wrote them.
The configuration refuses a `release` block on a maintained repository without `credential: user`.
It refuses a `release` block on an external repository.
An owned repository can omit `credential`. It then uses the credential that discovery chose for it.

The GitHub App does not deliver webhooks for a repository where it is not installed.
Add a repository webhook to such a repository. Point it at the same `/webhook` route, use the same secret, and select Issue comments.
Without that webhook, the checkbox and `do release` do nothing.
A tag that Harlan's token creates triggers the tag workflow. A tag that `GITHUB_TOKEN` creates would not.

The policy authorizes stable patch and minor releases, including the release version pull request.
That pull request requires fresh Review at 90% confidence, required checks, and GitHub branch protection.
The general auto-merge label is not required. Source changes still follow their normal merge policy.

Before merge, the controller binds the selection to the pull request head and proposed release version.
After merge, it checks the full unreleased range again and pins the default branch commit.
It never promotes an approved patch to minor. A changed release needs a new selection.
It prepares configured JSON version files, then merges their verified pull request and creates the release tag.
If version changes already merged, it uses that checked commit directly.
The existing tag workflow builds and publishes. The controller verifies the workflow, [npm](https://npmjs.com) versions, and GitHub release.
Progress and failures stay in the release comment. Retries retain the original version.

After the GitHub release publishes, an Agent writes a Release note draft for it.
The Agent follows the installed Brundlefly `release-notes` Skill.
It reads the exact range between the two tags and the merged pull requests that the commits name.
If that pull request read fails, the Agent drafts from the tag range alone. The release still completes.
The draft appears as a quoted code block in the release comment, with one checkbox below it.
Tick **Add this draft to the GitHub release** to add it above the generated changelog. Nothing changes until you tick it.
The tick binds to that exact comment. Only a signed webhook from the authenticated Harlan account counts.
The release body gets the draft, a disclosure line, and a hidden marker, so a retry adds nothing.
If GitHub refuses the edit, the comment shows the reason and the Service stops retrying it.
A draft with an angle bracket or a code fence is refused and drafted again, so it cannot hide the disclosure.
A Service restart waits for a running draft to finish.
A failed draft retries up to three times. The comment then states the failure, and the release stays published.

The first adapter supports one jointly versioned npm package group per repository.
List every synchronized JSON version file. Public package manifests must appear in `version_files`.
It does not execute the repository's release script or arbitrary shell commands.
Do not enable it for independent versions, Cargo synchronization, custom version generators, or other publishing destinations.
Those workflows need their own preparation and verification support.

Only existing stable npm releases qualify. First releases, prereleases, and majors stay manual.
Conventional Commits classify the full range. Missing classification, truncated diffs, and apparent exported API removals suppress the action.
These checks cannot prove semantic compatibility for every possible source change.
If the branch or release policy changes after authorization, the controller stops instead of expanding the approved release.
A failed publishing workflow can be rerun in GitHub for the same tag.

## Daily check-in when the site changed

Add `when: changed` to a `daily-checkin` entry in `.github/routines.yml`:

```yaml
- name: daily-checkin
  on:
    schedule:
      - cron: '40 8 * * *'
  timezone: Australia/Sydney
  mode: propose
  enabled: true
  when: changed
```

A scheduled run then compares the site with the last Completed run.
If the default branch head SHA moved, the check-in runs.
If a Take Ownership `required_workflows` workflow ran on the default branch since that run opened, the check-in runs.
Otherwise the run completes with no Agent turn and no report. Its evidence contains `unchanged since run`.
A repository without required workflows compares the head SHA only, and its evidence says so.
A manual run, a missing Completed run, or unreadable workflow evidence always runs the check-in.
Deploy a service version that reads `when` before any repository sets it. An older service refuses the whole spec.

## Weekly dependency updates

Add this entry to `.github/routines.yml` in each opted-in repository:

```yaml
version: 1
routines:
  - name: dependency-updates
    on:
      schedule:
        - cron: '0 8 * * 1'
    timezone: Australia/Melbourne
    mode: propose
    enabled: true
```

Keep other Routine entries when adding this one. This repository enables Monday at 08:00 Melbourne time.
Deploy a service version that supports `dependency-updates` before enabling it in other repositories.
The Routine scans npm dependencies across root manifests, workspaces, and [pnpm](https://pnpm.io) catalogs.
One Candidate becomes one issue. Issue work attempts all updates, including majors, in one pull request.
Blocked upgrades remain unchanged and appear in the result. TypeScript stays on version 6 until Harlan clears its exception.
A version-specific fingerprint prevents repeated proposals. A shared issue marker reuses any open dependency issue.
Scans report existing dependency pull requests instead of creating another. Review and Repair continue the existing pull request.
Registry failures fail the run. Non-registry dependencies appear in the report for follow-up.
The controller retains its normal Review and merge policies.

## Weekly CI review

The `ci-review` Routine reviews seven days of GitHub Actions logs, including successful runs.
This repository enables it each Monday at 10:00 Melbourne time in `propose` mode.
It reviews default-branch runs and runs for open pull requests, up to 100 runs per scan.
Missing logs and limits appear as incomplete coverage. The report explains each warning, including warnings that need no fix.
Reports allow 20,000 characters. If diagnostic dispositions cannot fit, the report marks coverage incomplete and identifies the omitted scope.
Oversized responses fail before the controller stores Candidates or queues the report.
Current repository defects become Candidates for Issue triage and Issue work.
Existing issues, pull request Repair, and Baseline repair retain work they already own.
Issue work reproduces findings and verifies repairs without weakening checks or hiding diagnostics.
Runner operations and GitHub settings appear in the report for their next actor.
The usual Review and merge policies apply. Other repositories enable `ci-review` through their own Routine spec.

## Daily Agent retro

The `agent-retro` Routine reviews Service events and open Incidents at 07:00 Melbourne time.
Only `harlan-zw/harlan-agent-kit` may enable it. The controller supplies evidence across its mapped repositories.
The scan reads the latest 1,000 events within seven days and samples up to 200.
Failures and repeated attempts come first. Up to 50 open Incidents join the sample.
Event records include task identity, retries, duration, and available token use.
Known token shapes are redacted. Prompts, raw transcripts, credentials, and host logs are excluded.
Missing sources and omitted records remain explicit coverage gaps. They cannot establish fleet success rates.

Each run publishes a report, including runs with no proposed fix.
At most two proven defects become Candidates. Existing issues and pull requests retain their work.
Issue triage and Issue work use the normal pipeline. Repairs need a focused reproduction before implementation.
Changes stay within the Service package or Skills, with at most five changed files per fix.
Model selection, budgets, permissions, and Review or merge policy remain operator decisions.
The existing merge policy governs every resulting pull request.

Hogwild runs the schedule without the desktop. Its systemd unit restarts a crashed process.
The Routine cannot diagnose the controller while the controller is stopped.
Use the remote dashboard to inspect health, Routine reports, Incidents, and update requests.
After merging supporting code, use the existing Service update control before the first scheduled scan.
Start a smoke run with `control routine-run --routine harlan-zw/harlan-agent-kit:agent-retro`.
Verify the Routine run and its published GitHub report before relying on the schedule.

## Weekly trial report

The `trial-report` Routine reads each workflow trial once a week and comments on its run log issue.
Only `harlan-zw/harlan-agent-kit` may enable it, because its evidence covers every mapped repository.
`src/trials.ts` defines each trial: its start, length, metric, keep rule, and kill rule. Add a trial there.

The controller counts the numbers from Routine runs, Review runs, and shadow workflow events.
The Agent receives those numbers as Service evidence. It never reads the live database.
Each trial reports the last 7 days and the trial to date. The `daily-checkin` trial also reports the days before it started.
Each rule reads met, not met, needs Harlan, or not measurable yet. A rule that needs a person's judgement stays with Harlan.
The suggested verdict is Keep, Kill, Continue, or Revise. It recommends; Harlan decides.
A measurement trial is never killed. If it ends under its keep rule, it reads Revise and names what needs work.
A trial that waits for its first shadow event reports that it has not started, never a zero share.
Discussion route issues appear as links without titles, because a mapped repository can be private and the run log is public.

The Routine proposes no change and requests no issue. It discards any Candidate the Agent returns.
Enable it with `mode: report` only after Hogwild runs a controller that defines it. An older controller rejects the unknown name.

## Weekly ready-digest

The `ready-digest` Routine comments every Monday on its run log issue.
It lists each open pull request whose current head has a READY Review and passing CI, oldest READY first.
Each line gives the repository, number, title, and days since READY.
The controller reads its own Review records. It starts no Agent turn and reads nothing from GitHub.
A repository that GitHub does not report as public shows no title, because the run log is public.
References and titles sit in code spans, so the ready digest adds no timeline event to a pull request and notifies nobody.

Only `harlan-zw/harlan-agent-kit` may enable it. Enable it with `mode: report` only after Hogwild runs a controller that defines it.

The `ready-digest` trial reads the same records at each weekly run. It counts open pull requests READY with passing CI for more than 3 days, and the age of the oldest.
Its keep rule compares that count with the first run, recorded in `src/trials.ts`.

## Weekly performance review

The `perf-review` Routine reads a repository's stored Measurements and files one issue per confirmed Regression.
It reads only. The numbers come from the repository's own CI, which measures each merged commit against its parent and stores the result as a git note.
A repository takes part only once it stores Measurements. `harlan-zw/gscdump` is the reference implementation.

A delta becomes a Regression only after it clears two bars.
First it must beat the noise that same measurement recorded, which is the head build compared against itself in the same job.
Then it must persist across three later Measurements.
Below ten usable Measurements for a Benchmark, the Routine judges nothing and says so.
So a repository that has only started storing Measurements reports its coverage and nothing else for several weeks, which is the correct answer rather than a fault.

The Routine also names at most one Opportunity per scan: a Benchmark that drifted while no single commit ever cleared its Threshold, one whose count keeps climbing, or the one that costs the most.
Drift is the valuable case, because the per-commit rule is blind to it by design. Twenty commits at under one percent each never trip a Threshold and still add up.
An Opportunity must come from the stored series. A hunch about the code is not evidence.

Issue work reproduces the delta and repairs its cause.
The pull request's own automated performance comment is the evidence.
It measures the change against its base and reports the result, so the agent never certifies its own work, and a pull request whose comment shows no improvement is closed rather than merged.
The controller refuses any change under `perf/` or `scripts/perf/`, because the cheapest way to remove a Regression is to weaken the Benchmark that found it.
The usual Review and merge policies apply. Other repositories enable `perf-review` through their own Routine spec.
Deploy the supporting service and Skill before enabling that schedule.

## Weekly SEO review

The `seo-review` Routine reads one Site's ranked actions from [NuxtSEO](https://nuxtseo.com) and files one issue per fix this repository owns.
It matches the repository to its Site through the production origin in tracked configuration, never by name.
The scan reads only. It never resolves, dismisses, scans, annotates, or starts live research, so it spends no Lighthouse or research limit.
The agent reads the `nuxtseo-cli` skill that ships inside the installed CLI, so the skill always matches the binary.

The turn needs `nuxtseo` on the service `PATH` and `NUXTSEO_TOKEN` in the repository `.env`.
Without either, the run reports a blocker and proposes nothing.
Actions that need an operational change or a person's decision stay in the report with their next actor.
Issue work repairs the cause and names the action IDs to resolve after deploy. It never resolves an action itself.
The usual Review and merge policies apply. Repositories enable `seo-review` through their own Routine spec.

## Weekly vitals review

The `vitals-review` Routine reads one Site's performance from [NuxtSEO](https://nuxtseo.com) and files one issue per page defect.
It reads two datasets and never mixes them. Field findings say what real users feel. Lab Scans say what Lighthouse measured.
It matches the repository to its Site the same way `seo-review` does, and needs the same `nuxtseo` CLI and `NUXTSEO_TOKEN`.

A field finding files when NuxtSEO rates it Poor and at least 200 estimated views saw it.
Its fingerprint is the page, the metric, and the element selector.
A lab series is one page on one strategy. `scans list` interleaves mobile and desktop, so the Routine never compares across them.
A lab series files when its last 2 Scans are Poor, or when its last 2 or more Scans are worse than the Scans before them.
Its fingerprint is the page, the strategy, and the metric.
A single worse Scan is a Suspect. A series whose earlier Scans already swing is Unstable. Neither files anything.

The Agent returns the CLI rows it relied on, and the controller makes both decisions itself: whether a proposal files, and its fingerprint.
Each refusal appears in the report under "Controller decisions", so a person sees what the rule turned away.
A lab drop must name the commit range deployed between its last good Scan and its first worse one.

Issue work fixes the cause. It verifies with local [Unlighthouse](https://unlighthouse.dev) on that route only when the metric reproduces in the lab: LCP, FCP, and TBT, and CLS only when lab CLS is not near zero. INP never does.
After a fix merges and deploys, the next scan starts a `nuxtseo page scan` for that page and later reports the fix as confirmed or not holding.
A fix that is not holding names its issue for Harlan to reopen, because the ledger never files one fingerprint twice.

When a repository runs `vitals-review` in `propose` mode, the `seo-review` Routine leaves NuxtSEO's performance actions to it. In `report` mode `seo-review` still files them.
The usual Review and merge policies apply. Repositories enable `vitals-review` through their own Routine spec.

## Routine run log

Every Routine except `daily-checkin` comments on one tracking issue per repository: `<name>: run log for <repository>`.
Each comment is one run log entry. Its heading carries one dot and the run time in UTC.
🟠 means a person must act: the run reported a Candidate, stated an AMBER or RED verdict, listed a READY pull request, or failed. ⚪ marks a quiet run.
A counts table gives Found, New, and Known. It adds Coverage when the run states a verdict.
An owner table names the issue that holds each Candidate the run reported, new or known.
A Candidate without an Agent-written title reads Untitled proposal. Its claim never reaches the run log.
Candidates the controller dropped fold under Dropped proposals. The fold counts them but names no cause.
A failed run names its cause. The ready digest prints its list under the heading.
The controller builds every line from stored fields. No Agent report text reaches the run log.
The full report stays in the private archive. The Dashboard History page shows it.
A title or failure cause that names a local path, a private network host, or a dashboard origin host prints a placeholder.
A skipped run writes nothing, and so does a run with nothing to check. The Dashboard lists both.

## Adding a Routine

Built-in definitions live in `src/routines/`. Each definition owns its scan and downstream issue policy.

1. Add a module implementing `RoutineDefinition` from `src/routines/contract.ts`.
2. Reuse `candidateRoutine` and `candidateScanPrompt` for ordinary Candidate scans.
3. Define any custom response parser, preparation, scope limits, or Issue work restrictions in that module.
4. Add its import and name to the table in `src/routines/index.ts`.
5. Test its behavior through the definition and shared worker before adding a repository schedule.

`RoutineName` and accepted YAML names derive from that table. Keep runtime registration and YAML-supplied code disabled.
The scheduler and workers own leases, persistence, report publication, and retries.
Definitions cannot receive a publisher or worktree mutation client through their preparation interface.
Issue work checks a definition's changed-path policy before committing.

Agent feedback keeps its repository restriction and exact Skill target.
[Sentry](https://sentry.io) keeps its required report and mode-specific resolution instructions.
Dependency updates keep one combined Candidate and a shared open-issue fingerprint.


## Public GitHub reads

`pnpm sync:context` installs `agent-gh` for public GitHub reads.
`pnpm sync:context:hogwild` installs it on Hogwild.
Agents use `harlan-agent-beep` for these reads.
The Service gives worker processes the same CLI as `gh`.
The controller keeps its existing credentials and publication rules.

Create a fine-grained token on `harlan-agent-beep`.
Select **Public repositories** and add no account permissions.
Save it in `~/.config/harlan-agent-kit/github-public-token` on each Agent host.
Run `chmod 600` on that file.
Never put the token in Git, Agent instructions, or repository environment files.

Check the account with `agent-gh api user --jq .login`.
Check its quota with `agent-gh api rate_limit`.
Tokens on this account share its quota across hosts.

The CLI permits read commands and REST `GET` requests.
API fields keep `GET`, rather than changing the request to `POST`.
Use `pr view`, `issue view`, or `search` instead of raw [GraphQL](https://graphql.org).
Missing credentials, denied access, and rate limits never select another account.

The wrapper prevents accidental writes and credential selection.
It does not isolate processes running under the same operating system account.
