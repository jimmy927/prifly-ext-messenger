/** The one line Settings → Extensions shows for this plugin (`api.status`). */

import type { Problem } from "./problem";
import type { State } from "./state";

/**
 * "Connected through Chrome 154 · 12 conversations", or what is in the way ("Enter your Messenger
 * PIN in the Helper's tab"). "" before anything is known, which leaves the description showing.
 */
export function statusLine(problem: Problem | null, browser: string, state: State): string {
  if (problem !== null) return problem.title;
  if (state.readAt === 0) return "";
  const count = state.threads.length;
  const through = browser === "" ? "your browser" : browser;
  return `Connected through ${through} · ${count} conversation${count === 1 ? "" : "s"}`;
}
