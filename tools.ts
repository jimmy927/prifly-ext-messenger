/**
 * The tools every session sees as `mcp__prifly__messenger_*`. Reads run at once. A send always shows
 * the reader a confirm card first (`api.confirm`) with the recipient and the exact text, and goes
 * out only on their click: through Facebook's API for an unencrypted conversation, typed and
 * submitted in the Messenger tab for an end-to-end encrypted one. A Messenger tab is opened only for
 * an encrypted chat (a read, a send) or when `messenger_threads` is asked for `include_encrypted`.
 */

import { join } from "node:path";
import type { ConfirmSpec, ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { safeName, savePictures, transcript } from "./format";
import { sourceLine } from "./list";
import type { Messenger, SendRoute, ThreadAnswer } from "./messenger";
import { fullSize } from "./photos";
import { NOT_KNOWN } from "./problem";
import type { ThreadRow } from "./results";

export const MAX_TEXT = 4000;

/**
 * `api.confirmEdit` is newer than the published extension-api (0.7.0): the same card as `confirm`,
 * with `content` drawn as a text area the reader may change. It resolves with the text as the reader
 * left it, or null where `confirm` would answer false. Advertised by the feature "confirm-edit".
 */
type EditableApi = ExtensionApi & {
  confirmEdit?: (spec: ConfirmSpec & { content: string }) => Promise<string | null>;
};

const CANCELLED = "Not done: you cancelled. Nothing was sent.";

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${key} must be a non-empty string.`);
  return value;
}

function whole(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function line(row: ThreadRow): string {
  const kind = [
    row.unread ? "UNREAD" : "read",
    row.isGroup ? "group" : "direct",
    row.e2ee ? "end-to-end encrypted" : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
  const said = [row.snippet, row.at].filter((part) => part !== "").join(" · ");
  return `- ${row.id} | ${row.name} | ${kind} | ${said}`;
}

async function threads(m: Messenger, args: Record<string, unknown>): Promise<string> {
  const limit = whole(args, "limit", 1, 100, 30);
  const unreadOnly = args["unreadOnly"] === true;
  const rail = args["include_encrypted"] === true;
  const rows = (await m.list({ rail })).filter((row) => !unreadOnly || row.unread).slice(0, limit);
  const route = sourceLine(m.state.source);
  const pin =
    m.problem()?.key === "pin"
      ? "\n\nEnd-to-end encrypted chats cannot be read until the reader enters their Messenger PIN in the Helper's tab."
      : "";
  if (rows.length === 0)
    return `${unreadOnly ? "No unread conversations." : "No conversations were found."}\n${route}${pin}`;
  return [
    `${rows.length} conversation${rows.length === 1 ? "" : "s"}, newest first (id | name | state | last message):`,
    route,
    ...rows.map(line),
  ]
    .join("\n")
    .concat(pin);
}

/** The line a conversation's transcript opens with: which road read it, and why. */
function threadRoute(answer: ThreadAnswer): string {
  if (answer.via === "api") return "Route: Facebook's internal API. Not end-to-end encrypted.";
  const encrypted =
    answer.read.e2ee && !answer.note.includes("encrypted")
      ? " This conversation is end-to-end encrypted."
      : "";
  return `Route: the reader's Messenger tab, because ${answer.note}.${encrypted}`;
}

async function thread(m: Messenger, args: Record<string, unknown>): Promise<string> {
  const id = text(args, "id");
  const max = whole(args, "max", 1, 100, 30);
  const answer = await m.readThread(id, max);
  const { read } = answer;
  const sizes = args["full_size_pictures"] === true ? await fullSizeLine(m, answer) : "";
  const saved = await savePictures(join(m.api.folder, "threads", safeName(id)), read.messages);
  const name = m.row(id)?.name || read.name || id;
  const body =
    read.messages.length === 0 ? "No messages could be read." : transcript(read.messages, saved);
  const pictures =
    saved.size === 0
      ? ""
      : `\n\n${saved.size} picture${saved.size === 1 ? "" : "s"} saved; the paths are in the transcript.`;
  return [
    `Conversation with ${name} (${id}), the last ${read.messages.length} messages, oldest first.`,
    threadRoute(answer),
    ...(sizes === "" ? [] : [sizes]),
    body,
  ]
    .join("\n")
    .concat(pictures);
}

