/**
 * A page state (PIN, checkpoint, signed out) is looked at again before a tool answers from it, at
 * most once a minute (commit 137b176), and a PIN prompt reloads the tab once to see it again.
 */

import { afterEach, expect, test } from "bun:test";
import { BACKOFF_MS, STATUS_MS } from "../messenger";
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

function probeSays(state: string, evidence = {}) {
  h?.helper.answer("probe", { version: "2026-10-b", state, user: "", lang: "en", evidence });
}

/** A harness whose background refresh has just seen `state`. */
async function seen(state: string): Promise<Harness> {
  h = await start();
  probeSays(state);
  await h.clock.advance(STATUS_MS, h.settle);
  expect(h.clock.waiting()).toEqual([BACKOFF_MS]);
  return h;
}

for (const state of ["checkpoint", "signed-out"]) {
  test(`${state}, then a signed-in probe on the next call, lists the threads`, async () => {
    const m = await seen(state);
    await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow();
    await m.clock.advance(61 * SEC, m.settle);
    probeSays("signed-in");
    const probes = m.helper.runs("probe").length;
    expect(await m.api.callTool("messenger_threads", {})).toContain("4 conversations");
    expect(m.helper.runs("probe")).toHaveLength(probes + 1);
    expect(m.messenger.problem()).toBeNull();
    expect(m.clock.waiting()).toEqual([STATUS_MS]);
  });
}

test("a still-blocked page answers with its message, and a second call within a minute probes nothing", async () => {
  const m = await seen("checkpoint");
  await m.clock.advance(30 * SEC, m.settle);
  const probes = m.helper.runs("probe").length;
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.runs("probe")).toHaveLength(probes);
  await m.clock.advance(31 * SEC, m.settle);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("confirm it is you");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
});

test("a PIN prompt blocks only the encrypted chats: the list and unencrypted chats still answer", async () => {
  h = await start();
  probeSays("pin-needed", PIN_EVIDENCE);
  await h.clock.advance(STATUS_MS, h.settle);
  await h.clock.advance(61 * SEC, h.settle);
  const out = await h.api.callTool("messenger_threads", {});
  // The API's list alone: behind a PIN prompt the rail, and so the encrypted chats, are not read.
  expect(out).toContain("3 conversations");
  expect(out).toContain(
    "Route: Facebook's internal API. End-to-end encrypted chats are not in that API and are missing here: the Messenger tab shows a PIN prompt, so its rail was not read.",
  );
  expect(out).toContain("enters their Messenger PIN in the Helper's tab");
  expect(await h.api.callTool("messenger_thread", { id: "1002" })).toContain("Weekend crew");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow(
    "Enter your Messenger PIN in the Helper's tab. End-to-end encrypted chats can be read only once you type the PIN of your encrypted chats in the Messenger tab yourself. prifly never does. (tab: /messages/t/9)",
  );
  expect(h.helper.runs("thread")).toEqual([]);
});

test("messenger_thread looks again after a PIN prompt, and reads the encrypted chat once it is gone", async () => {
  h = await start();
  probeSays("pin-needed");
  await h.clock.advance(STATUS_MS, h.settle);
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("thread", loadPages("picture-thread")["thread"]);
  await h.clock.advance(61 * SEC, h.settle);
  probeSays("signed-in");
  const out = await h.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("Ada Lovelace");
});

test("an encrypted send looks again after a PIN prompt before it types anything", async () => {
  h = await start();
  probeSays("pin-needed");
  await h.clock.advance(STATUS_MS, h.settle);
  h.messenger.state.e2ee = ["1001"];
  await expect(h.api.callTool("messenger_send", { id: "1001", text: "Hi" })).rejects.toThrow(
    "Enter your Messenger PIN",
  );
  expect(h.api.confirms).toEqual([]);
  await h.clock.advance(61 * SEC, h.settle);
  probeSays("signed-in");
  await h.api.callTool("messenger_send", { id: "1001", text: "Hi" });
  expect(h.helper.runs("send")).toHaveLength(1);
});

test("concurrent calls share one probe", async () => {
  const m = await seen("checkpoint");
  await m.clock.advance(61 * SEC, m.settle);
  probeSays("signed-in");
  const probes = m.helper.runs("probe").length;
  const [a, b] = await Promise.all([
    m.api.callTool("messenger_threads", {}),
    m.api.callTool("messenger_threads", {}),
  ]);
  expect(a).toContain("4 conversations");
  expect(b).toContain("4 conversations");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
});

test("a PIN prompt reloads the tab once and probes again; the probe logs what it saw", async () => {
  h = await start();
  probeSays("pin-needed", PIN_EVIDENCE);
  await h.clock.advance(STATUS_MS, h.settle);
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()?.key).toBe("pin");
  expect(h.api.logs.some((l) => l.event === "probe" && l.fields?.["pinInputs"] === 1)).toBe(true);
});

test("a reload that shows the inbox is the probe; no second reload within ten minutes", async () => {
  h = await start();
  probeSays("pin-needed");
  h.helper.answerOnce("reprobe", {
    version: "2026-10-b",
    state: "signed-in",
    user: "",
    lang: "en",
  });
  await h.clock.advance(STATUS_MS, h.settle);
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()).toBeNull();
  // PIN again soon after: a call within ten minutes does not reload the tab again.
  probeSays("pin-needed");
  h.messenger.access = "pin-needed";
  await h.clock.advance(61 * SEC, h.settle);
  await h.api.callTool("messenger_thread", { id: "1002" });
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  await h.clock.advance(10 * 60 * SEC, h.settle);
  await h.api.callTool("messenger_thread", { id: "1002" });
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
