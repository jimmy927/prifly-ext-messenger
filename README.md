# prifly-ext-messenger

Your own Facebook Messenger for any prifly session. Ask in plain words ("what are my latest Messenger
chats", "read my chat with Ada", "tell the weekend crew I'm on my way") and the session answers through
three tools: `mcp__prifly__messenger_threads`, `messenger_thread` and `messenger_send`.

Everything goes through the prifly Helper in your own signed-in browser (`api.helper`): no Meta app, no
OAuth, no public API, no second login.

## What it does

- **Reads run at once, with no browser tab.** The sign-in check, the tokens, the list of conversations
  and unencrypted conversations all come from plain requests to facebook.com sent with your browser's
  cookies: the Messenger page itself, fetched, for the tokens and the sign-in state, then Facebook's own
  internal API (the one facebook.com's web client uses). prifly can run for days and no Messenger tab
  opens.
- **End-to-end encrypted chats** exist only inside the page: they are not in the API's list. Reading
  or sending in one opens your Messenger tab (one read or send per call, paced), and so does
  `messenger_threads` with `include_encrypted: true`, which lists them from the tab's left rail. Without
  that option the list holds the API's conversations and the encrypted chats already known from an
  earlier read of the rail. The tool says when a chat is end-to-end encrypted. The Messenger PIN prompt
  is checked only on this tab route.
- **Every answer says its route** (a `Route:` line): Facebook's internal API, or your Messenger tab
  and why the tab was used.
- **Sending** always shows you a confirm card first, with the recipient and the exact text, which you
  can edit there on a prifly with `confirm-edit` (what you confirm is what is sent; emptying it sends
  nothing). Cancel and nothing is sent. Confirm and it goes out: through the internal API for an unencrypted chat, typed
  and submitted in your Messenger tab (brought to the front) for an encrypted one. The session is told
  what was sent.
- **One status line** in Settings → Extensions: "Connected through Chrome 154 · 12 conversations ·
  checked 14:02", or what is in the way ("Enter your Messenger PIN in the Helper's tab"). It is drawn
  only from what a tool call already read, so before the first call it says "Not checked yet: asks
  Facebook only when a session uses a Messenger tool". Nothing is read in the background: with no
  session calling a Messenger tool, no request goes to facebook.com.

The plugin never answers a checkpoint or a PIN prompt: it tells you, and you deal with it in the tab.

## Needs

- A paired **prifly Helper** with **user scripts switched on** (Settings → Browser Helper).
- You signed in to Facebook in that browser.
- prifly with `api.confirm` and `api.status` (`@prifly/extension-api` v0.7.0). On an older prifly a
  send answers "Not done" and sends nothing.

## Footprint

Two Helper lanes: the page code in the one reused background tab (4 s apart, 50 % jitter, 60 an
hour; used only for encrypted chats) and the requests to facebook.com (2 s apart, 120 an hour). A list read under two minutes old is reused; when
an older list cannot be read again, the tool says so instead of answering from the old one. A send
whose answer is unclear (lost, timed out, unreadable) is reported as "not known whether the message
went out", never as a failure, so it is not sent twice. Nothing is
requested in the background: no timer, no read when prifly starts or the Helper connects. Facebook closed
an account for automated requests nobody had asked for, so a request leaves only when a session calls
a Messenger tool (the fetched Messenger page, the probe, goes first, then the call). A request that fails is reported in the tool's answer; no tab is
opened in its place. Meta's terms forbid automated
access; the risk of using this on your own account is yours.

## Files

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Helper's sites and why |
| `index.ts` | What prifly imports: `activate` |
| `tools.ts` | The three MCP tools; the confirm card of a send |
| `messenger.ts` | The core: which road a read or send takes, the cache, the status line (no background reads) |
| `list.ts` | The list from the API and the rail together, and the `Route:` line of a list answer |
| `clock.ts` | The real clock (the tests use a fake one) |
| `web.ts`, `graph.ts` | Facebook's internal API: the requests, and reading their answers |
| `site.ts` | The sign-in probe and the tokens, read from a fetched facebook.com/messages/ page |
| `tab.ts` | The tab route: page code run in the tab, the PIN check and the rail |
| `page.ts`, `page-fns.ts` | The code that runs in the tab, as ordinary typed functions sent with `fn.toString()` |
| `selectors.ts` | Every role, aria label, path and English / Swedish word the page code looks for |
| `results.ts` | Tolerant parsers of what the page code returns |
| `helper.ts` | The only module touching `api.helper`: status, the one tab, `run`, `fetch` (with cookies), the pace |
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
