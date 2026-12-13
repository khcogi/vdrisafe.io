/*
 * dashcam_3d.js — Panel 3 (reconstructed 3D scene + response fork simulation)
 * and Panel 1 conflict projection overlay for /dashcam-ca (T-122 / T-130 / T-172).
 *
 * Coordinate convention (from T-120 API contract):
 *   Ego frame: +x forward (metres), +y left (metres), +z up (metres).
 *   Yaw: radians, 0 along +x, counter-clockwise positive toward +y (left).
 *
 * State machine:
 *   idle -> playing -> conflict-paused -> fork-playing -> conflict-paused
 *                                   \-> resumed (when user clicks "Tiếp tục video")
 *
 * Zero external dependencies: pure HTML5 2D Canvas perspective + top-down renderer.
 */
(function (global) {
  'use strict';

  const DEFAULT_FPS = 10;
  const FORK_HOLD_MS = 450; // Short visual pause on conflict frame before 4 s rollout starts
  const NEAR_CLIP = 0.35;

  // Embedded 10-case track quality table from docs/DASHCAM_LAM_MUOT_QUY_DAO_T134.md.
  // Keyed by case id and track variant ('raw' = scene3d, 'refined' = scene3d.refined).
  const TRACK_QUALITY_METRICS = Object.freeze({
    city_dense: Object.freeze({
      raw: Object.freeze({ iouMed: 0.030, headingErrP90Deg: 142.8, wobblePct: 58.2, latJitterP90M: 0.5284 }),
      refined: Object.freeze({ iouMed: 0.030, headingErrP90Deg: 129.9, wobblePct: 0.0, latJitterP90M: 0.3041 }),
    }),
    highway: Object.freeze({
      raw: Object.freeze({ iouMed: 0.034, headingErrP90Deg: 6.0, wobblePct: 0.7, latJitterP90M: 0.3263 }),
      refined: Object.freeze({ iouMed: 0.037, headingErrP90Deg: 3.4, wobblePct: 0.0, latJitterP90M: 0.0497 }),
    }),
    multilane: Object.freeze({
      raw: Object.freeze({ iouMed: 0.050, headingErrP90Deg: 8.3, wobblePct: 13.5, latJitterP90M: 0.0870 }),
      refined: Object.freeze({ iouMed: 0.043, headingErrP90Deg: 21.6, wobblePct: 0.4, latJitterP90M: 0.0626 }),
    }),
    overpass: Object.freeze({
      raw: Object.freeze({ iouMed: 0.051, headingErrP90Deg: 16.3, wobblePct: 14.3, latJitterP90M: 0.1237 }),
      refined: Object.freeze({ iouMed: 0.050, headingErrP90Deg: 18.7, wobblePct: 0.0, latJitterP90M: 0.0504 }),
    }),
    urban_day1: Object.freeze({
      raw: Object.freeze({ iouMed: 0.006, headingErrP90Deg: 40.1, wobblePct: 50.0, latJitterP90M: 0.3638 }),
      refined: Object.freeze({ iouMed: 0.007, headingErrP90Deg: 36.2, wobblePct: 0.0, latJitterP90M: 0.0915 }),
    }),
    vn_dash_08: Object.freeze({
      raw: Object.freeze({ iouMed: 0.289, headingErrP90Deg: 1.9, wobblePct: 0.6, latJitterP90M: 0.1354 }),
      refined: Object.freeze({ iouMed: 0.331, headingErrP90Deg: 9.5, wobblePct: 0.0, latJitterP90M: 0.0177 }),
    }),
    vn_dash_10: Object.freeze({
      raw: Object.freeze({ iouMed: 0.415, headingErrP90Deg: 30.3, wobblePct: 21.2, latJitterP90M: 0.0890 }),
      refined: Object.freeze({ iouMed: 0.552, headingErrP90Deg: 21.0, wobblePct: 0.2, latJitterP90M: 0.0605 }),
    }),
    vn_dash_11: Object.freeze({
      raw: Object.freeze({ iouMed: 0.009, headingErrP90Deg: 9.6, wobblePct: 13.4, latJitterP90M: 0.1863 }),
      refined: Object.freeze({ iouMed: 0.004, headingErrP90Deg: 28.8, wobblePct: 0.0, latJitterP90M: 0.0198 }),
    }),
    vn_dash_12: Object.freeze({
      raw: Object.freeze({ iouMed: null, headingErrP90Deg: null, wobblePct: null, latJitterP90M: null }),
      refined: Object.freeze({ iouMed: null, headingErrP90Deg: null, wobblePct: null, latJitterP90M: null }),
    }),
    vn_dash_13: Object.freeze({
      raw: Object.freeze({ iouMed: 0.184, headingErrP90Deg: 33.8, wobblePct: 13.1, latJitterP90M: 0.2297 }),
      refined: Object.freeze({ iouMed: 0.246, headingErrP90Deg: 16.3, wobblePct: 0.0, latJitterP90M: 0.1173 }),
    }),
  });

  const QUALITY_METRIC_DEFS = Object.freeze([
    Object.freeze({
      key: 'iouMed',
      label: 'IoU trung vị',
      desc: 'Độ khớp hộp 3D chiếu lại với khung 2D phát hiện (cao hơn là tốt hơn).',
      format: (v) => (isFiniteNum(v) ? v.toFixed(3) : 'n/a'),
    }),
    Object.freeze({
      key: 'headingErrP90Deg',
      label: 'Sai hướng p90',
      desc: '90% khung có đầu xe lệch hướng chạy không quá góc này (thấp hơn là tốt hơn).',
      format: (v) => (isFiniteNum(v) ? v.toFixed(1) + '°' : 'n/a'),
    }),
    Object.freeze({
      key: 'wobblePct',
      label: 'Tỉ lệ lắc',
      desc: 'Tỉ lệ khung xe xoay vượt tốc độ quay tối đa (gần 0% là ít lắc).',
      format: (v) => (isFiniteNum(v) ? v.toFixed(1) + '%' : 'n/a'),
    }),
    Object.freeze({
      key: 'latJitterP90M',
      label: 'Giật ngang p90',
      desc: '90% khung có độ rung ngang giữa các khung liên tiếp nhỏ hơn mức này (thấp hơn là êm hơn).',
      format: (v) => (isFiniteNum(v) ? v.toFixed(4) + ' m' : 'n/a'),
    }),
  ]);

  const CLS_VI = {
    car: 'Ô tô',
    ego: 'Xe của bạn',
    motorcycle: 'Xe máy',
    motorbike: 'Xe máy',
    scooter: 'Xe máy',
    person: 'Người đi bộ',
    pedestrian: 'Người đi bộ',
    truck: 'Xe tải',
    bus: 'Xe buýt',
    van: 'Xe van',
    suv: 'Ô tô SUV',
    bicycle: 'Xe đạp',
    bike: 'Xe đạp',
    tricycle: 'Xe ba bánh',
    ambulance: 'Xe cấp cứu',
    hazard: 'Chướng ngại vật',
  };

  const ACTION_VI = {
    KEEP: 'Giữ nguyên',
    HOLD: 'Giữ nguyên',
    NONE: 'Giữ nguyên',
    WATCH: 'Theo dõi',
    YIELD: 'Nhường đường',
    SLOW: 'Giảm tốc',
    BRAKE_30: 'Phanh 30%',
    BRAKE_50: 'Phanh 50%',
    BRAKE_70: 'Phanh 70%',
    BRAKE_100: 'Phanh 100%',
    BRAKE_SOFT: 'Phanh nhẹ',
    BRAKE: 'Phanh giảm tốc',
    BRAKE_MED: 'Phanh giảm tốc',
    BRAKE_HARD: 'Phanh gấp',
    EMERGENCY_BRAKE: 'Phanh khẩn cấp',
    STEER_LEFT: 'Lách trái',
    STEER_RIGHT: 'Lách phải',
    BRAKE_STEER_LEFT: 'Phanh & lách trái',
    BRAKE_STEER_RIGHT: 'Phanh & lách phải',
    STOPPED: 'Đang dừng',
  };

  const DEFAULT_DIMS = {
    ego: { len: 4.5, wid: 1.8, h: 1.55 },
    car: { len: 4.4, wid: 1.8, h: 1.52 },
    van: { len: 4.9, wid: 1.95, h: 1.95 },
    suv: { len: 4.7, wid: 1.9, h: 1.75 },
    truck: { len: 7.2, wid: 2.4, h: 2.85 },
    bus: { len: 10.2, wid: 2.5, h: 3.05 },
    motorcycle: { len: 2.0, wid: 0.8, h: 1.45 },
    motorbike: { len: 2.0, wid: 0.8, h: 1.45 },
    scooter: { len: 1.9, wid: 0.78, h: 1.42 },
    bicycle: { len: 1.8, wid: 0.65, h: 1.45 },
    bike: { len: 1.8, wid: 0.65, h: 1.45 },
    tricycle: { len: 2.6, wid: 1.25, h: 1.65 },
    person: { len: 0.65, wid: 0.65, h: 1.72 },
    pedestrian: { len: 0.65, wid: 0.65, h: 1.72 },
    hazard: { len: 1.2, wid: 1.2, h: 1.1 },
  };

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function buildScene3dUrl(cid, variant) {
    const base = '/api/v1/dashcam/cases/' + encodeURIComponent(cid) + '/scene3d';
    return variant === 'refined' ? base + '?variant=refined' : base;
  }

  function getTrackQualityMetrics(caseId, variant) {
    if (caseId == null) return null;
    const rawKey = String(caseId).trim();
    const entry =
      TRACK_QUALITY_METRICS[rawKey] ||
      TRACK_QUALITY_METRICS[rawKey.toLowerCase()] ||
      null;
    if (!entry) return null;
    const vKey = variant === 'refined' ? 'refined' : 'raw';
    return entry[vKey] || null;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toNum(v, fallback) {
    if (isFiniteNum(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return fallback;
  }

  function clsLabelVi(cls) {
    const k = String(cls || '').toLowerCase();
    return CLS_VI[k] || (cls ? String(cls) : 'Phương tiện');
  }

  function actionLabelVi(chosen) {
    if (!chosen) return 'Mô phỏng xử lý';
    if (typeof chosen === 'string') {
      return ACTION_VI[chosen.toUpperCase()] || chosen;
    }
    if (chosen.label_vi && String(chosen.label_vi).trim()) {
      return String(chosen.label_vi).trim();
    }
    if (chosen.action) {
      const key = String(chosen.action).toUpperCase();
      return ACTION_VI[key] || String(chosen.action);
    }
    return 'Mô phỏng xử lý';
  }

  function actorDims(a, isEgo) {
    const key = isEgo ? 'ego' : String(a && a.cls || 'car').toLowerCase();
    const def = DEFAULT_DIMS[key] || DEFAULT_DIMS.car;
    return {
      len: Math.max(0.4, toNum(a && (a.len ?? a.length), def.len)),
      wid: Math.max(0.4, toNum(a && (a.wid ?? a.width), def.wid)),
      h: Math.max(0.5, toNum(a && (a.h ?? a.height), def.h)),
    };
  }

  function normalizePx(px) {
    if (!px) return null;
    if (Array.isArray(px) && px.length >= 2) {
      const u = toNum(px[0], NaN);
      const v = toNum(px[1], NaN);
      return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : null;
    }
    if (typeof px === 'object') {
      const u = toNum(px.u ?? px.x, NaN);
      const v = toNum(px.v ?? px.y, NaN);
      return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : null;
    }
    return null;
  }

  function normalizeTrajPoints(traj) {
    if (!Array.isArray(traj)) return [];
    const out = [];
    for (let i = 0; i < traj.length; i++) {
      const pt = traj[i];
      if (Array.isArray(pt) && pt.length >= 2) {
        const x = toNum(pt[0], NaN);
        const y = toNum(pt[1], NaN);
        const t = pt.length >= 3 ? toNum(pt[2], i * 0.1) : i * 0.1;
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y, t]);
      } else if (pt && typeof pt === 'object') {
        const x = toNum(pt.x, NaN);
        const y = toNum(pt.y, NaN);
        const t = toNum(pt.t ?? pt.t_s, i * 0.1);
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y, t]);
      }
    }
    return out;
  }

  function computeRolloutStats(steps) {
    if (!Array.isArray(steps) || steps.length === 0) {
      return { minDistM: null, anyCollision: false, durationS: 0, finalSpeedMps: null };
    }
    let minDist = Infinity;
    let anyCollision = false;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (!s) continue;
      const d = toNum(s.min_dist_m, NaN);
      if (Number.isFinite(d) && d < minDist) minDist = d;
      if (s.collision) anyCollision = true;
    }
    const last = steps[steps.length - 1] || {};
    const first = steps[0] || {};
    const dur = Math.max(0, toNum(last.t, (steps.length - 1) / DEFAULT_FPS) - toNum(first.t, 0));
    const finalV = last.ego ? toNum(last.ego.v, NaN) : NaN;
    return {
      minDistM: Number.isFinite(minDist) ? minDist : null,
      anyCollision: anyCollision,
      durationS: dur,
      finalSpeedMps: Number.isFinite(finalV) ? finalV : null,
    };
  }

  /**
   * Defensively extracts the eval-only reality closest distance (metres) from
   * /fork, /conflict, or case metadata without inventing numbers if absent.
   */
  function extractRealityMinDistM(forkData, conflictData, caseMeta) {
    const candidates = [
      forkData && forkData.reality && forkData.reality.min_dist_m,
      forkData && forkData.reality && forkData.reality.closest_m,
      forkData && forkData.reality && forkData.reality.min_gap_m,
      forkData && forkData.eval_only && forkData.eval_only.min_dist_m,
      forkData && forkData.eval_only && forkData.eval_only.reality_min_dist_m,
      forkData && forkData.eval_only && forkData.eval_only.actual_min_dist_m,
      forkData && forkData.eval_only && forkData.eval_only.closest_m,
      forkData && forkData.eval_only && forkData.eval_only.min_gap_m,
      forkData && forkData.reality_min_dist_m,
      forkData && forkData.actual_min_dist_m,
      forkData && forkData.min_dist_reality_m,
      conflictData && conflictData.eval_only && conflictData.eval_only.min_dist_m,
      conflictData && conflictData.reality && conflictData.reality.min_dist_m,
      caseMeta && caseMeta.ground_truth && caseMeta.ground_truth.min_dist_m,
      caseMeta && caseMeta.gt && caseMeta.gt.min_dist_m,
      caseMeta && caseMeta.reality && caseMeta.reality.min_dist_m,
      caseMeta && caseMeta.summary && caseMeta.summary.reality_min_dist_m,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const n = toNum(candidates[i], NaN);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    const realitySteps =
      (forkData && forkData.rollouts && (forkData.rollouts.reality || forkData.rollouts.actual)) ||
      (forkData && forkData.eval_only && forkData.eval_only.rollout) ||
      null;
    if (Array.isArray(realitySteps) && realitySteps.length > 0) {
      const st = computeRolloutStats(realitySteps);
      if (st.minDistM !== null) return st.minDistM;
    }
    return null;
  }

  function getThemePalette() {
    const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    if (theme === 'dark') {
      return {
        bgTop: '#0b1018',
        bgBottom: '#111925',
        ground: '#131b26',
        grid: 'rgba(148, 163, 184, 0.13)',
        ring: 'rgba(148, 163, 184, 0.22)',
        ringText: 'rgba(148, 163, 184, 0.72)',
        lane: 'rgba(203, 213, 225, 0.42)',
        laneEdge: 'rgba(148, 163, 184, 0.28)',
        egoTop: '#60a5fa',
        egoSide: '#2563eb',
        egoFront: '#bfdbfe',
        egoStroke: '#93c5fd',
        chosenPath: '#34d399',
        chosenFill: 'rgba(52, 211, 153, 0.20)',
        keepPath: '#f87171',
        keepFill: 'rgba(248, 113, 113, 0.18)',
        ghostStroke: 'rgba(248, 113, 113, 0.72)',
        ghostChosenStroke: 'rgba(52, 211, 153, 0.72)',
        actorCarTop: '#cbd5e1',
        actorCarSide: '#64748b',
        actorMotoTop: '#38bdf8',
        actorMotoSide: '#0284c7',
        actorPersonTop: '#fb923c',
        actorPersonSide: '#c2410c',
        actorHeavyTop: '#a8b5c8',
        actorHeavySide: '#475569',
        threatTop: '#f87171',
        threatSide: '#b91c1c',
        warnTop: '#fbbf24',
        warnSide: '#b45309',
        predNormal: 'rgba(56, 189, 248, 0.65)',
        predWarn: 'rgba(251, 191, 36, 0.85)',
        predHot: 'rgba(248, 113, 113, 0.92)',
        conflict: '#ef4444',
        labelBg: 'rgba(11, 16, 24, 0.84)',
        labelBorder: 'rgba(148, 163, 184, 0.36)',
        labelText: '#e6edf3',
      };
    }
    return {
      bgTop: '#1c2532',
      bgBottom: '#263140',
      ground: '#232e3c',
      grid: 'rgba(226, 232, 240, 0.14)',
      ring: 'rgba(226, 232, 240, 0.24)',
      ringText: 'rgba(226, 232, 240, 0.76)',
      lane: 'rgba(241, 245, 249, 0.48)',
      laneEdge: 'rgba(203, 213, 225, 0.30)',
      egoTop: '#6aa5e0',
      egoSide: '#1f5fbf',
      egoFront: '#dbeafe',
      egoStroke: '#bfdbfe',
      chosenPath: '#34d399',
      chosenFill: 'rgba(52, 211, 153, 0.22)',
      keepPath: '#f87171',
      keepFill: 'rgba(248, 113, 113, 0.20)',
      ghostStroke: 'rgba(252, 165, 165, 0.78)',
      ghostChosenStroke: 'rgba(110, 231, 183, 0.78)',
      actorCarTop: '#d5dde7',
      actorCarSide: '#78869a',
      actorMotoTop: '#56ccf2',
      actorMotoSide: '#1a85b8',
      actorPersonTop: '#fdba74',
      actorPersonSide: '#c2571a',
      actorHeavyTop: '#b7c3d3',
      actorHeavySide: '#5b6a7e',
      threatTop: '#f87171',
      threatSide: '#b91c1c',
      warnTop: '#fcd34d',
      warnSide: '#b45309',
      predNormal: 'rgba(96, 185, 245, 0.72)',
      predWarn: 'rgba(251, 191, 36, 0.90)',
      predHot: 'rgba(248, 113, 113, 0.95)',
      conflict: '#ef4444',
      labelBg: 'rgba(15, 23, 34, 0.84)',
      labelBorder: 'rgba(203, 213, 225, 0.36)',
      labelText: '#f8fafc',
    };
  }

  /* ------------------------------------------------------------------
   * 3D Perspective + Top-Down Canvas Renderer (ego frame: +x fwd, +y left, +z up)
   * ------------------------------------------------------------------ */
  class Scene3DRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.viewMode = '3d'; // '3d' | 'top'
      this.W = 480;
      this.H = 270;
      this.dpr = 1;

      // Orbit state for 3D perspective camera around lookAt target
      this.camDefaults = {
        targetX: 14.0,
        targetY: 0.0,
        targetZ: 0.4,
        yaw: 0.0,       // radians around Z (0 = directly behind ego looking +x)
        pitch: 0.34,    // elevation angle above ground (radians)
        dist: 24.5,     // distance from target
        fovDeg: 52,
      };
      this.cam = Object.assign({}, this.camDefaults);
      this.topScale = 8.2; // pixels per metre at base height 270px

      this._drag = null;
      this._lastScene = null;
      this._pulsePhase = 0;

      this._bindInteractions();
      this._observeResize();
    }

    _bindInteractions() {
      const el = this.canvas;
      if (!el) return;

      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this._drag = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          yaw: this.cam.yaw,
          pitch: this.cam.pitch,
        };
        try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      });

      el.addEventListener('pointermove', (e) => {
        if (!this._drag || e.pointerId !== this._drag.id) return;
        const dx = e.clientX - this._drag.x;
        const dy = e.clientY - this._drag.y;
        if (this.viewMode === '3d') {
          this.cam.yaw = Math.max(-1.45, Math.min(1.45, this._drag.yaw - dx * 0.008));
          this.cam.pitch = Math.max(0.14, Math.min(1.25, this._drag.pitch + dy * 0.006));
          this.redraw();
        }
      });

      const endDrag = (e) => {
        if (!this._drag || e.pointerId !== this._drag.id) return;
        this._drag = null;
      };
      el.addEventListener('pointerup', endDrag);
      el.addEventListener('pointercancel', endDrag);

      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.1 : 0.91;
        if (this.viewMode === '3d') {
          this.cam.dist = Math.max(10, Math.min(62, this.cam.dist * factor));
        } else {
          this.topScale = Math.max(3.5, Math.min(22, this.topScale / factor));
        }
        this.redraw();
      }, { passive: false });

      el.addEventListener('dblclick', () => {
        this.resetCamera();
      });
    }

    _observeResize() {
      const parent = this.canvas && this.canvas.parentElement;
      if (!parent) return;
      const updateSize = () => {
        const rect = parent.getBoundingClientRect();
        const w = Math.max(160, Math.round(rect.width));
        const h = Math.max(120, Math.round(rect.height));
        const dpr = Math.min(2, global.devicePixelRatio || 1);
        if (w !== this.W || h !== this.H || dpr !== this.dpr) {
          this.W = w;
          this.H = h;
          this.dpr = dpr;
          this.canvas.width = Math.round(w * dpr);
          this.canvas.height = Math.round(h * dpr);
          this.redraw();
        }
      };
      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(updateSize);
        this._ro.observe(parent);
      }
      global.addEventListener('resize', updateSize);
      updateSize();
    }

    resetCamera() {
      this.cam = Object.assign({}, this.camDefaults);
      this.topScale = 8.2;
      this.redraw();
    }

    setViewMode(mode) {
      this.viewMode = mode === 'top' ? 'top' : '3d';
      this.redraw();
    }

    setPulse(phase) {
      this._pulsePhase = phase;
      if (this._lastScene) this.redraw();
    }

    render(sceneState) {
      this._lastScene = sceneState;
      this.redraw();
    }

    redraw() {
      if (!this.ctx || !this.W || !this.H) return;
      const ctx = this.ctx;
      const pal = getThemePalette();
      const s = this._lastScene;

      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      // Background gradient
      const bg = ctx.createLinearGradient(0, 0, 0, this.H);
      bg.addColorStop(0, pal.bgTop);
      bg.addColorStop(1, pal.bgBottom);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, this.W, this.H);

      if (!s) {
        ctx.restore();
        return;
      }

      const ego = s.ego || { x: 0, y: 0, yaw: 0, v: 0, len: 4.5, wid: 1.8 };
      const anchorX = s.isFork ? Math.max(0, Math.min(24, toNum(ego.x, 0) * 0.35)) : 0;
      const proj = this._buildProjector(anchorX);

      // 1. Ground grid & range arcs
      this._drawGrid(ctx, proj, pal, anchorX);

      // 2. Lanes
      if (Array.isArray(s.lanes) && s.lanes.length > 0) {
        this._drawLanes(ctx, proj, pal, s.lanes);
      }

      // 3. Fork trajectories (comparison + active) OR predicted trajectories (pred)
      if (s.isFork) {
        if (s.comparePath && s.comparePath.length > 1) {
          const isCompareKeep = s.forkMode === 'chosen';
          this._drawGroundPath(
            ctx,
            proj,
            s.comparePath,
            isCompareKeep ? pal.ghostStroke : pal.ghostChosenStroke,
            2,
            [5, 5],
            0.75
          );
        }
        if (s.activePath && s.activePath.length > 1) {
          const pathColor = s.forkMode === 'keep' ? pal.keepPath : pal.chosenPath;
          this._drawGroundPath(ctx, proj, s.activePath, pathColor, 3.2, [], 0.95);
        }
      } else if (Array.isArray(s.pred) && s.pred.length > 0) {
        this._drawPredictions(ctx, proj, pal, s.pred, s.conflict);
      }

      // 4. Conflict ground beacon (normal mode or conflict moment anchor)
      if (s.conflict && isFiniteNum(s.conflict.x) && isFiniteNum(s.conflict.y)) {
        this._drawConflictBeacon(ctx, proj, pal, s.conflict, s.isFork);
      }

      // 5. Build sortable 3D boxes (ego, comparison ghost ego in fork, and actors)
      const boxes = [];
      const conflictActorId = s.conflict && s.conflict.actor_id != null ? String(s.conflict.actor_id) : null;
      const predRiskById = new Map();
      if (Array.isArray(s.pred)) {
        for (let i = 0; i < s.pred.length; i++) {
          const pr = s.pred[i];
          if (pr && pr.id != null) {
            predRiskById.set(String(pr.id), toNum(pr.p, 0));
          }
        }
      }

      // Ego box
      const egoDims = actorDims(ego, true);
      boxes.push({
        kind: 'ego',
        x: toNum(ego.x, 0),
        y: toNum(ego.y, 0),
        yaw: toNum(ego.yaw, 0),
        len: egoDims.len,
        wid: egoDims.wid,
        h: egoDims.h,
        topColor: s.isFork && s.collision ? pal.threatTop : pal.egoTop,
        sideColor: s.isFork && s.collision ? pal.threatSide : pal.egoSide,
        frontColor: pal.egoFront,
        stroke: pal.egoStroke,
        label: s.isFork ? (s.forkMode === 'keep' ? 'Ego (giữ nguyên)' : 'Ego (xử lý)') : 'Ego',
        priority: 2,
      });

      // Comparison ghost ego at the same fork timestamp t
      if (s.isFork && s.compareEgo) {
        const gDims = actorDims(s.compareEgo, true);
        boxes.push({
          kind: 'ghost',
          x: toNum(s.compareEgo.x, 0),
          y: toNum(s.compareEgo.y, 0),
          yaw: toNum(s.compareEgo.yaw, 0),
          len: gDims.len,
          wid: gDims.wid,
          h: gDims.h,
          stroke: s.forkMode === 'chosen' ? pal.ghostStroke : pal.ghostChosenStroke,
          label: s.forkMode === 'chosen' ? 'Giữ nguyên' : 'Xử lý',
          priority: 4,
        });
      }

      // Actors
      const actors = Array.isArray(s.actors) ? s.actors : [];
      let nearestActor = null;
      let nearestActorDist = Infinity;

      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        if (!a) continue;
        const ax = toNum(a.x, NaN);
        const ay = toNum(a.y, NaN);
        if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
        const aid = a.id != null ? String(a.id) : String(i);
        const dims = actorDims(a, false);
        const riskP = predRiskById.has(aid) ? predRiskById.get(aid) : 0;
        const isConflictActor = conflictActorId !== null && aid === conflictActorId;
        const distToEgo = Math.hypot(ax - toNum(ego.x, 0), ay - toNum(ego.y, 0));
        if (distToEgo < nearestActorDist) {
          nearestActorDist = distToEgo;
          nearestActor = a;
        }

        const colors = this._actorColors(a.cls, isConflictActor, riskP, pal);
        boxes.push({
          kind: 'actor',
          id: aid,
          cls: a.cls,
          x: ax,
          y: ay,
          yaw: toNum(a.yaw, 0),
          v: toNum(a.v, 0),
          len: dims.len,
          wid: dims.wid,
          h: dims.h,
          topColor: colors.top,
          sideColor: colors.side,
          stroke: colors.stroke,
          isHot: isConflictActor || riskP >= 0.5,
          label: isConflictActor
            ? clsLabelVi(a.cls) + ' #' + aid + ' · nguy cơ'
            : (distToEgo < 22 ? clsLabelVi(a.cls) : ''),
          priority: isConflictActor ? 1 : 3,
        });
      }

      // Depth sort (painter's algorithm: farthest first)
      for (let i = 0; i < boxes.length; i++) {
        boxes[i]._depth = proj.depthOf(boxes[i].x, boxes[i].y, boxes[i].h * 0.5);
      }
      boxes.sort((a, b) => b._depth - a._depth);

      const pendingLabels = [];
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.kind === 'ghost') {
          this._drawGhostBox(ctx, proj, b);
        } else {
          this._drawSolidBox(ctx, proj, b);
        }
        if (b.label) {
          const topPt = proj.project(b.x, b.y, b.h + 0.55);
          if (topPt && topPt.visible) {
            pendingLabels.push({
              x: topPt.x,
              y: topPt.y,
              text: b.label,
              hot: !!b.isHot,
              priority: b.priority,
            });
          }
        }
      }

      // 6. Fork distance connector / collision ring
      if (s.isFork && nearestActor && isFiniteNum(s.minDistM)) {
        const nx = toNum(nearestActor.x, 0);
        const ny = toNum(nearestActor.y, 0);
        const ex = toNum(ego.x, 0);
        const ey = toNum(ego.y, 0);
        if (s.collision || s.minDistM < 9.0) {
          this._drawMinDistIndicator(ctx, proj, pal, ex, ey, nx, ny, s.minDistM, !!s.collision);
        }
      }

      // 7. Labels (collision-free placement)
      this._drawLabels(ctx, pal, pendingLabels);

      // 8. Subtle compass / hint in bottom-right
      ctx.font = '11px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = pal.ringText;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(
        this.viewMode === '3d' ? 'Kéo xoay · Cuộn thu phóng' : 'Góc nhìn từ trên xuống (m)',
        this.W - 10,
        this.H - 8
      );

      ctx.restore();
    }

    _actorColors(cls, isConflictActor, riskP, pal) {
      if (isConflictActor || riskP >= 0.5) {
        return { top: pal.threatTop, side: pal.threatSide, stroke: '#fecaca' };
      }
      if (riskP >= 0.25) {
        return { top: pal.warnTop, side: pal.warnSide, stroke: '#fde68a' };
      }
      const k = String(cls || '').toLowerCase();
      if (k === 'motorcycle' || k === 'motorbike' || k === 'scooter' || k === 'bicycle' || k === 'bike') {
        return { top: pal.actorMotoTop, side: pal.actorMotoSide, stroke: '#bae6fd' };
      }
      if (k === 'person' || k === 'pedestrian') {
        return { top: pal.actorPersonTop, side: pal.actorPersonSide, stroke: '#fed7aa' };
      }
      if (k === 'truck' || k === 'bus') {
        return { top: pal.actorHeavyTop, side: pal.actorHeavySide, stroke: '#cbd5e1' };
      }
      return { top: pal.actorCarTop, side: pal.actorCarSide, stroke: '#e2e8f0' };
    }

    _buildProjector(anchorX) {
      const W = this.W;
      const H = this.H;

      if (this.viewMode === 'top') {
        const scale = this.topScale * (H / 270);
        const originX = W * 0.5;
        const originY = H * 0.80;
        return {
          mode: 'top',
          project: (x, y, z) => {
            const sx = originX - y * scale;
            const sy = originY - (x - anchorX) * scale;
            return { x: sx, y: sy, depth: 50 - (z || 0), visible: true };
          },
          clipSegment: (p0, p1) => {
            const a = { x: originX - p0[1] * scale, y: originY - (p0[0] - anchorX) * scale };
            const b = { x: originX - p1[1] * scale, y: originY - (p1[0] - anchorX) * scale };
            return [a, b];
          },
          depthOf: (x, y, z) => 100 - (z || 0) - x * 0.001,
        };
      }

      // 3D Perspective pinhole camera in ego frame (+x fwd, +y left, +z up)
      const tx = this.cam.targetX + anchorX;
      const ty = this.cam.targetY;
      const tz = this.cam.targetZ;
      const cp = Math.cos(this.cam.pitch);
      const sp = Math.sin(this.cam.pitch);
      const cy = Math.cos(this.cam.yaw);
      const sy = Math.sin(this.cam.yaw);

      // Camera behind target along -x when yaw = 0
      const cx = tx - this.cam.dist * cp * cy;
      const cyPos = ty - this.cam.dist * cp * sy;
      const cz = tz + this.cam.dist * sp;

      // Basis vectors: F (forward), R (right), V (up)
      let fx = tx - cx;
      let fy = ty - cyPos;
      let fz = tz - cz;
      const flen = Math.hypot(fx, fy, fz) || 1;
      fx /= flen; fy /= flen; fz /= flen;

      // R = normalize(F x U), U = (0, 0, 1) -> F x U = (fy, -fx, 0)
      let rx = fy;
      let ry = -fx;
      let rz = 0;
      const rlen = Math.hypot(rx, ry) || 1;
      rx /= rlen; ry /= rlen;

      // V = R x F
      const vx = ry * fz - rz * fy;
      const vy = rz * fx - rx * fz;
      const vz = rx * fy - ry * fx;

      const focal = (H * 0.5) / Math.tan((this.cam.fovDeg * Math.PI) / 360);

      const toCam = (x, y, z) => {
        const dx = x - cx;
        const dy = y - cyPos;
        const dz = (z || 0) - cz;
        return {
          r: dx * rx + dy * ry + dz * rz,
          u: dx * vx + dy * vy + dz * vz,
          d: dx * fx + dy * fy + dz * fz,
        };
      };

      const camToScreen = (c) => ({
        x: W * 0.5 + (c.r / c.d) * focal,
        y: H * 0.5 - (c.u / c.d) * focal,
        depth: c.d,
        visible: c.d >= NEAR_CLIP,
      });

      return {
        mode: '3d',
        camPos: [cx, cyPos, cz],
        project: (x, y, z) => {
          const c = toCam(x, y, z);
          if (c.d < NEAR_CLIP) return { x: 0, y: 0, depth: c.d, visible: false };
          return camToScreen(c);
        },
        clipSegment: (p0, p1) => {
          let c0 = toCam(p0[0], p0[1], p0[2] || 0);
          let c1 = toCam(p1[0], p1[1], p1[2] || 0);
          if (c0.d < NEAR_CLIP && c1.d < NEAR_CLIP) return null;
          if (c0.d < NEAR_CLIP) {
            const t = (NEAR_CLIP - c0.d) / (c1.d - c0.d);
            c0 = { r: c0.r + (c1.r - c0.r) * t, u: c0.u + (c1.u - c0.u) * t, d: NEAR_CLIP };
          } else if (c1.d < NEAR_CLIP) {
            const t = (NEAR_CLIP - c1.d) / (c0.d - c1.d);
            c1 = { r: c1.r + (c0.r - c1.r) * t, u: c1.u + (c0.u - c1.u) * t, d: NEAR_CLIP };
          }
          return [camToScreen(c0), camToScreen(c1)];
        },
        depthOf: (x, y, z) => {
          const dx = x - cx;
          const dy = y - cyPos;
          const dz = (z || 0) - cz;
          return dx * fx + dy * fy + dz * fz;
        },
      };
    }

    _drawSeg(ctx, proj, p0, p1) {
      const seg = proj.clipSegment(p0, p1);
      if (!seg) return;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, seg[0].y);
      ctx.lineTo(seg[1].x, seg[1].y);
      ctx.stroke();
    }

    _drawGrid(ctx, proj, pal, anchorX) {
      ctx.save();
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;

      const xMin = Math.floor((anchorX - 10) / 5) * 5;
      const xMax = xMin + 65;
      for (let x = xMin; x <= xMax; x += 5) {
        this._drawSeg(ctx, proj, [x, -16, 0], [x, 16, 0]);
      }
      for (let y = -16; y <= 16; y += 4) {
        this._drawSeg(ctx, proj, [xMin, y, 0], [xMax, y, 0]);
      }

      // Range markers along forward axis (10m, 20m, 30m, 40m)
      ctx.strokeStyle = pal.ring;
      ctx.lineWidth = 1;
      ctx.font = '10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = pal.ringText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      const rings = [10, 20, 30, 40];
      for (let rIdx = 0; rIdx < rings.length; rIdx++) {
        const r = rings[rIdx];
        const steps = 20;
        for (let k = 0; k < steps; k++) {
          const a0 = -0.58 + (1.16 * k) / steps;
          const a1 = -0.58 + (1.16 * (k + 1)) / steps;
          this._drawSeg(
            ctx,
            proj,
            [anchorX + r * Math.cos(a0), r * Math.sin(a0), 0.01],
            [anchorX + r * Math.cos(a1), r * Math.sin(a1), 0.01]
          );
        }
        const lp = proj.project(anchorX + r, -6.5, 0.05);
        if (lp && lp.visible && lp.x > 6 && lp.x < this.W - 28 && lp.y > 16 && lp.y < this.H - 12) {
          ctx.fillText(r + ' m', lp.x, lp.y);
        }
      }
      ctx.restore();
    }

    _drawLanes(ctx, proj, pal, lanes) {
      ctx.save();
      for (let i = 0; i < lanes.length; i++) {
        const lane = lanes[i];
        const pts = lane && Array.isArray(lane.pts) ? lane.pts : null;
        if (!pts || pts.length < 2) continue;

        ctx.strokeStyle = lane.kind === 'edge' ? pal.laneEdge : pal.lane;
        ctx.lineWidth = lane.kind === 'center' ? 2.0 : 1.5;
        ctx.setLineDash(lane.dashed || lane.kind === 'divider' ? [6, 6] : []);

        for (let k = 0; k + 1 < pts.length; k++) {
          const a = pts[k];
          const b = pts[k + 1];
          if (!a || !b) continue;
          this._drawSeg(ctx, proj, [toNum(a[0], 0), toNum(a[1], 0), 0.02], [toNum(b[0], 0), toNum(b[1], 0), 0.02]);
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    _drawGroundPath(ctx, proj, pts, color, width, dash, alpha) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.setLineDash(dash || []);
      for (let i = 0; i + 1 < pts.length; i++) {
        this._drawSeg(ctx, proj, [pts[i][0], pts[i][1], 0.06], [pts[i + 1][0], pts[i + 1][1], 0.06]);
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    _drawPredictions(ctx, proj, pal, preds, conflict) {
      const cId = conflict && conflict.actor_id != null ? String(conflict.actor_id) : null;
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < preds.length; i++) {
        const pr = preds[i];
        if (!pr) continue;
        const pts = normalizeTrajPoints(pr.traj);
        if (pts.length < 2) continue;

        const pVal = toNum(pr.p, 0);
        const isHot = (cId !== null && String(pr.id) === cId) || pVal >= 0.5;
        const color = isHot ? pal.predHot : (pVal >= 0.25 ? pal.predWarn : pal.predNormal);
        const width = isHot ? 2.8 : 1.8;

        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        for (let k = 0; k + 1 < pts.length; k++) {
          const fade = Math.max(0.28, 1 - (k / pts.length) * 0.65);
          ctx.globalAlpha = fade;
          this._drawSeg(ctx, proj, [pts[k][0], pts[k][1], 0.08], [pts[k + 1][0], pts[k + 1][1], 0.08]);
        }

        // Draw future waypoint dots every ~0.5 s
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = color;
        const step = Math.max(1, Math.round(pts.length / 4));
        for (let k = step; k < pts.length; k += step) {
          const sp = proj.project(pts[k][0], pts[k][1], 0.08);
          if (sp && sp.visible) {
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, isHot ? 3.2 : 2.3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    }

    _drawConflictBeacon(ctx, proj, pal, conflict, isFork) {
      const cx = toNum(conflict.x, 0);
      const cy = toNum(conflict.y, 0);
      const pulse = 0.5 + 0.5 * Math.sin(this._pulsePhase);

      ctx.save();
      const radii = isFork ? [0.95] : [0.85, 1.25 + pulse * 0.35];
      for (let rIdx = 0; rIdx < radii.length; rIdx++) {
        const rad = radii[rIdx];
        ctx.strokeStyle = pal.conflict;
        ctx.lineWidth = rIdx === 0 ? 2.2 : 1.4;
        ctx.globalAlpha = isFork ? 0.55 : (rIdx === 0 ? 0.95 : 0.45 + 0.35 * (1 - pulse));
        const segs = 24;
        for (let k = 0; k < segs; k++) {
          const a0 = (k / segs) * Math.PI * 2;
          const a1 = ((k + 1) / segs) * Math.PI * 2;
          this._drawSeg(
            ctx,
            proj,
            [cx + rad * Math.cos(a0), cy + rad * Math.sin(a0), 0.06],
            [cx + rad * Math.cos(a1), cy + rad * Math.sin(a1), 0.06]
          );
        }
      }

      if (!isFork) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = pal.conflict;
        ctx.lineWidth = 1.6;
        this._drawSeg(ctx, proj, [cx, cy, 0.06], [cx, cy, 2.3]);
        const tip = proj.project(cx, cy, 2.45);
        if (tip && tip.visible) {
          const tStr = isFiniteNum(conflict.t_s) ? (' ~' + conflict.t_s.toFixed(1) + ' s') : '';
          this._drawBadge(ctx, pal, tip.x, tip.y, 'Điểm xung đột' + tStr, true);
        }
      }
      ctx.restore();
    }

    _boxCorners(b) {
      const c = Math.cos(b.yaw);
      const s = Math.sin(b.yaw);
      const hl = b.len * 0.5;
      const hw = b.wid * 0.5;
      // Local (+x forward, +y left):
      // 0: rear-right (-hl, -hw), 1: front-right (+hl, -hw), 2: front-left (+hl, +hw), 3: rear-left (-hl, +hw)
      const local = [
        [-hl, -hw],
        [hl, -hw],
        [hl, hw],
        [-hl, hw],
      ];
      const bot = [];
      const top = [];
      for (let i = 0; i < 4; i++) {
        const lx = local[i][0];
        const ly = local[i][1];
        const wx = b.x + lx * c - ly * s;
        const wy = b.y + lx * s + ly * c;
        bot.push([wx, wy, 0.03]);
        top.push([wx, wy, b.h]);
      }
      return { bot: bot, top: top };
    }

    _drawPoly(ctx, pts, fill, stroke, lineWidth) {
      if (!pts || pts.length < 3) return;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth || 1;
        ctx.stroke();
      }
    }

    _drawGhostBox(ctx, proj, b) {
      const corners = this._boxCorners(b);
      ctx.save();
      ctx.strokeStyle = b.stroke;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        this._drawSeg(ctx, proj, corners.bot[i], corners.bot[j]);
        if (proj.mode === '3d') {
          this._drawSeg(ctx, proj, corners.top[i], corners.top[j]);
          this._drawSeg(ctx, proj, corners.bot[i], corners.top[i]);
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    _drawSolidBox(ctx, proj, b) {
      const corners = this._boxCorners(b);
      const pBot = corners.bot.map((p) => proj.project(p[0], p[1], p[2]));
      const pTop = corners.top.map((p) => proj.project(p[0], p[1], p[2]));

      // Skip if completely behind camera
      if (pBot.some((p) => !p.visible) && pTop.some((p) => !p.visible)) return;
      if (pBot.some((p) => !p.visible) || pTop.some((p) => !p.visible)) {
        // Fallback wireframe when straddling near plane
        ctx.save();
        ctx.strokeStyle = b.stroke;
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) % 4;
          this._drawSeg(ctx, proj, corners.bot[i], corners.bot[j]);
          this._drawSeg(ctx, proj, corners.top[i], corners.top[j]);
        }
        ctx.restore();
        return;
      }

      ctx.save();
      if (proj.mode === 'top') {
        this._drawPoly(ctx, pTop, b.topColor, b.stroke, b.isHot ? 2 : 1.2);
        // Heading indicator on front edge (edge 1-2 is front: +hl)
        const fx = (pTop[1].x + pTop[2].x) * 0.5;
        const fy = (pTop[1].y + pTop[2].y) * 0.5;
        const cx = (pTop[0].x + pTop[1].x + pTop[2].x + pTop[3].x) * 0.25;
        const cy = (pTop[0].y + pTop[1].y + pTop[2].y + pTop[3].y) * 0.25;
        ctx.strokeStyle = b.frontColor || '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(fx, fy);
        ctx.stroke();
        ctx.restore();
        return;
      }

      // Ground shadow footprint
      this._drawPoly(ctx, pBot, 'rgba(0, 0, 0, 0.28)', null, 0);

      // 4 side faces sorted back-to-front by average depth
      const sides = [];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        const avgD = (pBot[i].depth + pBot[j].depth + pTop[j].depth + pTop[i].depth) * 0.25;
        const isFront = i === 1; // edge 1-2 is front (+hl)
        sides.push({
          pts: [pBot[i], pBot[j], pTop[j], pTop[i]],
          depth: avgD,
          fill: isFront && b.frontColor ? b.frontColor : b.sideColor,
          isFront: isFront,
        });
      }
      sides.sort((a, d) => d.depth - a.depth);
      for (let i = 0; i < sides.length; i++) {
        this._drawPoly(ctx, sides[i].pts, sides[i].fill, b.stroke, b.isHot ? 1.5 : 0.9);
      }

      // Roof / top face
      this._drawPoly(ctx, pTop, b.topColor, b.stroke, b.isHot ? 1.8 : 1.1);

      // Crisp heading stripe on top face toward front edge (1-2)
      const fmx = (pTop[1].x + pTop[2].x) * 0.5;
      const fmy = (pTop[1].y + pTop[2].y) * 0.5;
      const midx = (pTop[0].x + pTop[1].x + pTop[2].x + pTop[3].x) * 0.25;
      const midy = (pTop[0].y + pTop[1].y + pTop[2].y + pTop[3].y) * 0.25;
      ctx.strokeStyle = b.kind === 'ego' ? '#ffffff' : 'rgba(255,255,255,0.65)';
      ctx.lineWidth = b.kind === 'ego' ? 2.2 : 1.4;
      ctx.beginPath();
      ctx.moveTo(midx, midy);
      ctx.lineTo(fmx, fmy);
      ctx.stroke();

      ctx.restore();
    }

    _drawMinDistIndicator(ctx, proj, pal, ex, ey, nx, ny, minDistM, collision) {
      ctx.save();
      const color = collision ? pal.conflict : (minDistM < 3.0 ? pal.warnTop : pal.chosenPath);
      ctx.strokeStyle = color;
      ctx.lineWidth = collision ? 2.6 : 1.8;
      ctx.setLineDash(collision ? [] : [4, 4]);
      this._drawSeg(ctx, proj, [ex, ey, 0.25], [nx, ny, 0.25]);
      ctx.setLineDash([]);

      if (collision) {
        const mx = (ex + nx) * 0.5;
        const my = (ey + ny) * 0.5;
        const segs = 20;
        const rad = 1.6;
        for (let k = 0; k < segs; k++) {
          const a0 = (k / segs) * Math.PI * 2;
          const a1 = ((k + 1) / segs) * Math.PI * 2;
          this._drawSeg(
            ctx,
            proj,
            [mx + rad * Math.cos(a0), my + rad * Math.sin(a0), 0.12],
            [mx + rad * Math.cos(a1), my + rad * Math.sin(a1), 0.12]
          );
        }
      }

      const midPt = proj.project((ex + nx) * 0.5, (ey + ny) * 0.5, 1.4);
      if (midPt && midPt.visible) {
        const txt = collision
          ? 'Va chạm (' + minDistM.toFixed(1) + ' m)'
          : 'Cách ' + minDistM.toFixed(1) + ' m';
        this._drawBadge(ctx, pal, midPt.x, midPt.y, txt, collision);
      }
      ctx.restore();
    }

    _drawBadge(ctx, pal, x, y, text, isHot) {
      ctx.save();
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      const tw = ctx.measureText(text).width;
      const bw = tw + 12;
      const bh = 20;
      const bx = Math.max(6, Math.min(this.W - bw - 6, x - bw * 0.5));
      const by = Math.max(28, Math.min(this.H - bh - 6, y - bh));

      ctx.fillStyle = isHot ? 'rgba(185, 28, 28, 0.92)' : pal.labelBg;
      ctx.strokeStyle = isHot ? '#fca5a5' : pal.labelBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(bx, by, bw, bh, 5);
      } else {
        ctx.rect(bx, by, bw, bh);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isHot ? '#ffffff' : pal.labelText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 6, by + bh * 0.5);
      ctx.restore();
    }

    _drawLabels(ctx, pal, labels) {
      if (!labels.length) return;
      labels.sort((a, b) => a.priority - b.priority);
      const placed = [];
      ctx.save();
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      for (let i = 0; i < labels.length; i++) {
        const L = labels[i];
        const tw = ctx.measureText(L.text).width;
        const bw = tw + 10;
        const bh = 18;
        const bx = Math.max(6, Math.min(this.W - bw - 6, L.x - bw * 0.5));
        const by = Math.max(32, Math.min(this.H - bh - 22, L.y - bh));

        const overlaps = placed.some(
          (p) => bx < p.r + 4 && bx + bw > p.l - 4 && by < p.b + 3 && by + bh > p.t - 3
        );
        if (overlaps && L.priority > 2) continue;

        placed.push({ l: bx, r: bx + bw, t: by, b: by + bh });
        this._drawBadge(ctx, pal, bx + bw * 0.5, by + bh, L.text, L.hot);
      }
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------
   * Panel 1 Conflict Point Projection Overlay (pixel px = [u, v])
   * ------------------------------------------------------------------ */
  class OrigConflictOverlay {
    constructor(canvas, imgEl, offscreenEl) {
      this.canvas = canvas;
      this.imgEl = imgEl;
      this.offscreenEl = offscreenEl;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.conflict = null;
      this.active = false;
      this.pulsePhase = 0;

      if (this.imgEl) {
        this.imgEl.addEventListener('load', () => this.draw());
      }
      if (this.canvas && this.canvas.parentElement && typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(() => this.draw());
        this._ro.observe(this.canvas.parentElement);
      }
      global.addEventListener('resize', () => this.draw());
    }

    setMarker(conflict, isActive) {
      this.conflict = conflict || null;
      this.active = !!isActive;
      this.draw();
    }

    setPulse(phase) {
      this.pulsePhase = phase;
      if (this.active && this.conflict) this.draw();
    }

    clear() {
      this.conflict = null;
      this.active = false;
      if (this.offscreenEl) this.offscreenEl.hidden = true;
      if (this.ctx && this.canvas) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    }

    draw() {
      if (!this.canvas || !this.ctx || !this.imgEl) return;
      const stage = this.canvas.parentElement;
      if (!stage) return;

      const stageRect = stage.getBoundingClientRect();
      const w = Math.max(1, Math.round(stageRect.width));
      const h = Math.max(1, Math.round(stageRect.height));
      const dpr = Math.min(2, global.devicePixelRatio || 1);

      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }

      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (!this.active || !this.conflict) {
        if (this.offscreenEl) this.offscreenEl.hidden = true;
        ctx.restore();
        return;
      }

      const px = normalizePx(this.conflict.px);
      const nw = this.imgEl.naturalWidth || 0;
      const nh = this.imgEl.naturalHeight || 0;

      if (!px) {
        if (this.offscreenEl) this.offscreenEl.hidden = false;
        ctx.restore();
        return;
      }

      if (nw <= 1 || nh <= 1) {
        // Wait for image load event
        if (this.offscreenEl) this.offscreenEl.hidden = true;
        ctx.restore();
        return;
      }

      const u = px[0];
      const v = px[1];
      if (u < 0 || u > nw || v < 0 || v > nh) {
        if (this.offscreenEl) this.offscreenEl.hidden = false;
        ctx.restore();
        return;
      }
      if (this.offscreenEl) this.offscreenEl.hidden = true;

      // Compute rendered image rect inside stage accounting for object-fit: contain
      const imgRect = this.imgEl.getBoundingClientRect();
      let ox = imgRect.left - stageRect.left;
      let oy = imgRect.top - stageRect.top;
      let rw = imgRect.width;
      let rh = imgRect.height;

      const imgAspect = nw / nh;
      const boxAspect = rw / (rh || 1);
      if (imgAspect > boxAspect) {
        const actualH = rw / imgAspect;
        oy += (rh - actualH) * 0.5;
        rh = actualH;
      } else {
        const actualW = rh * imgAspect;
        ox += (rw - actualW) * 0.5;
        rw = actualW;
      }

      const sx = ox + (u / nw) * rw;
      const sy = oy + (v / nh) * rh;
      const pulse = 0.5 + 0.5 * Math.sin(this.pulsePhase);

      // Outer pulsing ring
      ctx.beginPath();
      ctx.arc(sx, sy, 16 + pulse * 10, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(239, 68, 68, ' + (0.75 - pulse * 0.45).toFixed(2) + ')';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Dark halo for high contrast against bright asphalt/sky
      ctx.beginPath();
      ctx.arc(sx, sy, 12, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(15, 23, 34, 0.85)';
      ctx.lineWidth = 5;
      ctx.stroke();

      // Inner crisp crimson target ring
      ctx.beginPath();
      ctx.arc(sx, sy, 12, 0, Math.PI * 2);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Crosshair ticks
      const tickIn = 6;
      const tickOut = 18;
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (let i = 0; i < dirs.length; i++) {
        ctx.beginPath();
        ctx.moveTo(sx + dirs[i][0] * tickIn, sy + dirs[i][1] * tickIn);
        ctx.lineTo(sx + dirs[i][0] * tickOut, sy + dirs[i][1] * tickOut);
        ctx.strokeStyle = 'rgba(15, 23, 34, 0.8)';
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.strokeStyle = '#fef2f2';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Center dot
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();

      // Callout tag (auto-positioned so it stays inside canvas)
      const parts = ['Điểm xung đột'];
      if (isFiniteNum(this.conflict.t_s)) parts.push('~' + this.conflict.t_s.toFixed(1) + ' s');
      if (isFiniteNum(this.conflict.p)) parts.push(Math.round(this.conflict.p * 100) + '%');
      const label = parts.join(' · ');

      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      const tw = ctx.measureText(label).width;
      const bw = tw + 14;
      const bh = 22;
      let bx = sx + 22;
      if (bx + bw > w - 8) bx = sx - 22 - bw;
      bx = Math.max(8, Math.min(w - bw - 8, bx));
      let by = sy - bh - 12;
      if (by < 8) by = sy + 18;
      by = Math.max(8, Math.min(h - bh - 8, by));

      ctx.fillStyle = 'rgba(185, 28, 28, 0.92)';
      ctx.strokeStyle = '#fecaca';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(bx, by, bw, bh, 5);
      } else {
        ctx.rect(bx, by, bw, bh);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 7, by + bh * 0.5);

      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------
   * Main Controller & State Machine
   * States: 'idle' | 'playing' | 'conflict-paused' | 'fork-playing' | 'resumed'
   * ------------------------------------------------------------------ */
  class Dashcam3DController {
    constructor() {
      this.els = {
        panelOrig: document.getElementById('panel-orig'),
        panelOverlay: document.getElementById('panel-overlay'),
        panelScene3d: document.getElementById('panel-scene3d'),
        origPauseTag: document.getElementById('orig-pause-tag'),
        overlayPauseTag: document.getElementById('overlay-pause-tag'),
        origCanvas: document.getElementById('orig-conflict-canvas'),
        origImg: document.getElementById('img-orig'),
        origOffscreen: document.getElementById('orig-conflict-offscreen'),
        sceneCanvas: document.getElementById('scene3d-canvas'),
        sceneHud: document.getElementById('scene3d-hud'),
        sceneFallback: document.getElementById('scene3d-fallback'),
        sceneModePill: document.getElementById('scene3d-mode-pill'),
        sceneHonestTag: document.getElementById('scene3d-honest-tag'),
        variantSwitch: document.getElementById('scene3d-variant-switch'),
        btnVariantRaw: document.getElementById('scene3d-variant-raw'),
        btnVariantRefined: document.getElementById('scene3d-variant-refined'),
        qualityStrip: document.getElementById('scene3d-quality-strip'),
        qualityVariant: document.getElementById('scene3d-quality-variant'),
        qualityNote: document.getElementById('scene3d-quality-note'),
        qualityGrid: document.getElementById('scene3d-quality-grid'),
        btnView3d: document.getElementById('scene3d-view-3d'),
        btnViewTop: document.getElementById('scene3d-view-top'),
        noConflictBanner: document.getElementById('scene3d-no-conflict'),
        reenterBar: document.getElementById('scene3d-reenter-bar'),
        conflictHint: document.getElementById('scene3d-conflict-hint'),
        btnEnterFork: document.getElementById('btn-enter-fork'),
        forkBar: document.getElementById('scene3d-fork-bar'),
        forkBtnChosen: document.getElementById('fork-btn-chosen'),
        forkBtnKeep: document.getElementById('fork-btn-keep'),
        forkBtnReplay: document.getElementById('fork-btn-replay'),
        forkBtnResume: document.getElementById('fork-btn-resume'),
        forkSlider: document.getElementById('fork-slider'),
        forkTimeReadout: document.getElementById('fork-time-readout'),
        forkOutcomeSummary: document.getElementById('fork-outcome-summary'),
        forkRealityLine: document.getElementById('fork-reality-line'),
        forkRealityText: document.getElementById('fork-reality-text'),
        pauseBanner: document.getElementById('conflict-pause-banner'),
        pauseMsg: document.getElementById('conflict-pause-msg'),
        btnResumeBar: document.getElementById('btn-resume-video-bar'),
      };

      this.renderer = this.els.sceneCanvas ? new Scene3DRenderer(this.els.sceneCanvas) : null;
      this.origOverlay = this.els.origCanvas
        ? new OrigConflictOverlay(this.els.origCanvas, this.els.origImg, this.els.origOffscreen)
        : null;

      this.callbacks = {
        pauseVideo: null,
        resumeVideo: null,
        seekVideo: null,
        onStateChange: null,
      };

      // Case data
      this.cid = null;
      this.caseMeta = null;
      this.loadToken = 0;
      this.variantToken = 0;
      this.fps = DEFAULT_FPS;
      this.scene3d = null;
      this.refinement = null;
      this.trackVariant = 'raw'; // 'raw' | 'refined'
      this.loadedVariant = 'raw';
      this.hasRefined = false;
      this.variantLoading = false;
      this.frameByIdx = new Map();
      this.sceneLanes = [];
      this.conflictData = null;
      this.conflictIdx = null;
      this.forkData = null;
      this.hasConflict = false;
      this.hasFork = false;
      this.realityMinDistM = null;

      // Runtime state machine
      this.state = 'idle'; // 'idle' | 'playing' | 'conflict-paused' | 'fork-playing' | 'resumed'
      this.currentVideoIdx = 0;
      this.lastPlayingIdx = null;
      this.conflictHandledForRun = false;
      this.forkMode = 'chosen'; // 'chosen' | 'keep'
      this.forkStepIdx = 0;
      this.forkTimer = null;
      this.holdTimer = null;
      this.pulseRaf = null;
      this.pulseStart = 0;

      this._bindUI();
      this._observeTheme();
    }

    _bindUI() {
      const E = this.els;
      if (E.btnVariantRaw) {
        E.btnVariantRaw.addEventListener('click', () => this.setTrackVariant('raw'));
      }
      if (E.btnVariantRefined) {
        E.btnVariantRefined.addEventListener('click', () => this.setTrackVariant('refined'));
      }
      if (E.btnView3d) {
        E.btnView3d.addEventListener('click', () => this._setCameraView('3d'));
      }
      if (E.btnViewTop) {
        E.btnViewTop.addEventListener('click', () => this._setCameraView('top'));
      }
      if (E.forkBtnChosen) {
        E.forkBtnChosen.addEventListener('click', () => this.setForkMode('chosen'));
      }
      if (E.forkBtnKeep) {
        E.forkBtnKeep.addEventListener('click', () => this.setForkMode('keep'));
      }
      if (E.forkBtnReplay) {
        E.forkBtnReplay.addEventListener('click', () => this.replayFork());
      }
      if (E.forkBtnResume) {
        E.forkBtnResume.addEventListener('click', () => this.resumeVideo());
      }
      if (E.btnResumeBar) {
        E.btnResumeBar.addEventListener('click', () => this.resumeVideo());
      }
      if (E.btnEnterFork) {
        E.btnEnterFork.addEventListener('click', () => this.enterForkManual());
      }
      if (E.forkSlider) {
        E.forkSlider.addEventListener('input', () => {
          const idx = Number(E.forkSlider.value);
          if (Number.isFinite(idx)) this.scrubFork(idx);
        });
      }
    }

    _observeTheme() {
      if (typeof MutationObserver === 'undefined' || !document.documentElement) return;
      const obs = new MutationObserver(() => {
        if (this.renderer) this.renderer.redraw();
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    _setCameraView(mode) {
      if (!this.renderer) return;
      this.renderer.setViewMode(mode);
      if (this.els.btnView3d) this.els.btnView3d.setAttribute('aria-pressed', mode === '3d' ? 'true' : 'false');
      if (this.els.btnViewTop) this.els.btnViewTop.setAttribute('aria-pressed', mode === 'top' ? 'true' : 'false');
    }

    setCallbacks(cbs) {
      if (!cbs) return;
      if (typeof cbs.pauseVideo === 'function') this.callbacks.pauseVideo = cbs.pauseVideo;
      if (typeof cbs.resumeVideo === 'function') this.callbacks.resumeVideo = cbs.resumeVideo;
      if (typeof cbs.seekVideo === 'function') this.callbacks.seekVideo = cbs.seekVideo;
      if (typeof cbs.onStateChange === 'function') this.callbacks.onStateChange = cbs.onStateChange;
    }

    setCaseMeta(caseMeta) {
      this.caseMeta = caseMeta || null;
      if (this.hasFork && this.realityMinDistM === null) {
        const nextDist = extractRealityMinDistM(this.forkData, this.conflictData, this.caseMeta);
        if (nextDist !== null) {
          this.realityMinDistM = nextDist;
          if (this.els.forkRealityLine && this.els.forkRealityText) {
            this.els.forkRealityText.textContent =
              'Thực tế trong video: cách gần nhất ' + this.realityMinDistM.toFixed(1) + ' m';
            this.els.forkRealityLine.hidden = false;
          }
        }
      }
    }

    getState() {
      return {
        state: this.state,
        cid: this.cid,
        hasConflict: this.hasConflict,
        hasFork: this.hasFork,
        conflictIdx: this.conflictIdx,
        forkMode: this.forkMode,
        forkStepIdx: this.forkStepIdx,
        trackVariant: this.trackVariant,
        hasRefined: this.hasRefined,
      };
    }

    isForkActive() {
      return this.state === 'conflict-paused' || this.state === 'fork-playing';
    }

    _transition(nextState) {
      if (this.state === nextState) return;
      this.state = nextState;
      this._syncChrome();
      if (this.callbacks.onStateChange) {
        this.callbacks.onStateChange(this.getState());
      }
    }

    _clearTimers() {
      if (this.forkTimer) {
        clearInterval(this.forkTimer);
        this.forkTimer = null;
      }
      if (this.holdTimer) {
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
    }

    _startPulseLoop() {
      if (this.pulseRaf) return;
      this.pulseStart = performance.now();
      const tick = (now) => {
        if (!this.isForkActive()) {
          this.pulseRaf = null;
          return;
        }
        const phase = ((now - this.pulseStart) / 1000) * 5.0;
        if (this.origOverlay) this.origOverlay.setPulse(phase);
        if (this.renderer) this.renderer.setPulse(phase);
        this.pulseRaf = requestAnimationFrame(tick);
      };
      this.pulseRaf = requestAnimationFrame(tick);
    }

    _stopPulseLoop() {
      if (this.pulseRaf) {
        cancelAnimationFrame(this.pulseRaf);
        this.pulseRaf = null;
      }
    }

    async _fetchJson(url, allow404) {
      const resp = await fetch(url, { cache: 'no-store' });
      if (resp.status === 404 && allow404) {
        return { ok: false, status: 404, data: null };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, data: null };
      }
      try {
        const data = await resp.json();
        return { ok: true, status: resp.status, data: data };
      } catch (_) {
        return { ok: false, status: resp.status, data: null };
      }
    }

    _applyScene3dData(data) {
      this.scene3d = data;
      this.refinement = (data && data.refinement && typeof data.refinement === 'object')
        ? data.refinement
        : null;
      this.fps = Math.max(1, toNum(data.fps, DEFAULT_FPS));
      this.sceneLanes = Array.isArray(data.lanes) ? data.lanes : [];
      this.frameByIdx = new Map();
      const frames = data.frames;
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        if (f && isFiniteNum(f.idx)) {
          this.frameByIdx.set(f.idx, f);
        } else if (f) {
          this.frameByIdx.set(i, f);
        }
      }
      this._hideFallback();
    }

    _syncVariantControls() {
      const E = this.els;
      if (E.variantSwitch) {
        E.variantSwitch.hidden = !this.hasRefined;
        E.variantSwitch.setAttribute('aria-busy', this.variantLoading ? 'true' : 'false');
      }
      if (E.btnVariantRaw) {
        E.btnVariantRaw.setAttribute('aria-pressed', this.trackVariant === 'raw' ? 'true' : 'false');
      }
      if (E.btnVariantRefined) {
        E.btnVariantRefined.setAttribute('aria-pressed', this.trackVariant === 'refined' ? 'true' : 'false');
      }
    }

    _renderQualityStrip() {
      const E = this.els;
      if (!E.qualityStrip || !E.qualityGrid) return;

      const metrics = this.cid && this.scene3d
        ? getTrackQualityMetrics(this.cid, this.trackVariant)
        : null;

      if (!metrics) {
        E.qualityStrip.hidden = true;
        return;
      }

      const isRefined = this.trackVariant === 'refined';
      if (E.qualityVariant) {
        E.qualityVariant.textContent = isRefined ? 'Đã làm mượt' : 'Gốc';
        E.qualityVariant.className = isRefined ? 'pill live text-pill' : 'pill text-pill';
      }

      const allMissing = QUALITY_METRIC_DEFS.every((def) => !isFiniteNum(metrics[def.key]));
      if (E.qualityNote) {
        if (allMissing) {
          E.qualityNote.textContent = 'Clip này không có quỹ đạo xe (track) để đo chỉ số.';
        } else if (isRefined) {
          E.qualityNote.textContent = 'Lọc CTRV + RTS ngoại tuyến · chỉ dùng hiển thị 3D';
        } else {
          E.qualityNote.textContent = 'Quỹ đạo 3D gốc từ camera chưa làm mượt';
        }
      }

      while (E.qualityGrid.firstChild) {
        E.qualityGrid.removeChild(E.qualityGrid.firstChild);
      }

      for (let i = 0; i < QUALITY_METRIC_DEFS.length; i++) {
        const def = QUALITY_METRIC_DEFS[i];
        const item = document.createElement('div');
        item.className = 'quality-item';
        item.setAttribute('data-metric', def.key);

        const top = document.createElement('div');
        top.className = 'quality-item-top';

        const labelEl = document.createElement('span');
        labelEl.className = 'quality-label';
        labelEl.textContent = def.label;

        const valEl = document.createElement('span');
        valEl.className = 'quality-val mono';
        valEl.textContent = def.format(metrics[def.key]);

        top.appendChild(labelEl);
        top.appendChild(valEl);

        const descEl = document.createElement('p');
        descEl.className = 'quality-desc';
        descEl.textContent = def.desc;

        item.appendChild(top);
        item.appendChild(descEl);
        E.qualityGrid.appendChild(item);
      }

      E.qualityStrip.hidden = false;
    }

    /**
     * Switch between 'raw' (/scene3d) and 'refined' (/scene3d?variant=refined)
     * and reload the 3D scene at the exact same time position.
     */
    async setTrackVariant(variant) {
      const next = variant === 'refined' ? 'refined' : 'raw';
      if (!this.cid) return false;
      if (next === 'refined' && !this.hasRefined) return false;
      if (next === this.trackVariant && (this.variantLoading || this.scene3d)) return true;

      const cid = this.cid;
      const loadToken = this.loadToken;
      const vToken = ++this.variantToken;

      this.trackVariant = next;
      this.variantLoading = true;
      this._syncVariantControls();

      let res = null;
      try {
        res = await this._fetchJson(buildScene3dUrl(cid, next), true);
      } catch (_) {
        res = null;
      }

      if (loadToken !== this.loadToken || vToken !== this.variantToken) {
        return false;
      }

      this.variantLoading = false;

      if (res && res.ok && res.data && Array.isArray(res.data.frames)) {
        this.loadedVariant = next;
        this._applyScene3dData(res.data);
        this._syncVariantControls();
        this._renderQualityStrip();

        if (this.isForkActive()) {
          this._renderForkStep(this.forkStepIdx);
        } else {
          this._renderVideoFrame(this.currentVideoIdx);
        }

        if (this.callbacks.onStateChange) {
          this.callbacks.onStateChange(this.getState());
        }
        return true;
      }

      // Hide toggle if refined became unavailable (404); revert selection cleanly
      if (next === 'refined' && res && res.status === 404) {
        this.hasRefined = false;
      }
      this.trackVariant = this.loadedVariant;
      this._syncVariantControls();
      this._renderQualityStrip();
      return false;
    }

    /**
     * Load /scene3d (preferring ?variant=refined, falling back to raw on 404),
     * plus /conflict and /fork for a dashcam case.
     */
    async loadCase(cid, caseMeta) {
      this._clearTimers();
      this._stopPulseLoop();

      const token = ++this.loadToken;
      this.variantToken += 1;
      this.cid = cid;
      this.caseMeta = caseMeta || null;
      this.fps = DEFAULT_FPS;
      this.scene3d = null;
      this.refinement = null;
      this.trackVariant = 'raw';
      this.loadedVariant = 'raw';
      this.hasRefined = false;
      this.variantLoading = false;
      this.frameByIdx = new Map();
      this.sceneLanes = [];
      this.conflictData = null;
      this.conflictIdx = null;
      this.forkData = null;
      this.hasConflict = false;
      this.hasFork = false;
      this.realityMinDistM = null;
      this.currentVideoIdx = 0;
      this.lastPlayingIdx = null;
      this.conflictHandledForRun = false;
      this.forkMode = 'chosen';
      this.forkStepIdx = 0;

      if (this.origOverlay) this.origOverlay.clear();
      this._showFallback('Đang tải dữ liệu dựng lại 3D…');
      this._syncVariantControls();
      this._renderQualityStrip();
      this._transition('idle');

      if (!cid) return;

      const base = '/api/v1/dashcam/cases/' + encodeURIComponent(cid);
      let refinedRes;
      let cRes;
      let fRes;
      try {
        const all = await Promise.all([
          this._fetchJson(buildScene3dUrl(cid, 'refined'), true),
          this._fetchJson(base + '/conflict', true),
          this._fetchJson(base + '/fork', true),
        ]);
        refinedRes = all[0];
        cRes = all[1];
        fRes = all[2];
      } catch (_) {
        if (token !== this.loadToken) return;
        this._showFallback('Không tải được dữ liệu dựng lại 3D cho clip này.');
        this._syncChrome();
        return;
      }

      if (token !== this.loadToken) return;

      // 1. Scene 3D frames: default to refined when available, else fallback to raw and hide toggle
      if (refinedRes && refinedRes.ok && refinedRes.data && Array.isArray(refinedRes.data.frames)) {
        this.hasRefined = true;
        this.trackVariant = 'refined';
        this.loadedVariant = 'refined';
        this._applyScene3dData(refinedRes.data);
      } else {
        this.hasRefined = false;
        this.trackVariant = 'raw';
        this.loadedVariant = 'raw';
        let rawRes = null;
        try {
          rawRes = await this._fetchJson(buildScene3dUrl(cid, 'raw'), true);
        } catch (_) {
          rawRes = null;
        }
        if (token !== this.loadToken) return;
        if (rawRes && rawRes.ok && rawRes.data && Array.isArray(rawRes.data.frames)) {
          this._applyScene3dData(rawRes.data);
        } else {
          this._showFallback('Chưa có dữ liệu dựng lại 3D cho clip này.');
        }
      }

      // 2. Conflict info
      if (cRes && cRes.ok && cRes.data) {
        this.conflictData = cRes.data;
        const cIdx = toNum(cRes.data.idx, NaN);
        if (Number.isFinite(cIdx)) {
          this.conflictIdx = cIdx;
          this.hasConflict = true;
        }
      }

      // 3. Fork rollout (404 when no conflict)
      if (fRes && fRes.ok && fRes.data && fRes.data.rollouts) {
        const chosenSteps = fRes.data.rollouts.chosen;
        const keepSteps = fRes.data.rollouts.keep;
        if (Array.isArray(chosenSteps) && chosenSteps.length > 0) {
          this.forkData = fRes.data;
          this.hasFork = true;
          if (this.conflictIdx === null && isFiniteNum(fRes.data.idx)) {
            this.conflictIdx = fRes.data.idx;
            this.hasConflict = true;
          }
          this.realityMinDistM = extractRealityMinDistM(this.forkData, this.conflictData, this.caseMeta);
          this._populateForkMetadata(chosenSteps, keepSteps);
        }
      }

      // If /fork returned 404 or conflict idx is null, never switch Panel 3
      if (!this.hasConflict || !this.hasFork) {
        this.hasFork = false;
      }

      this._syncChrome();
      if (this.callbacks.onStateChange) {
        this.callbacks.onStateChange(this.getState());
      }
      this._renderVideoFrame(this.currentVideoIdx);
    }

    _populateForkMetadata(chosenSteps, keepSteps) {
      const E = this.els;
      const chosenLabel = actionLabelVi(this.forkData && this.forkData.chosen);
      if (E.forkBtnChosen) {
        E.forkBtnChosen.textContent = 'Mô phỏng xử lý: ' + chosenLabel;
      }
      if (E.forkBtnKeep) {
        E.forkBtnKeep.textContent = 'Giữ nguyên';
        E.forkBtnKeep.disabled = !(Array.isArray(keepSteps) && keepSteps.length > 0);
      }

      const cStats = computeRolloutStats(chosenSteps);
      const kStats = computeRolloutStats(keepSteps || []);

      if (E.forkOutcomeSummary) {
        const fmt = (label, st, tone) => {
          const distStr = st.minDistM !== null ? (st.minDistM.toFixed(1) + ' m') : '—';
          const status = st.anyCollision ? 'Va chạm' : 'Tránh được';
          const cls = st.anyCollision ? 'bad' : tone;
          return (
            '<span class="fork-stat">' +
            '<span class="fork-stat-name">' + escapeHtml(label) + ':</span> ' +
            '<span class="mono">' + escapeHtml(distStr) + '</span> ' +
            '<span class="pill ' + cls + ' text-pill">' + status + '</span>' +
            '</span>'
          );
        };
        E.forkOutcomeSummary.innerHTML =
          fmt(chosenLabel, cStats, 'live') +
          (keepSteps && keepSteps.length ? fmt('Giữ nguyên', kStats, 'warn') : '');
      }

      if (E.forkRealityLine && E.forkRealityText) {
        if (this.realityMinDistM !== null) {
          E.forkRealityText.textContent =
            'Thực tế trong video: cách gần nhất ' + this.realityMinDistM.toFixed(1) + ' m';
          E.forkRealityLine.hidden = false;
        } else {
          // Honest fallback if fork payload does not contain an eval_only distance
          E.forkRealityText.textContent = 'Thực tế trong video: cách gần nhất — m';
          E.forkRealityLine.hidden = false;
        }
      }

      if (E.conflictHint && this.conflictIdx !== null) {
        const tS = (this.conflictIdx / this.fps).toFixed(1);
        E.conflictHint.textContent =
          'Xung đột dự đoán tại khung #' + this.conflictIdx + ' (' + tS + ' s) · ' + chosenLabel;
      }
    }

    _showFallback(msg) {
      if (!this.els.sceneFallback) return;
      this.els.sceneFallback.textContent = msg;
      this.els.sceneFallback.hidden = false;
    }

    _hideFallback() {
      if (!this.els.sceneFallback) return;
      this.els.sceneFallback.hidden = true;
    }

    /**
     * Called by dashcam_ca.js whenever the playhead changes.
     * Returns { pausedForConflict: boolean, conflictIdx: number | null }.
     */
    onFrame(idx, opts) {
      const isPlaying = !!(opts && opts.isPlaying);
      const source = (opts && opts.source) || 'sync';
      const frameIdx = Math.max(0, Math.round(toNum(idx, 0)));

      // If user manually scrubs/steps while fork simulation is active, exit fork mode cleanly
      if (this.isForkActive() && (source === 'scrub' || source === 'step')) {
        this._exitForkToIdle();
      }

      const prevPlayIdx = this.lastPlayingIdx;
      this.currentVideoIdx = frameIdx;

      // Reset conflict trigger flag if user moves back before the conflict frame
      if (this.conflictIdx !== null && frameIdx < this.conflictIdx) {
        this.conflictHandledForRun = false;
      }

      // Check conflict auto-pause trigger during active playback
      const crossedConflict =
        this.hasFork &&
        this.conflictIdx !== null &&
        !this.conflictHandledForRun &&
        (frameIdx === this.conflictIdx ||
          (prevPlayIdx !== null && prevPlayIdx < this.conflictIdx && frameIdx >= this.conflictIdx));

      if (isPlaying && crossedConflict && !this.isForkActive()) {
        this.lastPlayingIdx = this.conflictIdx;
        this._enterConflictPaused();
        return { pausedForConflict: true, conflictIdx: this.conflictIdx };
      }

      if (isPlaying) {
        this.lastPlayingIdx = frameIdx;
        if (this.state !== 'resumed') {
          this._transition('playing');
        }
      } else {
        this.lastPlayingIdx = null;
        if (!this.isForkActive()) {
          this._transition('idle');
        }
      }

      if (!this.isForkActive()) {
        this._renderVideoFrame(frameIdx);
      }

      return { pausedForConflict: false, conflictIdx: this.conflictIdx };
    }

    onVideoPlayStateChange(isPlaying) {
      if (isPlaying) {
        if (this.isForkActive()) {
          // Pressing Play while paused at conflict resumes video playback cleanly
          this.resumeVideo();
          return;
        }
        if (
          this.hasFork &&
          this.conflictIdx !== null &&
          !this.conflictHandledForRun &&
          this.currentVideoIdx === this.conflictIdx
        ) {
          this.lastPlayingIdx = this.conflictIdx;
          this._enterConflictPaused();
          return;
        }
        this.lastPlayingIdx = this.currentVideoIdx;
        if (this.conflictHandledForRun && this.conflictIdx !== null && this.currentVideoIdx >= this.conflictIdx) {
          this._transition('resumed');
        } else {
          this._transition('playing');
        }
      } else {
        this.lastPlayingIdx = null;
        if (!this.isForkActive()) {
          this._transition('idle');
        }
      }
    }

    _activeConflictObj() {
      const f = this.conflictIdx !== null ? this.frameByIdx.get(this.conflictIdx) : null;
      return (this.conflictData && this.conflictData.conflict) || (f && f.conflict) || null;
    }

    _enterConflictPaused() {
      this._clearTimers();
      this.currentVideoIdx = this.conflictIdx;
      this.forkMode = 'chosen';
      this.forkStepIdx = 0;

      if (this.callbacks.pauseVideo) {
        this.callbacks.pauseVideo(this.conflictIdx);
      }

      this._transition('conflict-paused');
      this._renderConflictMarker(true);
      this._renderForkStep(0);
      this._startPulseLoop();

      // Short visual hold so user sees Panels 1-2 lock & conflict marker appear, then start 4 s fork rollout
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        if (this.state === 'conflict-paused') {
          this._startForkPlayback();
        }
      }, FORK_HOLD_MS);
    }

    enterForkManual() {
      if (!this.hasFork || this.conflictIdx === null) return;
      this.conflictHandledForRun = false;
      if (this.callbacks.seekVideo) {
        this.callbacks.seekVideo(this.conflictIdx);
      }
      this._enterConflictPaused();
    }

    _getActiveRolloutSteps(mode) {
      if (!this.forkData || !this.forkData.rollouts) return [];
      const m = mode || this.forkMode;
      const steps = m === 'keep' ? this.forkData.rollouts.keep : this.forkData.rollouts.chosen;
      return Array.isArray(steps) ? steps : [];
    }

    _startForkPlayback() {
      this._clearTimers();
      const steps = this._getActiveRolloutSteps();
      if (!steps.length) return;

      this._transition('fork-playing');
      this._renderForkStep(this.forkStepIdx);

      const stepMs = Math.max(40, Math.round(1000 / this.fps));
      this.forkTimer = setInterval(() => {
        if (this.state !== 'fork-playing') {
          this._clearTimers();
          return;
        }
        const curSteps = this._getActiveRolloutSteps();
        if (this.forkStepIdx + 1 >= curSteps.length) {
          this._clearTimers();
          this._transition('conflict-paused');
          return;
        }
        this.forkStepIdx += 1;
        this._renderForkStep(this.forkStepIdx);
      }, stepMs);
    }

    setForkMode(mode) {
      if (!this.hasFork) return;
      const next = mode === 'keep' ? 'keep' : 'chosen';
      const steps = this._getActiveRolloutSteps(next);
      if (!steps.length) return;
      this.forkMode = next;
      this.forkStepIdx = 0;
      this._syncForkToggleButtons();
      this._startForkPlayback();
    }

    replayFork() {
      if (!this.hasFork) return;
      this.forkStepIdx = 0;
      this._startForkPlayback();
    }

    scrubFork(stepIdx) {
      if (!this.hasFork) return;
      const steps = this._getActiveRolloutSteps();
      if (!steps.length) return;
      this._clearTimers();
      this.forkStepIdx = Math.max(0, Math.min(steps.length - 1, Math.round(stepIdx)));
      this._transition('conflict-paused');
      this._renderForkStep(this.forkStepIdx);
    }

    _exitForkToIdle() {
      this._clearTimers();
      this._stopPulseLoop();
      if (this.origOverlay) this.origOverlay.clear();
      this._transition('idle');
    }

    /**
     * Button "Tiếp tục video": return to normal synchronized playback after conflict.
     */
    resumeVideo() {
      this._clearTimers();
      this._stopPulseLoop();
      this.conflictHandledForRun = true;
      if (this.origOverlay) this.origOverlay.clear();
      this._transition('resumed');
      this._renderVideoFrame(this.currentVideoIdx);

      if (this.callbacks.resumeVideo) {
        this.callbacks.resumeVideo(this.conflictIdx);
      }
    }

    _syncForkToggleButtons() {
      const E = this.els;
      if (E.forkBtnChosen) {
        E.forkBtnChosen.setAttribute('aria-pressed', this.forkMode === 'chosen' ? 'true' : 'false');
      }
      if (E.forkBtnKeep) {
        E.forkBtnKeep.setAttribute('aria-pressed', this.forkMode === 'keep' ? 'true' : 'false');
      }
    }

    _syncChrome() {
      const E = this.els;
      const inFork = this.isForkActive();

      if (E.panelOrig) E.panelOrig.classList.toggle('is-conflict-paused', inFork);
      if (E.panelOverlay) E.panelOverlay.classList.toggle('is-conflict-paused', inFork);
      if (E.panelScene3d) E.panelScene3d.classList.toggle('is-fork-active', inFork);

      if (E.origPauseTag) E.origPauseTag.hidden = !inFork;
      if (E.overlayPauseTag) E.overlayPauseTag.hidden = !inFork;
      if (E.pauseBanner) E.pauseBanner.hidden = !inFork;

      if (E.pauseMsg && inFork && this.conflictIdx !== null) {
        const chosenLabel = actionLabelVi(this.forkData && this.forkData.chosen);
        E.pauseMsg.textContent =
          'Đã tạm dừng video tại khung #' +
          this.conflictIdx +
          ' (điểm xung đột). Khung 3D đang chạy mô phỏng: ' +
          chosenLabel +
          ' (4 s).';
      }

      if (E.sceneModePill) {
        if (inFork) {
          E.sceneModePill.textContent = 'Mô phỏng xử lý';
          E.sceneModePill.className = 'pill bad text-pill';
        } else {
          E.sceneModePill.textContent = 'Đồng bộ video';
          E.sceneModePill.className = 'pill info text-pill';
        }
      }

      if (E.sceneHonestTag) {
        E.sceneHonestTag.hidden = !inFork;
      }

      if (E.forkBar) {
        E.forkBar.hidden = !inFork;
      }

      // No conflict notice (e.g. highway / /fork 404)
      if (E.noConflictBanner) {
        E.noConflictBanner.hidden = !(this.cid && !this.hasFork && this.scene3d !== null);
      }

      // Re-enter fork button when clip has fork and not currently in fork mode
      if (E.reenterBar) {
        E.reenterBar.hidden = !(this.hasFork && !inFork);
      }

      this._syncVariantControls();
      this._renderQualityStrip();
      this._syncForkToggleButtons();
    }

    _renderConflictMarker(forceActive) {
      if (!this.origOverlay) return;
      if (forceActive) {
        this.origOverlay.setMarker(this._activeConflictObj(), true);
        return;
      }
      // In normal/scrub mode, show marker if currently inspecting the conflict frame itself
      const frame = this.frameByIdx.get(this.currentVideoIdx);
      const frameConflict = (frame && frame.conflict) ||
        (this.conflictIdx !== null && this.currentVideoIdx === this.conflictIdx ? this._activeConflictObj() : null);
      if (frameConflict && normalizePx(frameConflict.px)) {
        this.origOverlay.setMarker(frameConflict, true);
      } else {
        this.origOverlay.clear();
      }
    }

    _renderVideoFrame(idx) {
      if (!this.renderer) return;
      if (!this.scene3d) {
        this.renderer.render(null);
        if (this.els.sceneHud) this.els.sceneHud.innerHTML = '';
        return;
      }

      const frame = this.frameByIdx.get(idx) || null;
      if (!frame) {
        this._showFallback('Khung #' + idx + ' chưa có dữ liệu 3D.');
        this.renderer.render(null);
        if (this.els.sceneHud) this.els.sceneHud.innerHTML = '';
        this._renderConflictMarker(false);
        return;
      }

      this._hideFallback();
      const lanes = Array.isArray(frame.lanes) && frame.lanes.length ? frame.lanes : this.sceneLanes;
      const ego = frame.ego || { x: 0, y: 0, yaw: 0, v: 0, len: 4.5, wid: 1.8 };

      this.renderer.render({
        isFork: false,
        ego: ego,
        actors: frame.actors || [],
        lanes: lanes,
        pred: frame.pred || [],
        conflict: frame.conflict || null,
      });

      this._renderConflictMarker(false);

      if (this.els.sceneHud) {
        const kmh = isFiniteNum(ego.v) ? Math.round(ego.v * 3.6) + ' km/h' : '—';
        const nAct = Array.isArray(frame.actors) ? frame.actors.length : 0;
        const cTag = frame.conflict ? ' · <span class="hud-hot">Xung đột dự đoán</span>' : '';
        this.els.sceneHud.innerHTML =
          '<span class="hud-chip">Khung #' + idx + '</span>' +
          '<span class="hud-chip">' + kmh + '</span>' +
          '<span class="hud-chip">' + nAct + ' đối tượng' + cTag + '</span>';
      }
    }

    _renderForkStep(stepIdx) {
      if (!this.renderer || !this.forkData) return;
      const activeSteps = this._getActiveRolloutSteps(this.forkMode);
      const otherMode = this.forkMode === 'chosen' ? 'keep' : 'chosen';
      const otherSteps = this._getActiveRolloutSteps(otherMode);

      if (!activeSteps.length) return;
      const clamped = Math.max(0, Math.min(activeSteps.length - 1, stepIdx));
      this.forkStepIdx = clamped;

      const step = activeSteps[clamped];
      const otherStep = otherSteps.length ? otherSteps[Math.min(clamped, otherSteps.length - 1)] : null;
      const baseFrame = this.conflictIdx !== null ? this.frameByIdx.get(this.conflictIdx) : null;
      const lanes = (baseFrame && Array.isArray(baseFrame.lanes) && baseFrame.lanes.length)
        ? baseFrame.lanes
        : this.sceneLanes;

      const activePath = activeSteps.map((s) => [toNum(s.ego && s.ego.x, 0), toNum(s.ego && s.ego.y, 0)]);
      const comparePath = otherSteps.map((s) => [toNum(s.ego && s.ego.x, 0), toNum(s.ego && s.ego.y, 0)]);

      this._hideFallback();
      this.renderer.render({
        isFork: true,
        forkMode: this.forkMode,
        ego: step.ego || { x: 0, y: 0, yaw: 0, v: 0, len: 4.5, wid: 1.8 },
        compareEgo: otherStep ? otherStep.ego : null,
        actors: step.actors || [],
        lanes: lanes,
        activePath: activePath,
        comparePath: comparePath,
        conflict: this._activeConflictObj(),
        minDistM: toNum(step.min_dist_m, NaN),
        collision: !!step.collision,
      });

      const lastT = toNum(activeSteps[activeSteps.length - 1].t, (activeSteps.length - 1) / this.fps);
      const curT = toNum(step.t, clamped / this.fps);

      if (this.els.forkSlider) {
        this.els.forkSlider.max = String(Math.max(0, activeSteps.length - 1));
        this.els.forkSlider.value = String(clamped);
      }
      if (this.els.forkTimeReadout) {
        this.els.forkTimeReadout.textContent = curT.toFixed(1) + ' / ' + lastT.toFixed(1) + ' s';
      }

      if (this.els.sceneHud) {
        const modeTitle = this.forkMode === 'keep'
          ? 'Giữ nguyên'
          : actionLabelVi(this.forkData.chosen);
        const kmh = step.ego && isFiniteNum(step.ego.v) ? Math.round(step.ego.v * 3.6) + ' km/h' : '—';
        const dist = isFiniteNum(step.min_dist_m) ? step.min_dist_m.toFixed(1) + ' m' : '—';
        const statusCls = step.collision ? 'hud-hot' : 'hud-ok';
        const statusTxt = step.collision ? 'Va chạm' : ('Cách ' + dist);
        this.els.sceneHud.innerHTML =
          '<span class="hud-chip">t = +' + curT.toFixed(1) + ' s</span>' +
          '<span class="hud-chip">' + escapeHtml(modeTitle) + '</span>' +
          '<span class="hud-chip">' + escapeHtml(kmh) + '</span>' +
          '<span class="hud-chip ' + statusCls + '">' + escapeHtml(statusTxt) + '</span>';
      }
    }
  }

  // Expose singleton initializer + class + track quality helpers
  let instance = null;
  function getInstance() {
    if (!instance) {
      instance = new Dashcam3DController();
    }
    return instance;
  }

  global.Dashcam3D = {
    init: function (callbacks) {
      const ctrl = getInstance();
      if (callbacks) ctrl.setCallbacks(callbacks);
      return ctrl;
    },
    getInstance: getInstance,
    Dashcam3DController: Dashcam3DController,
    Scene3DRenderer: Scene3DRenderer,
    TRACK_QUALITY_METRICS: TRACK_QUALITY_METRICS,
    QUALITY_METRIC_DEFS: QUALITY_METRIC_DEFS,
    getTrackQualityMetrics: getTrackQualityMetrics,
    buildScene3dUrl: buildScene3dUrl,
    extractRealityMinDistM: extractRealityMinDistM,
    actionLabelVi: actionLabelVi,
    clsLabelVi: clsLabelVi,
  };
})(typeof window !== 'undefined' ? window : globalThis);
