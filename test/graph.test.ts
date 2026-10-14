import { expect, test } from "bun:test";
import { parseBody, parseSent, parseThreadHistory, parseThreadList } from "../graph";
import { classify, jazoest, offlineId } from "../web";
import { GROUP_THREAD, LIST, ME, NO_THREAD } from "./fake-graph";

test("an answer's guard is taken off, and only the first of several objects is read", () => {
  expect(parseBody('for (;;);{"a":1}')).toEqual({ a: 1 });
  expect(parseBody('{"a":1}\r\n{"successful_results":1}')).toEqual({ a: 1 });
  expect(parseBody("<html>")).toBeNull();
});

test("the list keeps good nodes, names a direct chat after the other person, and drops odd ones", () => {
  const rows = parseThreadList(JSON.stringify(LIST), ME);
  expect(rows?.map((r) => [r.id, r.name, r.isGroup, r.unread])).toEqual([
    ["1001", "Ada Lovelace", false, true],
    ["1002", "Weekend crew", true, false],
    ["1003", "Charles Babbage", false, false],
  ]);
  // Batched as `o0`, the same.
  expect(parseThreadList(JSON.stringify({ o0: LIST }), ME)).toHaveLength(3);
  expect(parseThreadList('{"data":{}}', ME)).toBeNull();
});

test("a thread's messages name the sender and mark the reader's own; no thread is 'missing'", () => {
  const read = parseThreadHistory(JSON.stringify(GROUP_THREAD), ME);
  if (read === null || read === "missing") throw new Error("not read");
  expect(read.messages.map((m) => [m.from, m.mine, m.text])).toEqual([
    ["Grace Hopper", false, "see you at 5"],
    ["You", true, "On my way"],
  ]);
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
