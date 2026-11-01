import { afterEach, expect, test } from "bun:test";
import { FULL_SIZE_MAX } from "../photos";
import { IMAGE_BLOB, PHOTO_THREAD, photoRedirect } from "./fake-graph";
import { HelperError } from "./fake-helper";
import { type Harness, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const FULL = "https://scontent-arn2-1.xx.fbcdn.net/v/t1.15752-9/full_n.jpg?oh=03_x&oe=6B0EC245";

async function started(thread: unknown = PHOTO_THREAD): Promise<Harness> {
  const harness = await start();
  harness.helper.answerFetch("MessengerGraphQLThreadFetcher", { body: JSON.stringify(thread) });
  return harness;
}

function previewLines(out: string): string[] {
  return out.split("\n").filter((line) => line.startsWith("[picture: "));
}

test("without the flag a read asks nothing more, shows previews and lists the video", async () => {
  h = await started();
  const out = await h.api.callTool("messenger_thread", { id: "1002" });
  expect(h.helper.fetches("photo.full")).toEqual([]);
  expect(previewLines(out)).toHaveLength(2);
  expect(previewLines(out).join("")).toContain("stp=dst-jpg_s720x720");
  expect(out).not.toContain("Full-size pictures");
  // Not a claim of the original size, even though the API gave it.
  expect(out).not.toContain("2048×1365");
  expect(out).toMatch(/\[video: https:\/\/scontent[^\s]*\.mp4\?[^\s]* \(9 s\)\]/);
});

test("with full_size_pictures each picture's ServerRedirect URL replaces its preview", async () => {
  h = await started();
  h.helper.answerFetch("photo.full", { body: photoRedirect(FULL) });
  const out = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(previewLines(out)).toEqual([
    `[picture: ${FULL} (2048×1365)]`,
    `[picture: ${FULL} (2048×1365)]`,
  ]);
  expect(out).toContain("Full-size pictures: 2 of 2 now have their original-size URL.");
  expect(out).toContain("Route: Facebook's internal API. Not end-to-end encrypted.");
  const photos = h.helper.fetches("photo.full");
  // Newest first, one request per picture, in the paced API lane, retried only as a safe read.
  expect(photos.map((p) => new URL(p.request.url).searchParams.get("photo_id"))).toEqual([
    "222",
    "111",
  ]);
  const [first] = photos;
  const url = new URL(first?.request.url ?? "");
  expect(url.origin + url.pathname).toBe("https://www.facebook.com/mercury/attachments/photo/");
  expect(url.searchParams.get("__a")).toBe("1");
  expect(url.searchParams.get("fb_dtsg")).not.toBeNull();
  expect(url.searchParams.get("jazoest")).not.toBeNull();
  expect(url.searchParams.get("lsd")).not.toBeNull();
  expect(first?.request).toMatchObject({ method: "GET", redirect: "manual" });
  expect(first?.options).toMatchObject({ retry: "safe", site: "facebook.com:api" });
});

test("a 404 leaves the previews, is said in one line, and the next picture is still asked", async () => {
  h = await started();
  h.helper.answerFetch("photo.full", { status: 404, body: "Not Found" });
  const out = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(previewLines(out).join("")).toContain("stp=dst-jpg_s720x720");
  expect(previewLines(out).join("")).not.toContain("(2048×1365)");
  expect(out).toContain(
    "Full-size pictures: 0 of 2 now have their original-size URL, 2 stayed previews (Facebook's photo endpoint answered 404).",
  );
  expect(h.helper.fetches("photo.full")).toHaveLength(2);
});

test("an opaque or HTML answer reads as no full-size URL and never throws", async () => {
  h = await started();
  h.helper.answerFetch("photo.full", { status: 0, body: "" });
  const opaque = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(opaque).toContain("2 stayed previews (Facebook's photo endpoint answered with a redirect");
  h.helper.answerFetch("photo.full", { body: "<html><body>Hello</body></html>" });
  const html = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(html).toContain(
    "2 stayed previews (Facebook's photo endpoint answered without a full-size URL)",
  );
  expect(previewLines(html)).toHaveLength(2);
});

test("a failure that is not a plain not-found stops the asking, and the read still answers", async () => {
  h = await started();
  h.helper.answerFetch("photo.full", { status: 429, body: "slow down" });
  const limited = await h.api.callTool("messenger_thread", {
    id: "1002",
    full_size_pictures: true,
  });
  expect(h.helper.fetches("photo.full")).toHaveLength(1);
  expect(limited).toContain("2 stayed previews (Facebook's photo endpoint answered 429)");
  expect(previewLines(limited)).toHaveLength(2);
  h.helper.answerFetch("photo.full", () => {
    throw new HelperError("offline");
  });
  const lost = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(h.helper.fetches("photo.full")).toHaveLength(2);
  expect(lost).toContain("Full-size pictures: 0 of 2");
  expect(previewLines(lost)).toHaveLength(2);
});

test("a signed-out answer stops the asking and says the reader is signed out", async () => {
  h = await started();
  h.helper.answerFetch("photo.full", {
    url: "https://www.facebook.com/login/?next=x",
    body: "<html>login</html>",
  });
  const out = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(h.helper.fetches("photo.full")).toHaveLength(1);
  expect(out).toContain("2 stayed previews (");
  expect(out).toContain("Sign in to Facebook");
});

test("at most FULL_SIZE_MAX pictures are asked, the newest first, and the line says so", async () => {
  const nodes = Array.from({ length: FULL_SIZE_MAX + 5 }, (_, i) => ({
    __typename: "UserMessage",
    message_sender: { id: "1004" },
    timestamp_precise: String(1760100000000 + i * 1000),
    message: { text: `m${i}` },
    blob_attachments: [{ ...IMAGE_BLOB, legacy_attachment_id: String(1000 + i) }],
  }));
  const thread = {
    data: { message_thread: { ...PHOTO_THREAD.data.message_thread, messages: { nodes } } },
  };
  h = await started(thread);
  h.helper.answerFetch("photo.full", { body: photoRedirect(FULL) });
  const out = await h.api.callTool("messenger_thread", {
    id: "1002",
    max: 100,
    full_size_pictures: true,
  });
  const asked = h.helper.fetches("photo.full");
  expect(asked).toHaveLength(FULL_SIZE_MAX);
  expect(new URL(asked[0]?.request.url ?? "").searchParams.get("photo_id")).toBe(
    String(1000 + FULL_SIZE_MAX + 4),
  );
  expect(out).toContain(
    `Full-size pictures: ${FULL_SIZE_MAX} of ${FULL_SIZE_MAX + 5} now have their original-size URL, 5 stayed previews (only the newest ${FULL_SIZE_MAX} were asked).`,
  );
});

test("an end-to-end encrypted chat is read in the tab and the flag is ignored", async () => {
  h = await start();
  h.messenger.state.e2ee = ["1001"];
  h.helper.answer("thread", {
    version: "2026-10-b",
    name: "Ada Lovelace",
    e2ee: true,
    messages: [{ from: "Ada Lovelace", at: "14:00", text: "Hi", images: [{ src: "blob:x" }] }],
  });
  const out = await h.api.callTool("messenger_thread", { id: "1001", full_size_pictures: true });
  expect(h.helper.fetches("photo.full")).toEqual([]);
  expect(out).toContain(
    "Full-size pictures: not asked, since this chat was read in the Messenger tab.",
  );
});

test("a picture without an id is not asked about and stays a preview", async () => {
  h = await start();
  const out = await h.api.callTool("messenger_thread", { id: "1002", full_size_pictures: true });
  expect(h.helper.fetches("photo.full")).toEqual([]);
  expect(out).toContain(
    "Full-size pictures: 0 of 1 now have their original-size URL, 1 stayed previews (some pictures came without an id).",
  );
});
