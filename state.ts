/**
 * What the plugin keeps between runs, in `state.json` in its folder: the conversations last read,
 * when and by which road, and which conversations turned out to be end-to-end encrypted. Read tolerantly: a file that
 * is missing or damaged starts empty, never stops the plugin; fields an older version wrote (drafts,
 * links, ignored) are dropped.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ListSource } from "./list";
import { type Folder, parseRow, type ThreadRow } from "./results";

export type State = {
  threads: ThreadRow[];
  /** When `threads` was read, epoch ms; 0 before the first read. */
  readAt: number;
  /** Ids of conversations known to be end-to-end encrypted, so they go to the page at once. */
  e2ee: string[];
  /** Which road served `threads`; null before the first read, or when an older version read it. */
  source: ListSource | null;
};

export function emptyState(): State {
  return { threads: [], readAt: 0, e2ee: [], source: null };
}

function sourceOf(value: unknown): ListSource | null {
  const found = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const via = found["via"];
  if (via !== "api" && via !== "api+known" && via !== "api+page" && via !== "page") return null;
  const note = typeof found["note"] === "string" ? found["note"] : "";
  return { via, note, fromPage: Number(found["fromPage"]) || 0 };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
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
    // Message requests were read only by an older version, and are no longer listed.
    threads: Array.isArray(found["threads"])
      ? found["threads"]
          .flatMap((item: unknown) => parseRow(item, folderOf(item)) ?? [])
          .filter((row) => row.folder === "inbox")
      : [],
    readAt: Number(found["readAt"]) || 0,
    e2ee: strings(found["e2ee"]),
    source: sourceOf(found["source"]),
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
