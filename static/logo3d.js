// Animated 3D/4D VDriSafe mark for the home hero. Drawing code adapted from the brand-kit mock (Advisor output, reviewed:
// plain 2D canvas, no network, no storage). One canvas, paused while the tab is hidden or off screen, one still frame under
// prefers-reduced-motion. Same on-screen text as the brand kit; nothing here shows a metric.
"use strict";
const S = { bg: "dark", mode: "full", yaw: 0.30, pitch: 0.14, zoom: 1.0, t: 0 };

// 3D Shield polygon outline (normalized -1..+1)
const SHIELD_OUT = [
  [0, -1.02], [0.84, -0.70], [0.84, 0.05], [0.68, 0.56], [0.36, 0.88], [0, 1.08],
  [-0.36, 0.88], [-0.68, 0.56], [-0.84, 0.05], [-0.84, -0.70]
];
const SHIELD_IN = SHIELD_OUT.map(([x, y]) => [x * 0.78, y * 0.78 + 0.02]);
const V_POLY = [
  [-0.50, -0.34], [-0.24, -0.34], [0, 0.24], [0.24, -0.34], [0.50, -0.34], [0.10, 0.66], [-0.10, 0.66]
];

// Generate 3D LiDAR point ring
const LIDAR_PTS = [];
for (let i = 0; i < 64; i++) {
  const a = (i / 64) * Math.PI * 2;
  LIDAR_PTS.push({ a, r: 1.38 + (i % 3) * 0.14, y: -0.25 + ((i * 7) % 11) * 0.05 });
}

function rot(x, y, z, yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
  return [x1, y2, z2];
}

function proj(p, cx, cy, sc) {
  const d = 5.4, zc = d - p[2];
  const f = (d / Math.max(1.2, zc)) * sc;
  return { u: cx + p[0] * f, v: cy + p[1] * f, z: p[2], f };
}

function drawExtrudedPoly(pts2d, zFront, zBack, colors, cx, cy, sc) {
  const f3 = pts2d.map(([x, y]) => rot(x, y, zFront, S.yaw, S.pitch));
  const b3 = pts2d.map(([x, y]) => rot(x, y, zBack, S.yaw, S.pitch));
  const fp = f3.map(p => proj(p, cx, cy, sc));
  const bp = b3.map(p => proj(p, cx, cy, sc));
  const faces = [];

  // Extruded side bevel quads with directional specular shading
  for (let i = 0; i < pts2d.length; i++) {
    const j = (i + 1) % pts2d.length;
    const p0 = f3[i], p1 = f3[j], p2 = b3[j], p3 = b3[i];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const lit = Math.max(0.25, Math.min(1.0, 0.55 + 0.45 * ((nx * -0.4 + ny * -0.6 + nz * 0.7) / nl)));
    const zAvg = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25;
    faces.push({ z: zAvg, pts: [fp[i], fp[j], bp[j], bp[i]], col: colors.side(lit), stroke: colors.edge });
  }
  // Back & Front caps
  const zB = b3.reduce((s, p) => s + p[2], 0) / b3.length;
  const zF = f3.reduce((s, p) => s + p[2], 0) / f3.length;
  faces.push({ z: zB, pts: bp, col: colors.back, stroke: colors.edge });
  faces.push({ z: zF, pts: fp, col: colors.front, stroke: colors.frontEdge, lw: 2.2 });
  return faces;
}

