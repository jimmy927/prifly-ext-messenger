import { expect, test } from "bun:test";
import {
  parseBody,
  parseFullPicture,
  parseSent,
  parseThreadHistory,
  parseThreadList,
} from "../graph";
import { classify, jazoest, offlineId } from "../web";
import { GROUP_THREAD, LIST, ME, NO_THREAD, PHOTO_THREAD, photoRedirect } from "./fake-graph";

test("an answer's guard is taken off, and only the first of several objects is read", () => {
  expect(parseBody('for (;;);{"a":1}')).toEqual({ a: 1 });
  expect(parseBody('{"a":1}\r\n{"successful_results":1}')).toEqual({ a: 1 });
  expect(parseBody("<html>")).toBeNull();
});

test("the list keeps good nodes, names chats after the others in them, and drops odd ones", () => {
  const list = parseThreadList(JSON.stringify(LIST), ME);
  expect(list?.rows.map((r) => [r.id, r.name, r.isGroup, r.unread, r.snippet, r.at])).toEqual([
    ["1002", "Weekend crew", true, false, "see you at 5", "2025-10-10T12:40:00.000Z"],
    ["1003", "Charles Babbage", false, false, "Thanks!", "2025-10-09T08:53:20.000Z"],
    ["1005", "Alan Turing, Joan Clarke", true, true, "old news", "2025-06-15T15:06:40.000Z"],
  ]);
  // Everyone the list named, for the thread reads, whose answers carry ids only.
  expect(list?.people).toMatchObject({ "1004": "Grace Hopper", "1006": "Alan Turing" });
  // Batched as `o0`, the same.
  expect(parseThreadList(JSON.stringify({ o0: LIST }), ME)?.rows).toHaveLength(3);
  expect(parseThreadList('{"data":{}}', ME)).toBeNull();
});

test("a thread's senders are named from the list's people; the reader's own are 'You'", () => {
  const read = parseThreadHistory(JSON.stringify(GROUP_THREAD), ME, { "1004": "Grace Hopper" });
  if (read === null || read === "missing") throw new Error("not read");
  expect(read.messages.map((m) => [m.from, m.mine, m.text])).toEqual([
    ["Grace Hopper", false, "see you at 5"],
    ["You", true, "On my way"],
  ]);
  // Without names the sender falls back to the conversation's name, never to an id.
  const bare = parseThreadHistory(JSON.stringify(GROUP_THREAD), ME);
  if (bare === null || bare === "missing") throw new Error("not read");
  expect(bare.messages[0]?.from).toBe("Weekend crew");
  expect(read.messages[1]?.images).toEqual([{ src: "https://scontent.example/x.jpg" }]);
  expect(parseThreadHistory(JSON.stringify(NO_THREAD), ME)).toBe("missing");
  expect(parseThreadHistory('{"errors":[{"message":"x"}]}', ME)).toBeNull();
});

test("a send's answer is the message id, Facebook's error, or unreadable", () => {
  expect(parseSent('for (;;);{"payload":{"actions":[{"message_id":"mid.1"}]}}')).toEqual({
    messageId: "mid.1",
  });
  expect(parseSent('for (;;);{"error":1545012,"errorSummary":"Not delivered"}')).toEqual({
    error: "Not delivered",
  });
  expect(parseSent('for (;;);{"payload":{}}')).toBeNull();
});

test("a picture keeps its preview as src, its id and its original size; a video is its mp4", () => {
  const read = parseThreadHistory(JSON.stringify(PHOTO_THREAD), ME);
  if (read === null || read === "missing") throw new Error("not read");
  const [first, second, video] = read.messages[0]?.images ?? [];
  // large_preview (720 px) first, as before; nothing claims it is the original.
  expect(first?.src).toContain("stp=dst-jpg_s720x720");
  expect(first).toMatchObject({ id: "111", width: 2048, height: 1365 });
  expect(first?.full).toBeUndefined();
  expect(second?.id).toBe("222");
  expect(video).toMatchObject({
    kind: "video",
    id: "1834227937705429",
    width: 720,
    height: 1280,
    seconds: 9,
  });
  expect(video?.src).toContain(".mp4?");
});

test("a message with only a video is kept, and a blob without any URL is dropped", () => {
  const thread = structuredClone(PHOTO_THREAD);
  const node = thread.data.message_thread.messages.nodes[0];
  if (node === undefined) throw new Error("no node");
  node.message = { text: "" };
  node.blob_attachments = [{ __typename: "MessageFile" }, node.blob_attachments[2] ?? {}];
  const read = parseThreadHistory(JSON.stringify(thread), ME);
  if (read === null || read === "missing") throw new Error("not read");
  expect(read.messages[0]?.images.map((i) => i.kind)).toEqual(["video"]);
});

test("the full-size photo answer: the first fbcdn URL of a ServerRedirect, else null", () => {
  const url = "https://scontent-arn2-1.xx.fbcdn.net/v/t1.15752-9/full_n.jpg?oh=03_x&oe=6B0EC245";
  expect(parseFullPicture(photoRedirect(url))).toBe(url);
  // Unescaped, and with another module's URL before it.
  const other = ["Other", "m", [], ["https://example.com/a.jpg"]];
  const redirect = ["ServerRedirect", "redirectPageTo", [], [url]];
  expect(parseFullPicture(JSON.stringify({ jsmods: { require: [other, redirect] } }))).toBe(url);
  // A redirect to somewhere that is not the photo CDN is not a photo.
  expect(parseFullPicture(photoRedirect("https://www.facebook.com/login/"))).toBeNull();
  expect(parseFullPicture("<!DOCTYPE html><html><body>Not Found</body></html>")).toBeNull();
  expect(parseFullPicture("")).toBeNull();
  expect(parseFullPicture(undefined)).toBeNull();
  expect(parseFullPicture('for (;;);{"error":1357001}')).toBeNull();
  expect(parseFullPicture('{"jsmods":{"require":[["ServerRedirect"],7,null]}}')).toBeNull();
});

test("replies are classified by status, final address and body", () => {
  const ok = { status: 200, url: "https://www.facebook.com/api/graphql/", body: "{}" };
  expect(classify(ok)).toBe("ok");
  expect(classify({ ...ok, status: 429 })).toBe("rate-limited");
  expect(classify({ ...ok, url: "https://www.facebook.com/login.php?next=x" })).toBe("signed-out");
  expect(classify({ ...ok, body: 'for (;;);{"error":1357001}' })).toBe("signed-out");
  expect(classify({ ...ok, url: "https://www.facebook.com/checkpoint/123/" })).toBe("checkpoint");
  expect(classify({ ...ok, status: 500 })).toBe("failed");
});

test("jazoest and the offline id are made as the web client makes them", () => {
  expect(jazoest("ab")).toBe(`2${97 + 98}`);
  const id = offlineId(1_700_000_000_000, () => 0);
  expect(id).toBe((BigInt(1_700_000_000_000) << 22n).toString());
});
