/**
 * The Messenger tab opens only for an end-to-end encrypted chat (a read, a send) or when the reader
 * asks for the encrypted chats in the list. Everything else is fetches, and only when a tool
 * calls: the fake Helper records every `tab` and `run`, and these tests count them.
 */

import { afterEach, expect, test } from "bun:test";
import { SITE_URL } from "../site";
import { loadPages } from "./fake-helper";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** Every call that would open or use a tab. */
function tabCalls(m: Harness): number {
  return m.helper.calls.filter((c) => c.method === "tab" || c.method === "run").length;
}

test("a tool call that lists threads makes no tab or run call", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  expect(h.helper.fetches(SITE_URL).length).toBeGreaterThanOrEqual(1);
  expect(tabCalls(h)).toBe(0);
  expect(h.api.statuses.at(-1)).toMatch(
    /^Connected through Chrome 154 · 3 conversations · checked /,
  );
});

test("a tool call that sees a checkpoint or a signed-out page opens no tab either", async () => {
  for (const state of ["checkpoint", "signed-out"]) {
    h = await start({ pages: [state] });
    await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow();
    expect(h.helper.fetches(SITE_URL).length).toBeGreaterThan(0);
    expect(tabCalls(h)).toBe(0);
    await h.cleanup();
    h = undefined;
  }
});

test("threads without the option, a thread of an unencrypted chat and a send to one make no tab call", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  await h.api.callTool("messenger_threads", { unreadOnly: true, limit: 5 });
  const read = await h.api.callTool("messenger_thread", { id: "1002" });
  expect(read).toContain("Route: Facebook's internal API. Not end-to-end encrypted.");
  const direct = await h.api.callTool("messenger_send", { id: "1003", text: "Thanks" });
  expect(direct).toContain(
    "Route: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.",
  );
  await h.api.callTool("messenger_send", { id: "1002", text: "Hi all" });
  expect(h.helper.fetches("messaging.send")).toHaveLength(2);
  expect(tabCalls(h)).toBe(0);
});

test("an encrypted read uses the tab, and the answer says so", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("thread", loadPages("picture-thread")["thread"]);
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("Route: the reader's Messenger tab, because it is end-to-end encrypted");
  expect(h.helper.runs("thread")).toHaveLength(1);
  expect(h.helper.tabs().length).toBeGreaterThan(0);
});

test("an encrypted send uses the tab, brought to the front", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  const out = await h.api.callTool("messenger_send", { id: "1001", text: "Hi" });
  expect(out).toContain("Route: typed and sent in the reader's Messenger tab");
  expect(h.helper.runs("send")).toHaveLength(1);
  expect(h.helper.tabs().at(-1)?.active).toBe(true);
});

test("messenger_threads with include_encrypted reads the rail in a tab; without it, none", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  expect(tabCalls(h)).toBe(0);
  const out = await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(out).toContain("end-to-end encrypted");
  expect(h.helper.runs("threads")).toHaveLength(1);
  expect(h.helper.tabs().length).toBeGreaterThan(0);
});

test("a page fetch that fails on the network is reported, and no tab is opened in its place", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  await h.clock.advance(2 * 60_000 + 1, h.settle);
  h.helper.failNextFetch("network");
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow(
    "Messenger could not be read: other: network",
  );
  expect(tabCalls(h)).toBe(0);
  // Asking for the encrypted chats does not turn a failed fetch into a tab either.
  await h.clock.advance(61_000, h.settle);
  h.helper.failNextFetch("network");
  await expect(h.api.callTool("messenger_threads", { include_encrypted: true })).rejects.toThrow(
    "network",
  );
  expect(tabCalls(h)).toBe(0);
});

test("a page fetch answered with a non-200 is reported with its status, with no tab", async () => {
  h = await start();
  h.helper.answerFetch(SITE_URL, { status: 503, body: "unavailable" });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow(
    "Facebook answered 503 to the Messenger page.",
  );
  expect(tabCalls(h)).toBe(0);
});

test("a list the API fails to give is reported for a plain tool call, with no tab", async () => {
  h = await start();
  h.helper.answerFetch("MessengerGraphQLThreadlistFetcher", { status: 500, body: "oops" });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Facebook answered 500");
  expect(h.messenger.lastError).toContain(
    "Facebook answered 500 to MessengerGraphQLThreadlistFetcher",
  );
  expect(tabCalls(h)).toBe(0);
});

test("a send to an unencrypted chat whose API send fails is reported with its route, with no tab", async () => {
  h = await start();
  h.helper.answerFetch("messaging.send", { status: 500, body: "oops" });
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow(
    "Route: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.",
  );
  expect(tabCalls(h)).toBe(0);
});
