# What the plugin assumes about Facebook's Messenger

Page version `2026-10-b` (`PAGE_VERSION` in `page.ts`).

The plugin has two roads, both through the prifly Helper in the reader's own browser:

- **Facebook's internal API and the Messenger page, fetched** (`web.ts`, `site.ts`, read by
  `graph.ts`): the sign-in probe and the tokens (one GET of `https://www.facebook.com/messages/`),
  the list of unencrypted conversations, reading them, and sending to them. `api.helper.fetch` with
  the browser's cookies, in its own lane (`facebook.com:api`, 2 s apart, 120 an hour). No tab.
- **The page in a tab** (`tab.ts`, `page.ts`, `page-fns.ts`): the end-to-end encrypted chats (read
  and sent in the tab), the left rail that lists them, and the PIN check (`pin-needed`, `reprobe`).
  One tab, one command at a time (`facebook.com`, 4 s apart, 60 an hour). Used only when a tool call
  needs it: a read or send in an encrypted chat, `messenger_threads` with `include_encrypted: true`,
  or a send to an id that is in neither the list nor the API's store (the rail is read to find it).
  The background refresh never calls `helper.tab` or `helper.run`; if a fetch fails, nothing falls
  back to the tab.

Every tool answer has a `Route:` line that says which road served it and, for the tab, why
(`sourceLine` in `list.ts`, `threadRoute` and `sendRoute` in `tools.ts`).

Before 2026-10-15 the probe and the tokens were read in the tab on every refresh (`probeCode`,
`tokensCode`, `page-tokens.ts`); the "Live check" below describes that version and is kept for the
API facts it recorded.

## Live check, 2026-10-14

### How it was checked

The brief asked for the page HTML of facebook.com/messages and its JS bundles, fetched through the
Helper. That could not be done from outside the plugin: the paired Helper is reachable only as
`api.helper`, which prifly's desktop host hands to an activated extension
(`apps/desktop-host/src/extensions/helper-api.ts`, `helperApi`, wired in `extensions/host.ts`). The
host's Helper queue has no other submitter: no MCP tool, HTTP route or CLI sends a free-form `fetch`
or `run`. The only route into the reader's browser was the installed plugin's own fixed tools, which
cannot fetch an arbitrary URL. So **the page HTML and bundles were not seen**, and what
facebook.com/messages itself uses for its list (by all signs Lightspeed / LSPlatform over its socket)
was not observed.

What was seen instead, read-only:

1. prifly's own record of the Helper commands (`helper_commands` in `~/.local/share/prifly/prifly.db`,
   which keeps each command's request and answer): the installed plugin's list read of
   2026-10-14 21:30 UTC, after the `ext.messenger.tokens {"docIds":""}` log line.
2. One `messenger_thread` call (unencrypted group, 3 messages) through the installed plugin, and its
   request and answer in the same table.
3. The last rail read in the same table (page code `2026-10-a`, 21:09 UTC), compared id by id with
   the API's list.

No send was made, and no other request.

### What it showed

- **The list came from the internal API, not the tab.** `docIds: ""` only meant the page has no doc
  id under the query names; the request then went with the built-in doc id `3426149104143726`, the
  server answered 200 with 40 threads in the shape below, and nothing logged `list_api_failed`.
- **The page has no doc id for these queries.** `pageTokens` reads `require("<Name>_facebookRelayOperation")`
  and `require("<Name>$Parameters")`; neither exists on facebook.com/messages. The page does not load
  these Relay queries. The doc ids in `DOC_IDS` (`web.ts`) are therefore what is sent, and they work.
  The page lookup stays: a doc id the page does have under a name is sent instead. The tokens log
  now says what is sent: `ext.messenger.tokens {docIds: "", using: "MessengerGraphQLThreadlistFetcher=3426149104143726 (built in), ..."}`.
