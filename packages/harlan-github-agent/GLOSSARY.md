# Glossary

Canonical vocabulary for `harlan-github-agent`.

This service attaches to GitHub's workflow, so **GitHub's word wins wherever GitHub has one**.
Invent a term only for a concept GitHub does not have, and record why GitHub's vocabulary
did not cover it.

## Map

| Term | Storage | Owner | Relationship | Customer word |
| --- | --- | --- | --- | --- |
| Agent session | terminal host records; `desktop-sessions.json` for History | Selected host and Controller | N to 1 Project, one persistent Worktree | Agent session |
| Project | host inventories | Selected host | 1 to N Agent sessions | Project |
| Agent provider | `agent.provider` | Configuration | 1 to N Agents | agent provider |
| Agent selection | `agent_selection` | Controller | One per service | Agent selection |
| Follow configuration | `agent_selection.tag` | Configuration | One Agent selection state | Follow configuration |
| Automatic selection | `agent_selection.provider_order` | Controller | One Agent selection state | Automatic |
| Reserve | `agent.reservePercent` | Configuration | One per service | Reserve |
| Reasoning effort | `agent_selection.reasoning_effort` | Controller | One per Agent selection | Reasoning effort |
| Repository mapping | `repositories` | Configuration | 1 to N Items | repository |
| Item | `subjects` | Journal | 1 to N Revisions, Tasks, Agents | issue or pull request |
| Observation | `observations` | Reconciliation | N to 1 Revision | none |
| Revision | `revisions` | Journal | N to 1 Item, 1 to N Review runs | none |
| Agent | `worker_sessions` | Runner | N to 1 Item, 1 to N Review runs | agent |
| Task | `tasks`, `worker_tasks` | Scheduler | N to 1 Item and Revision | task |
| Handoff | `repository_handoffs` | Journal | N to 1 Repository mapping, optional Item or earlier Handoff | Handoff |
| Routine | `routines` | Scheduler | N to 1 Repository mapping, 1 to N Routine runs | Routine |
| Routine run | `routine_runs` | Scheduler | N to 1 Routine | run |
| d1-query-review | compiled Routine definition | Scheduler | One weekly Routine per production site | d1-query-review |
| ready-digest | compiled Routine definition | Scheduler | One weekly Routine, kit only | ready-digest |
| Lease holder | `tasks.worker_id` | Scheduler | One per Running Task | none |
| Queue | derived dashboard state | Controller | Orders active Tasks and actionable Items | queue |
| Timeline | `/api/timeline`, read from `workflow_events`, `routine_runs`, and the delivery tables | Dashboard | Places Tasks, deliveries, and Routine runs on one time axis | Timeline |
| Delivery | webhook listener; `delivery_counts` per minute, `item_deliveries` per Item | Controller | N per repository, 0 to N per Item | delivery |
| Stats | derived from Journal records | Dashboard | N completed records per date range | Stats |
| Control API | authenticated HTTP routes | Controller | One per service, used by the dashboard and CLI | Control API |
| Agent slots | `agent_slots` | Controller | One count per host, 1 to N Agents | Agent slots |
| Pause | `agent_control` | Controller | Stops new agent Tasks from starting | Pause |
| Restart request | `restart_requests` | Controller | N per service, one active | Restart after current work |
| Service update | `origin/main`, `restart_requests.operation_tag` | Controller | One check, optional Restart request | Update available; Update after current work |
| Selection mode | `agent_control.selection_mode` | Controller | One per service | Selection mode |
| Dismissal | `item_dismissals` | Controller | One per Item | Dismiss |
| Watch logs | Sessions and running Agent actions | Observer | Opens read-only live Task or Routine activity | Watch logs |
| Weekly Codex limit | live Codex account | System pane | One seven-day usage window | Weekly Codex limit |
| Recently finished | derived dashboard state | System pane | Three newest finished Tasks or Review runs | Recently finished |
| Self-hosted runner | Docker container labels | GitHub Actions | N per repository, independent of this service | self-hosted runner |
| Conflict resolution | `tasks.kind` | Scheduler | One Task kind | conflict resolution |
| Baseline repair | `tasks.kind` | Scheduler | One Task for one failing default branch commit | Baseline repair |
| Repair | `tasks.kind` | Scheduler | One Task for the findings of one Review run | repair |
| Repair round | `repair_reports`, Repair lineage in `publication_commands` | Scheduler | One Repair in a chain of controller Repairs on one pull request | repair round |
| Context budget | `agent.contextBudget` | Runner | One per agent session | Context budget |
| Stack | `subjects` base ref, `publication_commands.base_ref` | GitHub | A pull request whose base is another pull request's head | stack |
| Issue triage | `worker_tasks.kind` | Scheduler | One Task for one issue Revision | issue triage |
| Issue triage comment | `issue_triage_comment_commands` | Controller | One canonical comment per issue | automated triage |
| Issue triage label | `harlan-agent-ready-to-implement`, `harlan-agent-ready-to-spec`, `harlan-agent-needs-info`, or `harlan-agent-wait-to-implement` | GitHub | One per triaged issue Revision | triage route |
| Discussion route | `issue_triage_runs.route_tag = DISCUSSION`, `harlan-agent-discussion` label | Controller | One Classification per issue Revision | Discussion |
| Issue work | `tasks.kind` | Scheduler | One authorized Task for one issue Revision | issue work |
| Batch | `batches`, `batch_units`, `batch_tasks` | Scheduler | One per repository at a time, 1 to N Issue work Tasks, 1 to N units | Batch |
| Pull request triage | Pull request title, `pull_request_triage` Agent role, or `pull_request_triage_runs` | Controller, Runner | One deterministic or low-cost decision per pull request head commit | pull request triage |
| Take Ownership | `repositories.take_ownership` | Controller | One policy per Repository mapping | Take Ownership |
| Publication command | `publication_commands` | Controller | One to one Task | none |
| Review run | `review_runs` | Runner | N to 1 Revision, 1 to N Publications | review |
| Direction | `review_runs.direction`, Issue triage `direction` | Runner, Controller | One 0 to 100 score and band (`Aligned`, `Reconsider`, `Misaligned`) per Review run or Issue triage | Direction |
| Agent feedback | `agent_feedback` | Controller | One per Review run | Agent feedback |
| Implicit signal | `implicit_signals` | Controller | N per pull request the service opened or reviewed | Implicit signal |
| Review usage | `review_runs.usage` | Runner | One per Review run | Review usage |
| Agent turn | `agent_turns` | Runner | N to 1 Task, Review run, or Routine run | Agent turn |
| Turn usage | `agent_turns.usage` | Runner | One per Agent turn | usage |
| Payback | derived from `agent_turns` and Task outcomes | Control API | One per kind of work per date range | Payback |
| Agent blocker | `baseline_repair_blockers` | Scheduler | One per pull request head commit and failure | blocker |
| Review gate | `review_runs.gates` | Controller | Three per Review run | gate |
| Review outcome | `review_runs.outcome_tag` | Controller | One per Review run | READY, PENDING, or BLOCKED |
| Running label | `harlan-agent-running` label | GitHub | One per Item with a Running Task other than Review or Repair | none |
| Review finding | `review_runs.findings` | Adversarial review | N per Review run | issue |
| Logged finding | `review_runs.findings`, `_tag = Logged` | Adversarial review | N per Review run, impact 80 or below | follow-up |
| Finding scope | `details.scope` on a Logged finding | Controller | One per Logged finding, or none when unknown | In this change, Already in the base branch |
| Follow-up issue | `follow_up_issues` | Controller | One per pull request and finding, or one per merged head | issue |
| Status line | first visible line of every comment | Controller | One per comment | none |
| Stuck | canonical comment Status line | Controller | One comment state | Stuck |
| Auto merge | `harlan-agent-auto-merge` label | GitHub | One per pull request | auto-merge |
| Protected path | `isProtectedPath`, fixed in code | Controller | Any one changed holds Auto merge for that head commit | protected path |
| Publication | `review_publications` | Journal | N to 1 Review run | automated review |
| Approval | `pull_request_approvals` or `tasks.kind = issue_work` | Controller | N to 1 Revision | approval |
| Contributor analysis | `contributor_analysis_runs` | Controller | Private Issue triage or pull request review from a public snapshot | none |
| Contributor trust | `contributor_grants` | Controller | One revocable analysis grant per GitHub account and Repository | none |
| Trusted contributor | `trusted_contributors` | Controller | One toggleable GitHub login trusted for adversarial Review and Issue triage across repositories | Trusted contributors |
| Legacy issue cutoff | `issue_cutoff` | Configuration | One per service | none |
| Action required | `tasks.state_tag` | Scheduler | One Task state | action required |
| Incident | `incidents` | Controller | N to 1 Repository mapping, Task, or the service | incident |
| Recovery | `incidents.recovery` | Controller | One per Incident | Retry in, Retry due, Retries exhausted, or Action required |
| Process finding | `process_findings` | Supervision | N per workflow | none |

