// T-167: Pure data helpers for shortcut drawers (P, C, E, Shift+arrows, Q) in v7.4 pair mode.
// Zero DOM dependencies so this module can be imported by app.js and tested directly in Node.

const G_MPS2 = 9.81;
const EGO_HALF_W_M = 0.95;
const EGO_HALF_L_M = 2.25;

// Vietnamese display labels aligned with xu_ly.js ACTION_ENUM_LABELS, extended for v7.4/v7.5 brain rows.
export const ACTION_ENUM_LABELS = {
  keep_watch: 'Theo dõi',
  proceed: 'Đi tiếp',
  passthrough: 'Giữ nguyên',
  keep: 'Giữ nguyên',
  cruise: 'Giữ hành trình',
  hold: 'Giữ phanh',
  go: 'Đi tiếp',
  brake: 'Phanh',
  brake_soft: 'Phanh nhẹ',
  brake_light: 'Phanh nhẹ',
  slow_down: 'Giảm tốc',
  slow: 'Giảm tốc',
  brake_medium: 'Phanh vừa',
  brake_mid: 'Phanh vừa',
  brake_moderate: 'Phanh vừa',
  brake_hard: 'Phanh mạnh',
  brake_full: 'Phanh mạnh',
  full_brake: 'Phanh mạnh',
  emergency_brake: 'Phanh gấp',
  avoid: 'Tránh va chạm',
  mitigate: 'Giảm thiệt hại',
  mitigate_unavoidable: 'Giảm thiệt hại tối đa',
  yield: 'Nhường đường',
  stop: 'Dừng',
  none: 'Không can thiệp',
  off: 'Không can thiệp',
  // v7.4 / v7.5 closed-loop brain states
  pass: 'Đi qua',
  emergency: 'Phanh khẩn cấp',
  release: 'Nhả phanh',
  resume: 'Đi tiếp',
  tier1: 'Cảnh báo mức 1 (rà phanh)',
  tier2: 'Cảnh báo mức 2 (giảm tốc)',
  tier3: 'Cảnh báo mức 3 (phanh gấp)',
  swerve_left: 'Đánh lái trái',
  swerve_right: 'Đánh lái phải',
  keep_low_risk: 'Giữ nguyên (rủi ro thấp)',
  keep_no_better_option: 'Giữ nguyên (chưa có phương án tốt hơn)',
};

// Canonical Vietnamese labels for brain options over time.
export const OPTION_LABELS_VI = {
  pass: 'Đi qua',
  yield: 'Nhường đường',
  stop: 'Dừng hẳn',
  emergency: 'Phanh khẩn cấp',
  resume: 'Đi tiếp',
  tier1: 'Mức 1 (rà phanh)',
  tier2: 'Mức 2 (giảm tốc)',
  hold: 'Giữ phanh',
  release: 'Nhả phanh',
};

// Vietnamese descriptions for v7.4 / v7.5 hold_reason values.
export const HOLD_REASON_LABELS_VI = {
  acting: 'Đang thực thi can thiệp',
  tier1: 'Cảnh báo mức 1 — rà phanh sớm',
  tier2: 'Cảnh báo mức 2 — giảm tốc chủ động',
  tier3: 'Cảnh báo mức 3 — phanh khẩn cấp',
  min_hold: 'Giữ phanh tối thiểu để xe ổn định',
  actor_in_path: 'Còn vật cản trong hành lang chạy',
  actor_closing: 'Vật cản vẫn đang tiến gần',
  released: 'Đã an toàn — nhả phanh dần',
  clear: 'Đường thông thoáng',
  stopped: 'Xe đã dừng hẳn',
  wait_clear: 'Chờ vật cản đi qua hết',
};

export function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function normKey(v) {
  return v == null ? '' : String(v).trim().toLowerCase();
}

export function labelActionVi(action, cmd = null) {
  const k = normKey(action);
  if (!k) return '—';
  if (k === 'hold' && cmd && isFiniteNum(cmd.brake) && cmd.brake <= 0.001) {
    return 'Giữ nguyên';
  }
  if (Object.prototype.hasOwnProperty.call(ACTION_ENUM_LABELS, k)) {
    return ACTION_ENUM_LABELS[k];
  }
  if (k.includes('_and_')) {
    return k.split('_and_').map((part) => ACTION_ENUM_LABELS[part] || part).join(' và ');
  }
  return String(action);
}

export function labelOptionVi(option) {
  const k = normKey(option);
  if (!k) return '—';
  if (Object.prototype.hasOwnProperty.call(OPTION_LABELS_VI, k)) {
    return OPTION_LABELS_VI[k];
  }
  if (Object.prototype.hasOwnProperty.call(ACTION_ENUM_LABELS, k)) {
    return ACTION_ENUM_LABELS[k];
  }
  return String(option);
}

