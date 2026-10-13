/**
 * Reading a conversation (`open`), starting a session from it (`launch`) and remembering which
 * session it became (`launched`). The setup rows and the board's own rows are launches too: they
 * return an empty prompt and a message, which leaves the chooser open.
 */

import { join } from "node:path";
import type { Launch, LaunchItem, LaunchItemFile } from "@prifly/extension-api";
import { REFRESH, SHOW_IGNORED } from "./board";
import {
  INLINE_TYPES,
  type InlineType,
  quoted,
  type Saved,
  safeName,
  savePictures,
  short,
  threadUrl,
} from "./format";
import type { Messenger } from "./messenger";
import { SETUP_KEYS } from "./problem";
import type { Message, PictureRef, ThreadRead } from "./results";

/** The most messages a first prompt carries, and a card shows. */
export const LAUNCH_MESSAGES = 30;
export const OPEN_MESSAGES = 40;
/** What one opening message may carry: twenty pictures, 16 MB of them. */
const MOST_PICTURES = 20;
const PICTURES_LIMIT = 16_000_000;

/** A thread read, with its pictures saved under `<folder>/threads/<id>/`. */
export async function readAndSave(m: Messenger, id: string, max: number) {
  const read = await m.readThread(id, max);
  const dir = join(m.api.folder, "threads", safeName(id));
  const saved = await savePictures(dir, read.messages);
  return { read, dir, saved };
}

function inlineType(mediaType: string): InlineType | null {
  return INLINE_TYPES.find((type) => type === mediaType) ?? null;
}

/** The pictures a first message can carry: the newest twenty of a type a turn takes, within the size. */
export function carried(
  messages: Message[],
  saved: Map<PictureRef, Saved>,
): NonNullable<Launch["images"]> {
  const out: NonNullable<Launch["images"]> = [];
  let total = 0;
  for (const picture of messages.flatMap((message) => message.images).reverse()) {
    const file = saved.get(picture);
    const mediaType = file === undefined ? null : inlineType(file.mediaType);
    if (file === undefined || mediaType === null || out.length >= MOST_PICTURES) continue;
    total += file.base64.length;
    if (total <= PICTURES_LIMIT) out.unshift({ mediaType, data: file.base64 });
  }
  return out;
}

export function openMarkdown(messages: Message[]): string {
  if (messages.length === 0) return "No messages could be read from this conversation.";
  return messages
    .map((message) => {
      const when = message.at === "" ? "" : ` · ${message.at}`;
      const pictures =
        message.images.length === 0
          ? ""
          : `\n\n(${message.images.length} picture${message.images.length === 1 ? "" : "s"})`;
      return `**${message.from}**${when}\n\n${message.text}${pictures}`;
    })
    .join("\n\n---\n\n");
}

function files(read: ThreadRead): LaunchItemFile[] {
  const out: LaunchItemFile[] = [];
  for (const picture of read.messages.flatMap((message) => message.images)) {
    const number = out.length + 1;
    out.push({
      id: String(number),
      name: `Picture ${number}`,
      ...(picture.src === "" ? {} : { url: picture.src }),
      ...(picture.dataUrl === undefined ? {} : { data: picture.dataUrl }),
    });
  }
  return out;
}

/** One conversation, read: its messages oldest first, its pictures as files. */
export async function open(m: Messenger, key: string): Promise<LaunchItem> {
  const row = m.row(key);
  if (row === undefined)
    throw new Error("That conversation is not on the board any more: read again.");
  const read = await m.readThread(key, OPEN_MESSAGES);
  return {
    title: row.name,
    url: threadUrl(row.id, row.e2ee),
    people: [row.name],
    markdown: openMarkdown(read.messages),
    files: files(read),
  };
}

/** The first prompt: who, where, the last messages oldest first, and where the pictures are. */
export function promptOf(
  name: string,
  group: boolean,
  url: string,
  messages: Message[],
  saved: Map<PictureRef, Saved>,
  dir: string,
  attached: number,
): string {
  const pictures =
    saved.size === 0
      ? "No pictures could be read from it."
      : `${attached} of its ${saved.size} picture${saved.size === 1 ? " is" : "s are"} attached to this message; all of them are saved under ${dir}/ (numbered in message order). Look at them before deciding what is being asked.`;
  return [
    `A Facebook Messenger conversation with ${name}${group ? " (a group chat)" : ""} was picked to start this session.`,
    `Thread: ${url}`,
    "",
    `The last ${messages.length} message${messages.length === 1 ? "" : "s"}, oldest first:`,
    quoted(messages, saved),
    "",
    pictures,
    "",
    "The messenger_threads, messenger_thread and messenger_send tools reach this conversation. A reply you write is only a draft: the reader approves it from a chip and presses Enter in Messenger themselves.",
  ].join("\n");
}

async function boardRow(m: Messenger, key: string): Promise<Launch> {
  if (key === SHOW_IGNORED) {
    m.showIgnored = !m.showIgnored;
    return { prompt: "", message: m.showIgnored ? "Showing the ignored conversations." : "" };
  }
  await m.refresh(true);
  return { prompt: "", message: `Read ${m.state.threads.length} conversations.` };
}

async function setupRow(m: Messenger, key: string): Promise<Launch> {
  await m.recheck();
  const problem = m.problem();
  if (problem?.key === key && problem.opensTab) return { prompt: "", message: await m.openTab() };
  if (key === "setup:retry") return await boardRow(m, REFRESH);
  return { prompt: "", message: problem?.detail ?? "Nothing more to set up." };
}

/** The session a picked conversation starts, or a message for one of the rows that start none. */
export async function launch(
  m: Messenger,
  key: string,
  input: string,
  again: boolean,
): Promise<Launch> {
  if (key === SHOW_IGNORED || key === REFRESH) return await boardRow(m, key);
  if (SETUP_KEYS.includes(key)) return await setupRow(m, key);
  const row = m.row(key);
  if (row === undefined)
    throw new Error("That conversation is not on the board any more: read again.");
  if (m.sessionsOf(key).length > 0 && input.trim() === "" && !again) {
    return {
      prompt: "",
      message: `“${short(row.name, 60)}” is already a session. Pick it on the board and type “again” to start another one anyway.`,
    };
  }
  const { read, dir, saved } = await readAndSave(m, key, LAUNCH_MESSAGES);
  const messages = read.messages.slice(-LAUNCH_MESSAGES);
  const images = carried(messages, saved);
  m.api.log("launch", { thread: safeName(key), messages: messages.length, carried: images.length });
  return {
    prompt: promptOf(
      row.name,
      row.isGroup,
      threadUrl(row.id, row.e2ee),
      messages,
      saved,
      dir,
      images.length,
    ),
    name: short(row.name, 60),
    images,
  };
}

/** The session it became: linked, so the chip and the board's tint find it. */
export async function launched(m: Messenger, key: string, sessionId: string): Promise<void> {
  const linked = m.state.links[key] ?? [];
  if (!linked.includes(sessionId)) m.state.links[key] = [...linked, sessionId];
  await m.save();
  m.changed();
}
