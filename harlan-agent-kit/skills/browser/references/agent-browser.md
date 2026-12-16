# agent-browser sessions

Verified with agent-browser 0.45.1 on Linux.

## Configuration

Never set `AGENT_BROWSER_CDP`, `AGENT_BROWSER_AUTO_CONNECT`, or `AGENT_BROWSER_SESSION` globally.
A global default attaches every new session to one browser.
Never pass `--profile` with an ordinary Chrome profile. It reuses that profile's cookies.

## Attached sessions

`harlan-browser connect` runs `agent-browser --session <identity>-<task-name> --pin-tab connect <endpoint>`.
The session stays attached until `close`. Later commands need no connection flag.
An explicit `--cdp`, `--auto-connect`, or `connect` replaces the session target.
Never pass one to an attached session, because it skips the helper's ownership check.

`--pin-tab` is sticky for the session.
The first command of a pinned session opens a new tab and leaves existing tabs alone.
Another session cannot take a pinned tab.
If the pinned tab closes, commands fail with `tab_gone`. Recover with `tab new` or `tab list`.

## Cleanup

`close` detaches from an attached Chrome and keeps that Chrome running.
`close` alone leaves the session's tabs open in an attached Chrome.
Run `tab close` first while the current tab is one the session opened.
Attached and headed sessions have no idle timeout, so always run `close`.
An owned headless session closes after one hour without commands. Still run `close`.

## Sources

- [agent-browser session management](https://agent-browser.dev/sessions)
- [agent-browser CDP mode](https://agent-browser.dev/cdp-mode)
