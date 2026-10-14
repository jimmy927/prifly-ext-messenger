/**
 * The conversation list from its two sources, and the words that say which one served it.
 *
 * Facebook's internal API lists only the conversations its servers can read; end-to-end encrypted
 * chats are not in it (seen live on 2026-10-14: 13 of 32 rail entries were missing from it, all of
 * them encrypted). Those exist only in the page, so they come from the left rail of the Messenger
 * tab. When the API fails, the whole list comes from the rail.
 */

import type { FailKind } from "./helper";
import type { ThreadRow } from "./results";

/** A read: its value, or why not ("refused": Facebook said signed out, checkpoint or slow down). */
export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: FailKind | "refused"; message: string };

/**
 * Which road served the list: "api+page" is the API with the encrypted chats from the rail, "api"
 * the API alone (the rail could not be read), "page" the rail alone (the API failed).
 */
export type ListVia = "api" | "api+page" | "page";

/** `note` says why a road was not taken; `fromPage` counts the rows that came from the rail. */
export type ListSource = { via: ListVia; note: string; fromPage: number };

/**
 * The rail's order (newest first, as the reader sees it), each row taken from the API where the API
 * has it, else from the rail; then the API's rows the rail did not show (older ones).
 */
export function mergeRows(api: ThreadRow[], rail: ThreadRow[]): ThreadRow[] {
  const byId = new Map(api.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const merged: ThreadRow[] = [];
  for (const row of rail) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(byId.get(row.id) ?? row);
  }
  for (const row of api) {
    if (!seen.has(row.id)) merged.push(row);
  }
  return merged;
}

/** How many of the merged rows came from the rail. */
export function countFromPage(api: ThreadRow[], merged: ThreadRow[]): number {
  const ids = new Set(api.map((row) => row.id));
  return merged.filter((row) => !ids.has(row.id)).length;
}

export type Listed = { rows: ThreadRow[]; source: ListSource };

export type ListReads = {
  /** The API's list. */
  api(): Promise<Read<ThreadRow[]>>;
  /** The left rail of the Messenger tab. */
  rail(): Promise<Read<ThreadRow[]>>;
  /** The page was last seen signed in with nothing in the way (no PIN prompt). */
  signedIn: boolean;
  log(event: string, fields: Record<string, string | number | boolean | null>): void;
};

/**
 * The list through the API, with the encrypted chats (not in the API) from the page's left rail.
 * When the API fails, the whole list from the rail; when the rail fails, the API's list alone. The
 * rail is read only on a page seen signed in with nothing in the way.
 */
export async function readList(reads: ListReads): Promise<Read<Listed>> {
  const viaApi = await reads.api();
  if (!viaApi.ok) {
    reads.log("list_api_failed", { kind: viaApi.kind, message: viaApi.message.slice(0, 200) });
    if (viaApi.kind === "refused" || !reads.signedIn) return viaApi;
    const rail = await reads.rail();
    if (!rail.ok) return rail;
    const source: ListSource = { via: "page", note: viaApi.message, fromPage: rail.value.length };
    return { ok: true, value: { rows: rail.value, source } };
  }
  const api = viaApi.value;
  if (!reads.signedIn) {
    const note = "the Messenger tab shows a PIN prompt, so its rail was not read";
    return { ok: true, value: { rows: api, source: { via: "api", note, fromPage: 0 } } };
  }
  const rail = await reads.rail();
  if (!rail.ok) {
    reads.log("list_rail_failed", { kind: rail.kind, message: rail.message.slice(0, 200) });
    const note = `the Messenger tab's rail could not be read (${rail.message})`;
    return { ok: true, value: { rows: api, source: { via: "api", note, fromPage: 0 } } };
  }
  const rows = mergeRows(api, rail.value);
  const source: ListSource = { via: "api+page", note: "", fromPage: countFromPage(api, rows) };
  return { ok: true, value: { rows, source } };
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The line a list answer opens with: which road served it, and why another was not taken. */
export function sourceLine(source: ListSource | null): string {
  if (source === null) return "Route: not recorded (this list was read by an older version).";
  if (source.via === "page") {
    return `Route: the left rail of the reader's Messenger tab, because Facebook's internal API failed (${source.note}).`;
  }
  if (source.via === "api") {
    return `Route: Facebook's internal API. End-to-end encrypted chats are not in that API and are missing here: ${source.note}.`;
  }
  if (source.fromPage === 0) {
    return "Route: Facebook's internal API (the Messenger tab's rail showed no other conversations).";
  }
  return `Route: Facebook's internal API; ${plural(source.fromPage, "conversation")} not in that API (end-to-end encrypted chats) came from the left rail of the reader's Messenger tab.`;
}
