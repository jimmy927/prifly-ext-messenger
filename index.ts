/**
 * Facebook Messenger, in prifly: what prifly imports. Your own Messenger is read and written in your
 * own signed-in Facebook tab through the prifly Helper (`api.helper`), never through Meta's API.
 * "From a Messenger conversation…" lays the conversations out; the tools let a session read them and
 * draft replies the reader approves. See README.md and docs/page-notes.md.
 */

import type {
  ActionPicked,
  ExtensionApi,
  Launch,
  LaunchBoard,
  LaunchChoice,
  LaunchItem,
} from "@prifly/extension-api";
import { action as runAction } from "./actions";
import { choices as boardChoices, syncFlag } from "./board";
import { showChips } from "./chips";
import { createHelper } from "./helper";
import { launched as linkLaunched, open as readOpen, launch as startLaunch } from "./launch";
import { type Clock, Messenger, realClock } from "./messenger";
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
  const messenger = new Messenger(api, createHelper(api), state, clock, random, {
    changed: () => {
      showChips(messenger);
      syncFlag(messenger);
    },
  });
  current = messenger;
  api.tools?.register(messengerTools(() => current));
  api.onSettings?.(() => messenger.settingsChanged());
  const stop = messenger.start();
  messenger.changed();
  api.log("activated", { threads: state.threads.length, drafts: state.drafts.length });
  return () => {
    stop();
    current = null;
  };
}

function here(): Messenger {
  if (current === null) throw new Error("The Messenger extension is not running");
  return current;
}

/** The setup row, or the board of conversations narrowed by what the reader typed. */
export async function choices(
  _launchId: string,
  query: string,
): Promise<LaunchChoice[] | LaunchBoard> {
  return await boardChoices(here(), query);
}

/** One conversation, read. */
export async function open(_launchId: string, key: string): Promise<LaunchItem> {
  return await readOpen(here(), key);
}

/** The session a picked conversation starts. */
export async function launch(
  _launchId: string,
  key: string,
  input: string,
  how?: { again: boolean },
): Promise<Launch> {
  return await startLaunch(here(), key, input, how?.again === true);
}

/** The session it became. */
export async function launched(_launchId: string, key: string, sessionId: string): Promise<void> {
  await linkLaunched(here(), key, sessionId);
}

/** A menu item of a board card or a chip. */
export async function action(
  key: string,
  actionId: string,
  _picked?: ActionPicked,
): Promise<string> {
  return await runAction(here(), key, actionId);
}
