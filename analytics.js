/* Denta privacy-conscious page analytics. Tracking starts only after visitor consent. */
(function () {
  'use strict';
  if (window.__dentaAnalyticsLoaded) return;
  window.__dentaAnalyticsLoaded = true;
  if (/^\/(super-admin|index\.html)(\/|$)/.test(location.pathname)) return;

  const CONSENT_KEY = 'denta_analytics_consent_v1';
  const VISITOR_KEY = 'denta_analytics_visitor_v1';

  function deviceType() {
    const ua = navigator.userAgent || '';
    const platform = navigator.userAgentData && navigator.userAgentData.platform
      ? navigator.userAgentData.platform
      : (navigator.platform || '');
    const touchPoints = Number(navigator.maxTouchPoints || 0);
    const screenWidth = Math.max(
      Number(window.screen && window.screen.width || 0),
      Number(window.screen && window.screen.height || 0)
    );

    // Prefer explicit mobile/tablet browser hints when available.
    if (navigator.userAgentData && navigator.userAgentData.mobile === true) return 'mobile';
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return 'tablet';
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet';
    if (/iPhone|iPod|Mobi/i.test(ua)) return 'mobile';

    // iPadOS may identify itself as a Mac; touch capability helps detect it.
    if (/iPad|MacIntel/i.test(platform) && touchPoints > 1) return 'tablet';

    // A phone can send a desktop user-agent when "Desktop site" is enabled.
    // Use physical screen size plus touch capability as a fallback.
    if (touchPoints > 1 && screenWidth > 0 && screenWidth <= 600) return 'mobile';
    if (touchPoints > 1 && screenWidth > 600 && screenWidth <= 1280) return 'tablet';

    return 'desktop';
  }

  async function track() {
    try {
      let visitorId = localStorage.getItem(VISITOR_KEY);
      if (!visitorId) {
        visitorId = crypto.randomUUID();
        localStorage.setItem(VISITOR_KEY, visitorId);
      }
      const [configResponse] = await Promise.all([fetch('/api/config', { cache: 'no-store' })]);
      if (!configResponse.ok) return;
      const config = await configResponse.json();
      if (!window.supabase) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
      }
      const client = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });
      await client.rpc('denta_track_page_view', {
        p_visitor_id: visitorId,
        p_page_path: location.pathname.slice(0, 180),
        p_device_type: deviceType()
      });
    } catch (error) {
      // Analytics must never interrupt the public website.
    }
  }

  function showConsent() {
    if (localStorage.getItem(CONSENT_KEY)) return;
    const banner = document.createElement('aside');
    banner.dir = 'rtl';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', 'تنظیمات آمار بازدید');
    banner.style.cssText = 'position:fixed;z-index:99999;bottom:14px;left:14px;right:14px;max-width:680px;margin:auto;background:#102d43;color:#fff;padding:16px;border:1px solid #c9a65e;border-radius:16px;box-shadow:0 10px 35px #0005;font:13px/2 Tahoma,Arial,sans-serif';
    banner.innerHTML = '<div style="font-weight:bold;color:#e5c783;margin-bottom:4px">بهبود دنتا با آمار ناشناس</div><div>با اجازه شما، تعداد بازدید صفحات و نوع دستگاه ثبت می‌شود. نام، شماره تماس، نشانی اینترنتی دستگاه و محتوای فرم‌ها ذخیره نمی‌شود.</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button type="button" data-choice="yes" style="border:0;border-radius:9px;padding:9px 14px;background:#d7b875;color:#17384d;font-weight:bold">موافقم</button><button type="button" data-choice="no" style="border:1px solid #9aafbd;border-radius:9px;padding:9px 14px;background:transparent;color:#fff">مخالفم</button></div>';
    banner.addEventListener('click', event => {
      const choice = event.target && event.target.getAttribute('data-choice');
      if (!choice) return;
      localStorage.setItem(CONSENT_KEY, choice);
      banner.remove();
      if (choice === 'yes') track();
    });
    document.body.appendChild(banner);
  }

  function start() {
    const consent = localStorage.getItem(CONSENT_KEY);
    if (consent === 'yes') track();
    else if (!consent) showConsent();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();