import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SITE_URL } from "../site";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const MIN = 60_000;

test("activate registers exactly the three tools, with strict schemas", async () => {
  h = await start();
  const tools = h.api.tools();
  expect(tools.map((t) => t.name)).toEqual([
    "messenger_threads",
    "messenger_thread",
    "messenger_send",
  ]);
  for (const tool of tools) {
    expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  }
  expect(tools[1]?.inputSchema).toMatchObject({ required: ["id"] });
  expect(tools[2]?.inputSchema).toMatchObject({ required: ["id", "text"] });
});

test("messenger_threads reads the list through Facebook's API alone, and says no tab was opened", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_threads", {});
  expect(out).toStartWith(
    "3 conversations, newest first (id | name | state | last message):\nRoute: Facebook's internal API, no Messenger tab opened. End-to-end encrypted chats are not in that API: none are known yet. Ask with include_encrypted: true to read the rail in the Messenger tab.\n",
  );
  expect(out).toContain(
    "- 1002 | Weekend crew | read, group | see you at 5 · 2025-10-10T12:40:00.000Z",
  );
  expect(out).not.toContain("Ada Lovelace");
  // The page was fetched with the browser's cookies for the tokens, then the list.
  const [page, list] = h.helper.fetches();
  expect(page?.request).toMatchObject({ url: "https://www.facebook.com/messages/", method: "GET" });
  expect(page?.options).toMatchObject({
    site: "facebook.com:api",
    retry: "safe",
    cookies: ["c_user"],
  });
  expect(list?.request).toMatchObject({
    url: "https://www.facebook.com/api/graphql/",
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-fb-lsd": "lsd-token" },
  });
  expect(list?.form.get("fb_dtsg")).toBe("dtsg-token");
  expect(list?.form.get("lsd")).toBe("lsd-token");
  expect(list?.form.get("av")).toBe("9000");
  expect(list?.form.get("doc_id")).toBe("3426149104143726");
  expect(list?.form.get("fb_api_req_friendly_name")).toBe("MessengerGraphQLThreadlistFetcher");
  expect(list?.options).toMatchObject({ site: "facebook.com:api", retry: "safe" });
  expect(h.helper.runs()).toEqual([]);
  expect(h.helper.tabs()).toEqual([]);
  expect(h.api.logs.filter((l) => l.event === "probe").map((l) => l.fields)).toEqual([
    { state: "signed-in", via: "fetch", status: 200 },
  ]);
});

test("messenger_threads with include_encrypted reads the rail in the tab, encrypted chats marked", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(out).toStartWith(
    "4 conversations, newest first (id | name | state | last message):\nRoute: Facebook's internal API; 1 conversation not in that API (end-to-end encrypted chats) came from the left rail of the reader's Messenger tab.\n",
  );
  // Ada's chat is end-to-end encrypted: not in the API's list, only in the rail.
  expect(out).toContain(
    "- 1001 | Ada Lovelace | UNREAD, direct, end-to-end encrypted | Can you look at the booking page? · 14:02",
  );
  // In the rail's order, then the API's older rows.
  expect(out.indexOf("1001")).toBeLessThan(out.indexOf("1003"));
  expect(out.indexOf("1003")).toBeLessThan(out.indexOf("1005"));
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads"]);
  expect(h.messenger.state.e2ee).toEqual(["1001"]);
  // A repeat inside two minutes is answered from that read.
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.helper.runs("threads")).toHaveLength(1);
});

test("a plain list after a rail read keeps the encrypted chats it knows, with no tab", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  const runs = h.helper.runs().length;
  await h.clock.advance(2 * MIN + 1, h.settle);
  expect(h.helper.runs()).toHaveLength(runs);
  const out = await h.api.callTool("messenger_threads", {});
  expect(out).toContain(
    "Route: Facebook's internal API, no Messenger tab opened. End-to-end encrypted chats are not in that API: 1 already known from an earlier read of the rail is listed.",
  );
  expect(out).toContain("- 1001 | Ada Lovelace | UNREAD, direct, end-to-end encrypted |");
});

test("unreadOnly and limit narrow the list; bad arguments are refused", async () => {
  h = await start();
  const unread = await h.api.callTool("messenger_threads", {
    unreadOnly: true,
    include_encrypted: true,
  });
  expect(unread).toContain("1001");
  expect(unread).not.toContain("1002");
  const one = await h.api.callTool("messenger_threads", { limit: 1 });
  expect(one).toContain("1 conversation,");
  await expect(h.api.callTool("messenger_threads", { limit: 0 })).rejects.toThrow(
    "limit must be a whole number from 1 to 100",
  );
});

