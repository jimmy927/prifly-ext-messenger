# What the plugin assumes about Facebook's Messenger

Page version `2026-10-b` (`PAGE_VERSION` in `page.ts`).

The plugin has two roads, both through the prifly Helper in the reader's own browser:

- **Facebook's internal API** (`web.ts`, read by `graph.ts`): the list of conversations, unencrypted
  conversations, and sending to them. `api.helper.fetch` with the browser's cookies, in its own lane
  (`facebook.com:api`, 2 s apart, 120 an hour).
- **The page** (`page.ts`, `page-fns.ts`, `page-tokens.ts`): the probe, the tokens the API needs,
  end-to-end encrypted chats (read and send), and the list from the left rail when the API fails.
  One tab, one command at a time (`facebook.com`, 4 s apart, 60 an hour).

## Live capture: NOT DONE

The brief asked for one paced live call per doc id against the reader's signed-in session, to record
the doc ids and the request and response shapes here. It could not be done from the agent that wrote
this version: the only route to the reader's Helper was the installed plugin's own fixed tools
(`messenger_threads`, `messenger_thread`, `messenger_send`), which run fixed page code and cannot
watch the page's requests or read its bundle, and prifly's own Browser tab is a different, signed-out
browser. So **every doc id, field and endpoint below is UNVERIFIED**: it is written from research
(open-source Messenger web clients, 2024 to 2026), and the replies in `test/fake-graph.ts` are invented
to match it.

### UNVERIFIED: needs a live check after install

- **The doc ids:** `MessengerGraphQLThreadlistFetcher` `3426149104143726` and
  `MessengerGraphQLThreadFetcher` `1498317363570230` (the fallbacks in `web.ts`), and whether the
  page exposes current ones under those query names.
- **The GraphQL request fields:** the friendly names, the `variables` of each query, and the common
  form fields (`av`, `__user`, `__a`, `fb_dtsg`, `jazoest`, `lsd`, `x-fb-lsd`).
- **The GraphQL answer field names** read by `graph.ts`: `data.viewer.message_threads.nodes`,
  `thread_key`, `thread_type`, `unread_count`, `updated_time_precise`, `last_message`,
  `all_participants`, `data.message_thread`, `messages.nodes`, `message_sender`, `message.text`,
  `timestamp_precise` and `blob_attachments`. Also whether a `null` `message_thread` really means an
  end-to-end encrypted chat.
- **The `/messaging/send/` endpoint:** whether it still takes the form fields listed below, and its
  answer shape.
- **Risk: sending over the socket.** facebook.com may send unencrypted messages over its MQTT socket
  (`/ls_req`) instead of over HTTP. If so, `sendText` cannot work, and unencrypted sends must go through
  the page as encrypted ones do.
- **What the runtime log shows:** every token read logs `ext.messenger.tokens` with `docIds=<names>`,
  the query names whose doc id was found in the page. A name missing from it means the fallback above
  was sent. API failures log `list_api_failed` / `thread_api_failed` with Facebook's message.

What the plugin does about that until a capture is made:

- `tokensCode` reads the doc id the page itself uses for each query name (`require("<Name>_facebookRelayOperation")`,
  else `require("<Name>$Parameters").params.id`), and logs which names it found (`ext.messenger.tokens`,
  `docIds=`). A name missing there means the fallback in `web.ts` was sent.
- A read the API refuses or answers in an unknown shape is asked once more with fresh tokens; after
  that the list comes from the page's rail and a thread is read in the page, and the tool says so.
- The send is never retried and never falls back: an unclear answer is reported as "not known whether
  the message went out".

### How to capture (one paced call each, no loops)

1. With the Helper paired and Facebook signed in, open `https://www.facebook.com/messages/` in the
   Helper's browser and run `tokensCode()` once (or read `ext.messenger.tokens` in prifly's log after
   the first `messenger_threads`). Record which doc ids the page has.
2. In that tab's DevTools Network panel, filter `graphql`, reload once, and note the
   `fb_api_req_friendly_name` and `doc_id` of the request that fills the chat list; open one
   unencrypted (group) chat and note the one that loads its messages. Copy one request's form fields
   (minus `fb_dtsg`, `lsd`, `jazoest`) and the start of its answer here.
3. Send one message to yourself in an unencrypted chat and note the request (URL, form fields) and
   the answer. If it goes over the MQTT socket (`/ls_req`) instead of HTTP, `sendText` cannot work as
   written: record that, and route unencrypted sends through the page like encrypted ones.
