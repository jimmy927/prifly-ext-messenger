/**
 * What the plugin keeps between runs, in `state.json` in its folder: the conversations last read and
 * when, the ones the reader said never to start a session from, which sessions are linked to which
 * conversation, and the replies sessions drafted that wait for the reader. Read tolerantly: a file
 * that is missing or damaged starts empty, never stops the plugin.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Folder, parseRow, type ThreadRow } from "./results";

export type Draft = {
  id: string;
  /** The full id of the session that wrote it. */
  session: string;
  thread: string;
  name: string;
  text: string;
  at: number;
};

export type State = {
  threads: ThreadRow[];
  /** When `threads` was read, epoch ms; 0 before the first read. */
  readAt: number;
  ignored: string[];
  /** Conversation id to the ids of the sessions linked to it. */
  links: Record<string, string[]>;
  drafts: Draft[];
};

export function emptyState(): State {
  return { threads: [], readAt: 0, ignored: [], links: {}, drafts: [] };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

function parseLinks(value: unknown): Record<string, string[]> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, string[]> = {};
  for (const [thread, sessions] of Object.entries(value)) {
    const list = strings(sessions);
    if (list.length > 0) out[thread] = list;
  }
  return out;
}

function parseDrafts(value: unknown): Draft[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const found = (typeof item === "object" && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    const { id, session, thread, name, text, at } = found;
    if (typeof id !== "string" || typeof session !== "string") return [];
    if (typeof thread !== "string" || typeof text !== "string") return [];
    return [
      {
        id,
        session,
        thread,
        name: typeof name === "string" ? name : thread,
        text,
        at: Number(at) || 0,
      },
    ];
  });
}

function folderOf(item: unknown): Folder {
  return (item as { folder?: unknown } | null)?.folder === "requests" ? "requests" : "inbox";
}

export function parseState(value: unknown): State {
  const found = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    threads: Array.isArray(found["threads"])
      ? found["threads"].flatMap((item: unknown) => parseRow(item, folderOf(item)) ?? [])
      : [],
    readAt: Number(found["readAt"]) || 0,
    ignored: strings(found["ignored"]),
    links: parseLinks(found["links"]),
    drafts: parseDrafts(found["drafts"]),
  };
}

export async function loadState(folder: string): Promise<State> {
  try {
    return parseState(JSON.parse(await readFile(join(folder, "state.json"), "utf8")));
  } catch {
    return emptyState();
  }
}

/** Written beside the file and moved over it, so a crash never leaves half a file. */
export async function saveState(folder: string, state: State): Promise<void> {
  await mkdir(folder, { recursive: true });
  const target = join(folder, "state.json");
  // Unique per call: two saves in flight must not share one temp file.
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2));
  await rename(temp, target);
}
