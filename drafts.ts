/**
 * Replies a session drafted. `messenger_send` only stores one and puts a chip on the calling
 * session; nothing reaches Messenger until the reader clicks "Put this reply in Messenger", which
 * fills the composer of the thread's tab. The reader presses Enter themselves: this plugin never
 * sends. The session is told by `api.prompt` how it went.
 */

import type { Decoration } from "@prifly/extension-api";
import { threadUrl } from "./format";
import type { Messenger } from "./messenger";
import type { Draft } from "./state";

/** Chip icons: `message-circle` is not one of prifly's yet, so the chip uses `link` until it is. */
export const CHIP_ICON = "link";

export const DRAFT_PREFIX = "draft:";
const MOST_DRAFTS = 20;
export const MAX_TEXT = 4000;

export function draftChip(m: Messenger, draft: Draft): Decoration {
  const url = threadUrl(draft.thread, m.row(draft.thread)?.e2ee ?? false);
  return {
    key: `${DRAFT_PREFIX}${draft.id}`,
    icon: CHIP_ICON,
    label: `Reply to ${draft.name}`,
    tone: "warning",
    details: [
      `A reply a session wrote to ${draft.name}; nothing is sent until you do it.`,
      draft.text,
    ],
    url,
    actions: [
      {
        id: "fill",
        label: "Put this reply in Messenger",
        confirm: `${draft.text}\n\nThis goes into the message box of ${draft.name}'s conversation; you press Enter yourself.`,
      },
      { id: "discard", label: "Discard", destructive: true },
    ],
  };
}

/** Stores a reply for the reader to approve; the same text twice from a session is one draft. */
export async function createDraft(
  m: Messenger,
  session: string,
  thread: string,
  text: string,
): Promise<Draft> {
  const same = m.state.drafts.find(
    (d) => d.session === session && d.thread === thread && d.text === text,
  );
  if (same !== undefined) return same;
  const draft: Draft = {
    id: crypto.randomUUID().slice(0, 8),
    session,
    thread,
    name: m.row(thread)?.name ?? thread,
    text,
    at: m.now(),
  };
  m.state.drafts = [...m.state.drafts, draft].slice(-MOST_DRAFTS);
  await m.save();
  m.changed();
  return draft;
}

function find(m: Messenger, id: string): Draft {
  const draft = m.state.drafts.find((d) => d.id === id);
  if (draft === undefined)
    throw new Error("That reply is no longer waiting: it was already used or discarded.");
  return draft;
}

async function drop(m: Messenger, draft: Draft): Promise<void> {
  m.state.drafts = m.state.drafts.filter((d) => d.id !== draft.id);
  await m.save();
  m.changed();
}

/** The reader approved: the text goes into the composer, and the session hears whether it did. */
export async function fillDraft(m: Messenger, id: string): Promise<string> {
  const draft = find(m, id);
  const result = await m.fillComposer(draft.thread, draft.text);
  if (!result.filled) {
    await m.api.prompt(
      draft.session,
      `The reader approved your reply to ${draft.name}, but it could not be put in the Messenger box (${result.reason || "no reason given"}). Nothing was sent. The reply is still waiting on your chip.`,
    );
    throw new Error(
      `Could not put the reply in Messenger: ${result.reason || "the message box was not found"}.${
        result.reason.includes("lost")
          ? " Check the message box before trying again: the text may be in it."
          : ""
      }`,
    );
  }
  await drop(m, draft);
  await m.api.prompt(
    draft.session,
    `Your reply to ${draft.name} is now in the Messenger message box, waiting for the reader to press Enter. It is not sent yet; do not assume it was.`,
  );
  return `The reply to ${draft.name} is in the message box. Press Enter in Messenger to send it.`;
}

export async function discardDraft(m: Messenger, id: string): Promise<string> {
  const draft = find(m, id);
  await drop(m, draft);
  await m.api.prompt(
    draft.session,
    `The reader discarded your draft reply to ${draft.name}. Nothing was sent.`,
  );
  return `Discarded the reply to ${draft.name}.`;
}