4. Change `DocName`, `FALLBACK_DOC_IDS`, the variables in `web.ts` and the readers in `graph.ts` to
   what was seen, and replace the invented replies in `test/fake-graph.ts` with scrubbed real ones.

## The API calls (`web.ts`)

Every call is `POST`, `content-type: application/x-www-form-urlencoded`, header `x-fb-lsd: <lsd>`,
`origin: https://www.facebook.com`, `referer: https://www.facebook.com/messages/`, credentials
included (the Helper's default). Common form fields: `av` and `__user` (the user id), `__a=1`,
`fb_dtsg`, `jazoest` (`"2"` and the sum of the character codes of `fb_dtsg`), `lsd`.

### Tokens (`pageTokens`)

| Field | Read from | Fallback |
|---|---|---|
| `fb_dtsg` | `require("DTSGInitialData").token` | `"DTSGInitialData",[],{"token":"…"}` in a `script[type="application/json"]` |
| `lsd` | `require("LSD").token` | `"LSD",[],{"token":"…"}` inline |
| user id | `require("CurrentUserInitialData").USER_ID` | `"USER_ID":"…"` inline; `"0"` means signed out |
| doc ids | `require("<Name>_facebookRelayOperation")` (a string) | `require("<Name>$Parameters").params.id`; else `FALLBACK_DOC_IDS` |

Kept in memory until a read fails to parse (then read again once) or Facebook says signed out.

### The list: `MessengerGraphQLThreadlistFetcher`

- `POST /api/graphql/`, fields `fb_api_caller_class=RelayModern`, `fb_api_req_friendly_name`,
  `server_timestamps=true`, `doc_id` (fallback `3426149104143726`), `variables`:
  `{"limit":40,"before":null,"tags":["INBOX"],"includeDeliveryReceipts":false,"includeSeqID":false}`.
- Answer read (`parseThreadList`): `data.viewer.message_threads.nodes[]` (also under `o0.data` when
  batched), each with `thread_key.other_user_id` (a person: the conversation id) or
  `thread_key.thread_fbid` (a group), `thread_type` (`"GROUP"`), `name` (null for a person: the other
  participant's name from `all_participants.edges[].node.messaging_actor {id, name}`), `unread_count`,
  `updated_time_precise` (ms), `last_message.nodes[0].snippet`.
- Assumption to check: end-to-end encrypted chats are **not** in this list. If they are missing live,
  the reader's personal chats will be missing from `messenger_threads`; then the list must also read
  the rail (`threadsCode`) for the `/messages/e2ee/t/` rows.

### One conversation: `MessengerGraphQLThreadFetcher`

- Same form, `doc_id` fallback `1498317363570230`, `variables`:
  `{"id":"<conversation id>","message_limit":30,"load_messages":true,"load_read_receipts":false,"before":null}`.
- Answer read (`parseThreadHistory`): `data.message_thread` with `name`,
  `all_participants.nodes[].messaging_actor {id, name}` and `messages.nodes[]`, each with
  `message_sender.id`, `timestamp_precise` (ms), `message.text` (else `snippet`) and
  `blob_attachments[].large_preview.uri` (or `preview`, `thumbnail`, `animated_image`). Pictures stay
  links: `scontent` is outside the Helper's sites.
- `data.message_thread: null` is taken to mean an end-to-end encrypted chat (not in Facebook's store):
  the id is remembered in `state.json` (`e2ee`) and the chat is read in the page from then on.

### Sending (unencrypted): `POST /messaging/send/`

- The web client's own send endpoint (no GraphQL send mutation for unencrypted chats was found in
  research). Fields: `client=mercury`, `action_type=ma-type:user-generated-message`,
  `author=fbid:<me>`, `timestamp`, `source=source:chat:web`, `body`, `html_body=false`,
  `ui_push_phase=V3`, `status=0`, `offline_threading_id` and `message_id` (the same id: now shifted
  left 22 bits, plus 22 random bits), `has_attachment=false`, and either `thread_fbid=<group>` or
  `other_user_fbid=<person>` with `specific_to_list[0]=fbid:<person>`, `specific_to_list[1]=fbid:<me>`.
- Answer (`parseSent`): `for (;;);` then `{"payload":{"actions":[{"message_id":"mid.$…"}]}}`, or
  `{"error":<code>,"errorSummary":"…"}`.
- Sent with `retry: "never"`. Before the card, a conversation not yet known as encrypted or not is
  asked about with `MessengerGraphQLThreadFetcher` (one message): no thread means encrypted (sent in
  the page); no clear answer also means the page, which works for either kind. An id that was never
  listed or read is refused.
- Once the request may have left the browser, anything but Facebook's own refusal (a lost answer, a
  timeout, an unreadable body, a 5xx) is reported as "not known whether the message went out".

### What a reply means (`classify`)

429: rate-limited. A final URL under `/checkpoint/`, `/challenge/`, `/two_step_verification/` or a
body with `checkpoint_required`: checkpoint. A final URL `/login…` or `"error":1357001`: signed out.
Any other status of 400 or more: failed. Each is said in the tool's answer as such.

## The page code

Everything in `selectors.ts` is still a guess unless said otherwise. The HTML in `test/fixtures/html/`
is invented to match these guesses, so the unit tests pass whether or not the guesses are right.

One live hint: the installed copy's `state.json` (rail read, before this version) has conversations
named "Aktiv nu" ("Active now"): on a Swedish page the first text run of a rail entry can be the
presence line, not the name. That only matters for the rail fallback.

| Entry in `selectors.ts` | What it assumes | How to check on the live page |
|---|---|---|
| `threadLink`, `threadPath` | Each rail conversation is an `<a>` whose href holds `/messages/t/<id>` or `/messages/e2ee/t/<id>` | List `a[href*="/messages/"]` in the rail |
| `railRow`, `avatar` | The link sits in a `[role="row"]`, `[role="listitem"]` or `li`; a group's entry has two or more pictures | `link.closest(...)`; compare a group and a direct row |
| name, snippet, time | The link's text runs are name, last message, `·`, time | Print `pageTexts(link)`; see the "Aktiv nu" note above |
| `labels.unread`, `notUnread` | An unread row has a label with "unread" / "oläst"; "Mark as unread" does not count | Accessible names in both languages |
| `loginForm`, `checkpointPaths` | The signed-out page has a login form; a doubted session goes to `/checkpoint/`, `/challenge/` or `/two_step_verification/` | Read the URL when it happens |
| `pinInput`, `labels.pin` | The restore-PIN prompt is a dialog with a password / numeric / one-time-code input and one of the phrases | Needs a fresh browser profile with encrypted chats |
| `composer`, `main` | One `[role="textbox"][contenteditable="true"]` inside `[role="main"]` is the message box | Count them on a thread page |
| `sendButton`, `labels.sendHint`, `labels.send` | The send button is a `[role="button"]` in the main region whose `aria-label` contains "Press Enter to send" / "Tryck på Enter för att skicka", else is exactly "Send" / "Skicka". Without one, Enter is dispatched on the box | Inspect the button beside the composer once text is in it |
| `messageRow`, `messageText`, `rowHeading`, `labels.mine`, `time`, `dateBreak`, `threadTitle`, `scroller` | As before: rows are `[role="row"]` in the main region, text in `[dir="auto"]`, the reader's own marked "You sent" / "Du skickade" | Inspect a thread |
| `image`, `imageMin`, picture bytes | Pictures are `img` over 64 px; `fetch(src)` from the page works | May be blocked by CSP for CDN URLs; then only the src is kept |

### Sending in the page (`sendCode`, encrypted chats only)

`pageSend` goes to the thread (a rail click, else a full load), refuses a box that already holds text
(`box-not-empty`: the reader's own unsent words would go out too), types the text line by line with
`execCommand("insertText")` and `insertLineBreak`, checks it landed, then clicks the send button (else
dispatches Enter) and waits up to 5 s for the box to empty. Empty again is "sent"; still full is
`not-sent`, and the tool says the text is in the box. To check live: that the click (an untrusted
event) sends, and that the box empties after a send.

## Plugin-level assumptions about the Helper

- `tab` only finds an open tab matching the URL, else creates one; it never navigates. The plugin asks
  for `https://www.facebook.com/messages/` with `match: "prefix"` and nothing else, and the code
  strings navigate themselves (`pageGoTo`).
- The manifest's sites are `/messages/*`, `/api/graphql/*` and `/messaging/send/*`. A signed-out or
  checkpoint redirect lands outside them, so such a fetch may be refused instead of classified; check
  live and widen `sites` if so.
- In the background the plugin only refreshes the status line: a probe and the list every 15 minutes
  (up to 30 % later), 30 minutes after a page state or two failures in a row.
