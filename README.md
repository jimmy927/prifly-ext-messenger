# prifly-ext-messenger

Your own Facebook Messenger in prifly. Pick a conversation under **New session → From a Messenger
conversation…** and the session starts knowing the last messages and every picture in them. Sessions
can list and read your chats with `mcp__prifly__messenger_threads` and `messenger_thread`, and draft a
reply with `messenger_send`.

Everything happens in your own signed-in Facebook tab, through the prifly Helper (`api.helper`): no
Meta app, no OAuth, no official API, no second login. Personal chats are end-to-end encrypted, so
their text exists only in that page, and the plugin reads it there.

## Needs

- A paired **prifly Helper** with **user scripts switched on** (Settings → Browser Helper).
- You signed in to Facebook in that browser. The chooser tells you when something is missing: one row
  says "Set up the prifly Helper", "Switch on user scripts for the prifly Helper", "Sign in to
  Messenger in your browser", "Messenger wants you to confirm it is you" or "Enter your Messenger PIN in
  the browser". The last three bring the tab to the front. The plugin never answers a checkpoint or a PIN.

## What it does

- **The board:** Unread, Recent and, with `readRequests`, Message requests. A card opens the
  conversation to read; its menu offers "Open in Messenger" and "Never start a session from this".
  "Read again now" and "Show ignored conversations" are at the end.
- **A session from a conversation:** the first prompt names who, gives the thread URL and the last 30
  messages oldest first. The pictures go in with the prompt (twenty at most, png, jpeg, gif and webp) and
  are saved under `<extension folder>/threads/<id>/`. The conversation stays on the session as a chip.
- **Replies are never sent by a session.** `messenger_send` stores a draft and puts a chip "Reply to
  <name>" on the calling session. Only your click on "Put this reply in Messenger" (which shows the full
  text first) opens the thread and puts the text in the message box; **you press Enter yourself.** The
  session is told whether the text is waiting in the box. "Discard" drops it.

## Footprint

Reads are person-sized. One reused background tab, never a second; all calls in one lane paced at 4 s
apart (50 % jitter, 60 an hour). In the background it reads only the list of conversations (a probe,
then the rail) every `pollMinutes` give or take 30 %, only while the Helper is connected with user
scripts on; it backs off to 30 minutes after a checkpoint, a signed-out tab, a PIN prompt or two
failures in a row. A conversation is read only when you open it, start a session from it or a tool asks
for it, scrolling back with a pause of 0.6 to 1.4 s. Tools answer from a read under two minutes old
without touching the browser. Meta's terms forbid automated access; the risk of using this on your own
account is yours.

## Settings

| Setting | Default | |
|---|---|---|
| `pollMinutes` | 5 | How often the list is read in the background. 0: only when the chooser opens or a tool asks |
| `readRequests` | off | Also read the Message requests folder (every third poll, and on "Read again now") |

## Files

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Helper site and why, the launcher, the settings |
| `index.ts` | What prifly imports: `activate`, `choices`, `open`, `launch`, `launched`, `action` |
| `selectors.ts` | Every role, aria label, path and English / Swedish word the page code looks for |
| `page-fns.ts` | The code that runs in the tab, as ordinary typed functions |
| `page.ts` | `PAGE_VERSION` and the four code strings (`probeCode`, `threadsCode`, `threadCode`, `draftCode`) built from those functions with `fn.toString()` and JSON inputs |
| `results.ts` | Tolerant parsers of what the page code returns |
| `helper.ts` | The only module touching `api.helper`: status, the one tab, `run`, the pace |
| `helper-types.ts` | The Helper's types, copied until `@prifly/extension-api` ships them |
| `messenger.ts` | The core: reads, cache, poll loop and backoff |
| `state.ts` | `state.json`: cached conversations, ignored, links to sessions, waiting drafts |
| `problem.ts`, `board.ts` | The setup row, the launcher's glow and the board |
| `launch.ts`, `format.ts` | Open, launch and launched; transcripts and pictures on disk |
| `drafts.ts`, `chips.ts`, `actions.ts` | The reply drafts, the chips, and what the menus do |
| `tools.ts` | The three MCP tools |
| `prompt.md` | A paragraph added to every session's system prompt |
| `docs/page-notes.md` | Which page selectors are guesses, and how to check each |
| `test/` | `fake-api.ts`, `fake-helper.ts` (answers from `fixtures/pages/*.json`), `fake-clock.ts`, `page-env.ts` (happy-dom) and the tests |

A change in Messenger's page is a change to `selectors.ts` (or `page-fns.ts`) and a new `PAGE_VERSION`:
the code is sent into the tab as data, so the Helper never changes for it.

## Checks

`bun install`, `bun test`, `bun run typecheck` and `bun run check` (biome: 500 lines per file, 120 per
function, cognitive complexity 15, no `any`, no `!`). The page functions are tested under happy-dom
against invented HTML in `test/fixtures/html/`; nothing uses a real network or browser.

## Try it in prifly

```sh
ln -s ~/src/prifly-ext-messenger ~/.local/share/prifly/extensions/messenger
```

Enable it in the Extensions dialog, pair the Helper, sign in to Facebook, then open the chooser.

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
