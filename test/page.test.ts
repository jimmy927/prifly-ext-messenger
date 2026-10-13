import { expect, test } from "bun:test";
import { draftCode, PAGE_VERSION, probeCode, reprobeCode, threadCode, threadsCode } from "../page";
import { parseDraft, parseProbe, parseThread, parseThreads } from "../results";
import { html, pageEnv, runCode } from "./page-env";

const NO_PAUSE = { min: 0, max: 0 };
const T = "https://www.facebook.com/messages/e2ee/t/1001/";

async function probe(body: string, url?: string) {
  return await runCode(probeCode(), pageEnv(body, url));
}

test("probe tells the four states apart and stamps the version", async () => {
  expect(await probe(html("rail-en"))).toEqual({
    version: PAGE_VERSION,
    state: "signed-in",
    user: "",
    lang: "en",
    evidence: {
      url: "/messages/",
      pinInputs: 0,
      visiblePinInDialog: false,
      labelMatched: "",
      dialogs: 0,
    },
  });
  expect(await probe(html("signed-out"))).toMatchObject({ state: "signed-out" });
  expect(await probe("<p>nothing</p>", "https://www.facebook.com/checkpoint/1501/")).toMatchObject({
    state: "checkpoint",
  });
  expect(await probe(html("pin"))).toMatchObject({ state: "pin-needed" });
});

const LEFTOVER = `<input type="password" id="old" style="display:none" />`;

test("a hidden leftover PIN input is not a PIN prompt", async () => {
  const body = `${html("rail-en")}<div role="dialog"><div>Enter your PIN to restore chat history</div>${LEFTOVER}</div>`;
  expect(await probe(body)).toMatchObject({
    state: "signed-in",
    evidence: {
      pinInputs: 1,
      visiblePinInDialog: false,
      labelMatched: "enter your pin",
      dialogs: 1,
    },
  });
  for (const hide of ['aria-hidden="true"', "hidden"]) {
    const wrapped = `${html("rail-en")}<div role="dialog" ${hide}><div>Restore chat history</div><input type="password" /></div>`;
    expect(await probe(wrapped)).toMatchObject({ state: "signed-in" });
  }
  // A field with no box is hidden too.
  const window = pageEnv(html("pin"));
  const input = window.document.querySelector("input");
  if (input === null) throw new Error("no input");
  input.getBoundingClientRect = () => new window.DOMRect(0, 0, 0, 0);
  expect(await runCode(probeCode(), window)).toMatchObject({
    state: "unknown",
    evidence: { visiblePinInDialog: false },
  });
});

test("a PIN label only in the page text is not a PIN prompt", async () => {
  const body = `${html("rail-en")}<p>Enter your PIN to restore chat history</p><input type="password" />`;
  expect(await probe(body)).toMatchObject({
    state: "signed-in",
    evidence: { pinInputs: 1, visiblePinInDialog: false, labelMatched: "enter your pin" },
  });
});

test("a visible PIN field in a dialog that asks for the PIN is a PIN prompt, with its evidence", async () => {
  expect(await probe(html("pin"))).toEqual({
    version: PAGE_VERSION,
    state: "pin-needed",
    user: "",
    lang: "en",
    evidence: {
      url: "/messages/",
      pinInputs: 1,
      visiblePinInDialog: true,
      labelMatched: "enter your pin",
      dialogs: 1,
    },
  });
  // A dialog about something else around a password field is not.
  const other = `${html("rail-en")}<div role="dialog">Change your password<input type="password" /></div>`;
  expect(await probe(other)).toMatchObject({ state: "signed-in" });
});

test("the reprobe starts one reload and, on the page that arrives, probes", async () => {
  const window = pageEnv(html("pin"));
  let reloads = 0;
  Object.defineProperty(window.location, "reload", { value: () => void reloads++ });
  expect(await runCode(reprobeCode(), window)).toMatchObject({ navigated: "reload" });
  expect(reloads).toBe(1);
  // The same window stands in for the page after the load: the flag survives in sessionStorage.
  expect(await runCode(reprobeCode(), window)).toMatchObject({ state: "pin-needed" });
  expect(reloads).toBe(1);
  expect(await runCode(reprobeCode(), window)).toMatchObject({ navigated: "reload" });
});

