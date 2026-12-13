// Paired closed-loop view logic: Vietnamese action labels, 4-step story strip,
// immediate Unity outcome panel, and two-curve P(collision) timeline chart.
// Plain ES module, no external dependencies. Pure computation functions run in Node tests.

export const ACTION_LABELS_VI = Object.freeze({
  passthrough: 'không can thiệp',
  brake_hard: 'phanh gấp',
  brake_moderate: 'phanh vừa',
  brake_light: 'phanh nhẹ',
  swerve_left: 'đánh lái trái',
  swerve_right: 'đánh lái phải',
  swerve_left_and_brake_moderate: 'đánh lái trái + phanh vừa',
  swerve_right_and_brake_moderate: 'đánh lái phải + phanh vừa',
  hold: 'giữ lệnh',
  keep: 'giữ nguyên',
  proceed: 'giữ nguyên',
});

const ACTOR_CLASS_VI = Object.freeze({
  motorcycle: 'xe máy',
  motorbike: 'xe máy',
  scooter: 'xe máy',
  bicycle: 'xe đạp',
  bike: 'xe đạp',
  car: 'ô tô',
  sedan: 'ô tô',
  suv: 'ô tô',
  truck: 'xe tải',
  bus: 'xe buýt',
  van: 'xe bán tải',
  pedestrian: 'người đi bộ',
  person: 'người đi bộ',
  rider: 'người đi xe máy',
});

const CHART_COLORS = Object.freeze({
  paper3: '#ffffff',
  rule: '#b9c0c8',
  rule2: '#d9dde2',
  ink: '#1d2228',
  ink2: '#5a636e',
  baseCurve: '#7b8490',
  liveCurve: '#1d2228',
  red: '#c62828',
  amber: '#8a5100',
  blue: '#1f5fbf',
});

const P_LO = 0.005;
const P_HI = 0.9995;
const TICKS_P = [0.1, 0.5, 0.9, 0.99];
const logit = (p) => Math.log(p / (1 - p));

/** Map raw action identifier to Vietnamese label; unknown ids stay as-is. */
export function actionLabelVi(id) {
  if (id == null || id === '') return '—';
  const key = String(id);
  return Object.prototype.hasOwnProperty.call(ACTION_LABELS_VI, key)
    ? ACTION_LABELS_VI[key]
    : key;
}

function actorClassVi(cls) {
  if (!cls) return 'vật';
  const key = String(cls).toLowerCase();
  return Object.prototype.hasOwnProperty.call(ACTOR_CLASS_VI, key)
    ? ACTOR_CLASS_VI[key]
    : String(cls);
}

function fmtTime(t) {
  if (t == null || !Number.isFinite(Number(t))) return null;
  const n = Number(t);
  return Math.abs(n * 10 - Math.round(n * 10)) < 1e-6 ? n.toFixed(1) : n.toFixed(2);
}

function fmtProb(p, digits = 2) {
  if (p == null || !Number.isFinite(Number(p))) return '—';
  return Number(p).toFixed(digits);
}

function fmtTta(tta) {
  if (tta == null || !Number.isFinite(Number(tta))) return null;
  const n = Number(tta);
  return n < 0.1 ? n.toFixed(2) : n.toFixed(1);
}

function fmtGap(m) {
  if (m == null || !Number.isFinite(Number(m))) return null;
  return `${Number(m).toFixed(2)} m`;
}

