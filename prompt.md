## Facebook Messenger

The `messenger_threads`, `messenger_thread` and `messenger_send` tools reach the reader's own Facebook Messenger through their browser.

- **Reads run at once.** Use `messenger_threads` to find a conversation and `messenger_thread` to read it. Read only the conversations the task needs.
- **No browser tab for ordinary chats.** The list, an unencrypted chat and a send to one go through Facebook's internal API with the reader's cookies; nothing opens in their browser.
- **End-to-end encrypted chats** exist only in the Messenger page, so reading or sending in one opens the reader's Messenger tab (one per call, paced, slower). `messenger_threads` lists only the encrypted chats already known; an id that is neither listed nor known to the API also opens the tab to look for it in the rail, so use ids from `messenger_threads`; pass `include_encrypted: true` only when the task needs them found, since it opens the tab. The tool says when a chat is end-to-end encrypted; tell the reader when it matters. If it asks for the Messenger PIN, the reader types it in the Helper's tab themselves.
- **Sending:** `messenger_send` shows the reader a confirm card with the recipient and the exact text, and sends on their click. Write the text exactly as it should go out. If the answer is "Not done: you cancelled", nothing was sent: do not send it again unless the reader asks. Report what was sent from the tool's answer.
- Every answer has a `Route:` line: Facebook's internal API, or the reader's Messenger tab and why. Mention it when the reader asks how something was read or sent. If the API fails the answer says so and no tab is opened in its place; tell the reader instead of retrying in a loop.
- **Never** loop over conversations to monitor them, poll for new messages, or send to many people: one message per request from the reader.
