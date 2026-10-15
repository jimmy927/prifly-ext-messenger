/**
 * The sign-in probe and the tokens, read from saved facebook.com/messages/ answers (invented, in
 * test/fixtures/html/facebook-*.html; nothing here touches the network).
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetched } from "../helper";
import { parseSite, siteRequest } from "../site";
import { SITE_PAGES, sitePage } from "./fake-graph";
import { FIXTURES } from "./page-env";

function fetched(state: string, more: Partial<Fetched> = {}): Fetched {
  const page = sitePage(state);
  return {
    status: 200,
    url: page.url ?? "",
    body: page.body,
    cookies: page.cookies ?? {},
    ...more,
  };
}

function saved(name: string): string {
  return readFileSync(join(FIXTURES, "html", `${name}.html`), "utf8");
}

test("the request is a plain GET of the Messenger page that follows redirects", () => {
  expect(siteRequest()).toMatchObject({
    url: "https://www.facebook.com/messages/",
    method: "GET",
    redirect: "follow",
  });
});

test("a signed-in page gives fb_dtsg, lsd and the user from the c_user cookie", () => {
  expect(parseSite(fetched("signed-in"))).toEqual({
    ok: true,
    value: {
      state: "signed-in",
      creds: { fbDtsg: "dtsg-token", lsd: "lsd-token", userId: "9000" },
    },
  });
});

test("without the cookie the user comes from the page's USER_ID, else its actorID", () => {
  const noCookie = parseSite(fetched("signed-in", { cookies: {} }));
  expect(noCookie).toMatchObject({ ok: true, value: { creds: { userId: "9000" } } });
  const actor = parseSite({
    status: 200,
    url: "https://www.facebook.com/messages/",
    body: saved("facebook-signed-in-actor"),
    cookies: {},
  });
  expect(actor).toEqual({
    ok: true,
    value: {
      state: "signed-in",
      creds: { fbDtsg: "AQHk:dtsg-from-key:36", lsd: "lsd-from-key", userId: "9000" },
    },
  });
});

test("a redirect to the login page is signed out, from the final URL", () => {
  expect(SITE_PAGES["signed-out"]?.url).toContain("/login/");
  expect(parseSite(fetched("signed-out"))).toEqual({ ok: true, value: { state: "signed-out" } });
});

test("a login form served at /messages/ itself (no redirect, no cookie, user 0) is signed out", () => {
  const body = saved("facebook-signed-out");
  const read = parseSite({
    status: 200,
    url: "https://www.facebook.com/messages/",
    body,
    cookies: {},
  });
  expect(read).toEqual({ ok: true, value: { state: "signed-out" } });
  // Even a stale c_user of 0 does not make it signed in.
  expect(
    parseSite({
      status: 200,
      url: "https://www.facebook.com/messages/",
      body,
      cookies: { c_user: "0" },
    }),
  ).toEqual({ ok: true, value: { state: "signed-out" } });
});

test("a login page served with a leftover c_user cookie is still signed out", () => {
  const body = saved("facebook-signed-out");
  const read = parseSite({
    status: 200,
    url: "https://www.facebook.com/messages/",
    body,
    cookies: { c_user: "9000" },
  });
  expect(read).toEqual({ ok: true, value: { state: "signed-out" } });
});

test("a page with no user and no tokens at all is signed out, not an error", () => {
  const read = parseSite({
    status: 200,
    url: "https://www.facebook.com/messages/",
    body: "<html><body>Hi</body></html>",
    cookies: {},
  });
  expect(read).toEqual({ ok: true, value: { state: "signed-out" } });
});

test("a redirect to /checkpoint/ is a checkpoint, even with the user's cookie", () => {
  expect(parseSite(fetched("checkpoint"))).toEqual({ ok: true, value: { state: "checkpoint" } });
});

test("a signed-in user whose page has no token is a failure that names what is missing", () => {
  const body = saved("facebook-signed-in").replace(
    /"DTSGInitialData",\[\],\{"token":"[^"]+"\},258\],/,
    "",
  );
  const read = parseSite({ ...fetched("signed-in"), body });
  expect(read).toMatchObject({ ok: false });
  expect(read.ok === false && read.message).toContain("fb_dtsg missing");
  const noLsd = saved("facebook-signed-in").replace(/\["LSD",\[\],\{"token":"[^"]+"\},323\],/, "");
  const second = parseSite({ ...fetched("signed-in"), body: noLsd });
  expect(second.ok === false && second.message).toContain("lsd missing");
});

test("a non-200 answer is a failure with its status, never a sign-in state", () => {
  const server = parseSite(fetched("signed-in", { status: 500 }));
  expect(server).toEqual({ ok: false, message: "Facebook answered 500 to the Messenger page." });
  const slow = parseSite(fetched("signed-in", { status: 429 }));
  expect(slow.ok === false && slow.message).toContain("429");
  const missing = parseSite(fetched("signed-in", { status: 404 }));
  expect(missing.ok === false && missing.message).toContain("404");
});