test("probe does not call a page it does not know signed in", async () => {
  const result = await probe("<p>loading</p>");
  expect(result).toMatchObject({ state: "unknown" });
  expect(parseProbe(result)).toBeNull();
});

test("probe reads the language and, when the page says it, who is signed in", async () => {
  const body = `<div role="banner"><a role="link" aria-label="Test Reader" href="/me"></a></div>${html("rail-sv")}`;
  expect(await runCode(probeCode(), pageEnv(body, undefined, "sv"))).toMatchObject({
    state: "signed-in",
    user: "Test Reader",
    lang: "sv",
  });
});

test("threads parse the English rail: names, snippets, times, unread, groups, e2ee links", async () => {
  const result = await runCode(threadsCode(30), pageEnv(html("rail-en")));
  const rows = parseThreads(result, "inbox");
  expect(rows).toEqual([
    {
      id: "1001",
      e2ee: true,
      name: "Ada Lovelace",
      snippet: "Can you look at the booking page?",
      at: "14:02",
      unread: true,
      isGroup: false,
      folder: "inbox",
    },
    {
      id: "1002",
      e2ee: false,
      name: "Weekend crew",
      snippet: "Grace: see you at 5",
      at: "Tue",
      unread: false,
      isGroup: true,
      folder: "inbox",
    },
    // "Mark as unread" is a menu word, not an unread conversation.
    {
      id: "1003",
      e2ee: true,
      name: "Charles Babbage",
      snippet: "Thanks!",
      at: "Mon",
      unread: false,
      isGroup: false,
      folder: "inbox",
    },
    {
      id: "1004",
      e2ee: false,
      name: "Grace Hopper",
      snippet: "Sent a photo",
      at: "Sun",
      unread: true,
      isGroup: false,
      folder: "inbox",
    },
  ]);
  expect(result).toMatchObject({ version: PAGE_VERSION });
});

test("threads parse the Swedish rail with the same table", async () => {
  const rows = parseThreads(
    await runCode(threadsCode(30), pageEnv(html("rail-sv"), undefined, "sv")),
    "inbox",
  );
  expect(rows?.map((row) => [row.id, row.name, row.unread, row.isGroup, row.e2ee])).toEqual([
    ["3001", "Åsa Ödman", true, false, true],
    ["3002", "Helgkompisar", false, true, true],
  ]);
  expect(rows?.[0]?.snippet).toBe("Kan du titta på bokningssidan?");
});

test("threads stop at the limit and carry the folder they were asked for", async () => {
  const result = await runCode(
    threadsCode(2, "requests"),
    pageEnv(html("rail-en"), "https://www.facebook.com/messages/requests/"),
  );
  const rows = parseThreads(result, "requests");
  expect(rows?.map((row) => row.id)).toEqual(["1001", "1002"]);
  expect(
    (result as { threads: { folder: string }[] }).threads.every((t) => t.folder === "requests"),
  ).toBe(true);
});

test("a thread's messages come back oldest first with sender, side, time and pictures", async () => {
  const result = await runCode(
    threadCode(60, "1001", true, NO_PAUSE),
    pageEnv(html("thread-en"), T),
  );
  const read = parseThread(result);
  expect(read?.name).toBe("Ada Lovelace");
  expect(read?.messages).toEqual([
    {
      from: "Ada Lovelace",
      mine: false,
      at: "2026-10-11T14:02:00Z",
      text: "Can you look at the booking page?",
      images: [],
    },
    { from: "You", mine: true, at: "2026-10-11T14:03:00Z", text: "Sure, one minute", images: [] },
    // The avatar (32 px) is not a picture of the message.
    {
      from: "Ada Lovelace",
      mine: false,
      at: "Today",
      text: "Here is the error",
      images: [{ src: "https://scontent.example/shot.png" }],
    },
  ]);
});

