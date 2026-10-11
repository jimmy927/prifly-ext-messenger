/** What the menus do, on a board card, on a linked conversation's chip and on a waiting reply's chip. */

import { CONV_PREFIX, UNLINK_PREFIX } from "./chips";
import { DRAFT_PREFIX, discardDraft, fillDraft } from "./drafts";
import type { Messenger } from "./messenger";

async function ignore(m: Messenger, id: string, on: boolean): Promise<string> {
  const name = m.row(id)?.name ?? "The conversation";
  const rest = m.state.ignored.filter((each) => each !== id);
  m.state.ignored = on ? [...rest, id] : rest;
  await m.save();
  m.changed();
  return on
    ? `“${name}” is off the board. “Show ignored conversations” at the end brings it back.`
    : `“${name}” is back on the board.`;
}

async function unlink(m: Messenger, id: string, sessionId: string): Promise<string> {
  const rest = (m.state.links[id] ?? []).filter((each) => each !== sessionId);
  if (rest.length > 0) m.state.links[id] = rest;
  else delete m.state.links[id];
  await m.save();
  m.changed();
  return `Unlinked “${m.row(id)?.name ?? "the conversation"}” from the session.`;
}

/** The menu item `actionId` of the item `key`; what it returns is said to the reader. */
export async function action(m: Messenger, key: string, actionId: string): Promise<string> {
  if (key.startsWith(DRAFT_PREFIX)) {
    const id = key.slice(DRAFT_PREFIX.length);
    if (actionId === "fill") return await fillDraft(m, id);
    if (actionId === "discard") return await discardDraft(m, id);
    throw new Error(`Nothing to do for ${actionId}`);
  }
  const id = key.startsWith(CONV_PREFIX) ? key.slice(CONV_PREFIX.length) : key;
  if (actionId === "open") return await m.openTab(id);
  if (actionId === "ignore" || actionId === "unignore")
    return await ignore(m, id, actionId === "ignore");
  if (actionId.startsWith(UNLINK_PREFIX))
    return await unlink(m, id, actionId.slice(UNLINK_PREFIX.length));
  throw new Error(`Nothing to do for ${actionId}`);
}
