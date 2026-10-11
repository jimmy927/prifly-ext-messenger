import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const MIN = 60_000;

function chips(session = "fake-session") {
  return h?.api.shown.at(-1)?.bySession[session] ?? [];
}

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
    expect(tool.name).toMatch(/^[a-z][a-z0-9_]{0,47}$/);
  }
  expect(tools[1]?.inputSchema).toMatchObject({ required: ["id"] });
  expect(tools[2]?.inputSchema).toMatchObject({ required: ["id", "text"] });
});

test("messenger_threads lists the conversations as readable lines, newest first", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_threads", {});
  expect(out).toContain("3 conversations");
  expect(out).toContain(
    "- 1001 | Ada Lovelace | UNREAD, direct | Can you look at the booking page? · 14:02",
  );
  expect(out).toContain("- 1002 | Weekend crew | read, group |");
  expect(out.indexOf("1001")).toBeLessThan(out.indexOf("1003"));
});

test("unreadOnly and limit narrow the list", async () => {
  h = await start();
  const unread = await h.api.callTool("messenger_threads", { unreadOnly: true });
  expect(unread).toContain("1001");
  expect(unread).not.toContain("1002");
  const one = await h.api.callTool("messenger_threads", { limit: 1 });
  expect(one).toContain("1 conversation,");
  expect(one).not.toContain("1002");
  await expect(h.api.callTool("messenger_threads", { limit: 0 })).rejects.toThrow(
    "limit must be a whole number from 1 to 100",
  );
});

test("requests are listed only with readRequests on", async () => {
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  expect(await h.api.callTool("messenger_threads", {})).toContain(
    "2001 | Unknown Sender | UNREAD, direct, request",
  );
  await h.cleanup();
  h = await start();
  expect(await h.api.callTool("messenger_threads", {})).not.toContain("2001");
});

test("a read under two minutes old answers without a browser call; an older one reads again", async () => {
  h = await start({ settings: { pollMinutes: 0, readRequests: false } });
  expect(h.helper.runs()).toEqual([]);
  await h.api.callTool("messenger_threads", {});
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads"]);
  await h.clock.advance(MIN, h.settle);
  await h.api.callTool("messenger_threads", { unreadOnly: true });
  expect(h.helper.runs()).toHaveLength(2);
  await h.clock.advance(MIN + 1, h.settle);
  await h.api.callTool("messenger_threads", {});
  expect(h.helper.runs("probe")).toHaveLength(2);
});

test("a tool says what is missing when Messenger cannot be read", async () => {
  h = await start({ status: { state: "needs-pairing" } });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Set up the prifly Helper");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "Settings → Browser Helper",
  );
  await h.cleanup();
  h = await start({ pages: ["signed-out"] });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Sign in to Messenger");
});

test("messenger_thread reads one conversation as a transcript and saves the pictures", async () => {
  h = await start({ pages: ["signed-in", "picture-thread"] });
  const out = await h.api.callTool("messenger_thread", { id: "1001", max: 20 });
  const dir = join(h.folder, "threads", "1001");
  expect(out).toContain("Conversation with Ada Lovelace (1001)");
  expect(out).toContain(
    `Ada Lovelace (14:00): Here is what I see\n[picture: ${join(dir, "1.png")}]`,
  );
  expect(out).toContain("[picture: https://scontent.example/too-big.png]");
  expect(out).toContain(`[picture: ${join(dir, "4.png")}]`);
  expect(out).toContain("4 pictures saved");
  const png = await readFile(join(dir, "1.png"));
  expect([...png.subarray(1, 4)]).toEqual([...Buffer.from("PNG")]);
  expect((await readFile(join(dir, "2.gif"))).subarray(0, 3).toString()).toBe("GIF");
});

test("messenger_thread runs on the thread's own page, with a wait for the messages and a safe retry", async () => {
  h = await start({ pages: ["signed-in", "e2ee-thread"] });
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out.indexOf("Hi, the booking page")).toBeLessThan(out.indexOf("Can you look at"));
  const run = h.helper.runs("thread")[0];
  expect(run?.options).toMatchObject({
    retry: "safe",
    site: "facebook.com",
  });
  // The code itself goes to the thread: its path (end-to-end here) and rail link are inside it.
  expect(run?.code).toContain("/messages/e2ee/t/1001");
  // A group (not end-to-end) thread uses the plain path; neither opens another tab.
  h.helper.answer("thread", { messages: [{ from: "Grace", text: "hi" }] });
  await h.api.callTool("messenger_thread", { id: "1002" });
  expect(h.helper.runs("thread")[1]?.code).toContain(
    '"url":"https://www.facebook.com/messages/t/1002"',
  );
  expect(h.helper.tabs().map((t) => t.url)).toEqual(["https://www.facebook.com/messages/"]);
});