export function labelHoldReasonVi(reason) {
  const k = normKey(reason);
  if (!k) return '—';
  if (Object.prototype.hasOwnProperty.call(HOLD_REASON_LABELS_VI, k)) {
    return HOLD_REASON_LABELS_VI[k];
  }
  return String(reason).replace(/_/g, ' ');
}

export function optionSeverity(option) {
  const k = normKey(option);
  if (k === 'emergency' || k === 'stop' || k === 'tier3') return 'bad';
  if (k === 'yield' || k === 'tier2' || k === 'tier1' || k === 'hold') return 'warn';
  if (k === 'resume' || k === 'release') return 'ok';
  return 'idle';
}

// Infer canonical option (pass / tier1 / yield / stop / emergency / hold / release / resume) from a brain row.
export function inferRowOption(row) {
  if (!row || typeof row !== 'object') return 'pass';
  const opt = normKey(row.option);
  if (opt) return opt;
  const act = normKey(row.action || row.plan_action);
  const tier = isFiniteNum(row.tier) ? row.tier : 0;
  const emergency = Boolean(row.cmd && row.cmd.emergency_stop);
  if (act === 'resume') return 'resume';
  if (act === 'release') return 'release';
  if (act === 'hold') return 'hold';
  if (act === 'stop') return 'stop';
  if (act === 'emergency' || act === 'emergency_brake' || act === 'brake_hard' || act === 'full_brake' || emergency || tier >= 3) {
    return 'emergency';
  }
  if (act === 'yield' || act === 'tier2' || act === 'brake_moderate' || act === 'brake_medium' || act === 'slow_down' || act === 'slow' || tier === 2) {
    return 'yield';
  }
  if (act === 'tier1' || act === 'brake_light' || act === 'brake_soft' || tier === 1) {
    return 'tier1';
  }
  if (act === 'passthrough' || act === 'proceed' || act === 'keep' || act === 'keep_watch' || act === 'cruise' || act === 'none' || act === 'off' || !act) {
    return 'pass';
  }
  return act;
}

export function findNearestByTime(list, t, getT = (x) => (typeof x === 'number' ? x : x?.t)) {
  if (!Array.isArray(list) || !list.length) return -1;
  if (!isFiniteNum(t)) return 0;
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const ti = getT(list[i]);
    if (!isFiniteNum(ti)) continue;
    const d = Math.abs(ti - t);
    if (d < bestDiff) {
      bestDiff = d;
      best = i;
    }
  }
  return best;
}

export function pastIndexByTime(list, t, getT = (x) => (typeof x === 'number' ? x : x?.t)) {
  if (!Array.isArray(list) || !list.length) return -1;
  if (!isFiniteNum(t)) return 0;
  let found = -1;
  for (let i = 0; i < list.length; i += 1) {
    const ti = getT(list[i]);
    if (!isFiniteNum(ti)) continue;
    if (ti <= t + 1e-6) found = i;
    else break;
  }
  return found;
}

// Merge streaming timeline rows with full /timeline rows without dropping brain fields.
export function mergePairRows(streamRows, fullRows) {
  const s = Array.isArray(streamRows) ? streamRows : [];
  const f = Array.isArray(fullRows) ? fullRows : [];
  const n = Math.max(s.length, f.length);
  if (!n) return [];
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const sr = s[i] || null;
    const fr = f[i] || null;
    if (!sr) { out[i] = fr; continue; }
    if (!fr) { out[i] = sr; continue; }
    const merged = { ...sr };
    for (const [k, v] of Object.entries(fr)) {
      if (v !== null && v !== undefined) merged[k] = v;
    }
    if (sr.cmd || fr.cmd) merged.cmd = { ...(sr.cmd || {}), ...(fr.cmd || {}) };
    out[i] = merged;
  }
  return out;
}

export function extractRowP(row) {
  if (!row) return null;
  if (isFiniteNum(row.p_conflict)) return row.p_conflict;
  if (isFiniteNum(row.p)) return row.p;
  return null;
}

export function extractRowTta(row) {
  if (!row) return null;
  if (isFiniteNum(row.tta_s)) return row.tta_s;
  if (isFiniteNum(row.tta)) return row.tta;
  return null;
}

export function extractRowANeed(row) {
  if (!row) return null;
  if (isFiniteNum(row.a_need)) return row.a_need;
  if (isFiniteNum(row.a_req)) return row.a_req;
  return null;
}

