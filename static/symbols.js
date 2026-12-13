// Event symbols borrowed from Vietnamese road-sign shapes, so every state differs by SHAPE as well as colour
// (colour-blind safe): alarm = red ring (prohibition), warn = yellow triangle with black edge (warning),
// brake / stop = blue square (instruction), contact = red octagon with a cross, closest = yellow diamond, model = black tick.
export const THEMES = {
  dark: {
    paper: '#0d131c', paper3: '#151e2c', ink: '#e8eef7', ink2: '#94a3b8', rule: '#334155', rule2: '#1e293b',
    red: '#f43f5e', yellow: '#f59e0b', blue: '#38bdf8', green: '#22c55e', hidden: '#64748b',
  },
  light: {
    paper: '#f1f5f9', paper3: '#ffffff', ink: '#0f172a', ink2: '#475569', rule: '#94a3b8', rule2: '#cbd5e1',
    red: '#dc2626', yellow: '#d97706', blue: '#0284c7', green: '#16a34a', hidden: '#64748b',
  },
};

export const COLORS = Object.assign({}, THEMES.dark);

export function setPalette(theme = 'dark') {
  const src = THEMES[theme] || THEMES.dark;
  Object.assign(COLORS, src);
  return COLORS;
}

export const KIND_TEXT = {
  start: 'bắt đầu ghi', model: 'đổi mô hình', warn: 'cảnh báo sớm', alarm: 'báo động', brake: 'phanh', stop: 'dừng hẳn',
  contact: 'va chạm', closest: 'gần nhất',
};

export function svg(kind, size = 16) {
  const c = COLORS;
  const s = size;
  const body = {
    start: `<circle cx="8" cy="8" r="3" fill="${c.ink}"/>`,
    model: `<rect x="7" y="2" width="2" height="12" fill="${c.ink}"/>`,
    warn: `<path d="M8 1.5 L15 14.5 L1 14.5 Z" fill="${c.yellow}" stroke="${c.ink}" stroke-width="1.4" stroke-linejoin="miter"/>`,
    alarm: `<circle cx="8" cy="8" r="5.6" fill="${c.paper3}" stroke="${c.red}" stroke-width="2.8"/>`,
    brake: `<rect x="2" y="2" width="12" height="12" fill="${c.blue}"/><rect x="5" y="7" width="6" height="2" fill="${c.paper3}"/>`,
    stop: `<rect x="2.5" y="2.5" width="11" height="11" fill="${c.paper3}" stroke="${c.blue}" stroke-width="2"/>`,
    contact: `<path d="M5.2 1 H10.8 L15 5.2 V10.8 L10.8 15 H5.2 L1 10.8 V5.2 Z" fill="${c.red}"/><path d="M5 5 L11 11 M11 5 L5 11" stroke="${c.paper3}" stroke-width="2"/>`,
    closest: `<path d="M8 1 L15 8 L8 15 L1 8 Z" fill="${c.yellow}" stroke="${c.ink}" stroke-width="1.4"/>`,
  }[kind] || '';
  return `<svg class="sym" width="${s}" height="${s}" viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
}

// same shapes on a 2D canvas, centred at (x, y), size s px
export function drawSym(ctx, kind, x, y, s = 14) {
  const c = COLORS;
  const k = s / 16;
  ctx.save();
  ctx.translate(x - 8 * k, y - 8 * k);
  ctx.scale(k, k);
  ctx.lineJoin = 'miter';
  const P = (pts) => { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); };
  switch (kind) {
    case 'start': ctx.fillStyle = c.ink; ctx.beginPath(); ctx.arc(8, 8, 3, 0, 7); ctx.fill(); break;
    case 'model': ctx.fillStyle = c.ink; ctx.fillRect(7, 2, 2, 12); break;
    case 'warn': P([[8, 1.5], [15, 14.5], [1, 14.5]]); ctx.fillStyle = c.yellow; ctx.fill(); ctx.strokeStyle = c.ink; ctx.lineWidth = 1.4; ctx.stroke(); break;
    case 'alarm': ctx.beginPath(); ctx.arc(8, 8, 5.6, 0, 7); ctx.fillStyle = c.paper3; ctx.fill(); ctx.strokeStyle = c.red; ctx.lineWidth = 2.8; ctx.stroke(); break;
    case 'brake': ctx.fillStyle = c.blue; ctx.fillRect(2, 2, 12, 12); ctx.fillStyle = c.paper3; ctx.fillRect(5, 7, 6, 2); break;
    case 'stop': ctx.fillStyle = c.paper3; ctx.fillRect(2.5, 2.5, 11, 11); ctx.strokeStyle = c.blue; ctx.lineWidth = 2; ctx.strokeRect(2.5, 2.5, 11, 11); break;
    case 'contact':
      P([[5.2, 1], [10.8, 1], [15, 5.2], [15, 10.8], [10.8, 15], [5.2, 15], [1, 10.8], [1, 5.2]]); ctx.fillStyle = c.red; ctx.fill();
      ctx.strokeStyle = c.paper3; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(5, 5); ctx.lineTo(11, 11); ctx.moveTo(11, 5); ctx.lineTo(5, 11); ctx.stroke();
      break;
    case 'closest': P([[8, 1], [15, 8], [8, 15], [1, 8]]); ctx.fillStyle = c.yellow; ctx.fill(); ctx.strokeStyle = c.ink; ctx.lineWidth = 1.4; ctx.stroke(); break;
    default: break;
  }
  ctx.restore();
}

// "T-2.4 s" relative to the reference event, or absolute "t 2.4 s" when there is none (or it is hidden)
export function fmtT(t, tRef, hideRef = false) {
  if (t === null || t === undefined) return '—';
  if (tRef === null || tRef === undefined || hideRef) return `t ${t.toFixed(1)} s`;
  const d = t - tRef;
  if (Math.abs(d) < 0.05) return 'T 0.0';
  return `T${d < 0 ? '-' : '+'}${Math.abs(d).toFixed(1)} s`;
}

export const fmt = (v, nd = 2, unit = '') => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${(+v).toFixed(nd)}${unit}`);

