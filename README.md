# prifly-ext-messenger

Your own Facebook Messenger for any prifly session. Ask in plain words ("what are my latest Messenger
chats", "read my chat with Ada", "tell the weekend crew I'm on my way") and the session answers through
three tools: `mcp__prifly__messenger_threads`, `messenger_thread` and `messenger_send`.

Everything goes through the prifly Helper in your own signed-in browser (`api.helper`): no Meta app, no
OAuth, no public API, no second login.

## What it does

- **Reads run at once.** The list of conversations and unencrypted conversations come from Facebook's
  own internal API (the one facebook.com's web client uses), sent with your browser's cookies.
- **End-to-end encrypted chats** exist only inside the page: they are not in the API's list, so they
  are listed from the left rail of your Messenger tab, and read there one per call, paced. The tool
  says when a chat is end-to-end encrypted.
- **Every answer says its route** (a `Route:` line): Facebook's internal API, or your Messenger tab
  and why the tab was used.
- **Sending** always shows you a confirm card first, with the recipient and the exact text. Cancel and
  nothing is sent. Confirm and it goes out: through the internal API for an unencrypted chat, typed
  and submitted in your Messenger tab for an encrypted one. The session is told what was sent.
- **One status line** in Settings → Extensions: "Connected through Chrome 154 · 12 conversations", or
  what is in the way ("Enter your Messenger PIN in the Helper's tab"). It is refreshed in the
  background at most every 15 minutes.

The plugin never answers a checkpoint or a PIN prompt: it tells you, and you deal with it in the tab.

## Needs

- A paired **prifly Helper** with **user scripts switched on** (Settings → Browser Helper).
- You signed in to Facebook in that browser.
- prifly with `api.confirm` and `api.status` (`@prifly/extension-api` v0.6.0). On an older prifly a
  send answers "Not done" and sends nothing.

## Footprint

Two Helper lanes: the page code in the one reused background tab (4 s apart, 50 % jitter, 60 an
hour) and the API requests (2 s apart, 120 an hour). A list read under two minutes old is reused; when
an older list cannot be read again, the tool says so instead of answering from the old one. A send
whose answer is unclear (lost, timed out, unreadable) is reported as "not known whether the message
went out", never as a failure, so it is not sent twice. In
the background only the probe and the list are read, every 15 minutes at the most, and 30 minutes after
a PIN prompt, a checkpoint, a signed-out page or two failures in a row. Meta's terms forbid automated
access; the risk of using this on your own account is yours.

## Files

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Helper's sites and why |
| `index.ts` | What prifly imports: `activate` |
| `tools.ts` | The three MCP tools; the confirm card of a send |
| `messenger.ts` | The core: which road a read or send takes, the probe, the cache, the background refresh |
| `list.ts` | The list from the API and the rail together, and the `Route:` line of a list answer |
| `clock.ts` | The real clock (the tests use a fake one) |
| `web.ts`, `graph.ts` | Facebook's internal API: the requests, and reading their answers |
| `page.ts`, `page-fns.ts`, `page-tokens.ts` | The code that runs in the tab, as ordinary typed functions sent with `fn.toString()` |
| `selectors.ts` | Every role, aria label, path and English / Swedish word the page code looks for |
| `results.ts` | Tolerant parsers of what the page code returns |
| `helper.ts` | The only module touching `api.helper`: status, the one tab, `run`, `fetch`, the pace |
| `state.ts`, `status.ts`, `problem.ts` | `state.json`; the status line; what is in the way |
| `prompt.md` | The session instructions added to every session's system prompt |
| `docs/page-notes.md` | What is assumed about Facebook's API and page, what is unverified, and how to check it |
| `test/` | Fakes of the api, the Helper (`fake-helper.ts`, page answers in `fixtures/pages/`, API answers in `fake-graph.ts`) and the clock, and the tests |

## Checks

`bun install`, `bun test`, `bun run typecheck` and `bun run check` (biome: 500 lines per file, 120 per
function, cognitive complexity 15, no `any`, no `!`). Nothing uses a real network or browser.

## Try it in prifly

```sh
ln -s ~/src/prifly-ext-messenger ~/.local/share/prifly/extensions/messenger
```

Enable it in the Extensions dialog, pair the Helper, sign in to Facebook, then ask a session about your
Messenger chats.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
