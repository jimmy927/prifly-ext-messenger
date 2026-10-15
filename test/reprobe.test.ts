/**
 * A page state is looked at again before a tool answers from it, at most once a minute (commit
 * 137b176). Signed out and a checkpoint are seen by fetching the Messenger page (no tab); a PIN
 * prompt only the tab shows, so it is looked at (and the tab reloaded once) only on the tab route.
 */

import { afterEach, expect, test } from "bun:test";
import { BACKOFF_MS, STATUS_MS } from "../messenger";
import { SITE_URL } from "../site";
import { loadPages } from "./fake-helper";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const SEC = 1000;
const PIN_EVIDENCE = {
  url: "/messages/t/9",
  pinInputs: 1,
  visiblePinInDialog: true,
  labelMatched: "pin code",
  dialogs: 1,
};

/** What the Messenger tab's probe says (the PIN prompt is only visible there). */
function tabSays(state: string, evidence = {}) {
  h?.helper.answer("probe", { version: "2026-10-b", state, user: "", lang: "en", evidence });
}

/** A harness whose background refresh has just fetched a page in `state`. */
async function seen(state: string): Promise<Harness> {
  h = await start();
  h.helper.siteIs(state);
  await h.clock.advance(STATUS_MS, h.settle);
  expect(h.clock.waiting()).toEqual([BACKOFF_MS]);
  return h;
}

for (const state of ["checkpoint", "signed-out"]) {
  test(`${state}, then a signed-in page on the next call, lists the threads; no tab opens`, async () => {
    const m = await seen(state);
    await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow();
    await m.clock.advance(61 * SEC, m.settle);
    m.helper.siteIs("signed-in");
    const pages = m.helper.fetches(SITE_URL).length;
    expect(await m.api.callTool("messenger_threads", {})).toContain("3 conversations");
    expect(m.helper.fetches(SITE_URL)).toHaveLength(pages + 1);
    expect(m.messenger.problem()).toBeNull();
    expect(m.clock.waiting()).toEqual([STATUS_MS]);
    expect(m.helper.runs()).toEqual([]);
    expect(m.helper.tabs()).toEqual([]);
  });
}

test("a still-blocked page answers with its message, and a second call within a minute fetches nothing", async () => {
  const m = await seen("checkpoint");
  await m.clock.advance(30 * SEC, m.settle);
  const pages = m.helper.fetches(SITE_URL).length;
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.fetches(SITE_URL)).toHaveLength(pages);
  await m.clock.advance(31 * SEC, m.settle);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.fetches(SITE_URL)).toHaveLength(pages + 1);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.fetches(SITE_URL)).toHaveLength(pages + 1);
});

test("a PIN prompt blocks only the encrypted chats: the list and unencrypted chats still answer", async () => {
  h = await start();
  tabSays("pin-needed", PIN_EVIDENCE);
  const out = await h.api.callTool("messenger_threads", { include_encrypted: true });
  // The API's list alone: behind a PIN prompt the rail, and so the encrypted chats, are not read.
  expect(out).toContain("3 conversations");
  expect(out).toContain(
    "Route: Facebook's internal API. End-to-end encrypted chats are not in that API and are missing here: the Messenger tab shows a PIN prompt, so its rail was not read.",
  );
  expect(out).toContain("enters their Messenger PIN in the Helper's tab");
  expect(h.helper.runs("threads")).toEqual([]);
  expect(await h.api.callTool("messenger_thread", { id: "1002" })).toContain("Weekend crew");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "Enter your Messenger PIN in the Helper's tab. End-to-end encrypted chats can be read only once you type the PIN of your encrypted chats in the Messenger tab yourself. prifly never does. (tab: /messages/t/9)",
  );
  expect(h.helper.runs("thread")).toEqual([]);
});

test("messenger_thread looks at the tab again after a PIN prompt, and reads the encrypted chat once it is gone", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("thread", loadPages("picture-thread")["thread"]);
  tabSays("pin-needed");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "Enter your Messenger PIN",
  );
  tabSays("signed-in");
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("Ada Lovelace");
  expect(h.messenger.problem()).toBeNull();
});

test("an encrypted send looks at the tab again after a PIN prompt before it types anything", async () => {
  h = await start();
  tabSays("pin-needed");
  h.messenger.state.e2ee = ["1001"];
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "Hi" })).rejects.toThrow(
    "Enter your Messenger PIN",
  );
  expect(h.api.confirms).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
  tabSays("signed-in");
  await h.api.callTool("messenger_send", { id: "1001", text: "Hi" });
  expect(h.helper.runs("send")).toHaveLength(1);
});

test("a PIN prompt in the tab does not make an unencrypted call look at the tab, or fetch again", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  tabSays("pin-needed");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow("PIN");
  const pages = h.helper.fetches(SITE_URL).length;
  const runs = h.helper.runs().length;
  await h.api.callTool("messenger_thread", { id: "1002" });
  await h.api.callTool("messenger_send", { id: "1002", text: "Hi" });
  expect(h.helper.runs()).toHaveLength(runs);
  expect(h.helper.fetches(SITE_URL)).toHaveLength(pages);
});

test("concurrent calls share one page fetch", async () => {
  const m = await seen("checkpoint");
  await m.clock.advance(61 * SEC, m.settle);
  m.helper.siteIs("signed-in");
  const pages = m.helper.fetches(SITE_URL).length;
  const [a, b] = await Promise.all([
    m.api.callTool("messenger_threads", {}),
    m.api.callTool("messenger_threads", {}),
  ]);
  expect(a).toContain("3 conversations");
  expect(b).toContain("3 conversations");
  expect(m.helper.fetches(SITE_URL)).toHaveLength(pages + 1);
});

test("a PIN prompt reloads the tab once and probes again; the probe logs what it saw", async () => {
  h = await start();
  tabSays("pin-needed", PIN_EVIDENCE);
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()?.key).toBe("pin");
  expect(
    h.api.logs.some(
      (l) => l.event === "probe" && l.fields?.["via"] === "tab" && l.fields?.["pinInputs"] === 1,
    ),
  ).toBe(true);
});

test("a reload that shows the inbox is the probe; no second reload within ten minutes", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("thread", loadPages("picture-thread")["thread"]);
  tabSays("pin-needed");
  h.helper.answerOnce("reprobe", {
    version: "2026-10-b",
    state: "signed-in",
    user: "",
    lang: "en",
  });
  await h.api.callTool("messenger_thread", { id: "1001" });
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()).toBeNull();
  // PIN again soon after: a call within ten minutes does not reload the tab again.
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow("PIN");
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  await h.clock.advance(10 * 60 * SEC, h.settle);
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow("PIN");
  expect(h.helper.runs("reprobe")).toHaveLength(2);
});

test("a Helper that is offline throws at once, with no run and no fetch", async () => {
  h = await start({ status: { state: "offline" } });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Set up the prifly Helper");
  await expect(h.api.callTool("messenger_send", { id: "1002", text: "x" })).rejects.toThrow();
  expect(h.helper.runs()).toEqual([]);
  expect(h.helper.fetches()).toEqual([]);
  expect(h.api.confirms).toEqual([]);
});
