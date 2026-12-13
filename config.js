// API host of the demo (the page itself is static on GitHub Pages)
window.VN_API_ORIGIN = 'https://vdrisafe.tail9f57cd.ts.net';
(() => {
  const fix = (u) => (typeof u === 'string' && u.startsWith('/api/') ? window.VN_API_ORIGIN + u : u);
  const f = window.fetch.bind(window);
  window.fetch = (u, o) => f(fix(u), o);
  const E = window.EventSource;
  if (E) window.EventSource = class extends E { constructor(u, o) { super(fix(u), o); } };
})();