export function computeConflictDistanceM(row, frame = null, phys = null, physIdx = -1) {
  if (row) {
    if (isFiniteNum(row.conflict_d_m)) return row.conflict_d_m;
    if (isFiniteNum(row.conflict_dist_m)) return row.conflict_dist_m;
    if (isFiniteNum(row.d_conflict)) return row.d_conflict;
  }
  if (phys && phys.conflict_d_m != null) {
    if (Array.isArray(phys.conflict_d_m) && physIdx >= 0 && isFiniteNum(phys.conflict_d_m[physIdx])) {
      return phys.conflict_d_m[physIdx];
    }
    if (isFiniteNum(phys.conflict_d_m)) return phys.conflict_d_m;
  }
  if (row && Array.isArray(row.conflict_point) && row.conflict_point.length >= 2) {
    const [x, z] = row.conflict_point;
    if (isFiniteNum(x) && isFiniteNum(z)) return Math.hypot(x, z);
  }
  if (row && Array.isArray(row.conflict_point_world) && row.conflict_point_world.length >= 2 && frame?.ego) {
    const [wx, wz] = row.conflict_point_world;
    if (isFiniteNum(wx) && isFiniteNum(wz) && isFiniteNum(frame.ego.x) && isFiniteNum(frame.ego.z)) {
      return Math.hypot(wx - frame.ego.x, wz - frame.ego.z);
    }
  }
  if (row && row.actor_id != null && Array.isArray(frame?.seen)) {
    const actor = frame.seen.find((a) => a.id === row.actor_id);
    if (actor && Array.isArray(actor.c) && actor.c.length >= 3 && isFiniteNum(actor.c[0]) && isFiniteNum(actor.c[2])) {
      return Math.hypot(actor.c[0], actor.c[2]);
    }
  }
  return null;
}

// Normalize a single brain row into a display-ready snapshot.
export function normalizeBrainRow(row, idx = 0, frame = null, phys = null) {
  const r = row || {};
  const t = isFiniteNum(r.t) ? r.t : (isFiniteNum(frame?.t) ? frame.t : idx * 0.1);
  const physIdx = phys?.t?.length ? findNearestByTime(phys.t, t) : -1;
  const cmd = r.cmd && typeof r.cmd === 'object' ? r.cmd : {};
  const option = inferRowOption(r);
  const action = r.action || r.plan_action || option;
  const holdReason = r.hold_reason || null;
  const decisionMode = r.decision_mode || null;
  const brake = isFiniteNum(cmd.brake)
    ? cmd.brake
    : (physIdx >= 0 && Array.isArray(phys?.brain_brake) && isFiniteNum(phys.brain_brake[physIdx]) ? phys.brain_brake[physIdx] : null);
  const throttle = isFiniteNum(cmd.throttle)
    ? cmd.throttle
    : (physIdx >= 0 && Array.isArray(phys?.thr) && isFiniteNum(phys.thr[physIdx]) ? phys.thr[physIdx] : null);
  const steer = isFiniteNum(cmd.steer) ? cmd.steer : null;
  const steerDeg = physIdx >= 0 && Array.isArray(phys?.steer_deg) && isFiniteNum(phys.steer_deg[physIdx]) ? phys.steer_deg[physIdx] : null;

  return {
    idx: isFiniteNum(r.idx) ? r.idx : idx,
    t,
    option,
    optionLabelVi: labelOptionVi(option),
    severity: optionSeverity(option),
    action,
    actionLabelVi: labelActionVi(action, cmd),
    holdReason,
    holdReasonVi: labelHoldReasonVi(holdReason),
    decisionMode,
    decisionModeVi: decisionMode ? labelActionVi(decisionMode) : '—',
    tier: isFiniteNum(r.tier) ? r.tier : 0,
    level: r.level || null,
    pConflict: extractRowP(r),
    pM2: isFiniteNum(r.p_m2) ? r.p_m2 : null,
    pGeom: isFiniteNum(r.p_geom) ? r.p_geom : null,
    ttaS: extractRowTta(r),
    aNeed: extractRowANeed(r),
    aResume: isFiniteNum(r.a_resume) ? r.a_resume : null,
    cruiseV: isFiniteNum(r.cruise_v) ? r.cruise_v : null,
    actorId: r.actor_id != null ? r.actor_id : null,
    conflictDistM: computeConflictDistanceM(r, frame, phys, physIdx),
    conflictPointWorld: Array.isArray(r.conflict_point_world) ? r.conflict_point_world : null,
    conflictPoint: Array.isArray(r.conflict_point) ? r.conflict_point : null,
    brakePct: brake != null ? Math.round(Math.max(0, Math.min(1, brake)) * 100) : null,
    throttlePct: throttle != null ? Math.round(Math.max(0, Math.min(1, throttle)) * 100) : null,
    steer,
    steerDeg,
    emergencyStop: Boolean(cmd.emergency_stop),
    cmdMode: cmd.mode || null,
    alert: Boolean(r.alert),
    source: r.source || null,
    nVisible: isFiniteNum(r.n_visible) ? r.n_visible : null,
    nActorsGt: isFiniteNum(r.n_actors_gt) ? r.n_actors_gt : null,
    nStationary: isFiniteNum(r.n_stationary) ? r.n_stationary : null,
    latencyMs: isFiniteNum(r.latency_ms) ? r.latency_ms : null,
  };
}

