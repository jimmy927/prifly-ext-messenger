import { afterEach, expect, test } from "bun:test";
import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import { type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

async function choices(query = ""): Promise<LaunchChoice[] | LaunchBoard> {
  const answer = await module.choices?.("conversation", query);
  if (answer === undefined) throw new Error("no choices");
  return answer;
}

async function board(query = ""): Promise<LaunchBoard> {
  const answer = await choices(query);
  if (Array.isArray(answer))
    throw new Error(`a setup row, not a board: ${answer.map((a) => a.title).join()}`);
  return answer;
}

async function setupRow(): Promise<LaunchChoice> {
  const answer = await choices();
  if (!Array.isArray(answer)) throw new Error("a board, not a setup row");
  expect(answer).toHaveLength(1);
  const [row] = answer;
  if (row === undefined) throw new Error("no row");
  return row;
}

const HELPER_TITLE = "Set up the prifly Helper";

test("without api.helper there is one row that sends the reader to Settings → Browser Helper", async () => {
  h = await start({ noHelper: true });
  const row = await setupRow();
  expect(row.title).toBe(HELPER_TITLE);
  expect(row.detail).toContain("Settings → Browser Helper");
  expect(h.api.flags.get("conversation")).toEqual({ tone: "warning", hint: HELPER_TITLE });
  expect(h.helper.calls).toEqual([]);
});

test.each(["not-installed", "needs-pairing", "offline"] as const)(
  "a Helper that is %s gets the same setup row",
  async (state) => {
    h = await start({ status: { state } });
    expect((await setupRow()).title).toBe(HELPER_TITLE);
    expect(h.api.flags.get("conversation")).toMatchObject({ tone: "warning", hint: HELPER_TITLE });
    // Nothing is asked of a browser that is not there.
    expect(h.helper.runs()).toEqual([]);
  },
);

test("user scripts off is its own row", async () => {
  h = await start({ status: { userScripts: false } });
  const row = await setupRow();
  expect(row.title).toBe("Switch on user scripts for the prifly Helper");
  expect(h.api.flags.get("conversation")?.hint).toBe(row.title);
  expect(h.helper.runs()).toEqual([]);
});

test("signed out: picking the row opens the tab in front, and the flag clears once signed in", async () => {
  h = await start({ pages: ["signed-out"] });
  const row = await setupRow();
  expect(row.title).toBe("Sign in to Messenger in your browser");
  expect(h.api.flags.get("conversation")?.hint).toBe(row.title);

  const launched = await module.launch?.("conversation", row.key, "", { again: false });
  expect(launched?.prompt).toBe("");
  const opened = h.helper.tabs().at(-1);
  expect(opened?.active).toBe(true);
  expect(opened?.url).toStartWith("https://www.facebook.com/messages/");

  // The reader signed in; the next probe sees it (the chooser reads again when its cache is cold).
  h.helper.answer("probe", { version: "2026-10-a", state: "signed-in", user: "", lang: "en" });
  h.helper.answer("threads", { version: "2026-10-a", threads: [{ id: "1", name: "Ada" }] });
  await h.clock.advance(3 * 60_000, h.settle);
  expect(Array.isArray(await choices())).toBe(false);
  expect(h.api.flags.get("conversation")).toBeNull();
});

test("a checkpoint and a PIN each get a row that only brings the tab forward", async () => {
  h = await start({ pages: ["checkpoint"] });
  const checkpoint = await setupRow();
  expect(checkpoint.title).toBe("Messenger wants you to confirm it is you");
  await module.launch?.("conversation", checkpoint.key, "", { again: false });
  expect(h.helper.tabs().at(-1)?.active).toBe(true);
  await h.cleanup();

  h = await start({ pages: ["signed-out"] });
  h.helper.answer("probe", { version: "2026-10-a", state: "pin-needed", user: "", lang: "en" });
  await h.clock.advance(3 * 60_000, h.settle);
  const pin = await setupRow();
  expect(pin.title).toBe("Enter your Messenger PIN in the browser");
  await module.launch?.("conversation", pin.key, "", { again: false });
  expect(h.helper.tabs().at(-1)?.active).toBe(true);
  // Nothing is typed into the tab: only the probe ran, never the draft code.
  expect(h.helper.runs("draft")).toEqual([]);
});

test("when ready the board has Unread and Recent columns, and no requests by default", async () => {
  h = await start();
  const shown = await board();
  expect(shown.columns).toEqual([
    { id: "unread", name: "Unread" },
    { id: "recent", name: "Recent" },
  ]);
  expect(shown.items.map((i) => [i.key, i.group])).toEqual([
    ["1001", "unread"],
    ["1002", "recent"],
    ["1003", "recent"],
  ]);
  expect(h.api.flags.get("conversation")).toBeNull();
  expect(h.helper.runs("threads")).toHaveLength(1);
});

test("a card carries the name, the last line and time, the person, the tone, the link and its menu", async () => {
  h = await start();
  const [ada, crew] = (await board()).items;
  expect(ada).toEqual({
    key: "1001",
    title: "Ada Lovelace",
    group: "unread",
    detail: "Can you look at the booking page? · 14:02",
    people: ["Ada Lovelace"],
    tone: "info",
    url: "https://www.facebook.com/messages/e2ee/t/1001",
    actions: [
      { id: "open", label: "Open in Messenger" },
      { id: "ignore", label: "Never start a session from this" },
    ],
  });
  expect(crew?.tone).toBe("muted");
  expect(crew?.url).toBe("https://www.facebook.com/messages/t/1002");
});

test("message requests have their column and cards only with readRequests on", async () => {
  h = await start({ settings: { pollMinutes: 5, readRequests: true } });
  const shown = await board();
  expect(shown.columns.map((c) => c.id)).toEqual(["unread", "recent", "requests"]);
  expect(shown.items.find((i) => i.key === "2001")).toMatchObject({
    group: "requests",
    title: "Unknown Sender",
  });
  expect(h.helper.runs("threads")).toHaveLength(2);
});

test("the board narrows to the words typed, in the name or the last message", async () => {
  h = await start();
  expect((await board("BOOKING")).items.map((i) => i.key)).toEqual(["1001"]);
  expect((await board("babbage thanks")).items.map((i) => i.key)).toEqual(["1003"]);
  expect((await board("nobody")).items).toEqual([]);
  expect((await board("nobody")).columns).toHaveLength(2);
});

test("ignoring takes a conversation off the board, and the toggle shows and restores it", async () => {
  h = await start();
  expect(await module.action?.("1002", "ignore")).toContain("off the board");
  let shown = await board();
  expect(shown.items.map((i) => i.key)).toEqual(["1001", "1003"]);
  expect(shown.actions?.map((a) => a.title)).toEqual([
    "Read again now",
    "Show ignored conversations (1)",
  ]);

  const toggle = shown.actions?.[1];
  await module.launch?.("conversation", toggle?.key ?? "", "", { again: false });
  shown = await board();
  expect(shown.items.map((i) => [i.key, i.actions?.[1]?.label])).toEqual([
    ["1002", "Show on the board again"],
  ]);
  expect(shown.actions?.[1]?.title).toBe("Back to the board");

  expect(await module.action?.("1002", "unignore")).toContain("back on the board");
  await module.launch?.("conversation", toggle?.key ?? "", "", { again: false });
  expect((await board()).items).toHaveLength(3);
});

test("a conversation that became a session is marked started and asks before another", async () => {
  h = await start();
  await module.launched?.("conversation", "1001", "sess-1111");
  const ada = (await board()).items[0];
  expect(ada?.started).toBe(true);
  expect(ada?.input?.placeholder).toBe("again");
  expect((await board()).items[1]?.started).toBeUndefined();
});

test("Read again now reads once more even when the cache is young", async () => {
  h = await start();
  const refresh = (await board()).actions?.[0];
  expect(h.helper.runs("probe")).toHaveLength(1);
  const done = await module.launch?.("conversation", refresh?.key ?? "", "", { again: false });
  expect(done).toMatchObject({ prompt: "", message: "Read 3 conversations." });
  expect(h.helper.runs("probe")).toHaveLength(2);
});

test("one odd value in the Helper's answer does not blank the board", async () => {
  h = await start();
  h.helper.answer("threads", { threads: [null, { id: "9", name: "Kept" }, { id: "" }, 7] });
  await module.launch?.("conversation", "view:refresh", "", { again: false });
  expect((await board()).items.map((i) => i.title)).toEqual(["Kept"]);
});

test("a threads answer that cannot be read keeps the old board and says why on retry", async () => {
  h = await start();
  h.helper.answer("threads", "<html>login</html>");
  await module.launch?.("conversation", "view:refresh", "", { again: false });
  expect((await board()).items).toHaveLength(3);
  expect(h.messenger.lastError).toContain("cannot read");
});

test("a Swedish Messenger shows its names and words on the board and in a launch", async () => {
  h = await start({ pages: ["swedish"] });
  const shown = await board();
  expect(shown.items.map((i) => [i.title, i.group, i.detail])).toEqual([
    ["Åsa Ödman", "unread", "Kan du titta på bokningssidan? · 14:02"],
    ["Helgkompisar", "recent", "Du: vi ses klockan fem · tis"],
  ]);
  const launch = await module.launch?.("conversation", "3001", "", { again: false });
  expect(launch?.prompt).toContain("> Åsa Ödman (idag 14:02): Kan du titta på bokningssidan?");
  expect(launch?.prompt).toContain("> You (idag 14:03): Ja, strax");
});
