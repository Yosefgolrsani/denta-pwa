// KHALIJA ONLY: same-origin browser client for the isolated Khalija Worker.
export function resolveKhalijaApiOrigin(configuredOrigin, pageOrigin) {
  let page;
  let configured;
  try {
    page = new URL(pageOrigin);
    configured = configuredOrigin && String(configuredOrigin).trim()
      ? new URL(configuredOrigin, page.origin)
      : page;
  } catch {
    throw new Error("Khalija API origin is invalid.");
  }
  if (page.protocol !== "https:" || configured.protocol !== "https:" ||
      page.username || page.password || configured.username || configured.password ||
      configured.pathname !== "/" || configured.search || configured.hash ||
      configured.origin !== page.origin) {
    throw new Error("Khalija API must use the same HTTPS origin as the page.");
  }
  return page.origin;
}

export function buildKhalijaApiUrl(origin, path, params = {}, pageOrigin) {
  const base = resolveKhalijaApiOrigin(origin, pageOrigin);
  if (typeof path !== "string" || !/^\/(?:api\/khalija\/(?:categories|search\/(?:services|lodging)))$/.test(path)) {
    throw new Error("Khalija public endpoint is not allowed.");
  }
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      url.searchParams.set(key, String(value).trim());
    }
  }
  return url.toString();
}

export async function khalijaGetJson(fetchImpl, origin, path, params = {}, pageOrigin) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const url = buildKhalijaApiUrl(origin, path, params, pageOrigin);
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error"
  });
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("application/json")) throw new Error("Khalija API returned a non-JSON response.");
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(typeof data?.error === "string" ? data.error : "Khalija API request failed.");
    error.status = response.status;
    throw error;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Khalija API response is invalid.");
  }
  return data;
}

export const KHALIJA_BOOKING_PATHS = Object.freeze({
  service: "/api/khalija/bookings/service",
  lodging: "/api/khalija/bookings/lodging"
});

export function buildKhalijaBookingUrl(origin, path, pageOrigin) {
  const base = resolveKhalijaApiOrigin(origin, pageOrigin);
  if (!Object.values(KHALIJA_BOOKING_PATHS).includes(path)) {
    throw new Error("Khalija booking endpoint is not allowed.");
  }
  return new URL(path, base).toString();
}

export async function khalijaPostJson(fetchImpl, origin, path, body, pageOrigin) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new TypeError("A JSON object body is required.");
  }
  const url = buildKhalijaBookingUrl(origin, path, pageOrigin);
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error"
  });
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("application/json")) throw new Error("Khalija API returned a non-JSON response.");
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(typeof data?.error === "string" ? data.error : "Khalija API request failed.");
    error.status = response.status;
    throw error;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Khalija API response is invalid.");
  }
  return data;
}

export const KHALIJA_API_PATHS = Object.freeze({
  categories: "/api/khalija/categories",
  services: "/api/khalija/search/services",
  lodging: "/api/khalija/search/lodging"
});