// Build complete decision summary for key P ("Phương án xử lý chi tiết") in pair mode.
export function buildPairDecisionSummary({ rows, frames = null, phys = null, t = 0 }) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return {
      available: false,
      tMin: 0,
      tMax: 0,
      cursor: null,
      phases: [],
      activePhaseIdx: -1,
      stats: {
        intervened: false,
        firstInterveneT: null,
        maxP: null,
        maxTier: 0,
        maxBrakePct: 0,
        maxANeed: null,
        resumed: false,
        resumeT: null,
        optionCounts: {},
      },
    };
  }

  const normalized = list.map((row, idx) => {
    const rt = isFiniteNum(row?.t) ? row.t : idx * 0.1;
    const fIdx = Array.isArray(frames) && frames.length ? Math.max(0, pastIndexByTime(frames, rt)) : -1;
    return normalizeBrainRow(row, idx, fIdx >= 0 ? frames[fIdx] : null, phys);
  });

  const phases = [];
  const optionCounts = {};
  let intervened = false;
  let firstInterveneT = null;
  let maxP = null;
  let maxTier = 0;
  let maxBrakePct = 0;
  let maxANeed = null;
  let resumed = false;
  let resumeT = null;

  for (let i = 0; i < normalized.length; i += 1) {
    const cur = normalized[i];
    optionCounts[cur.option] = (optionCounts[cur.option] || 0) + 1;
    if (cur.pConflict != null && (maxP === null || cur.pConflict > maxP)) maxP = cur.pConflict;
    if (cur.tier > maxTier) maxTier = cur.tier;
    if (cur.brakePct != null && cur.brakePct > maxBrakePct) maxBrakePct = cur.brakePct;
    if (cur.aNeed != null && (maxANeed === null || cur.aNeed > maxANeed)) maxANeed = cur.aNeed;
    if (!intervened && (cur.option !== 'pass' || cur.tier > 0 || (cur.brakePct != null && cur.brakePct > 0))) {
      intervened = true;
      firstInterveneT = cur.t;
    }
    if (!resumed && cur.option === 'resume') {
      resumed = true;
      resumeT = cur.t;
    }

    const prev = phases[phases.length - 1];
    if (prev && prev.option === cur.option) {
      prev.tEnd = cur.t;
      prev.idxEnd = i;
      prev.count += 1;
      if (cur.holdReason && !prev.holdReasons.includes(cur.holdReason)) {
        prev.holdReasons.push(cur.holdReason);
        prev.holdReasonsVi.push(cur.holdReasonVi);
      }
      if (cur.brakePct != null && cur.brakePct > prev.maxBrakePct) prev.maxBrakePct = cur.brakePct;
      if (cur.pConflict != null && (prev.maxP === null || cur.pConflict > prev.maxP)) prev.maxP = cur.pConflict;
      if (cur.aNeed != null && (prev.maxANeed === null || cur.aNeed > prev.maxANeed)) prev.maxANeed = cur.aNeed;
      if (cur.tier > prev.maxTier) prev.maxTier = cur.tier;
    } else {
      phases.push({
        option: cur.option,
        labelVi: cur.optionLabelVi,
        severity: cur.severity,
        tStart: cur.t,
        tEnd: cur.t,
        idxStart: i,
        idxEnd: i,
        count: 1,
        holdReasons: cur.holdReason ? [cur.holdReason] : [],
        holdReasonsVi: cur.holdReason ? [cur.holdReasonVi] : [],
        maxBrakePct: cur.brakePct ?? 0,
        maxP: cur.pConflict,
        maxANeed: cur.aNeed,
        maxTier: cur.tier,
      });
    }
  }

  const cursorIdx = Math.max(0, pastIndexByTime(normalized, t));
  const cursor = normalized[cursorIdx] || normalized[0];
  const activePhaseIdx = phases.findIndex((p) => cursorIdx >= p.idxStart && cursorIdx <= p.idxEnd);

  return {
    available: true,
    tMin: normalized[0].t,
    tMax: normalized[normalized.length - 1].t,
    cursor,
    cursorIdx,
    phases,
    activePhaseIdx,
    stats: {
      intervened,
      firstInterveneT,
      maxP,
      maxTier,
      maxBrakePct,
      maxANeed,
      resumed,
      resumeT,
      optionCounts,
    },
  };
}