test("a list under two minutes old answers at once; an older one is read again", async () => {
  h = await start();
  const lists = () => h?.helper.fetches("MessengerGraphQLThreadlistFetcher") ?? [];
  expect(lists()).toHaveLength(0);
  await h.api.callTool("messenger_threads", {});
  expect(lists()).toHaveLength(1);
  await h.api.callTool("messenger_threads", {});
  expect(lists()).toHaveLength(1);
  await h.clock.advance(2 * MIN + 1, h.settle);
  await h.api.callTool("messenger_threads", {});
  expect(lists()).toHaveLength(2);
  // Each read fetches the page again with the list: the tokens are always fresh.
  expect(h.helper.fetches(SITE_URL)).toHaveLength(2);
  expect(h.helper.runs()).toEqual([]);
});

test("when the API cannot be read and the rail was asked for, the list comes from the rail", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadlistFetcher", { status: 500, body: "oops" });
  await h.clock.advance(2 * MIN + 1, h.settle);
  const out = await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(out).toContain(
    "Route: the left rail of the reader's Messenger tab, because Facebook's internal API failed (Facebook answered 500 to MessengerGraphQLThreadlistFetcher).",
  );
  expect(out).toContain("- 1001 | Ada Lovelace | UNREAD, direct, end-to-end encrypted |");
  expect(out).toContain("3 conversations");
  expect(h.helper.runs("threads")).toHaveLength(1);
});

test("a tool says what is missing when Messenger cannot be reached", async () => {
  h = await start({ status: { state: "needs-pairing" } });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Set up the prifly Helper");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "Settings → Browser Helper",
  );
  expect(h.helper.fetches()).toEqual([]);
  await h.cleanup();
  h = await start({ pages: ["signed-out"] });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Sign in to Facebook");
  // Only the page was fetched: no list, no tab.
  expect(h.helper.fetches().map((f) => f.name)).toEqual([SITE_URL]);
  expect(h.helper.runs()).toEqual([]);
});

test("an unencrypted conversation is read through the API and said to be not encrypted", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_thread", { id: "1002", max: 20 });
  expect(out).toContain("Conversation with Weekend crew (1002)");
  expect(out).toContain("\nRoute: Facebook's internal API. Not end-to-end encrypted.\n");
  // The answer names senders by id only: Grace's name comes from the list.
  expect(out).toContain("Grace Hopper (2025-10-10T12:40:00.000Z): see you at 5");
  expect(out).toContain(
    "You (2025-10-10T12:41:00.000Z): On my way\n[picture: https://scontent.example/x.jpg]",
  );
  const [read] = h.helper.fetches("MessengerGraphQLThreadFetcher");
  expect(JSON.parse(read?.form.get("variables") ?? "{}")).toMatchObject({
    id: "1002",
    message_limit: 20,
  });
  expect(h.helper.runs("thread")).toEqual([]);
});

test("an end-to-end encrypted conversation is read in the page, and the answer says so", async () => {
  h = await start();
  h.helper.answer("thread", e2eeThread());
  // The rail said encrypted, but nothing read yet confirmed it: the API is asked first.
  h.messenger.state.threads = h.messenger.state.threads.map((r) => ({ ...r, e2ee: false }));
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain(
    "\nRoute: the reader's Messenger tab, because Facebook's internal API has no such thread: it is end-to-end encrypted.\n",
  );
  expect(out.indexOf("Hi, the booking page")).toBeLessThan(out.indexOf("Can you look at"));
  const run = h.helper.runs("thread")[0];
  expect(run?.options).toMatchObject({ retry: "safe", site: "facebook.com" });
  expect(run?.code).toContain('"links":["/messages/t/1001","/messages/e2ee/t/1001"]');
  // Known now: the next read goes to the page at once, without asking the API.
  expect(await h.api.callTool("messenger_thread", { id: "1001" })).toContain(
    "\nRoute: the reader's Messenger tab, because it is end-to-end encrypted, which the API cannot read.\n",
  );
  expect(h.helper.fetches("MessengerGraphQLThreadFetcher")).toHaveLength(1);
  expect(h.helper.runs("thread")).toHaveLength(2);
  expect(h.messenger.state.e2ee).toEqual(["1001"]);
});

test("a thread the API fails to read is reported, and no tab is opened in its place", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadFetcher", { status: 500, body: "oops" });
  await expect(h.api.callTool("messenger_thread", { id: "1002" })).rejects.toThrow(
    "Facebook's internal API failed (Facebook answered 500 to MessengerGraphQLThreadFetcher). No Messenger tab was opened",
  );
  expect(h.helper.runs()).toEqual([]);
  expect(h.helper.tabs()).toEqual([]);
});