const CLS_VI = { car: 'ô tô', motorcycle: 'xe máy', person: 'người đi bộ', truck: 'xe tải', bus: 'xe buýt', bicycle: 'xe đạp',
  tricycle: 'xe ba bánh', ambulance: 'xe cấp cứu', hazard: 'chướng ngại vật' };
export const clsVi = (c) => CLS_VI[c] || c;

// Ego footprint used for gaps (same as the server's contact box) and the nearest distance between an actor box and the ego
// box in the ego frame at that frame (convex polygons: the minimum is reached at a vertex of one of them). 0 = overlap.
export const EGO_WL = { w: 1.72, l: 4.0 };
function corners(x, z, yaw, w, l) {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([a, b]) => [x + a * w / 2 * c + b * l / 2 * s, z - a * w / 2 * s + b * l / 2 * c]);
}
function distToBox(px, pz, x, z, yaw, w, l) {
  const s = Math.sin(yaw), c = Math.cos(yaw), dx = px - x, dz = pz - z;
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const ex = Math.max(0, Math.abs(lx) - w / 2), ez = Math.max(0, Math.abs(lz) - l / 2);
  return Math.hypot(ex, ez);
}
export function gapToEgo(a) {
  const [x, , z] = a.c, w = a.d[0], l = a.d[2];
  let m = Infinity;
  for (const [u, v] of corners(x, z, a.yaw, w, l)) m = Math.min(m, distToBox(u, v, 0, 0, 0, EGO_WL.w, EGO_WL.l));
  for (const [u, v] of corners(0, 0, 0, EGO_WL.w, EGO_WL.l)) m = Math.min(m, distToBox(u, v, x, z, a.yaw, w, l));
  if (distToBox(x, z, 0, 0, 0, EGO_WL.w, EGO_WL.l) === 0 || distToBox(0, 0, x, z, a.yaw, w, l) === 0) m = 0;
  return m;
}

// ------------------------------------------------------------------------------------------------ ego corridor + map lanes
// Corridor rule (docs/CHOT_HUONG_XE_TAT_DAU_DASHCAM_vi.md section 2; the server sends the same numbers in /road.corridor):
// ego width + margin on each side, bent by the ego yaw rate measured over the last 0.3 s (frames <= i only, causal),
// as long as 3 s of travel at the current speed (8..46 m). Ego frame: x right, z forward; a positive yaw rate turns right.
export const CORRIDOR_DEFAULT = { ego_w_m: 1.72, ego_l_m: 4.0, margin_m: 0.4, horizon_s: 3.0, min_len_m: 8.0, max_len_m: 46.0,
  yaw_rate_window_s: 0.3, max_curv_1pm: 0.2 };
const wrapPi = (a) => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;

export function yawRateAt(frames, i, win = 0.3) {
  const f = frames[i];
  if (!f || !f.ego) return 0;
  let k = i;
  while (k > 0 && f.t - frames[k - 1].t <= win + 1e-6) k--;
  if (k === i || !frames[k].ego) return 0;
  return wrapPi(f.ego.yaw - frames[k].ego.yaw) / Math.max(1e-3, f.t - frames[k].t);
}