// Integrate ego distance travelled up to upToT (meters), preferring pose (x, z) and falling back to physics speed v(t).
export function computeDistanceTravelled(frames, phys, upToT = Infinity) {
  const limit = isFiniteNum(upToT) ? upToT : Infinity;

  if (Array.isArray(frames) && frames.length >= 2) {
    let validPairs = 0;
    let dist = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const f0 = frames[i - 1];
      const f1 = frames[i];
      if (!f0?.ego || !f1?.ego || !isFiniteNum(f0.t) || !isFiniteNum(f1.t)) continue;
      if (!isFiniteNum(f0.ego.x) || !isFiniteNum(f0.ego.z) || !isFiniteNum(f1.ego.x) || !isFiniteNum(f1.ego.z)) continue;
      if (f0.t >= limit) break;
      validPairs += 1;
      const seg = Math.hypot(f1.ego.x - f0.ego.x, f1.ego.z - f0.ego.z);
      if (f1.t <= limit || f1.t <= f0.t) {
        dist += seg;
      } else {
        const frac = Math.max(0, Math.min(1, (limit - f0.t) / (f1.t - f0.t)));
        dist += seg * frac;
        break;
      }
    }
    if (validPairs > 0) return dist;
  }

  if (phys && Array.isArray(phys.t) && Array.isArray(phys.v) && phys.t.length >= 2 && phys.v.length >= 2) {
    const n = Math.min(phys.t.length, phys.v.length);
    let dist = 0;
    let validPairs = 0;
    for (let i = 1; i < n; i += 1) {
      const t0 = phys.t[i - 1];
      const t1 = phys.t[i];
      const v0 = phys.v[i - 1];
      const v1 = phys.v[i];
      if (!isFiniteNum(t0) || !isFiniteNum(t1) || !isFiniteNum(v0) || !isFiniteNum(v1) || t1 <= t0) continue;
      if (t0 >= limit) break;
      validPairs += 1;
      if (t1 <= limit) {
        dist += 0.5 * (Math.max(0, v0) + Math.max(0, v1)) * (t1 - t0);
      } else {
        const dt = limit - t0;
        const frac = dt / (t1 - t0);
        const vLim = v0 + (v1 - v0) * frac;
        dist += 0.5 * (Math.max(0, v0) + Math.max(0, vLim)) * dt;
        break;
      }
    }
    if (validPairs > 0) return dist;
  }

  return null;
}

function actorGapToEgo(actor) {
  if (!actor || !Array.isArray(actor.c) || actor.c.length < 3) return null;
  const cx = actor.c[0];
  const cz = actor.c[2];
  if (!isFiniteNum(cx) || !isFiniteNum(cz)) return null;
  const aw = Array.isArray(actor.d) && isFiniteNum(actor.d[0]) ? actor.d[0] : 1.0;
  const al = Array.isArray(actor.d) && isFiniteNum(actor.d[2]) ? actor.d[2] : 2.0;
  const dx = Math.max(0, Math.abs(cx) - (EGO_HALF_W_M + aw * 0.5));
  const dz = Math.max(0, Math.abs(cz) - (EGO_HALF_L_M + al * 0.5));
  return Math.hypot(dx, dz);
}

// Compute current-frame and running minimum edge-to-edge gap from ego to nearest seen actor.
export function computeMinGapAtOrBefore(frames, upToT = Infinity) {
  if (!Array.isArray(frames) || !frames.length) {
    return { currentGapM: null, currentActor: null, minGapM: null, minGapT: null, minGapActor: null };
  }
  const limit = isFiniteNum(upToT) ? upToT : Infinity;
  let minGapM = null;
  let minGapT = null;
  let minGapActor = null;
  let lastIdx = -1;

  for (let i = 0; i < frames.length; i += 1) {
    const fr = frames[i];
    if (!fr || (isFiniteNum(fr.t) && fr.t > limit + 1e-6)) break;
    lastIdx = i;
    for (const a of fr.seen || []) {
      const g = actorGapToEgo(a);
      if (g !== null && (minGapM === null || g < minGapM)) {
        minGapM = g;
        minGapT = fr.t ?? null;
        minGapActor = a;
      }
    }
  }

  let currentGapM = null;
  let currentActor = null;
  const curFr = lastIdx >= 0 ? frames[lastIdx] : null;
  if (curFr && Array.isArray(curFr.seen)) {
    for (const a of curFr.seen) {
      const g = actorGapToEgo(a);
      if (g !== null && (currentGapM === null || g < currentGapM)) {
        currentGapM = g;
        currentActor = a;
      }
    }
  }

  return { currentGapM, currentActor, minGapM, minGapT, minGapActor };
}

function sampleSpeedAt(frames, phys, t) {
  if (phys && Array.isArray(phys.t) && Array.isArray(phys.v) && phys.t.length) {
    const k = findNearestByTime(phys.t, t);
    if (k >= 0 && isFiniteNum(phys.v[k])) return phys.v[k];
  }
  if (Array.isArray(frames) && frames.length) {
    const k = findNearestByTime(frames, t);
    if (k >= 0 && isFiniteNum(frames[k]?.ego?.speed)) return frames[k].ego.speed;
  }
  return null;
}

