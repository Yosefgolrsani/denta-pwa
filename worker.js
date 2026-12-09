export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname !== "/" ? url.pathname.slice(0, -1) : url.pathname;

    // پیش‌نمایش عمومیِ بدون ایندکس خالی‌جا؛ صفحه اصلی و حالت تعمیر را تغییر نمی‌دهد.
    if (path === "/khalija-preview.html") {
      const preview = await env.ASSETS.fetch(new Request(new URL("/khalija-preview.html", url), request));
      const headers = new Headers(preview.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(preview.body, { status: preview.status, statusText: preview.statusText, headers });
    }

    // فرم ثبت کسب‌وکار خالی‌جا؛ فقط پیش‌نمایش است و هنوز به سامانه ثبت‌نام متصل نیست.
    if (path === "/khalija-business-register.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-business-register.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // صفحه ورود مدیران خالی‌جا با ایمیل و رمز عبور Supabase Auth.
    if (path === "/khalija-manager-login.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-manager-login.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // پیش‌نمایش پنل کسب‌وکار خالی‌جا؛ بدون ورود واقعی و بدون اتصال به داده‌ها.
    if (path === "/khalija-business-panel.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-business-panel.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // حالت تعمیر موقت: صفحات سایت نمایش داده نمی‌شوند؛ API و فایل‌های ثابت برای حفظ سرویس باقی می‌مانند.
    if (!path.startsWith("/api/") && path !== "/api" && path !== "/maintenance.html" && !/\.(?:svg|png|jpe?g|webp|gif|ico|css|js|woff2?|ttf|webmanifest)$/i.test(path)) {
      const maintenance = await env.ASSETS.fetch(new Request(new URL("/maintenance.html", url), request));
      const headers = new Headers(maintenance.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(maintenance.body, { status: 503, statusText: "Service Unavailable", headers });
    }

    const withPreviewAnalytics = async (response) => {
      if (!response || !response.headers.get("content-type")?.includes("text/html")) return response;
      const html = await response.text();
      if (html.includes('/analytics.js')) return new Response(html, response);
      const updated = html.replace(/<\/body>/i, '<script src="/analytics.js" defer></script>\n</body>');
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      headers.delete("ETag");
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.set("Referrer-Policy", "no-referrer");
      return new Response(updated, { status: response.status, statusText: response.statusText, headers });
    };

    // پیش‌نمایش خصوصی صفحه اصلی؛ دسترسی فقط با Secret تنظیم‌شده در Cloudflare
    if (path === "/__preview-home") {
      const suppliedToken = url.searchParams.get("key") || "";
      const expectedToken = env.DENTA_PREVIEW_TOKEN || "";
      if (!expectedToken || suppliedToken.length !== expectedToken.length || suppliedToken !== expectedToken) {
        return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const preview = await env.ASSETS.fetch(new Request(new URL("/home.html", url), request));
      const headers = new Headers(preview.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.set("Referrer-Policy", "no-referrer");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return withPreviewAnalytics(new Response(preview.body, { status: preview.status, statusText: preview.statusText, headers }));
    }

    const withAnalytics = async (response, currentPath) => {
      if (!response || !response.headers.get("content-type")?.includes("text/html")) return response;
      if (["/super-admin", "/super-admin.html", "/index.html"].includes(currentPath)) return response;
      const html = await response.text();
      if (html.includes('/analytics.js')) return new Response(html, response);
      const updated = html.replace(/<\/body>/i, '<script src="/analytics.js" defer></script>\n</body>');
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      headers.delete("ETag");
      headers.set("Cache-Control", "no-store");
      return new Response(updated, { status: response.status, statusText: response.statusText, headers });
    };

    // صفحه اصلی عمومی دنتا
    if (path === "/") {
      const page = await env.ASSETS.fetch(new Request(new URL("/home.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return withAnalytics(new Response(page.body, { status: page.status, statusText: page.statusText, headers }), path);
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
      const page = await env.ASSETS.fetch(new Request(new URL(pageRoutes[path] + url.search, url), request));
      return withAnalytics(page, path);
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
      return Response.json({ ok: true, app: "Khalija Denta", status: "running" });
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

    const response = await env.ASSETS.fetch(request);
    return withAnalytics(response, path);
  }
};
