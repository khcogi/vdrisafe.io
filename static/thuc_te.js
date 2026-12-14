/*
 * thuc_te.js — Controller for /thuc-te ("Thử trên LiDAR thật").
 *
 * Uses existing demo/web/static/api.js and demo/web/static/view3d.js directly
 * against the real /api/v1 endpoints (no mock data, no TODOs).
 *
 * Architecture:
 *  1. Verified benchmark tables from T-195 (report_vi.md, trajectory_summary.csv,
 *     raw_vs_resampled.csv), merged with live /api/v1/episodes/{id}/comparison.
 *  2. createRealDataAdapter() — single API boundary calling api.js + variant-aware
 *     endpoints with per-(episode, variant) caching for scene & ~7 MB timeline,
 *     and VNL1 binary points decoding without `vr` or `max`.
 *  3. createRealTrajectoryOverlay() — attaches ground-truth future paths (from
 *     scene frames), all actor predicted paths (from timeline pred_traj_world),
 *     and 1 s / 3 s error bridges onto View3D's lidarGroup without editing view3d.js.
 *  4. DOM, SVG sparkline, playback, and side-by-side raw vs resampled UI controller.
 */

import * as THREE from 'three';
import { api } from './api.js';
import { View3D, clsVi } from './view3d.js';

const DEFAULT_M2_THRESHOLD = 0.9360865950584413;
const TTA_FLOOR_S = 0.05;
const TTA_FLOOR_WARN_S = 0.10;
const PLAYBACK_HZ = 10;
const FUTURE_HORIZON_STEPS = 30; // 3.0 s at 10 Hz
const POINTS_CACHE_LIMIT = 64;

/* =========================================================================
 * 1. MEASURED BENCHMARK TABLES (T-195 report_vi.md, trajectory_summary.csv,
 *    raw_vs_resampled.csv) — live /comparison values merge cleanly on top.
 * ========================================================================= */

const DRIVE_ORDER = [
  'real_kitti_0001',
  'real_kitti_0005',
  'real_nusc_0061',
  'real_nusc_0103',
];

const DRIVE_META = {
  real_kitti_0001: {
    title: 'KITTI 0001',
    dataset: 'KITTI',
    beams: 64,
    country: 'Đức',
    location: 'Karlsruhe',
    desc: 'Đường đô thị · 60 khung (6,0 s)',
    defaultFrame: 26,
  },
  real_kitti_0005: {
    title: 'KITTI 0005',
    dataset: 'KITTI',
    beams: 64,
    country: 'Đức',
    location: 'Karlsruhe',
    desc: 'Đường đô thị · 80 khung (8,0 s)',
    defaultFrame: 70,
  },
  real_nusc_0061: {
    title: 'nuScenes 0061',
    dataset: 'nuScenes',
    beams: 32,
    country: 'Singapore',
    location: 'One-North',
    desc: 'Đô thị One-North · 80 khung (8,0 s)',
    defaultFrame: 79,
  },
  real_nusc_0103: {
    title: 'nuScenes 0103',
    dataset: 'nuScenes',
    beams: 32,
    country: 'Mỹ',
    location: 'Boston Seaport',
    desc: 'Đô thị Boston Seaport · 60 khung (6,0 s)',
    defaultFrame: 20,
  },
};

// Measured LiDAR sensor characteristics (report_vi.md Part A) & car ADE/FDE (trajectory_summary.csv)
const BENCHMARK_REAL_VS_SIM = {
  kitti: {
    label: 'KITTI (64 tia)',
    n_frames: 140,
    n_boxes: 529,
    points_mean: 112807.16428571429,
    points_60m_mean: 112807.16428571429,
    beam_spacing_median_deg: 0.3499999999999801,
    ground_ring_spacing_median_m: 0.30341408914350687,
    ground_ring_spacing_p90_m: 2.354069193543061,
    max_range_m: 59.74427450392213,
    max_range_60m_m: 59.74427450392213,
    empty_grid_60m_mean: 0.2745254216269841,
    edge_pairs: 10305,
    valid_pairs: 5720234,
    points_on_car_20_30m: 277.3719008264463,
    car_20_30m_n: 121,
    car_1s: { n: 194, tracks: 8, ade_m: 0.24554233854031743, fde_m: 0.4828468419572976 },
    car_2s: { n: 121, tracks: 6, ade_m: 0.6507680710127615, fde_m: 1.4842245689639855 },
    car_3s: { n: 70, tracks: 4, ade_m: 1.291884067761081, fde_m: 3.224890214094197 },
  },
  sim: {
    label: 'Mô phỏng (SIM64)',
    n_frames: 140,
    n_boxes: 3492,
    points_mean: 50160.24285714285,
    points_60m_mean: 50160.114285714284,
    beam_spacing_median_deg: 0.5555999999999983,
    ground_ring_spacing_median_m: 0.323137927406119,
    ground_ring_spacing_p90_m: 4.180269937034183,
    max_range_m: 60.116663580075695,
    max_range_60m_m: 59.999404997049766,
    empty_grid_60m_mean: 0.22953794642857142,
    edge_pairs: 13976,
    valid_pairs: 5570592,
    points_on_car_20_30m: 290.90909090909093,
    car_20_30m_n: 11,
    car_1s: { n: 34, tracks: 1, ade_m: 0.1385377778260974, fde_m: 0.24229215253436803 },
    car_2s: { n: 24, tracks: 1, ade_m: 0.35807062727828615, fde_m: 0.6860876137341876 },
    car_3s: { n: 14, tracks: 1, ade_m: 0.860992746837773, fde_m: 1.649533554753776 },
  },
  nuscenes: {
    label: 'nuScenes (32 tia)',
    n_frames: 140,
    n_boxes: 6007,
    points_mean: 34724.1,
    points_60m_mean: 32469.0,
    beam_spacing_median_deg: 1.3337,
    ground_ring_spacing_median_m: 0.561,
    ground_ring_spacing_p90_m: 6.502,
    max_range_m: 105.193,
    max_range_60m_m: 60.0,
    empty_grid_60m_mean: 0.2039,
    edge_pairs: 13959,
    valid_pairs: 3003871,
    points_on_car_20_30m: 31.2,
    car_20_30m_n: 236,
    car_1s: { n: 411, tracks: 16, ade_m: 0.23573587408911792, fde_m: 0.4483676362508346 },
    car_2s: { n: 389, tracks: 15, ade_m: 0.5827276638778329, fde_m: 1.4576279994645893 },
    car_3s: { n: 369, tracks: 15, ade_m: 1.1605142952936585, fde_m: 3.1183851036827606 },
  },
};

// Exact measured prediction comparison across raw vs resampled LiDAR (raw_vs_resampled.csv)
const RAW_VS_RESAMPLED_TABLE = {
  real_kitti_0001: {
    raw: {
      frames: 60, candidate_frames: 27, p_max: 0.5291398763656616, p_mean: 0.16437769034808433,
      frames_p_ge_0_5: 3, alarms: 0, tta_median_s: 0.05842665769159794, points_60m_mean: 115636.86666666667,
      cars_1s: { n: 92, ade_m: 0.16148910879250686, fde_m: 0.281561279739369 },
      cars_3s: { n: 8, ade_m: 0.4955641387057967, fde_m: 0.9641840948327016 },
    },
    resampled: {
      frames: 60, candidate_frames: 27, p_max: 0.5144802927970886, p_mean: 0.16011623063435157,
      frames_p_ge_0_5: 2, alarms: 0, tta_median_s: 0.05926787480711937, points_60m_mean: 36903.53333333333,
      cars_1s: { n: 86, ade_m: 0.1573240315103132, fde_m: 0.2760076855709228 },
      cars_3s: { n: 6, ade_m: 0.4963376720235592, fde_m: 0.9852247632685467 },
    },
  },
  real_kitti_0005: {
    raw: {
      frames: 80, candidate_frames: 22, p_max: 0.4426378905773163, p_mean: 0.12509770221076905,
      frames_p_ge_0_5: 0, alarms: 0, tta_median_s: 1.6322402954101562, points_60m_mean: 110684.8875,
      cars_1s: { n: 102, ade_m: 0.3213550555677543, fde_m: 0.6643985255264097 },
      cars_3s: { n: 62, ade_m: 1.3946350263488594, fde_m: 3.5165942294827772 },
    },
    resampled: {
      frames: 80, candidate_frames: 22, p_max: 0.4426378905773163, p_mean: 0.12509997631423175,
      frames_p_ge_0_5: 0, alarms: 0, tta_median_s: 1.6322402954101562, points_60m_mean: 35882.825,
      cars_1s: { n: 102, ade_m: 0.3213461901393036, fde_m: 0.6643766336652807 },
      cars_3s: { n: 62, ade_m: 1.3945941714591255, fde_m: 3.516554103993563 },
    },
  },
  real_nusc_0061: {
    raw: {
      frames: 80, candidate_frames: 55, p_max: 0.20077946782112122, p_mean: 0.12391515144457418,
      frames_p_ge_0_5: 0, alarms: 0, tta_median_s: 0.05000000074505806, points_60m_mean: 34091.4125,
      cars_1s: { n: 262, ade_m: 0.2522063192940185, fde_m: 0.4736322086785706 },
      cars_3s: { n: 262, ade_m: 1.2667819952997543, fde_m: 3.3696079423232184 },
    },
    resampled: {
      frames: 80, candidate_frames: 61, p_max: 0.20103579759597778, p_mean: 0.1270364680017034,
      frames_p_ge_0_5: 0, alarms: 0, tta_median_s: 0.05000000074505806, points_60m_mean: 19683.4625,
      cars_1s: { n: 268, ade_m: 0.25832976972128735, fde_m: 0.4845545264690988 },
      cars_3s: { n: 268, ade_m: 1.282974728511421, fde_m: 3.4007098113714846 },
    },
  },
  real_nusc_0103: {
    raw: {
      frames: 60, candidate_frames: 46, p_max: 0.7017545104026794, p_mean: 0.43611402147346073,
      frames_p_ge_0_5: 41, alarms: 0, tta_median_s: 0.05000000074505806, points_60m_mean: 34556.11666666667,
      cars_1s: { n: 149, ade_m: 0.206774420104662, fde_m: 0.4039426833913256 },
      cars_3s: { n: 107, ade_m: 0.9003074036899477, fde_m: 2.503241330563135 },
    },
    resampled: {
      frames: 60, candidate_frames: 46, p_max: 0.7161628007888794, p_mean: 0.4389953003989326,
      frames_p_ge_0_5: 41, alarms: 0, tta_median_s: 0.05000000074505806, points_60m_mean: 18002.916666666668,
      cars_1s: { n: 155, ade_m: 0.23985433386321672, fde_m: 0.4664856296815723 },
      cars_3s: { n: 114, ade_m: 1.0244423529600875, fde_m: 2.7158144187733533 },
    },
  },
};

