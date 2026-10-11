/**
 * What stands between the reader and their conversations right now, as the one setup row the
 * chooser shows and the hint on the launcher's glow. The plugin never answers a checkpoint or a PIN
 * itself: the row only brings the tab to the front.
 */

import type { Readiness } from "./helper";
import type { ProbeState } from "./results";

export type SetupKey =
  | "setup:helper"
  | "setup:user-scripts"
  | "setup:sign-in"
  | "setup:checkpoint"
  | "setup:pin"
  | "setup:retry";

export type Problem = {
  key: SetupKey;
  title: string;
  detail: string;
  /** Picking the row brings the Messenger tab to the front. */
  opensTab: boolean;
};

export const SETUP_KEYS: readonly string[] = [
  "setup:helper",
  "setup:user-scripts",
  "setup:sign-in",
  "setup:checkpoint",
  "setup:pin",
  "setup:retry",
];

const HELPER: Problem = {
  key: "setup:helper",
  title: "Set up the prifly Helper",
  detail:
    "Messenger is read in your own browser tab through the prifly Helper: install it in Chrome or Edge and pair it in Settings → Browser Helper.",
  opensTab: false,
};

const SCRIPTS: Problem = {
  key: "setup:user-scripts",
  title: "Switch on user scripts for the prifly Helper",
  detail:
    "In your browser, open the Helper on the extensions page and switch on Allow user scripts, then open this again.",
  opensTab: false,
};

const BY_ACCESS: Record<ProbeState, Problem | null> = {
  "signed-in": null,
  "signed-out": {
    key: "setup:sign-in",
    title: "Sign in to Messenger in your browser",
    detail: "Picking this opens Messenger in your browser; sign in there however you normally do.",
    opensTab: true,
  },
  checkpoint: {
    key: "setup:checkpoint",
    title: "Messenger wants you to confirm it is you",
    detail:
      "Picking this opens the tab; answer Facebook's check yourself. prifly never answers it.",
    opensTab: true,
  },
  "pin-needed": {
    key: "setup:pin",
    title: "Enter your Messenger PIN in the browser",
    detail:
      "Picking this opens the tab; type the PIN of your encrypted chats yourself. prifly never does.",
    opensTab: true,
  },
};

export function problemOf(readiness: Readiness, access: ProbeState | "unknown"): Problem | null {
  if (readiness === "no-user-scripts") return SCRIPTS;
  if (readiness !== "ready") return HELPER;
  return access === "unknown" ? null : BY_ACCESS[access];
}

/** A line saying why Messenger cannot be read, for a tool's error. */
export function whyNot(problem: Problem): string {
  return `${problem.title}. ${problem.detail}`;
}
