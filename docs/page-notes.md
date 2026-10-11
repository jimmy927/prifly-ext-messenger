# What the page code assumes about Facebook's Messenger

Page version `2026-10-a` (`PAGE_VERSION` in `page.ts`). Everything below is **UNVERIFIED**: it was
written from research, not from a live page. The HTML in `test/fixtures/html/` is invented to match
these guesses, so the unit tests pass whether or not the guesses are right. A live spike on the
reader's own signed-in tab is the first thing to do once the Helper is paired; it should change
`selectors.ts` and nothing else (if it needs more, the in-page functions are in `page-fns.ts`).

Every selector, path and label lives in `selectors.ts`. This file says which of them are guesses and how
to check each one.

## Known from research (still to confirm live)

- messenger.com is closed (April 2026); threads are `https://www.facebook.com/messages/t/<id>` and
  end-to-end encrypted ones `https://www.facebook.com/messages/e2ee/t/<id>`.
- Personal chats are end-to-end encrypted, so their text exists only in the page: reading is in-page
  code, never a fetch.
- Class names are obfuscated, so selectors go by `role`, `aria-label` and link shapes.
- The composer is a Lexical editor, `[role="textbox"][contenteditable="true"]`; text goes in with
  `document.execCommand("insertText", false, text)` after focusing it.

## Guesses, by table entry

| Entry in `selectors.ts` | What it assumes | How to check on the live page |
|---|---|---|
| `threadLink`, `threadPath` | Each rail conversation is an `<a>` whose href holds `/messages/t/<id>` or `/messages/e2ee/t/<id>`, with a trailing slash or not | List `a[href*="/messages/"]` in the rail |
| `railRow` | The link sits inside a `[role="row"]`, `[role="listitem"]` or `li` that also holds the unread marker | `link.closest(...)` |
| `avatar` | A group's rail entry has two or more `img` / `[role="img"]` elements, a one-to-one has one | Compare a group and a direct row |
| name, snippet, time | The link's text runs are, in order: name, last message (one or more runs), a `·` separator, the time. The first run is the name, the last the time (only when there are three or more runs) | Print `pageTexts(link)` for a few rows; a row with no time breaks the snippet |
| `labels.unread`, `notUnread` | An unread row has an element whose text or `aria-label` contains "unread" / "oläst"; "Mark as unread" (a menu word on read rows) does not count | Look for the bold-name or dot marker's accessible name in both languages |
| `loginForm` | The signed-out page has `#login_form`, a `form` with `login` in its action, or `input[name="pass"]` | Open the tab signed out |
| `checkpointPaths` | A doubted session is sent to `/checkpoint/`, `/challenge/` or `/two_step_verification/` | Trigger a checkpoint is not something to do on purpose: read the URL when it happens |
| `pinInput`, `labels.pin` | The restore-PIN prompt is a dialog with a password / numeric / one-time-code input and one of the listed phrases | Needs a fresh browser profile with encrypted chats |
| `userLabel` | The signed-in user's name is the `aria-label` of a link in the banner or navigation | Probably wrong: `user` is only shown for information, an empty string is fine |
| `composer`, `main` | One `[role="textbox"][contenteditable="true"]`, inside `[role="main"]`, is the message box | Count them on a thread page; the search box must not match |
| `messageRow` / `messageArea` | Each message is a `[role="row"]` inside `[role="main"]` | Inspect a thread; the real list may be a `[role="grid"]` of `[role="gridcell"]` |
| `messageText` | The text of a message is in a `[dir="auto"]` element inside its row | Inspect a text message and one with a reply quote (which probably also has `dir="auto"`) |
| `rowHeading` | A sender's name above a message in a group is an `h4` or `[role="heading"]` | Open a group thread |
| `labels.mine` | The reader's own messages carry the visually hidden text "You sent" / "Du skickade" (or "You:" / "Du:") | If it is not text but alignment, `mine` needs a different test (compare the row's bounding box to the grid's) |
| `time`, `dateBreak` | A message time is a `time[datetime]` or `abbr`; date separators are `[role="separator"]` or `[data-scope="date_break"]` in the main region. In Messenger the time may only show on hover | Hover a message and look |
| `threadTitle` | The open conversation's name is the `h1` (or `aria-level=1` heading) of the main region | Inspect the thread header |
| `scroller` | The messages scroll inside `[role="grid"]` or `[role="log"]`; setting `scrollTop = 0` loads older ones | Check which element has `scrollHeight > clientHeight`; the page may need a `wheel` event instead |
| `image`, `imageMin` | Pictures in a message are `img` elements; avatars and emoji are under 64 px (by the `width` attribute or the natural width) | Inspect a message with a picture, a sticker and a reaction |
| picture bytes | `fetch(src)` of a `blob:` or `scontent` URL works from the page and gives a blob | May be blocked by CSP or CORS for CDN URLs; then only the src is kept |
| `draftCode` | `execCommand("insertText")` per line with `insertLineBreak` between lines sticks in the Lexical editor, and the box's text then contains the start of what was inserted | Try a one-line and a three-line text; Lexical may need a synthetic paste for line breaks |

## Plugin-level assumptions about the Helper

- `tab` only FINDS an open tab matching the URL by `match`, else creates one; it never navigates. So
  the plugin asks for `https://www.facebook.com/messages/` with `match: "prefix"` and nothing else (one
  tab, never one per thread), keeps its `tabId`, and the code strings navigate themselves (`pageGoTo`):
  nothing if `location.pathname` is already the page, else a click on the rail's link (the single-page
  navigation a person would make), else `location.assign(url)` answered at once as
  `{navigated: "reload"}`, on which `helper.ts` runs the same code once more with `waitFor`. Then the
  code polls (200 ms, up to 10 s) until the path matches and the message area (read) or composer
  (fill) is present. Live checks: that a click on the rail link navigates in-page (the anchors may need
  a real `MouseEvent`), that the rail has a link for a conversation outside the first 40, and that the
  inbox has a link `a[href="/messages/"]` and the requests folder `a[href="/messages/requests"]`.
- A fill refuses to type unless the path is the thread's at that moment (`wrong-thread`), and the
  tab call and the code of a fill run as one turn (`helper.sequence`), so a poll cannot move the tab
  between them.
- `helper.sites` is only `https://www.facebook.com/messages/*`. A signed-out or checkpoint redirect lands
  on `/login/` or `/checkpoint/`, outside it, so the probe may be refused instead of reporting
  `signed-out` / `checkpoint`. Check live; widen `sites` if so.
- `run(..., { waitFor: { selector } })` waits for the selector before the code runs, and a thread page
  is ready once a message row exists.
- Pace: 4 s between commands, 50 % jitter, 60 commands an hour. A poll is two commands (three with
  a changed page), so 5 minutes is about 24 to 36 an hour with room for the reader's own use.

## What the spike should record here

1. Which entries above held, which changed (and the new values).
2. Whether the rail or an in-page store is the better source for `threadsCode`: a store would not be
   localized or virtualized. If one exists, only `threadsCode`'s body in `page-fns.ts` changes.
3. Whether Meta reacts to `isTrusted: false` input events in the composer.
4. How many scrolls back a long thread really takes, and whether `maxScrolls` (25) and the pause
   (600 to 1400 ms) are right.