/* =========================================================================
 * 2. SINGLE DATA ADAPTER (real /api/v1 via api.js + variant-aware endpoints)
 * ========================================================================= */

function createRealDataAdapter() {
  const BASE = (globalThis.VN_API_ORIGIN || '') + '/api/v1';

  const episodeMetaCache = new Map();
  const comparisonCache = new Map();
  const sceneCache = new Map();
  const timelineCache = new Map();
  const pointsCache = new Map();

  function authHeaders() {
    try {
      const tok = localStorage.getItem('hsgd.token');
      return tok ? { Authorization: 'Bearer ' + tok } : {};
    } catch (_) {
      return {};
    }
  }

  async function fetchSameOriginJson(path) {
    let r = await fetch(BASE + path, {
      headers: { Accept: 'application/json', ...authHeaders() },
      credentials: 'same-origin',
    });
    if (r.status === 401) {
      await api.episodes({ kind: 'real_prediction_only' });
      r = await fetch(BASE + path, {
        headers: { Accept: 'application/json', ...authHeaders() },
        credentials: 'same-origin',
      });
    }
    if (!r.ok) {
      let msg = `Lỗi ${r.status}`;
      try {
        const j = await r.json();
        if (j && typeof j.detail === 'string') msg = j.detail;
      } catch (_) { /* ignore */ }
      throw new Error(msg);
    }
    return r.json();
  }

  function decodeVnlPoints(buf) {
    if (!buf || buf.byteLength < 12) {
      return { n: 0, xyz: new Float32Array(0), inten: new Uint8Array(0), vr: null };
    }
    const dv = new DataView(buf);
    const n = dv.getUint32(4, true);
    const scale = dv.getFloat32(8, true);
    if (!n || buf.byteLength < 12 + n * 7) {
      return { n: 0, xyz: new Float32Array(0), inten: new Uint8Array(0), vr: null };
    }
    const q = new Int16Array(buf, 12, n * 3);
    const inten = new Uint8Array(buf, 12 + n * 6, n);
    const xyz = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i += 1) xyz[i] = q[i] * scale;
    let vr = null;
    if (dv.getUint8(3) === 50 && buf.byteLength >= 12 + n * 9) {
      const raw = new Int16Array(buf.slice(12 + n * 7, 12 + n * 9));
      vr = new Float32Array(n);
      for (let i = 0; i < n; i += 1) vr[i] = raw[i] / 100;
    }
    return { n, xyz, inten, vr };
  }

  function pickLod() {
    if (window.innerWidth <= 640) return 'phone';
    if (globalThis.VN_API_ORIGIN) return 'web';
    return 'desktop';
  }

  function extractRealEpisodes(payload) {
    const rawItems = Array.isArray(payload)
      ? payload
      : (payload && Array.isArray(payload.items) ? payload.items : []);
    const realOnly = rawItems.filter((ep) => ep && ep.kind === 'real_prediction_only');
    realOnly.sort((a, b) => {
      const ia = DRIVE_ORDER.indexOf(a.id);
      const ib = DRIVE_ORDER.indexOf(b.id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return String(a.id).localeCompare(String(b.id));
    });
    return realOnly;
  }

  return {
    async listRealEpisodes() {
      let payload = await api.episodes({ kind: 'real_prediction_only' });
      let items = extractRealEpisodes(payload);
      if (!items.length) {
        payload = await api.episodes({ scope: 'all', kind: 'real_prediction_only' });
        items = extractRealEpisodes(payload);
      }
      return items;
    },

    async getEpisodeMeta(id) {
      if (episodeMetaCache.has(id)) return episodeMetaCache.get(id);
      const meta = await api.episode(id);
      episodeMetaCache.set(id, meta);
      return meta;
    },

    async getComparison(id) {
      if (comparisonCache.has(id)) return comparisonCache.get(id);
      const data = typeof api.comparison === 'function'
        ? await api.comparison(id)
        : await fetchSameOriginJson(`/episodes/${encodeURIComponent(id)}/comparison`);
      comparisonCache.set(id, data);
      return data;
    },

    async getScene(id, variant = 'raw') {
      const v = variant === 'resampled' ? 'resampled' : 'raw';
      const key = `${id}:${v}`;
      if (sceneCache.has(key)) return sceneCache.get(key);
      const data = v === 'raw'
        ? await api.scene(id)
        : await fetchSameOriginJson(`/episodes/${encodeURIComponent(id)}/scene?variant=resampled`);
      sceneCache.set(key, data);
      return data;
    },

    async getTimeline(id, variant = 'raw') {
      const v = variant === 'resampled' ? 'resampled' : 'raw';
      const key = `${id}:${v}`;
      if (timelineCache.has(key)) return timelineCache.get(key);
      const data = v === 'raw'
        ? await api.timeline(id)
        : await fetchSameOriginJson(`/episodes/${encodeURIComponent(id)}/timeline?variant=resampled`);
      timelineCache.set(key, data);
      return data;
    },

    getCachedTimeline(id, variant = 'raw') {
      const v = variant === 'resampled' ? 'resampled' : 'raw';
      return timelineCache.get(`${id}:${v}`) || null;
    },

    async getPoints(id, frameIdx, variant = 'raw', lodOverride = null) {
      const v = variant === 'resampled' ? 'resampled' : 'raw';
      const lod = lodOverride || pickLod();
      const key = `${id}:${v}:${lod}:${frameIdx}`;
      if (pointsCache.has(key)) return pointsCache.get(key);

      // Real packs accept lod=web|phone|desktop and optional variant=resampled (never max or vr).
      const params = new URLSearchParams({ lod });
      if (v === 'resampled') params.set('variant', 'resampled');
      const url = `${BASE}/episodes/${encodeURIComponent(id)}/frames/${frameIdx}/points?${params.toString()}`;
      let r = await fetch(url, { headers: authHeaders(), credentials: 'same-origin' });
      if (r.status === 401) {
        await api.episodes({ kind: 'real_prediction_only' });
        r = await fetch(url, { headers: authHeaders(), credentials: 'same-origin' });
      }
      if (!r.ok) throw new Error(`Lỗi ${r.status} khi tải điểm LiDAR khung ${frameIdx}`);
      const buf = await r.arrayBuffer();
      const pc = decodeVnlPoints(buf);

      if (pointsCache.size >= POINTS_CACHE_LIMIT) {
        const oldestKey = pointsCache.keys().next().value;
        pointsCache.delete(oldestKey);
      }
      pointsCache.set(key, pc);
      return pc;
    },
  };
}

/* =========================================================================
 * 3. COORDINATE MATH & GROUND-TRUTH FUTURE PATH + 3D OVERLAY ON VIEW3D
 * ========================================================================= */

// Verified against api_scene_upto3.json trails and api_timeline_sample.json pred_path/pred_traj_world:
// Ego frame: +x right, +y up, +z forward.
function localToWorld(lx, lz, ego) {
  const c = Math.cos(ego.yaw);
  const s = Math.sin(ego.yaw);
  return [
    ego.x + lx * c + lz * s,
    ego.z - lx * s + lz * c,
  ];
}

function worldToLocal(wx, wz, ego) {
  const c = Math.cos(ego.yaw);
  const s = Math.sin(ego.yaw);
  const dx = wx - ego.x;
  const dz = wz - ego.z;
  return [
    dx * c - dz * s,
    dx * s + dz * c,
  ];
}

function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function computeCausalSpeeds(frames, frameIdx) {
  const speeds = new Map();
  if (!Array.isArray(frames) || frameIdx <= 0 || frameIdx >= frames.length) return speeds;
  const cur = frames[frameIdx];
  const prev = frames[frameIdx - 1];
  if (!cur || !prev || !cur.ego || !prev.ego) return speeds;
  const dt = Math.max(0.01, (cur.t ?? frameIdx * 0.1) - (prev.t ?? (frameIdx - 1) * 0.1));

  const prevMap = new Map();
  for (const a of prev.seen || []) prevMap.set(a.id, a);
  for (const a of prev.hidden || []) if (!prevMap.has(a.id)) prevMap.set(a.id, a);

  for (const a of cur.seen || []) {
    const pa = prevMap.get(a.id);
    if (!pa || !a.c || !pa.c) continue;
    const wCur = localToWorld(a.c[0], a.c[2], cur.ego);
    const wPrev = localToWorld(pa.c[0], pa.c[2], prev.ego);
    speeds.set(a.id, dist2D(wCur, wPrev) / dt);
  }
  return speeds;
}

/**
 * Compute ground-truth future paths (from subsequent scene frames) alongside
 * predicted paths (from timeline row.pred_traj_world / row.pred_path) in current
 * ego coordinates, plus live 1 s / 3 s trajectory errors for visible actors.
 */
