export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // صفحه اصلی عمومی دنتا
    if (url.pathname === "/" || url.pathname === "") {
      const page = await env.ASSETS.fetch(new Request(new URL("/home.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return new Response(page.body, {
        status: page.status,
        statusText: page.statusText,
        headers
      });
    }

    // تقویم آنلاین و مناسبت‌ها
    if (url.pathname === "/calendar" || url.pathname === "/calendar/") {
      return env.ASSETS.fetch(new Request(new URL("/calendar.html", url), request));
    }

    // صفحه سئوی دندانپزشکی در اندیشه
    if (url.pathname === "/dental-clinics/andisheh" || url.pathname === "/dental-clinics/andisheh/") {
      return env.ASSETS.fetch(new Request(new URL("/andisheh-dentistry.html", url), request));
    }

    // شبکه سلامت دنتا
    if (url.pathname === "/live" || url.pathname === "/live/") {
      return env.ASSETS.fetch(new Request(new URL("/live.html", url), request));
    }

    // صفحه اخبار پزشکی دنتا
    // از مسیر تمیز /news استفاده می‌کنیم تا با هدایت خودکار فایل‌های HTML حلقه ایجاد نشود.
    if (url.pathname === "/news" || url.pathname === "/news/") {
      return env.ASSETS.fetch(request);
    }

    // ورود مدیران
    if (url.pathname === "/panel" || url.pathname === "/panel/") {
      return Response.redirect(new URL("/index.html", url), 302);
    }

    // جلوگیری از کش شدن صفحه ورود مدیران
    if (url.pathname === "/index.html") {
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
    if (url.pathname === "/super-admin" || url.pathname === "/super-admin/") {
      return env.ASSETS.fetch(request);
    }

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, app: "Denta", status: "running" });
    }

    if (url.pathname === "/api/config") {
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