- **End-to-end encrypted chats are not in the API's list.** Of the 32 rail entries, all 19 unencrypted
  ones were in the API's list and all 13 end-to-end encrypted ones (`/messages/e2ee/t/` links) were
  missing. So the list is now the API's rows plus the rail's rows that the API does not have
  (`readList` and `mergeRows` in `list.ts`), in the rail's order, and the answer says how many came
  from the rail.
- **A thread's answer has no names.** Its `all_participants.nodes[].messaging_actor` holds only
  `{id, __typename}`, and `message_sender` is `{id, email}`. The installed version therefore named
  every sender after the conversation. Senders are now named from the list answer's participants
  (`people` in `parseThreadList`), kept in memory by `Messenger`.
- `fb_dtsg`, `lsd` and the user id were read from the page as assumed (the request carried them and
  was answered).

### UNVERIFIED: still needs a live check

- **The `/messaging/send/` endpoint.** Not checkable without sending. Facebook may now send even
  unencrypted messages over its socket (`/ls_req`) only, in which case this endpoint refuses or
  errors: the tool then answers "Not sent: Facebook refused the message (...)", or "not known
  whether the message went out" for an unreadable answer, and says the route it took. Check it with
  one message to a chat of the reader's own choosing, then record the request and answer here. If it
  does not work, route unencrypted sends through the page as encrypted ones are
  (`routeOf` in `messenger.ts`).
- **That `data.message_thread: null` means an end-to-end encrypted chat.** Only an unencrypted thread
  was read through the API. An encrypted id asked of `MessengerGraphQLThreadFetcher` may instead
  answer an error; then the tool reads it in the tab with the API's error as the reason, which
  still works.
- **What facebook.com/messages itself sends** for its list, a thread and a send (Lightspeed request
  names, versions). Not needed while the doc ids above keep working; needs a look at the page's
  network requests if they stop.
- **The page code** (below), apart from the rail facts listed there.
- **The patterns and flow of the fetched Messenger page (`site.ts`)**, all new on 2026-10-15 and tested
  only against invented HTML (`test/fixtures/html/facebook-*.html`): that the tokens are in the
  server-rendered HTML in the shapes above (Facebook may send them only in a later bootloader
  payload); that `GET /messages/` is answered with the page at all (not a redirect loop or a 400 for
  a request without the page's own headers); that a signed-out reader is redirected to `/login/`
  and a doubted session to `/checkpoint/`, and that `helper.fetch` with `redirect: "follow"` exposes
  that final URL in `url` (the types say it does); that a redirect to `/login/` or `/checkpoint/` is
  not refused by the Helper as outside the manifest's sites (those paths were added to the manifest
  for it; `/login/` may also appear as `login.php`); that `cookies: ["c_user"]` returns the cookie
  (the types say the asked cookies come back by name; `c_user` is not HttpOnly, but the Helper's
  cookie access was not seen). If the cookie is not returned the user id falls back to the page JSON.
- **That the fetched page's token works for the API.** The same `fb_dtsg` and `lsd` were taken from
  the tab's page before; the HTML of a fetch may carry different ones (for example, not bound to the
  tab's session). If the API refuses them, the list read says "not in a shape this plugin can read"
  or "signed out", and the fix is to read them from where the tab's page does.

## The API calls (`web.ts`)

