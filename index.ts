/**
 * Facebook Messenger, in prifly: what prifly imports. A toolbox for sessions: they list and read the
 * reader's conversations and send messages the reader confirms on a card. Everything goes through the
 * prifly Helper in the reader's own signed-in browser, never through Meta's public API. See README.md
 * and docs/page-notes.md.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { type Clock, realClock } from "./clock";
import { createHelper } from "./helper";
import { Messenger } from "./messenger";
import { loadState } from "./state";
import { messengerTools } from "./tools";

let current: Messenger | null = null;

/** The running plugin, for the tests to look inside. */
export function running(): Messenger | null {
  return current;
}

export async function activate(api: ExtensionApi): Promise<() => void> {
  return await activateWith(api, realClock, Math.random);
}

/** `activate` with the clock and the dice given, which is how the tests move time by hand. */
export async function activateWith(
  api: ExtensionApi,
  clock: Clock,
  random: () => number,
): Promise<() => void> {
  const state = await loadState(api.folder);
  const messenger = new Messenger(api, createHelper(api), state, clock, random);
  current = messenger;
  api.tools?.register(messengerTools(() => current));
  const stop = messenger.start();
  api.log("activated", { threads: state.threads.length });
  return () => {
    stop();
    current = null;
  };
}
