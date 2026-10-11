import { expect, test } from "bun:test";
import { createHelper } from "../helper";
import { fakeApi } from "./fake-api";
import { fakeHelper } from "./fake-helper";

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

test("the tab is found once and reused: a second page is the same tab", async () => {
  const { fake, helper } = made();
  await helper.run("/* messenger:probe 1 */", {
    url: "https://www.facebook.com/messages/",
    retry: "safe",
  });
  await helper.run("/* messenger:threads 1 */", {
    url: "https://www.facebook.com/messages/",
    retry: "safe",
  });
  await helper.run("/* messenger:thread 1 */", {
    url: "https://www.facebook.com/messages/t/9",
    retry: "safe",
  });
  expect(fake.tabs().map((t) => t.url)).toEqual([
    "https://www.facebook.com/messages/",
    "https://www.facebook.com/messages/t/9",
  ]);
  expect(fake.runs().every((r) => r.target === 7)).toBe(true);
  expect(
    fake.tabs().every((t) => t.options["match"] === "prefix" && t.options["reuse"] === true),
  ).toBe(true);
});

test("only a request for the front brings the tab forward", async () => {
  const { fake, helper } = made();
  await helper.ensureTab();
  await helper.ensureTab({ url: "https://www.facebook.com/messages/t/9", active: true });
  expect(fake.tabs().map((t) => t.active)).toEqual([false, true]);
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

test("the plugin never uses the Helper's fetch", async () => {
  const { fake, helper } = made();
  await helper.run("/* messenger:probe 1 */", {
    url: "https://www.facebook.com/messages/",
    retry: "safe",
  });
  expect(fake.calls.every((c) => c.method !== ("fetch" as string))).toBe(true);
});
