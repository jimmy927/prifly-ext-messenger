/** The one line Settings → Extensions shows for this plugin (`api.status`). */

import type { Problem } from "./problem";
import type { State } from "./state";

export const NOT_CHECKED =
  "Not checked yet: asks Facebook only when a session uses a Messenger tool";

/** "14:02": the local time of day, as the status line shows when a tool call last read. */
export function timeOfDay(ms: number): string {
  const at = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/**
 * "Connected through Chrome 154 · 12 conversations · checked 14:02", or what is in the way ("Enter
 * your Messenger PIN in the Helper's tab"). Drawn only from what tool calls already read; before
 * the first one it says nothing was asked.
 */
export function statusLine(problem: Problem | null, browser: string, state: State): string {
  if (problem !== null) return problem.title;
  if (state.readAt === 0) return NOT_CHECKED;
  const count = state.threads.length;
  const through = browser === "" ? "your browser" : browser;
  return `Connected through ${through} · ${count} conversation${count === 1 ? "" : "s"} · checked ${timeOfDay(state.readAt)}`;
}