/** Corridor polygon in the ego frame: {centre, left, right} lists of [x, z] from the ego centre forward, + curvature / length.
 *  speed in m/s, yawRate in rad/s. sFrom / sTo (optional) cut a band along the centreline (braking band). */
export function corridorPath(speed, yawRate, rule = CORRIDOR_DEFAULT, opt = {}) {
  const r = { ...CORRIDOR_DEFAULT, ...(rule || {}) };
  const v = Math.max(0, speed || 0);
  let kap = v > 0.5 ? (yawRate || 0) / v : 0;
  kap = Math.max(-r.max_curv_1pm, Math.min(r.max_curv_1pm, kap));
  const len = Math.max(r.min_len_m, Math.min(r.max_len_m, v * r.horizon_s));
  const half = opt.half ?? (r.ego_w_m / 2 + r.margin_m);
  const s0 = opt.sFrom ?? r.ego_l_m / 2, s1 = opt.sTo ?? s0 + len;        // from the front bumper forward
  const centre = [], left = [], right = [];
  const n = Math.max(2, Math.ceil((s1 - s0) / 1.0) + 1);
  for (let j = 0; j < n; j++) {
    const s = s0 + (s1 - s0) * j / (n - 1), th = kap * s;
    const cx = Math.abs(kap) < 1e-6 ? 0 : (1 - Math.cos(th)) / kap, cz = Math.abs(kap) < 1e-6 ? s : Math.sin(th) / kap;
    const rx = Math.cos(th), rz = -Math.sin(th);          // right normal of heading (sin th, cos th)
    centre.push([cx, cz]); left.push([cx - half * rx, cz - half * rz]); right.push([cx + half * rx, cz + half * rz]);
  }
  return { centre, left, right, kap, len, half };
}

/** Corridor of scene frame i (causal yaw rate from frames <= i). */
export function egoCorridor(frames, i, rule = CORRIDOR_DEFAULT, opt = {}) {
  const r = { ...CORRIDOR_DEFAULT, ...(rule || {}) };
  return corridorPath(frames[i]?.ego?.speed, yawRateAt(frames, i, r.yaw_rate_window_s), r, opt);
}

/** World x,z polyline -> ego frame of pose {x, z, yaw} (same convention as prediction/geometry.world_to_ego). */
export function toEgo(pts, ego) {
  const s = Math.sin(ego.yaw), c = Math.cos(ego.yaw);
  return pts.map(([x, z]) => { const dx = x - ego.x, dz = z - ego.z; return [dx * c - dz * s, dx * s + dz * c]; });
}

/** Map lane lines of /road in the ego frame of scene frame fr, cut to the box |x| <= xMax, zMin <= z <= zMax. */
export function lanesInEgo(road, fr, { xMax = 30, zMin = -20, zMax = 62 } = {}) {
  if (!road?.available || !fr?.ego) return [];
  const out = [];
  for (const ln of road.lines) {
    let run = [];
    for (const p of toEgo(ln.pts, fr.ego)) {
      if (Math.abs(p[0]) <= xMax && p[1] >= zMin && p[1] <= zMax) run.push(p);
      else { if (run.length >= 2) out.push({ kind: ln.kind, pts: run }); run = []; }
    }
    if (run.length >= 2) out.push({ kind: ln.kind, pts: run });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ heading certainty (live screen)
export const HEADING_MOTION = ['motion', 'track_3d', 'image_motion', 'fused', 'appearance'];
export const HEADING_VI = { motion: 'chuyển động', track_3d: 'chuyển động (track 3D)', image_motion: 'chuyển động trên ảnh',
  fused: 'chuyển động + giả định', appearance: 'hình dáng', road_prior: 'theo chiều đường (giả định)',
  prior_only: 'giả định, chưa chạy', unknown: 'chưa rõ (track < 1 s)' };
/** How to draw an actor's heading: {kind: 'arrow' | 'fan', half: deg, double: bool}. Solid arrow only for a measured
 *  heading (motion family); a fan of possible headings otherwise, doubled when head / tail is still open. */
export function headingGlyph(a) {
  const src = a.heading_source || 'unknown';
  const std = a.heading_std_deg;
  if (HEADING_MOTION.includes(src) && a.heading_known !== false) return { kind: 'arrow', half: std ?? 0, double: false };
  const flip = a.heading_flip_prob ?? (src === 'unknown' || a.heading_derived ? 0.5 : 0);
  return { kind: 'fan', half: Math.max(15, Math.min(90, std ?? (src === 'unknown' ? 60 : 40))), double: src === 'unknown' || flip >= 0.25 };
}
