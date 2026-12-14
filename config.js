// API host of the demo (the page itself is static on GitHub Pages)
window.VN_API_ORIGIN = 'https://harper-newfoundland-overview-liked.trycloudflare.com';
(() => {
  const fix = (u) => {
    const s = u instanceof URL ? u.href : u;
    if (typeof s !== 'string') return u;
    const parsed = new URL(s, location.href);
    return parsed.origin === location.origin && parsed.pathname.startsWith('/api/')
      ? window.VN_API_ORIGIN + parsed.pathname + parsed.search + parsed.hash : u;
  };
  const f = window.fetch.bind(window);
  window.fetch = (u, o) => {
    if (u instanceof Request) {
      const url = fix(u.url);
      return f(url === u.url ? u : new Request(url, u), o);
    }
    return f(fix(u), o);
  };
  const E = window.EventSource;
  if (E) window.EventSource = class extends E { constructor(u, o) { super(fix(u), o); } };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...args) { return open.call(this, method, fix(url), ...args); };
  // Live frame URLs come from API JSON; direct image/media loads bypass fetch.
  for (const type of [HTMLImageElement, HTMLMediaElement, HTMLSourceElement]) {
    const descriptor = Object.getOwnPropertyDescriptor(type.prototype, 'src');
    if (descriptor?.set) Object.defineProperty(type.prototype, 'src', {
      ...descriptor, set(value) { descriptor.set.call(this, fix(value)); }
    });
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    return setAttribute.call(this, name, name.toLowerCase() === 'src' ? fix(value) : value);
  };
})();
