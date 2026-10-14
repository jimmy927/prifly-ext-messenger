import { expect, test } from "bun:test";
import { type ListReads, mergeRows, type Read, readList, sourceLine } from "../list";
import type { ThreadRow } from "../results";

function row(id: string, more: Partial<ThreadRow> = {}): ThreadRow {
  return {
    id,
    e2ee: false,
    name: `name ${id}`,
    snippet: "",
    at: "",
    unread: false,
    isGroup: false,
    folder: "inbox",
    ...more,
  };
}

const ok = <T>(value: T): Read<T> => ({ ok: true, value });
const failed: Read<ThreadRow[]> = { ok: false, kind: "other", message: "Facebook answered 500" };

function reads(api: Read<ThreadRow[]>, rail: Read<ThreadRow[]>, signedIn = true) {
  const asked: string[] = [];
  const logged: string[] = [];
  const given: ListReads = {
    api: async () => {
      asked.push("api");
      return api;
    },
    rail: async () => {
      asked.push("rail");
      return rail;
    },
    signedIn,
    log: (event) => void logged.push(event),
  };
  return { given, asked, logged };
}

test("the rail's order stands, API rows win where both have one, older API rows come last", () => {
  const api = [row("2", { name: "from api" }), row("3"), row("9")];
  const rail = [row("1", { e2ee: true }), row("2", { name: "Aktiv nu" }), row("3"), row("1")];
  const merged = mergeRows(api, rail);
  expect(merged.map((r) => r.id)).toEqual(["1", "2", "3", "9"]);
  expect(merged[1]?.name).toBe("from api");
  expect(merged[0]?.e2ee).toBe(true);
});

test("the list is the API's, with the encrypted chats from the rail, and says so", async () => {
  const { given, asked } = reads(
    ok([row("2"), row("3")]),
    ok([row("1", { e2ee: true }), row("2")]),
  );
  const read = await readList(given);
  if (!read.ok) throw new Error(read.message);
  expect(read.value.rows.map((r) => r.id)).toEqual(["1", "2", "3"]);
  expect(read.value.source).toEqual({ via: "api+page", note: "", fromPage: 1 });
  expect(asked).toEqual(["api", "rail"]);
  expect(sourceLine(read.value.source)).toBe(
    "Route: Facebook's internal API; 1 conversation not in that API (end-to-end encrypted chats) came from the left rail of the reader's Messenger tab.",
  );
});

test("when the API fails the whole list comes from the rail, and the answer says why", async () => {
  const { given, logged } = reads(failed, ok([row("1", { e2ee: true }), row("2")]));
  const read = await readList(given);
  if (!read.ok) throw new Error(read.message);
  expect(read.value.source).toEqual({ via: "page", note: "Facebook answered 500", fromPage: 2 });
  expect(logged).toEqual(["list_api_failed"]);
  expect(sourceLine(read.value.source)).toBe(
    "Route: the left rail of the reader's Messenger tab, because Facebook's internal API failed (Facebook answered 500).",
  );
});

test("when the rail fails the API's list stands, and says the encrypted chats are missing", async () => {
  const { given, logged } = reads(ok([row("2")]), {
    ok: false,
    kind: "timeout",
    message: "timeout",
  });
  const read = await readList(given);
  if (!read.ok) throw new Error(read.message);
  expect(read.value.rows.map((r) => r.id)).toEqual(["2"]);
  expect(read.value.source.via).toBe("api");
  expect(logged).toEqual(["list_rail_failed"]);
  expect(sourceLine(read.value.source)).toBe(
    "Route: Facebook's internal API. End-to-end encrypted chats are not in that API and are missing here: the Messenger tab's rail could not be read (timeout).",
  );
});

test("behind a PIN prompt the rail is not read: the API's list alone, or the API's failure", async () => {
  const pin = reads(ok([row("2")]), ok([row("1")]), false);
  const read = await readList(pin.given);
  expect(read.ok && read.value.source.via).toBe("api");
  expect(pin.asked).toEqual(["api"]);
  const both = reads(failed, ok([row("1")]), false);
  expect(await readList(both.given)).toEqual(failed);
  expect(both.asked).toEqual(["api"]);
});

test("a refusal (signed out, checkpoint, slow down) is never answered from the rail", async () => {
  const refused: Read<ThreadRow[]> = { ok: false, kind: "refused", message: "Sign in" };
  const { given, asked } = reads(refused, ok([row("1")]));
  expect(await readList(given)).toEqual(refused);
  expect(asked).toEqual(["api"]);
});

test("a list from an older version says its road is not recorded", () => {
  expect(sourceLine(null)).toContain("not recorded");
});