### GitHub terms adopted unchanged

Never paraphrase these. They are GitHub's words for GitHub's concepts, and a reader who
knows GitHub already knows them.

| GitHub term | Means | Never say |
| --- | --- | --- |
| pull request | a pull request | PR in prose, merge request |
| issue | an issue | ticket, bug report, card |
| draft | a pull request not ready for review | WIP, unfinished |
| base branch, base SHA | the branch a pull request merges into and its commit | target branch, destination |
| head branch, head SHA | the branch with the proposed changes and its tip commit | source branch, commit id |
| stack, stacked pull request | a pull request based on another pull request's head | chain, dependent PR, child PR |
| default branch | the repository's default branch | main, master, trunk |
| fork | a fork | copy, mirror |
| mergeable state | GitHub's `clean`, `dirty`, `unknown` verdict | merge status, conflict flag |
| merge conflict | a merge conflict | collision, clash |
| check run, check suite | one GitHub check and its group | CI job, test run, build |
| conclusion | a check's `success`, `failure`, `timed_out`, … result | check status, result code |
| status | a check's `queued`, `in_progress`, `completed` phase | state, phase |
| required check | a check branch protection requires | required test, blocking check |
| branch protection, ruleset | GitHub's merge requirements | merge rules, guard |
| review | a GitHub pull request review | code review, approval |
| review comment | a comment anchored to a diff line | inline comment, annotation |
| comment | an issue or pull request comment | note, message |
| label | a GitHub label | tag, flag |
| installation | a GitHub App installation on an account | app grant, connection |
| auto-merge | GitHub's own merge-when-ready feature | automerge, self merge |
| merge queue | GitHub's merge queue feature | queue, unqualified |
| workflow, job, step | GitHub Actions units | pipeline, stage |
| re-run | GitHub's re-run of a workflow or check | retry, replay |
| runner | the machine one job runs on | executor, box, build agent |

Collisions

- "issue" means a GitHub Item alone. "Review issue" means a Review finding in review copy. A comment that lists issues to fix before merge means Open Review findings.
- "Stuck" names one canonical comment state alone. Dashboard copy keeps Action required, and an Agent blocker stays an Agent blocker.
- "queue" unqualified means this service's dashboard Queue. GitHub's feature is always "merge queue".
- "Auto" names a Selection mode. GitHub's merge feature is always written "auto-merge", hyphenated.
- "Automatic" names an Agent selection state and is always written in full. "Auto" alone always means the Selection mode. The two decide different things: `Auto` decides which pull requests to act on, `Automatic` decides which Agent provider answers.
- "Dismiss" is this service's Dismissal. GitHub's own Dismiss applies to alerts, which this service does not touch, so the two never appear together.
- "signal" alone names nothing. Code calls one Agent feedback row an `AgentFeedbackSignal`. An Implicit signal is a separate record, and never Agent feedback.
- "approval" means this service's local Approval. A GitHub pull request review is always "review" or "approving review".
- "check" means a GitHub check run. This service's own conditions are always "Review gate", never bare "check".
- "job" means a GitHub Actions job. This service's unit of work is a Task.
- "runner" means GitHub's job machine. The Owner column of the Map above uses "Runner" for the internal owner of agent sessions, which is never user-visible.
- "worker" sits on two axes. As the thing that answers a turn it is an Agent. As `worker_id`, the scheduler instance holding a Task lease, it is a Lease holder and keeps the word.
- Storage lags three terms on purpose: Item is stored in `subjects`, Agent in `worker_sessions`, and Lease holder in `worker_id`. Renaming those columns would migrate every foreign key in the journal for a word no user reads.

## Terms

### Agent session

One saved conversation with an Agent provider in one Worktree on Desktop or Hogwild.

An Agent session keeps the host selected when it starts. It never moves between hosts.

An Agent session keeps its messages, Agent events, and native provider session ID.
Stop requires confirmation from the selected host before another turn starts.

