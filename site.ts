/**
 * The sign-in probe and the tokens, from one plain GET of facebook.com/messages/ sent with the
 * browser's cookies (`helper.fetch`): no tab. The answer's final URL, its body and the `c_user`
 * cookie say whether the reader is signed in, and the body holds the tokens a request to Facebook's
 * internal API needs. UNVERIFIED against live Facebook (docs/page-notes.md).
 */

import type { HelperFetchRequest } from "@prifly/extension-api";
import type { Fetched } from "./helper";
import { type Creds, classify, ORIGIN } from "./web";

export const SITE_URL = `${ORIGIN}/messages/`;
/** The cookie that names the signed-in user; the Helper hands it back with the answer. */
export const USER_COOKIE = "c_user";

export function siteRequest(): HelperFetchRequest {
  return {
    url: SITE_URL,
    method: "GET",
    headers: { accept: "text/html,application/xhtml+xml" },
    redirect: "follow",
  };
}

/** What the fetched page says: the reader's tokens, or which page state is in the way. */
export type SiteRead =
  | { state: "signed-in"; creds: Creds }
  | { state: "signed-out" | "checkpoint" };

export type SiteParse = { ok: true; value: SiteRead } | { ok: false; message: string };

/** `"DTSGInitialData",[],{"token":"…"}`, else `"dtsg":{"token":"…"}`. */
const DTSG = [
  /"DTSGInitialData",\s*\[\s*\],\s*\{\s*"token":\s*"([^"]+)"/,
  /"dtsg":\s*\{\s*"token":\s*"([^"]+)"/,
];
const LSD = [/"LSD",\s*\[\s*\],\s*\{\s*"token":\s*"([^"]+)"/, /"lsd":\s*"([^"]+)"/];
/** A signed-out page says `"USER_ID":"0"`. */
const USER_ID = [
  /"USER_ID":\s*"([0-9]+)"/,
  /"actorID":\s*"([0-9]+)"/,
  /"ACCOUNT_ID":\s*"([0-9]+)"/,
];

function first(body: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const found = pattern.exec(body)?.[1];
    if (found !== undefined && found !== "") return found;
  }
  return "";
}

function userOf(reply: Fetched): string {
  // A page that says the user is 0 is a login page, whatever cookie was left behind.
  if (/"USER_ID":\s*"0"/.test(reply.body)) return "";
  const cookie = reply.cookies[USER_COOKIE] ?? "";
  if (/^[0-9]+$/.test(cookie) && cookie !== "0") return cookie;
  const id = first(reply.body, USER_ID);
  return id === "0" ? "" : id;
}

/**
 * Reads the answer to `siteRequest`. A redirect to /login or /checkpoint/ (the final URL), a login
 * form, or no user at all is signed out or a checkpoint; a failed or unreadable answer is `ok: false`
 * with the words for the tool, never a guess.
 */
export function parseSite(reply: Fetched): SiteParse {
  const kind = classify(reply);
  if (kind === "signed-out" || kind === "checkpoint") return { ok: true, value: { state: kind } };
  if (kind === "rate-limited") {
    return { ok: false, message: "Facebook answered 429 (slow down) to the Messenger page." };
  }
  if (kind === "failed") {
    return { ok: false, message: `Facebook answered ${reply.status} to the Messenger page.` };
  }
  const userId = userOf(reply);
  if (userId === "") return { ok: true, value: { state: "signed-out" } };
  const fbDtsg = first(reply.body, DTSG);
  const lsd = first(reply.body, LSD);
  if (fbDtsg === "" || lsd === "") {
    return {
      ok: false,
      message: `Facebook's Messenger page (${reply.status}) did not hold the tokens this plugin reads (${fbDtsg === "" ? "fb_dtsg" : "lsd"} missing).`,
    };
  }
  return { ok: true, value: { state: "signed-in", creds: { fbDtsg, lsd, userId } } };
}
