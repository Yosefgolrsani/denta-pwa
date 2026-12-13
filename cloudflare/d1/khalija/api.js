// KHALIJA ONLY: isolated API router for the dedicated Khalija Worker.
// It receives only the explicitly injected KHALIJA_DB binding; missing handlers fail closed with 501.
const MAX_BODY_BYTES = 16 * 1024;
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

// Each route has a stable handler ID. Dynamic path values are passed as params;
// handlers should still validate every value and authorize every private operation.
const ROUTES = [
  { id: "health", method: "GET", pattern: /^\/api\/khalija\/health$/ },
  { id: "categories", method: "GET", pattern: /^\/api\/khalija\/categories$/ },
  { id: "search_services", method: "GET", pattern: /^\/api\/khalija\/search\/services$/ },
  { id: "search_lodging", method: "GET", pattern: /^\/api\/khalija\/search\/lodging$/ },
  { id: "auth_otp_request", method: "POST", pattern: /^\/api\/khalija\/auth\/otp\/request$/ },
  { id: "auth_otp_verify", method: "POST", pattern: /^\/api\/khalija\/auth\/otp\/verify$/ },
  { id: "auth_login", method: "POST", pattern: /^\/api\/khalija\/auth\/login$/ },
  { id: "auth_logout", method: "POST", pattern: /^\/api\/khalija\/auth\/logout$/ },
  { id: "auth_me", method: "GET", pattern: /^\/api\/khalija\/auth\/me$/ },
  { id: "business_create", method: "POST", pattern: /^\/api\/khalija\/businesses$/ },
  { id: "member_invite_accept", method: "POST", pattern: /^\/api\/khalija\/member-invites\/accept$/ },
  { id: "business_get", method: "GET", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)$/ },
  { id: "business_update", method: "PATCH", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)$/ },
  { id: "business_collection_get", method: "GET", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)\/(services|availability|lodging-units|bookings|lodging-bookings|members)$/ },
  { id: "business_collection_create", method: "POST", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)\/(services|availability|lodging-units|members)$/ },
  { id: "business_item_update", method: "PATCH", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)\/(services|availability|lodging-units|members)\/([A-Za-z0-9_-]+)$/ },
  { id: "business_location_update", method: "PATCH", pattern: /^\/api\/khalija\/businesses\/([A-Za-z0-9_-]+)\/location$/ },
  { id: "service_booking_create", method: "POST", pattern: /^\/api\/khalija\/bookings\/service$/ },
  { id: "lodging_booking_create", method: "POST", pattern: /^\/api\/khalija\/bookings\/lodging$/ },
  { id: "booking_status_update", method: "PATCH", pattern: /^\/api\/khalija\/bookings\/([A-Za-z0-9_-]+)\/status$/ },
  { id: "report_create", method: "POST", pattern: /^\/api\/khalija\/reports$/ },
  { id: "admin_dashboard", method: "GET", pattern: /^\/api\/khalija\/admin\/dashboard$/ },
  { id: "admin_collection", method: "GET", pattern: /^\/api\/khalija\/admin\/(businesses|bookings|availability|members|reports|audit-logs|admins)$/ },
  { id: "admin_item_update", method: "PATCH", pattern: /^\/api\/khalija\/admin\/(businesses|bookings|members|reports|admins)\/([A-Za-z0-9_-]+)\/(review|status|role)$/ }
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

  const rawLength = request.headers.get("content-length");
  if (rawLength !== null && (!/^\d+$/.test(rawLength) || Number(rawLength) > MAX_BODY_BYTES)) {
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
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (!path.startsWith("/api/khalija/")) return json({ error: "not_found" }, 404);

    const method = request.method.toUpperCase();
    const pathMatches = ROUTES.map(route => ({ route, match: path.match(route.pattern) }))
      .filter(entry => entry.match);
    if (!pathMatches.length) return json({ error: "not_found" }, 404);
    const matched = pathMatches.find(entry => entry.route.method === method);
    if (!matched) {
      const allowed = [...new Set(pathMatches.map(entry => entry.route.method))].sort().join(", ");
      return json({ error: "method_not_allowed" }, 405, { allow: allowed });
    }
    const { route, match } = matched;

    if (method !== "GET") {
      // Browser write requests must carry the exact same-origin Origin header.
      // Authentication and CSRF-token validation remain mandatory in real handlers.
      const origin = request.headers.get("origin");
      if (!origin || origin !== url.origin) return json({ error: "origin_not_allowed" }, 403);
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

    const params = match.slice(1);
    const handlerKey = route.id === "admin_item_update" ? route.id : route.id + (params[1] ? "_" + params[1] : "");
    const handler = handlers[method + " " + path] || handlers[handlerKey] || handlers[route.id];
    if (!handler) {
      if (path === "/api/khalija/health" && method === "GET") {
        return json({ ok: true, service: "khalija-api", state: "skeleton_only" });
      }
      return json({ error: "not_implemented" }, 501);
    }

    try {
      // The router never discovers or falls back to another database. A handler
      // receives only the explicitly injected Khalija DB (which may be null).
      const result = await handler({ request, url, path, method, body, params, db, env });
      if (result instanceof Response) return result;
      return json(result ?? { ok: true });
    } catch {
      return json({ error: "internal_error" }, 500);
    }
  };
}
