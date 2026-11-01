/**
 * Facebook's internal API answers (`web.ts`), read tolerantly: one odd node is dropped, never allowed
 * to blank the list. An answer that is not even the right shape reads as null, which the caller
 * treats as a failed read and says so.
 *
 * The list and thread shapes were checked against live answers on 2026-10-14 (docs/page-notes.md).
 * The send's answer shape is still unverified.
 */

import type { Message, PictureRef, ThreadRead, ThreadRow } from "./results";

type Json = Record<string, unknown>;

function record(value: unknown): Json | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" ? String(value) : "";
}

/** An answer's JSON: the `for (;;);` guard taken off, and only the first of several objects kept. */
export function parseBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  const plain = body.replace(/^\s*for\s*\(;;\);/, "").trim();
  try {
    return JSON.parse(plain);
  } catch {
    const first = plain.split(/\r?\n/)[0] ?? "";
    try {
      return JSON.parse(first);
    } catch {
      return null;
    }
  }
}

/** The `data` of an answer, also when it came batched as `{o0: {data}}`. */
function dataOf(body: unknown): Json | null {
  const json = record(parseBody(body));
  return record(json?.["data"]) ?? record(record(json?.["o0"])?.["data"]);
}

/** A GraphQL answer's first error message; "" when there is none. */
export function errorOf(body: unknown): string {
  const json = record(parseBody(body));
  const first = record(list(json?.["errors"])[0]);
  const summary = text(json?.["errorSummary"]) || text(json?.["errorDescription"]);
  return text(first?.["summary"]) || text(first?.["message"]) || summary;
}

type Actor = { id: string; name: string };

function actors(thread: Json): Actor[] {
  const holder = record(thread["all_participants"]);
  const items = [
    ...list(holder?.["edges"]).map((edge) => record(edge)?.["node"]),
    ...list(holder?.["nodes"]),
  ];
  return items.flatMap((item) => {
    const actor = record(record(item)?.["messaging_actor"]);
    const id = text(actor?.["id"]);
    return id === "" ? [] : [{ id, name: text(actor?.["name"]) }];
  });
}

/** The thread's name, else the names of everyone in it but the reader. */
function nameOf(thread: Json, people: Actor[], me: string): string {
  const named = text(thread["name"]);
  if (named !== "") return named;
  return people
    .filter((actor) => actor.id !== me && actor.name !== "")
    .map((actor) => actor.name)
    .join(", ");
}

function when(value: unknown): string {
  const ms = Number(text(value));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "";
}

function rowOf(item: unknown, me: string): ThreadRow | null {
  const thread = record(item);
  const key = record(thread?.["thread_key"]);
  if (thread === null || key === null) return null;
  const group = thread["thread_type"] === "GROUP" || text(key["other_user_id"]) === "";
  const id = group ? text(key["thread_fbid"]) : text(key["other_user_id"]);
  if (id === "") return null;
  const last = record(list(record(thread["last_message"])?.["nodes"])[0]);
  return {
    id,
    e2ee: false,
    name: nameOf(thread, actors(thread), me) || "Unnamed conversation",
    snippet: text(last?.["snippet"]),
    at: when(thread["updated_time_precise"]),
    unread: Number(text(thread["unread_count"])) > 0,
    isGroup: group,
    folder: "inbox",
  };
}

/** The list's rows, and the names of everyone in them by id (a thread's answer has no names). */
export type ThreadList = { rows: ThreadRow[]; people: Record<string, string> };

/**
 * `data.viewer.message_threads.nodes` as rows; null when the answer has no such list. Live, the
 * list holds only conversations Facebook's servers can read (`thread_type` "GROUP", "ONE_TO_ONE",
 * "AI_BOT"): end-to-end encrypted chats are not in it.
 */
export function parseThreadList(body: unknown, me: string): ThreadList | null {
  const threads = record(record(dataOf(body)?.["viewer"])?.["message_threads"]);
  const nodes = threads?.["nodes"];
  if (!Array.isArray(nodes)) return null;
  const seen = new Set<string>();
  const people: Record<string, string> = {};
  const rows = nodes.flatMap((node) => {
    const thread = record(node);
    for (const actor of thread === null ? [] : actors(thread)) {
      if (actor.name !== "") people[actor.id] = actor.name;
    }
    const row = rowOf(node, me);
    if (row === null || seen.has(row.id)) return [];
    seen.add(row.id);
    return [row];
  });
  return { rows, people };
}

/** A positive number rounded to whole pixels or seconds; undefined when it is none. */
function whole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.round(value)
    : undefined;
}

