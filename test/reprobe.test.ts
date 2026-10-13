import { afterEach, expect, test } from "bun:test";
import { BACKOFF_MS } from "../messenger";
import { loadPages } from "./fake-helper";
import { type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const MIN = 60_000;
const SEC = 1000;
const STATES = ["pin-needed", "checkpoint", "signed-out"] as const;

function probeSays(state: string) {
  h?.helper.answer("probe", { version: "2026-10-a", state, user: "", lang: "en" });
}

/** A harness whose poll has just seen `state` and backed off. */
async function seen(state: string): Promise<Harness> {
  h = await start();
  probeSays(state);
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.clock.waiting()).toEqual([BACKOFF_MS]);
  return h;
}

for (const state of STATES) {
  test(`${state}, then a signed-in probe on the next call, returns the threads`, async () => {
    const m = await seen(state);
    await m.clock.advance(61 * SEC, m.settle);
    probeSays("signed-in");
    const probes = m.helper.runs("probe").length;
    const out = await m.api.callTool("messenger_threads", {});
    expect(out).toContain("3 conversations");
    expect(m.helper.runs("probe")).toHaveLength(probes + 1);
    expect(m.messenger.problem()).toBeNull();
  });

  test(`after recovery from ${state} the poll is back at its normal pace`, async () => {
    const m = await seen(state);
    await m.clock.advance(61 * SEC, m.settle);
    probeSays("signed-in");
    await m.api.callTool("messenger_threads", {});
    expect(m.clock.waiting()).toEqual([5 * MIN]);
    const probes = m.helper.runs("probe").length;
    await m.clock.advance(5 * MIN, m.settle);
    expect(m.helper.runs("probe")).toHaveLength(probes + 1);
  });
}

test("a still-blocked page answers with its message, and a second call within a minute asks nothing", async () => {
  const m = await seen("pin-needed");
  await m.clock.advance(30 * SEC, m.settle);
  const probes = m.helper.runs("probe").length;
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("Enter your Messenger PIN");
  expect(m.helper.runs("probe")).toHaveLength(probes);
  await m.clock.advance(31 * SEC, m.settle);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("Enter your Messenger PIN");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow("Enter your Messenger PIN");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
});

test("a call after a minute probes again", async () => {
  const m = await seen("checkpoint");
  await m.clock.advance(60 * SEC, m.settle);
  const probes = m.helper.runs("probe").length;
  await expect(m.api.callTool("messenger_threads", {})).rejects.toThrow();
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
});

test("a Helper that is offline throws at once, with no run", async () => {
  h = await start({ status: { state: "offline" } });
  await h.clock.advance(5 * MIN, h.settle);
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Set up the prifly Helper");
  await expect(h.api.callTool("messenger_thread", { id: "1001" })).rejects.toThrow();
  expect(h.helper.runs()).toEqual([]);
});

test("messenger_thread looks again after a page state", async () => {
  const m = await seen("pin-needed");
  m.helper.answer("thread", loadPages("picture-thread")["thread"]);
  await m.clock.advance(61 * SEC, m.settle);
  probeSays("signed-in");
  const out = await m.api.callTool("messenger_thread", { id: "1001" });
  expect(out).toContain("Ada Lovelace");
});

test("filling a draft looks again after a page state", async () => {
  const m = await seen("pin-needed");
  await m.api.callTool("messenger_send", { id: "1001", text: "Talk soon" });
  const key = m.api.shown.at(-1)?.bySession["fake-session"]?.[0]?.key ?? "";
  await m.clock.advance(61 * SEC, m.settle);
  probeSays("signed-in");
  await module.action?.(key, "fill");
  expect(m.helper.runs("draft")).toHaveLength(1);
});

test("picking a setup row looks again, and opens no tab once the page is clear", async () => {
  const m = await seen("pin-needed");
  await m.clock.advance(61 * SEC, m.settle);
  probeSays("signed-in");
  const tabs = m.helper.tabs().length;
  const picked = await module.launch?.("conversation", "setup:pin", "", { again: false });
  expect(picked?.message).toBe("Nothing more to set up.");
  expect(m.helper.tabs()).toHaveLength(tabs);
  expect(m.messenger.problem()).toBeNull();
  expect(m.clock.waiting()).toEqual([5 * MIN]);
});

test("concurrent calls share one probe", async () => {
  const m = await seen("pin-needed");
  await m.clock.advance(61 * SEC, m.settle);
  probeSays("signed-in");
  const probes = m.helper.runs("probe").length;
  const [a, b] = await Promise.all([
    m.api.callTool("messenger_threads", {}),
    m.api.callTool("messenger_threads", {}),
  ]);
  expect(a).toContain("3 conversations");
  expect(b).toContain("3 conversations");
  expect(m.helper.runs("probe")).toHaveLength(probes + 1);
});

test("a PIN prompt reloads the tab once and probes again; a still-blocked page keeps its message and path", async () => {
  h = await start();
  probeSays("pin-needed");
  h.helper.answerOnce("reprobe", {
    version: "2026-10-a",
    state: "pin-needed",
    user: "",
    lang: "en",
    evidence: {
      url: "/messages/t/9",
      pinInputs: 1,
      visiblePinInDialog: true,
      labelMatched: "pin code",
      dialogs: 1,
    },
  });
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  await h.clock.advance(61 * SEC, h.settle);
  h.helper.answer("probe", {
    version: "2026-10-a",
    state: "pin-needed",
    user: "",
    lang: "en",
    evidence: {
      url: "/messages/t/9",
      pinInputs: 1,
      visiblePinInDialog: true,
      labelMatched: "pin code",
      dialogs: 1,
    },
  });
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow(
    "Enter your Messenger PIN in the browser. Picking this opens the tab; type the PIN of your encrypted chats yourself. prifly never does. (tab: /messages/t/9)",
  );
  // The probe logged what it saw.
  expect(h.api.logs.some((l) => l.event === "probe" && l.fields?.["pinInputs"] === 1)).toBe(true);
});

test("a reload that shows the inbox is the probe: the threads are read, no second reload within ten minutes", async () => {
  h = await start();
  probeSays("pin-needed");
  h.helper.answerOnce("reprobe", {
    version: "2026-10-a",
    state: "signed-in",
    user: "",
    lang: "en",
  });
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()).toBeNull();
  expect(h.clock.waiting()).toEqual([5 * MIN]);
  // PIN again soon after: the plugin does not reload the tab again.
  probeSays("pin-needed");
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("reprobe")).toHaveLength(1);
  expect(h.messenger.problem()?.key).toBe("setup:pin");
  await h.clock.advance(6 * MIN, h.settle);
  await expect(h.api.callTool("messenger_threads", {})).rejects.toThrow("Enter your Messenger PIN");
  expect(h.helper.runs("reprobe")).toHaveLength(2);
});
