// Login dialog, shown only when the server runs with --auth / --public-mode and answers 401.
// The server sets an HttpOnly session cookie; nothing secret is kept in JavaScript.
let pending = null;

export function login() {
  if (pending) return pending;
  pending = new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet login-sheet';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'loginTitle');
    wrap.innerHTML = `<form class="sheet-box login-box">
        <header><h2 id="loginTitle">Đăng nhập để xem hồ sơ</h2></header>
        <label>Tên <input name="user" autocomplete="username" required maxlength="40"></label>
        <label>Mật khẩu <input name="password" type="password" autocomplete="current-password" required maxlength="200"></label>
        <p class="login-err" role="alert"></p>
        <button type="submit">Đăng nhập</button>
      </form>`;
    document.body.appendChild(wrap);
    const f = wrap.querySelector('form');
    f.user.focus();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await fetch('/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: f.user.value, password: f.password.value }), credentials: 'same-origin' });
      if (r.ok) { wrap.remove(); pending = null; resolve(true); return; }
      let m = 'Không đăng nhập được.';
      try { m = (await r.json()).detail || m; } catch (_) { /* */ }
      wrap.querySelector('.login-err').textContent = m;
      f.password.value = ''; f.password.focus();
    });
  });
  return pending;
}