test("a Swedish thread reads as one with the 'Du skickade' side marker", async () => {
  const read = parseThread(
    await runCode(threadCode(60, "1001", true, NO_PAUSE), pageEnv(html("thread-sv"), T, "sv")),
  );
  expect(read?.messages.map((m) => [m.from, m.mine, m.text])).toEqual([
    ["Åsa Ödman", false, "Kan du titta på bokningssidan?"],
    ["You", true, "Ja, strax"],
  ]);
});

test("the pause between scrolls is a person's by default and the code is a plain async function", () => {
  const code = threadCode(60, "1001", true);
  expect(code).toContain('"pauseMin":600');
  expect(code).toContain('"pauseMax":1400');
  expect(code.startsWith(`/* messenger:thread ${PAGE_VERSION} */`)).toBe(true);
  expect(code).toContain("(async () => {");
});

function row(n: number): string {
  return `<div role="row"><h4>Ada Lovelace</h4><div dir="auto">message ${n}</div><time datetime="t${n}">${n}</time></div>`;
}

test("a thread is scrolled back until max messages, and not past what exists", async () => {
  const window = pageEnv(
    `<div role="main"><h1>Ada</h1><div role="grid">${row(9)}${row(10)}</div></div>`,
    T,
  );
  const grid = window.document.querySelector('[role="grid"]');
  if (grid === null) throw new Error("no grid");
  let first = 9;
  let scrolls = 0;
  // Setting scrollTop to 0 loads two older messages above, the way the page does.
  Object.defineProperty(grid, "scrollTop", {
    get: () => 0,
    set: () => {
      scrolls++;
      first = Math.max(1, first - 2);
      grid.innerHTML = Array.from({ length: 11 - first }, (_, i) => row(first + i)).join("");
    },
  });
  const wanted = parseThread(await runCode(threadCode(5, "1001", true, NO_PAUSE), window));
  expect(wanted?.messages.map((m) => m.text)).toEqual([
    "message 6",
    "message 7",
    "message 8",
    "message 9",
    "message 10",
  ]);
  expect(scrolls).toBe(2);

  const all = parseThread(await runCode(threadCode(100, "1001", true, NO_PAUSE), window));
  expect(all?.messages).toHaveLength(10);
  expect(all?.messages[0]?.text).toBe("message 1");
});

type FetchFake = (src: string) => Promise<{ blob: () => Promise<Blob> }>;

test("pictures become data URLs in the page: at most 8, newest first, the src kept when it fails", async () => {
  const images = Array.from(
    { length: 10 },
    (_, i) => `<img src="https://scontent.example/p${i}.png" width="300" />`,
  ).join("");
  const window = pageEnv(
    `<div role="main"><h1>Ada</h1><div role="grid"><div role="row"><div dir="auto">ten pictures</div>${images}</div></div></div>`,
    T,
  );
  const asked: string[] = [];
  const fetchFake: FetchFake = async (src) => {
    asked.push(src);
    if (src.endsWith("p8.png")) throw new Error("blocked");
    if (src.endsWith("p7.png"))
      return {
        blob: async () =>
          new window.Blob([new Uint8Array(4_000_001)], { type: "image/png" }) as unknown as Blob,
      };
    return { blob: async () => new window.Blob(["png"], { type: "image/png" }) as unknown as Blob };
  };
  (window as unknown as { fetch: FetchFake }).fetch = fetchFake;
  const read = parseThread(await runCode(threadCode(10, "1001", true, NO_PAUSE), window));
  const pictures = read?.messages[0]?.images ?? [];
  expect(pictures).toHaveLength(10);
  expect(asked).toHaveLength(8);
  expect(asked[0]).toContain("p9.png");
  expect(pictures[9]?.dataUrl).toStartWith("data:image/png;base64,");
  // A failed fetch and one over 4 MB keep only the src; the two oldest were never asked for.
  expect(pictures[8]?.dataUrl).toBeUndefined();
  expect(pictures[7]?.dataUrl).toBeUndefined();
  expect(pictures[7]?.src).toBe("https://scontent.example/p7.png");
  expect(pictures[0]?.dataUrl).toBeUndefined();
  expect(pictures[1]?.dataUrl).toBeUndefined();
  expect(pictures[2]?.dataUrl).toStartWith("data:image/png");
});

