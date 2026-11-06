/** The plugin is a toolbox: no launcher, no chips, no flags; one status line, drawn from tool calls. */

import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_CHECKED, timeOfDay } from "../status";
import { type Harness, module, start } from "./harness";

const ROOT = join(import.meta.dir, "..");

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

test("the manifest has no launcher and no settings that fed one", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "prifly-extension.json"), "utf8")) as Record<
    string,
    unknown
  >;
  expect(manifest["launch"]).toBeUndefined();
  expect(manifest["settings"]).toBeUndefined();
  expect(module.choices).toBeUndefined();
  expect(module.launch).toBeUndefined();
  expect(module.action).toBeUndefined();
});

test("no source file calls api.show or api.flag", () => {
  const sources = readdirSync(ROOT).filter((name) => name.endsWith(".ts"));
  expect(sources.length).toBeGreaterThan(5);
  for (const name of sources) {
    const code = readFileSync(join(ROOT, name), "utf8");
    expect(code).not.toMatch(/\.(show|flag)\s*\(/);
  }
});

test("running never shows a chip or a flag", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  await h.api.callTool("messenger_send", { id: "1002", text: "Hi" });
  expect(h.api.shown).toEqual([]);
  expect(h.api.flags.size).toBe(0);
});

test("the status line names the browser, the count and when a tool call checked", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  const at = timeOfDay(h.clock.clock.now());
  expect(h.api.statuses.at(-1)).toBe(
    `Connected through Chrome 154 · 3 conversations · checked ${at}`,
  );
});

test("a PIN prompt is the status line, until the tab is looked at again and is clear", async () => {
  h = await start();
  h.helper.answer("probe", { version: "2026-10-b", state: "pin-needed", user: "", lang: "en" });
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.api.statuses.at(-1)).toBe("Enter your Messenger PIN in the Helper's tab");
  // Time passing asks nothing and clears nothing.
  const fetches = h.helper.fetches().length;
  await h.clock.advance(24 * 60 * 60_000, h.settle);
  expect(h.helper.fetches()).toHaveLength(fetches);
  expect(h.api.statuses.at(-1)).toBe("Enter your Messenger PIN in the Helper's tab");
  expect(h.helper.runs("probe")).toHaveLength(1);
  h.helper.answer("probe", { version: "2026-10-b", state: "signed-in", user: "", lang: "en" });
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.api.statuses.at(-1)).toMatch(
    /^Connected through Chrome 154 · 4 conversations · checked \d\d:\d\d$/,
  );
});

test("the Helper going away is the status line at once", async () => {
  h = await start();
  h.helper.setStatus({ state: "offline" });
  expect(h.api.statuses.at(-1)).toBe("Set up the prifly Helper");
});

test("before any tool call the status line says nothing was checked, and nothing went to Facebook", async () => {
  h = await start();
  expect(h.api.statuses).toEqual([NOT_CHECKED]);
  expect(h.helper.fetches()).toEqual([]);
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
});

test("with a fake clock running for days, no timer is set and nothing is fetched", async () => {
  h = await start();
  expect(h.clock.waiting()).toEqual([]);
  await h.clock.advance(3 * 24 * 60 * 60_000, h.settle);
  expect(h.helper.fetches()).toEqual([]);
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  expect(h.api.statuses).toEqual([NOT_CHECKED]);
});

test("the Helper connecting or reconnecting fetches nothing and only redraws the status line", async () => {
  h = await start({ status: { state: "offline" } });
  expect(h.api.statuses.at(-1)).toBe("Set up the prifly Helper");
  h.helper.setStatus({ state: "connected" });
  h.helper.setStatus({ state: "offline" });
  h.helper.setStatus({ state: "connected" });
  await h.settle();
  expect(h.helper.fetches()).toEqual([]);
  expect(h.helper.calls.filter((c) => c.method !== "pace")).toEqual([]);
  expect(h.api.statuses.at(-1)).toBe(NOT_CHECKED);
});

test("a tool call updates the status line, and a repeat that changes nothing does not set it again", async () => {
  h = await start();
  await h.api.callTool("messenger_threads", {});
  await h.api.callTool("messenger_threads", {});
  expect(h.api.statuses).toHaveLength(2);
  expect(h.api.statuses[0]).toBe(NOT_CHECKED);
  expect(h.api.statuses[1]).toMatch(/^Connected through Chrome 154 · 3 conversations · checked /);
});
