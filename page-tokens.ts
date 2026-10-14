/**
 * Page code (see `page-fns.ts` for the rules it follows): the tokens a request to Facebook's internal
 * API needs, read in the reader's tab. It only reads: no click, no navigation, no fetch.
 */

import type { Table } from "./selectors";

/**
 * tokens: `fb_dtsg`, `lsd`, the signed-in user's id, and the doc id this page itself uses for each
 * query name it is given. Read through the page's own module system (`window.require`), else from
 * its inline JSON. A doc id is found only when the page's bundle has that query loaded.
 */
export function pageTokens(doc: Document, _t: Table, a: { version: string; docNames: string[] }) {
  const win = doc.defaultView as (Window & { require?: unknown }) | null;
  const need = (name: string): unknown => {
    try {
      return typeof win?.require === "function"
        ? (win.require as (n: string) => unknown)(name)
        : null;
    } catch {
      return null;
    }
  };
  let source: string | null = null;
  const scan = (pattern: RegExp): string => {
    source =
      source ??
      Array.from(doc.querySelectorAll('script[type="application/json"]'))
        .map((el) => el.textContent ?? "")
        .join("\n");
    return pattern.exec(source)?.[1] ?? "";
  };
  const field = (name: string, key: string): string => {
    const found = need(name) as Record<string, unknown> | null;
    const value = found?.[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  const fbDtsg =
    field("DTSGInitialData", "token") || scan(/"DTSGInitialData",\[\],\{"token":"([^"]+)"/);
  const lsd = field("LSD", "token") || scan(/"LSD",\[\],\{"token":"([^"]+)"/);
  const userId = field("CurrentUserInitialData", "USER_ID") || scan(/"USER_ID":"([0-9]+)"/);
  const docIds: Record<string, string> = {};
  for (const name of a.docNames) {
    const operation = need(`${name}_facebookRelayOperation`);
    const params = need(`${name}$Parameters`) as { params?: { id?: unknown } } | null;
    const id = typeof operation === "string" ? operation : params?.params?.id;
    if (typeof id === "string" || typeof id === "number") docIds[name] = String(id);
  }
  return { version: a.version, fb_dtsg: fbDtsg, lsd, userId, docIds };
}
