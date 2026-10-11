/**
 * The tools every session sees as `mcp__prifly__messenger_*`. Reading is on demand and cached for
 * two minutes; sending is never done by a tool: `messenger_send` stores a draft and puts a chip on
 * the calling session, and only the reader's click on it reaches Messenger.
 */

import type { ExtensionTool } from "@prifly/extension-api";
import { createDraft, MAX_TEXT } from "./drafts";
import { transcript } from "./format";
import { readAndSave } from "./launch";
import type { Messenger } from "./messenger";
import type { ThreadRow } from "./results";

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
    row.folder === "requests" ? "request" : "",
  ]
    .filter((part) => part !== "")
    .join(", ");
  const said = [row.snippet, row.at].filter((part) => part !== "").join(" · ");
  return `- ${row.id} | ${row.name} | ${kind} | ${said}`;
}

async function threads(m: Messenger, args: Record<string, unknown>): Promise<string> {
  const limit = whole(args, "limit", 1, 100, 30);
  const unreadOnly = args["unreadOnly"] === true;
  const rows = (await m.list()).filter((row) => !unreadOnly || row.unread).slice(0, limit);
  if (rows.length === 0)
    return unreadOnly ? "No unread conversations." : "No conversations were found.";
  return [
    `${rows.length} conversation${rows.length === 1 ? "" : "s"}, newest first (id | name | state | last message):`,
    ...rows.map(line),
  ].join("\n");
}

async function thread(m: Messenger, args: Record<string, unknown>): Promise<string> {
  const id = text(args, "id");
  const max = whole(args, "max", 1, 100, 30);
  const { read, saved } = await readAndSave(m, id, max);
  const name = m.row(id)?.name || read.name || id;
  const body =
    read.messages.length === 0 ? "No messages could be read." : transcript(read.messages, saved);
  const note =
    saved.size === 0
      ? ""
      : `\n\n${saved.size} picture${saved.size === 1 ? "" : "s"} saved; the paths are in the transcript.`;
  return `Conversation with ${name} (${id}), the last ${read.messages.length} messages, oldest first:\n${body}${note}`;
}

async function send(m: Messenger, args: Record<string, unknown>, session: string): Promise<string> {
  const id = text(args, "id");
  const body = text(args, "text").trim();
  if (body.length > MAX_TEXT) throw new Error(`text is longer than ${MAX_TEXT} characters.`);
  const draft = await createDraft(m, session, id, body);
  return `Draft saved for ${draft.name}. NOTHING HAS BEEN SENT: the reader sees a chip "Reply to ${draft.name}" on this session, and only if they click it does the text go into the Messenger message box, where they press Enter themselves. You will be told what happened. Do not send it again.`;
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
        "Lists the reader's Facebook Messenger conversations (id, name, unread, last message), newest first, as of the last two minutes. Use it to find a conversation; never loop over many.",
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
        },
        additionalProperties: false,
      },
      call: (args) => threads(need(), args),
    },
    {
      name: "messenger_thread",
      description:
        "Reads one Messenger conversation by id (from messenger_threads): its last messages as a transcript, oldest first. Pictures are saved to disk and their paths are in the transcript. Slow and paced: read only what you need.",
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
        },
        required: ["id"],
        additionalProperties: false,
      },
      call: (args) => thread(need(), args),
    },
    {
      name: "messenger_send",
      description:
        "Drafts a reply in a Messenger conversation. It sends nothing: the reader gets a chip, and only if they click it is the text put in the Messenger message box, where they press Enter themselves.",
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
            description: "The reply, as the reader would write it.",
          },
        },
        required: ["id", "text"],
        additionalProperties: false,
      },
      call: (args, ctx) => send(need(), args, ctx.session),
    },
  ];
}
