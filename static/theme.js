// Shared light/dark theme bootstrap. Load synchronously in <head> before CSS to avoid FOUC.
// Default is always "light" (OS prefers-color-scheme is intentionally ignored per project spec).
// Choice is persisted per device/browser in localStorage; nothing is sent to the server.
(() => {
  const KEY = 'vdrisafe-theme';
  const normalize = (value) => (value === 'dark' ? 'dark' : 'light');

  function readStored() {
    try {
      return normalize(window.localStorage.getItem(KEY));
    } catch (_) {
      return 'light';
    }
  }

  function apply(theme, notify) {
    const resolved = normalize(theme);
    document.documentElement.setAttribute('data-theme', resolved);
    if (notify) {
      try {
        window.dispatchEvent(new CustomEvent('vdrisafe-theme-change', { detail: { theme: resolved } }));
      } catch (_) {
        // Ignore environments without CustomEvent support.
      }
    }
    return resolved;
  }

  // Apply immediately before first CSS paint.
  apply(readStored(), false);

  function get() {
    return normalize(document.documentElement.getAttribute('data-theme'));
  }

  function set(theme) {
    const resolved = normalize(theme);
    try {
      window.localStorage.setItem(KEY, resolved);
    } catch (_) {
      // Storage may be unavailable in restricted contexts; DOM theme still updates.
    }
    return apply(resolved, true);
  }

  function toggle() {
    return set(get() === 'dark' ? 'light' : 'dark');
  }

  window.vdrisafeTheme = { KEY, get, set, toggle };

  // Keep multiple open tabs on the same device synchronized.
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) {
      apply(normalize(event.newValue), true);
    }
  });
})();
