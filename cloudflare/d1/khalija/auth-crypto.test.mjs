import test from "node:test";
import assert from "node:assert/strict";
import { createSessionMaterial, createSessionCookie, clearSessionCookie, readSessionCookie, verifyCsrfToken, sha256Hex } from "./auth-crypto.js";

test("session material uses opaque random tokens and stores hashes", async () => {
  const value = await createSessionMaterial();
  assert.match(value.sessionToken, /^[A-Za-z0-9_-]{43}$/);
  assert.match(value.csrfToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(value.sessionToken, value.csrfToken);
  assert.equal(value.sessionTokenHash, await sha256Hex(value.sessionToken));
  assert.equal(value.csrfTokenHash, await sha256Hex(value.csrfToken));
});

test("CSRF validation compares token to stored digest", async () => {
  const value = await createSessionMaterial();
  assert.equal(await verifyCsrfToken(value.csrfToken, value.csrfTokenHash), true);
  assert.equal(await verifyCsrfToken("A".repeat(43), value.csrfTokenHash), false);
  assert.equal(await verifyCsrfToken(value.csrfToken, "invalid"), false);
});

test("cookie flags and parser enforce secure host-only session cookie", async () => {
  const value = await createSessionMaterial();
  const cookie = createSessionCookie(value.sessionToken);
  assert.match(cookie, /^__Host-khalija_session=/);
  assert.match(cookie, /; Path=\//);
  assert.match(cookie, /; HttpOnly/);
  assert.match(cookie, /; Secure/);
  assert.match(cookie, /; SameSite=Lax/);
  assert.doesNotMatch(cookie, /Domain=/i);
  assert.match(clearSessionCookie(), /Max-Age=0/);
  const request = new Request("https://khalija.test/", { headers: { cookie: "__Host-khalija_session=" + value.sessionToken } });
  assert.equal(readSessionCookie(request), value.sessionToken);
  const duplicate = new Request("https://khalija.test/", { headers: { cookie: "__Host-khalija_session=" + value.sessionToken + "; __Host-khalija_session=" + value.sessionToken } });
  assert.equal(readSessionCookie(duplicate), null);
});

test("cookie lifetime and token format are bounded", async () => {
  const value = await createSessionMaterial();
  assert.throws(() => createSessionCookie(value.sessionToken, 0), /lifetime/);
  assert.throws(() => createSessionCookie(value.sessionToken, 700000), /lifetime/);
  assert.throws(() => createSessionCookie("invalid"), /token/);
});