function e2eeThread() {
  return {
    version: "2026-10-b",
    name: "Ada Lovelace",
    e2ee: true,
    messages: [
      {
        from: "Ada Lovelace",
        at: "14:00",
        text: "Hi, the booking page shows an error",
        images: [],
      },
      { from: "Ada Lovelace", at: "14:02", text: "Can you look at the booking page?", images: [] },
    ],
  };
}

test("pictures read in the page are saved, their paths in the transcript", async () => {
  h = await start({ pages: ["signed-in", "picture-thread"] });
  const out = await h.api.callTool("messenger_thread", { id: "1001", max: 20 });
  const dir = join(h.folder, "threads", "1001");
  expect(out).toContain(
    `Ada Lovelace (14:00): Here is what I see\n[picture: ${join(dir, "1.png")}]`,
  );
  expect(out).toContain("4 pictures saved");
  const png = await readFile(join(dir, "1.png"));
  expect([...png.subarray(1, 4)]).toEqual([...Buffer.from("PNG")]);
});

test("messenger_thread refuses bad arguments and reports a page it could not read", async () => {
  h = await start();
  await expect(h.api.callTool("messenger_thread", {})).rejects.toThrow(
    "id must be a non-empty string",
  );
  await expect(h.api.callTool("messenger_thread", { id: "1001", max: 1.5 })).rejects.toThrow(
    "max must be a whole number",
  );
  h.helper.answer("thread", { oops: true });
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "could not be read",
  );
});

test("a send always shows a confirm card with the recipient and the exact text first", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_send", {
    id: "1002",
    text: "Be there at 5\nbring cake",
  });
  expect(h.api.confirms).toHaveLength(1);
  const card = h.api.confirms[0]?.spec;
  expect(card?.title).toBe("Send a Messenger message");
  expect(card?.summary).toBe("Send this message to Weekend crew on Messenger.");
  expect(card?.content).toBe("To: Weekend crew (group)\n\nBe there at 5\nbring cake");
  expect(card?.details).toBe(
    "Conversation: 1002\nRoute: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.\n\nBe there at 5\nbring cake",
  );
  expect(out).toBe(
    "Sent to Weekend crew (conversation 1002).\nRoute: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.\nBe there at 5\nbring cake",
  );
});

test("an unencrypted send goes through the API's send once, never retried", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1002", text: "On my way" });
  const sends = h.helper.fetches("messaging.send");
  expect(sends).toHaveLength(1);
  expect(sends[0]?.request.url).toBe("https://www.facebook.com/messaging/send/");
  expect(sends[0]?.options).toMatchObject({ retry: "never", site: "facebook.com:api" });
  expect(sends[0]?.form.get("body")).toBe("On my way");
  expect(sends[0]?.form.get("thread_fbid")).toBe("1002");
  expect(sends[0]?.form.get("fb_dtsg")).toBe("dtsg-token");
  expect(h.helper.runs("send")).toEqual([]);
  // A person's id goes as the other user, not as a thread.
  await h.api.callTool("messenger_send", { id: "1003", text: "Thanks" });
  expect(h.helper.fetches("messaging.send")[1]?.form.get("other_user_fbid")).toBe("1003");
});

test("a cancelled card sends nothing, by either road", async () => {
  h = await start();
  h.api.answerConfirm(false);
  expect(await h.api.callTool("messenger_send", { id: "1002", text: "On my way" })).toBe(
    "Not done: you cancelled. Nothing was sent.",
  );
  h.messenger.state.e2ee = ["1001"];
  expect(await h.api.callTool("messenger_send", { id: "1001", text: "On my way" })).toBe(
    "Not done: you cancelled. Nothing was sent.",
  );
  expect(h.helper.runs("probe")).toHaveLength(1);
  expect(h.api.confirms).toHaveLength(2);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
});

test("the card keeps the message text in content and the thread id out of summary and content", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1002", text: "Be there at 5" });
  const card = h.api.confirms[0]?.spec;
  expect(card?.content).toContain("Be there at 5");
  expect(card?.summary).not.toContain("1002");
  expect(card?.content).not.toContain("1002");
  expect(card?.details).toContain("1002");
});

test("on a prifly that drops content, the card still shows the exact text", async () => {
  h = await start({ dropsContent: true });
  await h.api.callTool("messenger_send", { id: "1002", text: "Be there at 5" });
  const card = h.api.confirms[0]?.spec;
  expect(card?.content).toBeUndefined();
  expect(card?.details).toContain("Be there at 5");
});

