---
name: chromebridge
description: Drive the user's own signed-in Chrome through the shared Chrome Bridge app - read pages, run JavaScript, click, type, take screenshots, call APIs from a signed-in tab. Use whenever the user mentions the Chrome bridge, CDP bridge, debug port or "my Chrome", when a task needs a site they are signed in to (GitLab, Supabase, Vercel, admin consoles...), or to see, start, connect, disconnect or configure the bridge. Replaces ~/cdp-bridge and per-project bridge.mjs scripts.
---

# Chrome Bridge

One app holds the only DevTools connection to the user's Chrome, and every Claude account and project shares it.
Chrome shows the user an Allow prompt for each new connection, so **never open your own** (no `bridge.mjs` copies, no
Playwright `connectOverCDP`, no WebSocket to Chrome's port).

```sh
CB=~/cokeandcode/chromebridge/bin/chromebridge
$CB start             # opens the app if it isn't running, connects to Chrome, shows who is using it
$CB tabs gitlab       # id, profile, title, URL
$CB                   # all commands
```

Run `$CB start` first. Every command that needs Chrome also starts the app and connects by itself, waiting up to a minute
for the user to click Allow, so there is nothing else to set up.

## Using a tab

```sh
$CB eval <tab> 'document.title'          # or: eval <tab> -f script.js   (top-level await: wrap in an async function)
$CB front <tab>
$CB click <tab> --text "Save"            # also --selector, or x y
$CB type <tab> 'text'                    # into the focused field; -f file for long text
$CB key <tab> Enter
$CB wait <tab> 'document.querySelector(".done")' 30
$CB shot <tab> /path/shot.png            # then Read the image
$CB open <from-tab> <url>                # new tab in the same Chrome profile; prints its id
$CB close <tab-id>
$CB cdp <tab> Page.reload '{}'           # any DevTools method
```

`<tab>` is an id from `tabs` or part of a URL. Use the id when you have it, because a URL part takes the first match. Once
you've used a URL part, it stays on that same tab even after the page navigates. `worker:<part of URL>` reaches a shared worker.

## Rules

- These are the user's real, signed-in accounts. Work in the tab they named, or one you opened, and close yours when done.
- Several Chrome profiles are open, signed in to different accounts. The `profile` column in `tabs` tells them apart. Open new
  tabs with `open <a tab in the right profile>`.
- Other agents share this browser. If a command prints `note: ... used this tab`, stop and use your own tab.
- Stop at sign-in, password and payment pages and hand over to the user.
- Never print tokens, cookies or passwords from a page. Use them inside the page (`fetch` in `eval`).
- Leave the bridge connected when you finish.

## When it can't connect (exit code 2)

- **Waiting for Allow, then timed out**: ask the user to click Allow in Chrome, then run the command again. (The app can click it
  for them: the user turns that on in the app's Settings. You cannot turn it on.)
- **waiting-chrome**: Chrome is closed, or remote debugging is off. The user turns it on at `chrome://inspect/#remote-debugging`.
- **disconnected in the app window on purpose**: the user did that. Ask first; if they agree, `$CB connect --force`.
- **refused a moment ago**: the user dismissed the prompt. Ask, then `$CB connect` raises it again.

## When a page doesn't respond

- Background tabs ignore clicks and keys, and may give stale screenshots. Run `front` once, then don't keep repeating it: it takes
  the keyboard from the user.
- A command that times out usually means a sleeping tab. Try `$CB cdp <tab> Page.setWebLifecycleState '{"state":"active"}'`, then `front`.
- After a timeout the action may still have run. Check the page before repeating anything that saves, publishes or sends.
- Some sites ignore `el.click()`. `click` sends real mouse events and refuses if something covers the element.

## Seeing and changing the bridge

`$CB log 50` (`--mine` for this session only), `$CB config`, `$CB config activeMinutes 10`. The window is also at
http://127.0.0.1:9333. Settings apply to everyone, so change them only when asked. Typed text is hidden in the log, but
evaluated code is shown, so keep secrets out of it.

Older scripts still work: `~/cdp-bridge/cdp.sh` and anything else posting `{"method","params","sessionId"}` to 127.0.0.1:9333.
Code and docs: `~/cokeandcode/chromebridge/README.md`.
