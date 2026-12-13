// API client: the ONLY place that knows the /api/v1 endpoints (contract: demo/web/API_vi.md).
import { login } from './login.js';

const BASE = (globalThis.VN_API_ORIGIN || '') + '/api/v1';   // VN_API_ORIGIN: set only by the GitHub Pages build (config.js)

async function req(url, opts = {}) {
  let r = await fetch(url, { headers: authHeaders(), credentials: 'same-origin', ...opts });
  if (r.status === 401 && !url.endsWith('/login')) { await login(); r = await fetch(url, { headers: authHeaders(), credentials: 'same-origin', ...opts }); }
  return r;
}

async function getJSON(path, opts = {}) {
  const r = await req(BASE + path, opts);
  if (!r.ok) {
    let msg = `Lỗi ${r.status}`;
    let detail = null;
    try {
      const j = await r.json();
      if (j && typeof j.detail === 'string') { detail = j.detail; msg = j.detail; }
    } catch (_) { /* ignore */ }
    const err = new Error(msg);
    err.status = r.status;
    err.detail = detail;
    throw err;
  }
  return r.json();
}

function authHeaders() {
  const tok = localStorage.getItem('hsgd.token');
  return tok ? { Authorization: 'Bearer ' + tok } : {};
}

function qs(params) {
  const p = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? '?' + p.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '';
}

// Point-cloud level of detail follows the measured link: a remote viewer (GitHub Pages / tunnel) starts with the
// light 'web' sweep (16 k points incl. road, ~110 KB) and moves up to 'desktop' (~450 KB) only when frames arrive fast enough.
const LOD = {
  cur: globalThis.VN_API_ORIGIN ? 'web' : 'desktop', fast: 0, slow: 0,
  note(lod, bytes, ms) {
    if (lod !== 'desktop') {
      this.fast = bytes / Math.max(ms, 1) > 3000 && ms < 120 ? this.fast + 1 : 0;   // > 3 MB/s and low latency
      if (this.fast >= 8) { this.cur = 'desktop'; this.fast = 0; }
    } else {
      this.slow = ms > 250 ? this.slow + 1 : 0;
      if (this.slow >= 3) { this.cur = 'web'; this.slow = 0; }
    }
  },
};

export const api = {
  health: () => getJSON('/health'),
  overview: () => getJSON('/overview'),
  episodes: (filters) => getJSON('/episodes' + qs(filters)),
  episode: (id) => getJSON(`/episodes/${encodeURIComponent(id)}`),
  progress: (id, scene = 0) => getJSON(`/episodes/${encodeURIComponent(id)}/progress?scene=${scene}`),
  // T-177: Upload a base episode .zip (multipart field "file") and poll brain build progress.
  uploadEpisode(file) {
    const fd = new FormData();
    fd.append('file', file);
    return getJSON('/episodes/upload', { method: 'POST', body: fd });
  },
  uploadProgress: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/progress`),
  prepare: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/prepare`, { method: 'POST' }),
  scene: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/scene`),
  timeline: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/timeline`),
  response: (id, fromIdx) => getJSON(`/episodes/${encodeURIComponent(id)}/response` + qs({ from_idx: fromIdx })),
  evasionV2: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/evasion_v2`),
  measurements: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/measurements`),
  report: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/report`),
  road: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/road`),

  // live dashcam -> 3D/4D (placeholder backend: replays an existing episode; API_vi.md section /api/v1/live)
  liveCreate: (videoPath, episode) => getJSON('/live/session', { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ video_path: videoPath, ...(episode ? { episode } : {}) }) }),
  liveStatus: (sid) => getJSON(`/live/session/${encodeURIComponent(sid)}`),
  liveFrames: (sid, from, to) => getJSON(`/live/session/${encodeURIComponent(sid)}/frames` + qs({ from, to })),
  liveStop: (sid) => getJSON(`/live/session/${encodeURIComponent(sid)}`, { method: 'DELETE' }),
  liveStreamURL: (sid, from = 0, speed = 1) => `${BASE}/live/session/${encodeURIComponent(sid)}/stream` + qs({ from, speed }),
  cameras: (id) => getJSON(`/episodes/${encodeURIComponent(id)}/cameras`),
  cameraURL: (id, idx, cam, mode = 'before') => {
    const q = [];
    if (cam && cam !== 'cam_front') q.push(`cam=${encodeURIComponent(cam)}`);
    if (mode === 'after') q.push('mode=after');
    return `${BASE}/episodes/${encodeURIComponent(id)}/frames/${idx}/camera.jpg` + (q.length ? `?${q.join('&')}` : '');
  },
  thumbURL: (id) => `${BASE}/episodes/${encodeURIComponent(id)}/thumb.jpg`,
  episodeURLs: (id) => ['', '/scene', '/timeline', '/response', '/measurements', '/road'].map((s) => `${BASE}/episodes/${encodeURIComponent(id)}${s}`),

  // LiDAR sweep: 'VNL1' | uint32 N | float32 scale | int16[N*3] xyz | uint8[N] intensity  (ego frame, x right, y up, z forward)
  // 'VNL2' = VNL1 + int16[N] radial velocity cm/s (FMCW-style, simulated; negative = closing). Server sends VNL1 when absent.
  pointsURL: (id, idx, lod = 'desktop') => `${BASE}/episodes/${encodeURIComponent(id)}/frames/${idx}/points` + qs({ lod, vr: 1 }),
  async points(id, idx, lod = null) {
    const t0 = performance.now();
    const use = lod || LOD.cur;
    const r = await req(`${BASE}/episodes/${encodeURIComponent(id)}/frames/${idx}/points` + qs({ lod: use, vr: 1 }));
    if (!r.ok) throw new Error(`Lỗi ${r.status}`);
    const buf = await r.arrayBuffer();
    if (!lod) LOD.note(use, buf.byteLength, performance.now() - t0);
    const dv = new DataView(buf);
    const n = dv.getUint32(4, true);
    const scale = dv.getFloat32(8, true);
    const q = new Int16Array(buf, 12, n * 3);
    const inten = new Uint8Array(buf, 12 + n * 6, n);
    const xyz = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) xyz[i] = q[i] * scale;
    let vr = null;
    if (n && dv.getUint8(3) === 50) {                     // '2'
      const raw = new Int16Array(buf.slice(12 + n * 7, 12 + n * 9));
      vr = new Float32Array(n);
      for (let i = 0; i < n; i++) vr[i] = raw[i] / 100;
    }
    return { n, xyz, inten, vr };
  },
};
