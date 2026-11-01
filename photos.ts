/**
 * Full-size pictures: the preview URL of each picture of an unencrypted chat swapped for its
 * original, asked of `fullPicture` (`web.ts`, UNVERIFIED in 2026) one picture at a time. The
 * requests go through `ask`, which is the API lane, so they are paced like the other API reads.
 */

import type { Read } from "./list";
import type { Answered } from "./messenger";
import type { ThreadRead } from "./results";
import { fullPicture, type Recipe } from "./web";

/** The most pictures one `messenger_thread` asks the photo endpoint about. */
export const FULL_SIZE_MAX = 40;

/** How many pictures got their full-size URL and how many stayed previews, and why. */
export type FullSize = { full: number; previews: number; why: string };

/** One request through the API lane. */
export type Ask = (recipe: Recipe<string>) => Promise<Read<Answered>>;

type Asked = string | { why: string; stop: boolean };

/** One photo's full-size URL, or why there is none and whether to stop asking. */
async function askOne(ask: Ask, photoId: string): Promise<Asked> {
  const recipe = fullPicture(photoId);
  const sent = await ask(recipe);
  if (!sent.ok) return { why: sent.message, stop: true };
  const { reply, creds, kind } = sent.value;
  if (reply.status === 404) return { why: "Facebook's photo endpoint answered 404", stop: false };
  if (kind !== "ok") {
    return { why: `Facebook's photo endpoint answered ${reply.status}`, stop: true };
  }
  const found = recipe.parse(reply.body, creds);
  if (found !== null) return found;
  // A redirect that was not followed reads as status 0 (opaque) or 3xx.
  const redirected = reply.status === 0 || (reply.status >= 300 && reply.status < 400);
  const why = redirected
    ? "Facebook's photo endpoint answered with a redirect, which is not followed"
    : "Facebook's photo endpoint answered without a full-size URL";
  return { why, stop: false };
}

/**
 * Swaps the preview of each picture with an id for its original-size URL, newest first, at most
 * `FULL_SIZE_MAX`. A plain "not found" or an answer with no URL leaves that preview and goes on;
 * any other failure (signed out, checkpoint, rate limit, a failed request) stops the asking.
 * Never throws.
 */
export async function fullSize(read: ThreadRead, ask: Ask): Promise<FullSize> {
  const photos = read.messages
    .flatMap((message) => message.images)
    .filter((picture) => picture.kind !== "video" && picture.src !== "");
  const askable = photos.filter((picture) => picture.id !== undefined).reverse();
  const result: FullSize = { full: 0, previews: photos.length, why: "" };
  const reasons = new Set<string>();
  for (const picture of askable.slice(0, FULL_SIZE_MAX)) {
    const asked = await askOne(ask, picture.id ?? "").catch(
      (caught): Asked => ({ why: String(caught), stop: true }),
    );
    if (typeof asked === "string") {
      picture.src = asked;
      picture.full = true;
      result.full++;
      result.previews--;
      continue;
    }
    reasons.add(asked.why);
    if (asked.stop) break;
  }
  if (askable.length > FULL_SIZE_MAX) reasons.add(`only the newest ${FULL_SIZE_MAX} were asked`);
  if (photos.length > askable.length) reasons.add("some pictures came without an id");
  result.why = [...reasons].join("; ");
  return result;
}
