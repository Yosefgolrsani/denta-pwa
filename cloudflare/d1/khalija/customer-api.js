// KHALIJA ONLY: guarded browser client for the dedicated Khalija API.
// The origin is deliberately unconfigured until the independent Worker is deployed.
export function resolveKhalijaApiOrigin(configuredOrigin, pageOrigin) {
  if (typeof configuredOrigin !== "string" || !configuredOrigin.trim()) {
    throw new Error("Khalija API origin is not configured.");
  }
  let api;
  let page;
  try {
    api = new URL(configuredOrigin);
    page = new URL(pageOrigin);
  } catch {
    throw new Error("Khalija API origin is invalid.");
  }
  if (api.protocol !== "https:" || api.username || api.password ||
      api.pathname !== "/" || api.search || api.hash ||
      api.origin === page.origin) {
    throw new Error("Khalija API must use a separate HTTPS origin.");
  }
  return api.origin;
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
    credentials: "omit",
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