function fmtCmd(cmd) {
  if (!cmd || typeof cmd !== 'object') return '';
  const parts = [];
  if (cmd.steer != null && Number.isFinite(Number(cmd.steer)) && Math.abs(Number(cmd.steer)) > 1e-4) {
    parts.push(`lái ${Math.round(Number(cmd.steer) * 100)}%`);
  }
  if (cmd.brake != null && Number.isFinite(Number(cmd.brake)) && Math.abs(Number(cmd.brake)) > 1e-4) {
    parts.push(`phanh ${Math.round(Number(cmd.brake) * 100)}%`);
  }
  return parts.length ? `(${parts.join(', ')})` : '';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function htmlWithMonoNums(str) {
  return esc(str).replace(/(?:t=|P=|#)?-?\d+(?:\.\d+)?(?:\s*(?:%|(?:s|m)\b))?/g, (m) => `<span class="pv-num">${m}</span>`);
}

function hasNonEmptyObject(obj) {
  return Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
}

function rowP(row) {
  if (!row) return null;
  if (row.p != null && Number.isFinite(Number(row.p))) return Number(row.p);
  if (row.p_conflict != null && Number.isFinite(Number(row.p_conflict))) return Number(row.p_conflict);
  return null;
}

function rowTta(row) {
  if (!row) return null;
  if (row.tta != null && Number.isFinite(Number(row.tta))) return Number(row.tta);
  if (row.tta_s != null && Number.isFinite(Number(row.tta_s))) return Number(row.tta_s);
  return null;
}

function pastIndexByTime(list, t) {
  if (!list || !list.length || t == null) return -1;
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t + 1e-6) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Normalize outcome and summary fields from either a report JSON or episode meta JSON. */
export function normalizeOutcome(report, fallbackOutcome = null, timeline = null) {
  const raw = report?.unity_outcome ?? fallbackOutcome ?? null;
  const hasCollision = typeof raw?.has_collision === 'boolean' ? raw.has_collision : null;
  const rawCollisionT = raw?.collision_t;
  const collisionT = hasCollision === true && rawCollisionT != null && Number(rawCollisionT) >= 0
    ? Number(rawCollisionT)
    : null;
  const rows = timeline?.rows || [];
  const lastRowT = rows.length ? Number(rows[rows.length - 1].t) : null;
  const durationCandidate = report?.entry?.duration_s
    ?? report?.duration_s
    ?? report?.predictor?.sensor_end_t
    ?? lastRowT;
  const durationS = durationCandidate != null && Number.isFinite(Number(durationCandidate))
    ? Number(durationCandidate)
    : null;
  const gapCandidate = report?.meta?.min_gap_m
    ?? report?.entry?.min_gap_m
    ?? report?.min_gap_m
    ?? null;
  const minGapM = gapCandidate != null && Number.isFinite(Number(gapCandidate))
    ? Number(gapCandidate)
    : null;
  return {
    hasCollision,
    collisionT,
    endReason: raw?.end_reason ?? null,
    durationS,
    minGapM,
  };
}

function formatOutcomeText(norm) {
  if (norm.hasCollision === true) {
    return norm.collisionT != null ? `va chạm lúc ${fmtTime(norm.collisionT)} s` : 'va chạm';
  }
  if (norm.hasCollision === false) {
    return norm.durationS != null
      ? `không va chạm (chạy hết ${fmtTime(norm.durationS)} s)`
      : 'không va chạm';
  }
  return 'chưa có kết quả Unity';
}

function formatOutcomeTitle(norm) {
  if (norm.hasCollision === true) {
    return norm.collisionT != null ? `Va chạm lúc ${fmtTime(norm.collisionT)} s` : 'Va chạm';
  }
  if (norm.hasCollision === false) {
    return norm.durationS != null
      ? `Không va chạm (chạy hết ${fmtTime(norm.durationS)} s)`
      : 'Không va chạm';
  }
  return 'Chưa có kết quả Unity';
}

/** Compute the 4 story strip entries for a single column (base or live). */
export function computeColumnStory({
  timeline,
  report = null,
  side = 'live',
  fallbackOutcome = null,
  scene = null,
  actorTypeById = null,
}) {
  const rows = Array.isArray(timeline?.rows) ? timeline.rows : [];
  const norm = normalizeOutcome(report, fallbackOutcome, timeline);

  // 2. Predict: first row where alert is true
  const alertIdx = rows.findIndex((r) => r && r.alert === true);
  const alertRow = alertIdx >= 0 ? rows[alertIdx] : null;
  const predict = alertRow
    ? (() => {
        const p = rowP(alertRow);
        const tta = rowTta(alertRow);
        const ttaStr = fmtTta(tta);
        const text = `t=${fmtTime(alertRow.t)} s · P=${fmtProb(p, 2)}${ttaStr != null ? ` · TTA ${ttaStr} s` : ''}`;
        return {
          t: Number(alertRow.t),
          idx: alertRow.idx ?? alertIdx,
          p,
          tta,
          actorId: alertRow.actor_id ?? null,
          text,
        };
      })()
    : { t: null, idx: null, p: null, tta: null, actorId: null, text: 'chưa báo động' };

  // 3. Decide: base is always no-intervention; live is first non-passthrough row
  const intIdx = rows.findIndex((r) => r && r.action && r.action !== 'passthrough');
  const intRow = intIdx >= 0 ? rows[intIdx] : null;
  const decide = side === 'base'
    ? { t: null, idx: null, action: 'passthrough', actionVi: actionLabelVi('passthrough'), cmd: null, text: 'không can thiệp' }
    : intRow
      ? (() => {
          const label = actionLabelVi(intRow.action);
          const cmdTxt = fmtCmd(intRow.cmd);
          const text = `t=${fmtTime(intRow.t)} s · ${label}${cmdTxt ? ` ${cmdTxt}` : ''}`;
          return {
            t: Number(intRow.t),
            idx: intRow.idx ?? intIdx,
            action: intRow.action,
            actionVi: label,
            cmd: intRow.cmd ?? null,
            text,
          };
        })()
      : { t: null, idx: null, action: 'passthrough', actionVi: actionLabelVi('passthrough'), cmd: null, text: 'không can thiệp' };

  // 1. Detect: first time the conflict actor appears in visible set / timeline rows
  const conflictActorId = report?.meta?.collided_actor_id
    ?? alertRow?.actor_id
    ?? intRow?.actor_id
    ?? null;

  let detectT = null;
  let detectIdx = null;
  let detectActorId = conflictActorId;
  let detectCls = null;

  if (scene?.frames?.length && conflictActorId != null) {
    const fIdx = scene.frames.findIndex((f) => (f.seen || []).some((a) => a.id === conflictActorId));
    if (fIdx >= 0) {
      const fr = scene.frames[fIdx];
      const actor = (fr.seen || []).find((a) => a.id === conflictActorId);
      detectT = Number(fr.t);
      detectIdx = fIdx;
      detectCls = actor?.cls ?? null;
    }
  }

  if (detectT == null && rows.length) {
    let detRowIdx = -1;
    if (conflictActorId != null) {
      detRowIdx = rows.findIndex((r) => r && r.actor_id === conflictActorId);
    }
    if (detRowIdx < 0) {
      detRowIdx = rows.findIndex((r) => r && (r.actor_id != null || hasNonEmptyObject(r.p_by_model) || rowTta(r) != null));
    }
    if (detRowIdx >= 0) {
      const dr = rows[detRowIdx];
      detectT = Number(dr.t);
      detectIdx = dr.idx ?? detRowIdx;
      if (detectActorId == null && dr.actor_id != null) detectActorId = dr.actor_id;
    }
  }

  if (!detectCls && detectActorId != null) {
    if (report?.meta?.collided_type && (report?.meta?.collided_actor_id == null || report.meta.collided_actor_id === detectActorId)) {
      detectCls = report.meta.collided_type;
    } else if (actorTypeById && actorTypeById[detectActorId]) {
      detectCls = actorTypeById[detectActorId];
    }
  }

  const detect = detectT != null
    ? {
        t: detectT,
        idx: detectIdx,
        actorId: detectActorId,
        actorType: detectCls,
        text: detectActorId != null
          ? `t=${fmtTime(detectT)} s · ${actorClassVi(detectCls)} #${detectActorId}`
          : `t=${fmtTime(detectT)} s`,
      }
    : { t: null, idx: null, actorId: detectActorId, actorType: detectCls, text: 'chưa phát hiện' };

  // 4. Result: from Unity outcome in report JSON
  const resultT = norm.hasCollision === true ? norm.collisionT : norm.durationS;
  const resultIdx = rows.length
    ? (norm.collisionT != null ? Math.max(0, pastIndexByTime(rows, norm.collisionT)) : rows.length - 1)
    : null;
  const result = {
    t: resultT,
    idx: resultIdx,
    hasCollision: norm.hasCollision,
    collisionT: norm.collisionT,
    durationS: norm.durationS,
    minGapM: norm.minGapM,
    endReason: norm.endReason,
    text: formatOutcomeText(norm),
  };

  return { detect, predict, decide, result };
}

/** Compute the 4-step story strip values for both base and live columns. */
export function computePairStory({
  baseTimeline,
  baseReport = null,
  liveTimeline,
  liveReport = null,
  pairInfo = null,
  baseScene = null,
  liveScene = null,
}) {
  const actorTypeById = {};
  if (baseReport?.meta?.collided_actor_id != null && baseReport?.meta?.collided_type) {
    actorTypeById[baseReport.meta.collided_actor_id] = baseReport.meta.collided_type;
  }
  if (liveReport?.meta?.collided_actor_id != null && liveReport?.meta?.collided_type) {
    actorTypeById[liveReport.meta.collided_actor_id] = liveReport.meta.collided_type;
  }
  return {
    base: computeColumnStory({
      timeline: baseTimeline,
      report: baseReport,
      side: 'base',
      fallbackOutcome: pairInfo?.baseline ?? null,
      scene: baseScene,
      actorTypeById,
    }),
    live: computeColumnStory({
      timeline: liveTimeline,
      report: liveReport,
      side: 'live',
      fallbackOutcome: pairInfo?.live ?? null,
      scene: liveScene,
      actorTypeById,
    }),
  };
}

/** Build the 2 outcome rows (Gốc / Vòng kín) for the right panel immediately from report/meta JSON. */
export function buildOutcomeRows({ baseReport = null, liveReport = null, pairInfo = null, baseTimeline = null, liveTimeline = null }) {
  const makeRow = (key, label, report, fallbackOutcome, timeline) => {
    const norm = normalizeOutcome(report, fallbackOutcome, timeline);
    return {
      key,
      label,
      hasCollision: norm.hasCollision,
      collisionT: norm.collisionT,
      durationS: norm.durationS,
      minGapM: norm.minGapM,
      endReason: norm.endReason,
      outcomeText: formatOutcomeTitle(norm),
      minGapText: norm.minGapM != null ? fmtGap(norm.minGapM) : null,
    };
  };
  return [
    makeRow('base', 'Gốc', baseReport, pairInfo?.baseline ?? null, baseTimeline),
    makeRow('live', 'Vòng kín', liveReport, pairInfo?.live ?? null, liveTimeline),
  ];
}

/** Extract two-curve P(collision) chart data, VAL threshold, and first live intervention time. */
export function buildPairChartData({ baseTimeline, liveTimeline }) {
  const baseRows = Array.isArray(baseTimeline?.rows) ? baseTimeline.rows : [];
  const liveRows = Array.isArray(liveTimeline?.rows) ? liveTimeline.rows : [];
  const toPoints = (rows) => rows
    .map((r) => ({ t: Number(r.t), p: rowP(r), threshold: r.threshold != null ? Number(r.threshold) : null, source: r.source || null }))
    .filter((pt) => Number.isFinite(pt.t) && pt.p != null);

  const basePoints = toPoints(baseRows);
  const livePoints = toPoints(liveRows);
  const intRow = liveRows.find((r) => r && r.action && r.action !== 'passthrough') || null;
  const interveneT = intRow ? Number(intRow.t) : null;
  const thresholdSource = livePoints.length >= basePoints.length ? livePoints : basePoints;
  const thresholdPoints = thresholdSource
    .filter((pt) => pt.threshold != null)
    .map((pt) => ({ t: pt.t, threshold: pt.threshold }));
  const sourcePoints = (livePoints.length ? livePoints : basePoints).map((pt) => ({ t: pt.t, source: pt.source }));

  return {
    basePoints,
    livePoints,
    thresholdPoints,
    sourcePoints,
    interveneT,
    interveneActionVi: intRow ? actionLabelVi(intRow.action) : null,
  };
}

/** Wrap Timeline.draw once so paired mode draws two curves + intervention tick without editing timeline.js. */
export function attachPairChart(tl) {
  if (!tl || tl._pvAttached) return;
  const origDraw = tl.draw.bind(tl);
  tl._pvAttached = true;
  tl._pvOrigDraw = origDraw;
  tl._pairChart = null;
  tl.draw = () => {
    if (tl._pairChart) {
      drawPairChart(tl, tl._pairChart);
    } else {
      origDraw();
    }
  };
}

/** Clear paired view state when switching back to a single-episode replay. */
export function resetPairView(tl) {
  if (tl) {
    tl._pairChart = null;
    if (tl.chipsEl) {
      tl.chipsEl.classList.remove('pv-chips');
      tl.chipsEl.innerHTML = '';
    }
  }
  if (typeof document !== 'undefined') {
    document.querySelectorAll('#story .sd').forEach((el) => el.classList.remove('pv-sd'));
  }
}

function drawCurve(ctx, points, xAtT, yAtP, maxT, strokeStyle, lineWidth, alpha) {
  if (!points.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let started = false;
  for (const pt of points) {
    if (maxT != null && pt.t > maxT + 1e-6) break;
    const x = xAtT(pt.t);
    const y = yAtP(pt.p);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  if (started) ctx.stroke();
  ctx.restore();
}

function drawThreshold(ctx, points, xAtT, yAtP, maxT, alpha) {
  if (!points.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = CHART_COLORS.red;
  ctx.lineWidth = 1;
  ctx.beginPath();
  let started = false;
  for (const pt of points) {
    if (maxT != null && pt.t > maxT + 1e-6) break;
    const x = xAtT(pt.t);
    const y = Math.round(yAtP(pt.threshold)) + 0.5;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  if (started) ctx.stroke();
  ctx.restore();
}

function drawPairChart(tl, data) {
  const cv = tl.cv;
  const ctx = tl.ctx;
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const r = cv.getBoundingClientRect();
  if (!r.width || !r.height) return;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
    cv.width = Math.round(r.width * dpr);
    cv.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);

  const g = tl._geom();
  const times = tl.times || [];
  const n = times.length;
  ctx.font = '12px Consolas, "Cascadia Mono", monospace';
  ctx.textBaseline = 'middle';
  if (!n) {
    ctx.fillStyle = CHART_COLORS.ink2;
    ctx.fillText('Chưa có bản ghi.', g.x0, g.strip.y + g.strip.h / 2);
    return;
  }

  const cur = Math.max(0, Math.min(n - 1, tl.idx));
  const t0 = times[0];
  const t1 = times[n - 1];
  const curT = times[cur];
  const span = Math.max(0.1, t1 - t0);
  const xAtT = (t) => g.x0 + ((t - t0) / span) * (g.x1 - g.x0);
  const yAtP = (p) => {
    const clamped = Math.min(P_HI, Math.max(P_LO, p));
    const v = (logit(clamped) - logit(P_LO)) / (logit(P_HI) - logit(P_LO));
    return g.strip.y + g.strip.h * (1 - v);
  };

  // Strip frame and logit gridlines
  ctx.fillStyle = CHART_COLORS.paper3;
  ctx.fillRect(g.x0, g.strip.y, g.x1 - g.x0, g.strip.h);
  ctx.strokeStyle = CHART_COLORS.rule2;
  ctx.lineWidth = 1;
  ctx.fillStyle = CHART_COLORS.ink2;
  ctx.textAlign = 'left';
  let lastY = -1e9;
  for (const p of [...TICKS_P].reverse()) {
    const y = Math.round(yAtP(p)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(g.x0, y);
    ctx.lineTo(g.x1, y);
    ctx.stroke();
    if (y - lastY >= 11) {
      ctx.fillText(String(p), g.x1 + 4, y);
      lastY = y;
    }
  }

  if (tl.compact) {
    ctx.textAlign = 'left';
    ctx.font = '600 12px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = CHART_COLORS.ink;
    ctx.fillText('P(va chạm), thang logit', g.x0 + 4, g.strip.y + 9);
  } else {
    ctx.textAlign = 'right';
    ctx.font = '600 12.5px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = CHART_COLORS.ink;
    ctx.fillText('P(va chạm)', g.x0 - 8, g.strip.y + 8);
    ctx.fillStyle = CHART_COLORS.ink2;
    ctx.font = '11px "Segoe UI", Arial, sans-serif';
    ctx.fillText('thang logit', g.x0 - 8, g.strip.y + 22);
  }

  if (!tl.hideP) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.x0, g.strip.y, g.x1 - g.x0, g.strip.h);
    ctx.clip();

    // Threshold line (VAL): faint across full span, crisp up to playhead
    drawThreshold(ctx, data.thresholdPoints, xAtT, yAtP, t1, 0.45);
    drawThreshold(ctx, data.thresholdPoints, xAtT, yAtP, curT, 1.0);
    const thFirst = data.thresholdPoints[0]?.threshold;
    if (thFirst != null) {
      ctx.font = '11px Consolas, "Cascadia Mono", monospace';
      ctx.fillStyle = CHART_COLORS.red;
      ctx.textAlign = 'left';
      ctx.fillText('ngưỡng VAL', g.x0 + 4, Math.max(g.strip.y + 8, yAtP(thFirst) - 7));
    }

    // Two curves: base (grey) and live (dark). Full span preview + crisp past up to playhead.
    drawCurve(ctx, data.basePoints, xAtT, yAtP, t1, CHART_COLORS.baseCurve, 1.75, 0.45);
    drawCurve(ctx, data.livePoints, xAtT, yAtP, t1, CHART_COLORS.liveCurve, 2.0, 0.42);
    drawCurve(ctx, data.basePoints, xAtT, yAtP, curT, CHART_COLORS.baseCurve, 1.75, 1.0);
    drawCurve(ctx, data.livePoints, xAtT, yAtP, curT, CHART_COLORS.liveCurve, 2.2, 1.0);

    // Vertical intervention tick for live brain
    if (data.interveneT != null && data.interveneT >= t0 - 1e-6 && data.interveneT <= t1 + 1e-6) {
      const ix = Math.round(xAtT(data.interveneT)) + 0.5;
      ctx.save();
      ctx.strokeStyle = CHART_COLORS.amber;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(ix, g.strip.y);
      ctx.lineTo(ix, g.strip.y + g.strip.h);
      ctx.stroke();
      ctx.setLineDash([]);

      const label = 'can thiệp';
      ctx.font = '600 11px "Segoe UI", Arial, sans-serif';
      const tw = ctx.measureText(label).width;
      const onLeft = ix + tw + 8 > g.x1;
      const lx = onLeft ? ix - tw - 5 : ix + 4;
      const ly = g.strip.y + 9;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      ctx.fillRect(lx - 2, ly - 7, tw + 4, 14);
      ctx.fillStyle = CHART_COLORS.amber;
      ctx.textAlign = 'left';
      ctx.fillText(label, lx, ly);
      ctx.restore();
    }
    ctx.restore();

    // Model source band under the strip (M2 solid ink, M1 fallback hatched)
    const sp = data.sourcePoints;
    for (let i = 0; i < sp.length - 1; i++) {
      if (sp[i].t > curT + 1e-6) break;
      const xa = xAtT(sp[i].t);
      const xb = xAtT(Math.min(sp[i + 1].t, curT));
      if (xb <= xa) continue;
      if (sp[i].source === 'M1') {
        ctx.fillStyle = CHART_COLORS.paper3;
        ctx.fillRect(xa, g.band.y, xb - xa, g.band.h);
        ctx.strokeStyle = CHART_COLORS.ink2;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = Math.floor(xa); x < xb; x += 4) {
          ctx.moveTo(x, g.band.y + g.band.h);
          ctx.lineTo(x + g.band.h, g.band.y);
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = CHART_COLORS.ink;
        ctx.fillRect(xa, g.band.y, xb - xa + 0.5, g.band.h);
      }
    }
    if (!tl.compact) {
      ctx.textAlign = 'right';
      ctx.fillStyle = CHART_COLORS.ink2;
      ctx.font = '11px "Segoe UI", Arial, sans-serif';
      ctx.fillText('mô hình', g.x0 - 6, g.band.y + 2);
    }
  } else {
    ctx.font = '12px Consolas, "Cascadia Mono", monospace';
    ctx.fillStyle = CHART_COLORS.ink2;
    ctx.textAlign = 'left';
    ctx.fillText('P(t) bị che trong chế độ đoán trước', g.x0 + 8, g.strip.y + g.strip.h / 2);
  }

  // Scrub track and seconds ticks
  const ty = g.track.y;
  ctx.font = '12px Consolas, "Cascadia Mono", monospace';
  ctx.strokeStyle = CHART_COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(g.x0, ty + 0.5);
  ctx.lineTo(g.x1, ty + 0.5);
  ctx.stroke();

  ctx.strokeStyle = CHART_COLORS.ink;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(g.x0, ty + 0.5);
  ctx.lineTo(tl._x(cur, g), ty + 0.5);
  ctx.stroke();

  ctx.fillStyle = CHART_COLORS.ink2;
  ctx.textAlign = 'center';
  ctx.lineWidth = 1;
  ctx.strokeStyle = CHART_COLORS.ink2;
  const pxPerS = (g.x1 - g.x0) / span;
  const step = pxPerS > 60 ? 1 : pxPerS > 25 ? 2 : 5;
  const first = Math.ceil(t0 / step) * step;
  for (let s = first; s <= t1 + 1e-6; s += step) {
    const x = xAtT(s);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, ty + 3);
    ctx.lineTo(Math.round(x) + 0.5, ty + 8);
    ctx.stroke();
    ctx.fillText(`T+${s}`, x, ty + 16);
  }

  // Intervention stem on scrub track
  if (!tl.hideP && data.interveneT != null && data.interveneT >= t0 - 1e-6 && data.interveneT <= t1 + 1e-6) {
    const ix = Math.round(xAtT(data.interveneT)) + 0.5;
    ctx.strokeStyle = CHART_COLORS.amber;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ix, ty - 6);
    ctx.lineTo(ix, ty + 6);
    ctx.stroke();
  }

  // Playhead
  const px = Math.round(tl._x(cur, g)) + 0.5;
  ctx.strokeStyle = CHART_COLORS.blue;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px, g.strip.y);
  ctx.lineTo(px, ty + 8);
  ctx.stroke();
  ctx.fillStyle = CHART_COLORS.blue;
  ctx.fillRect(px - 4, ty - 5, 8, 10);

  // Hover readout showing both base and live P values
  if (tl.hover != null && !tl.hideP) {
    const hi = Math.max(0, Math.min(n - 1, tl.hover));
    const ht = times[hi];
    const x = tl._x(hi, g);
    ctx.strokeStyle = CHART_COLORS.rule;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, g.strip.y);
    ctx.lineTo(Math.round(x) + 0.5, g.strip.y + g.strip.h);
    ctx.stroke();
    ctx.setLineDash([]);

    const bi = pastIndexByTime(data.basePoints, ht);
    const li = pastIndexByTime(data.livePoints, ht);
    const bp = bi >= 0 && Math.abs(data.basePoints[bi].t - ht) <= 0.15 ? fmtProb(data.basePoints[bi].p, 3) : '—';
    const lp = li >= 0 && Math.abs(data.livePoints[li].t - ht) <= 0.15 ? fmtProb(data.livePoints[li].p, 3) : '—';
    const txt = `t=${fmtTime(ht)} s  Gốc P=${bp}  Vòng kín P=${lp}`;
    ctx.font = '11.5px Consolas, "Cascadia Mono", monospace';
    const rightSide = x > (g.x0 + g.x1) / 2;
    ctx.textAlign = rightSide ? 'right' : 'left';
    const tx = x + (rightSide ? -6 : 6);
    const tw = ctx.measureText(txt).width;
    ctx.fillStyle = CHART_COLORS.paper3;
    ctx.fillRect(rightSide ? tx - tw - 3 : tx - 3, g.strip.y + 2, tw + 6, 16);
    ctx.fillStyle = CHART_COLORS.ink;
    ctx.fillText(txt, tx, g.strip.y + 10);
  }
}

function renderLegend(chipsEl, chartData, hide) {
  if (!chipsEl) return;
  chipsEl.classList.add('pv-chips');
  if (hide) {
    chipsEl.innerHTML = '';
    return;
  }
  const intItem = chartData.interveneT != null
    ? `<span class="pv-leg-item"><span class="pv-swatch pv-swatch-int"></span>Can thiệp (<span class="pv-num">t=${esc(fmtTime(chartData.interveneT))} s</span>)</span>`
    : '';
  chipsEl.innerHTML = `<div class="pv-legend" aria-label="Chú giải biểu đồ xác suất va chạm">`
    + `<span class="pv-leg-item"><span class="pv-swatch pv-swatch-base"></span>Gốc</span>`
    + `<span class="pv-leg-item"><span class="pv-swatch pv-swatch-live"></span>Vòng kín</span>`
    + `<span class="pv-leg-item"><span class="pv-swatch pv-swatch-th"></span>Ngưỡng VAL</span>`
    + intItem
    + `</div>`;
}

function renderStoryStrip(story, curT, times, hide, onSeek) {
  const keys = ['detect', 'predict', 'decide', 'result'];
  const stageTime = (k) => {
    const lt = story.live[k]?.t;
    const bt = story.base[k]?.t;
    if (k === 'decide') return lt;
    if (k === 'result') return bt ?? lt;
    if (lt != null && bt != null) return Math.min(lt, bt);
    return lt ?? bt ?? null;
  };
  const reached = keys.filter((k) => {
    const st = stageTime(k);
    return st != null && curT != null && curT >= st - 1e-6;
  });
  const currentStage = reached.length ? reached[reached.length - 1] : null;

  document.querySelectorAll('#story li').forEach((li) => {
    const k = li.dataset.stg;
    if (!keys.includes(k)) return;
    const sd = li.querySelector('.sd');
    const btn = li.querySelector('button');
    const targetT = stageTime(k);
    const isOn = !hide && targetT != null && curT != null && curT >= targetT - 1e-6;
    li.className = `${isOn ? 'on' : ''} ${!hide && k === currentStage ? 'cur' : ''}`.trim();

    if (sd) {
      sd.classList.add('pv-sd');
      if (hide) {
        sd.textContent = 'che';
      } else {
        sd.innerHTML = `<span class="pv-story-row"><span class="pv-tag pv-tag-base">Gốc</span><span class="pv-val">${htmlWithMonoNums(story.base[k].text)}</span></span>`
          + `<span class="pv-story-row"><span class="pv-tag pv-tag-live">Vòng kín</span><span class="pv-val">${htmlWithMonoNums(story.live[k].text)}</span></span>`;
      }
    }

    if (btn) {
      const targetIdx = !hide && targetT != null && times.length
        ? Math.max(0, pastIndexByTime(times.map((t) => ({ t })), targetT))
        : null;
      btn.disabled = targetIdx == null;
      btn.onclick = targetIdx == null ? null : () => onSeek(targetIdx);
    }
  });
}

function renderOutcomePanel(rows, hide) {
  const box = document.querySelector('#respBox');
  if (!box) return;
  if (hide) {
    box.innerHTML = '<h2 class="sub">Kết quả đối chiếu Unity</h2><p class="small muted">Che trong chế độ đoán trước.</p>';
    return;
  }
  const items = rows.map((row) => {
    const cls = row.hasCollision === true ? 'pv-out-bad' : row.hasCollision === false ? 'pv-out-ok' : '';
    const gapHtml = row.minGapText
      ? `<span class="pv-out-meta">Khoảng cách nhỏ nhất: <b class="pv-num">${esc(row.minGapText)}</b></span>`
      : '';
    return `<div class="pv-out-row ${cls}">`
      + `<div class="pv-out-head"><span class="pv-out-label">${esc(row.label)}</span></div>`
      + `<div class="pv-out-status">${htmlWithMonoNums(row.outcomeText)}</div>`
      + gapHtml
      + `</div>`;
  }).join('');
  box.innerHTML = `<h2 class="sub">Kết quả đối chiếu Unity</h2><div class="pv-out-list">${items}</div>`;
}

/** Main entry called from app.js renderPair() to render all 4 paired-mode components. */
export function renderPairView({ pair, entry, idx, times, hide, tl, onSeek }) {
  if (!pair) return;
  const baseTimeline = pair.baseFullTl || pair.base?.timeline;
  const liveTimeline = pair.liveFullTl || pair.live?.timeline;
  const baseReport = pair.baseReport || entry || null;
  const liveReport = pair.liveReport || pair.liveEntry || null;
  const curT = times && times.length ? times[Math.max(0, Math.min(times.length - 1, idx))] : null;

  // 3. Vietnamese action label on right-column frame overlay chip
  const telB = document.querySelector('#telemetryB');
  if (telB && pair.live?.scene?.frames?.length && curT != null) {
    const fj = pastIndexByTime(pair.live.scene.frames, curT);
    const fr = fj >= 0 ? pair.live.scene.frames[fj] : null;
    const liveRows = liveTimeline?.rows || [];
    const rj = pastIndexByTime(liveRows, curT);
    const row = rj >= 0 ? liveRows[rj] : pair.live.timeline?.rows?.[fj];
    if (fr) {
      const pTxt = hide ? '—' : fmtProb(rowP(row), 3);
      const actTxt = hide ? '—' : actionLabelVi(row?.action);
      telB.textContent = `t=${fr.t.toFixed(1)} s · Rủi ro P=${pTxt} · ${actTxt}`;
    }
  }

  // 1. 4-step story strip for both columns
  const story = computePairStory({
    baseTimeline,
    baseReport,
    liveTimeline,
    liveReport,
    pairInfo: pair.info,
    baseScene: pair.base?.scene || null,
    liveScene: pair.live?.scene || null,
  });
  renderStoryStrip(story, curT, times || [], hide, onSeek);

  // 2. Immediate Unity outcome panel (Gốc / Vòng kín)
  const outcomeRows = buildOutcomeRows({
    baseReport,
    liveReport,
    pairInfo: pair.info,
    baseTimeline,
    liveTimeline,
  });
  renderOutcomePanel(outcomeRows, hide);

  // 4. Two-curve P(va chạm) chart + intervention tick + compact legend
  const chartData = buildPairChartData({ baseTimeline, liveTimeline });
  if (tl) {
    attachPairChart(tl);
    tl._pairChart = chartData;
    renderLegend(tl.chipsEl, chartData, hide);
    tl.draw();
  }
}