function buildFuturePathsAndErrors(frames, row, frameIdx) {
  const empty = {
    egoGtLocal: [],
    gtByActorLocal: new Map(),
    predByActorLocal: new Map(),
    errorBridges: [],
    markerVerts: [],
    markerColors: [],
    metrics: {
      focusActorId: row && row.actor_id != null ? row.actor_id : null,
      focus1s: null,
      focus3s: null,
      mean1s: null,
      mean3s: null,
      matched1s: 0,
      matched3s: 0,
      remainingSteps: Math.max(0, (frames ? frames.length - 1 : 0) - frameIdx),
    },
  };

  if (!Array.isArray(frames) || !frames[frameIdx] || !frames[frameIdx].ego) return empty;

  const curFrame = frames[frameIdx];
  const curEgo = curFrame.ego;
  const maxK = Math.min(FUTURE_HORIZON_STEPS, frames.length - 1 - frameIdx);

  // 1. Ego ground-truth future path in current ego coordinates
  const egoGtLocal = [[0, 0]];
  for (let k = 1; k <= maxK; k += 1) {
    const f = frames[frameIdx + k];
    if (!f || !f.ego) break;
    egoGtLocal.push(worldToLocal(f.ego.x, f.ego.z, curEgo));
  }

  // 2. Index actors in future frames [frameIdx + 1 .. frameIdx + maxK]
  const futureActorMaps = [];
  for (let k = 1; k <= maxK; k += 1) {
    const f = frames[frameIdx + k];
    const m = new Map();
    if (f) {
      for (const a of f.seen || []) m.set(a.id, a);
      for (const a of f.hidden || []) if (!m.has(a.id)) m.set(a.id, a);
    }
    futureActorMaps.push({ ego: f ? f.ego : null, map: m });
  }

  // 3. Build continuous ground-truth future trajectories for every visible actor
  const gtByActorLocal = new Map();
  const gtByActorWorld = new Map();
  for (const a of curFrame.seen || []) {
    if (!a.c) continue;
    const localPts = [[a.c[0], a.c[2]]];
    const worldPts = [localToWorld(a.c[0], a.c[2], curEgo)];
    for (let k = 1; k <= maxK; k += 1) {
      const slot = futureActorMaps[k - 1];
      const fa = slot.map.get(a.id);
      if (!fa || !fa.c || !slot.ego) break;
      const wp = localToWorld(fa.c[0], fa.c[2], slot.ego);
      worldPts.push(wp);
      localPts.push(worldToLocal(wp[0], wp[1], curEgo));
    }
    if (localPts.length > 1) {
      gtByActorLocal.set(String(a.id), localPts);
      gtByActorWorld.set(String(a.id), worldPts);
    }
  }

  // 4. Convert predicted world trajectories into current ego local coordinates
  const predByActorLocal = new Map();
  const predByActorWorld = new Map();
  const seenMap = new Map((curFrame.seen || []).map((a) => [String(a.id), a]));

  if (row && row.pred_traj_world && typeof row.pred_traj_world === 'object') {
    for (const [idStr, pts] of Object.entries(row.pred_traj_world)) {
      if (!Array.isArray(pts) || pts.length < 2) continue;
      const localPts = pts.map((p) => worldToLocal(p[0], p[1], curEgo));
      const actor = seenMap.get(String(idStr));
      if (actor && actor.c && dist2D(localPts[0], [actor.c[0], actor.c[2]]) > 0.35) {
        localPts.unshift([actor.c[0], actor.c[2]]);
      }
      predByActorLocal.set(String(idStr), localPts);
      predByActorWorld.set(String(idStr), pts);
    }
  }

  if (row && row.actor_id != null) {
    const focusKey = String(row.actor_id);
    if (!predByActorLocal.has(focusKey) && Array.isArray(row.pred_path) && row.pred_path.length > 1) {
      predByActorLocal.set(focusKey, row.pred_path.map((p) => [p[0], p[1]]));
    }
  }

  // 5. Compute live per-frame ADE/FDE at 1 s and 3 s (skipping t = 0 as in T-195)
  const focusKey = row && row.actor_id != null ? String(row.actor_id) : null;
  let sumAde1 = 0; let sumFde1 = 0; let n1 = 0;
  let sumAde3 = 0; let sumFde3 = 0; let n3 = 0;
  let focus1s = null;
  let focus3s = null;

  const errorBridges = [];
  const markerVerts = [];
  const markerColors = [];

  for (const [idStr, predWorld] of predByActorWorld.entries()) {
    const gtWorld = gtByActorWorld.get(idStr);
    if (!gtWorld || gtWorld.length < 2 || predWorld.length < 2) continue;

    // Detect whether predWorld is 10 Hz (~30 pts) or 5 Hz (~15 pts) and whether index 0 is t=0 or t=dt
    const stepFrames = predWorld.length <= 18 ? 2 : 1;
    let predOffset = 0;
    if (predWorld.length === 30 || predWorld.length === 15) {
      predOffset = 0;
    } else if (predWorld.length === 31 || predWorld.length === 16) {
      predOffset = 1;
    } else {
      const d0 = dist2D(predWorld[0], gtWorld[0]);
      const gtStep1 = gtWorld[Math.min(stepFrames, gtWorld.length - 1)];
      const d1 = dist2D(predWorld[0], gtStep1);
      predOffset = d0 <= d1 ? 1 : 0;
    }

    const evalHorizon = (horizonSteps) => {
      const nPredSteps = Math.floor(horizonSteps / stepFrames);
      if (gtWorld.length <= horizonSteps) return null;
      if (predOffset + nPredSteps - 1 >= predWorld.length) return null;
      let errSum = 0;
      let lastErr = 0;
      let lastPredW = null;
      let lastGtW = null;
      for (let s = 1; s <= nPredSteps; s += 1) {
        const pw = predWorld[predOffset + s - 1];
        const gw = gtWorld[s * stepFrames];
        const e = dist2D(pw, gw);
        errSum += e;
        lastErr = e;
        lastPredW = pw;
        lastGtW = gw;
      }
      return {
        ade: errSum / nPredSteps,
        fde: lastErr,
        predLocal: worldToLocal(lastPredW[0], lastPredW[1], curEgo),
        gtLocal: worldToLocal(lastGtW[0], lastGtW[1], curEgo),
      };
    };

    const e1 = evalHorizon(10);
    if (e1) {
      sumAde1 += e1.ade;
      sumFde1 += e1.fde;
      n1 += 1;
      if (idStr === focusKey) focus1s = e1;
    }

    const e3 = evalHorizon(30);
    if (e3) {
      sumAde3 += e3.ade;
      sumFde3 += e3.fde;
      n3 += 1;
      if (idStr === focusKey) focus3s = e3;
    }

    // Draw visual error bridge & endpoint markers for the flagged actor (or top horizon endpoints)
    if (idStr === focusKey || (!focusKey && n1 <= 2)) {
      const horizons = [e1, e3].filter(Boolean);
      for (const h of horizons) {
        errorBridges.push(
          h.predLocal[0], 0.14, h.predLocal[1],
          h.gtLocal[0], 0.14, h.gtLocal[1]
        );
        // Predicted endpoint (amber)
        markerVerts.push(h.predLocal[0], 0.18, h.predLocal[1]);
        markerColors.push(0.98, 0.58, 0.12);
        // Ground-truth endpoint (green)
        markerVerts.push(h.gtLocal[0], 0.18, h.gtLocal[1]);
        markerColors.push(0.16, 0.82, 0.40);
      }
    }
  }

  return {
    egoGtLocal,
    gtByActorLocal,
    predByActorLocal,
    errorBridges,
    markerVerts,
    markerColors,
    metrics: {
      focusActorId: row && row.actor_id != null ? row.actor_id : null,
      focus1s,
      focus3s,
      mean1s: n1 > 0 ? { ade: sumAde1 / n1, fde: sumFde1 / n1 } : null,
      mean3s: n3 > 0 ? { ade: sumAde3 / n3, fde: sumFde3 / n3 } : null,
      matched1s: n1,
      matched3s: n3,
      remainingSteps: maxK,
    },
  };
}

function createRealTrajectoryOverlay(view3d) {
  const group = new THREE.Group();
  group.name = 'realTrajectoryOverlay';
  view3d.lidarGroup.add(group);

  const mkSegments = (color, dashed, dashSize = 0.5, gapSize = 0.35) => {
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color, dashSize, gapSize })
      : new THREE.LineBasicMaterial({ color });
    const obj = new THREE.LineSegments(new THREE.BufferGeometry(), mat);
    obj.frustumCulled = false;
    group.add(obj);
    return obj;
  };

  const gtActorsLine = mkSegments(0x22c55e, true, 0.55, 0.35);
  const gtEgoLine = mkSegments(0x38bdf8, true, 0.6, 0.4);
  const predActorsLine = mkSegments(0xf59e0b, false);
  const predFocusLine = mkSegments(0xf97316, false);
  const errBridgeLine = mkSegments(0xef4444, true, 0.25, 0.2);

  const markers = new THREE.Points(
    new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ size: 6.5, sizeAttenuation: false, vertexColors: true })
  );
  markers.frustumCulled = false;
  group.add(markers);

  function setLineArr(obj, arr, dashed) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    obj.geometry.dispose();
    obj.geometry = geo;
    if (dashed) obj.computeLineDistances();
  }

  function pushPolyline(out, pts, y) {
    if (!Array.isArray(pts) || pts.length < 2) return;
    for (let i = 0; i + 1 < pts.length; i += 1) {
      out.push(pts[i][0], y, pts[i][1], pts[i + 1][0], y, pts[i + 1][1]);
    }
  }

  return {
    update(paths, focusActorId) {
      const gtArr = [];
      for (const pts of paths.gtByActorLocal.values()) {
        pushPolyline(gtArr, pts, 0.11);
      }

      const egoArr = [];
      pushPolyline(egoArr, paths.egoGtLocal, 0.09);

      const predArr = [];
      const focusArr = [];
      const focusKey = focusActorId != null ? String(focusActorId) : null;
      for (const [idStr, pts] of paths.predByActorLocal.entries()) {
        if (focusKey && idStr === focusKey) {
          pushPolyline(focusArr, pts, 0.14);
          // Slight lateral offset duplicate for visual boldness in WebGL (lineWidth is 1 px)
          const shifted = pts.map(([x, z]) => [x + 0.08, z]);
          pushPolyline(focusArr, shifted, 0.14);
        } else {
          pushPolyline(predArr, pts, 0.12);
        }
      }

      setLineArr(gtActorsLine, gtArr, true);
      setLineArr(gtEgoLine, egoArr, true);
      setLineArr(predActorsLine, predArr, false);
      setLineArr(predFocusLine, focusArr, false);
      setLineArr(errBridgeLine, paths.errorBridges, true);

      const mGeo = new THREE.BufferGeometry();
      mGeo.setAttribute('position', new THREE.Float32BufferAttribute(paths.markerVerts, 3));
      mGeo.setAttribute('color', new THREE.Float32BufferAttribute(paths.markerColors, 3));
      markers.geometry.dispose();
      markers.geometry = mGeo;

      view3d.render();
    },
  };
}

/* =========================================================================
 * 4. FORMATTERS & HELPERS
 * ========================================================================= */

function fmtNum(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return Number(value).toFixed(decimals).replace('.', ',');
}

