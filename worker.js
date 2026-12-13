export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.endsWith("/") && url.pathname !== "/" ? url.pathname.slice(0, -1) : url.pathname;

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

        const contentType = request.headers.get("content-type") || "";
        const contentLength = Number(request.headers.get("content-length") || "0");
        if (!contentType.toLowerCase().includes("application/json")) {
          return new Response("Unsupported Media Type", { status: 415 });
        }
        if (Number.isFinite(contentLength) && contentLength > 32768) {
          return new Response("Request body too large", { status: 413 });
        }
        if (!request.body) {
          return new Response("Empty request body", { status: 400 });
        }
        const reader = request.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          totalBytes += part.value.byteLength;
          if (totalBytes > 32768) {
            await reader.cancel();
            return new Response("Request body too large", { status: 413 });
          }
          chunks.push(part.value);
        }
        const bodyBytes = new Uint8Array(totalBytes);
        let bodyOffset = 0;
        for (const chunk of chunks) {
          bodyBytes.set(chunk, bodyOffset);
          bodyOffset += chunk.byteLength;
        }
        const rawBody = new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes);
        const webhookId = request.headers.get("webhook-id") || "";
        const webhookTimestamp = request.headers.get("webhook-timestamp") || "";
        const webhookSignature = request.headers.get("webhook-signature") || "";
        if (webhookId.length > 200 || webhookSignature.length > 4096) {
          return new Response("Invalid webhook headers", { status: 400 });
        }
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

    // فرم ثبت کسب‌وکار خالی‌جا؛ ثبت واقعی از RPC امن khalija_register_business انجام می‌شود.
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

    // صفحه جستجو و درخواست رزرو مشتری خالی‌جا؛ خصوصی و بدون ایندکس، سایت عمومی همچنان در تعمیر می‌ماند.
    if (path === "/khalija-customer.html") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-customer.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.delete("Content-Length");
      headers.delete("ETag");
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
      headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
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

    // صفحه اصلی نسخه آزمایشی خالی‌جا؛ بدون ایندکس و با اتصال‌های ناقص در حالت fail-closed.
    // این تغییر فقط در شاخه پیش‌نمایش است و سایت اصلی/حالت تعمیر تولید را تغییر نمی‌دهد.
    if (path === "/") {
      const page = await env.ASSETS.fetch(new Request(new URL("/khalija-customer.html", url), request));
      const headers = new Headers(page.headers);
      headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      headers.set("Referrer-Policy", "no-referrer");
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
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

    // Khalija uses dedicated credentials only; never fall back to the shared Denta Supabase project.
    if (path === "/api/khalija-config") {
      const supabaseKey = env.KHALIJA_SUPABASE_PUBLISHABLE_KEY || env.KHALIJA_SUPABASE_ANON_KEY;
      if (!env.KHALIJA_SUPABASE_URL || !supabaseKey) {
        return new Response(JSON.stringify({ error: "Khalija backend is not configured yet." }), {
          status: 503,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
      return Response.json({
        supabaseUrl: env.KHALIJA_SUPABASE_URL,
        supabaseKey
      }, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store"
        }
      });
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
