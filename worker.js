export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname !== "/" ? url.pathname.slice(0, -1) : url.pathname;

    // صفحه اصلی عمومی دنتا
    if (path === "/") {
      const page = await env.ASSETS.fetch(new Request(new URL("/home.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return new Response(page.body, {
        status: page.status,
        statusText: page.statusText,
        headers
      });
    }

    // مسیرهای تمیز صفحات سایت باید صریحاً به فایل HTML متناظر وصل شوند؛
    // در تنظیمات فعلی html_handling خاموش است و /news به‌تنهایی news.html را پیدا نمی‌کند.
    const pageRoutes = {
      "/news": "/news.html",
      "/magazine": "/magazine.html",
      "/about": "/about.html",
      "/register": "/register.html",
      "/calendar": "/calendar.html",
      "/live": "/live.html",
      "/dental-clinics/andisheh": "/andisheh-dentistry.html"
    };

    if (pageRoutes[path]) {
      return env.ASSETS.fetch(new Request(new URL(pageRoutes[path] + url.search, url), request));
    }

    // لینک قدیمی صفحه اصلی
    if (path === "/home") {
      return Response.redirect(new URL("/", url), 302);
    }

    // ورود مدیران
    if (path === "/panel") {
      return Response.redirect(new URL("/index.html", url), 302);
    }

    // جلوگیری از کش شدن صفحه ورود مدیران
    if (path === "/index.html") {
      const response = await env.ASSETS.fetch(new Request(url, {
        method: "GET",
        headers: request.headers
      }));
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    }

    // پنل مدیر ارشد
    if (path === "/super-admin") {
      return env.ASSETS.fetch(new Request(new URL("/super-admin.html" + url.search, url), request));
    }

    if (path === "/api/health") {
      return Response.json({ ok: true, app: "Denta", status: "running" });
    }

    if (path === "/api/config") {
      const supabaseKey = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
      return Response.json({
        supabaseUrl: env.SUPABASE_URL,
        supabaseKey
      }, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store"
        }
      });
    }

    return env.ASSETS.fetch(request);
  }
};