function summarizeSide({ frames, rows, phys, score, t }) {
  const fList = Array.isArray(frames) ? frames : [];
  const rList = Array.isArray(rows) ? rows : [];
  const hasPhys = Boolean(phys && Array.isArray(phys.t) && phys.t.length);

  const fIdx = fList.length ? Math.max(0, pastIndexByTime(fList, t)) : -1;
  const rIdx = rList.length ? Math.max(0, pastIndexByTime(rList, t)) : -1;
  const pIdx = hasPhys ? findNearestByTime(phys.t, t) : -1;

  const curFr = fIdx >= 0 ? fList[fIdx] : null;
  const curRow = rIdx >= 0 ? rList[rIdx] : null;

  const speedMps = pIdx >= 0 && Array.isArray(phys.v) && isFiniteNum(phys.v[pIdx])
    ? phys.v[pIdx]
    : (isFiniteNum(curFr?.ego?.speed) ? curFr.ego.speed : null);
  const axMps2 = pIdx >= 0 && Array.isArray(phys.ax) && isFiniteNum(phys.ax[pIdx]) ? phys.ax[pIdx] : null;
  const decelMps2 = axMps2 != null ? -axMps2 : null;
  const muPeak = pIdx >= 0 && Array.isArray(phys.mu_peak) && isFiniteNum(phys.mu_peak[pIdx]) ? phys.mu_peak[pIdx] : null;
  const gripLimit = muPeak != null ? muPeak * G_MPS2 : 7.0;
  const stopDistM = speedMps != null
    ? (speedMps * speedMps) / (2 * (decelMps2 != null && decelMps2 >= 1.0 ? decelMps2 : gripLimit))
    : null;
  const pedalPct = pIdx >= 0 && Array.isArray(phys.pedal) && isFiniteNum(phys.pedal[pIdx])
    ? Math.round(Math.max(0, Math.min(1, phys.pedal[pIdx])) * 100)
    : null;
  const brainBrakePct = pIdx >= 0 && Array.isArray(phys.brain_brake) && isFiniteNum(phys.brain_brake[pIdx])
    ? Math.round(Math.max(0, Math.min(1, phys.brain_brake[pIdx])) * 100)
    : (isFiniteNum(curRow?.cmd?.brake) ? Math.round(Math.max(0, Math.min(1, curRow.cmd.brake)) * 100) : null);

  const distAtCursorM = computeDistanceTravelled(fList, phys, t);
  const distTotalM = computeDistanceTravelled(fList, phys, Infinity);
  const gapCursor = computeMinGapAtOrBefore(fList, t);
  const gapAll = computeMinGapAtOrBefore(fList, Infinity);

  // Full-episode physics aggregates
  let minSpeedMps = null;
  let maxSpeedMps = null;
  let peakDecelMps2 = null;
  let absTicks = 0;
  let escTicks = 0;
  let lockTicks = 0;
  let endSpeedMps = null;
  let tEnd = null;

  if (hasPhys) {
    tEnd = phys.t[phys.t.length - 1];
    if (Array.isArray(phys.v) && phys.v.length) {
      endSpeedMps = isFiniteNum(phys.v[phys.v.length - 1]) ? phys.v[phys.v.length - 1] : null;
      for (const v of phys.v) {
        if (!isFiniteNum(v)) continue;
        if (minSpeedMps === null || v < minSpeedMps) minSpeedMps = v;
        if (maxSpeedMps === null || v > maxSpeedMps) maxSpeedMps = v;
      }
    }
    if (Array.isArray(phys.ax)) {
      for (const a of phys.ax) {
        if (!isFiniteNum(a)) continue;
        const d = -a;
        if (peakDecelMps2 === null || d > peakDecelMps2) peakDecelMps2 = d;
      }
    }
    if (Array.isArray(phys.abs)) absTicks = phys.abs.filter((x) => Boolean(x)).length;
    if (Array.isArray(phys.esc)) escTicks = phys.esc.filter((x) => Boolean(x)).length;
    if (Array.isArray(phys.lock)) lockTicks = phys.lock.filter((x) => Boolean(x)).length;
  } else if (fList.length) {
    tEnd = fList[fList.length - 1]?.t ?? null;
    endSpeedMps = isFiniteNum(fList[fList.length - 1]?.ego?.speed) ? fList[fList.length - 1].ego.speed : null;
    for (const fr of fList) {
      const v = fr?.ego?.speed;
      if (!isFiniteNum(v)) continue;
      if (minSpeedMps === null || v < minSpeedMps) minSpeedMps = v;
      if (maxSpeedMps === null || v > maxSpeedMps) maxSpeedMps = v;
    }
  }

  const hasCollision = score?.has_collision === true ? true : score?.has_collision === false ? false : null;
  const collisionT = hasCollision && isFiniteNum(score?.collision_t) ? score.collision_t : null;
  let impactSpeedMps = null;
  if (hasCollision) {
    if (isFiniteNum(score?.impact_speed_mps)) impactSpeedMps = score.impact_speed_mps;
    else if (isFiniteNum(score?.collision_speed_mps)) impactSpeedMps = score.collision_speed_mps;
    else if (isFiniteNum(score?.collision_speed_kmh)) impactSpeedMps = score.collision_speed_kmh / 3.6;
    else if (collisionT !== null) impactSpeedMps = sampleSpeedAt(fList, phys, collisionT);
  }

  return {
    available: hasPhys || fList.length > 0 || rList.length > 0 || Boolean(score),
    cursor: {
      t: pIdx >= 0 ? phys.t[pIdx] : (curFr?.t ?? curRow?.t ?? t),
      speedMps,
      speedKmh: speedMps != null ? speedMps * 3.6 : null,
      decelMps2,
      pedalPct,
      brainBrakePct,
      distM: distAtCursorM,
      currentGapM: gapCursor.currentGapM,
      minGapSoFarM: gapCursor.minGapM,
      pConflict: extractRowP(curRow),
      abs: pIdx >= 0 && Array.isArray(phys.abs) ? Boolean(phys.abs[pIdx]) : false,
      esc: pIdx >= 0 && Array.isArray(phys.esc) ? Boolean(phys.esc[pIdx]) : false,
      lock: pIdx >= 0 && Array.isArray(phys.lock) ? Boolean(phys.lock[pIdx]) : false,
      stopDistM,
    },
    end: {
      tEnd,
      speedEndMps: endSpeedMps,
      speedEndKmh: endSpeedMps != null ? endSpeedMps * 3.6 : null,
      minSpeedKmh: minSpeedMps != null ? minSpeedMps * 3.6 : null,
      maxSpeedKmh: maxSpeedMps != null ? maxSpeedMps * 3.6 : null,
      distTotalM,
      peakDecelMps2,
      minGapAllM: gapAll.minGapM,
      absTicks,
      escTicks,
      lockTicks,
      hasCollision,
      collisionT,
      impactSpeedMps,
      impactSpeedKmh: impactSpeedMps != null ? impactSpeedMps * 3.6 : null,
      endReason: score?.end_reason || null,
    },
  };
}