function fakeExec(window: ReturnType<typeof pageEnv>) {
  const done: string[] = [];
  const keys: string[] = [];
  const box = window.document.querySelector('[role="textbox"]');
  if (box === null) throw new Error("no composer");
  for (const type of ["keydown", "keypress", "keyup"])
    box.addEventListener(type, () => keys.push(type));
  (
    window.document as unknown as { execCommand: (c: string, u?: boolean, v?: string) => boolean }
  ).execCommand = (command, _ui, value) => {
    done.push(command);
    if (command === "insertText") box.textContent = (box.textContent ?? "") + (value ?? "");
    if (command === "insertLineBreak") box.textContent = `${box.textContent ?? ""}\n`;
    return true;
  };
  return { done, keys, box };
}

test("draft fills the composer, focuses it, and never presses Enter", async () => {
  const window = pageEnv(html("thread-en"), T);
  const { done, keys, box } = fakeExec(window);
  const result = await runCode(draftCode("On my way", "1001", true), window);
  expect(parseDraft(result)).toEqual({ filled: true, reason: "" });
  expect(box.textContent).toBe("On my way");
  expect(done).toEqual(["insertText"]);
  expect(keys).toEqual([]);
  expect(window.document.activeElement === box).toBe(true);
});

test("draft puts a line break between lines instead of a key press", async () => {
  const window = pageEnv(html("thread-sv"), T, "sv");
  const { done, keys } = fakeExec(window);
  expect(parseDraft(await runCode(draftCode("Hej\nvi ses", "1001", true), window))?.filled).toBe(
    true,
  );
  expect(done).toEqual(["insertText", "insertLineBreak", "insertText"]);
  expect(keys).toEqual([]);
});

test("draft says not filled when there is no composer or the text did not land", async () => {
  expect(
    await runCode(draftCode("hi", "1001", true, 1), pageEnv("<p>nothing</p>", T)),
  ).toMatchObject({
    filled: false,
    reason: "no-composer",
  });
  const window = pageEnv(html("thread-en"), T);
  (window.document as unknown as { execCommand: () => boolean }).execCommand = () => true;
  expect(await runCode(draftCode("hi", "1001", true), window)).toMatchObject({
    filled: false,
    reason: "not-in-box",
  });
});

test("odd values in a result are repaired or dropped, never blank the list", () => {
  const rows = parseThreads(
    {
      threads: [
        null,
        5,
        { id: "" },
        { id: 7, name: 3 },
        { id: "7" },
        { id: "8", name: "Ok", unread: "yes" },
      ],
    },
    "inbox",
  );
  expect(rows?.map((r) => [r.id, r.name, r.unread])).toEqual([
    ["7", "3", false],
    ["8", "Ok", false],
  ]);
  expect(parseThreads({ nope: 1 }, "inbox")).toBeNull();
  expect(
    parseThread({ messages: [{ text: "hi", images: [null, { src: "" }, { src: "a" }] }, "x"] })
      ?.messages,
  ).toEqual([{ from: "Unknown", mine: false, at: "", text: "hi", images: [{ src: "a" }] }]);
});

type Spied = ReturnType<typeof pageEnv> & { assigned: string[] };

/** A page at `url` whose full loads are recorded instead of happening. */
function spied(body: string, url: string): Spied {
  const window = pageEnv(body, url) as Spied;
  window.assigned = [];
  (window.location as unknown as { assign: (to: string) => void }).assign = (to) => {
    window.assigned.push(to);
  };
  return window;
}