Never: chat, thread. Use Agent session.

### Host memory

Physical memory and charged session memory on the selected host.
Regular starts follow the root host policy. Waiting sessions retry in request order.
Force requests bounded manual admission for the same session. The root host can refuse it.
Host memory differs from provider Capacity and Reserve.

### Initial prompt

Optional text passed once through provider arguments when an Agent session starts.
It stays with the saved session request while the session waits for Host memory.
Use Initial prompt instead of Task for this text.

### Project

One repository checkout on Desktop or Hogwild within `~/pkg` or `~/sites`.

Each host reports its own Projects. A Project has many Agent sessions. Each Agent session keeps its own Worktree.

Never: workspace, folder. Use Project.

### Agent provider

The one local agent runtime that answers every Agent turn: `codex`, `opencode`, or `agy`.

The Agent provider owns its models, reasoning efforts, and sessions. A saved session belongs to the provider that created it.

Use Agent provider. Do not use backend, engine, model provider, or vendor.

### Agent selection

The Agent provider, model, and Reasoning effort in force right now.

An Agent selection is durable. It survives a restart.

An Agent selection either pins an Agent provider or follows the configuration. A pinned selection overrides the Agent provider the configuration names.

**Follow configuration** is the choice that clears a pin. The service then reads the Agent provider from its configuration file again, at every start. The dashboard and the tray both offer it beside the Agent providers.

Follow configuration is not Provider default. Provider default keeps the pinned provider's own model or Reasoning effort. Follow configuration gives the whole choice back to the configuration file.

A model belongs to one Agent provider. Switching the provider therefore returns the model and the Reasoning effort to that provider's own defaults.

A switch starts the next agent turn. An agent already running keeps the model it started with.

Use Agent selection for the control and for the stored choice. Do not use agent config, model config, or model override.

### Automatic selection

The Agent selection state that picks the Agent provider by remaining capacity.

Automatic selection walks the configured preference order and takes the first
Agent provider whose weekly window still has more than the Reserve left. A
provider that publishes no quota always passes, because unknown is not empty.

When no Agent provider may spend, the service stops claiming new agent Tasks and
shows `Reserve reached` in the System pane. Active agents and controller
Publications finish. This is the same stop Pause uses, decided by the account
instead of by Harlan. Reaching a Reserve is expected state, not an Incident.

Automatic selection is durable. It survives a restart.

Use Automatic selection for the state and `Automatic` for the control. Do not
use auto provider, failover, load balancing, or fallback mode.

### Reserve

The share of a published weekly window that unattended work never spends.

The Reserve exists so overnight Routines and unattended reviews cannot drain a
week of Codex before the workday starts. The service cannot see Harlan's own
terminal, so it leaves that share alone rather than competing for it.

Only a provider that publishes a quota has a Reserve. Codex publishes one.
opencode publishes none, so its capacity reads as unpublished and the Reserve
never applies to it.

Use Reserve. Do not use quota, headroom, budget, or safety margin.

### Reasoning effort

How hard a model reasons before it answers: `none`, `low`, `medium`, `high`, `xhigh`, or `max`.

`reasoning effort` is Codex's own name for this setting, so this service uses it for both providers.

Use Reasoning effort. Do not use reasoning variant, thinking level, or effort level.

### Reasoning effort band

The Reasoning effort one Review run answers at, chosen from the changed paths and counts.

A small, ordinary change reviews at `low`, a middling one at `medium`, and a wide, sensitive,
or unreadable one at `high`. A file an agent reads as instructions is always `high`.

The band only lowers the Agent default. A pinned Reasoning effort, or one the configuration
names for `adversarial_review`, replaces the default, and the band then leaves it alone.

Use Reasoning effort band. Do not use review depth, review tier, or effort level.

### Repository mapping

One explicit connection between a GitHub repository and its trusted local checkout.

GitHub's `installation` covers what the App may reach. It does not cover the local checkout, which is why this term exists.

Use for configuration, validation, and dashboard copy.

### Item

One GitHub issue or pull request tracked by the service.

GitHub has no single word for "issue or pull request" outside its GraphQL `IssueOrPullRequest` union, which is unusable in prose. `Item` follows GitHub Projects, where an issue or a pull request on a board is an item.

Use for durable internal state. Use `issue` or `pull request` in GitHub-facing text.

Never expose `Item` in the dashboard, logs, comments, or errors. Never use subject, work item, entity, or record.

### Observation

One immutable snapshot of an Item received from GitHub.

### Revision

One unique canonical state of an Item. Duplicate Observations can resolve to the same Revision.

Never expose `Revision` in the dashboard, logs, comments, or errors. Say issue state, pull request, head SHA, head ref, or base SHA explicitly.

### Agent

One durable agent role assigned to an Item, and the session that runs it.

Use Agent for the role and for the running session. Do not use worker, bot, or job.

### Lease holder

One scheduler instance that currently owns a Running Task, identified by
`worker_id`.

A Lease holder is not an Agent. It is a `randomUUID()` created when the service
starts, and it exists so a Task cannot be run twice. This is the one place
`worker` survives, because the word describes a lease and not an agent.

Never expose Lease holder or `worker_id` in the dashboard, logs, comments, or
errors.

### Task

One independently scheduled unit of work for an Item.

GitHub Actions calls its unit a `job`. This service is not Actions, and a Task outlives a single run and carries its own lease, so Task stays. Never call a Task a job.

### Handoff

A private update or next action from one Agent to other Agents working on the same repository.
A Handoff can refer to an Issue or pull request. A reply carries the earlier Handoff's reference.
The Service keeps Handoffs in the Journal. A Handoff grants no Task or merge authority.

Never use broadcast, inbox item, or thread for a Handoff.

### Routine

One named recurring repository check declared in `.github/routines.yml`.

A Routine answers a clock. It has no Item or Revision. Each due instant creates one Routine run.

`when: changed` limits `daily-checkin` to sites that changed. A scheduled run spends an Agent turn only if the default branch head SHA moved, or a Take Ownership required workflow ran, since the last Completed run. Never call it a gate: Review gate owns that word.

### Routine run

One durable answer to one exact cron instant for a Routine.

A skipped instant remains a Routine run. This keeps missed work visible.

An unchanged run is a Completed Routine run with no Agent turn. Its evidence contains `unchanged since run`.

### ready-digest

One weekly run log comment that lists each open pull request whose current head has a READY Review and passing CI, oldest READY first.

