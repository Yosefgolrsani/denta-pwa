// KHALIJA ONLY: isolated API router skeleton for Cloudflare Workers.
// Not imported by worker.js yet. No D1 binding, auth provider, or production route is connected.
const MAX_BODY_BYTES = 16 * 1024;
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

const ROUTES = [
  ["GET", /^\/api\/khalija\/health$/],
  ["GET", /^\/api\/khalija\/categories$/],
  ["GET", /^\/api\/khalija\/search\/services$/],
  ["GET", /^\/api\/khalija\/search\/lodging$/],
  ["POST", /^\/api\/khalija\/auth\/otp\/request$/],
  ["POST", /^\/api\/khalija\/auth\/otp\/verify$/],
  ["POST", /^\/api\/khalija\/auth\/login$/],
  ["POST", /^\/api\/khalija\/auth\/logout$/],
  ["GET", /^\/api\/khalija\/auth\/me$/],
  ["POST", /^\/api\/khalija\/businesses$/],
  ["GET", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+$/],
  ["PATCH", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+$/],
  ["GET", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+\/(services|availability|lodging-units|bookings|members)$/],
  ["POST", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+\/(services|availability|lodging-units|members)$/],
  ["PATCH", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+\/(services|availability|lodging-units|members)\/[A-Za-z0-9_-]+$/],
  ["PATCH", /^\/api\/khalija\/businesses\/[A-Za-z0-9_-]+\/location$/],
  ["POST", /^\/api\/khalija\/bookings\/(service|lodging)$/],
  ["PATCH", /^\/api\/khalija\/bookings\/[A-Za-z0-9_-]+\/status$/],
  ["POST", /^\/api\/khalija\/reports$/],
  ["GET", /^\/api\/khalija\/admin\/(dashboard|businesses|bookings|availability|members|reports|audit-logs)$/],
  ["PATCH", /^\/api\/khalija\/admin\/(businesses|bookings|members|reports)\/[A-Za-z0-9_-]+\/(review|status|role)$/]
];

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers }
  });
}

async function readJsonBody(request) {
  const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { error: json({ error: "unsupported_media_type" }, 415) };

  const length = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return { error: json({ error: "payload_too_large" }, 413) };
  }

  if (!request.body) return { error: json({ error: "invalid_json" }, 400) };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return { error: json({ error: "payload_too_large" }, 413) };
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { body: JSON.parse(source) };
  } catch {
    return { error: json({ error: "invalid_json" }, 400) };
  }
}

export function createKhalijaApi({ db = null, handlers = {}, maxBodyBytes = MAX_BODY_BYTES } = {}) {
  if (maxBodyBytes !== MAX_BODY_BYTES) {
    throw new TypeError("The Khalija API body limit is fixed at 16 KiB.");
  }

  return async function handleKhalijaApi(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (!path.startsWith("/api/khalija/")) return json({ error: "not_found" }, 404);

    const method = request.method.toUpperCase();
    const route = ROUTES.find(([allowedMethod, pattern]) => allowedMethod === method && pattern.test(path));
    if (!route) {
      const pathExists = ROUTES.some(([, pattern]) => pattern.test(path));
      return json({ error: pathExists ? "method_not_allowed" : "not_found" },
        pathExists ? 405 : 404,
        pathExists ? { allow: ROUTES.filter(([, pattern]) => pattern.test(path)).map(([m]) => m).filter((m, i, a) => a.indexOf(m) === i).join(", ") } : {});
    }

    if (method !== "GET") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return json({ error: "origin_not_allowed" }, 403);
    }

    let body;
    if (method !== "GET") {
      const parsed = await readJsonBody(request);
      if (parsed.error) return parsed.error;
      body = parsed.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ error: "invalid_json_object" }, 400);
      }
    }

    const handler = handlers[method + " " + path] || handlers[method + " " + route[1].source];
    if (!handler) {
      if (path === "/api/khalija/health" && method === "GET") {
        return json({ ok: true, service: "khalija-api", state: "skeleton_only" });
      }
      return json({ error: "not_implemented" }, 501);
    }

    try {
      // The router never discovers or falls back to another database. A handler
      // receives only the explicitly injected Khalija DB (which may be null).
      const result = await handler({ request, url, path, method, body, db, env });
      if (result instanceof Response) return result;
      return json(result ?? { ok: true });
    } catch {
      return json({ error: "internal_error" }, 500);
    }
  };
}