function fmtInt(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return String(Math.round(Number(value))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function fmtSource(row) {
  if (!row) return '—';
  if (row.source_vi) return row.source_vi;
  if (row.source === 'ensemble') return 'Tổ hợp M2 + M2-hazard';
  if (row.source === 'M1') return 'M1 dự phòng';
  return row.source ? String(row.source) : '—';
}

function readRowP(row) {
  if (!row) return null;
  if (typeof row.p_conflict === 'number') return row.p_conflict;
  if (typeof row.p === 'number') return row.p;
  return null;
}

function readRowTta(row) {
  if (!row) return null;
  if (typeof row.tta === 'number') return row.tta;
  if (typeof row.tta_s === 'number') return row.tta_s;
  return null;
}

function readModelProb(pByModel, candidates) {
  if (!pByModel || typeof pByModel !== 'object') return null;
  for (const k of candidates) {
    if (typeof pByModel[k] === 'number') return pByModel[k];
  }
  return null;
}

function getDriveMeta(ep) {
  const known = DRIVE_META[ep.id];
  if (known) return known;
  const isKitti = String(ep.source || '').toUpperCase().includes('KITTI');
  return {
    title: ep.title_vi || ep.id,
    dataset: ep.source || (isKitti ? 'KITTI' : 'nuScenes'),
    beams: ep.lidar?.beams || ep.sensor?.beams || (isKitti ? 64 : 32),
    country: ep.map || 'Dữ liệu thật',
    location: ep.source_label || ep.map || '',
    desc: `${ep.n_frames || 0} khung (${fmtNum(ep.duration_s || 0, 1)} s)`,
    defaultFrame: null,
  };
}

function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

/* =========================================================================
 * 5. PAGE STATE & DOM REFERENCES
 * ========================================================================= */

const state = {
  episodes: [],
  activeId: null,
  activeMeta: null,
  activeComparison: null,
  activeScene: null,
  activeTimeline: null,
  frameIndex: 0,
  variant: 'raw', // 'raw' | 'resampled'
  camMode: 'perspective',
  playing: false,
  playSpeed: 1,
  playTimer: null,
  loadSeq: 0,
  pointsSeq: 0,
  lastFrameMetrics: null,
  lastPointCount: null,
  benchmark: {
    kitti: { ...BENCHMARK_REAL_VS_SIM.kitti },
    sim: { ...BENCHMARK_REAL_VS_SIM.sim },
    nuscenes: { ...BENCHMARK_REAL_VS_SIM.nuscenes },
  },
  rawVsResampled: JSON.parse(JSON.stringify(RAW_VS_RESAMPLED_TABLE)),
};

const dom = {
  statusPill: document.getElementById('status-pill'),
  pageError: document.getElementById('page-error'),
  episodeMeta: document.getElementById('episode-meta'),
  episodeGrid: document.getElementById('episode-grid'),
  btnLidarRaw: document.getElementById('btn-lidar-raw'),
  btnLidarResampled: document.getElementById('btn-lidar-resampled'),
  btnCam3d: document.getElementById('btn-cam-3d'),
  btnCamTop: document.getElementById('btn-cam-top'),
  btnCamReset: document.getElementById('btn-cam-reset'),
  btnZoomIn: document.getElementById('btn-zoom-in'),
  btnZoomOut: document.getElementById('btn-zoom-out'),
  lidarVariantReadout: document.getElementById('lidar-variant-readout'),
  rendererBadge: document.getElementById('renderer-badge'),
  viewportHost: document.getElementById('viewport-host'),
  viewportLabels: document.getElementById('viewport-labels'),
  hudDrive: document.getElementById('hud-drive'),
  hudSpeed: document.getElementById('hud-speed'),
  hudPoints: document.getElementById('hud-points'),
  frameReadout: document.getElementById('frame-readout'),
  riskSparkline: document.getElementById('risk-sparkline'),
  btnPlay: document.getElementById('btn-play'),
  btnPrev: document.getElementById('btn-prev'),
  btnNext: document.getElementById('btn-next'),
  frameSlider: document.getElementById('frame-slider'),
  speedSelect: document.getElementById('speed-select'),
  kpiPBox: document.getElementById('kpi-p-box'),
  kpiP: document.getElementById('kpi-p'),
  kpiPBar: document.getElementById('kpi-p-bar'),
  kpiPThreshMark: document.getElementById('kpi-p-thresh-mark'),
  kpiPStatus: document.getElementById('kpi-p-status'),
  kpiThresh: document.getElementById('kpi-thresh'),
  kpiThreshDelta: document.getElementById('kpi-thresh-delta'),
  kpiTtaBox: document.getElementById('kpi-tta-box'),
  kpiTta: document.getElementById('kpi-tta'),
  kpiTtaNote: document.getElementById('kpi-tta-note'),
  kpiActor: document.getElementById('kpi-actor'),
  kpiConflictPos: document.getElementById('kpi-conflict-pos'),
  ttaDomainNote: document.getElementById('tta-domain-note'),
  variantCmpDrive: document.getElementById('variant-cmp-drive'),
  vcmpRawCol: document.getElementById('vcmp-raw-col'),
  vcmpResCol: document.getElementById('vcmp-res-col'),
  vcmpRawBadge: document.getElementById('vcmp-raw-badge'),
  vcmpResBadge: document.getElementById('vcmp-res-badge'),
  vcmpRawPCur: document.getElementById('vcmp-raw-p-cur'),
  vcmpRawTtaCur: document.getElementById('vcmp-raw-tta-cur'),
  vcmpRawPAgg: document.getElementById('vcmp-raw-p-agg'),
  vcmpRawTtaMed: document.getElementById('vcmp-raw-tta-med'),
  vcmpRawPts: document.getElementById('vcmp-raw-pts'),
  vcmpRaw1s: document.getElementById('vcmp-raw-1s'),
  vcmpRaw3s: document.getElementById('vcmp-raw-3s'),
  vcmpResPCur: document.getElementById('vcmp-res-p-cur'),
  vcmpResTtaCur: document.getElementById('vcmp-res-tta-cur'),
  vcmpResPAgg: document.getElementById('vcmp-res-p-agg'),
  vcmpResTtaMed: document.getElementById('vcmp-res-tta-med'),
  vcmpResPts: document.getElementById('vcmp-res-pts'),
  vcmpRes1s: document.getElementById('vcmp-res-1s'),
  vcmpRes3s: document.getElementById('vcmp-res-3s'),
  resamplingGeomNote: document.getElementById('resampling-geom-note'),
  frameDetailBody: document.getElementById('frame-detail-body'),
  episodeSummaryLine: document.getElementById('episode-summary-line'),
  peaksBody: document.getElementById('peaks-body'),
  compareBody: document.getElementById('compare-body'),
  compareFootnote: document.getElementById('compare-footnote'),
  variantAllBody: document.getElementById('variant-all-body'),
  apiNoticeNote: document.getElementById('api-notice-note'),
};

const adapter = createRealDataAdapter();
let view3d = null;
let trajectoryOverlay = null;

function initView3D() {
  if (view3d) return view3d;
  view3d = new View3D(dom.viewportHost, dom.viewportLabels, {
    active: true,
    viewMode: 'lidar',
    maxDpr: 1.5,
  });
  view3d.setPreset('default', true);
  view3d.setStyle({ ptSize: 2.2 });
  trajectoryOverlay = createRealTrajectoryOverlay(view3d);
  dom.rendererBadge.textContent = 'view3d.js · WebGL LiDAR';
  return view3d;
}

function setLoadingStatus(text) {
  if (!text) {
    dom.statusPill.hidden = true;
    dom.statusPill.textContent = '';
    return;
  }
  dom.statusPill.textContent = text;
  dom.statusPill.hidden = false;
}

function showError(msg) {
  if (!msg) {
    dom.pageError.hidden = true;
    dom.pageError.textContent = '';
    return;
  }
  dom.pageError.textContent = msg;
  dom.pageError.hidden = false;
}

function activeM2Threshold() {
  return state.activeTimeline?.predictor?.thresholds?.M2
    ?? state.activeMeta?.predictor?.thresholds?.M2
    ?? DEFAULT_M2_THRESHOLD;
}

function activeFrameCount() {
  const nScene = state.activeScene?.frames?.length || 0;
  const nTl = state.activeTimeline?.rows?.length || 0;
  if (nScene && nTl) return Math.min(nScene, nTl);
  return nScene || nTl || 0;
}

/* =========================================================================
 * 6. MERGE LIVE /comparison DATA INTO TABLES
 * ========================================================================= */

function mergeComparisonIntoState(episodeId, cmp) {
  if (!cmp || typeof cmp !== 'object') return;

  if (cmp.part_a) {
    const mergeSensor = (target, src) => {
      if (!src) return;
      if (typeof src.n_frames === 'number') target.n_frames = src.n_frames;
      if (typeof src.n_boxes === 'number') target.n_boxes = src.n_boxes;
      if (typeof src.points_mean === 'number') target.points_mean = src.points_mean;
      if (typeof src.points_60m_mean === 'number') target.points_60m_mean = src.points_60m_mean;
      if (typeof src.beam_spacing_median_deg === 'number') target.beam_spacing_median_deg = src.beam_spacing_median_deg;
      if (typeof src.ground_ring_spacing_median_m === 'number') target.ground_ring_spacing_median_m = src.ground_ring_spacing_median_m;
      if (typeof src.ground_ring_spacing_p90_m === 'number') target.ground_ring_spacing_p90_m = src.ground_ring_spacing_p90_m;
      if (typeof src.max_range_m === 'number') target.max_range_m = src.max_range_m;
      if (typeof src.max_range_60m_m === 'number') target.max_range_60m_m = src.max_range_60m_m;
      if (typeof src.empty_grid_60m_mean === 'number') target.empty_grid_60m_mean = src.empty_grid_60m_mean;
      if (typeof src.edge_pairs === 'number') target.edge_pairs = src.edge_pairs;
      if (typeof src.valid_pairs === 'number') target.valid_pairs = src.valid_pairs;
      if (src.car_20_30m && typeof src.car_20_30m.points_mean === 'number') {
        target.points_on_car_20_30m = src.car_20_30m.points_mean;
        if (typeof src.car_20_30m.n_boxes === 'number') target.car_20_30m_n = src.car_20_30m.n_boxes;
      }
    };

    if (cmp.part_a.sim64) mergeSensor(state.benchmark.sim, cmp.part_a.sim64);
    if (cmp.part_a.real_sensor) {
      const ds = String(cmp.part_a.real_sensor.dataset || cmp.source || '').toUpperCase();
      if (ds.includes('KITTI')) mergeSensor(state.benchmark.kitti, cmp.part_a.real_sensor);
      else if (ds.includes('NUSC')) mergeSensor(state.benchmark.nuscenes, cmp.part_a.real_sensor);
    }
  }

  if (cmp.prediction && cmp.prediction.raw && cmp.prediction.resampled) {
    state.rawVsResampled[episodeId] = {
      raw: cmp.prediction.raw,
      resampled: cmp.prediction.resampled,
    };
  }
}

/* =========================================================================
 * 7. PLAYBACK
 * ========================================================================= */

function stopPlayback() {
  state.playing = false;
  if (state.playTimer !== null) {
    window.clearInterval(state.playTimer);
    state.playTimer = null;
  }
  dom.btnPlay.textContent = 'Phát';
  dom.btnPlay.setAttribute('aria-pressed', 'false');
}

function startPlayback() {
  const total = activeFrameCount();
  if (total <= 1) return;
  if (state.frameIndex >= total - 1) state.frameIndex = 0;
  stopPlayback();
  state.playing = true;
  dom.btnPlay.textContent = 'Tạm dừng';
  dom.btnPlay.setAttribute('aria-pressed', 'true');

  const stepMs = Math.max(50, Math.round(1000 / (PLAYBACK_HZ * state.playSpeed)));
  state.playTimer = window.setInterval(() => {
    const n = activeFrameCount();
    if (!n || state.frameIndex >= n - 1) {
      stopPlayback();
      return;
    }
    setFrame(state.frameIndex + 1);
  }, stepMs);
}

/* =========================================================================
 * 8. RENDERERS (Episode Cards, Sparkline, Frame Panel, Variant Compare, Tables)
 * ========================================================================= */

function renderEpisodeCards() {
  clearEl(dom.episodeGrid);
  const kittiCount = state.episodes.filter((e) => getDriveMeta(e).dataset === 'KITTI').length;
  const nuscCount = state.episodes.length - kittiCount;

  for (const ep of state.episodes) {
    const m = getDriveMeta(ep);
    const rv = state.rawVsResampled[ep.id];
    const statVariant = rv ? rv[state.variant] || rv.raw : null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ep-card';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', ep.id === state.activeId ? 'true' : 'false');
    btn.dataset.episodeId = ep.id;

    const top = createEl('div', 'ep-top');
    top.appendChild(createEl('span', 'ep-title', m.title));

    const badges = createEl('div', 'ep-badges');
    const beams = ep.lidar?.beams || ep.sensor?.beams || m.beams;
    badges.appendChild(createEl(
      'span',
      'ep-tag ' + (m.dataset === 'KITTI' ? 'is-kitti' : 'is-nuscenes'),
      `${m.dataset} · ${beams} tia`
    ));
    top.appendChild(badges);
    btn.appendChild(top);

    btn.appendChild(createEl('div', 'ep-country', `${m.country} · ${m.location}`));
    btn.appendChild(createEl('div', 'ep-desc', m.desc));

    const statText = statVariant
      ? `P max ${fmtNum(statVariant.p_max, 3)} · TTA tv ${fmtNum(statVariant.tta_median_s, 2)} s · ${statVariant.alarms} cảnh báo`
      : `${ep.n_frames || 0} khung · ${fmtNum(ep.duration_s || 0, 1)} s`;
    btn.appendChild(createEl('div', 'ep-stat', statText));

    btn.addEventListener('click', () => selectEpisode(ep.id));
    dom.episodeGrid.appendChild(btn);
  }

  dom.episodeMeta.textContent = `${state.episodes.length} đoạn lái thật (${kittiCount} KITTI · ${nuscCount} nuScenes)`;
}

function renderSparkline() {
  const svg = dom.riskSparkline;
  clearEl(svg);
  const rows = state.activeTimeline?.rows;
  if (!Array.isArray(rows) || !rows.length) return;

  const ns = 'http://www.w3.org/2000/svg';
  const W = 600;
  const H = 68;
  const padL = 8;
  const padR = 8;
  const padT = 8;
  const padB = 14;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = rows.length;
  const thresh = activeM2Threshold();

  const xOf = (i) => padL + (n > 1 ? (i / (n - 1)) * plotW : 0);
  const yOf = (p) => padT + (1 - Math.max(0, Math.min(1, p))) * plotH;

  // Horizontal threshold line at M2 threshold
  const threshY = yOf(thresh);
  const threshLine = document.createElementNS(ns, 'line');
  threshLine.setAttribute('x1', String(padL));
  threshLine.setAttribute('x2', String(W - padR));
  threshLine.setAttribute('y1', threshY.toFixed(1));
  threshLine.setAttribute('y2', threshY.toFixed(1));
  threshLine.setAttribute('stroke', 'var(--bad)');
  threshLine.setAttribute('stroke-width', '1.2');
  threshLine.setAttribute('stroke-dasharray', '4 3');
  svg.appendChild(threshLine);

  const threshTxt = document.createElementNS(ns, 'text');
  threshTxt.setAttribute('x', String(W - padR - 2));
  threshTxt.setAttribute('y', String(Math.max(10, threshY + 10)));
  threshTxt.setAttribute('text-anchor', 'end');
  threshTxt.setAttribute('fill', 'var(--bad-text)');
  threshTxt.setAttribute('font-size', '9.5');
  threshTxt.setAttribute('font-family', 'var(--mono)');
  threshTxt.textContent = `Ngưỡng ${fmtNum(thresh, 3)}`;
  svg.appendChild(threshTxt);

  // Baseline
  const baseLine = document.createElementNS(ns, 'line');
  baseLine.setAttribute('x1', String(padL));
  baseLine.setAttribute('x2', String(W - padR));
  baseLine.setAttribute('y1', String(padT + plotH));
  baseLine.setAttribute('y2', String(padT + plotH));
  baseLine.setAttribute('stroke', 'var(--line)');
  baseLine.setAttribute('stroke-width', '1');
  svg.appendChild(baseLine);

  // If the other variant's timeline is already cached, plot it faintly behind for visual comparison
  const otherVariant = state.variant === 'raw' ? 'resampled' : 'raw';
  const otherTl = state.activeId ? adapter.getCachedTimeline(state.activeId, otherVariant) : null;
  if (otherTl && Array.isArray(otherTl.rows) && otherTl.rows.length > 1) {
    const oPts = [];
    otherTl.rows.forEach((r, idx) => {
      const p = readRowP(r);
      if (typeof p === 'number') {
        const ox = padL + (otherTl.rows.length > 1 ? (idx / (otherTl.rows.length - 1)) * plotW : 0);
        oPts.push(`${ox.toFixed(1)},${yOf(p).toFixed(1)}`);
      }
    });
    if (oPts.length > 1) {
      const ghost = document.createElementNS(ns, 'polyline');
      ghost.setAttribute('fill', 'none');
      ghost.setAttribute('stroke', 'var(--muted)');
      ghost.setAttribute('stroke-opacity', '0.55');
      ghost.setAttribute('stroke-width', '1.4');
      ghost.setAttribute('stroke-dasharray', '3 3');
      ghost.setAttribute('points', oPts.join(' '));
      svg.appendChild(ghost);
    }
  }

  // Active variant P curve
  const pts = [];
  rows.forEach((r, idx) => {
    const p = readRowP(r);
    if (typeof p === 'number') pts.push(`${xOf(idx).toFixed(1)},${yOf(p).toFixed(1)}`);
  });
  if (pts.length > 1) {
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', 'var(--accent)');
    poly.setAttribute('stroke-width', '2');
    poly.setAttribute('stroke-linejoin', 'round');
    poly.setAttribute('points', pts.join(' '));
    svg.appendChild(poly);
  }

  // Playhead cursor
  const cx = xOf(state.frameIndex);
  const cursor = document.createElementNS(ns, 'line');
  cursor.setAttribute('x1', cx.toFixed(1));
  cursor.setAttribute('x2', cx.toFixed(1));
  cursor.setAttribute('y1', String(padT));
  cursor.setAttribute('y2', String(padT + plotH));
  cursor.setAttribute('stroke', 'var(--text)');
  cursor.setAttribute('stroke-width', '1.4');
  svg.appendChild(cursor);

  const curRow = rows[state.frameIndex];
  const curP = readRowP(curRow);
  if (typeof curP === 'number') {
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', cx.toFixed(1));
    dot.setAttribute('cy', yOf(curP).toFixed(1));
    dot.setAttribute('r', '3.5');
    dot.setAttribute('fill', (curRow.alarm || curP >= thresh) ? 'var(--bad)' : 'var(--accent)');
    svg.appendChild(dot);
  }
}

function renderVariantCompareCard() {
  const id = state.activeId;
  const ep = state.activeMeta || state.episodes.find((e) => e.id === id);
  if (!id || !ep) return;

  const meta = getDriveMeta(ep);
  const pair = state.rawVsResampled[id];
  const rawAgg = pair?.raw || null;
  const resAgg = pair?.resampled || null;

  const isRaw = state.variant === 'raw';
  dom.variantCmpDrive.textContent = meta.title;
  dom.vcmpRawCol.classList.toggle('is-active', isRaw);
  dom.vcmpResCol.classList.toggle('is-active', !isRaw);
  dom.vcmpRawBadge.hidden = !isRaw;
  dom.vcmpResBadge.hidden = isRaw;

  const rawTl = adapter.getCachedTimeline(id, 'raw');
  const resTl = adapter.getCachedTimeline(id, 'resampled');
  const rawRow = rawTl?.rows?.[state.frameIndex] || null;
  const resRow = resTl?.rows?.[state.frameIndex] || null;

  const setFrameVal = (row, pEl, ttaEl, variantName) => {
    if (row) {
      const p = readRowP(row);
      const tta = readRowTta(row);
      pEl.textContent = typeof p === 'number' ? fmtNum(p, 3) : '—';
      ttaEl.textContent = typeof tta === 'number' ? `${fmtNum(tta, 3)} s` : '—';
    } else {
      pEl.textContent = `Bấm "${variantName}"`;
      ttaEl.textContent = '—';
    }
  };

  setFrameVal(rawRow, dom.vcmpRawPCur, dom.vcmpRawTtaCur, 'LiDAR thật');
  setFrameVal(resRow, dom.vcmpResPCur, dom.vcmpResTtaCur, 'Quy đổi');

  const fillAgg = (agg, pAggEl, ttaMedEl, ptsEl, s1El, s3El) => {
    if (!agg) {
      pAggEl.textContent = '—';
      ttaMedEl.textContent = '—';
      ptsEl.textContent = '—';
      s1El.textContent = '—';
      s3El.textContent = '—';
      return;
    }
    pAggEl.textContent = `${fmtNum(agg.p_max, 3)} / ${fmtNum(agg.p_mean, 3)}`;
    ttaMedEl.textContent = `${fmtNum(agg.tta_median_s, 3)} s`;
    ptsEl.textContent = fmtInt(agg.points_60m_mean);
    s1El.textContent = `${fmtNum(agg.cars_1s?.ade_m, 2)} / ${fmtNum(agg.cars_1s?.fde_m, 2)} m`;
    s3El.textContent = `${fmtNum(agg.cars_3s?.ade_m, 2)} / ${fmtNum(agg.cars_3s?.fde_m, 2)} m`;
  };

  fillAgg(rawAgg, dom.vcmpRawPAgg, dom.vcmpRawTtaMed, dom.vcmpRawPts, dom.vcmpRaw1s, dom.vcmpRaw3s);
  fillAgg(resAgg, dom.vcmpResPAgg, dom.vcmpResTtaMed, dom.vcmpResPts, dom.vcmpRes1s, dom.vcmpRes3s);

  const geom = state.activeComparison?.resampling_geometry;
  if (geom) {
    dom.resamplingGeomNote.textContent =
      `Quy đổi SIM64: ${fmtInt(geom.raw_60m_mean)} → ${fmtInt(geom.selected_cells_mean)} điểm/khung`
      + ` (gộp trùng ô: −${fmtInt(geom.cell_collisions_removed_mean)}, ngoài FoV: −${fmtInt(geom.fov_removed_mean)}, `
      + `${fmtNum(geom.occupied_beams_mean, 1)} tia có điểm).`;
  } else {
    dom.resamplingGeomNote.textContent = 'Số liệu tổng hợp lấy từ raw_vs_resampled.csv và API /comparison.';
  }
}

function renderPeaksTable() {
  clearEl(dom.peaksBody);
  const rows = state.activeTimeline?.rows || [];
  const total = activeFrameCount();

  let m2Count = 0;
  let alarmCount = 0;
  for (const r of rows) {
    if (r.source === 'ensemble' || r.valid_m2) m2Count += 1;
    if (r.alarm) alarmCount += 1;
  }
  const variantTag = state.variant === 'raw' ? 'raw' : 'resampled';
  dom.episodeSummaryLine.textContent = `Biến thể ${variantTag} · M2: ${m2Count}/${total} · Cảnh báo: ${alarmCount}`;

  const topRows = rows
    .filter((r) => typeof readRowP(r) === 'number')
    .slice()
    .sort((a, b) => (readRowP(b) - readRowP(a)) || (a.idx - b.idx))
    .slice(0, 4);

  if (!topRows.length) {
    const tr = document.createElement('tr');
    const td = createEl('td', 'muted small', 'Không có khung dữ liệu.');
    td.colSpan = 5;
    tr.appendChild(td);
    dom.peaksBody.appendChild(tr);
    return;
  }

  for (const r of topRows) {
    const idx = typeof r.idx === 'number' ? r.idx : 0;
    const p = readRowP(r);
    const tta = readRowTta(r);
    const tr = document.createElement('tr');
    if (idx === state.frameIndex) tr.className = 'peak-row-active';

    tr.appendChild(createEl('td', 'mono', `#${idx} (${fmtNum(r.t ?? idx * 0.1, 1)} s)`));
    tr.appendChild(createEl('td', 'num mono', fmtNum(p, 3)));
    tr.appendChild(createEl('td', 'num mono', tta !== null ? `${fmtNum(tta, 3)} s` : '—'));
    tr.appendChild(createEl('td', 'mono', r.actor_id != null ? `#${r.actor_id}` : '—'));

    const tdAct = createEl('td', 'num');
    const btn = createEl('button', 'tbtn jump-btn', idx === state.frameIndex ? 'Đang xem' : 'Tới khung');
    btn.type = 'button';
    btn.disabled = idx === state.frameIndex;
    btn.addEventListener('click', () => {
      stopPlayback();
      setFrame(idx);
    });
    tdAct.appendChild(btn);
    tr.appendChild(tdAct);
    dom.peaksBody.appendChild(tr);
  }
}

function renderFramePanel() {
  const total = activeFrameCount();
  if (!total) return;
  const frame = state.activeScene?.frames?.[state.frameIndex] || null;
  const row = state.activeTimeline?.rows?.[state.frameIndex] || null;

  const tSec = row?.t ?? frame?.t ?? state.frameIndex * 0.1;
  dom.frameSlider.max = String(Math.max(0, total - 1));
  dom.frameSlider.value = String(state.frameIndex);
  dom.btnPrev.disabled = state.frameIndex <= 0;
  dom.btnNext.disabled = state.frameIndex >= total - 1;
  dom.frameReadout.textContent = `Khung ${state.frameIndex} / ${total - 1} · t = ${fmtNum(tSec, 1)} s`;

  const m2Thresh = activeM2Threshold();
  const rowThresh = typeof row?.threshold === 'number' ? row.threshold : m2Thresh;
  dom.kpiThresh.textContent = fmtNum(rowThresh, 3);
  dom.kpiPThreshMark.style.left = `${Math.min(99, Math.max(1, rowThresh * 100)).toFixed(1)}%`;

  // KPI 1: Risk P
  const pVal = readRowP(row);
  dom.kpiPBox.classList.remove('is-alarm', 'is-warn');
  if (typeof pVal === 'number') {
    dom.kpiP.textContent = fmtNum(pVal, 3);
    dom.kpiPBar.style.width = `${Math.min(100, Math.max(0, pVal * 100)).toFixed(1)}%`;
    const diff = pVal - rowThresh;
    if (row?.alarm || pVal >= rowThresh) {
      dom.kpiPBox.classList.add('is-alarm');
      dom.kpiPStatus.textContent = 'Vượt ngưỡng cảnh báo';
      dom.kpiThreshDelta.textContent = `+${fmtNum(diff, 3)} (phát cảnh báo)`;
    } else {
      if (pVal >= 0.45) dom.kpiPBox.classList.add('is-warn');
      dom.kpiPStatus.textContent = `Dưới ngưỡng ${fmtNum(rowThresh, 3)}`;
      dom.kpiThreshDelta.textContent = `${fmtNum(diff, 3)} (chưa cảnh báo)`;
    }
  } else {
    dom.kpiP.textContent = '—';
    dom.kpiPBar.style.width = '0%';
    dom.kpiPStatus.textContent = 'Không có dữ liệu';
    dom.kpiThreshDelta.textContent = '—';
  }

  // KPI 3: TTA + 0.05 s domain-shift floor highlight
  const ttaVal = readRowTta(row);
  dom.kpiTtaBox.classList.remove('is-warn');
  dom.ttaDomainNote.classList.remove('is-active');
  if (typeof ttaVal === 'number') {
    dom.kpiTta.textContent = `${fmtNum(ttaVal, 3)} s`;
    if (ttaVal <= TTA_FLOOR_WARN_S) {
      dom.kpiTtaBox.classList.add('is-warn');
      dom.ttaDomainNote.classList.add('is-active');
      dom.kpiTtaNote.textContent = `Gần sàn ${fmtNum(TTA_FLOOR_S, 2)} s (lệch miền)`;
    } else {
      dom.kpiTtaNote.textContent = `Trên sàn ${fmtNum(TTA_FLOOR_S, 2)} s`;
    }
  } else {
    dom.kpiTta.textContent = '—';
    dom.kpiTtaNote.textContent = 'Không có điểm xung đột';
  }

  // KPI 4: Flagged actor & conflict coordinates
  if (row && row.actor_id != null) {
    const actorObj = (frame?.seen || []).find((a) => String(a.id) === String(row.actor_id));
    const clsLabel = actorObj?.cls ? `${clsVi(actorObj.cls)} ` : 'Vật ';
    dom.kpiActor.textContent = `${clsLabel}#${row.actor_id}`;
  } else {
    dom.kpiActor.textContent = 'Không có';
  }

  if (Array.isArray(row?.conflict_point) && row.conflict_point.length >= 2) {
    dom.kpiConflictPos.textContent =
      `x = ${fmtNum(row.conflict_point[0], 2)} m · z = ${fmtNum(row.conflict_point[1], 2)} m (ego)`;
  } else if (Array.isArray(row?.conflict_point_world) && row.conflict_point_world.length >= 2) {
    dom.kpiConflictPos.textContent =
      `X = ${fmtNum(row.conflict_point_world[0], 1)} m · Z = ${fmtNum(row.conflict_point_world[1], 1)} m`;
  } else {
    dom.kpiConflictPos.textContent = 'Chưa có tọa độ xung đột';
  }

  // Frame detail key-value table
  clearEl(dom.frameDetailBody);
  const egoSpeed = typeof row?.ego_speed === 'number'
    ? row.ego_speed
    : (typeof frame?.ego?.speed === 'number' ? frame.ego.speed : null);
  const speedStr = egoSpeed !== null
    ? `${fmtNum(egoSpeed, 2)} m/s (${fmtNum(egoSpeed * 3.6, 1)} km/h)`
    : '—';

  const pM2 = readModelProb(row?.p_by_model, ['M2', 'm2']);
  const pM2h = readModelProb(row?.p_by_model, ['M2h', 'm2h', 'M2-hazard']);
  const pM1 = readModelProb(row?.p_by_model, ['M1', 'm1']);
  const visibleCount = typeof row?.n_input_actors === 'number'
    ? row.n_input_actors
    : (frame?.seen ? frame.seen.length : null);

  const fm = state.lastFrameMetrics;
  let err1sStr = 'Không đủ khung sau (< 1 s)';
  let err3sStr = 'Không đủ khung sau (< 3 s)';
  if (fm) {
    if (fm.focus1s) {
      err1sStr = `${fmtNum(fm.focus1s.ade, 2)} / ${fmtNum(fm.focus1s.fde, 2)} m (vật #${fm.focusActorId})`;
    } else if (fm.mean1s) {
      err1sStr = `${fmtNum(fm.mean1s.ade, 2)} / ${fmtNum(fm.mean1s.fde, 2)} m (TB ${fm.matched1s} vật)`;
    } else if (fm.remainingSteps >= 10) {
      err1sStr = 'Không có vật liên tục 1 s';
    }

    if (fm.focus3s) {
      err3sStr = `${fmtNum(fm.focus3s.ade, 2)} / ${fmtNum(fm.focus3s.fde, 2)} m (vật #${fm.focusActorId})`;
    } else if (fm.mean3s) {
      err3sStr = `${fmtNum(fm.mean3s.ade, 2)} / ${fmtNum(fm.mean3s.fde, 2)} m (TB ${fm.matched3s} vật)`;
    } else if (fm.remainingSteps >= 30) {
      err3sStr = 'Không có vật liên tục 3 s';
    }
  }

  const firedText = Array.isArray(row?.fired) && row.fired.length
    ? row.fired.join(', ')
    : 'Không kích hoạt';

  const detailRows = [
    ['Nhánh dự đoán đang chạy', fmtSource(row)],
    ['Rủi ro nhánh M2-4D', pM2 !== null ? fmtNum(pM2, 3) : 'Chưa chạy (warmup M1)'],
    ['Rủi ro nhánh M2-hazard', pM2h !== null ? fmtNum(pM2h, 3) : 'Chưa chạy (warmup M1)'],
    ['Rủi ro nhánh M1 dự phòng', pM1 !== null ? fmtNum(pM1, 3) : '—'],
    ['Nhánh vượt ngưỡng (fired)', firedText],
    ['Vận tốc xe tự lái', speedStr],
    ['Số vật thể thấy qua LiDAR', visibleCount !== null ? `${visibleCount} vật` : '—'],
    ['Sai số quỹ đạo khung này 1 s (ADE / FDE)', err1sStr],
    ['Sai số quỹ đạo khung này 3 s (ADE / FDE)', err3sStr],
  ];

  for (const [label, val] of detailRows) {
    const tr = document.createElement('tr');
    const th = createEl('th', null, label);
    th.setAttribute('scope', 'row');
    const td = createEl('td', 'num mono', val);
    tr.appendChild(th);
    tr.appendChild(td);
    dom.frameDetailBody.appendChild(tr);
  }

  renderVariantCompareCard();
  renderPeaksTable();
  renderSparkline();
}

function renderComparisonTable() {
  clearEl(dom.compareBody);
  const k = state.benchmark.kitti;
  const s = state.benchmark.sim;
  const n = state.benchmark.nuscenes;

  const makeGroupRow = (title) => {
    const tr = document.createElement('tr');
    tr.className = 'compare-group-row';
    const th = createEl('th', null, title);
    th.colSpan = 4;
    tr.appendChild(th);
    dom.compareBody.appendChild(tr);
  };

  const makeMetricRow = (label, vals, formatter, opts = {}) => {
    const tr = document.createElement('tr');
    const th = createEl('th', null, label);
    th.setAttribute('scope', 'row');
    tr.appendChild(th);

    const maxVal = opts.bar
      ? Math.max(...vals.map((v) => (typeof v === 'number' ? v : 0)), 1e-6)
      : 0;
    const colClasses = ['col-kitti', 'col-sim', 'col-nuscenes'];

    vals.forEach((v, idx) => {
      const td = createEl('td', 'num ' + colClasses[idx]);
      const wrap = createEl('div', 'compare-cell');
      wrap.appendChild(createEl('span', 'compare-val', formatter(v, idx)));
      if (opts.sub && opts.sub[idx]) {
        wrap.appendChild(createEl('span', 'compare-sub', opts.sub[idx]));
      }
      if (opts.bar && typeof v === 'number') {
        const bar = createEl('div', 'compare-bar');
        const fill = createEl('div', 'compare-bar-fill');
        fill.style.width = `${Math.min(100, Math.max(4, (v / maxVal) * 100)).toFixed(1)}%`;
        bar.appendChild(fill);
        wrap.appendChild(bar);
      }
      td.appendChild(wrap);
      tr.appendChild(td);
    });
    dom.compareBody.appendChild(tr);
  };

  makeGroupRow('Đặc trưng cảm biến LiDAR (nhóm cảm biến T-195 A · 140 khung / nguồn)');

  makeMetricRow(
    'Số điểm / khung (trung bình)',
    [k.points_mean, s.points_mean, n.points_mean],
    (v) => fmtInt(v),
    {
      bar: true,
      sub: [
        `≤ 60 m: ${fmtInt(k.points_60m_mean)}`,
        `≤ 60 m: ${fmtInt(s.points_60m_mean)}`,
        `≤ 60 m: ${fmtInt(n.points_60m_mean)}`,
      ],
    }
  );

  makeMetricRow(
    'Khoảng cách góc giữa các tia (trung vị)',
    [k.beam_spacing_median_deg, s.beam_spacing_median_deg, n.beam_spacing_median_deg],
    (v) => `${fmtNum(v, 2)}°`,
    { bar: true }
  );

  makeMetricRow(
    'Khoảng cách vòng tia mặt đất (trung vị / P90)',
    [k.ground_ring_spacing_median_m, s.ground_ring_spacing_median_m, n.ground_ring_spacing_median_m],
    (v, idx) => {
      const p90 = [k.ground_ring_spacing_p90_m, s.ground_ring_spacing_p90_m, n.ground_ring_spacing_p90_m][idx];
      return `${fmtNum(v, 2)} m / ${fmtNum(p90, 2)} m`;
    }
  );

  makeMetricRow(
    'Số điểm trung bình trên ô tô ở 20–30 m',
    [k.points_on_car_20_30m, s.points_on_car_20_30m, n.points_on_car_20_30m],
    (v) => `${fmtNum(v, 1)} điểm`,
    {
      bar: true,
      sub: [
        `${fmtInt(k.car_20_30m_n)} hộp ô tô`,
        `${fmtInt(s.car_20_30m_n)} hộp ô tô`,
        `${fmtInt(n.car_20_30m_n)} hộp ô tô`,
      ],
    }
  );

  makeMetricRow(
    'Tầm đo tối đa lưu / ô lưới trống ≤ 60 m',
    [k.max_range_m, s.max_range_m, n.max_range_m],
    (v, idx) => {
      const emp = [k.empty_grid_60m_mean, s.empty_grid_60m_mean, n.empty_grid_60m_mean][idx];
      return `${fmtNum(v, 1)} m · ${fmtNum(emp * 100, 1)}%`;
    }
  );

  makeMetricRow(
    'Tỷ phần biên vật thể / nền (bước ≥ 1 m)',
    [
      k.edge_pairs / k.valid_pairs,
      s.edge_pairs / s.valid_pairs,
      n.edge_pairs / n.valid_pairs,
    ],
    (v) => `${fmtNum(v * 100, 3)}%`,
    {
      sub: [
        `${fmtInt(k.edge_pairs)} / ${fmtInt(k.valid_pairs)}`,
        `${fmtInt(s.edge_pairs)} / ${fmtInt(s.valid_pairs)}`,
        `${fmtInt(n.edge_pairs)} / ${fmtInt(n.valid_pairs)}`,
      ],
    }
  );

  makeGroupRow('Sai số dự đoán quỹ đạo ô tô — trung bình 48 mẫu M2 (trajectory_summary.csv)');

  makeMetricRow(
    'ADE / FDE ô tô ở 1 s',
    [k.car_1s.ade_m, s.car_1s.ade_m, n.car_1s.ade_m],
    (v, idx) => {
      const c = [k.car_1s, s.car_1s, n.car_1s][idx];
      return `${fmtNum(c.ade_m, 2)} m / ${fmtNum(c.fde_m, 2)} m`;
    },
    {
      bar: true,
      sub: [
        `n = ${k.car_1s.n} (${k.car_1s.tracks} tracks)`,
        `n = ${s.car_1s.n} (${s.car_1s.tracks} track)`,
        `n = ${n.car_1s.n} (${n.car_1s.tracks} tracks)`,
      ],
    }
  );

  makeMetricRow(
    'ADE / FDE ô tô ở 2 s',
    [k.car_2s.ade_m, s.car_2s.ade_m, n.car_2s.ade_m],
    (v, idx) => {
      const c = [k.car_2s, s.car_2s, n.car_2s][idx];
      return `${fmtNum(c.ade_m, 2)} m / ${fmtNum(c.fde_m, 2)} m`;
    },
    {
      sub: [
        `n = ${k.car_2s.n} (${k.car_2s.tracks} tracks)`,
        `n = ${s.car_2s.n} (${s.car_2s.tracks} track)`,
        `n = ${n.car_2s.n} (${n.car_2s.tracks} tracks)`,
      ],
    }
  );

  makeMetricRow(
    'ADE / FDE ô tô ở 3 s',
    [k.car_3s.ade_m, s.car_3s.ade_m, n.car_3s.ade_m],
    (v, idx) => {
      const c = [k.car_3s, s.car_3s, n.car_3s][idx];
      return `${fmtNum(c.ade_m, 2)} m / ${fmtNum(c.fde_m, 2)} m`;
    },
    {
      bar: true,
      sub: [
        `n = ${k.car_3s.n} (${k.car_3s.tracks} tracks)`,
        `n = ${s.car_3s.n} (${s.car_3s.tracks} track)`,
        `n = ${n.car_3s.n} (${n.car_3s.tracks} tracks)`,
      ],
    }
  );

  makeGroupRow('Cỡ mẫu thống kê phần A');

  makeMetricRow(
    'Số khung / số hộp vật thể ≤ 60 m',
    [k.n_frames, s.n_frames, n.n_frames],
    (v, idx) => {
      const boxes = [k.n_boxes, s.n_boxes, n.n_boxes][idx];
      return `${fmtInt(v)} khung · ${fmtInt(boxes)} hộp`;
    }
  );

  const scopeVi = state.activeComparison?.part_a?.scope_vi;
  dom.compareFootnote.textContent = scopeVi
    ? `${scopeVi} Sai số quỹ đạo lấy từ T-195 (trajectory_summary.csv, bộ dự đoán v74e, 48 mẫu M2).`
    : 'Số liệu từ báo cáo T-195 (report_vi.md, trajectory_summary.csv) và API /comparison (140 khung mỗi nguồn).';
}

function renderVariantAllTable() {
  clearEl(dom.variantAllBody);
  const ids = DRIVE_ORDER.filter((id) => state.rawVsResampled[id]);
  for (const id of Object.keys(state.rawVsResampled)) {
    if (!ids.includes(id)) ids.push(id);
  }

  for (const id of ids) {
    const pair = state.rawVsResampled[id];
    const r = pair.raw;
    const rs = pair.resampled;
    const m = DRIVE_META[id] || { title: id, country: '' };

    const tr = document.createElement('tr');
    if (id === state.activeId) tr.className = 'variant-row-active';

    const th = createEl('th', null, `${m.title} (${m.country})`);
    th.setAttribute('scope', 'row');
    tr.appendChild(th);

    tr.appendChild(createEl('td', 'num mono', `${fmtInt(r.points_60m_mean)} / ${fmtInt(rs.points_60m_mean)}`));
    tr.appendChild(createEl('td', 'num mono', `${fmtNum(r.p_max, 3)} / ${fmtNum(rs.p_max, 3)}`));
    tr.appendChild(createEl('td', 'num mono', `${fmtNum(r.p_mean, 3)} / ${fmtNum(rs.p_mean, 3)}`));
    tr.appendChild(createEl('td', 'num mono', `${fmtNum(r.tta_median_s, 3)} s / ${fmtNum(rs.tta_median_s, 3)} s`));
    tr.appendChild(createEl('td', 'num mono', `${r.alarms} / ${rs.alarms}`));
    tr.appendChild(createEl(
      'td',
      'num mono',
      `${fmtNum(r.cars_1s.ade_m, 2)}/${fmtNum(r.cars_1s.fde_m, 2)} → ${fmtNum(rs.cars_1s.ade_m, 2)}/${fmtNum(rs.cars_1s.fde_m, 2)} m`
    ));
    tr.appendChild(createEl(
      'td',
      'num mono',
      `${fmtNum(r.cars_3s.ade_m, 2)}/${fmtNum(r.cars_3s.fde_m, 2)} → ${fmtNum(rs.cars_3s.ade_m, 2)}/${fmtNum(rs.cars_3s.fde_m, 2)} m`
    ));

    dom.variantAllBody.appendChild(tr);
  }

  const notice = state.activeComparison?.notice_vi || state.activeMeta?.notice_vi || '';
  dom.apiNoticeNote.textContent = notice;
}

/* =========================================================================
 * 9. VIEWPORT + POINTS UPDATE
 * ========================================================================= */

async function renderViewportFrame() {
  const id = state.activeId;
  const frames = state.activeScene?.frames;
  const rows = state.activeTimeline?.rows;
  if (!id || !Array.isArray(frames) || !frames.length) return;

  const frame = frames[state.frameIndex];
  const rawRow = rows?.[state.frameIndex] || null;
  if (!frame) return;

  const isRaw = state.variant === 'raw';
  dom.btnLidarRaw.setAttribute('aria-pressed', isRaw ? 'true' : 'false');
  dom.btnLidarResampled.setAttribute('aria-pressed', isRaw ? 'false' : 'true');

  const meta = getDriveMeta(state.activeMeta || { id });
  const speeds = computeCausalSpeeds(frames, state.frameIndex);
  const normalizedRow = rawRow
    ? { ...rawRow, p: readRowP(rawRow), tta: readRowTta(rawRow) }
    : null;

  // Update View3D boxes, trails, conflict beacon & labels
  const v3 = initView3D();
  v3.setFrame(frame, normalizedRow, {
    speeds,
    showTrails: true,
    hideModel: false,
    frameIdx: state.frameIndex,
  });

  // Update ground-truth future paths + predicted trajectories + error bridges
  const paths = buildFuturePathsAndErrors(frames, rawRow, state.frameIndex);
  state.lastFrameMetrics = paths.metrics;
  trajectoryOverlay.update(paths, rawRow?.actor_id ?? null);

  // Update HUD chips & variant readout immediately
  const egoSpeed = typeof rawRow?.ego_speed === 'number'
    ? rawRow.ego_speed
    : (typeof frame.ego?.speed === 'number' ? frame.ego.speed : null);
  dom.hudDrive.textContent = `${meta.title} · ${meta.country}`;
  dom.hudSpeed.textContent = `v = ${egoSpeed !== null ? fmtNum(egoSpeed, 1) + ' m/s' : '—'}`;
  dom.hudPoints.textContent = isRaw
    ? `LiDAR thật · ${fmtInt(frame.n_pts ?? state.lastPointCount)} điểm`
    : `Quy đổi SIM64 · ${fmtInt(frame.n_pts ?? state.lastPointCount)} điểm`;

  const pair = state.rawVsResampled[id];
  const agg = pair ? pair[state.variant] : null;
  const sensorStat = isRaw
    ? (meta.dataset === 'KITTI' ? state.benchmark.kitti : state.benchmark.nuscenes)
    : state.benchmark.sim;
  const variantLabel = isRaw
    ? `LiDAR thật (${meta.dataset} ${meta.beams} tia)`
    : 'Quy đổi kiểu mô phỏng (64 tia SIM64)';
  dom.lidarVariantReadout.textContent =
    `${variantLabel} · TB ${fmtInt(agg?.points_60m_mean ?? sensorStat.points_60m_mean)} điểm ≤ 60 m`
    + ` · bước tia ${fmtNum(sensorStat.beam_spacing_median_deg, 2)}°`;

  // Refresh per-frame metrics panel now that live ADE/FDE are computed
  renderFramePanel();

  // Fetch & draw binary VNL1 LiDAR point cloud for this frame + variant
  const seq = ++state.pointsSeq;
  try {
    const pc = await adapter.getPoints(id, state.frameIndex, state.variant);
    if (seq !== state.pointsSeq) return;
    state.lastPointCount = pc.n;
    v3.setPoints(pc);
    dom.hudPoints.textContent = isRaw
      ? `LiDAR thật · ${fmtInt(pc.n)} điểm hiển thị`
      : `Quy đổi SIM64 · ${fmtInt(pc.n)} điểm hiển thị`;

    // Quietly prefetch next frame during playback so playback stays smooth
    if (state.playing && state.frameIndex + 1 < frames.length) {
      adapter.getPoints(id, state.frameIndex + 1, state.variant).catch(() => {});
    }
  } catch (err) {
    if (seq !== state.pointsSeq) return;
    showError(`Không tải được điểm LiDAR khung ${state.frameIndex}: ${err?.message || String(err)}`);
  }
}

function setFrame(nextIndex) {
  const total = activeFrameCount();
  if (!total) return;
  state.frameIndex = Math.max(0, Math.min(total - 1, nextIndex));
  renderViewportFrame();
}

/* =========================================================================
 * 10. EPISODE & VARIANT LOADING
 * ========================================================================= */

async function loadEpisodeVariant(episodeId, variant, keepFrame) {
  const seq = ++state.loadSeq;
  const v = variant === 'resampled' ? 'resampled' : 'raw';
  const hadCachedTl = Boolean(adapter.getCachedTimeline(episodeId, v));

  showError('');
  setLoadingStatus(hadCachedTl
    ? 'Đang chuyển biến thể…'
    : (v === 'resampled' ? 'Đang tải biến thể quy đổi (~7 MB)…' : 'Đang tải chuỗi dự đoán (~7 MB)…'));

  try {
    const [meta, comparison, scene, timeline] = await Promise.all([
      adapter.getEpisodeMeta(episodeId),
      adapter.getComparison(episodeId),
      adapter.getScene(episodeId, v),
      adapter.getTimeline(episodeId, v),
    ]);
    if (seq !== state.loadSeq) return;

    state.activeId = episodeId;
    state.variant = v;
    state.activeMeta = meta;
    state.activeComparison = comparison;
    state.activeScene = scene;
    state.activeTimeline = timeline;

    mergeComparisonIntoState(episodeId, comparison);

    const total = activeFrameCount();
    if (keepFrame) {
      state.frameIndex = Math.max(0, Math.min(total - 1, state.frameIndex));
    } else {
      const dm = DRIVE_META[episodeId];
      if (dm && typeof dm.defaultFrame === 'number' && dm.defaultFrame < total) {
        state.frameIndex = dm.defaultFrame;
      } else {
        // Default to peak-risk frame
        let bestIdx = 0;
        let bestP = -1;
        (timeline.rows || []).forEach((r, idx) => {
          const p = readRowP(r);
          if (typeof p === 'number' && p > bestP) {
            bestP = p;
            bestIdx = idx;
          }
        });
        state.frameIndex = Math.min(bestIdx, Math.max(0, total - 1));
      }
    }

    renderEpisodeCards();
    renderComparisonTable();
    renderVariantAllTable();
    setLoadingStatus('');
    await renderViewportFrame();
  } catch (err) {
    if (seq !== state.loadSeq) return;
    setLoadingStatus('');
    showError(`Không tải được đoạn lái ${episodeId}: ${err?.message || String(err)}`);
  }
}

async function selectEpisode(episodeId) {
  stopPlayback();
  await loadEpisodeVariant(episodeId, state.variant, false);
}

async function switchVariant(nextVariant) {
  if (!state.activeId || state.variant === nextVariant) return;
  stopPlayback();
  await loadEpisodeVariant(state.activeId, nextVariant, true);
}

/* =========================================================================
 * 11. EVENT WIRING & BOOTSTRAP
 * ========================================================================= */

function bindEvents() {
  dom.btnLidarRaw.addEventListener('click', () => switchVariant('raw'));
  dom.btnLidarResampled.addEventListener('click', () => switchVariant('resampled'));

  dom.btnCam3d.addEventListener('click', () => {
    state.camMode = 'perspective';
    dom.btnCam3d.setAttribute('aria-pressed', 'true');
    dom.btnCamTop.setAttribute('aria-pressed', 'false');
    initView3D().setPreset('default', false);
  });

  dom.btnCamTop.addEventListener('click', () => {
    state.camMode = 'topdown';
    dom.btnCam3d.setAttribute('aria-pressed', 'false');
    dom.btnCamTop.setAttribute('aria-pressed', 'true');
    initView3D().setPreset('top', false);
  });

  dom.btnCamReset.addEventListener('click', () => {
    initView3D().setPreset(state.camMode === 'topdown' ? 'top' : 'default', false);
  });

  // View3D.zoom(f) scales camera distance by f (< 1 zooms in, > 1 zooms out)
  dom.btnZoomIn.addEventListener('click', () => initView3D().zoom(0.8));
  dom.btnZoomOut.addEventListener('click', () => initView3D().zoom(1.25));

  dom.btnPlay.addEventListener('click', () => {
    if (state.playing) stopPlayback();
    else startPlayback();
  });

  dom.btnPrev.addEventListener('click', () => {
    stopPlayback();
    setFrame(state.frameIndex - 1);
  });

  dom.btnNext.addEventListener('click', () => {
    stopPlayback();
    setFrame(state.frameIndex + 1);
  });

  dom.frameSlider.addEventListener('input', () => {
    stopPlayback();
    setFrame(Number(dom.frameSlider.value));
  });

  dom.speedSelect.addEventListener('change', () => {
    state.playSpeed = Number(dom.speedSelect.value) || 1;
    if (state.playing) startPlayback();
  });

  dom.riskSparkline.addEventListener('click', (ev) => {
    const total = activeFrameCount();
    if (total <= 1) return;
    const rect = dom.riskSparkline.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.round(frac * (total - 1));
    stopPlayback();
    setFrame(idx);
  });

  window.addEventListener('keydown', (ev) => {
    const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      stopPlayback();
      setFrame(state.frameIndex - 1);
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      stopPlayback();
      setFrame(state.frameIndex + 1);
    } else if (ev.key === ' ' && tag !== 'button') {
      ev.preventDefault();
      if (state.playing) stopPlayback();
      else startPlayback();
    }
  });

  window.addEventListener('vdrisafe-theme-change', () => {
    renderSparkline();
    if (view3d) view3d.setTheme();
  });
}

async function init() {
  bindEvents();
  initView3D();
  renderComparisonTable();
  renderVariantAllTable();

  setLoadingStatus('Đang tải danh sách đoạn lái thật…');
  try {
    const episodes = await adapter.listRealEpisodes();
    state.episodes = episodes;
    renderEpisodeCards();

    if (episodes.length > 0) {
      await loadEpisodeVariant(episodes[0].id, 'raw', false);
    } else {
      setLoadingStatus('');
      showError('Máy chủ không trả về đoạn lái nào có kind="real_prediction_only".');
    }
  } catch (err) {
    setLoadingStatus('');
    showError(`Không kết nối được API /api/v1/episodes: ${err?.message || String(err)}`);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