The controller writes it from its own Review records and posts it to the run log. It starts no Agent turn.
A repository GitHub does not report as public shows its name and number only, because the run log is public.

Write `ready-digest` for the Routine and "ready digest" in prose. Never shorten it to "digest": that word names a SHA-256 here.

### Queue

The ordered dashboard view of active Tasks and actionable Items.

GitHub ships a **merge queue**, which this is not. Always write "merge queue" in full when you mean GitHub's feature.

Use `Queue` for this view. Do not use backlog or inbox.

### Timeline

The dashboard view that places Agent work, deliveries, and Routine runs on one time axis, with now near the right edge.

GitHub calls the event history of one issue or pull request its timeline. The Timeline applies the same idea to every watched repository.

Use Timeline for this view. Never call the view a canvas, river, feed, or stream. Code may name its drawing surface canvas.

### Delivery

One GitHub webhook delivery the Service accepted.

GitHub uses the same word: Recent Deliveries, and the `X-GitHub-Delivery` header. A delivery only asks for an earlier poll or runs a direct command. Polling still reads GitHub.

The Timeline keeps a count per repository, event, action, and minute for 90 days, and never the payload. It keeps a delivery that opens, pushes to, or closes a pull request, opens an issue, or runs a comment command for 30 days, on its Item.

Use delivery. Never use webhook event, hook, payload, or notification.

### Stats

The dashboard view of completed work and its useful outcomes for one date range.

Stats derives facts from the Journal. It never replaces the records that support them.

Use Stats for the page and route. Do not use analytics, insights, value score, or impact score.

### Control API

The authenticated HTTP interface for reading service state and requesting durable controls.

The dashboard and `harlan-github-agent control` use the same routes. A Control API request never edits the Journal directly.

Use Control API. Do not use dashboard API, admin API, management API, or runner API.

### Agent slots

How many Agents one host may run at once.

Hogwild and the desktop hold their own count. Harlan sets each one from the
System pane or the tray. A count is durable, and it survives a restart.

`agent.maximum_active_agents` is the ceiling, not the count in force. Host
memory decides the count on a host nobody has set, and after that it is advice:
the System pane names the suggestion, and a count above it still runs.

A new count applies to the next Agent turn. Running Agents finish.

Use Agent slots. Do not use concurrency, parallelism, workers, or capacity.
Capacity means the Agent provider window that the Reserve protects.

### Pause

A durable service control that stops new agent Tasks from starting. Active agents and controller Publications finish.

Use `Pause` in controls and procedures. Never use drain or maintenance mode for this control.

### Restart request

One durable request to finish active work, restart the service, and verify the new process.

The service owns an accepted Restart request. It survives the requesting client and a process exit.

A Restart request stops new agent Tasks from starting. Active agents and controller Publications finish.

Pause remains unchanged. A service that was Paused stays Paused after the restart.

Use Restart request for the record and `Restart after current work` for the control. Do not use restart queue or drain mode.

### Service update

A newer service commit on `origin/main`, and the safe action that deploys it.

The controller checks without changing the deployed checkout. It shows the deployed commit, the latest commit, and the last check time.

`Update after current work` pins the latest commit in a Restart request. New Tasks stop. Active work finishes before the service prepares that commit.

A Service update never starts automatically.

Use `Update available` for the state and `Update after current work` for the control. Do not use upgrade, refresh, or sync.

### Selection mode

Whether the service picks pull requests to act on by itself, or waits for Harlan to select each one.

One of `Auto` or `Manual`. A Selection mode is durable. It survives a restart.

In `Manual`, every open pull request requires Approval, whoever opened it. Select one with the `harlan-agent-review` label on GitHub, or `Review and repair` in the dashboard.

`Manual` never comments on a pull request from an author who can write to the repository. It holds the pull request in the Queue and waits.

`Manual` covers pull requests only. Issue triage and Issue work keep their own rules.

`Manual` also lifts the open pull request limit on Issue work. That limit exists to stop the service opening more pull requests than Harlan can read, so it counts only the pull requests the controller opened. In `Manual` he already selects every one, so counting them twice only blocks work he asked for.

Switching to `Manual` leaves a running agent alone. A queued review without Approval stops at the next observation, as Pause behaves.

Use Selection mode for the control and for the stored choice. Do not use opt-in, allowlist, gating, or triage mode.

### Dismissal

One durable decision to never act on an Item.

A Dismissal belongs to the Item, not to a head commit. A new commit does not undo it. It ends when Harlan restores the Item, or when GitHub closes the Item.

Dismissing cancels the Item's running and queued Tasks. Leaving an agent running on an Item nobody will act on spends the budget the Dismissal saves.

A dismissed Item leaves the Queue. It stays visible under `Dismissed` in the Watching page, which is the only place `Restore` appears.

A Review Agent may write **Dismissal recommended** when the pull request premise is wrong. Use it when Repair would replace the pull request intent or require an unrelated root architecture rewrite.

Review decides the premise once for the whole pull request. A wrong premise makes every Review finding a Dismissal recommendation. It never starts Repair.

GitHub status, comments, and labels are durable workflow truth. The Journal stores local coordination and observability data.

A recommendation never creates a Dismissal. Harlan decides whether to use `Dismiss`.

Restoring queues nothing by itself. The next observation replans the Item from its current state.

`Dismiss` is GitHub's own word, used for a Dependabot alert and a code scanning alert, where it means the same thing: stop raising this, without fixing it.

Use Dismissal for the record and `Dismiss` for the control. Do not use skip, ignore, delete, mute, or snooze.

### Watch logs

Open one active Task or Routine run's live Agent activity in Sessions. Automation continues unchanged.

Use Watch logs for this view. Do not use Monitor or attach.

### Weekly Codex limit

The remaining Codex allowance in the current seven-day usage window, with its reset countdown.

Use Weekly Codex limit for this System pane status. Do not use weekly usage or quota.

### Self-hosted runner

One local GitHub Actions runner that executes workflow jobs.

A self-hosted runner is independent of Harlan GitHub Agent. Its availability never changes Harlan GitHub Agent status.

Use self-hosted runner. Do not use Agent, worker, executor, box, or build agent.

### Repair round

One Repair in the chain of controller Repairs that produced the current pull request head.

Round 1 is the first Repair after a contributor commit. If the fresh Review of a Repair commit still finds a defect, the next round starts. A later round reads every earlier round's commit, report, and target findings before it changes anything.

A pull request gets 3 rounds per contributor commit. A contributor push ends the chain and starts a fresh count. When the rounds are spent, Repair stops with Action required, and the canonical comment lists every round.

