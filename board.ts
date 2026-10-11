/**
 * What the chooser "From a Messenger conversation…" shows: one setup row when something stands
 * between the reader and their chats, otherwise a board of Unread, Recent and (when the setting is
 * on) Message requests. The launcher's glow carries the same words while a setup row applies.
 */

import type { LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import { threadUrl } from "./format";
import type { Messenger } from "./messenger";
import type { Problem } from "./problem";
import type { ThreadRow } from "./results";

export const LAUNCH_ID = "conversation";
export const SHOW_IGNORED = "view:ignored";
export const REFRESH = "view:refresh";

/** The glow on the launcher: warning while a setup row applies, off otherwise. */
export function syncFlag(m: Messenger): void {
  const problem = m.problem();
  m.api.flag(LAUNCH_ID, problem === null ? null : { tone: "warning", hint: problem.title });
}

function setupRow(problem: Problem): LaunchChoice[] {
  return [{ key: problem.key, title: problem.title, detail: problem.detail, tone: "warning" }];
}

function matches(row: ThreadRow, words: string): boolean {
  const haystack = `${row.name} ${row.snippet}`.toLowerCase();
  return words.split(/\s+/).every((word) => haystack.includes(word));
}

function card(m: Messenger, row: ThreadRow, ignored: boolean, url: string): LaunchChoice {
  const sessions = m.sessionsOf(row.id);
  const detail = [row.snippet, row.at].filter((part) => part !== "").join(" · ");
  const choice: LaunchChoice = {
    key: row.id,
    title: row.name,
    group: row.folder === "requests" ? "requests" : row.unread ? "unread" : "recent",
    people: [row.name],
    tone: row.unread ? "info" : "muted",
    url,
    actions: [
      { id: "open", label: "Open in Messenger" },
      ignored
        ? { id: "unignore", label: "Show on the board again" }
        : { id: "ignore", label: "Never start a session from this" },
    ],
  };
  if (detail !== "") choice.detail = detail;
  if (sessions.length === 0) return choice;
  return {
    ...choice,
    started: true,
    input: {
      title: "Already a session. Type “again” to start another one anyway.",
      placeholder: "again",
    },
  };
}

function viewRows(m: Messenger): LaunchChoice[] {
  const count = m.state.ignored.filter((id) => m.row(id) !== undefined).length;
  const toggle: LaunchChoice = m.showIgnored
    ? { key: SHOW_IGNORED, title: "Back to the board", group: "prifly", tone: "muted" }
    : {
        key: SHOW_IGNORED,
        title: `Show ignored conversations (${count})`,
        group: "prifly",
        detail: "Conversations you said never to start a session from.",
        tone: "muted",
      };
  return [
    {
      key: REFRESH,
      title: "Read again now",
      group: "prifly",
      detail: "Looks at your conversations again.",
      tone: "muted",
    },
    toggle,
  ];
}

/** The board, or the one setup row; reads once first when the cache has gone cold. */
export async function choices(m: Messenger, query: string): Promise<LaunchChoice[] | LaunchBoard> {
  await m.ensureFresh().catch(() => undefined);
  syncFlag(m);
  const problem = m.problem();
  if (problem !== null) return setupRow(problem);
  if (m.state.readAt === 0) {
    return setupRow({
      key: "setup:retry",
      title: "Could not read your Messenger yet",
      detail: `${m.lastError || "No answer from the browser yet."} Picking this tries again.`,
      opensTab: false,
    });
  }
  const words = query.trim().toLowerCase();
  const ignored = new Set(m.state.ignored);
  const requests = m.readRequests();
  const rows = m.state.threads
    .filter((row) => ignored.has(row.id) === m.showIgnored)
    .filter((row) => row.folder === "inbox" || requests)
    .filter((row) => matches(row, words));
  return {
    columns: [
      { id: "unread", name: "Unread" },
      { id: "recent", name: "Recent" },
      ...(requests ? [{ id: "requests", name: "Message requests" }] : []),
    ],
    items: rows.map((row) => card(m, row, ignored.has(row.id), threadUrl(row.id, row.e2ee))),
    actions: viewRows(m),
  };
}
