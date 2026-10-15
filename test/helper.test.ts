import { expect, test } from "bun:test";
import { createHelper } from "../helper";
import { fakeApi } from "./fake-api";
import { fakeHelper } from "./fake-helper";

const BASE = "https://www.facebook.com/messages/";

function made(pages = ["signed-in"], status = {}) {
  const fake = fakeHelper(pages, status);
  const helper = createHelper(fakeApi({ helper: fake.helper }).api);
  return { fake, helper };
}

test("readiness follows the Helper's status; an api with no helper is 'no-helper'", () => {
  const { fake, helper } = made();
  expect(helper.readiness()).toBe("ready");
  fake.setStatus({ userScripts: false });
  expect(helper.readiness()).toBe("no-user-scripts");
  fake.setStatus({ state: "needs-pairing" });
  expect(helper.readiness()).toBe("needs-pairing");
  expect(createHelper(fakeApi().api).readiness()).toBe("no-helper");
});

test("a status that throws (no helper in the manifest) reads as no helper", () => {
  const fake = fakeHelper();
  fake.helper.status = () => {
    throw new Error("The manifest declares no helper");
  };
  expect(createHelper(fakeApi({ helper: fake.helper }).api).readiness()).toBe("no-helper");
});

test("the one tab is asked for once, always as /messages/ with match prefix", async () => {
  const { fake, helper } = made();
  for (const kind of ["probe", "threads", "thread"]) {
    await helper.run(`/* messenger:${kind} 1 */`, { retry: "safe" });
  }
  expect(fake.tabs().map((t) => t.url)).toEqual([BASE]);
  expect(fake.runs().every((r) => r.target === 7)).toBe(true);
  expect(fake.tabs()[0]?.options).toMatchObject({ match: "prefix", reuse: true, active: false });
});

test("only a request for the front brings the tab forward, and it is still /messages/", async () => {
  const { fake, helper } = made();
  await helper.ensureTab();
  await helper.ensureTab({ active: true });
  expect(fake.tabs().map((t) => [t.url, t.active])).toEqual([
    [BASE, false],
    [BASE, true],
  ]);
});

test("a code string that asks for a reload is run once more, waiting for the new page", async () => {
  const { fake, helper } = made(["signed-in", "e2ee-thread"]);
  fake.answerOnce("thread", { version: "2026-10-a", navigated: "reload" });
  const out = await helper.run("/* messenger:thread 1 */", {
    retry: "safe",
    reloadWaitFor: "[role=main]",
  });
  expect(out).toMatchObject({ ok: true, value: { name: "Ada Lovelace" } });
  const runs = fake.runs("thread");
  expect(runs).toHaveLength(2);
  expect(runs[0]?.options["waitFor"]).toBeUndefined();
  expect(runs[1]?.options["waitFor"]).toMatchObject({ selector: "[role=main]" });
  expect(fake.tabs()).toHaveLength(1);
});

test("a reload is asked for once, not forever", async () => {
  const { fake, helper } = made();
  fake.answer("thread", { navigated: "reload" });
  await helper.run("/* messenger:thread 1 */", { retry: "safe" });
  expect(fake.runs("thread")).toHaveLength(2);
});

test("rejections become a small result the caller switches on", async () => {
  const { fake, helper } = made();
  for (const kind of ["not-paired", "offline", "no-user-scripts", "timeout"]) {
    fake.failNext(kind);
    expect(await helper.run("/* messenger:probe 1 */", { retry: "safe" })).toMatchObject({
      ok: false,
      kind,
    });
  }
  fake.failNext("script");
  expect(await helper.run("/* messenger:probe 1 */", { retry: "safe" })).toMatchObject({
    ok: false,
    kind: "other",
  });
});

test("a lost answer is 'unknown', never a value, and is not run again by the plugin", async () => {
  const { fake, helper } = made();
  fake.loseNext();
  expect(await helper.run("/* messenger:draft 1 */", { retry: "never" })).toMatchObject({
    ok: false,
    kind: "unknown",
  });
  expect(fake.runs()).toHaveLength(1);
});

test("without a Helper every call says it is not paired instead of throwing", async () => {
  const helper = createHelper(fakeApi().api);
  expect(await helper.run("x", { retry: "safe" })).toMatchObject({ ok: false, kind: "not-paired" });
  expect(await helper.ensureTab()).toMatchObject({ ok: false, kind: "not-paired" });
});

test("a sequence holds the tab: another flow waits until it has ended", async () => {
  const { fake, helper } = made();
  const order: string[] = [];
  let release: () => void = () => undefined;
  fake.onTab(
    () =>
      new Promise<void>((done) => {
        release = done;
      }),
  );
  const first = helper.sequence(async (calls) => {
    await calls.ensureTab({ active: true });
    order.push("first-tab");
    await calls.run("/* messenger:draft 1 */", { retry: "never" });
    order.push("first-run");
  });
  const second = helper
    .run("/* messenger:probe 1 */", { retry: "safe" })
    .then(() => order.push("second"));
  await new Promise((r) => setImmediate(r));
  expect(order).toEqual([]);
  fake.onTab(async () => undefined);
  release();
  await Promise.all([first, second]);
  expect(order).toEqual(["first-tab", "first-run", "second"]);
});

test("fetches go in their own lane, each lane paced; tab code stays in the tab's lane", async () => {
  const { fake, helper } = made();
  expect(fake.calls.filter((c) => c.method === "pace").map((c) => c.site)).toEqual([
    "facebook.com",
    "facebook.com:api",
  ]);
  const out = await helper.fetch(
    { url: "https://www.facebook.com/messaging/send/", method: "POST", body: "body=hi" },
    { retry: "never" },
  );
  expect(out).toMatchObject({ ok: true, value: { status: 200 } });
  expect(fake.fetches()[0]?.options).toEqual({ site: "facebook.com:api", retry: "never" });
  await helper.run("/* messenger:probe 1 */", { retry: "safe" });
  expect(fake.runs()[0]?.options).toMatchObject({ site: "facebook.com" });
});

test("a fetch whose answer was lost is 'unknown'; a rejection is a small result", async () => {
  const { fake, helper } = made();
  const request = { url: "https://www.facebook.com/api/graphql/", method: "POST" };
  fake.failNextFetch("lost");
  expect(await helper.fetch(request, { retry: "never" })).toMatchObject({
    ok: false,
    kind: "unknown",
  });
  fake.failNextFetch("offline");
  expect(await helper.fetch(request, { retry: "safe" })).toMatchObject({
    ok: false,
    kind: "offline",
  });
  expect(await createHelper(fakeApi().api).fetch(request, { retry: "safe" })).toMatchObject({
    ok: false,
    kind: "not-paired",
  });
});

test("a fetch passes the cookies it asks for on, and the answer carries them back by name", async () => {
  const { fake, helper } = made();
  const out = await helper.fetch(
    { url: "https://www.facebook.com/messages/", redirect: "follow" },
    { retry: "safe", cookies: ["c_user", "xs"] },
  );
  expect(fake.fetches()[0]?.options).toEqual({
    site: "facebook.com:api",
    retry: "safe",
    cookies: ["c_user", "xs"],
  });
  // The fake browser holds c_user only, so only that comes back; the final URL is exposed.
  expect(out).toMatchObject({
    ok: true,
    value: { url: "https://www.facebook.com/messages/", cookies: { c_user: "9000" } },
  });
  expect(fake.tabs()).toEqual([]);
  expect(fake.runs()).toEqual([]);
});