/**
 * A message's pictures and videos. A `MessageImage` has sizes up to `large_preview` (720 px) but no
 * full-size URI (seen live 2026-11-01), so `src` is a preview; its id and original size come along
 * for `fullPicture` (`web.ts`). A `MessageVideo` is told by its `playable_url`.
 */
function pictures(message: Json): PictureRef[] {
  return list(message["blob_attachments"]).flatMap((item) => {
    const blob = record(item);
    const video = text(blob?.["playable_url"]);
    if (video !== "") {
      const seconds = whole(Number(blob?.["playable_duration_in_ms"]) / 1000);
      return [
        { src: video, kind: "video" as const, ...knownOf(blob), ...(seconds ? { seconds } : {}) },
      ];
    }
    const src = ["large_preview", "preview", "thumbnail", "animated_image"]
      .map((key) => text(record(blob?.[key])?.["uri"]))
      .find((uri) => uri !== "");
    return src === undefined ? [] : [{ src, ...knownOf(blob) }];
  });
}

/** What a blob says of the file itself: its attachment id and original size, where present. */
function knownOf(blob: Json | null): Pick<PictureRef, "id" | "width" | "height"> {
  const id = text(blob?.["legacy_attachment_id"]);
  const sized = record(blob?.["original_dimensions"]);
  const width = whole(sized?.["x"]);
  const height = whole(sized?.["y"]);
  return {
    ...(id === "" ? {} : { id }),
    ...(width === undefined || height === undefined ? {} : { width, height }),
  };
}

function messageOf(
  item: unknown,
  people: Actor[],
  me: string,
  title: string,
  names: Record<string, string>,
): Message | null {
  const node = record(item);
  if (node === null) return null;
  const sender = text(record(node["message_sender"])?.["id"]);
  const body = text(record(node["message"])?.["text"]) || text(node["snippet"]);
  const images = pictures(node);
  if (body === "" && images.length === 0) return null;
  const mine = sender !== "" && sender === me;
  const name = people.find((actor) => actor.id === sender)?.name || (names[sender] ?? "");
  return {
    from: mine ? "You" : name || title || "Them",
    mine,
    at: when(node["timestamp_precise"]),
    text: body,
    images,
  };
}

/**
 * `data.message_thread`: its name and messages, oldest first. "missing" when the answer says there
 * is no such thread (an end-to-end encrypted chat is not in Facebook's store); null when unreadable.
 * Live, this answer's participants carry only ids (`messaging_actor {id, __typename}`), so senders
 * are named from `names`, the people the list answer named.
 */
export function parseThreadHistory(
  body: unknown,
  me: string,
  names: Record<string, string> = {},
): ThreadRead | "missing" | null {
  const data = dataOf(body);
  if (data === null) return null;
  const thread = record(data["message_thread"]);
  if (thread === null) return "missing";
  const people = actors(thread).map((actor) => ({
    id: actor.id,
    name: actor.name || (names[actor.id] ?? ""),
  }));
  const title = nameOf(thread, people, me);
  const nodes = record(thread["messages"])?.["nodes"];
  if (!Array.isArray(nodes)) return null;
  const messages = nodes.flatMap((node) => messageOf(node, people, me, title, names) ?? []);
  return { name: title, e2ee: false, messages };
}

/**
 * The full-size photo URL in `/mercury/attachments/photo/`'s answer: `for (;;);` and JSON whose
 * `jsmods.require` holds `["ServerRedirect", "redirectPageTo", [], ["<url>", …]]`. The first
 * fbcdn.net URL in such an entry; null for anything else (HTML, an empty answer, other JSON).
 * UNVERIFIED in 2026: the shape is the one the fbchat library read (docs/page-notes.md).
 */
export function parseFullPicture(body: unknown): string | null {
  const json = record(parseBody(body));
  for (const entry of list(record(json?.["jsmods"])?.["require"])) {
    if (!Array.isArray(entry) || entry[0] !== "ServerRedirect") continue;
    for (const arg of list(entry[3])) {
      const url = text(arg).replaceAll("\\/", "/");
      try {
        if (url.startsWith("https://") && new URL(url).hostname.endsWith(".fbcdn.net")) return url;
      } catch {
        // Not a URL: look at the next one.
      }
    }
  }
  return null;
}

export type Sent = { messageId: string } | { error: string };

/** The send's answer: the new message's id, or Facebook's error; null when unreadable. */
export function parseSent(body: unknown): Sent | null {
  const json = record(parseBody(body));
  if (json === null) return null;
  if (json["error"] !== undefined && json["error"] !== 0) {
    return { error: errorOf(body) || `error ${text(json["error"])}` };
  }
  const action = record(list(record(json["payload"])?.["actions"])[0]);
  const messageId = text(action?.["message_id"]);
  return messageId === "" ? null : { messageId };
}
