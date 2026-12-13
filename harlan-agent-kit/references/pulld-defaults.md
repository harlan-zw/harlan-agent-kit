# Pulld personal defaults

[Pulld](https://github.com/harlan-zw/pulld) ships with public defaults: `pulld:auto-merge` as the auto-merge label, no default relay URL, no default fleet list, and public drivers only.

Harlan's personal Pulld defaults live here instead of inside `harlan-zw/pulld`.

## Repository `.pulld.yaml`

Set `autoMergeLabel` at the top level of each Harlan repository's root `.pulld.yaml`. This keeps Pulld aligned with `harlan-github-agent` and [auto-merge.md](auto-merge.md).

```yaml
version: 1
preset: strict
autoMergeLabel: harlan-agent-auto-merge
```

Nested `.pulld.yaml` files using `nested: inherit` keep the root `autoMergeLabel`.

Label safety rules and protected paths remain in [auto-merge.md](auto-merge.md).

## GitHub Actions variables

Set these values as GitHub organization or repository variables so workflows never hardcode personal endpoints or repository lists:

| Variable | Value | Used by |
| --- | --- | --- |
| `PULLD_RELAY_URL` | `https://pulld-relay.harlanzw.workers.dev` | `.github/workflows/pulld.yml`, `.github/workflows/pulld-automations.yml`, relay deploys |
| `PULLD_FLEET_REPOS` | `harlan-zw/pulld,harlan-zw/brundlefly,harlan-zw/mdream` | Pulld fleet workflows, `pulld digest` |

## Host bridge and daemon profile

On Hogwild and desktop hosts, configure the Pulld bridge and daemon under `~/.config/pulld/`. Never commit secrets.

### `~/.config/pulld/bridge.env`

Set the relay URL and host bridge secret for `pulld-bridge.service`:

```dotenv
PULLD_RELAY_URL=https://pulld-relay.harlanzw.workers.dev
PULLD_BRIDGE_SECRET=<host-secret>
```

`harlan-github-agent` reads `PULLD_RELAY_URL` from the environment or `~/.config/pulld/bridge.env` for dashboard bridge status.

See [Hogwild](../skills/hogwild/SKILL.md) for `pulld-bridge.service` operations.

### `~/.config/pulld/profile.yaml`

Pulld hides the internal `agy` driver from default public onboarding output unless the host detects or configures it. Enable `agy` explicitly in `driverOrder` on hosts that run Antigravity:

```yaml
defaultAgent: auto
driverOrder:
  - claude
  - codex
  - agy
  - opencode
```

Override the `agy` model with `models.agy` in `~/.config/pulld/profile.yaml` or with `PULLD_AGY_MODEL`.