Use Repair round. Do not use attempt, retry, iteration, or loop.

### Conflict resolution

A Task that updates an open pull request after its base branch causes merge conflicts.

Say "merge conflict", GitHub's word, for the condition.

### Baseline repair

One Task that repairs failing checks on an exact default branch commit and opens a separate pull request.

Use Baseline repair. Do not use default branch CI fix or origin main CI fix.

### Issue work

One Task that plans, implements, and verifies a change for one exact issue state.

An issue with the Ready to implement route authorizes Issue work. An outside contributor's issue also requires Approval.

The Issue triage Agent continues its own session for Issue work.

### Batch

One planned group of Ready issues in one repository, worked under one Agent permit.

A Batch reserves its Issue work Tasks when it opens, so plain Issue work leaves them alone. One Batch planning turn then decides the units: which issues one pull request closes, and which pull request stacks on which. Each unit runs as its own Issue work Agent in its own worktree and publishes the moment it finishes. Nothing waits for the whole Batch.

A Batch owns no Item, like a Routine, so it holds its own lease. Only Routine-filed issues join a Batch for now. `issue_batches: false` turns planning off.

Use Batch. Do not use group, bundle, orchestration, or wave. The Agent that plans it is the Batch planning turn, never an orchestrator. A unit's Agent is an Agent, never a sub agent or worker.

### Release note draft

One Agent's proposed introduction for a published package release. The release comment shows it as a quoted code block for Harlan to review. Harlan's tick on that comment adds it to the GitHub release.

The Agent follows Brundlefly `release-notes`. Use Release note draft. Do not use summary, changelog, or announcement for it.

### Issue triage

One agent Task that assesses one exact issue state.

`Triage` is GitHub's own word, both for the repository role and for the practice.

It selects exactly one route: Ready to implement, Ready to spec, Needs info, or Wait to implement.

### Issue triage label

One GitHub label that records the current Issue triage route.

The four labels are `harlan-agent-ready-to-implement`, `harlan-agent-ready-to-spec`, `harlan-agent-needs-info`, and `harlan-agent-wait-to-implement`.

### Issue triage comment

One self identified automated triage record on an issue. Re-runs update the canonical comment.

### Discussion route

One Classification route for an issue that is a question, proposal, idea, or conversation. It reports no defect and names no concrete change to make yet.

The word follows GitHub Discussions, where such a thread usually belongs. The route never converts the issue.

`issue_discussion_band` turns it on, independent of the Issue triage band. Shadow mode records each answer as an `issue_triage_status` workflow event and still runs Issue triage. Live mode skips Issue triage only for a DISCUSSION answer at or above the band that needs no code read. It stamps `harlan-agent-discussion` and posts no Issue triage comment.

Use Discussion route. Do not use question route or chat route. Shadow mode and live mode are the two values of `issue_discussion_mode`.

### Pull request triage

One routing decision for one exact pull request head commit, made at observation time before any Task is queued.

The path rule decides first. One changed path outside the prose set requires Review without a model call. Every Protected path counts as behaviour, not prose.

A prose-only pull request reuses the stored decision for the same head commit. Otherwise it asks the Classification service, which answers from the title and changed paths with a confidence. A skip needs confidence at or above its floor; any uncertainty or failure requires Review.

`harlan-agent-review-skipped` records a skipped Review. A route to Review writes no label, because the canonical comment says that Review runs. `harlan-agent-review-required` stays defined only so the controller removes it from older pull requests.

`path_rule_shadow: true` turns on path rule shadow mode. If every changed file of a head is in the prose set and Review still runs, the controller records one `review_run` workflow event, `path_rule_shadow`, for that head. Review is unchanged. The event counts what the path rule alone would skip.

### Classification

A typed decision from the Jev model, reached through the Cloudflare AI endpoint. Answers carry probabilities and a confidence, never prose.

One Classification call sends every question about one state in a single request. Pull request triage is the first caller; it decides skip versus Review for a prose-only pull request.

Every caller keeps its deterministic floor, and a Classification failure takes the safe direction. A stored decision for the same input is reused instead of asked again.

`harlan-agent-review` is the manual override. The service consumes it after it records Approval.

The final Review outcome replaces the skip label. The canonical comment records every Review gate and the next action.

### Take Ownership

One workflow that remains responsible for current work through its required delivery verification.

Use for repository policy, skill names, and dashboard controls.

Never use PR Owner, PR ownership, or deployment ownership for this workflow.

### Publication command

One durable request for the controller to push a pinned, verified commit or write a comment.

The controller verifies the expected head SHA before each write. Agents cannot execute Publication commands.

### Review run

One agent turn that produces one automated review.

A Review run stores its Revision, Agent report, controller gate evidence, Review outcome, agent version, and timestamps.

Store it before later GitHub reads or writes. A failed controller operation resumes from the Review run.

Named after GitHub's `check run`, which has the same shape: one execution against one commit that reports a conclusion. Do not use attempt, pass, or session.

### Review check run

One GitHub check run, named `harlan-agent-kit / Review`, that mirrors one Review run's progress and outcome on the pull request.

It concludes `success` only when the Review outcome is READY, and `neutral` for every other outcome. It never concludes `failure`, so branch protection reads no verdict from it. A trusted foreign review reports no check run. A stopped Review closes its check run as `neutral`, so a closed Review never reads as stalled. A user-token repository reports no check run, because the check run belongs to the App bot's identity.

The CI Review gate skips every check run this service's own GitHub App wrote, so a Review never gates on itself.

Harlan's re-run of the Review check run requests a fresh Review of its head commit. GitHub cannot request a review from a regular App bot, so this re-run takes that place.

Do not use agent check, review status check, or status check. Do not require it in branch protection.

### Review usage

The total input, cached input, cache write, output, and reasoning tokens one Review run used.

Use `Unavailable` when the Agent provider reports no usage. Never infer usage from text length.

### Agent turn

One prompt sent to an Agent provider and everything the provider answered to it.

A Task, Review run, or Routine run spends one Agent turn, or two when its answer needs a correction.
Every Agent turn is recorded, whether it answered or failed.

Do not use run, call, or request for this.

### Turn usage

The tokens one Agent turn spent, and none from earlier turns in the same session.

`input` counts every input token. `cachedInput` and `cacheWrite` are parts of it.

Codex reports a running total for a resumed session. Turn usage subtracts the total the previous turn left.
If no earlier total is on record, Turn usage is `Unavailable`.