/** Asks for the full-size pictures of an API read, and says in one line how many it got and why not. */
async function fullSizeLine(m: Messenger, answer: ThreadAnswer): Promise<string> {
  if (answer.via !== "api") {
    return "Full-size pictures: not asked, since this chat was read in the Messenger tab.";
  }
  const { full, previews, why } = await fullSize(answer.read, (recipe) => m.fetchOnce(recipe));
  if (full + previews === 0) return "Full-size pictures: this read has no pictures.";
  const stayed =
    previews === 0 ? "" : `, ${previews} stayed previews (${why || "no reason given"})`;
  return `Full-size pictures: ${full} of ${full + previews} now have their original-size URL${stayed}.`;
}

/** Who a conversation is with, for the card and the answer. */
async function recipient(m: Messenger, id: string): Promise<ThreadRow | undefined> {
  if (m.row(id) === undefined) await m.list().catch(() => undefined);
  return m.row(id);
}

/** The road a send takes, as the card and the answer say it. */
function sendRoute(route: SendRoute): string {
  return route.route === "api"
    ? "Route: Facebook's internal API (/messaging/send/). Not end-to-end encrypted."
    : `Route: typed and sent in the reader's Messenger tab, because ${route.why}.`;
}

/**
 * Shows the card and answers with the text to send, or why nothing is. Where prifly has the
 * "confirm-edit" feature the reader may change the text on the card, so `content` is only the text
 * (the group mention moves to the summary); otherwise it is the plain confirm card.
 */
async function askReader(
  api: EditableApi,
  card: Pick<ConfirmSpec, "title" | "details">,
  who: { name: string; group: string; where: string; body: string },
): Promise<{ text: string } | { refused: string }> {
  const { name, group, where, body } = who;
  if (!(api.features as readonly string[]).includes("confirm-edit") || !api.confirmEdit) {
    const confirmed = await api.confirm?.({
      ...card,
      summary: `Send this message to ${name} on Messenger${where}.`,
      content: `To: ${name}${group}\n\n${body}`,
    });
    return confirmed ? { text: body } : { refused: CANCELLED };
  }
  const edited = await api.confirmEdit({
    ...card,
    summary: `Send this message to ${name}${group} on Messenger${where}.`,
    content: body,
  });
  if (edited === null) return { refused: CANCELLED };
  const text = edited.trim();
  if (text === "") return { refused: "Not done: you emptied the text, so nothing was sent." };
  if (text.length > MAX_TEXT) {
    return {
      refused: `Not done: the edited text is longer than ${MAX_TEXT} characters, so nothing was sent.`,
    };
  }
  return { text };
}

async function send(m: Messenger, args: Record<string, unknown>): Promise<string> {
  const id = text(args, "id");
  const body = text(args, "text").trim();
  if (body.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters.`);
  await m.ensureReady(false);
  await recipient(m, id);
  // Settled before the card, so the card says the road the message really takes. It may have read
  // the rail to find an encrypted chat, so the recipient is looked up after it.
  const route = await m.routeOf(id);
  const row = m.row(id);
  const name = row?.name || id;
  // A send in the page: a PIN prompt in the tab stops it before the card is shown.
  if (route.route === "page") await m.checkPage();
  if (m.api.confirm === undefined) {
    return "Not done: this prifly cannot show a confirm card, so nothing was sent. Update prifly.";
  }
  const how = sendRoute(route);
  // The summary and content are for the reader; ids and the route go under Details. The text is
  // repeated at the end of Details: a prifly older than extension-api 0.7.0 drops `content`, and
  // the reader must still see the exact text before they confirm. Nothing tells us which prifly
  // this is, so the text is always repeated.
  const where = route.route === "page" ? " through the Messenger tab" : "";
  const card = {
    title: "Send a Messenger message",
    details: `Conversation: ${id}\n${how}\n\n${body}`,
  };
  const group = row?.isGroup === true ? " (group)" : "";
  const asked = await askReader(m.api, card, { name, group, where, body });
  if ("refused" in asked) return asked.refused;
  const final = asked.text;
  try {
    if (route.route === "page") await sendInPage(m, id, name, final);
    else {
      const sent = await m.sendViaApi(id, final);
      if ("error" in sent)
        throw new Error(`Not sent: Facebook refused the message (${sent.error}).`);
    }
  } catch (caught) {
    // Whatever became of the message, the answer says which road it took.
    const message = caught instanceof Error ? caught.message : String(caught);
    throw new Error(`${message}\n${how}`);
  }
  if (final !== body) {
    return `Sent to ${name} (conversation ${id}).\n${how}\nThe reader edited the text before sending. What was sent:\n${final}`;
  }
  return `Sent to ${name} (conversation ${id}).\n${how}\n${body}`;
}

async function sendInPage(m: Messenger, id: string, name: string, body: string): Promise<void> {
  const done = await m.sendInPage(id, body);
  if (done.sent) return;
  if (done.reason.startsWith("unknown")) {
    throw new Error(`${NOT_KNOWN} (${done.reason.slice("unknown: ".length)})`);
  }
  if (done.filled) {
    throw new Error(
      `Not sent: the text is in ${name}'s message box but did not go out. The reader can press Enter in the Messenger tab, or clear the box.`,
    );
  }
  throw new Error(`Not sent: ${done.reason || "the message box was not found"}.`);
}