test("a thread read that needs a page load is run again, still in the one tab", async () => {
  h = await start({ pages: ["signed-in", "e2ee-thread"] });
  h.helper.answerOnce("thread", { version: "2026-10-a", navigated: "reload" });
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("Can you look at the booking page?");
  const runs = h.helper.runs("thread");
  expect(runs).toHaveLength(2);
  expect(runs[1]?.options).toMatchObject({ waitFor: { selector: '[role="main"] [role="row"]' } });
  expect(h.helper.tabs()).toHaveLength(1);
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

test("messenger_send stores a draft and puts a chip on the calling session; it sends nothing", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  expect(out).toContain("NOTHING HAS BEEN SENT");
  expect(out).toContain("Ada Lovelace");
  expect(h.helper.runs("draft")).toEqual([]);
  expect(h.helper.tabs().every((t) => !t.active)).toBe(true);
  const [chip] = chips();
  expect(chip).toMatchObject({
    label: "Reply to Ada Lovelace",
    tone: "warning",
    icon: "messenger",
  });
  expect(chip?.actions?.map((a) => [a.id, a.label])).toEqual([
    ["fill", "Put this reply in Messenger"],
    ["discard", "Discard"],
  ]);
  // The confirmation shows the full text the reader is approving.
  expect(chip?.actions?.[0]?.confirm).toContain("On my way");
  expect(h.messenger.state.drafts).toHaveLength(1);
});

test("the same reply twice is one draft; a long one is refused", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  await h.api.callTool("messenger_send", { id: "1001", text: "Be there at 5" });
  expect(chips()).toHaveLength(2);
  await expect(
    h.api.callTool("messenger_send", { id: "1001", text: "x".repeat(4001) }),
  ).rejects.toThrow("longer than 4000");
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "  " })).rejects.toThrow(
    "non-empty",
  );
});

test("approving a draft opens the thread in front, fills the composer, and tells the session to wait for Enter", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const key = chips()[0]?.key ?? "";
  const done = await module.action?.(key, "fill");
  expect(done).toContain("Press Enter in Messenger");

  const front = h.helper.tabs().at(-1);
  // The same tab, brought to the front; the draft code goes to the thread by itself.
  expect(front).toMatchObject({ url: "https://www.facebook.com/messages/", active: true });
  expect(h.helper.tabs().every((t) => t.url === "https://www.facebook.com/messages/")).toBe(true);
  const draft = h.helper.runs("draft");
  expect(draft).toHaveLength(1);
  expect(draft[0]?.options).toMatchObject({
    retry: "never",
  });
  expect(draft[0]?.code).toContain("/messages/e2ee/t/1001");
  expect(draft[0]?.code).toContain('"text":"On my way"');
  // The code that went in has no way to press Enter.
  expect(draft[0]?.code).not.toMatch(/KeyboardEvent|keydown|dispatchEvent/);

  expect(h.api.prompts).toHaveLength(1);
  expect(h.api.prompts[0]?.session).toBe("fake-session");
  expect(h.api.prompts[0]?.text).toContain("waiting for the reader to press Enter");
  expect(h.messenger.state.drafts).toEqual([]);
  expect(chips()).toEqual([]);
});

test("a draft that could not be put in the box stays on the chip and the session is told", async () => {
  h = await start();
  h.helper.answer("draft", { version: "2026-10-a", filled: false, reason: "no-composer" });
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const key = chips()[0]?.key ?? "";
  await expect(module.action?.(key, "fill")).rejects.toThrow("no-composer");
  expect(h.api.prompts[0]?.text).toContain("Nothing was sent");
  expect(h.messenger.state.drafts).toHaveLength(1);
  expect(chips()).toHaveLength(1);
});

test("a Helper failure while filling is the same: nothing sent, draft kept", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const key = chips()[0]?.key ?? "";
  h.helper.failNext("timeout");
  await expect(module.action?.(key, "fill")).rejects.toThrow("Could not put the reply");
  expect(h.messenger.state.drafts).toHaveLength(1);
});

test("discarding drops the draft and the chip, tells the session, and touches no browser", async () => {
  h = await start();
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const key = chips()[0]?.key ?? "";
  const runsBefore = h.helper.runs().length;
  expect(await module.action?.(key, "discard")).toContain("Discarded");
  expect(h.api.prompts[0]?.text).toContain("discarded your draft reply to Ada Lovelace");
  expect(chips()).toEqual([]);
  expect(h.helper.runs()).toHaveLength(runsBefore);
  expect(h.helper.runs("draft")).toEqual([]);
  await expect(module.action?.(key, "fill")).rejects.toThrow("no longer waiting");
});

test("a read that starts between the fill's tab call and its code waits its turn", async () => {
  h = await start({ settings: { pollMinutes: 0, readRequests: false } });
  await h.api.callTool("messenger_threads", {});
  await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  const key = chips()[0]?.key ?? "";
  const probes = h.helper.runs("probe").length;
  let during = -1;
  h.helper.onTab(async () => {
    // Inside the fill, after its tab call: another flow wants the tab.
    h?.helper.onTab(async () => undefined);
    void h?.messenger.refresh(true);
    await new Promise((r) => setImmediate(r));
    during = h?.helper.runs("probe").length ?? -1;
  });
  await module.action?.(key, "fill");
  await h.settle();
  expect(during).toBe(probes);
  expect(
    h.helper
      .runs()
      .map((r) => r.kind)
      .slice(-3),
  ).toEqual(["draft", "probe", "threads"]);
});