/** Clicking the rail link is a single-page navigation: the address changes and the thread appears. */
function spaClick(window: Spied) {
  const link = window.document.querySelector('a[href="/messages/e2ee/t/1001/"]');
  if (link === null) throw new Error("no rail link");
  link.addEventListener("click", () => {
    window.history.pushState({}, "", "/messages/e2ee/t/1001/");
    window.document.body.innerHTML = html("thread-en");
  });
}

test("a thread read from another page clicks the rail's link: no reload, no new tab", async () => {
  const window = spied(html("rail-en"), "https://www.facebook.com/messages/");
  spaClick(window);
  const read = parseThread(await runCode(threadCode(60, "1001", true, NO_PAUSE), window));
  expect(read?.messages.map((m) => m.text)).toEqual([
    "Can you look at the booking page?",
    "Sure, one minute",
    "Here is the error",
  ]);
  expect(window.assigned).toEqual([]);
});

test("with no rail link the code starts a full load and answers reload at once", async () => {
  const window = spied("<p>start page</p>", "https://www.facebook.com/messages/");
  const result = await runCode(threadCode(60, "1001", true, NO_PAUSE), window);
  expect(result).toEqual({ version: PAGE_VERSION, navigated: "reload" });
  expect(window.assigned).toEqual(["https://www.facebook.com/messages/e2ee/t/1001"]);
});

test("already on the thread: nothing is clicked or loaded", async () => {
  const window = spied(html("thread-en"), T);
  const read = parseThread(await runCode(threadCode(60, "1001", true, NO_PAUSE), window));
  expect(read?.messages).toHaveLength(3);
  expect(window.assigned).toEqual([]);
});

test("a draft from another page goes to the thread first, then fills", async () => {
  const window = spied(html("rail-en"), "https://www.facebook.com/messages/");
  spaClick(window);
  const { done, box: _ } = (() => {
    // The composer appears with the thread; record what is inserted into it.
    const done: string[] = [];
    (
      window.document as unknown as { execCommand: (c: string, u?: boolean, v?: string) => boolean }
    ).execCommand = (c, _u, v) => {
      done.push(c);
      const composer = window.document.querySelector('[role="textbox"]');
      if (composer !== null && c === "insertText") composer.textContent = v ?? "";
      return true;
    };
    return { done, box: null };
  })();
  const result = await runCode(draftCode("On my way", "1001", true), window);
  expect(parseDraft(result)).toEqual({ filled: true, reason: "" });
  expect(done).toEqual(["insertText"]);
  expect(window.assigned).toEqual([]);
});

test("a draft never types into another conversation's box: it leaves for the right thread", async () => {
  const body = '<div role="main"><div role="textbox" contenteditable="true"></div></div>';
  const window = spied(body, "https://www.facebook.com/messages/e2ee/t/9999/");
  const typed: string[] = [];
  (window.document as unknown as { execCommand: (c: string) => boolean }).execCommand = (c) => {
    typed.push(c);
    return true;
  };
  const result = await runCode(draftCode("secret", "1001", true), window);
  expect(result).toEqual({ version: PAGE_VERSION, navigated: "reload" });
  expect(typed).toEqual([]);
  expect(window.assigned).toEqual(["https://www.facebook.com/messages/e2ee/t/1001"]);
});

test("the inbox read from the requests page clicks back to the list", async () => {
  const body = `<a href="/messages/">Chats</a>${html("rail-en")}`;
  const window = spied(body, "https://www.facebook.com/messages/requests/");
  window.document.querySelector('a[href="/messages/"]')?.addEventListener("click", () => {
    window.history.pushState({}, "", "/messages/");
  });
  const rows = parseThreads(await runCode(threadsCode(30), window), "inbox");
  expect(rows).toHaveLength(4);
  expect(window.assigned).toEqual([]);
});