// Build before-vs-after comparison for key C ("So sánh trước / sau") in pair mode.
export function buildPairCompareSummary({
  baseFrames = null,
  liveFrames = null,
  baseRows = null,
  liveRows = null,
  basePhys = null,
  livePhys = null,
  info = null,
  t = 0,
}) {
  const base = summarizeSide({ frames: baseFrames, rows: baseRows, phys: basePhys, score: info?.baseline, t });
  const live = summarizeSide({ frames: liveFrames, rows: liveRows, phys: livePhys, score: info?.live, t });
  const speedDiffKmh = (live.cursor.speedKmh != null && base.cursor.speedKmh != null)
    ? live.cursor.speedKmh - base.cursor.speedKmh
    : null;
  const distDiffM = (live.cursor.distM != null && base.cursor.distM != null)
    ? live.cursor.distM - base.cursor.distM
    : null;
  const distTotalDiffM = (live.end.distTotalM != null && base.end.distTotalM != null)
    ? live.end.distTotalM - base.end.distTotalM
    : null;
  const collisionAvoided = base.end.hasCollision === true && live.end.hasCollision === false;

  return {
    available: base.available || live.available,
    t,
    base,
    live,
    deltas: {
      speedDiffKmh,
      distDiffM,
      distTotalDiffM,
      collisionAvoided,
    },
  };
}

// Extract sensor visibility & nearest-actor summary for key E when GT LiDAR error table is absent.
export function buildPairLidarSummary({ baseFrames = null, liveFrames = null, baseRows = null, liveRows = null, t = 0 }) {
  const fBase = Array.isArray(baseFrames) && baseFrames.length ? baseFrames[Math.max(0, pastIndexByTime(baseFrames, t))] : null;
  const fLive = Array.isArray(liveFrames) && liveFrames.length ? liveFrames[Math.max(0, pastIndexByTime(liveFrames, t))] : null;
  const rLive = Array.isArray(liveRows) && liveRows.length ? liveRows[Math.max(0, pastIndexByTime(liveRows, t))] : null;
  const rBase = Array.isArray(baseRows) && baseRows.length ? baseRows[Math.max(0, pastIndexByTime(baseRows, t))] : null;
  const activeFr = fLive || fBase;

  const nearest = [];
  if (activeFr && Array.isArray(activeFr.seen)) {
    for (const a of activeFr.seen) {
      if (!Array.isArray(a.c) || a.c.length < 3) continue;
      const dist = Math.hypot(a.c[0], a.c[2]);
      const gap = actorGapToEgo(a);
      nearest.push({ id: a.id, cls: a.cls || 'unknown', distM: dist, gapM: gap });
    }
    nearest.sort((a, b) => a.distM - b.distM);
  }

  const seenLive = fLive?.seen?.length ?? (isFiniteNum(rLive?.n_visible) ? rLive.n_visible : null);
  const seenBase = fBase?.seen?.length ?? (isFiniteNum(rBase?.n_visible) ? rBase.n_visible : null);
  const hiddenLive = fLive?.hidden?.length ?? null;
  const hiddenBase = fBase?.hidden?.length ?? null;
  const nActorsGt = isFiniteNum(rLive?.n_actors_gt) ? rLive.n_actors_gt : (isFiniteNum(rBase?.n_actors_gt) ? rBase.n_actors_gt : null);
  const nStationary = isFiniteNum(rLive?.n_stationary) ? rLive.n_stationary : null;

  return {
    t: activeFr?.t ?? rLive?.t ?? t,
    basePts: isFiniteNum(fBase?.n_pts) ? fBase.n_pts : null,
    livePts: isFiniteNum(fLive?.n_pts) ? fLive.n_pts : null,
    seenBase,
    seenLive,
    hiddenBase,
    hiddenLive,
    nActorsGt,
    nStationary,
    nearest: nearest.slice(0, 8),
  };
}

