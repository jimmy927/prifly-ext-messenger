/**
 * The conversation list from its sources, and the words that say which one served it.
 *
 * Facebook's internal API lists only the conversations its servers can read; end-to-end encrypted
 * chats are not in it (seen live on 2026-10-14: 13 of 32 rail entries were missing from it, all of
 * them encrypted). Those exist only in the page, so they come from the left rail of a Messenger
 * tab, and that tab is opened only when a tool call asks for the encrypted chats. Without that, the
 * list is the API's plus the encrypted chats already known from an earlier read of the rail.
 */

import type { FailKind } from "./helper";
import type { ThreadRow } from "./results";

/** A read: its value, or why not ("refused": Facebook said signed out, checkpoint or slow down). */
export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: FailKind | "refused"; message: string };

/**
 * Which road served the list: "api+known" is the API with the encrypted chats already known (no tab
 * was opened), "api+page" the API with the encrypted chats from the rail just read, "api" the API
 * alone (the rail was asked for and could not be read), "page" the rail alone (the API failed while
 * the rail was asked for).
 */
export type ListVia = "api" | "api+known" | "api+page" | "page";

/**
 * `note` says why a road was not taken; `fromPage` counts the rows that did not come from the API
 * (read from the rail now, or known from an earlier read of it).
 */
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

/** The API's rows, then the known encrypted chats the API does not have. */
export function withKnown(api: ThreadRow[], known: ThreadRow[]): ThreadRow[] {
  const ids = new Set(api.map((row) => row.id));
  const extra = known.filter((row) => !ids.has(row.id)).map((row) => ({ ...row, e2ee: true }));
  return [...api, ...extra];
}

export type Listed = { rows: ThreadRow[]; source: ListSource };

export type ListReads = {
  /** The API's list. */
  api(): Promise<Read<ThreadRow[]>>;
  /** The left rail of the Messenger tab; null when no tab is to be opened (a background refresh). */
  rail: (() => Promise<Read<ThreadRow[]>>) | null;
  /** Why the rail was asked for but not read (a PIN prompt in the tab); "" when it was readable. */
  railBlocked: string;
  /** The encrypted chats seen on an earlier read of the rail. */
  known: ThreadRow[];
  log(event: string, fields: Record<string, string | number | boolean | null>): void;
};

/**
 * The list through the API, with the encrypted chats (not in the API) from the page's left rail
 * when `rail` is given, else the ones already known. When the API fails and the rail was asked for,
 * the whole list comes from the rail; with no rail the API's failure stands and no tab is opened.
 */
export async function readList(reads: ListReads): Promise<Read<Listed>> {
  const viaApi = await reads.api();
  const { rail } = reads;
  if (!viaApi.ok) {
    reads.log("list_api_failed", { kind: viaApi.kind, message: viaApi.message.slice(0, 200) });
    if (viaApi.kind === "refused" || rail === null) return viaApi;
    const fallback = await rail();
    if (!fallback.ok) return fallback;
    const source: ListSource = {
      via: "page",
      note: viaApi.message,
      fromPage: fallback.value.length,
    };
    return { ok: true, value: { rows: fallback.value, source } };
  }
  const api = viaApi.value;
  if (rail === null) {
    const rows = withKnown(api, reads.known);
    const source: ListSource =
      reads.railBlocked === ""
        ? { via: "api+known", note: "", fromPage: rows.length - api.length }
        : { via: "api", note: reads.railBlocked, fromPage: rows.length - api.length };
    return { ok: true, value: { rows, source } };
  }
  const read = await rail();
  if (!read.ok) {
    reads.log("list_rail_failed", { kind: read.kind, message: read.message.slice(0, 200) });
    const note = `the Messenger tab's rail could not be read (${read.message})`;
    const rows = withKnown(api, reads.known);
    const source: ListSource = { via: "api", note, fromPage: rows.length - api.length };
    return { ok: true, value: { rows, source } };
  }
  const rows = mergeRows(api, read.value);
  const source: ListSource = { via: "api+page", note: "", fromPage: countFromPage(api, rows) };
  return { ok: true, value: { rows, source } };
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** "1 … is listed" / "2 … are listed", for chats known from an earlier read of the rail. */
function listed(count: number, what: string): string {
  return `${[String(count), what].filter(Boolean).join(" ")} already known from an earlier read of the rail ${count === 1 ? "is" : "are"} listed`;
}

/** The line for the API's list when the rail was asked for but not read. */
function apiOnlyLine(source: ListSource): string {
  if (source.fromPage === 0) {
    return `Route: Facebook's internal API. End-to-end encrypted chats are not in that API and are missing here: ${source.note}.`;
  }
  const what = source.fromPage === 1 ? "end-to-end encrypted chat" : "end-to-end encrypted chats";
  return `Route: Facebook's internal API. The rail of the Messenger tab was not read: ${source.note}. ${listed(source.fromPage, what)}; others may be missing.`;
}

/** The line a list answer opens with: which road served it, and why another was not taken. */
export function sourceLine(source: ListSource | null): string {
  if (source === null) return "Route: not recorded (this list was read by an older version).";
  if (source.via === "page") {
    return `Route: the left rail of the reader's Messenger tab, because Facebook's internal API failed (${source.note}).`;
  }
  if (source.via === "api") return apiOnlyLine(source);
  if (source.via === "api+known") {
    const known = source.fromPage === 0 ? "none are known yet" : listed(source.fromPage, "");
    return `Route: Facebook's internal API, no Messenger tab opened. End-to-end encrypted chats are not in that API: ${known}. Ask with include_encrypted: true to read the rail in the Messenger tab.`;
  }
  if (source.fromPage === 0) {
    return "Route: Facebook's internal API (the Messenger tab's rail showed no other conversations).";
  }
  return `Route: Facebook's internal API; ${plural(source.fromPage, "conversation")} not in that API (end-to-end encrypted chats) came from the left rail of the reader's Messenger tab.`;
}