test("an encrypted send is typed and submitted in the page, never through the API", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  const out = await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const route =
    "Route: typed and sent in the reader's Messenger tab, because it is end-to-end encrypted.";
  expect(h.api.confirms[0]?.spec.summary).toBe(
    "Send this message to Ada Lovelace on Messenger through the Messenger tab.",
  );
  expect(h.api.confirms[0]?.spec.details).toContain(`\n${route}`);
  expect(out).toBe(`Sent to Ada Lovelace (conversation 1001).\n${route}\nOn my way`);
  const [run] = h.helper.runs("send");
  expect(run?.options).toMatchObject({ retry: "never" });
  expect(run?.code).toContain('"text":"On my way"');
  expect(run?.code).toContain("https://www.facebook.com/messages/e2ee/t/1001");
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  // The tab is brought to the front for the send.
  expect(h.helper.tabs().at(-1)?.active).toBe(true);
});

test("an encrypted chat not yet listed is found in the rail before the card, and sent in the page", async () => {
  h = await start();
  expect(h.messenger.isE2ee("1001")).toBe(false);
  await h.api.callTool("messenger_send", { id: "1001", text: "Hi" });
  const asked = h.helper.fetches("MessengerGraphQLThreadFetcher");
  expect(JSON.parse(asked[0]?.form.get("variables") ?? "{}")).toMatchObject({
    id: "1001",
    message_limit: 1,
  });
  // The API has no thread for it, so the rail is read (in the tab) to find it.
  expect(h.helper.runs("threads")).toHaveLength(1);
  expect(h.api.confirms[0]?.spec.summary).toBe(
    "Send this message to Ada Lovelace on Messenger through the Messenger tab.",
  );
  expect(h.api.confirms[0]?.spec.details).toContain("because it is end-to-end encrypted.");
  expect(h.helper.runs("send")).toHaveLength(1);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("when the API cannot tell whether a chat is encrypted, nothing is sent and no tab opens", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadFetcher", { status: 500, body: "oops" });
  await expect(h.api.callTool("messenger_send", { id: "1003", text: "Hi" })).rejects.toThrow(
    "Not sent: Facebook's internal API could not say whether the conversation is end-to-end encrypted (Facebook answered 500 to MessengerGraphQLThreadFetcher). No Messenger tab was opened.",
  );
  expect(h.api.confirms).toEqual([]);
  expect(h.helper.runs()).toEqual([]);
  expect(h.helper.tabs()).toEqual([]);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("an id that was never listed or read is refused, before any card or send", async () => {
  h = await start();
  await expect(h.api.callTool("messenger_send", { id: "5555", text: "Hi" })).rejects.toThrow(
    "Not sent: 5555 is not a conversation from messenger_threads",
  );
  expect(h.api.confirms).toEqual([]);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
});

test("a send whose answer cannot be read, or that timed out, is 'not known', never 'not sent'", async () => {
  h = await start();
  h.helper.answerFetch("messaging.send", { body: "<html>error</html>" });
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "It is not known whether the message went out",
  );
  h.helper.failNextFetch("timeout");
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "It is not known whether the message went out",
  );
  expect(h.helper.fetches("messaging.send")).toHaveLength(2);
});

test("a page send whose run timed out is 'not known'", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.failNext("timeout", "send");
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "x" })).rejects.toThrow(
    "It is not known whether the message went out. Read the conversation before sending again. (timeout)\nRoute: typed and sent in the reader's Messenger tab, because it is end-to-end encrypted.",
  );
});

test("without api.confirm nothing is sent", async () => {
  h = await start({ old: true });
  expect(await h.api.callTool("messenger_send", { id: "1002", text: "On my way" })).toContain(
    "Not done",
  );
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("a send Facebook refuses, or whose answer was lost, says so and is not tried again", async () => {
  h = await start();
  h.helper.answerFetch("messaging.send", {
    body: 'for (;;);{"error":1545012,"errorSummary":"Not delivered"}',
  });
  // A failure after the card also says which road the message took.
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "Not sent: Facebook refused the message (Not delivered).\nRoute: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.",
  );
  h.helper.failNextFetch("lost");
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "not known whether the message went out",
  );
  expect(h.helper.fetches("messaging.send")).toHaveLength(2);
});

test("a page send that filled the box but did not go out says so; a long text is refused", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("send", { version: "2026-10-b", filled: true, sent: false, reason: "not-sent" });
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "Hi" })).rejects.toThrow(
    "did not go out",
  );
  await expect(
    h.api.callTool("messenger_send", { id: "1001", text: "x".repeat(4001) }),
  ).rejects.toThrow("longer than 4000");
});
