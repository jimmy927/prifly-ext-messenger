/** The page code that sends in an end-to-end encrypted chat, and the one that reads the tokens. */

import { expect, test } from "bun:test";
import { sendCode, tokensCode } from "../page";
import { parseSend, parseTokens } from "../results";
import { html, pageEnv, runCode } from "./page-env";

const T = "https://www.facebook.com/messages/e2ee/t/1001/";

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
  // Every button records its click; the page's send empties the box, as Messenger's does.
  const clicked: string[] = [];
  const sent: string[] = [];
  for (const button of Array.from(window.document.querySelectorAll('[role="button"]'))) {
    button.addEventListener("click", () => {
      clicked.push(button.getAttribute("aria-label") ?? "");
      sent.push(box.textContent ?? "");
      box.textContent = "";
    });
  }
  return { done, keys, box, clicked, sent };
}

test("send fills the composer, then clicks the thread's send button once", async () => {
  const window = pageEnv(html("thread-en"), T);
  const { done, keys, box, clicked, sent } = fakeExec(window);
  const result = await runCode(sendCode("On my way", "1001", true, 50, 2), window);
  expect(parseSend(result)).toEqual({ filled: true, sent: true, reason: "" });
  expect(done).toEqual(["insertText"]);
  expect(clicked).toEqual(["Press Enter to send"]);
  expect(sent).toEqual(["On my way"]);
  expect(keys).toEqual([]);
  expect(box.textContent).toBe("");
});

test("send puts a line break between lines, and finds the Swedish send button by its whole name", async () => {
  const window = pageEnv(html("thread-sv"), T, "sv");
  const { done, clicked, sent } = fakeExec(window);
  const result = parseSend(await runCode(sendCode("Hej\nvi ses", "1001", true, 50, 2), window));
  expect(result?.sent).toBe(true);
  expect(done).toEqual(["insertText", "insertLineBreak", "insertText"]);
  expect(clicked).toEqual(["Skicka"]);
  expect(sent).toEqual(["Hej\nvi ses"]);
});

test("with no send button the box gets Enter, and a box that stays full is not sent", async () => {
  const body = `<div role="main"><div role="row"></div><div role="textbox" contenteditable="true"></div></div>`;
  const window = pageEnv(body, T);
  const { keys } = fakeExec(window);
  const result = parseSend(await runCode(sendCode("hi", "1001", true, 50, 2), window));
  expect(keys).toEqual(["keydown", "keyup"]);
  expect(result).toEqual({ filled: true, sent: false, reason: "not-sent" });
});

test("send types nothing into a box that already holds the reader's own words", async () => {
  const window = pageEnv(html("thread-en"), T);
  const { done, clicked, box } = fakeExec(window);
  box.textContent = "half a thought";
  const result = await runCode(sendCode("On my way", "1001", true, 50, 2), window);
  expect(parseSend(result)).toEqual({ filled: false, sent: false, reason: "box-not-empty" });
  expect(done).toEqual([]);
  expect(clicked).toEqual([]);
});

test("send says not filled when there is no composer or the text did not land, and submits nothing", async () => {
  expect(
    await runCode(sendCode("hi", "1001", true, 1, 2), pageEnv("<p>nothing</p>", T)),
  ).toMatchObject({ filled: false, sent: false, reason: "no-composer" });
  const window = pageEnv(html("thread-en"), T);
  const { clicked } = fakeExec(window);
  (window.document as unknown as { execCommand: () => boolean }).execCommand = () => true;
  expect(await runCode(sendCode("hi", "1001", true, 50, 2), window)).toMatchObject({
    filled: false,
    sent: false,
    reason: "not-in-box",
  });
  expect(clicked).toEqual([]);
});

test("tokens are read from the page's modules, else its inline JSON; doc ids by query name", async () => {
  const window = pageEnv(
    '<script type="application/json">{"x":["LSD",[],{"token":"inline-lsd"}],"USER_ID":"42"}</script>',
    T,
  );
  const modules: Record<string, unknown> = {
    DTSGInitialData: { token: "dtsg" },
    MessengerGraphQLThreadlistFetcher_facebookRelayOperation: "123456789",
    MessengerGraphQLThreadFetcher$Parameters: { params: { id: "987654321" } },
  };
  (window as unknown as { require: (name: string) => unknown }).require = (name) => {
    if (!(name in modules)) throw new Error(`Requiring unknown module "${name}"`);
    return modules[name];
  };
  const tokens = parseTokens(await runCode(tokensCode(), window));
  expect(tokens).toEqual({
    fbDtsg: "dtsg",
    lsd: "inline-lsd",
    userId: "42",
    docIds: {
      MessengerGraphQLThreadlistFetcher: "123456789",
      MessengerGraphQLThreadFetcher: "987654321",
    },
  });
  expect(parseTokens(await runCode(tokensCode(), pageEnv("<p>signed out</p>", T)))).toBeNull();
  expect(parseTokens({ fb_dtsg: "a", lsd: "b", userId: "0" })).toBeNull();
});