// Compute the primary alert / intervention index on the unified pair timeline (used by Q, freeze, alarm badge).
export function computePairAlarmIndex({ times, liveRows = null, baseRows = null }) {
  if (!Array.isArray(times) || !times.length) return null;
  const live = Array.isArray(liveRows) ? liveRows : [];
  const base = Array.isArray(baseRows) ? baseRows : [];

  const findTime = (rows, pred) => {
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i] && pred(rows[i])) return isFiniteNum(rows[i].t) ? rows[i].t : null;
    }
    return null;
  };

  let targetT = findTime(live, (r) => Boolean(r.alert));
  if (targetT === null) {
    targetT = findTime(live, (r) => {
      const opt = inferRowOption(r);
      return opt === 'emergency' || (isFiniteNum(r.tier) && r.tier >= 3) || Boolean(r.cmd?.emergency_stop) || (isFiniteNum(r.cmd?.brake) && r.cmd.brake >= 0.5);
    });
  }
  if (targetT === null) {
    targetT = findTime(live, (r) => (isFiniteNum(r.tier) && r.tier >= 1) || (isFiniteNum(r.cmd?.brake) && r.cmd.brake > 0.05));
  }
  if (targetT === null) {
    targetT = findTime(base, (r) => Boolean(r.alert));
  }
  if (targetT === null) return null;
  const idx = findNearestByTime(times, targetT);
  return idx >= 0 ? idx : null;
}

// Extract ordered keyframe milestones for Shift+Left / Shift+Right navigation in pair mode.
export function extractPairMilestones({ times, baseRows = null, liveRows = null, info = null }) {
  if (!Array.isArray(times) || !times.length) return [];
  const raw = [];
  const add = (t, kind, label) => {
    if (!isFiniteNum(t)) return;
    const idx = findNearestByTime(times, t);
    if (idx < 0) return;
    raw.push({ idx, t: times[idx], kind, label });
  };

  add(times[0], 'start', 'Bắt đầu');

  const live = Array.isArray(liveRows) ? liveRows : [];
  const firstIntervene = live.find((r) => r && (inferRowOption(r) !== 'pass' || (isFiniteNum(r.tier) && r.tier >= 1) || (isFiniteNum(r.cmd?.brake) && r.cmd.brake > 0.01)));
  if (firstIntervene && isFiniteNum(firstIntervene.t)) {
    add(firstIntervene.t, 'warn', 'Bắt đầu can thiệp');
  }

  const firstEmerg = live.find((r) => r && (inferRowOption(r) === 'emergency' || (isFiniteNum(r.tier) && r.tier >= 3) || Boolean(r.cmd?.emergency_stop)));
  if (firstEmerg && isFiniteNum(firstEmerg.t)) {
    add(firstEmerg.t, 'alarm', 'Phanh khẩn cấp');
  }

  const firstAlert = live.find((r) => r && Boolean(r.alert))
    || (Array.isArray(baseRows) ? baseRows.find((r) => r && Boolean(r.alert)) : null);
  if (firstAlert && isFiniteNum(firstAlert.t)) {
    add(firstAlert.t, 'alarm', 'Báo động xung đột');
  }

  const firstRelease = live.find((r) => r && inferRowOption(r) === 'release');
  if (firstRelease && isFiniteNum(firstRelease.t)) {
    add(firstRelease.t, 'release', 'Nhả phanh');
  }

  const firstResume = live.find((r) => r && inferRowOption(r) === 'resume');
  if (firstResume && isFiniteNum(firstResume.t)) {
    add(firstResume.t, 'resume', 'Đi tiếp');
  }

  if (info?.baseline?.has_collision && isFiniteNum(info.baseline.collision_t)) {
    add(info.baseline.collision_t, 'contact', 'Va chạm (Không can thiệp)');
  }
  if (info?.live?.has_collision && isFiniteNum(info.live.collision_t)) {
    add(info.live.collision_t, 'contact', 'Va chạm (Có xử lý)');
  }

  add(times[times.length - 1], 'end', 'Kết thúc');

  // Sort by index and deduplicate milestones falling on the exact same frame index.
  raw.sort((a, b) => a.idx - b.idx);
  const out = [];
  for (const m of raw) {
    const prev = out[out.length - 1];
    if (prev && prev.idx === m.idx) {
      if (prev.kind !== 'contact' && m.kind === 'contact') out[out.length - 1] = m;
      continue;
    }
    out.push(m);
  }
  return out;
}