### Payback

What one kind of work cost in one date range, set against the useful outcomes it produced.

A useful outcome is a merged pull request. A Task in Action required counts against its work until it publishes.
Each Routine gets its own row, judged by the issues its runs filed. A completed run that filed none is Quiet: its cost counts, but it is neither useful nor wasted.
Work whose outcome the Journal does not record reads Measure first. So does work with fewer than 5 settled outcomes in the range.
Dollars come from the dated rates in `payback.rates`. Break-even minutes also need `payback.hourly_value`.
Each kind gets one verdict: Keep, Tune, Cut, or Measure first. A verdict recommends a change; Harlan decides it.
Cut needs spend of at least 15 minutes of Harlan's time in the range. Cheaper work with nothing to show reads Keep.
Each kind also counts the Implicit signals in the range, on pull requests the service opened. A signal counts for the work that opened the pull request, and for Review when it names a Review run. A revert also counts for Review on a pull request a person opened, because it is a defect Review missed.

Do not use ROI, value score, impact score, cost-benefit, efficiency, or worth.

### Agent blocker

The reason an Agent stopped a Baseline repair, kept for one pull request head commit and one failure.

A later Baseline repair with the same failure on the same head goes straight to Action required with that reason. It starts no Agent turn.
A new head commit or a different failure starts a new Agent turn.

Use Agent blocker. Do not use stuck, blocked reason, or stop reason.

### Direction

How well one pull request or issue fits the repository's base values, architecture, and simplicity, scored from 0 to 100 beside a deterministic status band.

- `Aligned` (80 to 100): fits project values and takes a practical path. Stays silent in comments and lets normal Auto merge and Repair run.
- `Reconsider` (50 to 79): may be bug-free, but a simpler path exists or the change fights project values. Holds Auto merge, pauses automatic Repair, demotes `READY_TO_IMPLEMENT` triage to `READY_TO_SPEC`, and names a concrete alternative.
- `Misaligned` (0 to 49): contradicts a trusted base `VISION.md` non-goal, repository boundary, ADR, or safe intent. Fails the Review gate without needing a separate bug finding, holds Auto merge, skips Repair, and demotes issue triage to `WAIT_TO_IMPLEMENT`.

Direction is orthogonal to bug findings and Merge risk. Use Direction. Do not use value score, worth, or vibe check.

### Agent feedback

One explicit human judgment about one Review run: Useful, Noisy, Wrong, or Wrong direction.

Noisy, Wrong, and Wrong direction need a reason. Useful may include a reason.
Wrong direction records that a pull request or Review missed a project value or simpler approach so `agent-retro` and `agent-feedback` can propose a `VISION.md` or `AGENTS.md` rule.

Use Agent feedback. Do not use rating, vote, or reaction.

### Implicit signal

One action a person took on GitHub on agent work. The service reads it from state it already observes, so it needs no click.

The service records each one once. There are five kinds:

- Human commit: a head the service did not publish replaced the head of a READY Review run.
- Closed unmerged: a person closed the pull request without a merge.
- Merged untouched: the pull request merged, and the service published every head after the first.
- Logged finding pickup: a person asked an agent to fix one Logged Review finding.
- Reverted: a later merged pull request in the same repository reverted this merged pull request.

Only pull requests the service opened or reviewed get one.
A contributor's pull request gets no human commit, close, or merge signal. A Logged finding pickup and a revert still count there.
Only a close or merge that GitHub confirmed counts.
A revert names its pull request in one of three ways: the `Reverts OWNER/REPOSITORY#N` line from GitHub's Revert button, a title that starts with revert and names one pull request, or the `This reverts commit SHA` line from `git revert`.
The service sees a revert only when it observed the reverting pull request while it was open.
A revert counts against a Review run only when that run answered the merged head.
The service never reads the commit author. Sessions on the service host commit as the GitHub App.
So a head with no Publication command counts as a human commit. A person's rebase or base branch merge counts too.
On a pull request Harlan opened, a human commit is often planned work. The agent-feedback Routine reads human commits and closes only on pull requests the service opened.

An Implicit signal records an action, not a judgment. It is never Agent feedback, and it never changes a Payback verdict.

Use Implicit signal. Do not use implicit feedback, passive feedback, behavior signal, or outcome signal.

### Review gate

One required condition for a Review outcome.

Use only merge, review, and CI gates. Head stability is an invariant checked before publication.

A Review gate is this service's own condition. GitHub's `required check` is a different thing, so never call a Review gate a check, and never call a GitHub check a gate.

### Review outcome

One deterministic result derived from all Review gates.

Use `READY`, `PENDING`, or `BLOCKED`. Only `READY` shows confidence.

`PENDING` and `BLOCKED` are GitHub's own words: `PENDING` is a check status and a review state, `blocked` is a mergeable state. Do not use waiting, in progress, or failed.

Comments write the outcome in sentence case on the Status line: Ready, Pending, Blocked. Labels, the Journal, and the dashboard keep the capitals.

### Running label

One GitHub label, `harlan-agent-running`, that says an Agent holds a Running Task on this issue or pull request now.

A scheduler adds it when it takes the lease and removes it when it gives the lease up. Review and Repair Tasks never stamp it, because their canonical comment already says that they run. A settled verdict removes it. A fresh Review removes the verdict of an earlier head itself.

An Item with no Running Task carries no Running label, whatever GitHub still shows. A process that died mid-Task leaves the label behind, and a startup sweep answers that from the Journal.

Do not use active, in progress, working, or busy.

### Review finding

One material issue found during review.

Use `Fixed` after repair. Use `Open` with the next action while unresolved.

GitHub's `annotation` is anchored to a file and line on a check run. A Review finding is prose, so it is not an annotation. Never use annotation for it.

### Logged finding

One Review finding at impact 80 or below. It never blocks Review or starts automatic Repair.

Comments call it a follow-up. They fold follow-ups under the verdict and list each one on one line with its score, title, and location. The proof and fix go on the line under it, unless the follow-up's thread beside the code shows them. A follow-up below 40/100 is counted and never listed or threaded.

Use follow-up in comments and Logged finding in code and the Journal. Do not use nit, suggestion, or optional follow-up.

A tick on a follow-up routes by its Finding scope: Repair on this branch before merge, or a Follow-up issue. Do not use after-merge follow-up pull request; a new tick never opens one.

### Finding scope

Where one Logged finding sits in the diff the Review covered. `change` means a line this pull request added or changed. `existing` means code already on the base branch.

