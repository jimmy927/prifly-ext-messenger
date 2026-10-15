/** The plugin is a toolbox: no launcher, no chips, no flags; one status line, refreshed slowly. */

import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKOFF_MS, STATUS_MS } from "../messenger";
import { SITE_URL } from "../site";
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

test("the status line names the browser and the count", async () => {
  h = await start();
  expect(h.api.statuses.at(-1)).toBe("Connected through Chrome 154 · 3 conversations");
});

test("a PIN prompt is the status line, until the tab is looked at again and is clear", async () => {
  h = await start();
  h.helper.answer("probe", { version: "2026-10-b", state: "pin-needed", user: "", lang: "en" });
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.api.statuses.at(-1)).toBe("Enter your Messenger PIN in the Helper's tab");
  // The background fetch cannot see a PIN prompt, so it does not clear it.
  await h.clock.advance(BACKOFF_MS, h.settle);
  expect(h.api.statuses.at(-1)).toBe("Enter your Messenger PIN in the Helper's tab");
  expect(h.helper.runs("probe")).toHaveLength(1);
  h.helper.answer("probe", { version: "2026-10-b", state: "signed-in", user: "", lang: "en" });
  await h.api.callTool("messenger_threads", { include_encrypted: true });
  expect(h.api.statuses.at(-1)).toBe("Connected through Chrome 154 · 4 conversations");
});

test("the Helper going away is the status line at once", async () => {
  h = await start();
  h.helper.setStatus({ state: "offline" });
  expect(h.api.statuses.at(-1)).toBe("Set up the prifly Helper");
});

test("the background refresh runs at most every 15 minutes, fetches only, and opens no tab", async () => {
  h = await start();
  expect(h.clock.waiting()).toEqual([STATUS_MS]);
  const fetches = h.helper.fetches().length;
  await h.clock.advance(STATUS_MS - 1, h.settle);
  expect(h.helper.fetches()).toHaveLength(fetches);
  await h.clock.advance(1, h.settle);
  expect(h.helper.fetches().map((f) => f.name)).toEqual([
    SITE_URL,
    "MessengerGraphQLThreadlistFetcher",
    SITE_URL,
    "MessengerGraphQLThreadlistFetcher",
  ]);
  expect(h.helper.runs()).toEqual([]);
  expect(h.helper.tabs()).toEqual([]);
});

test("the status line is set only when it changes", async () => {
  h = await start();
  await h.clock.advance(STATUS_MS, h.settle);
  expect(h.api.statuses).toEqual(["Connected through Chrome 154 · 3 conversations"]);
});