Every call is `POST`, `content-type: application/x-www-form-urlencoded`, header `x-fb-lsd: <lsd>` and
`x-fb-friendly-name: <name>`, `origin: https://www.facebook.com`, `referer:
https://www.facebook.com/messages/`, credentials included (the Helper's default). Common form fields:
`av` and `__user` (the user id), `__a=1`, `fb_dtsg`, `jazoest` (`"2"` and the sum of the character
codes of `fb_dtsg`), `lsd`. Seen working live for both reads.

### Tokens and the sign-in probe (`site.ts`) (UNVERIFIED against live Facebook)

One `GET https://www.facebook.com/messages/` (`accept: text/html`, `redirect: "follow"`, credentials
included), with `cookies: ["c_user"]` so the Helper hands that cookie back. Done on every background
refresh (so the tokens are always fresh) and whenever a tool needs tokens and has none.

| Field | Read from |
|---|---|
| `fb_dtsg` | `"DTSGInitialData",[],{"token":"…"}`, else `"dtsg":{"token":"…"}` in the HTML |
| `lsd` | `"LSD",[],{"token":"…"}`, else `"lsd":"…"` |
| user id | the `c_user` cookie, else `"USER_ID":"…"`, `"actorID":"…"` or `"ACCOUNT_ID":"…"` in the HTML; `"0"` or none means signed out |
| doc ids | not read: `DOC_IDS` in `web.ts` is what is sent (the page had none live either) |

What the answer means (`parseSite`, with `classify` for the status and final URL):

- final URL under `/checkpoint/`, `/challenge/` or `/two_step_verification/`, or a `checkpoint_required`
  body: **checkpoint**;
- final URL `/login…`, `"error":1357001`, or no user id (no `c_user`, `USER_ID` `"0"` or absent, so a
  login form served in place): **signed out**;
- 429, or any status of 400 or more: a **failure** with the status in the words;
- a user id but no `fb_dtsg` or `lsd`: a **failure** naming the missing token (the pattern may have
  changed); never read as signed out.

A failed fetch (network, refused, lost answer) is a failure with the Helper's words. In none of these
cases is a tab opened.

Kept in memory until a read fails to parse (then fetched again once) or Facebook says signed out. A PIN
prompt cannot be seen by a fetch: `access` stays `pin-needed` after one tab probe saw it, until the next
tab probe sees it gone.

### The list: `MessengerGraphQLThreadlistFetcher` (verified 2026-10-14)

- `POST /api/graphql/`, fields `fb_api_caller_class=RelayModern`, `fb_api_req_friendly_name`,
  `server_timestamps=true`, `doc_id=3426149104143726`, `variables`:
  `{"limit":40,"before":null,"tags":["INBOX"],"includeDeliveryReceipts":false,"includeSeqID":false}`.
- Answer: one JSON object (no `for (;;);`), `{"data":{"viewer":{"message_threads":{"nodes":[…]}}},"extensions":{"server_metadata":…,"is_final":true}}`,
  about 400 KB for 40 threads, newest first.
- Each node (the fields read, of about 80): `thread_key {thread_fbid, other_user_id}` (one is null:
  a group has `thread_fbid`, a person and the Meta AI bot have `other_user_id`), `thread_type`
  (`"GROUP"`, `"ONE_TO_ONE"`, `"AI_BOT"` seen), `name` (null for a person and for unnamed groups:
  then the others' names), `unread_count`, `updated_time_precise` (ms, a string), `folder`
  (`"INBOX"`), `last_message.nodes[0] {snippet, message_sender.messaging_actor.id,
  timestamp_precise}`, `all_participants.edges[].node.messaging_actor {id, __typename, name,
  short_name, …}` (`__typename` seen: `User`, `UnavailableMessagingActor`, `ReducedMessagingActor`,
  `XFBMSGRMetaManagedGenerativeAIBot`).
- End-to-end encrypted chats are not in it (see above).

### One conversation: `MessengerGraphQLThreadFetcher` (verified 2026-10-14, unencrypted group)

- Same form, `doc_id=1498317363570230`, `variables`:
  `{"id":"<conversation id>","message_limit":30,"load_messages":true,"load_read_receipts":false,"before":null}`.
- Answer: `{"data":{"message_thread":{…}}}` with `thread_key`, `name`, `thread_type`,
  `all_participants.nodes[].messaging_actor {id, __typename}` (no names), and
  `messages {page_info.has_previous_page, nodes[]}`, oldest first, each `{__typename
  ("UserMessage"), message_id, offline_threading_id, message_sender {id, email}, timestamp_precise
  (ms), unread, message {text, ranges}, blob_attachments[], sticker, extensible_attachment, …}`.
- Read by `parseThreadHistory`: sender names from the list's people; text from `message.text`
  (else `snippet`); pictures from `blob_attachments[].large_preview.uri` (or `preview`,
  `thumbnail`, `animated_image`; not seen live yet). Pictures stay links: `scontent` is outside the
  Helper's sites.
- Seen live 2026-11-01 (thread 1222577801196601, 60 messages: 41 `MessageImage`, 7 `MessageVideo`):
  - A `MessageImage` blob has `filename`, `preview` (280 px), `large_preview` (720 px), `thumbnail`
    (64 px), each `{uri, width, height}` (the thumbnail without a size), `photo_encodings` (empty in
    every blob), `legacy_attachment_id`, `original_dimensions {x, y}` (2048×1365, 3024×4032 …),
    `original_extension` and `render_as_sticker`. There is no full-size URI in this doc. The URLs are
    signed (`oh=`, `oe=`): changing `stp=` gives 403.
  - A `MessageVideo` blob has `playable_url` (the mp4), `video_type` ("FILE_ATTACHMENT"),
    `large_image`, `inbox_image`, `chat_image` (poster frames, `{uri, width, height}`),
    `legacy_attachment_id`, `original_dimensions` and `playable_duration_in_ms`.
  - `parseThreadHistory` keeps a picture's `src` (large_preview first), `id` (`legacy_attachment_id`)
    and size (`original_dimensions`), and reads a blob with a `playable_url` as a video
    (`kind: "video"`, `src` the mp4, `seconds`), shown as `[video: url (9 s)]`. Before this a video
    matched none of the picture keys and was dropped.
- `data.message_thread: null` is taken to mean an end-to-end encrypted chat (unverified): the id is
  remembered in `state.json` (`e2ee`) and the chat is read in the page from then on.

### Sending (unencrypted): `POST /messaging/send/` (UNVERIFIED)

- Fields: `client=mercury`, `action_type=ma-type:user-generated-message`, `author=fbid:<me>`,
  `timestamp`, `source=source:chat:web`, `body`, `html_body=false`, `ui_push_phase=V3`, `status=0`,
  `offline_threading_id` and `message_id` (the same id: now shifted left 22 bits, plus 22 random
  bits), `has_attachment=false`, and either `thread_fbid=<group>` or `other_user_fbid=<person>` with
  `specific_to_list[0]=fbid:<person>`, `specific_to_list[1]=fbid:<me>`.
- Answer assumed (`parseSent`): `for (;;);` then `{"payload":{"actions":[{"message_id":"mid.$…"}]}}`,
  or `{"error":<code>,"errorSummary":"…"}`.
- Sent with `retry: "never"`. Before the card, a conversation not yet known as encrypted or not is
  asked about with `MessengerGraphQLThreadFetcher` (one message): no thread means encrypted (sent in
  the page); no clear answer (the API failed) means nothing is sent and no tab is opened, and the
  answer says so. An id that was never listed or read is asked about too: no thread means the rail is
  read in the tab to find it (else refused); a thread means refused as "not a conversation from
  messenger_threads".
- Once the request may have left the browser, anything but Facebook's own refusal (a lost answer, a
  timeout, an unreadable body, a 5xx) is reported as "not known whether the message went out".

### Full-size photo: `/mercury/attachments/photo/` (UNVERIFIED)

No answer of the thread doc holds a full-size URI, so `messenger_thread` with `full_size_pictures`
asks the old endpoint the fbchat library used (`fetch_image_url`), once per picture with an id
(newest first, 40 at most, paced in the API lane):

- Request (`fullPicture` in `web.ts`): `GET https://www.facebook.com/mercury/attachments/photo/?photo_id=<legacy_attachment_id>`
  plus the common fields in the query (`av`, `__user`, `__a=1`, `fb_dtsg`, `jazoest`, `lsd`), header
  `x-fb-lsd`, origin and referer as the other requests, `redirect: "manual"`, `retry: "safe"`.
- Answer assumed (`parseFullPicture`): `for (;;);` and JSON whose `jsmods.require` holds
  `["ServerRedirect","redirectPageTo",[],["<full-size scontent URL>", …]]`. The first
  `https://…fbcdn.net/…` URL of such an entry is taken (`\/` unescaped).
- Not known in 2026: whether the endpoint still exists, whether it answers a 302 (opaque under
  `manual`: status 0) or HTML, and whether it takes `fb_dtsg` in the query. Every such answer reads
  as "no full-size URL": the picture stays a preview and the tool says why ("Facebook's photo
  endpoint answered 404"). A 404 or an answer without a URL goes on to the next picture; signed out,
  checkpoint, 429, any other 4xx/5xx or a failed request stops the asking.

### What a reply means (`classify`)

429: rate-limited. A final URL under `/checkpoint/`, `/challenge/`, `/two_step_verification/` or a
body with `checkpoint_required`: checkpoint. A final URL `/login…` or `"error":1357001`: signed out.
Any other status of 400 or more: failed. Each is said in the tool's answer as such.

## The page code

Everything in `selectors.ts` is still a guess unless said otherwise. The HTML in `test/fixtures/html/`
is invented to match these guesses, so the unit tests pass whether or not the guesses are right.

Seen in the live rail read of 2026-10-14 (page code `2026-10-a`, Swedish page):

- `threadLink` and `threadPath` work: rows came back with ids from both `/messages/t/<id>` and
  `/messages/e2ee/t/<id>`, and the `e2ee` flag matched the API (every e2ee row was missing from it).
- Names: right for most rows, but a few unencrypted rows were named "Aktiv nu" ("Active now"): the
  presence line came first. Those rows now come from the API, which has the real name; it only
  matters when the API fails.
- Times are relative ("7 m", "1 tim", "2 d", "8 v"); the API rows have ISO times.
- `isGroup` from the avatar count is unreliable (a one-to-one chat read as a group). The API's
  `thread_type` is used where the API has the row.

| Entry in `selectors.ts` | What it assumes | How to check on the live page |
|---|---|---|
| `threadLink`, `threadPath` | Each rail conversation is an `<a>` whose href holds `/messages/t/<id>` or `/messages/e2ee/t/<id>` | Seen working, 2026-10-14 |
| `railRow`, `avatar` | The link sits in a `[role="row"]`, `[role="listitem"]` or `li`; a group's entry has two or more pictures | `link.closest(...)`; compare a group and a direct row (the count misread one, see above) |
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
  strings navigate themselves (`pageGoTo`). Reading the rail does not move a tab that is on a thread
  page: any messages page shows the rail. Only the tab route (`tab.ts`, and `readInPage` /
  `sendInPage` in `messenger.ts`) calls `helper.tab` or `helper.run`.
- The manifest's sites are `/messages/*`, `/api/graphql/*`, `/messaging/send/*`, and `/login/*`,
  `/login.php*`, `/checkpoint/*`, `/two_step_verification/*` so that a signed-out or checkpoint
  redirect of the fetched Messenger page is not refused as leaving the sites. Check live that the
  Helper accepts these; if it still refuses, the error says `refused` and the tool answer shows it.
- In the background the plugin only refreshes the status line: the fetched Messenger page (probe and
  tokens) and the API's list every 15 minutes (up to 30 % later), 30 minutes after a page state or two
  failures in a row. The list holds the API's rows plus the encrypted chats already known from an
  earlier rail read (`state.e2ee`, the e2ee rows of the last list). The rail is read, and the PIN
  checked, only when `messenger_threads` is asked for `include_encrypted`, an encrypted chat is read
  or sent, or a send names an id that neither the list nor the API knows.
- The PIN check (`probeCode`, then `reprobeCode` once per ten minutes) runs in the tab before every
  tab read, send and rail read. It does not run on the API route, so a PIN prompt does not stop an
  unencrypted chat.
