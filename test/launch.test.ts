import { afterEach, expect, test } from "bun:test";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Harness, module, SESSION, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("a launch carries who, the thread, the last messages oldest first, and the pictures", async () => {
  h = await start({ pages: ["signed-in", "picture-thread"] });
  const launch = await module.launch?.("conversation", "1001", "", { again: false });
  const dir = join(h.folder, "threads", "1001");
  expect(launch?.name).toBe("Ada Lovelace");
  const prompt = launch?.prompt ?? "";
  expect(prompt).toContain("conversation with Ada Lovelace");
  expect(prompt).toContain("Thread: https://www.facebook.com/messages/e2ee/t/1001");
  expect(prompt).toContain("> Ada Lovelace (14:00): Here is what I see");
  expect(prompt).toContain(`saved under ${dir}/`);
  expect(prompt).toContain("3 of its 4 pictures are attached");
  expect(prompt.indexOf("Here is what I see")).toBeLessThan(prompt.indexOf("14:02"));
  expect(prompt).toContain("messenger_send");
  await stat(join(dir, "1.png"));
});

test("only png, jpeg, gif and webp go in as images; the rest stay on disk", async () => {
  h = await start({ pages: ["signed-in", "picture-thread"] });
  const launch = await module.launch?.("conversation", "1001", "", { again: false });
  expect(launch?.images?.map((i) => i.mediaType)).toEqual(["image/png", "image/gif", "image/png"]);
  expect(launch?.images?.[0]?.data).toBe(PNG);
  await stat(join(h.folder, "threads", "1001", "3.bmp"));
});

test("at most twenty pictures go in, the newest", async () => {
  h = await start();
  const messages = Array.from({ length: 25 }, (_, i) => ({
    from: "Ada Lovelace",
    at: `${i}`,
    text: `m${i}`,
    images: [{ src: `https://scontent.example/${i}.png`, dataUrl: `data:image/png;base64,${PNG}` }],
  }));
  h.helper.answer("thread", { messages });
  const launch = await module.launch?.("conversation", "1001", "", { again: false });
  expect(launch?.images).toHaveLength(20);
  // The last thirty messages were asked for, and 25 came back: all 25 saved, the newest 20 carried.
  expect((await stat(join(h.folder, "threads", "1001", "25.png"))).isFile()).toBe(true);
});

test("the thread read for a launch asks for the last 30 messages", async () => {
  h = await start({ pages: ["signed-in", "e2ee-thread"] });
  await module.launch?.("conversation", "1001", "", { again: false });
  expect(h.helper.runs("thread")[0]?.code).toContain('"max":30');
});

test("a group launch says so, and a conversation with no pictures says that too", async () => {
  h = await start({ pages: ["signed-in", "group-thread"] });
  const launch = await module.launch?.("conversation", "1002", "", { again: false });
  expect(launch?.prompt).toContain("Weekend crew (a group chat)");
  expect(launch?.prompt).toContain("> Grace Hopper (Tue 17:01): Who has the tent?");
  expect(launch?.prompt).toContain("No pictures could be read");
  expect(launch?.images).toEqual([]);
});

test("a conversation that is already a session asks before another one, and 'again' starts it", async () => {
  h = await start({ pages: ["signed-in", "e2ee-thread"] });
  const first = await module.launch?.("conversation", "1001", "", { again: false });
  expect(first?.prompt).not.toBe("");
  await module.launched?.("conversation", "1001", SESSION.id);

  const second = await module.launch?.("conversation", "1001", "", { again: false });
  expect(second?.prompt).toBe("");
  expect(second?.message).toContain("already a session");
  const readsBefore = h.helper.runs("thread").length;

  expect(
    (await module.launch?.("conversation", "1001", "again", { again: false }))?.prompt,
  ).not.toBe("");
  expect((await module.launch?.("conversation", "1001", "", { again: true }))?.prompt).not.toBe("");
  expect(h.helper.runs("thread").length).toBe(readsBefore + 2);
});

test("launched links the session; it gets a chip with the name, the link and Unlink", async () => {
  h = await start();
  await module.launched?.("conversation", "1001", SESSION.id);
  const [chip] = h.api.shown.at(-1)?.bySession[SESSION.id] ?? [];
  expect(chip).toMatchObject({
    key: "conv:1001",
    label: "Ada Lovelace",
    url: "https://www.facebook.com/messages/e2ee/t/1001",
    tone: "info",
  });
  expect(chip?.actions?.map((a) => a.label)).toEqual(["Open in Messenger", "Unlink"]);

  await module.action?.("conv:1001", "open");
  expect(h.helper.tabs().at(-1)).toMatchObject({
    active: true,
    url: "https://www.facebook.com/messages/",
  });
  // Then the tab is moved to the thread by code in the page, not by another tab.
  expect(h.helper.runs("open").at(-1)?.code).toContain("/messages/e2ee/t/1001");

  await module.action?.("conv:1001", chip?.actions?.[1]?.id ?? "");
  expect(h.api.shown.at(-1)?.bySession[SESSION.id]).toBeUndefined();
  expect(h.messenger.state.links).toEqual({});
});

