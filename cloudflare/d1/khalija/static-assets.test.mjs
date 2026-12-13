import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../");
const publicRoot = path.join(repoRoot, "public-khalija");

async function filesUnder(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    const relative = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) result.push(...await filesUnder(path.join(directory, entry.name), relative));
    else result.push(relative);
  }
  return result.sort();
}

test("Khalija public asset tree contains only reviewed frontend files", async () => {
  const files = await filesUnder(publicRoot);
  const allowed = new Set([
    ".assetsignore", "index.html", "khalija-customer.html", "khalija-preview.html", "khalija-install.html",
    "khalija-manager-login.html", "khalija-business-register.html",
    "khalija-manager-panel-v2.html", "khalija-business-bookings-d1.html",
    "khalija-admin-d1.html", "khalija-invite.html", "khalija-icon.svg",
    "khalija-mascot.svg", "khalija-manifest.webmanifest", "khalija-sw.js",
    "cloudflare/d1/khalija/customer-api.js",
    "cloudflare/d1/khalija/customer-adapters.js"
  ]);
  assert.deepEqual(files.filter(file => !allowed.has(file)), []);
  assert.ok(files.includes("index.html"));
  assert.ok(!files.some(file => /(?:\.sql$|\.test\.|\.jsonc$|\.map$|secret|\.env)/i.test(file)));
});

test("root entry and named customer page are identical and use same-origin D1 modules", async () => {
  const [index, customer] = await Promise.all([
    readFile(path.join(publicRoot, "index.html"), "utf8"),
    readFile(path.join(publicRoot, "khalija-customer.html"), "utf8")
  ]);
  assert.equal(index, customer);
  assert.match(index, /const configuredOrigin=location\.origin/);
  assert.match(index, /\.\/cloudflare\/d1\/khalija\/customer-api\.js/);
  assert.match(index, /apiPost\(fetch,apiOrigin,endpoint,payload,location\.origin\)/);
  assert.match(index, /KHALIJA_BOOKING_PATHS/);
  assert.doesNotMatch(index, /supabase|\.rpc\s*\(/i);
});

test("manifest and service worker use the Khalija root scope and avoid caching API data", async () => {
  const manifest = JSON.parse(await readFile(path.join(publicRoot, "khalija-manifest.webmanifest"), "utf8"));
  const sw = await readFile(path.join(publicRoot, "khalija-sw.js"), "utf8");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.match(sw, /request\.mode === "navigate"/);
  assert.match(sw, /PUBLIC_STATIC_SET\.has\(url\.pathname\)/);
  assert.doesNotMatch(sw, /api\/khalija/);
});
