# Pulld for Harlan Agent Kit

Run [Pulld](https://github.com/harlan-zw/pulld) workflows for this repository.
This private package imports the standalone runtime at an exact Git commit.
It adds the existing GitHub App mapping and a Claude subscription provider.

Pulld runs a workflow only when someone requests it.
Pull request events start no workflow.
Pulld cancels a requested run if its pull request is a draft or closed.
The pr Skill writes the pull request description, so Pulld posts no automatic change summary.
Use `@pulld run change-summary` to request a change summary comment.
Use `@pulld review` for an explicit Pulld adversarial review.
A comment request needs repository write access.
Questions inside Pulld findings stay in their threads.
The existing Service owns automatic Review, Repair, conflict resolution, and releases.
The existing Service keeps its own Approval path for Review and Repair.

## Run

Use Linux, [Node.js](https://nodejs.org) 24 or newer, and the repository's pinned [pnpm](https://pnpm.io) version.
Install Claude Code and sign in with `claude auth login`.
The default model is `claude-opus-5-5`.

Keep an eligible Harlan Agent Kit mapping in the existing Service configuration.
The host reads its App ID, private key path, allowed owner, repository mapping, and database path.
It discovers repository and installation IDs through the App.
It stores no copied key or provider credential in its configuration.
Configuration and App key files must be owned, private regular files without a final symlink.

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm pulld doctor
pnpm pulld plan --pr 7
pnpm pulld run --pr 7 --request-id first-summary-7
```

`doctor` checks App access, workflow configuration, Claude installation, and Claude login without a model turn.
`plan` shows the selected workflow, pinned commits, capabilities, and limits.
`run` processes one pull request and reports its final state or retry hold.
Repeat the same request ID to recover that request without starting another run.

Start continuous processing with:

```bash
pnpm pulld serve
```

The controller polls every minute and exposes a private local control socket.
It requires no public HTTP listener or webhook routing change.
Each poll reads new `@pulld` comments and starts the workflows they request.
Use the managed user service for continuous processing.

## Install the user service

Use a Linux host with a systemd user manager and Node.js 24 or newer.
Sign in to Claude on that host before installing.
Keep the Service configuration and App key readable only by your user.
Enable user lingering if the controller must run after logout or reboot.

From a prepared checkout of the merged default branch:

```bash
pnpm install --frozen-lockfile
pnpm pulld:service install origin/main
pnpm pulld:service status
```

The installer accepts only revisions already merged into `origin/main`.
It archives the selected revision into its own private release directory.
It installs frozen dependencies in a separate store and builds the compiled consumer.
It checks App access and Claude login with temporary state before draining the serving controller.
It then enables `harlan-pulld.service` and waits for its private control socket.
The existing Service keeps its own process and database.

If a worktree installed dependencies with scripts disabled, prepare a fresh checkout before running these commands.
Use a separate store for that checkout:

```bash
pnpm install --frozen-lockfile --store-dir "$HOME/.local/share/harlan-pulld-bootstrap-store"
```

The unit pins absolute release and Node paths.
Its explicit `HOME` and `PATH` include `~/.local/bin` for Claude.
It uses private files and restarts after failure.
Its recovery step restores saved admission state once after an interrupted transition.

Use these commands for managed changes:

```bash
pnpm pulld:service update origin/main
pnpm pulld:service restart
pnpm pulld:service stop
journalctl --user -u harlan-pulld.service
```

Updates and restarts drain running work before stopping the controller.
They preserve an existing manual pause.
If startup fails, the manager restores the previous release and admission state.
Prepared releases remain available for inspection and rollback.
Use `pnpm pulld:service update MERGED_COMMIT` to select a previous compatible release.
Back up state before an upgrade that changes its database schema.

| Managed path | Default |
| --- | --- |
| `HARLAN_PULLD_HOME` | `~/.local/share/harlan-pulld`, under `XDG_DATA_HOME` when set |
| Release archives and dependencies | `$HARLAN_PULLD_HOME/releases` and `$HARLAN_PULLD_HOME/store` |
| Selected release | `$HARLAN_PULLD_HOME/current` |
| User unit | `~/.config/systemd/user/harlan-pulld.service`, under `XDG_CONFIG_HOME` when set |

Keep the managed root outside checkouts, Pulld state, and the existing Service database directory.
Use an owned state directory without a directory symlink.
Keep the same managed root after installation.
Set `HARLAN_PULLD_CONFIG` to select an absolute configuration path for the managed service.

## Operate

Other terminals send commands to the running controller through its private socket:

```bash
pnpm pulld status
pnpm pulld logs
pnpm pulld pause
pnpm pulld resume
pnpm pulld backup /absolute/path/pulld-backup.sqlite
```

Use `pnpm pulld inspect RUN_ID` for a specific run.
Use `pnpm pulld cancel RUN_ID` to cancel it.
`pnpm pulld drain` pauses admission and waits for running work.
Use `resume` to admit work again.
Pausing stops new task execution. Polling and workflow status publication continue.
Run one controller for this App, repository, and workflow.
Before an isolated GitHub test, stop the managed controller with `pnpm pulld:service stop`.
The upstream [operations guide](https://github.com/harlan-zw/pulld/blob/main/docs/guides/operations.md) explains durable state and recovery.

## Configure

| Setting | Default |
| --- | --- |
| `--config PATH` | `~/.config/harlan-github-agent/config.yml`, under `XDG_CONFIG_HOME` when set |
| `PULLD_KIT_STATE_DIR` | `~/.local/state/pulld-kit`, under `XDG_STATE_HOME` when set |
| `PULLD_KIT_MODEL` | `claude-opus-5-5` |

Use a dedicated state directory outside the Service database directory and repository checkout.
The host resolves symlinks before opening Pulld state.
Each state directory has one controller owner.
Changing the model requires finishing or cancelling runs pinned to the previous provider.

This consumer serves only `harlan-zw/harlan-agent-kit`.
Its Service mapping must remain enabled, owned, and authenticated through the configured App.
The allow-list accepts the whole owner or this exact repository.
It grants no access to other repositories or organizations.
Pulld rechecks this authority before paid work and result publication.
For a comment request, it also rechecks the requester's write permission.
If the App identity or mapped paths change, restart Pulld after checking the new configuration.

## Provider boundary

The standalone Pulld package supplies the Claude adapter and login checks.
The adapter starts one bounded text turn with repository text supplied as data.
It disables tools, MCP servers, user customizations, repository instructions, session persistence, and automatic retries.
Managed Claude policy still applies.
It uses a private temporary directory and removes each prompt after the turn.
It records input, cached input, output, and reported cost.
Pulld reserves a separate allowance for CLI prompt framing before invoking the provider.

The adapter uses the existing subscription login.
It requires no OpenAI-compatible API key.
See the official [Claude CLI reference](https://code.claude.com/docs/en/cli-reference) for these controls.

## Dependency updates

The catalog pins Pulld to an immutable standalone commit.
The `allowBuilds` entry approves only that Git artifact's packaging step.
When updating the pin, update its exact build approval and regenerate the lockfile.
Run the consumer checks before publishing the change:

```bash
pnpm --filter harlan-pulld typecheck
pnpm --filter harlan-pulld test:run
pnpm --filter harlan-pulld build
```