test("a session that no longer exists draws no chip, but its link is kept", async () => {
  h = await start({ sessions: [] });
  await module.launched?.("conversation", "1001", "gone-1");
  expect(h.api.shown.at(-1)?.bySession).toEqual({});
  expect(h.messenger.state.links["1001"]).toEqual(["gone-1"]);
});

test("open reads a conversation into a card: messages oldest first, the pictures as files", async () => {
  h = await start({ pages: ["signed-in", "picture-thread"] });
  const item = await module.open?.("conversation", "1001");
  expect(item?.title).toBe("Ada Lovelace");
  expect(item?.url).toBe("https://www.facebook.com/messages/e2ee/t/1001");
  expect(item?.markdown).toContain("**Ada Lovelace** · 14:00\n\nHere is what I see");
  expect(item?.files).toHaveLength(5);
  expect(item?.files?.[0]).toMatchObject({
    name: "Picture 1",
    data: `data:image/png;base64,${PNG}`,
  });
  expect(item?.files?.[1]).toEqual({
    id: "2",
    name: "Picture 2",
    url: "https://scontent.example/too-big.png",
  });
});

test("open and launch refuse a conversation that is not on the board", async () => {
  h = await start();
  await expect(Promise.resolve(module.open?.("conversation", "nope"))).rejects.toThrow(
    "not on the board",
  );
  await expect(
    Promise.resolve(module.launch?.("conversation", "nope", "", { again: false })),
  ).rejects.toThrow("not on the board");
});

test("state survives a reload: threads, ignored, links and waiting replies", async () => {
  h = await start();
  await module.action?.("1002", "ignore");
  await module.launched?.("conversation", "1001", SESSION.id);
  await h.api.callTool("messenger_send", { id: "1003", text: "Talk soon" });
  const folder = h.folder;
  h.stop();

  // A new run of the plugin on the same folder, with a Helper that is not there yet.
  const again = await start({ folder, status: { state: "offline" } });
  expect(again.messenger.state.threads.map((t) => t.id)).toEqual(["1001", "1002", "1003"]);
  expect(again.messenger.state.readAt).toBeGreaterThan(0);
  expect(again.messenger.state.ignored).toEqual(["1002"]);
  expect(again.messenger.state.links).toEqual({ "1001": [SESSION.id] });
  expect(again.messenger.state.drafts).toMatchObject([
    { session: "fake-session", thread: "1003", name: "Charles Babbage", text: "Talk soon" },
  ]);
  // The chips come back without reading anything.
  expect(again.api.shown.at(-1)?.bySession[SESSION.id]).toHaveLength(1);
  expect(again.api.shown.at(-1)?.bySession["fake-session"]?.[0]?.label).toBe(
    "Reply to Charles Babbage",
  );
  expect(again.helper.runs()).toEqual([]);
  h = again;
});

test("a damaged state file starts empty instead of stopping the plugin", async () => {
  h = await start();
  const folder = h.folder;
  h.stop();
  await writeFile(join(folder, "state.json"), "{ not json");
  h = await start({ folder });
  expect(h.messenger.state.ignored).toEqual([]);
  expect(h.messenger.state.threads).toHaveLength(3);
  expect(JSON.parse(await readFile(join(folder, "state.json"), "utf8")).threads).toHaveLength(3);
});

test("a state file with odd values keeps what it can read", async () => {
  h = await start();
  const folder = h.folder;
  h.stop();
  await writeFile(
    join(folder, "state.json"),
    JSON.stringify({
      threads: [{ id: "5", name: "Kept", folder: "requests" }, null, { name: "no id" }],
      ignored: ["5", 3],
      links: { a: ["s"], b: "x" },
      drafts: [{ id: "d" }],
      readAt: "soon",
    }),
  );
  const again = await start({ folder, status: { state: "offline" } });
  expect(again.messenger.state).toEqual({
    threads: [
      {
        id: "5",
        e2ee: false,
        name: "Kept",
        snippet: "",
        at: "",
        unread: false,
        isGroup: false,
        folder: "requests",
      },
    ],
    readAt: 0,
    ignored: ["5"],
    links: { a: ["s"] },
    drafts: [],
  });
  h = again;
});
