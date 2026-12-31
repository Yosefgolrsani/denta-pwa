export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname !== "/" ? url.pathname.slice(0, -1) : url.pathname;

    // Retire public Denta Clinic pages from the Khalija site without deleting source files or legacy data.
    // HTTP 410 tells search engines these unrelated Denta pages have been intentionally removed.
    const retiredDentaPaths = new Set([
      "/about", "/about.html",
      "/magazine", "/magazine.html",
      "/register", "/register.html",
      "/news", "/news.html",
      "/calendar", "/calendar.html",
      "/dental-clinics/andisheh", "/andisheh-dentistry.html"
    ]);
    if (retiredDentaPaths.has(path)) {
      return new Response("این صفحه از وب‌سایت خالی‌جا حذف شده است.", {
        status: 410,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow, noarchive"
        }
      });
    }

    // Preview-only allowlist: serve Khalija routes and standalone 3D category SVGs without exposing legacy Denta pages.
    if (env.KHALIJA_PREVIEW_ONLY === "true") {
      const allowedPages = new Set([
        "/", "/khalija-home.html", "/khalija-customer.html",
        "/beauty-appointments.html", "/fitness-appointments.html",
        "/photography-booking.html", "/hotel-reservation.html",
        "/event-services.html", "/education-classes.html",
        "/car-services.html", "/clinic-appointments.html",
        "/other-services.html", "/legal-services.html",
        "/khalija-business-register.html", "/khalija-manager-login.html",
        "/khalija-customer-auth.html",
        "/khalija-business-panel.html", "/khalija-admin.html",
        "/khalija-manifest.webmanifest", "/sitemap.xml",
        "/api/config", "/api/health", "/api/auth/send-sms", "/api/route"
      ]);
      const allowedAssets = new Set([
        "/assets/khalija-brand.css",
        "/assets/khalija-app-icon.svg",
        "/assets/file_00000000df0c8209838f915f6bae8e69.png",
        "/assets/khalija-app-icon-192.png",
        "/assets/khalija-app-icon-512.png",
        "/assets/khalija-logo.svg",
        "/assets/khalija-logo-monochrome.svg"
      ]);
      const isBrandIcon = /^\/assets\/icons\/(?:categories|ui)\/[a-z-]+\.svg$/.test(path);
      if (!allowedPages.has(path) && !allowedAssets.has(path) && !isBrandIcon) {
        return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noarchive" } });
      }
    }

    // Khalija public launch gate: keep public entry points on the Yalda countdown until 20:00 Tehran time.
    // 30 Azar 1405 = 2026-12-21 16:30 UTC (20:00 Asia/Tehran).
    const khalijaOpeningAt = Date.UTC(2026, 11, 21, 16, 30, 0);
    const khalijaPublicPaths = new Set([
      "/", "/khalija-home.html", "/khalija-customer.html", "/khalija-business-register.html"
    ]);
    if (khalijaPublicPaths.has(path) && Date.now() < khalijaOpeningAt) {
      const launch = await env.ASSETS.fetch(new Request(new URL("/khalija-launch.html", url), request));
      const headers = new Headers(launch.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(launch.body, { status: launch.status, statusText: launch.statusText, headers });
    }

    // Supabase Send SMS Hook -> Arianet OTP. Phone auth stays inactive until hook secrets are configured and tested.
    if (path === "/api/auth/send-sms") {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "POST" } });
      }

      try {
        const hookSecret = env.SUPABASE_SEND_SMS_HOOK_SECRET || "";
        const arianetToken = env.ARIANET_API_TOKEN || "";
        if (!hookSecret.startsWith("v1,whsec_") || !arianetToken) {
          console.warn("KHALIJA_SMS_HOOK", "configuration_missing", {
            hookSecretPresent: Boolean(hookSecret),
            hookSecretFormat: hookSecret.startsWith("v1,whsec_"),
            arianetTokenPresent: Boolean(arianetToken)
          });
          return new Response("SMS hook is not configured", { status: 503 });
        }

        const rawBody = await request.text();
        const webhookId = request.headers.get("webhook-id") || "";
        const webhookTimestamp = request.headers.get("webhook-timestamp") || "";
        const webhookSignature = request.headers.get("webhook-signature") || "";
        const timestampNumber = Number(webhookTimestamp);
        if (!webhookId || !webhookSignature || !Number.isFinite(timestampNumber) ||
            Math.abs(Date.now() / 1000 - timestampNumber) > 300) {
          console.warn("KHALIJA_SMS_HOOK", "webhook_headers_invalid", {
            webhookIdPresent: Boolean(webhookId),
            signaturePresent: Boolean(webhookSignature),
            timestampValid: Number.isFinite(timestampNumber),
            timestampWithinFiveMinutes: Number.isFinite(timestampNumber) &&
              Math.abs(Date.now() / 1000 - timestampNumber) <= 300
          });
          return new Response("Invalid webhook", { status: 401 });
        }

        let secretBytes;
        try {
          secretBytes = Uint8Array.from(
            atob(hookSecret.slice("v1,whsec_".length)),
            (char) => char.charCodeAt(0)
          );
        } catch {
          console.error("KHALIJA_SMS_HOOK", "secret_base64_decode_failed");
          return new Response("Invalid webhook secret format", { status: 500 });
        }
        const signingKey = await crypto.subtle.importKey(
          "raw", secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
        );
        const signedContent = new TextEncoder().encode(
          webhookId + "." + webhookTimestamp + "." + rawBody
        );
        const signatureBytes = new Uint8Array(
          await crypto.subtle.sign("HMAC", signingKey, signedContent)
        );
        let binarySignature = "";
        for (const byte of signatureBytes) binarySignature += String.fromCharCode(byte);
        const expectedSignature = btoa(binarySignature);
        const signatures = webhookSignature.split(" ").map((part) => part.split(","));
        const validSignature = signatures.some(([version, value]) => {
          if (version !== "v1" || !value || value.length !== expectedSignature.length) return false;
          let mismatch = 0;
          for (let i = 0; i < value.length; i++) mismatch |= value.charCodeAt(i) ^ expectedSignature.charCodeAt(i);
          return mismatch === 0;
        });
        if (!validSignature) {
          console.warn("KHALIJA_SMS_HOOK", "signature_mismatch", {
            signatureHeaderPresent: Boolean(webhookSignature),
            signatureCandidates: signatures.length,
            expectedSignatureLength: expectedSignature.length
          });
          return new Response("Invalid webhook signature", { status: 401 });
        }
        console.info("KHALIJA_SMS_HOOK", "signature_verified");

        const event = JSON.parse(rawBody);
        const phone = String(event?.user?.phone || "");
        const otp = String(event?.sms?.otp || "");
        let receptor = phone;
        if (/^\+989\d{9}$/.test(phone)) receptor = "0" + phone.slice(3);
        else if (/^989\d{9}$/.test(phone)) receptor = "0" + phone.slice(2);
        if (!/^09\d{9}$/.test(receptor) || !/^\d{4,10}$/.test(otp)) {
          console.warn("KHALIJA_SMS_HOOK", "sms_event_invalid", {
            phonePresent: Boolean(phone),
            otpPresent: Boolean(otp),
            phoneFormatValid: /^09\d{9}$/.test(receptor),
            otpFormatValid: /^\d{4,10}$/.test(otp)
          });
          return new Response("Invalid SMS event", { status: 400 });
        }

        const smsResponse = await fetch("https://api.ariaservice.net/sms/v1/verify/lookup", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + arianetToken,
            "Content-Type": "application/json",
            "Idempotency-Key": webhookId
          },
          body: JSON.stringify({
            receptor,
            template: "KHALIJA_LOGIN_OTP",
            tokens: { code: otp }
          })
        });
        if (!smsResponse.ok) {
          console.error("KHALIJA_SMS_HOOK", "arianet_rejected", { status: smsResponse.status });
          return new Response("SMS provider rejected the request", { status: 502 });
        }
        console.info("KHALIJA_SMS_HOOK", "sms_provider_accepted");
        return Response.json({ ok: true }, { status: 200 });
      } catch (error) {
        console.error("KHALIJA_SMS_HOOK", "unexpected_error", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return new Response("SMS hook failed", { status: 500 });
      }
    }

    // Neshan Directions proxy: keep the Service key on the Worker; never expose it to the browser.
    if (path === "/api/route") {
      if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "GET" } });
      const serviceKey = env.NESHAN_SERVICE_KEY || env["KHALIJA-SERVICE"] || "";
      if (!serviceKey) return Response.json({ error: "route_service_not_configured" }, { status: 503, headers: { "Cache-Control": "no-store" } });
      const origin = url.searchParams.get("origin") || "";
      const destination = url.searchParams.get("destination") || "";
      const type = url.searchParams.get("type") || "car";
      const validPoint = value => {
        const parts = value.split(",").map(Number);
        return parts.length === 2 && parts.every(Number.isFinite) &&
          parts[0] >= -90 && parts[0] <= 90 && parts[1] >= -180 && parts[1] <= 180;
      };
      if (!validPoint(origin) || !validPoint(destination) || !["car", "motorcycle", "foot"].includes(type)) {
        return Response.json({ error: "invalid_route_parameters" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      try {
        const upstream = await fetch("https://api.neshan.org/v4/direction?type=" + encodeURIComponent(type) +
          "&origin=" + encodeURIComponent(origin) + "&destination=" + encodeURIComponent(destination), {
          headers: { "Api-Key": serviceKey, "Accept": "application/json" }
        });
        const body = await upstream.text();
        return new Response(body, { status: upstream.status, headers: {
          "Content-Type": upstream.headers.get("Content-Type") || "application/json",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }});
      } catch (error) {
        console.error("KHALIJA_ROUTE", error instanceof Error ? error.name : "UnknownError");
        return Response.json({ error: "route_upstream_failed" }, { status: 502, headers: { "Cache-Control": "no-store" } });
      }
    }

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

    // Public Khalija category landing URLs may be indexed; the unfiltered search page stays noindex.
    if (path === "/khalija-customer.html") {
      const categoryNames = {
        beauty: "زیبایی و آرایشگاه",
        fitness: "ورزش و تناسب‌اندام",
        photography: "عکاسی",
        travel: "سفر و اقامت",
        events: "رویدادها",
        education: "آموزش",
        "auto-services": "خدمات خودرو",
        "health-clinics": "کلینیک‌ها",
        other: "سایر خدمات",
        "legal-services": "خدمات حقوقی و وکیل"
      };
      const category = url.searchParams.get("category") || "";
      const categoryName = categoryNames[category];
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-customer.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.delete("Content-Length");
      headers.delete("ETag");

      if (request.method === "GET" && categoryName) {
        const canonicalUrl = new URL("/khalija-customer.html", url);
        canonicalUrl.searchParams.set("category", category);
        const description = "جستجوی ظرفیت‌های خالی " + categoryName + " در خالی‌جا؛ کسب‌وکارهای تأییدشده و فرصت‌های آزاد را در شهر خود پیدا کنید.";
        let html = await page.text();
        html = html.replace(/<title>[^<]*<\/title>/i, "<title>" + categoryName + " | ظرفیت‌های خالی خالی‌جا</title>");
        html = html.replace(/<meta name="robots" content="[^"]*">/i, '<meta name="robots" content="index,follow">');
        html = html.replace(/<\/head>/i,
          '<meta name="description" content="' + description + '">' +
          '<link rel="canonical" href="' + canonicalUrl.toString() + '">' +
          "</head>");
        headers.delete("X-Robots-Tag");
        headers.set("Content-Type", "text/html; charset=utf-8");
        return new Response(html, { status: page.status, statusText: page.statusText, headers });
      }

      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // صفحه آزمایش ورود پیامکی خالی‌جا؛ بدون ایندکس و جدا از سایت عمومی.
    if (path === "/khalija-sms-test.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-sms-test.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // پنل مدیریت مرکزی خالی‌جا؛ احراز هویت و مجوز مدیر در خود صفحه و RPC امن بررسی می‌شود.
    if (path === "/khalija-admin.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-admin.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // صفحه مستقل «در حال ساخت» خالی‌جا؛ صفحه تعمیر مشترک دنتا دست‌نخورده می‌ماند.
    if (path === "/khalija-maintenance.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-maintenance.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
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

    // صفحه عمومی خالی‌جا؛ صفحه اصلی باید برای موتورهای جستجو قابل ایندکس باشد.
    if (path === "/" || path === "/khalija-home.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-home.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.delete("X-Robots-Tag");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
    }

    // Only active non-Denta legacy routes remain here; retired Denta routes return HTTP 410 above.
    const pageRoutes = {
      "/live": "/live.html"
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
      let neshanWebKey = env.NESHAN_WEB_KEY || env["KHALIJA-WEB-MAP"] || "";

      // Preview fallback: retrieve only the public Web key from the production config endpoint.
      // The Neshan Service key is never requested, returned, or exposed by this fallback.
      if (!neshanWebKey && env.KHALIJA_PREVIEW_ONLY === "true") {
        try {
          const productionConfigResponse = await fetch("https://denta-clinic.ir/api/config", {
            headers: { "Accept": "application/json" },
            redirect: "follow"
          });
          if (productionConfigResponse.ok) {
            const productionConfig = await productionConfigResponse.json();
            if (typeof productionConfig.neshanWebKey === "string") {
              neshanWebKey = productionConfig.neshanWebKey;
            }
          }
        } catch (error) {
          console.warn("KHALIJA_PREVIEW_CONFIG", "production_public_config_unavailable");
        }
      }

      return Response.json({
        supabaseUrl: env.SUPABASE_URL,
        supabaseKey,
        neshanWebKey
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
