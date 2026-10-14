/**
 * What stands between the reader and their conversations right now, as a line for a tool's error and
 * for the status line. The plugin never answers a checkpoint or a PIN itself.
 *
 * A PIN prompt blocks only the end-to-end encrypted chats, which are read in the page: the list and
 * the unencrypted chats go through Facebook's API and still work.
 */

import type { Readiness } from "./helper";
import type { ProbeState } from "./results";

export type ProblemKey = "helper" | "user-scripts" | "sign-in" | "checkpoint" | "pin";

export type Problem = {
  key: ProblemKey;
  /** One line, also the status line. */
  title: string;
  detail: string;
};

const HELPER: Problem = {
  key: "helper",
  title: "Set up the prifly Helper",
  detail:
    "Messenger is read in your own browser through the prifly Helper: install it in Chrome or Edge and pair it in Settings → Browser Helper.",
};

const SCRIPTS: Problem = {
  key: "user-scripts",
  title: "Switch on user scripts for the prifly Helper",
  detail:
    "In your browser, open the Helper on the extensions page and switch on Allow user scripts.",
};

export const PIN: Problem = {
  key: "pin",
  title: "Enter your Messenger PIN in the Helper's tab",
  detail:
    "End-to-end encrypted chats can be read only once you type the PIN of your encrypted chats in the Messenger tab yourself. prifly never does.",
};

const BY_ACCESS: Record<ProbeState, Problem | null> = {
  "signed-in": null,
  "signed-out": {
    key: "sign-in",
    title: "Sign in to Facebook in your browser",
    detail:
      "Sign in to facebook.com in the browser the Helper is paired with, however you normally do.",
  },
  checkpoint: {
    key: "checkpoint",
    title: "Facebook wants you to confirm it is you",
    detail: "Answer Facebook's check in your browser yourself. prifly never answers it.",
  },
  "pin-needed": PIN,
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

/** What a request Facebook refused as signed out says when no page state is known yet. */
export const PROBLEM_FALLBACK: Problem = {
  key: "sign-in",
  title: "Sign in to Facebook in your browser",
  detail: "Facebook did not take the request.",
};

/** What a send says when the message may or may not have gone out. */
export const NOT_KNOWN =
  "It is not known whether the message went out. Read the conversation before sending again.";