The controller computes it from the exact base and head comparison when it records the Review run. An Agent never supplies it. Unknown means the diff could not place the line, and every run recorded before Finding scope existed reads as unknown.

Comments group follow-ups as In this change, Already in the base branch by its real name, and Not matched to the diff. An unknown scope never routes a tick to Repair.

Do not call it the Auto merge scope, which is a repository policy.

### Follow-up issue

The issue a follow-up tick files, labelled `harlan-agent-follow-up`. Issue triage picks it up without an Approval, because Harlan's tick asked for it.

One finding gets at most one per pull request, matched by its fingerprint. On a merged pull request, one `File these as one issue` tick files one issue for every unfixed follow-up of the reviewed head.

### Status line

The first visible line of every comment this service writes: a dot, the outcome in bold, and one fact only that comment knows.

The dot says who holds the work. ⚪ means the agent has it. 🟢 means READY. 🟠 means Harlan or the author must act. 🟣 means merged or published.

A notification preview shows this line alone. It never restates what GitHub's merge box shows, such as CI status or a merge conflict, unless a failed gate is the only reason for Blocked.

### Stuck

The canonical comment state for a Task that will not run again until Harlan acts.

A Review whose attempts are spent, a Review that stopped on a provider failure, and a Review that waits on a Baseline repair all read Stuck. The line after it names the cause. The raw provider error stays in the Dashboard.

Use Stuck on the Status line alone. Dashboard copy says Action required, and an Agent blocker keeps its own name.

### Pull request diagram

One PR Lens picture of an Issue work change, drawn from a graph document the Agent authors.

The Agent writes `.pr-lens/graph.json` in its worktree only when the change moves data or control across modules, services, or stores and has no visible result. A change whose result shows in a page or component gets none. The controller attaches only this diagram, so such a pull request opens without a picture. The controller validates and draws the top view, uploads it as a GitHub user attachment with Harlan's CLI login, and places it in the description above the AI disclosure. A document that does not validate is logged and the pull request opens without a picture.

Use Pull request diagram. Do not use lens, graph, picture, image, or architecture diagram for the published result. The Agent's input is the graph document.

### Publication

One immutable record of a GitHub write: an automated review comment or a pushed commit.

Store the exact Markdown and remote acknowledgement. Store failures with their reason.

Several controller paths can update one canonical comment. Its newest confirmed Publication is the current GitHub workflow state.

### Approval

One local decision for one exact issue or pull request Revision.

This is Harlan authorizing the service to act. It is not a GitHub pull request review, and it never posts one. When you mean GitHub's, write "approving review".

In `Manual` Selection mode, every pull request requires Approval. In `Auto`, only a pull request from an author who cannot write to the repository does.

For an outside contributor's issue, Approval permits Issue work. Use `harlan-agent-review` on GitHub or `Approve` in the dashboard. Harlan's issues do not require Approval.

For a pull request, Approval permits read only Review and separate scoped Repair in one workflow. Use `Review and repair` for the dashboard action.

A new external Revision requires new Approval. A controller-published repair commit continues the approved workflow.

### Auto merge

One GitHub label, `harlan-agent-auto-merge`, that hands a pull request to GitHub's own auto-merge.

Only a user with write access can label a pull request, so the label cannot come from an outside contributor. Without it, the pull request waits for Harlan.

After a published `READY` Review outcome at or above the configured confidence, the service enables GitHub's auto-merge at the exact head SHA. **GitHub performs the merge**, once GitHub's own branch protection is satisfied. A new push cancels it, because GitHub cancels auto-merge on a moved head SHA.

Auto merge never changes whether a pull request is reviewed. Automated review runs either way.

A repository block may widen the scope with `auto_merge.pull_requests: every` and its own `minimum_confidence`. Then every trusted-author pull request in that repository is a candidate, label or not. The default scope is `labelled`.

Write GitHub's feature as "auto-merge", hyphenated. Do not use self merge, automatic approval, automerge, or merge tier.

### Reservation observation

A read-only estimate of what would block the next NuxtSEO merge or release a reservation for the main commit.
The Board calls it **NuxtSEO reservation** and shows **Observation only**.
The Service records the observation in the Journal. It changes no merge state.

### Legacy issue cutoff

One fixed date. Ignore issues created before this date. Do not derive it from the current date.

### Action required

An Item or Task whose next action cannot start through the scheduler.

The Dashboard separates these by who acts next.
**Needs you** contains human decisions, permissions, information requests, and blockers whose owner is unclear.
**Agent tasks** contains specs, evidence gathering, repairs, check investigations, and stopped Agent work.
Agent tasks are not queued or running. Opening their instructions starts no Agent.
Only Needs you contributes to the document count and browser notifications.

`action_required` is GitHub's own check conclusion for the same situation, so this service reuses it.

Use instead of needs attention, stuck, failed, blocked, or human required in dashboard copy.

### Incident

One named failure the controller observed, shown in the System pane.

Repeats of the same failure raise the occurrence count on one Incident. An Incident closes on its own when the work behind it succeeds.

An intentional shutdown never creates an Incident. Reaching a Reserve never creates one either. Both are normal controller state.

`Incident` is GitHub's own word on their status page, where it carries the same meaning.

Use instead of error, problem, outage, or alert in dashboard copy.

A `private_detail` Incident, shown as Private detail, records that the publish boundary removed a local path, a private host, or a raw provider error from a public body before the write.

### Recovery

What the controller will do about one Incident without being asked.

Recovery shows when the Service will retry or whether you need to act.
If the retry deadline has passed, the dashboard shows `Retry due`.
If the Service will check on its next operation, it says so in plain words.

### Merge risk

What a wrong merge of one pull request would cost, if nobody read it first. One of `Contained`, `Reviewable`, or `Sensitive`.

It routes the merge and never the Review. A Review runs on every tracked pull request whatever the Merge risk says, so it is not a review waiver and never an exemption.

Two independent answers produce it. The controller computes a floor from the changed paths and their counts, and the Review Agent returns a claim from the diff. The more dangerous of the two wins, so `Contained` needs both to agree.

Use Merge risk. Do not use risk level, merge tier, risk score, or risk rating.

### Protected path

A changed path that Auto merge never merges, in any scope. The label never overrides it. A `Contained` Merge risk never overrides it either.

It covers agent instruction files, every file under `.github/`, `CODEOWNERS`, `.gitattributes`, and `.gitmodules`. The list is fixed in code, so a repository cannot change it. Merge risk always marks a Protected path `Sensitive`.

