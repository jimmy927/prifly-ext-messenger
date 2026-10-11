/** The chips: a conversation on each session linked to it, and a reply waiting on the session that wrote it. */

import type { Decoration } from "@prifly/extension-api";
import { CHIP_ICON, draftChip } from "./drafts";
import { short, threadUrl } from "./format";
import type { Messenger } from "./messenger";

export const CONV_PREFIX = "conv:";
export const UNLINK_PREFIX = "unlink:";

function linkChip(m: Messenger, id: string, sessionId: string): Decoration {
  const row = m.row(id);
  const name = row?.name ?? id;
  const url = threadUrl(id, row?.e2ee ?? false);
  return {
    key: `${CONV_PREFIX}${id}`,
    icon: CHIP_ICON,
    label: short(name, 30),
    tone: row?.unread === true ? "info" : "muted",
    details: [
      `Messenger: ${name}`,
      row === undefined ? "" : `${row.snippet}${row.at === "" ? "" : ` · ${row.at}`}`,
      url,
    ].filter((line) => line !== ""),
    url,
    actions: [
      { id: "open", label: "Open in Messenger" },
      { id: `${UNLINK_PREFIX}${sessionId}`, label: "Unlink" },
    ],
  };
}

/** Replaces everything the plugin shows: one chip per linked conversation, one per waiting reply. */
export function showChips(m: Messenger): void {
  const bySession: Record<string, Decoration[]> = {};
  const add = (sessionId: string, chip: Decoration) => {
    bySession[sessionId] = [...(bySession[sessionId] ?? []), chip];
  };
  for (const id of Object.keys(m.state.links)) {
    for (const sessionId of m.sessionsOf(id)) add(sessionId, linkChip(m, id, sessionId));
  }
  for (const draft of m.state.drafts) add(draft.session, draftChip(m, draft));
  m.api.show(bySession, []);
}
