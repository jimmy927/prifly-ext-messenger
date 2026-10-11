/** The plugin running against the fakes: a fake api, a fake Helper, a fake clock, a folder of its own. */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionModule, ExtensionSession, SettingValues } from "@prifly/extension-api";
import * as extension from "../index";
import type { Messenger } from "../messenger";
import { type FakeApi, fakeApi } from "./fake-api";
import { type FakeClock, fakeClock } from "./fake-clock";
import { type FakeHelper, fakeHelper } from "./fake-helper";

// The module is what prifly imports: it must fit the contract as a whole.
export const module: ExtensionModule = extension;

export const SESSION: ExtensionSession = {
  id: "sess-1111",
  title: "Work on booking",
  cwd: "/work",
  state: "running",
};

export type Harness = {
  api: FakeApi;
  helper: FakeHelper;
  clock: FakeClock;
  folder: string;
  messenger: Messenger;
  stop: () => void;
  /** Lets the reads that are running end. */
  settle: () => Promise<void>;
  cleanup: () => Promise<void>;
};

export type Options = {
  pages?: string[];
  status?: Parameters<typeof fakeHelper>[1];
  settings?: SettingValues;
  sessions?: ExtensionSession[];
  folder?: string;
  /** No Helper at all on the api, as on a prifly that predates it. */
  noHelper?: boolean;
  /** What the dice give, 0 to 1; 0.5 makes the poll delay exactly pollMinutes. */
  random?: number;
};

export async function start(options: Options = {}): Promise<Harness> {
  const folder = options.folder ?? (await mkdtemp(join(tmpdir(), "messenger-test-")));
  const helper = fakeHelper(options.pages ?? ["signed-in"], options.status);
  const clock = fakeClock();
  const api = fakeApi({
    folder,
    settings: options.settings ?? { pollMinutes: 5, readRequests: false },
    sessions: options.sessions ?? [SESSION],
    ...(options.noHelper === true ? {} : { helper: helper.helper }),
  });
  const stop = await extension.activateWith(api.api, clock.clock, () => options.random ?? 0.5);
  const messenger = extension.running();
  if (messenger === null) throw new Error("not running");
  const settle = () => messenger.settled();
  await settle();
  return {
    api,
    helper,
    clock,
    folder,
    messenger,
    stop,
    settle,
    cleanup: async () => {
      stop();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
