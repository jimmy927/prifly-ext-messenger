/** Words about a conversation: its address, a transcript of its messages, and its pictures on disk. */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message, PictureRef } from "./results";
import { E2EE_THREAD_URL, THREAD_URL } from "./selectors";

export function threadUrl(id: string, e2ee: boolean): string {
  return `${e2ee ? E2EE_THREAD_URL : THREAD_URL}${encodeURIComponent(id)}`;
}

/** A thread id as a folder name. */
export function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "thread";
}

export function short(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export type Saved = { path: string; mediaType: string; base64: string };

export function decodeDataUrl(url: string): { mediaType: string; base64: string } | null {
  const found = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(url);
  const mediaType = found?.[1]?.toLowerCase();
  const base64 = found?.[2];
  return mediaType === undefined || base64 === undefined ? null : { mediaType, base64 };
}

function extensionOf(mediaType: string): string {
  const sub = mediaType.split("/")[1] ?? "bin";
  return (sub === "jpeg" ? "jpg" : sub).replace(/[^a-z0-9]/g, "") || "bin";
}

/**
 * Saves every picture that came with its bytes under `dir`, numbered in message order, and says
 * where each went. Pictures that are only a src (the page could not fetch them) are not in the map.
 */
export async function savePictures(
  dir: string,
  messages: Message[],
): Promise<Map<PictureRef, Saved>> {
  const saved = new Map<PictureRef, Saved>();
  let count = 0;
  for (const picture of messages.flatMap((message) => message.images)) {
    const decoded = picture.dataUrl === undefined ? null : decodeDataUrl(picture.dataUrl);
    if (decoded === null) continue;
    count++;
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${count}.${extensionOf(decoded.mediaType)}`);
    await writeFile(path, Buffer.from(decoded.base64, "base64"));
    saved.set(picture, { path, ...decoded });
  }
  return saved;
}

function pictureLines(message: Message, saved: Map<PictureRef, Saved>): string[] {
  return message.images.map((picture) => {
    if (picture.kind === "video") {
      return `[video: ${picture.src}${picture.seconds === undefined ? "" : ` (${picture.seconds} s)`}]`;
    }
    const where = saved.get(picture)?.path ?? picture.src;
    // The size is the original's, so it is said only of a URL that is the original.
    const size =
      picture.full === true && picture.width !== undefined && picture.height !== undefined
        ? ` (${picture.width}×${picture.height})`
        : "";
    return `[picture: ${where}${size}]`;
  });
}

function head(message: Message): string {
  return `${message.from}${message.at === "" ? "" : ` (${message.at})`}`;
}

/** A readable transcript, oldest first: `Ada (14:02): text`, with a line per picture or video. */
export function transcript(messages: Message[], saved: Map<PictureRef, Saved> = new Map()): string {
  return messages
    .map((message) => {
      const lines = [message.text, ...pictureLines(message, saved)].filter((line) => line !== "");
      return `${head(message)}: ${lines.join("\n")}`;
    })
    .join("\n");
}