export function messengerTools(m: () => Messenger | null): ExtensionTool[] {
  const need = (): Messenger => {
    const found = m();
    if (found === null) throw new Error("The Messenger plugin is not running.");
    return found;
  };
  return [
    {
      name: "messenger_threads",
      description:
        "Lists the reader's Facebook Messenger conversations (id, name, unread, end-to-end encrypted, last message), newest first, through Facebook's internal API with no browser tab. End-to-end encrypted chats are not in that API: only the ones already known from an earlier read are listed. Set include_encrypted to read the rest from the left rail of the reader's Messenger tab, which opens a tab (slower, paced). A read under two minutes old is reused.",
      inputSchema: {
        type: "object",
        properties: {
          unreadOnly: { type: "boolean", description: "Only conversations with unread messages." },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "At most this many; default 30.",
          },
          include_encrypted: {
            type: "boolean",
            description:
              "Also read the end-to-end encrypted chats, from the left rail of the reader's Messenger tab (opens a tab). Default false: only the API's list and the encrypted chats already known.",
          },
        },
        additionalProperties: false,
      },
      call: (args) => threads(need(), args),
    },
    {
      name: "messenger_thread",
      description:
        "Reads one Messenger conversation by id (from messenger_threads): its last messages as a transcript, oldest first, and whether it is end-to-end encrypted. Unencrypted chats are read through Facebook's internal API with no browser tab. Encrypted chats are read in the reader's Messenger tab (it opens one), one at a time and paced; pictures read there are saved to disk with their paths in the transcript. Pictures of unencrypted chats are Facebook's 720 px previews unless full_size_pictures is set; videos are listed as [video: url].",
      inputSchema: {
        type: "object",
        properties: {
          id: {
            type: "string",
            minLength: 1,
            description: "The conversation id from messenger_threads.",
          },
          max: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "How many recent messages; default 30.",
          },
          full_size_pictures: {
            type: "boolean",
            description:
              "Ask Facebook for each picture's original-size URL instead of the 720 px preview (unencrypted chats only). One extra request per picture, paced, for the newest 40 at most; a picture Facebook will not give stays a preview and the answer says why. Default false.",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      call: (args) => thread(need(), args),
    },
    {
      name: "messenger_send",
      description:
        "Sends a text message in one Messenger conversation. The reader first sees a confirm card with the recipient and the exact text, which the reader may edit there; it is sent only if they confirm, exactly as they left it, and the answer says what was sent (and that the reader edited it, if so) or that they cancelled. An unencrypted chat is sent through Facebook's internal API with no browser tab; an end-to-end encrypted chat is typed and sent in the reader's Messenger tab, which comes to the front.",
      inputSchema: {
        type: "object",
        properties: {
          id: {
            type: "string",
            minLength: 1,
            description: "The conversation id from messenger_threads.",
          },
          text: {
            type: "string",
            minLength: 1,
            maxLength: MAX_TEXT,
            description: "The message, exactly as it should be sent.",
          },
        },
        required: ["id", "text"],
        additionalProperties: false,
      },
      call: (args) => send(need(), args),
    },
  ];
}
