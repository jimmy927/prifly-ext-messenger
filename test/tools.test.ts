import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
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

test("messenger_threads reads the list through Facebook's API with the page's tokens", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_threads", {});
  expect(out).toContain("3 conversations");
  expect(out).toContain(
    "- 1001 | Ada Lovelace | UNREAD, direct | Can you look at the booking page? · 2025-10-11T14:02:00.000Z",
  );
  expect(out).toContain("- 1002 | Weekend crew | read, group | see you at 5");
  expect(out.indexOf("1001")).toBeLessThan(out.indexOf("1003"));
  const [list] = h.helper.fetches("MessengerGraphQLThreadlistFetcher");
  expect(list?.request).toMatchObject({
    url: "https://www.facebook.com/api/graphql/",
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-fb-lsd": "lsd-token" },
  });
  expect(list?.form.get("fb_dtsg")).toBe("dtsg-token");
  expect(list?.form.get("lsd")).toBe("lsd-token");
  expect(list?.form.get("av")).toBe("9000");
  // The doc id the page itself uses wins over the fallback.
  expect(list?.form.get("doc_id")).toBe("1111111111");
  expect(list?.options).toMatchObject({ site: "facebook.com:api", retry: "safe" });
  // The page was only probed and asked for its tokens, once: the rail was not read.
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "tokens"]);
});

test("unreadOnly and limit narrow the list; bad arguments are refused", async () => {
  h = await start();
  const unread = await h.api.callTool("messenger_threads", { unreadOnly: true });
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
  expect(h.helper.fetches()).toHaveLength(1);
  await h.api.callTool("messenger_threads", {});
  expect(h.helper.fetches()).toHaveLength(1);
  await h.clock.advance(2 * MIN + 1, h.settle);
  await h.api.callTool("messenger_threads", {});
  expect(h.helper.fetches()).toHaveLength(2);
  // The tokens are read once and kept.
  expect(h.helper.runs("tokens")).toHaveLength(1);
});

test("when the API cannot be read the list comes from the page's rail, encrypted chats marked", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadlistFetcher", { status: 500, body: "oops" });
  await h.clock.advance(2 * MIN + 1, h.settle);
  const out = await h.api.callTool("messenger_threads", {});
  expect(out).toContain("- 1001 | Ada Lovelace | UNREAD, direct, end-to-end encrypted |");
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
  expect(h.helper.fetches()).toEqual([]);
});

test("an unencrypted conversation is read through the API and said to be not encrypted", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_thread", { id: "1002", max: 20 });
  expect(out).toContain("Conversation with Weekend crew (1002)");
  expect(out).toContain("Not end-to-end encrypted: read through Facebook's API.");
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
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("This conversation is end-to-end encrypted");
  expect(out.indexOf("Hi, the booking page")).toBeLessThan(out.indexOf("Can you look at"));
  const run = h.helper.runs("thread")[0];
  expect(run?.options).toMatchObject({ retry: "safe", site: "facebook.com" });
  expect(run?.code).toContain('"links":["/messages/t/1001","/messages/e2ee/t/1001"]');
  // Known now: the next read goes to the page at once, without asking the API.
  await h.api.callTool("messenger_thread", { id: "1001" });
  expect(h.helper.fetches("MessengerGraphQLThreadFetcher")).toHaveLength(1);
  expect(h.helper.runs("thread")).toHaveLength(2);
  expect(await h.api.callTool("messenger_threads", {})).toContain("end-to-end encrypted");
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
  expect(card?.summary).toContain("Weekend crew");
  expect(card?.details).toContain("To: Weekend crew (group) · conversation 1002");
  expect(card?.details).toEndWith("\n\nBe there at 5\nbring cake");
  expect(out).toBe(
    "Sent to Weekend crew (conversation 1002, not end-to-end encrypted):\nBe there at 5\nbring cake",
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
  expect(h.api.confirms).toHaveLength(2);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
});

test("an encrypted send is typed and submitted in the page, never through the API", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  const out = await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  expect(h.api.confirms[0]?.spec.details).toContain("End-to-end encrypted chat");
  expect(out).toBe(
    "Sent to Ada Lovelace (conversation 1001, end-to-end encrypted, sent in the Messenger tab):\nOn my way",
  );
  const [run] = h.helper.runs("send");
  expect(run?.options).toMatchObject({ retry: "never" });
  expect(run?.code).toContain('"text":"On my way"');
  expect(run?.code).toContain("https://www.facebook.com/messages/e2ee/t/1001");
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("an encrypted chat never read before is found out before the card, and sent in the page", async () => {
  h = await start();
  // 1001 came from the API list and was never read: nothing yet says it is encrypted.
  expect(h.messenger.isE2ee("1001")).toBe(false);
  await h.api.callTool("messenger_send", { id: "1001", text: "Hi" });
  const asked = h.helper.fetches("MessengerGraphQLThreadFetcher");
  expect(JSON.parse(asked[0]?.form.get("variables") ?? "{}")).toMatchObject({
    id: "1001",
    message_limit: 1,
  });
  expect(h.api.confirms[0]?.spec.details).toContain("End-to-end encrypted chat");
  expect(h.helper.runs("send")).toHaveLength(1);
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("when the API cannot tell whether a chat is encrypted, the send goes through the page", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadFetcher", { status: 500, body: "oops" });
  await h.api.callTool("messenger_send", { id: "1003", text: "Hi" });
  expect(h.helper.runs("send")).toHaveLength(1);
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
  h.helper.failNext("timeout");
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "x" })).rejects.toThrow(
    "It is not known whether the message went out. Read the conversation before sending again. (timeout)",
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
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "Not sent: Facebook refused the message (Not delivered)",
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
