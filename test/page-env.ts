/**
 * Runs the exact code strings `page.ts` makes against a happy-dom page, the way the tab would: the
 * string sees `document` as its global. Nothing here is a browser; no network, no headless anything.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

export const FIXTURES = join(import.meta.dir, "fixtures");

export function html(name: string): string {
  return readFileSync(join(FIXTURES, "html", `${name}.html`), "utf8");
}

export function pageEnv(
  body: string,
  url = "https://www.facebook.com/messages/",
  lang = "en",
): Window {
  const window = new Window({ url });
  window.document.documentElement.setAttribute("lang", lang);
  window.document.body.innerHTML = body;
  return window;
}

/** Evaluates a code string with `document` bound to the window's, and awaits its value. */
export async function runCode(code: string, window: Window): Promise<unknown> {
  const evaluate = new Function("document", `return (${code});`);
  return await evaluate(window.document);
}
