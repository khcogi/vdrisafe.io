// Shared top bar for every page: mark + name + links + light/dark theme toggle.
// Replaces each page's own link row. Local-only pages are hidden on a public server.
(() => {
  const PAGES = [
    ['/vdrisafe.io/', 'Trình diễn'], ['https://harper-newfoundland-overview-liked.trycloudflare.com/annotate', 'Gán nhãn', 1], ['/vdrisafe.io/truc-tiep/', 'Dashcam → 3D/4D'],
    ['https://harper-newfoundland-overview-liked.trycloudflare.com/eval', 'Tập test', 1], ['https://harper-newfoundland-overview-liked.trycloudflare.com/canary', 'Canary', 1], ['https://harper-newfoundland-overview-liked.trycloudflare.com/pipeline', 'Dữ liệu', 1],
    ['/vdrisafe.io/xu-ly/', 'Cách xe xử lý'],
    ['/vdrisafe.io/dashcam-ca/', 'Ca dashcam'],
  ];
  const THEME_KEY = 'vdrisafe-theme';
  const SUN_SVG = '<svg class="sn-theme-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const MOON_SVG = '<svg class="sn-theme-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M12.9 10.3A5.5 5.5 0 0 1 5.7 3.1a5.5 5.5 0 1 0 7.2 7.2Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';

  const getTheme = () => {
    if (window.vdrisafeTheme && typeof window.vdrisafeTheme.get === 'function') {
      return window.vdrisafeTheme.get();
    }
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  };

  const toggleTheme = () => {
    if (window.vdrisafeTheme && typeof window.vdrisafeTheme.toggle === 'function') {
      return window.vdrisafeTheme.toggle();
    }
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { window.localStorage.setItem(THEME_KEY, next); } catch (_) {}
    return next;
  };

  const css = document.createElement('style');
  css.textContent = `.site-nav{display:flex;align-items:center;gap:4px;flex:1 0 100%;order:-1;box-sizing:border-box;min-height:34px;padding:0 12px;background:#1b1f24;color:#d6dbe1;font:13px/1.2 system-ui,'Segoe UI',sans-serif;overflow-x:auto;white-space:nowrap;border-bottom:1px solid #2a3545}
.site-nav .sn-brand{display:flex;align-items:center;gap:8px;margin-right:10px;color:#fff;font-weight:700;letter-spacing:.01em;text-decoration:none}
.site-nav .sn-brand img{width:20px;height:20px;display:block}
.site-nav a.sn{padding:7px 10px;color:#aab2bc;text-decoration:none;border-bottom:2px solid transparent}
.site-nav a.sn:hover{color:#fff}.site-nav a.sn[aria-current=page]{color:#fff;border-bottom-color:#38bdf8}
.site-nav .sn-theme{margin-left:auto;flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border:1px solid #475569;border-radius:999px;background:#272e36;color:#e6edf3;font:600 12px/1.2 system-ui,'Segoe UI',sans-serif;cursor:pointer}
.site-nav .sn-theme:hover{background:#303944;border-color:#38bdf8;color:#fff}
.site-nav .sn-theme:focus-visible{outline:2px solid #38bdf8;outline-offset:1px}
.site-nav .sn-theme-ico{display:block;flex:0 0 auto}
header:has(>.site-nav){flex-wrap:wrap}`;
  document.head.appendChild(css);

  const nav = document.createElement('nav');
  nav.className = 'site-nav';
  nav.setAttribute('aria-label', 'Trang');
  const here = location.pathname.replace(/\/$/, '') || '/';
  nav.innerHTML = '<a class="sn-brand" href="/vdrisafe.io/home/" aria-label="Trang chủ VDriSafe"' + (here === '/home' ? ' aria-current="page"' : '') + '><img src="/vdrisafe.io/static/logo.svg" alt="" width="20" height="20">VDriSafe</a>'
    + PAGES.map(([h, t, lo]) => `<a class="sn${lo ? ' local-only' : ''}" href="${h}"${h === here ? ' aria-current="page"' : ''}>${t}</a>`).join('');

  const themeBtn = document.createElement('button');
  themeBtn.type = 'button';
  themeBtn.id = 'themeToggle';
  themeBtn.className = 'sn-theme';

  const syncThemeBtn = () => {
    const isDark = getTheme() === 'dark';
    themeBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    themeBtn.title = isDark
      ? 'Đang ở chế độ Tối — bấm để chuyển sang Sáng'
      : 'Đang ở chế độ Sáng — bấm để chuyển sang Tối';
    themeBtn.innerHTML = (isDark ? MOON_SVG : SUN_SVG) + '<span class="sn-theme-lbl">' + (isDark ? 'Tối' : 'Sáng') + '</span>';
  };

  themeBtn.addEventListener('click', () => {
    toggleTheme();
    syncThemeBtn();
  });
  window.addEventListener('vdrisafe-theme-change', syncThemeBtn);
  syncThemeBtn();
  nav.appendChild(themeBtn);

  document.querySelectorAll('nav.hub, .nav-links').forEach((e) => e.remove());
  (document.querySelector('body > header') || document.body).prepend(nav);
  fetch('/api/v1/health').then((r) => r.json()).then((h) => { if (h.public_mode) nav.querySelectorAll('.local-only').forEach((e) => e.remove()); }).catch(() => {});
})();
