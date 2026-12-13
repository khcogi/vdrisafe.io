// Layer V: "Dashcam -> 3D/4D" (live mode). PLACEHOLDER: the server checks the local video path and replays an existing
// episode in the live state schema (API_vi.md, /api/v1/live). The live-mode backend replaces the replay later; this screen
// does not change. Per actor: solid arrow = heading measured from motion; fan = possible headings (+-heading_std_deg) when
// heading_source is unknown / prior_only; double fan = head and tail still open.
import { api } from './api.js';
import { Bev } from './bev.js';
import { COLORS as K, clsVi, gapToEgo, corridorPath, headingGlyph, HEADING_VI, HEADING_MOTION } from './symbols.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LSK = 'hsgd.livePath';

export class LivePanel {
  constructor({ form, status, canvas, body, stopBtn, getEpisode }) {
    this.form = form; this.status = status; this.body = body; this.stopBtn = stopBtn; this.getEpisode = getEpisode;
    this.bev = new Bev(canvas, { zMin: -6, zMax: 42, xHalf: 15 });
    this.canvas = canvas;
    this.sess = null; this.es = null; this.last = null; this.lastDraw = 0;
    try { form.path.value = localStorage.getItem(LSK) || ''; } catch (_) { /* private mode */ }
    form.addEventListener('submit', (e) => { e.preventDefault(); this.start(); });
    stopBtn.addEventListener('click', () => this.stop());
    this.draw(null);
  }

  say(text, bad = false) { this.status.textContent = text; this.status.classList.toggle('bad', bad); }

  async start() {
    const path = this.form.path.value.trim();
    if (!path) { this.say('Nhập đường dẫn đầy đủ của một tệp video trên máy này.', true); this.form.path.focus(); return; }
    try { localStorage.setItem(LSK, path); } catch (_) { /* */ }
    this.close();
    const ep = this.form.src.value === 'open' ? this.getEpisode() : null;
    this.say('Đang mở phiên...');
    try {
      this.sess = await api.liveCreate(path, ep);
    } catch (err) { this.sess = null; this.say(`Không mở được phiên: ${err.message}`, true); return; }
    const r = this.sess.replay_of;
    this.say(`Phiên ${this.sess.id}: ${this.sess.video_name}. ${r ? `Bản chờ, phát lại ${r.case_no || r.episode}.` : ''} 0/${this.sess.n_frames ?? '?'} khung.`);
    this.stopBtn.disabled = false;
    this.es = new EventSource(api.liveStreamURL(this.sess.id, 0, 1));
    this.es.addEventListener('frame', (ev) => { this.last = JSON.parse(ev.data); this.draw(this.last); });
    this.es.addEventListener('end', () => { this.close(); this.say(`Phiên ${this.sess.id}: hết ${this.sess.n_frames ?? ''} khung.`); });
    this.es.onerror = () => { if (this.es) { this.close(); this.say('Mất kết nối luồng trạng thái. Bấm Bắt đầu để mở lại.', true); } };
  }

  close() { if (this.es) { this.es.close(); this.es = null; } this.stopBtn.disabled = true; }

  async stop() {
    const s = this.sess;
    this.close();
    if (s) { try { await api.liveStop(s.id); } catch (_) { /* gone already */ } this.say(`Đã dừng phiên ${s.id}.`); }
  }

  /** hidden layer: stop streaming, keep the last picture */
  pause() { if (this.es) this.stop(); }

  draw(fr) {
    const b = this.bev.begin();
    if (!fr) {
      b.ego();
      this.body.innerHTML = '<p class="small muted">Chưa có phiên. Nhập đường dẫn video rồi bấm Bắt đầu.</p>';
      this.canvas.setAttribute('aria-label', 'Nhìn từ trên của chế độ trực tiếp: chưa có phiên.');
      return;
    }
    const cor = corridorPath(fr.ego?.speed, fr.ego?.yaw_rate ?? 0);
    b.band(cor.left, cor.right, { fill: 'rgba(0, 87, 168, 0.05)', stroke: K.blue, dash: [6, 5] });
    const acts = [...fr.actors].map((a) => ({ a, g: gapToEgo({ c: [a.c[0], 0, a.c[1]], d: a.d, yaw: a.yaw }) })).sort((x, y) => x.g - y.g);
    for (const { a } of acts) {
      const gl = headingGlyph(a);
      b.box(a.c[0], a.c[1], a.yaw, a.d[0], a.d[2], { stroke: K.ink, lw: 1.2, dash: gl.kind === 'arrow' ? null : [4, 3] });
      b.heading(a.c[0], a.c[1], a.yaw, Math.max(2.4, a.d[2] / 2 + 1.6), gl);
    }
    b.ego();
    acts.slice(0, 6).forEach(({ a, g }) => b.text(`#${a.id} ${g.toFixed(1)} m`, a.c[0] + a.d[0] / 2 + 0.3, a.c[1] - 0.8, { color: K.ink2 }));
    const nMot = fr.actors.filter((a) => headingGlyph(a).kind === 'arrow').length;
    this.canvas.setAttribute('aria-label', `Nhìn từ trên, khung ${fr.k + 1}, t ${fr.t.toFixed(1)} s: ${fr.actors.length} vật, `
      + `${nMot} có hướng đo từ chuyển động, ${fr.actors.length - nMot} chưa chắc hướng.`);
    // the table is rebuilt at most 4 times a second (screen readers and the eye both need a still table)
    const now = performance.now();
    if (now - this.lastDraw < 250) return;
    this.lastDraw = now;
    const n = this.sess?.n_frames;
    this.say(`Phiên ${this.sess?.id}: khung ${fr.k + 1}${n ? '/' + n : ''}, t ${fr.t.toFixed(1)} s, ego ${((fr.ego?.speed || 0) * 3.6).toFixed(1)} km/h.`
      + (this.sess?.replay_of ? ' Bản chờ (phát lại).' : ''));
    const rows = acts.slice(0, 12).map(({ a, g }) => {
      const gl = headingGlyph(a);
      const src = HEADING_VI[a.heading_source] || a.heading_source;
      const sd = a.heading_std_deg == null ? '—' : `±${a.heading_std_deg.toFixed(0)}°`;
      const what = gl.kind === 'arrow' ? 'đo được' : gl.double ? 'chưa chắc đầu/đuôi' : 'chưa chắc hướng';
      return `<tr><td>${esc(clsVi(a.cls))} #${a.id}</td><td>${g.toFixed(1)}</td><td class="${gl.kind === 'arrow' ? '' : 'warnc'}">${esc(src)}</td><td>${sd}</td><td>${what}</td><td>${a.age_s?.toFixed(1) ?? '—'}</td></tr>`;
    }).join('');
    this.body.innerHTML = `<table class="t live-t"><thead><tr><th>Vật</th><th>Cách (m)</th><th>Nguồn hướng</th><th>σ</th><th>Hướng</th><th>Tuổi (s)</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">Khung này không có vật nào.</td></tr>'}</tbody></table>
      ${fr.actors.length > 12 ? `<p class="small muted">${fr.actors.length - 12} vật xa hơn không liệt kê.</p>` : ''}
      ${fr.actors.some((a) => a.heading_derived) ? '<p class="small muted">Tình huống phát lại không xuất trường heading_source: hướng suy từ tuổi track (&lt; 1 s = chưa rõ) và tốc độ (&lt; 1 m/s = giả định, chưa chạy).</p>' : ''}`;
  }
}

export { HEADING_MOTION };
