// Khalija-only Node.js HTTP host. Not deployed and not connected to Denta.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const MAX_BODY_BYTES = 16 * 1024;
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};
const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)"
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...securityHeaders, "cache-control": "no-store", ...headers });
  res.end(body);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function serveStatic(req, res, staticRoot, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch {
    send(res, 400, "Bad request"); return;
  }
  if (decoded.includes("\\0") || decoded.includes("\\")) {
    send(res, 400, "Bad request"); return;
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const root = resolve(staticRoot);
  const target = resolve(root, relative);
  if (target !== root && !target.startsWith(root + sep)) {
    send(res, 403, "Forbidden"); return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) { send(res, 404, "Not found"); return; }
    const content = await readFile(target);
    send(res, 200, content, {
      "content-type": MIME[extname(target).toLowerCase()] || "application/octet-stream",
      "content-length": content.length
    });
  } catch {
    send(res, 404, "Not found");
  }
}

export function createKhalijaNodeServer({ api, staticDir } = {}) {
  if (typeof api !== "function") throw new TypeError("An isolated Khalija API handler is required.");
  if (typeof staticDir !== "string" || !staticDir.trim()) throw new TypeError("A static asset directory is required.");
  const root = resolve(staticDir);
  return createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host;
      if (typeof hostHeader !== "string" || !/^[a-z0-9.:[\]-]+$/i.test(hostHeader)) {
        send(res, 400, "Bad request"); return;
      }
      const url = new URL(req.url || "/", "http://" + hostHeader);
      if (url.pathname.startsWith("/api/khalija/")) {
        const method = (req.method || "GET").toUpperCase();
        if (!["GET", "POST", "PATCH"].includes(method)) {
          send(res, 405, JSON.stringify({ error: "method_not_allowed" }), {
            "content-type": "application/json; charset=utf-8", allow: "GET, POST, PATCH"
          });
          return;
        }
        let body;
        if (method !== "GET") {
          const raw = await readBody(req);
          if (raw === null) {
            send(res, 413, JSON.stringify({ error: "payload_too_large" }), {
              "content-type": "application/json; charset=utf-8"
            });
            return;
          }
          body = raw;
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (Array.isArray(value)) headers.set(key, value.join(", "));
          else if (value !== undefined) headers.set(key, value);
        }
        const request = new Request(url, {
          method, headers,
          ...(method === "GET" ? {} : { body: body || undefined, duplex: "half" })
        });
        const response = await api(request, {});
        const responseBody = Buffer.from(await response.arrayBuffer());
        const responseHeaders = Object.fromEntries(response.headers.entries());
        send(res, response.status, responseBody, responseHeaders);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method not allowed", { allow: "GET, HEAD" });
        return;
      }
      await serveStatic(req, res, root, url.pathname);
    } catch {
      if (!res.headersSent) send(res, 500, "Internal server error");
      else res.destroy();
    }
  });
}
