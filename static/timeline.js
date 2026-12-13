// Black-box timeline: thin P(collision) strip (logit scale, drawn ONLY up to the playhead) over a scrub track with
// clickable event markers. Causal display: rows after the playhead are never drawn. Markers after the playhead are
// hidden while 'hideMarks' is on (normal mode until the episode was played once to the end, read like a black box)
// and in "hide future" mode (Q), which also hides the T-ref.
import { COLORS as K, drawSym, fmtT, svg } from './symbols.js';
// short chip words so the alarm / brake / contact chip can be found without hovering
const CHIP_TEXT = { warn: 'cảnh báo', alarm: 'báo động', brake: 'phanh', stop: 'dừng', contact: 'va chạm', closest: 'gần nhất', model: 'đổi mô hình' };

const P_LO = 0.005, P_HI = 0.9995;
const logit = (p) => Math.log(p / (1 - p));
const TICKS_P = [0.1, 0.5, 0.9, 0.99];

export class Timeline {
  /** opts: onSeek(i); chips: element for the event chips row (buttons, symbol + T-x.x s) placed under the track;
   *  compact: phone layout (narrow margins, labels inside the strip) */
  constructor(canvas, { onSeek, chips = null, compact = false }) {
    this.cv = canvas; this.chipsEl = chips; this.compact = compact;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek;
    this.rows = []; this.times = []; this.events = []; this.tRef = null;
    this.idx = 0; this.hideFuture = false; this.hideMarks = false; this.hideP = false; this.hover = null;
    this._drag = false;
    new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerup', (e) => { this._drag = false; try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* */ } });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
  }