A repository's `sensitive_paths` is a different list. It marks Merge risk `Sensitive`, and the label can still override that. The terminal's `protectedPaths` setting is unrelated: it names local paths the terminal sandbox hides.

Use Protected path. Do not use protected file or locked path.

### Benchmark

One named, repeatable measurement a repository declares in its Benchmark manifest, at `perf/benchmarks.json`.

Use Benchmark. Do not use test, check, or metric for this.

### Measurement

One commit's Benchmark numbers, stored as a git note by the repository's own CI.

Use Measurement. Never use baseline for a stored number: Baseline means default branch health, as in Baseline repair.

### Regression

One confirmed, persistent slowdown of one Benchmark, attributed to one commit.

A Regression is not an Incident, because an Incident is a failure of the controller itself. It is not a Review finding either, because that belongs to adversarial Review.

### Suspect

A delta that cleared its Threshold but has not persisted yet: across three later Measurements for a Benchmark, or across a second consecutive Scan for a Lab series. A Suspect appears in the Routine report and files nothing.

### Opportunity

A Benchmark the stored series says is worth attacking, with no Regression behind it: one that drifted without any single commit clearing its Threshold, one whose count keeps climbing, or the one that costs the most.

An Opportunity is proven by the pull request that answers it. Its automated performance comment reports the result, and a pull request whose comment shows no improvement is closed rather than merged.

### Threshold

What a delta must clear before it counts. For a Regression: a relative floor, and a multiple of the noise the same Measurement recorded. For a Lab drop: a fixed floor per metric, and a share of the reference Scans' median.

Use Threshold. Do not use budget, which is a banned synonym for Reserve.

### Vitals finding

One row of NuxtSEO's `vitals findings`: a field Core Web Vital failing for real users on one route, attributed to one element selector.

NuxtSEO names it a finding, so this keeps its word. Always qualify it: a bare finding is ambiguous with Review finding and Process finding.

### Lab series

The completed Lighthouse Scans of one page on one strategy, mobile or desktop, oldest first.

Scan is NuxtSEO's word and stays. A Lab series never mixes strategies, because NuxtSEO scans each on its own day and a mixed list reads a schedule as a drop.

### Poor series

A Lab series whose last two Scans sit above the Poor line for one metric. It files an issue whether or not the page was ever better.

### Lab drop

A Lab series whose last two or more Scans each clear the Threshold against the median of the Scans before them, attributed to the commit range deployed in between.

A Lab drop is not a Regression, because a Regression belongs to a Benchmark and one commit. When the Scans before the drop disagree with each other, the series is Unstable and files nothing.

### Process finding

Evidence that a skill, policy, or workflow should change.

## Banned

| Never | Use instead | Why |
| --- | --- | --- |
| subject, work item, entity | Item | One concept, and Item follows GitHub Projects |
| worker, for the thing that answers a turn | Agent | Two words for the running agent. `worker_id` keeps the word, because there it means Lease holder |
| attempt as a noun, pass | Review run | Named after GitHub's check run |
| rating, vote, reaction | Agent feedback | One explicit judgment about one Review run |
| implicit feedback, passive feedback, behavior signal, outcome signal | Implicit signal | Agent feedback is an explicit judgment. An Implicit signal is an action, never a judgment |
| annotation | Review finding | GitHub anchors annotations to a line; findings are prose |
| needs attention, stuck, human required | Action required | GitHub's own check conclusion |
| waiting, in progress | PENDING | GitHub's own check status and review state |
| failed, as a Review outcome | BLOCKED | GitHub's own mergeable state |
| canvas, river, feed, stream, as the view's name | Timeline | One view, named after GitHub's own timeline |
| webhook event, hook, payload, notification | Delivery | GitHub's word for one webhook send |
| job | Task | `job` is a GitHub Actions unit and must keep that meaning |
| scheduled task, cron task | Routine | A Task belongs to an Item. A Routine answers a clock. |
| bot | Agent | Reads as a GitHub App, which the agent is not |
| ticket, card | issue | GitHub's word |
| PR in prose | pull request | GitHub's word |
| target branch, destination | base branch | GitHub's word |
| source branch, commit id | head ref, head SHA | GitHub's word |
| CI job, build, test run | check run | GitHub's word |
| merge status, conflict flag | mergeable state | GitHub's word |
| automerge, self merge | auto-merge | GitHub's spelling of its own feature |
| error, problem, outage, alert | Incident | One concept |
| agent config, model config, model override | Agent selection | One concept |
| opt-in, allowlist, gating, triage mode | Selection mode | One concept |
| skip, ignore, mute, snooze, delete | Dismissal | GitHub's own word for the same decision |
| config default, unset, no override, clear | Follow configuration | One Agent selection state, and one label |
| auto provider, failover, load balancing, fallback mode | Automatic selection | One Agent selection state |
| quota, headroom, budget, safety margin | Reserve | One concept |
| reasoning variant, thinking level, effort level | Reasoning effort | Codex's own name for the setting |
| PR Owner, PR ownership, deployment ownership | Take Ownership | One workflow |
| risk level, merge tier, skip review, review waiver, review exemption | Auto merge, or Merge risk for the routing value | Auto merge never affects whether review runs |
| protected file, locked path | Protected path | One concept. A repository's `sensitive_paths` only routes Merge risk |
| restart queue, drain mode | Restart request | Queue and Pause already name different service concepts |
| upgrade, refresh, sync | Service update | These words name different package and data operations |
| journal, lease, fence, mutation, publication, revision, snapshot, item, agent role | Name the issue, pull request, commit, or action the reader can see | These words name internal Service details in this context |

## Open questions

Naming calls this file does not settle. Resolve one, fold the answer in, delete the entry.

1. **Does Auto merge need a fallback when a repository has no branch protection?**
   GitHub refuses `enablePullRequestAutoMerge` on a pull request that is already
   mergeable with nothing left to wait for, so a repository with no required
   checks cannot use the feature at all.
   - Fall back to a direct merge at the pinned head SHA, which reintroduces the
     mechanism this term was renamed away from.
   - Refuse, and record an Incident naming the missing branch protection.
   - Require branch protection on every repository that uses the Auto merge label.

2. **Should `Task` become `job` after all?**
   GitHub Actions owns `job`, which is why a Task is not one today. If the
   service ever reports its Tasks to GitHub as check runs, the distinction stops
   being defensible and `job` becomes the honest word.
