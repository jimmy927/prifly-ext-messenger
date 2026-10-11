import { afterEach, expect, test } from "bun:test";
import { BACKOFF_MS } from "../messenger";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const MIN = 60_000;

test("on start, while connected, it reads once: probe then threads, no thread", async () => {
  h = await start();
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads"]);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
});

test("every pollMinutes it probes and reads the list again, and never a thread", async () => {
  h = await start();
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads", "probe", "threads"]);
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("probe")).toHaveLength(3);
  expect(h.helper.runs("thread")).toEqual([]);
  expect(h.helper.runs("draft")).toEqual([]);
});

test("the delay is pollMinutes give or take 30 percent", async () => {
  h = await start({ random: 0 });
  expect(h.clock.waiting()).toEqual([3.5 * MIN]);
  await h.cleanup();
  h = await start({ random: 1 });
  expect(h.clock.waiting()).toEqual([6.5 * MIN]);
});

test("time passing short of the delay reads nothing", async () => {
  h = await start();
  await h.clock.advance(5 * MIN - 1, h.settle);
  expect(h.helper.runs("probe")).toHaveLength(1);
});

test("a signed-out, checkpoint or PIN answer backs off to 30 minutes", async () => {
  for (const state of ["signed-out", "checkpoint", "pin-needed"]) {
    h = await start({ pages: ["signed-in"] });
    h.helper.answer("probe", { version: "2026-10-a", state, user: "", lang: "en" });
    await h.clock.advance(5 * MIN, h.settle);
    expect(h.clock.waiting()).toEqual([BACKOFF_MS]);
    const probes = h.helper.runs("probe").length;
    await h.clock.advance(BACKOFF_MS - MIN, h.settle);
    expect(h.helper.runs("probe")).toHaveLength(probes);
    await h.clock.advance(MIN, h.settle);
    expect(h.helper.runs("probe")).toHaveLength(probes + 1);
    // No threads were read behind a page that is not the inbox.
    expect(h.helper.runs("threads")).toHaveLength(1);
    await h.cleanup();
  }
});

test("two failures in a row back off; the next good read returns to the normal pace", async () => {
  h = await start();
  h.helper.failNext("timeout");
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
  h.helper.failNext("timeout");
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.clock.waiting()).toEqual([BACKOFF_MS]);
  await h.clock.advance(BACKOFF_MS, h.settle);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
  expect(h.messenger.lastError).toBe("");
});

test("one failure between good reads does not back off", async () => {
  h = await start();
  h.helper.failNext("timeout");
  await h.clock.advance(5 * MIN, h.settle);
  await h.clock.advance(5 * MIN, h.settle);
  h.helper.loseNext();
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.clock.waiting()).toEqual([5 * MIN]);
});

test("it reads nothing while the Helper is not connected with user scripts on", async () => {
  h = await start({ status: { state: "offline" } });
  await h.clock.advance(20 * MIN, h.settle);
  expect(h.helper.runs()).toEqual([]);
  h.helper.setStatus({ state: "connected", userScripts: false });
  await h.settle();
  await h.clock.advance(10 * MIN, h.settle);
  expect(h.helper.runs()).toEqual([]);
});

test("when the Helper connects it reads at once, and keeps polling", async () => {
  h = await start({ status: { state: "offline" } });
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads"]);
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("probe")).toHaveLength(2);
});

test("a poll that comes due while the Helper has gone is skipped and tried again later", async () => {
  h = await start();
  h.helper.setStatus({ state: "offline" });
  await h.clock.advance(5 * MIN, h.settle);
  expect(h.helper.runs("probe")).toHaveLength(1);
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.helper.runs("probe")).toHaveLength(2);
});

test("pollMinutes 0 sets no timer and reads only when the chooser is opened", async () => {
  h = await start({ settings: { pollMinutes: 0, readRequests: false } });
  expect(h.clock.waiting()).toEqual([]);
  expect(h.helper.runs()).toEqual([]);
  await h.clock.advance(60 * MIN, h.settle);
  expect(h.helper.runs()).toEqual([]);
  await h.messenger.ensureFresh();
  expect(h.helper.runs().map((r) => r.kind)).toEqual(["probe", "threads"]);
  // Opened again straight away: the cache answers.
  await h.messenger.ensureFresh();
  expect(h.helper.runs("probe")).toHaveLength(1);
});

test("stopping the plugin cancels the next poll", async () => {
  h = await start();
  h.stop();
  expect(h.clock.waiting()).toEqual([]);
});

test("the pace is set once for facebook.com and every call stays in that lane in the one tab", async () => {
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  await h.clock.advance(5 * MIN, h.settle);
  const paces = h.helper.calls.filter((c) => c.method === "pace");
  expect(paces).toEqual([
    { method: "pace", site: "facebook.com", pace: { gapMs: 4000, jitter: 0.5, maxPerHour: 60 } },
  ]);
  for (const run of h.helper.runs()) {
    expect(run.options).toMatchObject({ site: "facebook.com", world: "MAIN", retry: "safe" });
    expect(run.target).toBe(7);
  }
  for (const tab of h.helper.tabs()) {
    expect(tab.options).toMatchObject({
      site: "facebook.com",
      match: "prefix",
      reuse: true,
      active: false,
    });
  }
});