  setData({ times, rows, events, tRef }) {
    this.times = times || []; this.rows = rows || []; this.events = events || []; this.tRef = tRef;
    this.cv.setAttribute('aria-valuemax', String(Math.max(0, this.times.length - 1)));
    if (this.chipsEl) {
      this.chipsEl.innerHTML = this.events.map((e, j) => `<button type="button" class="chip" data-j="${j}" aria-label="Nhảy tới ${e.label}">`
        + `${svg(e.kind, 14)}<span class="cl">${CHIP_TEXT[e.kind] || ''}</span><span class="ct"></span></button>`).join('');
      this.chipsEl.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => this.onSeek(this.events[+b.dataset.j].idx)));
    }
    this.draw();
  }
  setIdx(i) { this.idx = i; this.cv.setAttribute('aria-valuenow', String(i)); this.cv.setAttribute('aria-valuetext', fmtT(this.times[i], this.tRef, this.hideFuture)); this.draw(); }
  setMode({ hideFuture, hideP, hideMarks = false }) { this.hideFuture = !!hideFuture; this.hideMarks = !!hideMarks; this.hideP = !!hideP; this.draw(); }
  _noFuture() { return this.hideFuture || this.hideMarks; }

  _geom() {
    const r = this.cv.getBoundingClientRect();
    const W = r.width, H = r.height;
    const L = this.compact ? 8 : 92, R = this.compact ? 34 : 44;
    const strip = { y: 4, h: Math.max(30, H - 48) };
    const band = { y: strip.y + strip.h + 3, h: 4 };
    const track = { y: band.y + band.h + 14, h: 2 };
    return { W, H, L, R, x0: L, x1: W - R, strip, band, track };
  }
  _x(i, g) { const n = Math.max(1, this.times.length - 1); return g.x0 + (g.x1 - g.x0) * (i / n); }
  _iAt(x, g) { const n = Math.max(1, this.times.length - 1); return Math.round(Math.min(1, Math.max(0, (x - g.x0) / (g.x1 - g.x0))) * n); }
  _yP(p, g) {
    const v = (logit(Math.min(P_HI, Math.max(P_LO, p))) - logit(P_LO)) / (logit(P_HI) - logit(P_LO));
    return g.strip.y + g.strip.h * (1 - v);
  }

  _visibleEvents() { return this.events.filter((e) => !this._noFuture() || e.idx <= this.idx); }

  _down(e) {
    if (!this.times.length) return;
    const g = this._geom();
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    // marker hit (larger than the mark: 10 px radius)
    for (const ev of this._visibleEvents()) {
      if (Math.abs(this._x(ev.idx, g) - x) <= 10 && Math.abs(g.track.y - y) <= 12) { this.onSeek(ev.idx); return; }
    }
    this._drag = true;
    this.cv.setPointerCapture(e.pointerId);
    this.onSeek(this._iAt(x, g));
  }
  _move(e) {
    if (!this.times.length) return;
    const g = this._geom();
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (this._drag) { this.onSeek(this._iAt(x, g)); return; }
    this.hover = this._iAt(x, g);
    this.draw();
  }

  // event chips: symbol + time, left edge at the marker; greedy packing into up to 2 rows (row 3 = symbol only)
  _placeChips(g) {
    const box = this.chipsEl; if (!box) return;
    const ref = this.hideFuture ? null : this.tRef;
    const ends = [-1e9, -1e9];
    const off = this.cv.getBoundingClientRect().left - box.getBoundingClientRect().left;
    box.querySelectorAll('.chip').forEach((b) => {
      const ev = this.events[+b.dataset.j];
      const show = !this._noFuture() || ev.idx <= this.idx;
      b.hidden = !show; if (!show) return;
      const fut = ev.idx > this.idx;
      b.classList.toggle('future', fut);
      b.classList.toggle('past', !fut);
      b.querySelector('.ct').textContent = fmtT(this.times[ev.idx], ref);
      b.classList.remove('mini');
      const x = off + this._x(ev.idx, g) - 1;
      let w = b.offsetWidth || 70;
      // first row where the chip fits at its marker; else the row that frees up first, shifted right (time text keeps it exact)
      let row = ends.findIndex((e) => x >= e + 3);
      let left = x;
      if (row < 0) { row = ends[0] <= ends[1] ? 0 : 1; left = ends[row] + 3; }
      if (left + w > box.clientWidth) { b.classList.add('mini'); w = b.offsetWidth || 18; left = Math.min(left, box.clientWidth - w); }
      b.style.left = `${left}px`; b.style.top = `${row * 27}px`;
      ends[row] = Math.max(ends[row], left + w);
      b.setAttribute('aria-label', `${ev.label}, ${fmtT(this.times[ev.idx], ref)}${fut ? ', chưa tới' : ''}`);
    });
  }

  draw() {
    const cv = this.cv, ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
      cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const g = this._geom();
    const n = this.times.length;
    ctx.font = '12px Consolas, "Cascadia Mono", monospace';
    ctx.textBaseline = 'middle';
    if (!n) { ctx.fillStyle = K.ink2; ctx.fillText('Chưa có bản ghi.', g.x0, g.strip.y + g.strip.h / 2); return; }
    const cur = this.idx;

    // ---- P strip frame + recessive gridlines (logit ticks)
    ctx.fillStyle = K.paper3; ctx.fillRect(g.x0, g.strip.y, g.x1 - g.x0, g.strip.h);
    ctx.strokeStyle = K.rule2; ctx.lineWidth = 1;
    ctx.fillStyle = K.ink2; ctx.textAlign = 'left';
    let lastY = -1e9;
    for (const p of [...TICKS_P].reverse()) {
      const y = Math.round(this._yP(p, g)) + 0.5;
      ctx.beginPath(); ctx.moveTo(g.x0, y); ctx.lineTo(g.x1, y); ctx.stroke();
      if (y - lastY >= 11) { ctx.fillText(String(p), g.x1 + 4, y); lastY = y; }
    }
    if (this.compact) {
      ctx.textAlign = 'left'; ctx.font = '600 12px "Segoe UI", Arial, sans-serif'; ctx.fillStyle = K.ink;
      ctx.fillText('P(va chạm), thang logit', g.x0 + 4, g.strip.y + 9);
    } else {
      ctx.textAlign = 'right';
      ctx.font = '600 12.5px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = K.ink;
      ctx.fillText('P(va chạm)', g.x0 - 8, g.strip.y + 8);
      ctx.fillStyle = K.ink2; ctx.font = '11px "Segoe UI", Arial, sans-serif';
      ctx.fillText('thang logit', g.x0 - 8, g.strip.y + 22);
    }
    ctx.font = '12px Consolas, "Cascadia Mono", monospace';

    if (!this.hideP) {
      // threshold (VAL) - per row, since the fallback model has its own threshold
      ctx.strokeStyle = K.red; ctx.lineWidth = 1;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= Math.min(cur, n - 1); i++) {
        const th = this.rows[i]?.threshold; if (th == null) continue;
        const x = this._x(i, g), y = Math.round(this._yP(th, g)) + 0.5;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      const thNow = this.rows[Math.min(cur, n - 1)]?.threshold;
      if (thNow != null) {
        ctx.fillStyle = K.red; ctx.textAlign = 'left';
        ctx.fillText('ngưỡng VAL', this.compact ? g.x1 - 70 : g.x0 + 4, this._yP(thNow, g) - 7);
      }
      // P(t) line, 2 px ink, only rows <= playhead
      ctx.strokeStyle = K.ink; ctx.lineWidth = 2; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= Math.min(cur, n - 1); i++) {
        const p = this.rows[i]?.p; if (p == null) continue;
        const x = this._x(i, g), y = this._yP(p, g);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      // source band under the strip: M2 solid ink, M1 fallback hatched (texture, not colour)
      for (let i = 0; i < Math.min(cur, n - 1); i++) {
        const xa = this._x(i, g), xb = this._x(i + 1, g);
        const m1 = this.rows[i]?.source === 'M1';
        if (m1) {
          ctx.fillStyle = K.paper3; ctx.fillRect(xa, g.band.y, xb - xa, g.band.h);
          ctx.strokeStyle = K.ink2; ctx.lineWidth = 1; ctx.beginPath();
          for (let x = Math.floor(xa); x < xb; x += 4) { ctx.moveTo(x, g.band.y + g.band.h); ctx.lineTo(x + g.band.h, g.band.y); }
          ctx.stroke();
        } else { ctx.fillStyle = K.ink; ctx.fillRect(xa, g.band.y, xb - xa + 0.5, g.band.h); }
      }
      ctx.textAlign = 'right'; ctx.fillStyle = K.ink2; ctx.font = '11px "Segoe UI", Arial, sans-serif';
      if (!this.compact) ctx.fillText('mô hình', g.x0 - 6, g.band.y + 2);
      ctx.font = '12px Consolas, "Cascadia Mono", monospace';
      // alarm dot on the curve (first alert row <= playhead)
      const al = this.rows.findIndex((row) => row && row.alert);
      if (al >= 0 && al <= cur) drawSym(ctx, 'alarm', this._x(al, g), this._yP(this.rows[al].p, g), 13);
    } else {
      ctx.fillStyle = K.ink2; ctx.textAlign = 'left';
      ctx.fillText('P(t) bị che trong chế độ đoán trước', g.x0 + 8, g.strip.y + g.strip.h / 2);
    }

    // ---- track: seconds ticks with T-x labels
    const ty = g.track.y;
    ctx.strokeStyle = K.rule; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(g.x0, ty + 0.5); ctx.lineTo(g.x1, ty + 0.5); ctx.stroke();
    ctx.strokeStyle = K.ink; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(g.x0, ty + 0.5); ctx.lineTo(this._x(cur, g), ty + 0.5); ctx.stroke();
    ctx.fillStyle = K.ink2; ctx.textAlign = 'center'; ctx.lineWidth = 1; ctx.strokeStyle = K.ink2;
    const t0 = this.times[0], t1 = this.times[n - 1];
    const ref = this.hideFuture ? null : this.tRef;
    const base = ref ?? 0;
    const pxPerS = (g.x1 - g.x0) / Math.max(0.1, t1 - t0);
    const step = pxPerS > 60 ? 1 : pxPerS > 25 ? 2 : 5;
    const first = Math.ceil((t0 - base) / step) * step;
    for (let s = first; base + s <= t1 + 1e-6; s += step) {
      const t = base + s;
      const x = g.x0 + (t - t0) * pxPerS;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, ty + 3); ctx.lineTo(Math.round(x) + 0.5, ty + 8); ctx.stroke();
      ctx.fillText(ref == null ? `${t.toFixed(0)} s` : (Math.abs(s) < 1e-6 ? 'T 0' : `T${s > 0 ? '+' : ''}${s}`), x, ty + 16);
    }
    // markers: short stems on the track (the labelled chips sit under it); future ones hidden unless revealed
    if (this.chipsEl) {
      ctx.lineWidth = 2;
      for (const ev of this._visibleEvents()) {
        const x = Math.round(this._x(ev.idx, g)) + 0.5;
        ctx.strokeStyle = ev.idx <= cur ? K.ink : K.rule;
        ctx.beginPath(); ctx.moveTo(x, ty - 6); ctx.lineTo(x, ty + 6); ctx.stroke();
      }
      ctx.lineWidth = 1;
      this._placeChips(g);
    } else for (const ev of this._visibleEvents()) drawSym(ctx, ev.kind, this._x(ev.idx, g), ty, 14);

    // ---- playhead
    const px = Math.round(this._x(cur, g)) + 0.5;
    ctx.strokeStyle = K.blue; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px, g.strip.y); ctx.lineTo(px, ty + 8); ctx.stroke();
    ctx.fillStyle = K.blue; ctx.fillRect(px - 4, ty - 5, 8, 10);

    // ---- hover readout (never reveals values after the playhead)
    if (this.hover != null && !this.hideP) {
      const i = this.hover, x = this._x(i, g);
      ctx.strokeStyle = K.rule; ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, g.strip.y); ctx.lineTo(Math.round(x) + 0.5, g.strip.y + g.strip.h); ctx.stroke();
      ctx.setLineDash([]);
      const row = this.rows[i];
      const txt = i <= cur && row ? `${fmtT(this.times[i], ref)}  P ${row.p?.toFixed(3)}  ${row.source_vi}` : `${fmtT(this.times[i], ref)}  chưa tới`;
      ctx.font = '12px Consolas, monospace'; ctx.textAlign = x > (g.x0 + g.x1) / 2 ? 'right' : 'left';
      const tx = x + (ctx.textAlign === 'right' ? -6 : 6);
      const w = ctx.measureText(txt).width;
      ctx.fillStyle = K.paper3; ctx.fillRect(ctx.textAlign === 'right' ? tx - w - 3 : tx - 3, g.strip.y + 2, w + 6, 16);
      ctx.fillStyle = K.ink; ctx.fillText(txt, tx, g.strip.y + 10);
    }
  }
}
