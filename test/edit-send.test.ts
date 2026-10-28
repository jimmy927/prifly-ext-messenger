import { afterEach, expect, test } from "bun:test";
import { MAX_TEXT } from "../tools";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

test("on a prifly with confirm-edit the card holds only the text, and the edited text goes out by the API", async () => {
  h = await start({ editable: true });
  h.api.answerEdit("  Be there at 6  ");
  const out = await h.api.callTool("messenger_send", { id: "1002", text: "Be there at 5" });
  expect(h.api.confirms).toEqual([]);
  const card = h.api.edits[0]?.spec;
  expect(card?.content).toBe("Be there at 5");
  expect(card?.summary).toBe("Send this message to Weekend crew (group) on Messenger.");
  expect(card?.details).toContain("\n\nBe there at 5");
  const sends = h.helper.fetches("messaging.send");
  expect(sends).toHaveLength(1);
  expect(sends[0]?.form.get("body")).toBe("Be there at 6");
  expect(out).toBe(
    "Sent to Weekend crew (conversation 1002).\nRoute: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.\nThe reader edited the text before sending. What was sent:\nBe there at 6",
  );
});

test("the edited text goes out in the page for an encrypted chat", async () => {
  h = await start({ editable: true });
  h.messenger.state.e2ee = ["1001"];
  h.api.answerEdit("Changed it");
  const out = await h.api.callTool("messenger_send", { id: "1001", text: "On my way" });
  expect(out).toContain("The reader edited the text before sending. What was sent:\nChanged it");
  const [run] = h.helper.runs("send");
  expect(run?.code).toContain('"text":"Changed it"');
  expect(run?.code).not.toContain("On my way");
  expect(h.helper.fetches("messaging.send")).toEqual([]);
});

test("an unedited editable card answers exactly as a plain one", async () => {
  h = await start({ editable: true });
  const out = await h.api.callTool("messenger_send", { id: "1002", text: "Be there at 5" });
  expect(h.api.edits).toHaveLength(1);
  expect(out).toBe(
    "Sent to Weekend crew (conversation 1002).\nRoute: Facebook's internal API (/messaging/send/). Not end-to-end encrypted.\nBe there at 5",
  );
  expect(h.helper.fetches("messaging.send")[0]?.form.get("body")).toBe("Be there at 5");
});

test("a cancelled editable card sends nothing", async () => {
  h = await start({ editable: true });
  h.api.answerEdit(null);
  expect(await h.api.callTool("messenger_send", { id: "1002", text: "Hi" })).toBe(
    "Not done: you cancelled. Nothing was sent.",
  );
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
});

test("an emptied or too long edit is refused and nothing is sent", async () => {
  h = await start({ editable: true });
  h.api.answerEdit("  \n ");
  const emptied = await h.api.callTool("messenger_send", { id: "1002", text: "Hi" });
  expect(emptied).toStartWith("Not done:");
  expect(emptied).toContain("emptied");
  h.api.answerEdit("x".repeat(MAX_TEXT + 1));
  expect(await h.api.callTool("messenger_send", { id: "1002", text: "Hi" })).toStartWith(
    "Not done:",
  );
  expect(h.helper.fetches("messaging.send")).toEqual([]);
  expect(h.helper.runs("send")).toEqual([]);
});

test("a prifly without confirm-edit falls back to the plain card", async () => {
  h = await start();
  expect(h.api.api.features).not.toContain("confirm-edit");
  await h.api.callTool("messenger_send", { id: "1002", text: "Hi" });
  expect(h.api.edits).toEqual([]);
  expect(h.api.confirms).toHaveLength(1);
});
