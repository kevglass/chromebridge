# Chrome Bridge

A Mac app that holds one DevTools connection to your Chrome and shares it with every Claude session, account and project.

- **Window:** connection status, Connect/Disconnect, the agents using it, a live log, and settings.
- **Menu bar:** the same status at a glance, with the number of connected agents.
- **Command line:** `bin/chromebridge` (run it with no arguments for help).
- **Skill:** `skills/chromebridge`, linked into every Claude account folder when the app starts, and rechecked hourly.

## Build and run

```sh
mac/build.sh                  # makes "Chrome Bridge.app" here
open "Chrome Bridge.app"
```

Needs Node 22 or newer and Xcode's command line tools. Chrome needs remote debugging on (`chrome://inspect/#remote-debugging`), and
asks you to Allow each new connection. Rebuild if you move this folder, because the app remembers where it is.
Changes to `server/` need the app quit and reopened, but not rebuilt.

Closing the window leaves the bridge running. Quitting the app stops it. The command line starts the app if it isn't running.
To have it always there, add it in System Settings > General > Login Items.

## What "connected" means for agents

Agents send separate requests rather than holding a line open. One counts as connected if it made a request in the last 5 minutes
(the `activeMinutes` setting). Claude sessions are told apart by session id; older scripts appear by project or program name.

## Safety

- Listens on 127.0.0.1 only, and refuses anything sent by a web page. Any program running as you can use it.
- Typed text, cookies and token-like strings are hidden in the log. Evaluated code is shown, in memory only.
- `~/.chromebridge/bridge.log` records who, what and when, never request contents. Error messages are included.
- A Disconnect made in the app holds until you connect again or tell an agent to use `connect --force`.

## Request formats

| POST to | Body | Reply |
|---|---|---|
| `/tab` | `{tab, expression}` or `{tab, method, params}` | `{value}` or `{result}`, plus `tab` |
| `/` | `{method, params, sessionId}` (the old `~/cdp-bridge`) | Chrome's own reply |
| `/` with `x-token` | as `/tab`, with the project's default tab (older per-project scripts) | as `/tab` |

Also `GET /api/status`, `/api/log`, `/api/tabs`, `/api/stream`, and `POST /api/connect`, `/api/disconnect`, `/api/config`, `/api/project`.

## Files

`server/chrome.mjs` connection · `server/tabs.mjs` tab sessions · `server/server.mjs` HTTP, settings, log · `server/ui.html` window ·
`server/cli.mjs` command line · `mac/` the app · `~/.chromebridge/` settings and logs

Tests: `npm test`. They use their own headless Chrome and port, not yours.
