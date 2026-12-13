// Top-view (BEV) canvas renderer for the P and C drawers. Coordinates: ego frame of the reference frame,
// x right, z forward (metres); forward is up on the canvas.
import { COLORS as K, drawSym } from './symbols.js';

export class Bev {
  constructor(canvas, { zMin = -8, zMax = 40, xHalf = 12, grid = true } = {}) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.grid = grid;
    this.zMin = zMin; this.zMax = zMax; this.xHalf = xHalf;
  }
  begin() {
    const cv = this.cv, ctx = this.ctx, dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || cv.width, h = Math.round(w * (cv.height / cv.width)) || cv.height;
    if (!this._W) { this._W = cv.width; this._H = cv.height; }
    cv.width = Math.round(w * dpr); cv.height = Math.round(w * (this._H / this._W) * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.W = w; this.H = w * (this._H / this._W);
    const sx = this.W / (2 * this.xHalf), sz = this.H / (this.zMax - this.zMin);
    this.s = Math.min(sx, sz);
    ctx.fillStyle = K.paper; ctx.fillRect(0, 0, this.W, this.H);
    // 5 m grid, recessive; distance labels every 10 m
    ctx.strokeStyle = K.rule2; ctx.lineWidth = 1; ctx.font = '11px Consolas, monospace'; ctx.fillStyle = K.ink2; ctx.textBaseline = 'middle';
    if (this.grid) for (let z = Math.ceil(this.zMin / 5) * 5; z <= this.zMax; z += 5) {
      const [, y] = this.px(0, z);
      ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(this.W, Math.round(y) + 0.5); ctx.stroke();
      if (z % 10 === 0) ctx.fillText(`${z} m`, 3, y - 6);
    }
    return this;
  }
  px(x, z) { return [this.W / 2 + x * this.s, this.H - (z - this.zMin) * this.s]; }

  box(x, z, yaw, w, l, { stroke = K.ink, fill = null, dash = null, lw = 1 } = {}) {
    const ctx = this.ctx, s = Math.sin(yaw), c = Math.cos(yaw);
    const pts = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([a, b]) => this.px(x + a * w / 2 * c + b * l / 2 * s, z - a * w / 2 * s + b * l / 2 * c));
    ctx.beginPath(); pts.forEach(([u, v], i) => (i ? ctx.lineTo(u, v) : ctx.moveTo(u, v))); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); ctx.setLineDash([]);
  }
  path(pts, { stroke = K.blue, lw = 2, dash = null, ticks = false } = {}) {
    if (!pts || pts.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath(); pts.forEach(([x, z], i) => { const [u, v] = this.px(x, z); if (i) ctx.lineTo(u, v); else ctx.moveTo(u, v); });
    ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); ctx.setLineDash([]);
    if (ticks) {           // 1 s ticks across the path (secondary encoding for "no brake", not colour)
      for (let i = 10; i < pts.length; i += 10) {
        const [x0, z0] = pts[i - 1], [x1, z1] = pts[i];
        const d = Math.hypot(x1 - x0, z1 - z0) || 1, nx = -(z1 - z0) / d * 0.7, nz = (x1 - x0) / d * 0.7;
        const [a, b] = this.px(x1 + nx, z1 + nz), [c2, d2] = this.px(x1 - nx, z1 - nz);
        ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d2); ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
  }
  sym(kind, x, z, s = 12) { const [u, v] = this.px(x, z); drawSym(this.ctx, kind, u, v, s); }
  text(t, x, z, { color = K.ink, align = 'left', dy = 0 } = {}) {
    const [u, v] = this.px(x, z); const ctx = this.ctx;
    ctx.font = '12px "Segoe UI", Arial, sans-serif'; ctx.textAlign = align; ctx.textBaseline = 'middle';
    const w = ctx.measureText(t).width;
    ctx.fillStyle = K.paper3; ctx.globalAlpha = 0.88;
    ctx.fillRect(align === 'left' ? u + 4 : u - w - 4, v + dy - 7, w + 4, 14);
    ctx.globalAlpha = 1.0;
    ctx.fillStyle = color; ctx.fillText(t, align === 'left' ? u + 6 : u - 2, v + dy);
  }
  ego(x = 0, z = 0, yaw = 0, opts = {}) { this.box(x, z, yaw, 1.72, 4.0, { stroke: K.blue, lw: 2, ...opts }); }

  /** closed polygon from a left and a right edge (both listed from near to far), optional fill / dashed edges */
  band(left, right, { fill = null, stroke = null, dash = null, lw = 1 } = {}) {
    if (!left || left.length < 2) return;
    const ctx = this.ctx;
    if (fill) {
      ctx.beginPath();
      [...left, ...[...right].reverse()].forEach(([x, z], i) => { const [u, v] = this.px(x, z); if (i) ctx.lineTo(u, v); else ctx.moveTo(u, v); });
      ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
    }
    if (stroke) { this.path(left, { stroke, lw, dash }); this.path(right, { stroke, lw, dash }); }
  }
  /** map lane lines (ego frame): road edge solid, centre line solid, lane divider dashed; recessive greys */
  lanes(lines) {
    for (const ln of lines || []) {
      if (ln.kind === 'divider') this.path(ln.pts, { stroke: K.rule, lw: 1, dash: [7, 6] });
      else this.path(ln.pts, { stroke: ln.kind === 'centre' ? K.rule : K.ink2, lw: ln.kind === 'centre' ? 1.5 : 1 });
    }
  }
  /** heading of an actor: solid arrow (measured) or a fan of possible headings +-half deg (doubled = head / tail open) */
  heading(x, z, yaw, len, g, { stroke = K.ink, fill = 'rgba(28,28,26,0.10)' } = {}) {
    const ctx = this.ctx;
    const tip = (a, r) => this.px(x + r * Math.sin(a), z + r * Math.cos(a));
    if (g.kind === 'arrow') {
      const [u0, v0] = this.px(x, z), [u1, v1] = tip(yaw, len), h1 = tip(yaw + 0.45, len - 0.9), h2 = tip(yaw - 0.45, len - 0.9);
      ctx.setLineDash([]); ctx.strokeStyle = stroke; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(u0, v0); ctx.lineTo(u1, v1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(u1, v1); ctx.lineTo(h1[0], h1[1]); ctx.lineTo(h2[0], h2[1]); ctx.closePath(); ctx.fillStyle = stroke; ctx.fill();
      return;
    }
    const half = g.half * Math.PI / 180;
    for (const base of g.double ? [yaw, yaw + Math.PI] : [yaw]) {
      const [u0, v0] = this.px(x, z);
      ctx.beginPath(); ctx.moveTo(u0, v0);
      for (let j = 0; j <= 12; j++) { const [u, v] = tip(base - half + 2 * half * j / 12, len); ctx.lineTo(u, v); }
      ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
      ctx.setLineDash([3, 3]); ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
    }
  }
}