function render(targetCtx, W, H, transparent = false) {
  const c = targetCtx;
  c.clearRect(0, 0, W, H);
  if (!transparent) {
    if (S.bg === "dark") {
      const g = c.createRadialGradient(W * 0.45, H * 0.45, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
      g.addColorStop(0, "#172544"); g.addColorStop(0.55, "#0f172a"); g.addColorStop(1, "#090d16");
      c.fillStyle = g; c.fillRect(0, 0, W, H);
    } else if (S.bg === "light") {
      const g = c.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, "#ffffff"); g.addColorStop(1, "#edf1f6");
      c.fillStyle = g; c.fillRect(0, 0, W, H);
    } else {
      // Checkerboard preview for transparent mode
      const sz = 16;
      for (let y = 0; y < H; y += sz) for (let x = 0; x < W; x += sz) {
        c.fillStyle = ((x / sz + y / sz) % 2 === 0) ? "#e2e8f0" : "#f8fafc";
        c.fillRect(x, y, sz, sz);
      }
    }
  }

  const isLight = S.bg !== "dark";
  const sc = Math.min(W, H) * 0.29 * S.zoom;
  const cx = S.mode === "full" ? W * 0.30 : W * 0.50;
  const cy = H * 0.50;

  // Soft studio contact shadow underneath
  c.save();
  const shG = c.createRadialGradient(cx, cy + sc * 1.28, 6, cx, cy + sc * 1.28, sc * 1.25);
  shG.addColorStop(0, isLight ? "rgba(15,23,42,0.18)" : "rgba(0,0,0,0.55)");
  shG.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = shG; c.beginPath(); c.ellipse(cx, cy + sc * 1.28, sc * 1.15, sc * 0.22, 0, 0, Math.PI * 2); c.fill();
  c.restore();

  // Back half of 4D LiDAR orbital scan ring + particles
  const ringPts = [];
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const p3 = rot(Math.cos(a) * 1.42, Math.sin(a) * 0.22 - 0.15, Math.sin(a) * 1.42, S.yaw + S.t * 0.45, S.pitch + 0.18);
    ringPts.push({ p3, p2: proj(p3, cx, cy, sc) });
  }
  const drawRingHalf = (backHalf) => {
    for (let i = 0; i < ringPts.length - 1; i++) {
      const a = ringPts[i], b = ringPts[i + 1];
      if ((a.p3[2] < 0) !== backHalf) continue;
      c.strokeStyle = backHalf ? "rgba(56,189,248,0.28)" : "rgba(16,185,129,0.82)";
      c.lineWidth = backHalf ? 1.5 : 2.6;
      c.beginPath(); c.moveTo(a.p2.u, a.p2.v); c.lineTo(b.p2.u, b.p2.v); c.stroke();
    }
    for (const lp of LIDAR_PTS) {
      const a = lp.a + S.t * 0.9;
      const p3 = rot(Math.cos(a) * lp.r, lp.y, Math.sin(a) * lp.r, S.yaw, S.pitch + 0.15);
      if ((p3[2] < 0) !== backHalf) continue;
      const p2 = proj(p3, cx, cy, sc);
      c.fillStyle = backHalf ? "rgba(56,189,248,0.35)" : "#10b981";
      c.beginPath(); c.arc(p2.u, p2.v, backHalf ? 1.6 : 2.5, 0, Math.PI * 2); c.fill();
    }
  };
  drawRingHalf(true);

  // Build extruded 3D shield + recessed core + raised V chevron
  const shieldFaces = drawExtrudedPoly(SHIELD_OUT, 0.18, -0.18, {
    front: isLight ? "#1e3a8a" : "#0f1e3d",
    back: "#0b1324",
    frontEdge: "#38bdf8",
    edge: "#1d4ed8",
    side: (l) => `rgb(${Math.round(28 * l)}, ${Math.round(92 * l + 40)}, ${Math.round(180 * l + 50)})`
  }, cx, cy, sc);

  const innerFaces = drawExtrudedPoly(SHIELD_IN, 0.21, 0.14, {
    front: isLight ? "#ffffff" : "#111b2e",
    back: "#0f172a",
    frontEdge: "#10b981",
    edge: "#0284c7",
    side: (l) => `rgb(${Math.round(16 * l)}, ${Math.round(140 * l)}, ${Math.round(120 * l)})`
  }, cx, cy, sc);

  const vFaces = drawExtrudedPoly(V_POLY, 0.34, 0.20, {
    front: isLight ? "#0f172a" : "#f8fafc",
    back: "#64748b",
    frontEdge: isLight ? "#2563eb" : "#bae6fd",
    edge: "#38bdf8",
    side: (l) => isLight
      ? `rgb(${Math.round(30 * l)}, ${Math.round(105 * l)}, ${Math.round(205 * l)})`
      : `rgb(${Math.round(150 * l + 40)}, ${Math.round(210 * l + 30)}, ${Math.round(248 * l)})`
  }, cx, cy, sc);

  const allFaces = [...shieldFaces, ...innerFaces, ...vFaces].sort((a, b) => a.z - b.z);
  for (const f of allFaces) {
    c.beginPath(); c.moveTo(f.pts[0].u, f.pts[0].v);
    for (let i = 1; i < f.pts.length; i++) c.lineTo(f.pts[i].u, f.pts[i].v);
    c.closePath();
    c.fillStyle = f.col; c.fill();
    if (f.stroke) { c.strokeStyle = f.stroke; c.lineWidth = f.lw || 1.1; c.lineJoin = "round"; c.stroke(); }
  }

  // Two floating 3D 4D-LiDAR emerald/cyan crown arcs above the shield
  for (const [rad, zOff, col, lw] of [[1.02, 0.36, "#10b981", 4.5], [0.76, 0.32, "#38bdf8", 3.2]]) {
    c.beginPath();
    for (let i = 0; i <= 24; i++) {
      const a = -Math.PI * 0.78 + (i / 24) * Math.PI * 0.56;
      const p3 = rot(Math.cos(a) * rad, Math.sin(a) * rad - 0.14, zOff, S.yaw, S.pitch);
      const p2 = proj(p3, cx, cy, sc);
      if (i === 0) c.moveTo(p2.u, p2.v); else c.lineTo(p2.u, p2.v);
    }
    c.strokeStyle = col; c.lineWidth = lw; c.lineCap = "round"; c.stroke();
  }

  // Glowing 4D center safety core dot
  const cDot = proj(rot(0, -0.52, 0.37, S.yaw, S.pitch), cx, cy, sc);
  c.fillStyle = "#10b981"; c.beginPath(); c.arc(cDot.u, cDot.v, 5.5, 0, Math.PI * 2); c.fill();

  drawRingHalf(false);

  // Extruded 3D-shaded wordmark "VDriSafe" on the right when mode === "full"
  if (S.mode === "full") {
    const tx = W * 0.50, ty = H * 0.52;
    const fs = Math.min(72, Math.max(42, W * 0.068));
    c.save();
    c.font = `800 ${fs}px Inter, 'Segoe UI', system-ui, sans-serif`;
    c.textBaseline = "middle";
    // Subtle 3D depth extrusion layers
    const dx = -Math.sin(S.yaw) * 6, dy = Math.sin(S.pitch) * 4 + 2;
    for (let k = 4; k >= 1; k--) {
      c.fillStyle = isLight ? `rgba(15,23,42,${0.08 + k * 0.02})` : `rgba(2,132,199,${0.18})`;
      c.fillText("VDriSafe", tx + dx * (k / 4), ty + dy * (k / 4));
    }
    const wV = c.measureText("V").width, wDri = c.measureText("Dri").width;
    c.fillStyle = isLight ? "#0284c7" : "#38bdf8"; c.fillText("V", tx, ty);
    c.fillStyle = isLight ? "#0f172a" : "#f8fafc"; c.fillText("Dri", tx + wV, ty);
    c.fillStyle = isLight ? "#059669" : "#10b981"; c.fillText("Safe", tx + wV + wDri, ty);

    c.font = `700 ${Math.round(fs * 0.21)}px Inter, 'Segoe UI', sans-serif`;
    c.fillStyle = isLight ? "#64748b" : "#94a3b8";
    c.fillText("4D PREDICTIVE DRIVING SAFETY · VIETNAM", tx + 2, ty + fs * 0.62);
    c.restore();
  }
}


export function mountLogo(cv, { dark = true, animate = true } = {}) {
  const ctx = cv.getContext("2d");
  S.bg = dark ? "dark" : "light";
  const still = !animate || matchMedia("(prefers-reduced-motion: reduce)").matches;
  let raf = 0, last = 0, onScreen = true;
  const draw = () => {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    S.mode = W < 520 ? "icon" : "full";
    render(ctx, W, H, false);
  };
  const tick = (now) => {
    raf = 0;
    S.t += Math.min(0.05, (now - last) / 1000); last = now;
    S.yaw = Math.sin(S.t * 0.75) * 0.45; S.pitch = 0.12 + Math.cos(S.t * 0.55) * 0.08;
    draw();
    if (!document.hidden && onScreen) raf = requestAnimationFrame(tick);
  };
  const go = () => { if (still) { draw(); return; } if (!raf && !document.hidden && onScreen) { last = performance.now(); raf = requestAnimationFrame(tick); } };
  document.addEventListener("visibilitychange", go);
  new IntersectionObserver((e) => { onScreen = e[0].isIntersecting; go(); }).observe(cv);
  new ResizeObserver(draw).observe(cv);
  go();
}
