// Real 3D driving scene module for VDriSafe (three.js 0.160, importmap).
// ModelBank: procedural boxes, swapped async for /static/models/*.glb (procedural kept on failure),
// instanced traffic & 4D ghost rendering, hybrid road/lane surface builder with
// subtle procedural asphalt texture & sky horizon gradient, translucent braking stop zone
// rendered strictly beneath actors, exact OBB nearest-moving-actor distance line,
// threat actor labels & conflict markers across all 3D modes, and 4D conflict beacon.
// Coordinate convention inside egoRoot: +x right, +y up, +z forward (metres); yaw 0 faces +z, +yaw turns right.
import * as THREE from 'three';

export const EGO_DIMS = { w: 1.72, h: 1.5, l: 4.0 };
export const MOVING_SPEED_MPS = 0.7;
export const MODEL_KEYS = ['car', 'motorbike', 'truck', 'bus', 'pedestrian', 'ego'];
export const GHOST_DT_STEPS = [0.5, 1.0, 1.5, 2.0];
export const GHOST_OPACITIES = [0.46, 0.34, 0.23, 0.14];

export const CLASS_TO_MODEL = {
  car: 'car',
  ambulance: 'car',
  motorcycle: 'motorbike',
  bicycle: 'motorbike',
  tricycle: 'motorbike',
  truck: 'truck',
  bus: 'bus',
  person: 'pedestrian',
  hazard: 'hazard',
};

export const MODEL_YAW_OFFSET = {
  car: 0,
  motorbike: 0,
  truck: 0,
  bus: 0,
  pedestrian: 0,
  ego: 0,
  hazard: 0,
};

export const SCENE_COLORS = {
  sky: '#26303d',
  skyHorizon: '#3c4b5e',
  fog: '#323f50',
  ground: '#212832',
  groundGrid: '#2b3441',
  asphalt: '#323a46',
  asphaltUnder: '#2c3440',
  curb: '#596676',
  sidewalk: '#3c4654',
  laneWhite: '#e6ecf4',
  laneDash: '#cdd6e2',
  laneYellow: '#f2c14e',
  egoSolid: '#4c9be8',
  egoGhost: '#94a3b8',
  actorCar: '#e4eaf2',
  actorMoto: '#eef3f9',
  actorTruck: '#cfd8e4',
  actorBus: '#d8e0eb',
  actorPed: '#f2e5d5',
  actorHazard: '#f0a63a',
  actorAmbulance: '#f4f7fb',
  parked: '#8894a4',
  hidden: '#8c96a4',
  red: '#ef5350',
  amber: '#f5b038',
  green: '#4caf6a',
  teal: '#38bdf8',
  ghostOther: '#8cb8de',
  trail: '#6b7787',
};

const POOL_CAPACITY = {
  car: 64,
  motorbike: 128,
  truck: 32,
  bus: 24,
  pedestrian: 80,
  hazard: 48,
  ego: 8,
};

const GHOST_POOL_CAPACITY = {
  car: 24,
  motorbike: 32,
  truck: 12,
  bus: 8,
  pedestrian: 24,
  hazard: 8,
  ego: 8,
};

const CLS_VI = {
  car: 'ô tô',
  motorcycle: 'xe máy',
  person: 'người đi bộ',
  truck: 'xe tải',
  bus: 'xe buýt',
  bicycle: 'xe đạp',
  tricycle: 'xe ba bánh',
  ambulance: 'xe cấp cứu',
  hazard: 'chướng ngại vật',
};
const clsVi = (c) => CLS_VI[c] || c;

// Render order hierarchy: ground/road -> stop zone & road ribbons -> contact shadows -> opaque actors -> ghosts/beacons
const RO = {
  GROUND: -30,
  ASPHALT: -20,
  CURB: -15,
  LANE: -10,
  ROAD_OVERLAY: -6,
  STOP_ZONE: -5,
  PLAN_RIBBON: -4,
  SHADOW: 2,
  ACTOR: 10,
  GHOST: 14,
  BEACON: 16,
};

// ================================================================================================ pure geometry & telemetry

/** 4 footprint corners of an oriented bounding box in (x, z); heading (sin yaw, cos yaw), right (cos yaw, -sin yaw). */
export function obbCorners(cx, cz, yaw, w, l) {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  const hw = w * 0.5, hl = l * 0.5;
  return [
    [cx + hw * c + hl * s, cz - hw * s + hl * c],
    [cx - hw * c + hl * s, cz + hw * s + hl * c],
    [cx - hw * c - hl * s, cz + hw * s - hl * c],
    [cx + hw * c - hl * s, cz - hw * s - hl * c],
  ];
}

function closestPointOnSegment(px, pz, ax, az, bx, bz) {
  const abx = bx - ax, abz = bz - az;
  const len2 = abx * abx + abz * abz;
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2)) : 0;
  const qx = ax + t * abx, qz = az + t * abz;
  return { x: qx, z: qz, d2: (px - qx) * (px - qx) + (pz - qz) * (pz - qz) };
}

function polysOverlap(P, Q) {
  for (const poly of [P, Q]) {
    for (let i = 0; i < 4; i++) {
      const a = poly[i], b = poly[(i + 1) & 3];
      const nx = -(b[1] - a[1]), nz = b[0] - a[0];
      let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      for (let k = 0; k < 4; k++) {
        const pa = P[k][0] * nx + P[k][1] * nz;
        const pb = Q[k][0] * nx + Q[k][1] * nz;
        if (pa < aMin) aMin = pa;
        if (pa > aMax) aMax = pa;
        if (pb < bMin) bMin = pb;
        if (pb > bMax) bMax = pb;
      }
      if (aMax < bMin || bMax < aMin) return false;
    }
  }
  return true;
}

/** Exact edge-to-edge distance and closest surface point pair between two 2D OBBs { x, z, yaw, w, l }. */
export function closestPointsOBB(a, b) {
  const P = obbCorners(a.x, a.z, a.yaw, a.w, a.l);
  const Q = obbCorners(b.x, b.z, b.yaw, b.w, b.l);
  if (polysOverlap(P, Q)) {
    const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
    return { dist: 0, pA: [mx, mz], pB: [mx, mz] };
  }
  let bestD2 = Infinity;
  let bestA = P[0], bestB = Q[0];
  for (let i = 0; i < 4; i++) {
    const p = P[i];
    for (let j = 0; j < 4; j++) {
      const q0 = Q[j], q1 = Q[(j + 1) & 3];
      const hit = closestPointOnSegment(p[0], p[1], q0[0], q0[1], q1[0], q1[1]);
      if (hit.d2 < bestD2) {
        bestD2 = hit.d2;
        bestA = [p[0], p[1]];
        bestB = [hit.x, hit.z];
      }
    }
  }
  for (let i = 0; i < 4; i++) {
    const q = Q[i];
    for (let j = 0; j < 4; j++) {
      const p0 = P[j], p1 = P[(j + 1) & 3];
      const hit = closestPointOnSegment(q[0], q[1], p0[0], p0[1], p1[0], p1[1]);
      if (hit.d2 < bestD2) {
        bestD2 = hit.d2;
        bestA = [hit.x, hit.z];
        bestB = [q[0], q[1]];
      }
    }
  }
  return { dist: Math.sqrt(bestD2), pA: bestA, pB: bestB };
}

/** Causal actor velocity in current ego coordinates; falls back to trail finite difference on real clips. */
export function actorVelocityEgo(actor, speedsMap, trailsMap) {
  const spMap = speedsMap && typeof speedsMap.get === 'function' ? speedsMap.get(actor.id) : null;
  if (Array.isArray(actor.v) && actor.v.length >= 2 && Number.isFinite(actor.v[0]) && Number.isFinite(actor.v[1])) {
    const vx = actor.v[0], vz = actor.v[1];
    const sp = Math.hypot(vx, vz);
    return { vx, vz, speed: spMap != null ? Math.max(sp, spMap) : sp };
  }
  const tr = trailsMap?.[String(actor.id)];
  if (Array.isArray(tr) && tr.length >= 2) {
    const p0 = tr[tr.length - 2], p1 = tr[tr.length - 1];
    let vx = (p1[0] - p0[0]) * 10, vz = (p1[1] - p0[1]) * 10;
    const raw = Math.hypot(vx, vz);
    if (spMap != null && raw > 1e-4) {
      const k = spMap / raw;
      vx *= k;
      vz *= k;
    }
    return { vx, vz, speed: spMap != null ? spMap : raw };
  }
  const sp = spMap ?? 0;
  return { vx: Math.sin(actor.yaw || 0) * sp, vz: Math.cos(actor.yaw || 0) * sp, speed: sp };
}

/** Transform point (px, pz) into ego's local coordinates given egoPose = [ex, ez, eyaw]. */
export function toLocalOfPose(px, pz, egoPose) {
  const [ex, ez, eyaw] = egoPose || [0, 0, 0];
  const dx = px - ex, dz = pz - ez;
  const s = Math.sin(eyaw), c = Math.cos(eyaw);
  return [dx * c - dz * s, dx * s + dz * c];
}

/** Trim a planned path polyline so it starts at or ahead of the ego front bumper (prevents dashcam near-plane ribbon blowup). */
export function trimPlanPtsAheadOfBumper(pts, egoPose, minLocalZ = EGO_DIMS.l * 0.5 + 0.1) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const out = [];
  let prev = null;
  let prevZ = null;
  for (const pt of pts) {
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    const [, lz] = toLocalOfPose(pt[0], pt[1], egoPose);
    if (lz >= minLocalZ) {
      if (out.length === 0 && prev && prevZ != null && prevZ < minLocalZ && lz > prevZ + 1e-4) {
        const t = (minLocalZ - prevZ) / (lz - prevZ);
        out.push([prev[0] + (pt[0] - prev[0]) * t, prev[1] + (pt[1] - prev[1]) * t]);
      }
      out.push(pt);
    }
    prev = pt;
    prevZ = lz;
  }
  return out.length >= 2 ? out : [];
}

/** Determine whether an ego mesh at `meshPose` must be hidden in dashcam3d to keep the windshield clear. */
export function shouldHideDashcamEgo(meshPose, driverPose) {
  if (!meshPose) return true;
  const [lx, lz] = toLocalOfPose(meshPose[0], meshPose[1], driverPose || [0, 0, 0]);
  const dist = Math.hypot(lx, lz);
  // Hide if the camera sits inside/near this ego or if the ego is behind/beside the front bumper.
  return dist < 2.6 || lz < 2.2;
}

/** Find nearest MOVING seen actor (!parked, speed >= MOVING_SPEED_MPS) relative to active egoPose. */
export function findNearestMovingActor(actors, egoPose, speedsMap, trailsMap) {
  const [ex, ez, eyaw] = egoPose || [0, 0, 0];
  const egoBox = { x: ex, z: ez, yaw: eyaw, w: EGO_DIMS.w, l: EGO_DIMS.l };
  let overall = null;
  let forward = null;
  for (const a of actors || []) {
    if (!a || a.parked || !a.c || !a.d) continue;
    const vel = actorVelocityEgo(a, speedsMap, trailsMap);
    if (vel.speed < MOVING_SPEED_MPS) continue;
    const aBox = { x: a.c[0], z: a.c[2], yaw: a.yaw || 0, w: a.d[0], l: a.d[2] };
    const hit = closestPointsOBB(egoBox, aBox);
    const [lx, lz] = toLocalOfPose(a.c[0], a.c[2], [ex, ez, eyaw]);
    const item = {
      id: a.id,
      cls: a.cls,
      dist: hit.dist,
      pEgo: hit.pA,
      pActor: hit.pB,
      localX: lx,
      localZ: lz,
      speed: vel.speed,
      ahead: lz >= -1.0,
    };
    if (!overall || item.dist < overall.dist) overall = item;
    if (item.ahead && (!forward || item.dist < forward.dist)) forward = item;
  }
  return { overall, forward };
}

/** Causal ego yaw rate (rad/s) over recent 0.3 s window (frames <= idx only). */
export function estimateEgoYawRate(frames, idx) {
  if (!frames || !frames.length || idx <= 0) return 0;
  const i = Math.min(idx, frames.length - 1);
  const k0 = Math.max(0, i - 3);
  const f0 = frames[k0], f1 = frames[i];
  if (!f0?.ego || !f1?.ego) return 0;
  const dt = (f1.t ?? i * 0.1) - (f0.t ?? k0 * 0.1);
  if (dt <= 1e-4) return 0;
  let dy = (f1.ego.yaw ?? 0) - (f0.ego.yaw ?? 0);
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  return dy / dt;
}

/** Causal stopping distance ahead of the active ego (API frame.brake_m for recorded ego; physics-scaled for handled ego). */
export function computeStopDistanceM(frame, handledState, brakingInfo, idx) {
  const lat = brakingInfo?.latency_s ?? 0.3;
  const vRec = frame?.ego?.speed ?? 0;
  const apiBrake = frame?.brake_m;
  if (!handledState) {
    if (apiBrake != null && Number.isFinite(apiBrake)) return Math.max(0, apiBrake);
    if (vRec < 0.2) return 0;
    const aDef = (brakingInfo?.surface === 'wet' ? 5.2 : 7.8) * (brakingInfo?.grip ?? 0.9);
    return Math.max(0, vRec * lat + (vRec * vRec) / (2 * Math.max(2.5, aDef)));
  }
  const vh = handledState.v ?? vRec;
  if (vh < 0.2) return 0;
  let aEff = (brakingInfo?.surface === 'wet' ? 5.2 : 7.8) * (brakingInfo?.grip ?? 0.9);
  if (vRec > 1.0 && apiBrake != null && apiBrake > vRec * lat + 0.2) {
    aEff = Math.max(3.5, Math.min(9.5, (vRec * vRec) / (2 * (apiBrake - vRec * lat))));
  }
  const elapsed = Math.max(0, ((idx ?? 0) - (handledState.from_idx ?? idx ?? 0)) * 0.1);
  const remLat = Math.max(0, lat - elapsed);
  return Math.max(0, vh * remLat + (vh * vh) / (2 * aEff));
}

/** Sample centerline [[x, z, yaw], ...] of painted braking stop zone starting at front bumper. */
export function sampleStopZoneCurve(egoPose, stopDistM, yawRate, egoSpeed, planPts = null) {
  const dist = Math.max(0, Math.min(60, stopDistM || 0));
  if (dist < 0.35) return [];
  const [ex, ez, eyaw] = egoPose || [0, 0, 0];
  const bumper = EGO_DIMS.l * 0.5;
  const out = [];

  if (Array.isArray(planPts) && planPts.length >= 2) {
    const cum = [0];
    for (let k = 1; k < planPts.length; k++) {
      cum.push(cum[k - 1] + Math.hypot(planPts[k][0] - planPts[k - 1][0], planPts[k][1] - planPts[k - 1][1]));
    }
    const total = cum[cum.length - 1];
    if (total > bumper + 0.5) {
      const targetEnd = Math.min(total, bumper + dist);
      const steps = Math.max(4, Math.ceil((targetEnd - bumper) / 0.8));
      let seg = 0;
      for (let m = 0; m <= steps; m++) {
        const s = bumper + (targetEnd - bumper) * (m / steps);
        while (seg + 1 < cum.length - 1 && cum[seg + 1] < s) seg++;
        const segLen = Math.max(1e-5, cum[seg + 1] - cum[seg]);
        const t = Math.max(0, Math.min(1, (s - cum[seg]) / segLen));
        const px = planPts[seg][0] + (planPts[seg + 1][0] - planPts[seg][0]) * t;
        const pz = planPts[seg][1] + (planPts[seg + 1][1] - planPts[seg][1]) * t;
        const yw = Math.atan2(planPts[seg + 1][0] - planPts[seg][0], planPts[seg + 1][1] - planPts[seg][1]);
        out.push([px, pz, yw]);
      }
      return out;
    }
  }

  const curv = Math.max(-0.14, Math.min(0.14, (yawRate || 0) / Math.max(egoSpeed || 0, 2.0)));
  const steps = Math.max(4, Math.ceil(dist / 0.85));
  const ds = dist / steps;
  let x = ex + Math.sin(eyaw) * bumper;
  let z = ez + Math.cos(eyaw) * bumper;
  let yw = eyaw;
  out.push([x, z, yw]);
  for (let m = 1; m <= steps; m++) {
    const midYaw = yw + curv * ds * 0.5;
    x += Math.sin(midYaw) * ds;
    z += Math.cos(midYaw) * ds;
    yw += curv * ds;
    out.push([x, z, yw]);
  }
  return out;
}

/** Check whether any moving actor or active conflict point falls inside the braking stop zone ribbon. */
export function isStopZoneIntruded(stopPts, actors, conflictPt, speedsMap, trailsMap, halfWidth = 1.1) {
  if (!stopPts || stopPts.length < 2) return false;
  const testPoint = (px, pz, pad) => {
    const r2 = (halfWidth + pad) * (halfWidth + pad);
    for (let i = 0; i + 1 < stopPts.length; i++) {
      const hit = closestPointOnSegment(px, pz, stopPts[i][0], stopPts[i][1], stopPts[i + 1][0], stopPts[i + 1][1]);
      if (hit.d2 <= r2) return true;
    }
    return false;
  };
  if (conflictPt && testPoint(conflictPt[0], conflictPt[1], 0.45)) return true;
  for (const a of actors || []) {
    if (!a || a.parked || !a.c || !a.d) continue;
    const vel = actorVelocityEgo(a, speedsMap, trailsMap);
    if (vel.speed < MOVING_SPEED_MPS) continue;
    if (testPoint(a.c[0], a.c[2], Math.min(a.d[0], a.d[2]) * 0.45)) return true;
  }
  return false;
}

/** Causal fallback road centerline in current ego frame (frames <= idx behind + smooth forward projection). */
export function buildFallbackRoadPolyline(frames, idx) {
  const fr = frames?.[idx];
  const past = [];
  if (fr?.ego && fr.ego.x != null && fr.ego.z != null && fr.ego.yaw != null) {
    const ex = fr.ego.x, ez = fr.ego.z, eyaw = fr.ego.yaw;
    const c = Math.cos(eyaw), s = Math.sin(eyaw);
    const startK = Math.max(0, idx - 80);
    let last = null;
    for (let k = startK; k <= idx; k++) {
      const e = frames[k]?.ego;
      if (!e || e.x == null) continue;
      const dx = e.x - ex, dz = e.z - ez;
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      if (Math.hypot(lx, lz) > 48) continue;
      if (!last || Math.hypot(lx - last[0], lz - last[1]) >= 2.0) {
        past.push([lx, lz]);
        last = [lx, lz];
      }
    }
  }
  if (past.length < 2) {
    past.length = 0;
    for (let z = -38; z <= 0; z += 2.5) past.push([0, z]);
  } else {
    const first = past[0], second = past[1];
    let backDist = Math.hypot(first[0], first[1]);
    const dirX = first[0] - second[0], dirZ = first[1] - second[1];
    const dL = Math.hypot(dirX, dirZ) || 1;
    const ux = dirX / dL, uz = dirZ / dL;
    let cur = first;
    while (backDist < 38) {
      cur = [cur[0] + ux * 2.5, cur[1] + uz * 2.5];
      past.unshift(cur);
      backDist += 2.5;
    }
    const tail = past[past.length - 1];
    if (Math.hypot(tail[0], tail[1]) > 0.3) past.push([0, 0]);
  }
  const yawRate = estimateEgoYawRate(frames, idx);
  const speed = fr?.ego?.speed ?? 0;
  const k0 = Math.max(-0.08, Math.min(0.08, yawRate / Math.max(speed, 3.0)));
  let fx = 0, fz = 0, fy = 0;
  const step = 2.5;
  for (let sDist = step; sDist <= 78; sDist += step) {
    const k = k0 * Math.exp(-sDist / 26);
    const midY = fy + k * step * 0.5;
    fx += Math.sin(midY) * step;
    fz += Math.cos(midY) * step;
    fy += k * step;
    past.push([fx, fz]);
  }
  return past;
}

/** Pair opposing edge polylines belonging to the same road id so asphalt quads can be lofted between them. */
export function pairRoadEdges(lines) {
  const byRoad = new Map();
  for (const ln of lines || []) {
    if (ln.kind !== 'edge' || !Array.isArray(ln.pts) || ln.pts.length < 2) continue;
    const key = String(ln.road ?? 'road');
    if (!byRoad.has(key)) byRoad.set(key, []);
    byRoad.get(key).push(ln.pts);
  }
  const pairs = [];
  for (const [, edges] of byRoad) {
    const used = new Set();
    for (let i = 0; i < edges.length; i++) {
      if (used.has(i)) continue;
      let bestJ = -1, bestScore = Infinity;
      const A = edges[i];
      const aMid = A[Math.floor(A.length / 2)];
      for (let j = i + 1; j < edges.length; j++) {
        if (used.has(j)) continue;
        const B = edges[j];
        const bMid = B[Math.floor(B.length / 2)];
        const d = Math.hypot(aMid[0] - bMid[0], aMid[1] - bMid[1]);
        if (d >= 2.8 && d <= 28.0 && d < bestScore) {
          bestScore = d;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        used.add(i);
        used.add(bestJ);
        let B = edges[bestJ];
        const aDirX = A[A.length - 1][0] - A[0][0], aDirZ = A[A.length - 1][1] - A[0][1];
        const bDirX = B[B.length - 1][0] - B[0][0], bDirZ = B[B.length - 1][1] - B[0][1];
        if (aDirX * bDirX + aDirZ * bDirZ < 0) B = [...B].reverse();
        pairs.push({ left: A, right: B });
      }
    }
  }
  return pairs;
}

/** Sample 4D fading ghost poses (+0.5, +1.0, +1.5, +2.0 s) and future path ribbons (100% causal). */
export function sample4DGhosts(frame, row, { egoPose, egoSpeed, yawRate, handled, planPts, speeds, hideModel }) {
  const ghosts = [];
  const paths = [];
  const trails = frame?.trails || {};
  const threatId = !hideModel && row && row.p != null && row.p >= 0.15 ? row.actor_id : null;
  const threatColor = row?.alert ? SCENE_COLORS.red : SCENE_COLORS.amber;

  const candidates = [];
  for (const a of frame?.seen || []) {
    if (!a || a.parked || !a.c || !a.d) continue;
    const isThreat = threatId !== null && a.id === threatId;
    const vel = actorVelocityEgo(a, speeds, trails);
    const dist = Math.hypot(a.c[0], a.c[2]);
    if (!isThreat && (vel.speed < MOVING_SPEED_MPS || dist > 60)) continue;
    candidates.push({ a, vel, isThreat, dist });
  }
  candidates.sort((u, v) => (u.isThreat === v.isThreat ? u.dist - v.dist : u.isThreat ? -1 : 1));
  const picked = candidates.slice(0, 14);

  for (const { a, vel, isThreat } of picked) {
    const modelKey = CLASS_TO_MODEL[a.cls] || 'car';
    const color = isThreat ? threatColor : SCENE_COLORS.ghostOther;
    const usePred = isThreat && !hideModel && Array.isArray(row?.pred_path) && row.pred_path.length >= 2;

    if (usePred) {
      const pp = row.pred_path;
      const ribbon = [[a.c[0], a.c[2]], ...pp];
      paths.push({ pts: ribbon, color, isThreat: true });
      for (let si = 0; si < GHOST_DT_STEPS.length; si++) {
        const dt = GHOST_DT_STEPS[si];
        const fIdx = dt / 0.2;
        if (fIdx > pp.length - 1 + 0.25) break;
        const k0 = Math.min(pp.length - 2, Math.floor(fIdx));
        const k1 = k0 + 1;
        const t = Math.max(0, Math.min(1, fIdx - k0));
        const gx = pp[k0][0] + (pp[k1][0] - pp[k0][0]) * t;
        const gz = pp[k0][1] + (pp[k1][1] - pp[k0][1]) * t;
        const dx = pp[k1][0] - pp[k0][0], dz = pp[k1][1] - pp[k0][1];
        const gyaw = Math.hypot(dx, dz) > 0.05 ? Math.atan2(dx, dz) : (a.yaw || 0);
        ghosts.push({ modelKey, c: [gx, a.c[1], gz], d: a.d, yaw: gyaw, stepIdx: si, dt, color, isThreat: true, isEgo: false });
      }
    } else if (vel.speed >= MOVING_SPEED_MPS) {
      const gyaw = Math.atan2(vel.vx, vel.vz);
      const ribbon = [[a.c[0], a.c[2]]];
      for (let si = 0; si < GHOST_DT_STEPS.length; si++) {
        const dt = GHOST_DT_STEPS[si];
        const gx = a.c[0] + vel.vx * dt;
        const gz = a.c[2] + vel.vz * dt;
        ribbon.push([gx, gz]);
        ghosts.push({ modelKey, c: [gx, a.c[1], gz], d: a.d, yaw: gyaw, stepIdx: si, dt, color, isThreat, isEgo: false });
      }
      paths.push({ pts: ribbon, color, isThreat });
    }
  }

  const [ex, ez, eyaw] = egoPose || [0, 0, 0];
  const egoColor = handled ? SCENE_COLORS.teal : SCENE_COLORS.egoSolid;
  if (handled && Array.isArray(planPts) && planPts.length >= 2) {
    paths.push({ pts: planPts, color: egoColor, isThreat: false, isEgo: true });
    let lastPt = [ex, ez];
    for (let si = 0; si < GHOST_DT_STEPS.length; si++) {
      const dt = GHOST_DT_STEPS[si];
      const idxP = Math.min(planPts.length - 1, Math.round(dt * 10));
      const pt = planPts[idxP];
      if (!pt || Math.hypot(pt[0] - lastPt[0], pt[1] - lastPt[1]) < 0.35) continue;
      const prev = planPts[Math.max(0, idxP - 1)];
      const dx = pt[0] - prev[0], dz = pt[1] - prev[1];
      const gyaw = Math.hypot(dx, dz) > 0.03 ? Math.atan2(dx, dz) : eyaw;
      ghosts.push({
        modelKey: 'ego',
        c: [pt[0], EGO_DIMS.h * 0.5, pt[1]],
        d: [EGO_DIMS.w, EGO_DIMS.h, EGO_DIMS.l],
        yaw: gyaw,
        stepIdx: si,
        dt,
        color: egoColor,
        isThreat: false,
        isEgo: true,
      });
      lastPt = pt;
    }
  } else if ((egoSpeed ?? 0) >= 0.5) {
    const v = egoSpeed;
    const curv = Math.max(-0.14, Math.min(0.14, (yawRate || 0) / Math.max(v, 2.0)));
    const ribbon = [[ex, ez]];
    let gx = ex, gz = ez, gy = eyaw;
    const subStep = 0.1;
    let nextGhostIdx = 0;
    for (let step = 1; step <= 20; step++) {
      const ds = v * subStep;
      const midY = gy + curv * ds * 0.5;
      gx += Math.sin(midY) * ds;
      gz += Math.cos(midY) * ds;
      gy += curv * ds;
      const t = step * subStep;
      if (step % 2 === 0) ribbon.push([gx, gz]);
      if (nextGhostIdx < GHOST_DT_STEPS.length && Math.abs(t - GHOST_DT_STEPS[nextGhostIdx]) < 0.01) {
        ghosts.push({
          modelKey: 'ego',
          c: [gx, EGO_DIMS.h * 0.5, gz],
          d: [EGO_DIMS.w, EGO_DIMS.h, EGO_DIMS.l],
          yaw: gy,
          stepIdx: nextGhostIdx,
          dt: t,
          color: egoColor,
          isThreat: false,
          isEgo: true,
        });
        nextGhostIdx++;
      }
    }
    paths.push({ pts: ribbon, color: egoColor, isThreat: false, isEgo: true });
  }

  return { ghosts, paths };
}

// ================================================================================================ procedural geometry & textures

function mergeGeometries(geos) {
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
  let totalVerts = 0;
  for (const g of nonIndexed) {
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    totalVerts += g.getAttribute('position').count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  let off = 0;
  for (const g of nonIndexed) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    pos.set(p.array, off * 3);
    norm.set(n.array, off * 3);
    off += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return out;
}

function boxPart(sx, sy, sz, tx, ty, tz, rx = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rx) g.rotateX(rx);
  g.translate(tx, ty, tz);
  return g;
}

function cylPart(rt, rb, h, segs, tx, ty, tz, rz = 0) {
  const g = new THREE.CylinderGeometry(rt, rb, h, segs);
  if (rz) g.rotateZ(rz);
  g.translate(tx, ty, tz);
  return g;
}

/** Normalize a list of { geometry, material, tintable } so combined bounds fit [-0.5..0.5] x [0..1] x [-0.5..0.5]. */
function normalizeParts(parts) {
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    if (p.geometry.boundingBox) box.union(p.geometry.boundingBox);
  }
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const sx = size.x > 1e-4 ? 1 / size.x : 1;
  const sy = size.y > 1e-4 ? 1 / size.y : 1;
  const sz = size.z > 1e-4 ? 1 / size.z : 1;
  const minY = box.min.y;
  const m = new THREE.Matrix4()
    .makeScale(sx, sy, sz)
    .multiply(new THREE.Matrix4().makeTranslation(-center.x, -minY, -center.z));
  for (const p of parts) {
    p.geometry.applyMatrix4(m);
    p.geometry.computeBoundingSphere();
  }
  return parts;
}

function makeStandardMat(color, roughness = 0.5, metalness = 0.16, extra = {}) {
  return new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness, metalness, ...extra });
}

function buildProceduralModel(key) {
  const bodyMat = makeStandardMat('#ffffff', 0.44, 0.2);
  const darkMat = makeStandardMat('#252d38', 0.34, 0.3);
  const lightMat = makeStandardMat('#fff6dc', 0.18, 0.0, { emissive: new THREE.Color('#ffe59c'), emissiveIntensity: 0.72 });
  const tailMat = makeStandardMat('#ff5252', 0.22, 0.0, { emissive: new THREE.Color('#e53935'), emissiveIntensity: 0.65 });

  if (key === 'car' || key === 'ego') {
    const body = mergeGeometries([
      boxPart(0.96, 0.38, 0.96, 0, 0.31, 0),
      boxPart(0.84, 0.36, 0.48, 0, 0.68, -0.04),
      boxPart(0.92, 0.12, 0.24, 0, 0.50, 0.32, 0.22),
    ]);
    const dark = mergeGeometries([
      boxPart(0.86, 0.26, 0.51, 0, 0.68, -0.04),
      cylPart(0.15, 0.15, 0.14, 10, -0.45, 0.15, 0.31, Math.PI / 2),
      cylPart(0.15, 0.15, 0.14, 10, 0.45, 0.15, 0.31, Math.PI / 2),
      cylPart(0.15, 0.15, 0.14, 10, -0.45, 0.15, -0.31, Math.PI / 2),
      cylPart(0.15, 0.15, 0.14, 10, 0.45, 0.15, -0.31, Math.PI / 2),
    ]);
    const head = mergeGeometries([
      boxPart(0.22, 0.10, 0.05, -0.32, 0.38, 0.48),
      boxPart(0.22, 0.10, 0.05, 0.32, 0.38, 0.48),
    ]);
    const tail = mergeGeometries([
      boxPart(0.24, 0.10, 0.05, -0.32, 0.39, -0.48),
      boxPart(0.24, 0.10, 0.05, 0.32, 0.39, -0.48),
    ]);
    return normalizeParts([
      { geometry: body, material: bodyMat, tintable: true },
      { geometry: dark, material: darkMat, tintable: false },
      { geometry: head, material: lightMat, tintable: false },
      { geometry: tail, material: tailMat, tintable: false },
    ]);
  }

  if (key === 'motorbike') {
    const body = mergeGeometries([
      boxPart(0.38, 0.30, 0.68, 0, 0.36, 0.02),
      boxPart(0.42, 0.40, 0.30, 0, 0.68, -0.06),
      cylPart(0.17, 0.18, 0.22, 10, 0, 0.94, -0.02),
      boxPart(0.26, 0.24, 0.14, 0, 0.56, 0.24, -0.18),
    ]);
    const dark = mergeGeometries([
      cylPart(0.19, 0.19, 0.12, 10, 0, 0.19, 0.35, Math.PI / 2),
      cylPart(0.19, 0.19, 0.12, 10, 0, 0.19, -0.35, Math.PI / 2),
      boxPart(0.82, 0.06, 0.08, 0, 0.62, 0.26),
      boxPart(0.14, 0.36, 0.12, 0, 0.42, 0.29, -0.25),
    ]);
    const head = mergeGeometries([boxPart(0.20, 0.12, 0.07, 0, 0.56, 0.38)]);
    const tail = mergeGeometries([boxPart(0.18, 0.10, 0.06, 0, 0.48, -0.36)]);
    return normalizeParts([
      { geometry: body, material: bodyMat, tintable: true },
      { geometry: dark, material: darkMat, tintable: false },
      { geometry: head, material: lightMat, tintable: false },
      { geometry: tail, material: tailMat, tintable: false },
    ]);
  }

  if (key === 'truck') {
    const body = mergeGeometries([
      boxPart(0.96, 0.72, 0.68, 0, 0.56, -0.15),
      boxPart(0.88, 0.54, 0.28, 0, 0.44, 0.34),
    ]);
    const dark = mergeGeometries([
      boxPart(0.90, 0.22, 0.16, 0, 0.54, 0.41),
      cylPart(0.14, 0.14, 0.14, 10, -0.44, 0.14, 0.34, Math.PI / 2),
      cylPart(0.14, 0.14, 0.14, 10, 0.44, 0.14, 0.34, Math.PI / 2),
      cylPart(0.14, 0.14, 0.14, 10, -0.44, 0.14, -0.28, Math.PI / 2),
      cylPart(0.14, 0.14, 0.14, 10, 0.44, 0.14, -0.28, Math.PI / 2),
    ]);
    const head = mergeGeometries([
      boxPart(0.18, 0.09, 0.05, -0.30, 0.28, 0.49),
      boxPart(0.18, 0.09, 0.05, 0.30, 0.28, 0.49),
    ]);
    const tail = mergeGeometries([
      boxPart(0.18, 0.09, 0.05, -0.34, 0.26, -0.49),
      boxPart(0.18, 0.09, 0.05, 0.34, 0.26, -0.49),
    ]);
    return normalizeParts([
      { geometry: body, material: bodyMat, tintable: true },
      { geometry: dark, material: darkMat, tintable: false },
      { geometry: head, material: lightMat, tintable: false },
      { geometry: tail, material: tailMat, tintable: false },
    ]);
  }

  if (key === 'bus') {
    const body = mergeGeometries([
      boxPart(0.96, 0.80, 0.98, 0, 0.54, 0),
      boxPart(0.54, 0.06, 0.34, 0, 0.96, -0.05),
    ]);
    const dark = mergeGeometries([
      boxPart(0.98, 0.30, 0.90, 0, 0.64, 0.02),
      cylPart(0.13, 0.13, 0.12, 10, -0.45, 0.13, 0.32, Math.PI / 2),
      cylPart(0.13, 0.13, 0.12, 10, 0.45, 0.13, 0.32, Math.PI / 2),
      cylPart(0.13, 0.13, 0.12, 10, -0.45, 0.13, -0.32, Math.PI / 2),
      cylPart(0.13, 0.13, 0.12, 10, 0.45, 0.13, -0.32, Math.PI / 2),
    ]);
    const head = mergeGeometries([
      boxPart(0.18, 0.09, 0.05, -0.32, 0.28, 0.49),
      boxPart(0.18, 0.09, 0.05, 0.32, 0.28, 0.49),
    ]);
    const tail = mergeGeometries([
      boxPart(0.18, 0.09, 0.05, -0.32, 0.28, -0.49),
      boxPart(0.18, 0.09, 0.05, 0.32, 0.28, -0.49),
    ]);
    return normalizeParts([
      { geometry: body, material: bodyMat, tintable: true },
      { geometry: dark, material: darkMat, tintable: false },
      { geometry: head, material: lightMat, tintable: false },
      { geometry: tail, material: tailMat, tintable: false },
    ]);
  }

  if (key === 'pedestrian') {
    const body = mergeGeometries([
      boxPart(0.58, 0.38, 0.36, 0, 0.60, 0),
      cylPart(0.21, 0.21, 0.22, 10, 0, 0.89, 0),
    ]);
    const dark = mergeGeometries([
      boxPart(0.20, 0.42, 0.24, -0.15, 0.21, 0),
      boxPart(0.20, 0.42, 0.24, 0.15, 0.21, 0),
    ]);
    return normalizeParts([
      { geometry: body, material: bodyMat, tintable: true },
      { geometry: dark, material: darkMat, tintable: false },
    ]);
  }

  const body = mergeGeometries([
    cylPart(0.14, 0.42, 0.86, 8, 0, 0.49, 0),
  ]);
  const dark = mergeGeometries([
    boxPart(0.94, 0.12, 0.94, 0, 0.06, 0),
  ]);
  return normalizeParts([
    { geometry: body, material: bodyMat, tintable: true },
    { geometry: dark, material: darkMat, tintable: false },
  ]);
}

const GLB_TINT_RE = /paint|truck_cab|truck_box|shirt/i;

/** GLB scene -> normalized parts (unit box, origin ground centre, forward +z) like buildProceduralModel. */
function glbToParts(root) {
  root.updateMatrixWorld(true);
  // forward = headlight - taillight world position, rotated about Y onto +z (up is +y in these GLBs).
  let head = null; let tail = null;
  root.traverse((o) => {
    if (/head/i.test(o.name) && !head) head = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    if (/tail|brake/i.test(o.name) && !tail) tail = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
  });
  const rot = new THREE.Matrix4();
  if (head && tail) {
    const f = head.sub(tail);
    rot.makeRotationY(-Math.atan2(f.x, f.z)); // yaw of f about +y, undone
  }
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry.clone();
    geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rot, o.matrixWorld));
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const tintable = GLB_TINT_RE.test(mat.name || '');
    const material = mat.clone();
    if (tintable) material.color.set(0xffffff); // instance colour = class colour, undiluted
    parts.push({ geometry, material, tintable });
  });
  if (!parts.length) throw new Error('no meshes');
  return normalizeParts(parts);
}

function buildGhostGeometryFromParts(parts) {
  return mergeGeometries(parts.map((p) => p.geometry));
}

function makeSkyTexture() {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 4; cv.height = 128;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0.0, '#1e2734');
  g.addColorStop(0.45, '#2b3748');
  g.addColorStop(0.68, '#3f4f63');
  g.addColorStop(0.76, '#323f50');
  g.addColorStop(1.0, '#212832');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeGroundGridTexture() {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = SCENE_COLORS.ground;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = SCENE_COLORS.groundGrid;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 126, 126);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ================================================================================================ shared ModelBank (procedural only)

class ModelBank {
  constructor() {
    this.templates = new Map();
    this.listeners = new Set();
    this.loaded = true;

    this.ghostMaterials = GHOST_OPACITIES.map((op) => new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: op,
      depthWrite: false,
    }));
    this.recordedGhostMaterial = new THREE.MeshLambertMaterial({
      color: new THREE.Color(SCENE_COLORS.egoGhost),
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.hiddenMaterial = new THREE.MeshLambertMaterial({
      color: new THREE.Color(SCENE_COLORS.hidden),
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.shadowGeo = new THREE.PlaneGeometry(1.18, 1.12);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = this._makeShadowMaterial();
    this.skyTexture = makeSkyTexture();
    this.groundTexture = makeGroundGridTexture();

    for (const k of [...MODEL_KEYS, 'hazard']) {
      const parts = buildProceduralModel(k);
      this.templates.set(k, { parts, ghostGeo: buildGhostGeometryFromParts(parts), isGlb: false });
    }
  }

  _makeShadowMaterial() {
    let map = null;
    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas');
      cv.width = 64; cv.height = 64;
      const ctx = cv.getContext('2d');
      if (ctx) {
        const grad = ctx.createRadialGradient(32, 32, 6, 32, 32, 30);
        grad.addColorStop(0, 'rgba(0,0,0,0.58)');
        grad.addColorStop(0.65, 'rgba(0,0,0,0.24)');
        grad.addColorStop(1, 'rgba(0,0,0,0.0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 64, 64);
        map = new THREE.CanvasTexture(cv);
      }
    }
    return new THREE.MeshBasicMaterial({
      color: 0x000000,
      map,
      transparent: true,
      opacity: map ? 0.85 : 0.32,
      depthWrite: false,
    });
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Swap procedural templates for GLB models (async). A failed GLB keeps procedural + one console.warn. */
  async loadAll() {
    let GLTFLoader;
    try { ({ GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')); } catch (e) {
      console.warn('[scene3d] GLTFLoader unavailable, procedural models kept', e); return;
    }
    const loader = new GLTFLoader();
    await Promise.all(MODEL_KEYS.map(async (key) => {
      try {
        const gltf = await loader.loadAsync(`/vdrisafe.io/static/models/${key}.glb`);
        const parts = glbToParts(gltf.scene);
        this.templates.set(key, { parts, ghostGeo: buildGhostGeometryFromParts(parts), isGlb: true });
      } catch (e) {
        console.warn(`[scene3d] GLB '${key}' failed, procedural kept:`, e && e.message ? e.message : e);
      }
    }));
    this.loaded = true;
    for (const fn of this.listeners) { try { fn(); } catch (e) { console.warn('[scene3d] model listener', e); } }
  }

  get(key) {
    return this.templates.get(key) || this.templates.get('car');
  }
}

export const sharedModelBank = new ModelBank();
sharedModelBank.loadAll();

// ================================================================================================ ribbon / mesh helpers

function writeRibbonTriangles(arr, offset, pts, halfW, y) {
  let o = offset;
  const n = pts.length;
  for (let i = 0; i + 1 < n; i++) {
    const x0 = pts[i][0], z0 = pts[i][1];
    const x1 = pts[i + 1][0], z1 = pts[i + 1][1];
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const nx = (-dz / len) * halfW, nz = (dx / len) * halfW;
    if (o + 18 > arr.length) break;
    arr[o++] = x0 + nx; arr[o++] = y; arr[o++] = z0 + nz;
    arr[o++] = x0 - nx; arr[o++] = y; arr[o++] = z0 - nz;
    arr[o++] = x1 + nx; arr[o++] = y; arr[o++] = z1 + nz;
    arr[o++] = x0 - nx; arr[o++] = y; arr[o++] = z0 - nz;
    arr[o++] = x1 - nx; arr[o++] = y; arr[o++] = z1 - nz;
    arr[o++] = x1 + nx; arr[o++] = y; arr[o++] = z1 + nz;
  }
  return o;
}

function buildPolylineRibbonGeo(polylines, halfW, y, dashed = false, dashLen = 3.0, gapLen = 3.0) {
  const verts = [];
  const pushQuad = (x0, z0, x1, z1, hw) => {
    const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz);
    if (L < 1e-4) return;
    const nx = (-dz / L) * hw, nz = (dx / L) * hw;
    verts.push(
      x0 + nx, y, z0 + nz, x0 - nx, y, z0 - nz, x1 + nx, y, z1 + nz,
      x0 - nx, y, z0 - nz, x1 - nx, y, z1 - nz, x1 + nx, y, z1 + nz,
    );
  };
  for (const pts of polylines) {
    if (!pts || pts.length < 2) continue;
    if (!dashed) {
      for (let i = 0; i + 1 < pts.length; i++) pushQuad(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], halfW);
    } else {
      let acc = 0;
      const period = dashLen + gapLen;
      for (let i = 0; i + 1 < pts.length; i++) {
        const x0 = pts[i][0], z0 = pts[i][1], x1 = pts[i + 1][0], z1 = pts[i + 1][1];
        const segLen = Math.hypot(x1 - x0, z1 - z0);
        if (segLen < 1e-4) continue;
        let s = 0;
        while (s < segLen) {
          const phase = acc % period;
          const inDash = phase < dashLen;
          const rem = inDash ? dashLen - phase : period - phase;
          const step = Math.min(rem, segLen - s);
          if (inDash && step > 0.05) {
            const t0 = s / segLen, t1 = (s + step) / segLen;
            pushQuad(x0 + (x1 - x0) * t0, z0 + (z1 - z0) * t0, x0 + (x1 - x0) * t1, z0 + (z1 - z0) * t1, halfW);
          }
          s += step;
          acc += step;
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function offsetPolyline2D(pts, off) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(pts.length - 1, i + 1)];
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
    const L = Math.hypot(dx, dz) || 1;
    out.push([pts[i][0] + (dz / L) * off, pts[i][1] - (dx / L) * off]);
  }
  return out;
}

function buildLoftedAsphaltGeo(pairs, y = 0.0) {
  const verts = [];
  const sampleAt = (poly, u) => {
    const idx = u * (poly.length - 1);
    const i0 = Math.min(poly.length - 2, Math.floor(idx));
    const t = idx - i0;
    return [poly[i0][0] + (poly[i0 + 1][0] - poly[i0][0]) * t, poly[i0][1] + (poly[i0 + 1][1] - poly[i0][1]) * t];
  };
  for (const { left, right } of pairs) {
    const steps = Math.max(left.length, right.length, 4);
    for (let i = 0; i < steps - 1; i++) {
      const u0 = i / (steps - 1), u1 = (i + 1) / (steps - 1);
      const l0 = sampleAt(left, u0), r0 = sampleAt(right, u0);
      const l1 = sampleAt(left, u1), r1 = sampleAt(right, u1);
      verts.push(
        l0[0], y, l0[1], r0[0], y, r0[1], l1[0], y, l1[1],
        r0[0], y, r0[1], r1[0], y, r1[1], l1[0], y, l1[1],
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function createDynamicMesh(maxFloats, material, renderOrder = 0) {
  const arr = new Float32Array(maxFloats);
  const geo = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(arr, 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', attr);
  geo.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  return { mesh, arr, geo, attr };
}

function actorTintHex(a, isHot, isFocus) {
  if (isHot) return SCENE_COLORS.red;
  if (isFocus) return SCENE_COLORS.amber;
  if (a.parked) return SCENE_COLORS.parked;
  switch (a.cls) {
    case 'motorcycle':
    case 'bicycle':
    case 'tricycle':
      return SCENE_COLORS.actorMoto;
    case 'truck':
      return SCENE_COLORS.actorTruck;
    case 'bus':
      return SCENE_COLORS.actorBus;
    case 'person':
      return SCENE_COLORS.actorPed;
    case 'ambulance':
      return SCENE_COLORS.actorAmbulance;
    case 'hazard':
      return SCENE_COLORS.actorHazard;
    default:
      return SCENE_COLORS.actorCar;
  }
}

// ================================================================================================ Scene3D

export class Scene3D {
  constructor(scene, egoRoot) {
    this.scene = scene;
    this.egoRoot = egoRoot;
    this.mode = 'dashcam3d';
    this.hasMapRoad = false;
    this.roadFrames = null;
    this.lastFallbackIdx = -1;
    this._hideSelf = false;
    this._hideRecordedGhost = false;

    // Bright, readable dusk-slate atmosphere & 3-point lighting for clear 0-60 m figure-ground separation
    this.meshFog = new THREE.Fog(SCENE_COLORS.fog, 68, 170);
    this.scene.fog = this.meshFog;
    this.hemi = new THREE.HemisphereLight('#eaf2fc', '#3b4656', 1.48);
    this.scene.add(this.hemi);
    this.keyLight = new THREE.DirectionalLight('#fffaf0', 1.55);
    this.keyLight.position.set(-22, 42, -16);
    this.scene.add(this.keyLight);
    this.rimLight = new THREE.DirectionalLight('#a6c9f2', 0.68);
    this.rimLight.position.set(26, 20, 30);
    this.scene.add(this.rimLight);

    // Master group for real 3D mesh modes (hidden in 'lidar' mode)
    this.root = new THREE.Group();
    this.egoRoot.add(this.root);

    // Sky horizon dome (subtle gradient backdrop so dashcam never feels like a pitch-black void)
    const skyGeo = new THREE.SphereGeometry(210, 20, 12);
    const skyMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: sharedModelBank.skyTexture,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.renderOrder = -40;
    this.root.add(this.skyDome);

    // Ground horizon plane with subtle 10 m spatial grid for clear depth perception
    const groundGeo = new THREE.PlaneGeometry(360, 360);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshLambertMaterial({
      color: sharedModelBank.groundTexture ? 0xffffff : new THREE.Color(SCENE_COLORS.ground),
      map: sharedModelBank.groundTexture,
    });
    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.position.y = -0.05;
    this.ground.renderOrder = RO.GROUND;
    this.root.add(this.ground);

    // Subtle distance range arcs on road (15 m / 30 m / 50 m) for depth context
    this._initRangeArcs();

    // Road groups (static map road transformed per frame; dynamic fallback road when !road.available)
    this.mapRoadGroup = new THREE.Group();
    this.root.add(this.mapRoadGroup);
    this.fallbackRoadGroup = new THREE.Group();
    this.root.add(this.fallbackRoadGroup);
    this._initFallbackRoadMeshes();

    // Actor instanced pools + ego meshes + contact shadows + 4D ghost pools
    this.actorGroup = new THREE.Group();
    this.root.add(this.actorGroup);
    this.ghostGroup = new THREE.Group();
    this.root.add(this.ghostGroup);
    this.pools = new Map();
    this.ghostPools = new Map();
    this.hiddenPools = new Map();
    this.egoSolidGroup = new THREE.Group();
    this.egoGhostGroup = new THREE.Group();
    this.root.add(this.egoSolidGroup);
    this.root.add(this.egoGhostGroup);
    this.shadowPool = new THREE.InstancedMesh(sharedModelBank.shadowGeo, sharedModelBank.shadowMat, 260);
    this.shadowPool.frustumCulled = false;
    this.shadowPool.count = 0;
    this.shadowPool.renderOrder = RO.SHADOW;
    this.root.add(this.shadowPool);

    this._rebuildAllPools();
    this._unsubModels = sharedModelBank.subscribe(() => this._rebuildAllPools());

    // In-scene telemetry overlays (braking stop zone UNDER actors, distance line, threat halo/leader, conflict marker, 4D ribbons)
    this.overlayGroup = new THREE.Group();
    this.root.add(this.overlayGroup);
    this.layer4D = new THREE.Group();
    this.root.add(this.layer4D);
    this._initOverlays();

    // Reusable scratch objects (zero per-frame allocations)
    this._mat4 = new THREE.Matrix4();
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._scl = new THREE.Vector3();
    this._yAxis = new THREE.Vector3(0, 1, 0);
    this._zAxis = new THREE.Vector3(0, 0, 1);
    this._qRoll = new THREE.Quaternion();
    this._col = new THREE.Color();
    this._white = new THREE.Color('#ffffff');
    this.onAssetReady = null;
  }

  _initRangeArcs() {
    const pts = [];
    for (const r of [15, 30, 50]) {
      const steps = 36;
      const aMin = -Math.PI * 0.38, aMax = Math.PI * 0.38;
      for (let i = 0; i < steps; i++) {
        const a0 = aMin + (aMax - aMin) * (i / steps);
        const a1 = aMin + (aMax - aMin) * ((i + 1) / steps);
        pts.push(r * Math.sin(a0), 0.008, r * Math.cos(a0), r * Math.sin(a1), 0.008, r * Math.cos(a1));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({ color: new THREE.Color('#4d5b6d'), transparent: true, opacity: 0.32, depthWrite: false });
    this.rangeArcs = new THREE.LineSegments(geo, mat);
    this.rangeArcs.renderOrder = RO.LANE;
    this.root.add(this.rangeArcs);
  }

  _initFallbackRoadMeshes() {
    const mkMat = (c, op = 1.0) => new THREE.MeshBasicMaterial({
      color: new THREE.Color(c),
      side: THREE.DoubleSide,
      transparent: op < 1,
      opacity: op,
      depthWrite: op >= 1,
    });
    this.fbAsphalt = createDynamicMesh(3600, new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.asphalt), side: THREE.DoubleSide }), RO.ASPHALT);
    this.fbSidewalk = createDynamicMesh(7200, new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.sidewalk), side: THREE.DoubleSide }), RO.ASPHALT);
    this.fbCurbs = createDynamicMesh(7200, new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.curb), side: THREE.DoubleSide }), RO.CURB);
    this.fbEdgeLines = createDynamicMesh(7200, mkMat(SCENE_COLORS.laneWhite, 0.85), RO.LANE);
    this.fbCentreLine = createDynamicMesh(3600, mkMat(SCENE_COLORS.laneYellow, 0.92), RO.LANE);
    for (const d of [this.fbSidewalk, this.fbAsphalt, this.fbCurbs, this.fbEdgeLines, this.fbCentreLine]) {
      this.fallbackRoadGroup.add(d.mesh);
    }
  }

  _initOverlays() {
    const groundOverlayMat = (c, op = 1) => new THREE.MeshBasicMaterial({
      color: new THREE.Color(c),
      side: THREE.DoubleSide,
      transparent: op < 1,
      opacity: op,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    // Braking stop zone painted flat on the road STRICTLY UNDER actors (renderOrder = RO.STOP_ZONE < RO.ACTOR)
    this.stopZoneFill = createDynamicMesh(3600, groundOverlayMat(SCENE_COLORS.teal, 0.14), RO.STOP_ZONE);
    this.stopZoneRails = createDynamicMesh(7200, groundOverlayMat(SCENE_COLORS.teal, 0.56), RO.STOP_ZONE);
    this.stopZoneBar = createDynamicMesh(1800, groundOverlayMat(SCENE_COLORS.teal, 0.72), RO.STOP_ZONE);
    this.overlayGroup.add(this.stopZoneFill.mesh, this.stopZoneRails.mesh, this.stopZoneBar.mesh);

    // Live distance line + compact endpoints to nearest MOVING actor (also rendered cleanly on road level)
    this.distLine = createDynamicMesh(36, groundOverlayMat(SCENE_COLORS.green, 0.88), RO.PLAN_RIBBON);
    const capGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.16, 12);
    this.distCapMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(SCENE_COLORS.green), transparent: true, opacity: 0.9, depthWrite: false });
    this.distCapA = new THREE.Mesh(capGeo, this.distCapMat);
    this.distCapB = new THREE.Mesh(capGeo, this.distCapMat);
    this.distCapA.renderOrder = RO.PLAN_RIBBON;
    this.distCapB.renderOrder = RO.PLAN_RIBBON;
    this.distCapA.visible = false;
    this.distCapB.visible = false;
    this.overlayGroup.add(this.distLine.mesh, this.distCapA, this.distCapB);

    // Threat focus ground halo ring + subtle vertical leader line to label
    const haloGeo = new THREE.RingGeometry(0.86, 1.08, 32);
    haloGeo.rotateX(-Math.PI / 2);
    this.threatHalo = new THREE.Mesh(haloGeo, groundOverlayMat(SCENE_COLORS.amber, 0.85));
    this.threatHalo.position.y = 0.025;
    this.threatHalo.renderOrder = RO.PLAN_RIBBON;
    this.threatHalo.visible = false;
    this.overlayGroup.add(this.threatHalo);

    const leaderGeo = new THREE.BufferGeometry();
    leaderGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
    this.threatLeaderMat = new THREE.LineBasicMaterial({ color: new THREE.Color(SCENE_COLORS.red), transparent: true, opacity: 0.85 });
    this.threatLeader = new THREE.Line(leaderGeo, this.threatLeaderMat);
    this.threatLeader.visible = false;
    this.threatLeader.renderOrder = RO.BEACON;
    this.overlayGroup.add(this.threatLeader);

    // Handled ego narrow planned trajectory ribbon (trimmed ahead of front bumper in dashcam3d)
    this.planRibbon = createDynamicMesh(2400, groundOverlayMat(SCENE_COLORS.teal, 0.48), RO.PLAN_RIBBON);
    this.overlayGroup.add(this.planRibbon.mesh);

    // Threat actor predicted path ribbon (shown subtly in dashcam3d & orbit360 too, brighter in 4d)
    this.threatPathRibbon = createDynamicMesh(2400, groundOverlayMat(SCENE_COLORS.amber, 0.65), RO.ROAD_OVERLAY);
    this.overlayGroup.add(this.threatPathRibbon.mesh);

    // Conflict ground rings (visible in ALL 3D modes whenever conflict_point is active)
    this.conflictRings = new THREE.Group();
    this.conflictMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(SCENE_COLORS.red),
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const r1 = new THREE.RingGeometry(0.68, 0.88, 36); r1.rotateX(-Math.PI / 2);
    const r2 = new THREE.RingGeometry(1.15, 1.32, 36); r2.rotateX(-Math.PI / 2);
    const m1 = new THREE.Mesh(r1, this.conflictMat); m1.renderOrder = RO.PLAN_RIBBON;
    const m2 = new THREE.Mesh(r2, this.conflictMat); m2.renderOrder = RO.PLAN_RIBBON;
    this.conflictRings.add(m1, m2);
    this.conflictRings.position.y = 0.022;
    this.conflictRings.visible = false;
    this.overlayGroup.add(this.conflictRings);

    // 4D path ribbons (normal & ego & threat) + uncertainty band + vertical conflict beacon pillar
    this.ribbon4DNormal = createDynamicMesh(9000, groundOverlayMat(SCENE_COLORS.ghostOther, 0.45), RO.ROAD_OVERLAY);
    this.ribbon4DEgo = createDynamicMesh(2400, groundOverlayMat(SCENE_COLORS.egoSolid, 0.62), RO.ROAD_OVERLAY);
    this.ribbon4DThreat = createDynamicMesh(2400, groundOverlayMat(SCENE_COLORS.red, 0.82), RO.ROAD_OVERLAY);
    this.band4D = createDynamicMesh(3600, groundOverlayMat(SCENE_COLORS.amber, 0.16), RO.ROAD_OVERLAY);
    this.layer4D.add(this.ribbon4DNormal.mesh, this.ribbon4DEgo.mesh, this.ribbon4DThreat.mesh, this.band4D.mesh);

    this.conflictPillarMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(SCENE_COLORS.red),
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pillar = new THREE.CylinderGeometry(0.14, 0.40, 2.7, 16, 1, true);
    pillar.translate(0, 1.35, 0);
    this.conflictPillar = new THREE.Mesh(pillar, this.conflictPillarMat);
    this.conflictPillar.position.y = 0.03;
    this.conflictPillar.renderOrder = RO.BEACON;
    this.conflictPillar.visible = false;
    this.layer4D.add(this.conflictPillar);
  }

  _rebuildAllPools() {
    for (const k of [...MODEL_KEYS, 'hazard']) this._rebuildKeyPool(k);
    this._rebuildEgoMeshes();
  }

  _rebuildKeyPool(key) {
    const tpl = sharedModelBank.get(key);
    for (const im of this.pools.get(key) || []) this.actorGroup.remove(im);
    for (const im of this.ghostPools.get(key) || []) this.ghostGroup.remove(im);
    if (this.hiddenPools.has(key)) this.actorGroup.remove(this.hiddenPools.get(key));

    const cap = POOL_CAPACITY[key] || 32;
    const partMeshes = tpl.parts.map((p) => {
      const im = new THREE.InstancedMesh(p.geometry, p.material, cap);
      im.frustumCulled = false;
      im.count = 0;
      im.renderOrder = RO.ACTOR;
      im.userData.tintable = p.tintable;
      this.actorGroup.add(im);
      return im;
    });
    this.pools.set(key, partMeshes);

    const gCap = GHOST_POOL_CAPACITY[key] || 16;
    const gMeshes = sharedModelBank.ghostMaterials.map((mat) => {
      const im = new THREE.InstancedMesh(tpl.ghostGeo, mat, gCap);
      im.frustumCulled = false;
      im.count = 0;
      im.renderOrder = RO.GHOST;
      this.ghostGroup.add(im);
      return im;
    });
    this.ghostPools.set(key, gMeshes);

    const hIm = new THREE.InstancedMesh(tpl.ghostGeo, sharedModelBank.hiddenMaterial, cap);
    hIm.frustumCulled = false;
    hIm.count = 0;
    hIm.renderOrder = RO.GHOST;
    this.actorGroup.add(hIm);
    this.hiddenPools.set(key, hIm);
  }

  _rebuildEgoMeshes() {
    while (this.egoSolidGroup.children.length) this.egoSolidGroup.remove(this.egoSolidGroup.children[0]);
    while (this.egoGhostGroup.children.length) this.egoGhostGroup.remove(this.egoGhostGroup.children[0]);

    const tpl = sharedModelBank.get('ego');
    const egoBodyMat = makeStandardMat(SCENE_COLORS.egoSolid, 0.36, 0.25);
    for (const p of tpl.parts) {
      const mat = p.tintable ? egoBodyMat : p.material;
      const m = new THREE.Mesh(p.geometry, mat);
      m.scale.set(EGO_DIMS.w, EGO_DIMS.h, EGO_DIMS.l);
      m.renderOrder = RO.ACTOR;
      this.egoSolidGroup.add(m);
    }

    const ghostMesh = new THREE.Mesh(tpl.ghostGeo, sharedModelBank.recordedGhostMaterial);
    ghostMesh.scale.set(EGO_DIMS.w, EGO_DIMS.h, EGO_DIMS.l);
    ghostMesh.renderOrder = RO.GHOST;
    this.egoGhostGroup.add(ghostMesh);
  }

  /** Pre-build static map road once per episode in world (x, z); fallback builds dynamically from ego path. */
  setRoad(road, frames) {
    while (this.mapRoadGroup.children.length) {
      const c = this.mapRoadGroup.children[0];
      this.mapRoadGroup.remove(c);
      if (c.geometry) c.geometry.dispose();
    }
    this.roadFrames = frames || null;
    this.lastFallbackIdx = -1;
    this.hasMapRoad = !!(road && road.available && Array.isArray(road.lines) && road.lines.length > 0);
    this.mapRoadGroup.visible = this.hasMapRoad;
    this.fallbackRoadGroup.visible = !this.hasMapRoad;

    if (!this.hasMapRoad) return;

    const lines = road.lines;
    const edges = lines.filter((l) => l.kind === 'edge').map((l) => l.pts);
    const centres = lines.filter((l) => l.kind === 'centre').map((l) => l.pts);
    const dividers = lines.filter((l) => l.kind === 'divider').map((l) => l.pts);

    const pairs = pairRoadEdges(lines);
    if (pairs.length) {
      const asphaltGeo = buildLoftedAsphaltGeo(pairs, 0.0);
      const asphaltMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.asphalt), side: THREE.DoubleSide });
      const m = new THREE.Mesh(asphaltGeo, asphaltMat);
      m.renderOrder = RO.ASPHALT;
      this.mapRoadGroup.add(m);
    }

    if (frames && frames.length >= 2) {
      const egoWorld = [];
      for (let k = 0; k < frames.length; k += 2) {
        const e = frames[k]?.ego;
        if (e && e.x != null && e.z != null) egoWorld.push([e.x, e.z]);
      }
      if (egoWorld.length >= 2) {
        const padGeo = buildPolylineRibbonGeo([egoWorld], 5.6, -0.014, false);
        const padMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.asphaltUnder), side: THREE.DoubleSide });
        const m = new THREE.Mesh(padGeo, padMat);
        m.renderOrder = RO.ASPHALT;
        this.mapRoadGroup.add(m);
      }
    }

    if (edges.length) {
      // Sidewalk strips flanking road edges for clearer urban corridor framing
      const walkGeo = buildPolylineRibbonGeo(edges, 1.35, -0.008, false);
      const walkMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.sidewalk), side: THREE.DoubleSide });
      const wm = new THREE.Mesh(walkGeo, walkMat);
      wm.renderOrder = RO.ASPHALT - 1;
      this.mapRoadGroup.add(wm);

      const curbGeo = buildPolylineRibbonGeo(edges, 0.22, 0.006, false);
      const curbMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(SCENE_COLORS.curb), side: THREE.DoubleSide });
      const cm = new THREE.Mesh(curbGeo, curbMat);
      cm.renderOrder = RO.CURB;
      this.mapRoadGroup.add(cm);

      const edgeGeo = buildPolylineRibbonGeo(edges, 0.068, 0.011, false);
      const edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(SCENE_COLORS.laneWhite), side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false });
      const em = new THREE.Mesh(edgeGeo, edgeMat);
      em.renderOrder = RO.LANE;
      this.mapRoadGroup.add(em);
    }
    if (centres.length) {
      const centreGeo = buildPolylineRibbonGeo(centres, 0.075, 0.012, false);
      const centreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(SCENE_COLORS.laneYellow), side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false });
      const m = new THREE.Mesh(centreGeo, centreMat);
      m.renderOrder = RO.LANE;
      this.mapRoadGroup.add(m);
    }
    if (dividers.length) {
      const divGeo = buildPolylineRibbonGeo(dividers, 0.062, 0.011, true, 3.0, 3.0);
      const divMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(SCENE_COLORS.laneDash), side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false });
      const m = new THREE.Mesh(divGeo, divMat);
      m.renderOrder = RO.LANE;
      this.mapRoadGroup.add(m);
    }
  }

  _updateRoadTransform(frame, frames, idx) {
    if (this.hasMapRoad) {
      const e = frame?.ego;
      if (e && e.x != null && e.z != null && e.yaw != null) {
        const c = Math.cos(e.yaw), s = Math.sin(e.yaw);
        this.mapRoadGroup.rotation.set(0, -e.yaw, 0);
        this.mapRoadGroup.position.set(-e.x * c + e.z * s, 0, -e.x * s - e.z * c);
      }
      return;
    }
    if (idx === this.lastFallbackIdx && idx >= 0) return;
    this.lastFallbackIdx = idx;
    const center = buildFallbackRoadPolyline(frames || this.roadFrames, idx);
    const halfW = 3.8;
    const leftEdge = offsetPolyline2D(center, -halfW);
    const rightEdge = offsetPolyline2D(center, halfW);
    const leftCurb = offsetPolyline2D(center, -(halfW + 0.18));
    const rightCurb = offsetPolyline2D(center, halfW + 0.18);
    const leftWalk = offsetPolyline2D(center, -(halfW + 1.25));
    const rightWalk = offsetPolyline2D(center, halfW + 1.25);

    const setDyn = (d, nFloats) => {
      d.attr.needsUpdate = true;
      d.geo.setDrawRange(0, Math.floor(nFloats / 3));
    };

    setDyn(this.fbAsphalt, writeRibbonTriangles(this.fbAsphalt.arr, 0, center, halfW, 0.0));
    let oS = writeRibbonTriangles(this.fbSidewalk.arr, 0, leftWalk, 1.05, 0.015);
    oS = writeRibbonTriangles(this.fbSidewalk.arr, oS, rightWalk, 1.05, 0.015);
    setDyn(this.fbSidewalk, oS);
    let oC = writeRibbonTriangles(this.fbCurbs.arr, 0, leftCurb, 0.18, 0.025);
    oC = writeRibbonTriangles(this.fbCurbs.arr, oC, rightCurb, 0.18, 0.025);
    setDyn(this.fbCurbs, oC);
    let oE = writeRibbonTriangles(this.fbEdgeLines.arr, 0, leftEdge, 0.07, 0.011);
    oE = writeRibbonTriangles(this.fbEdgeLines.arr, oE, rightEdge, 0.07, 0.011);
    setDyn(this.fbEdgeLines, oE);
    setDyn(this.fbCentreLine, writeRibbonTriangles(this.fbCentreLine.arr, 0, center, 0.075, 0.012));
  }

  setMode(mode) {
    this.mode = mode;
    const isLidar = mode === 'lidar';
    this.root.visible = !isLidar;
    this.layer4D.visible = mode === '4d';
    this.ghostGroup.visible = mode === '4d';
  }

  setSelfEgoHidden(hideSolid, hideRecordedGhost = false) {
    this._hideSelf = !!hideSolid;
    this._hideRecordedGhost = !!hideRecordedGhost;
    this.egoSolidGroup.visible = !this._hideSelf;
    this.egoGhostGroup.visible = this._hasGhostEgo && !this._hideRecordedGhost;
  }

  _composeMatrix(cx, baseY, cz, yaw, w, h, l, yawOff = 0, crashed = false) {
    this._pos.set(cx, baseY, cz);
    this._quat.setFromAxisAngle(this._yAxis, yaw + yawOff);
    if (crashed) {
      this._qRoll.setFromAxisAngle(this._zAxis, Math.PI * 0.42);
      this._quat.multiply(this._qRoll);
      this._pos.y = Math.max(0.05, baseY + w * 0.35);
    }
    this._scl.set(w, h, l);
    this._mat4.compose(this._pos, this._quat, this._scl);
    return this._mat4;
  }

  /** Update all 3D meshes, stop zone, nearest moving distance line, threat/conflict labels, and 4D ghosts for this frame. */
  update(frame, row, opt = {}) {
    const labels = [];
    const idx = opt.frameIdx ?? frame?.idx ?? 0;
    const frames = opt.frames || this.roadFrames;
    this._updateRoadTransform(frame, frames, idx);

    const hideModel = !!opt.hideModel;
    const hotId = row && !hideModel && row.p != null && row.p >= 0.15 ? row.actor_id : null;
    const focusId = row && !hideModel ? (row.actor_id ?? opt.threatId ?? null) : null;

    const handled = opt.handled || null;
    const activePose = handled?.pose || [0, 0, 0];
    const activeSpeed = handled?.v != null ? handled.v : (frame?.ego?.speed ?? 0);
    const yawRate = estimateEgoYawRate(frames, idx);
    const showBothEgos = !!opt.showBothEgos || !!handled;
    const isDash = this.mode === 'dashcam3d';

    // Solid ego placement; in dashcam3d strictly hide any ego near/behind the driver camera
    const solidPose = opt.solidEgoPose || activePose;
    const hideSolidFinal = this._hideSelf || (isDash && shouldHideDashcamEgo(solidPose, activePose));
    this.egoSolidGroup.position.set(solidPose[0], 0, solidPose[1]);
    this.egoSolidGroup.rotation.set(0, solidPose[2] + (MODEL_YAW_OFFSET.ego || 0), 0);
    this.egoSolidGroup.visible = !hideSolidFinal;

    // Recorded ego translucent grey ghost when handled ego is shown alongside recorded ego
    const ghostPose = opt.ghostEgoPose !== undefined ? opt.ghostEgoPose : (handled ? [0, 0, 0] : null);
    const sep = ghostPose ? Math.hypot(solidPose[0] - ghostPose[0], solidPose[1] - ghostPose[1]) : 0;
    const hideGhostFinal = this._hideRecordedGhost || (isDash && shouldHideDashcamEgo(ghostPose, activePose));
    this._hasGhostEgo = Boolean(showBothEgos && ghostPose && (!isDash || sep > 2.6));
    if (this._hasGhostEgo) {
      this.egoGhostGroup.position.set(ghostPose[0], 0, ghostPose[1]);
      this.egoGhostGroup.rotation.set(0, ghostPose[2] + (MODEL_YAW_OFFSET.ego || 0), 0);
    }
    this.egoGhostGroup.visible = this._hasGhostEgo && !hideGhostFinal;

    const counts = {};
    const hidCounts = {};
    for (const k of [...MODEL_KEYS, 'hazard']) {
      counts[k] = 0;
      hidCounts[k] = 0;
    }
    let shadowCount = 0;
    const addShadow = (cx, cz, yaw, w, l) => {
      if (shadowCount >= this.shadowPool.instanceMatrix.count) return;
      this._composeMatrix(cx, 0.018, cz, yaw, w, 1, l);
      this.shadowPool.setMatrixAt(shadowCount++, this._mat4);
    };
    if (!hideSolidFinal) addShadow(solidPose[0], solidPose[1], solidPose[2], EGO_DIMS.w, EGO_DIMS.l);

    const activeEgoBox = { x: activePose[0], z: activePose[1], yaw: activePose[2], w: EGO_DIMS.w, l: EGO_DIMS.l };
    let threatActor = null;
    for (const a of frame?.seen || []) {
      if (!a || !a.c || !a.d) continue;
      const key = CLASS_TO_MODEL[a.cls] || 'car';
      const meshes = this.pools.get(key);
      if (!meshes) continue;
      const cap = POOL_CAPACITY[key] || 32;
      if (counts[key] >= cap) continue;
      const slot = counts[key]++;
      const isHot = hotId !== null && a.id === hotId;
      const isFocus = focusId !== null && a.id === focusId;
      if (isFocus) threatActor = a;

      const baseY = Math.max(0, a.c[1] - a.d[1] * 0.5);
      const m = this._composeMatrix(a.c[0], baseY, a.c[2], a.yaw || 0, a.d[0], a.d[1], a.d[2], MODEL_YAW_OFFSET[key] || 0, !!a.crash);
      const tint = actorTintHex(a, isHot, isFocus);
      this._col.set(tint);

      for (const im of meshes) {
        im.setMatrixAt(slot, m);
        im.setColorAt(slot, im.userData.tintable ? this._col : this._white);
      }
      addShadow(a.c[0], a.c[2], a.yaw || 0, a.d[0], a.d[2]);

      // Always show concise threat/focus actor label (class #id · speed · distance) across ALL 3D modes including Dashcam 3D
      if (isFocus) {
        const vel = actorVelocityEgo(a, opt.speeds, frame?.trails);
        const spVal = opt.speeds?.get(a.id) ?? vel.speed;
        const spTxt = spVal != null ? (spVal < MOVING_SPEED_MPS ? 'TĨNH' : `${(spVal * 3.6).toFixed(0)} km/h`) : '—';
        const hit = closestPointsOBB(activeEgoBox, { x: a.c[0], z: a.c[2], yaw: a.yaw || 0, w: a.d[0], l: a.d[2] });
        const lift = isDash ? 0.55 : 1.35;
        labels.push({
          p: new THREE.Vector3(a.c[0], baseY + a.d[1] + lift, a.c[2]),
          cls: isHot ? 'hot lead' : 'focus lead',
          priority: 1,
          pinEdge: isDash,
          html: `${clsVi(a.cls)} #${a.id} · ${spTxt} · cách ${hit.dist.toFixed(1)} m`,
        });
      }

      if (a.parent != null) {
        labels.push({
          p: new THREE.Vector3(a.c[0], baseY + a.d[1] + 0.35, a.c[2]),
          cls: 'hid',
          priority: 4,
          html: `người văng khỏi xe máy #${a.parent}`,
        });
      }

      // Layer E: LiDAR measurement error labels
      const measItem = opt.meas && opt.meas.get(a.id);
      if (measItem) {
        const tag = measItem.ok === null ? '<span class="out">ngoài dải</span>' : measItem.ok ? 'đạt' : '<span class="bad">vượt</span>';
        const lt = measItem.lat_ok ? '' : ' <span class="bad">ngang vượt</span>';
        labels.push({
          p: new THREE.Vector3(a.c[0], baseY, a.c[2]),
          cls: measItem.ok === false || !measItem.lat_ok ? 'hot' : '',
          priority: 5,
          below: true,
          html: `${measItem.r_meas.toFixed(2)} m ${measItem.err >= 0 ? '+' : ''}${measItem.err.toFixed(2)} ${tag}${lt}`,
        });
      }
    }

    // Hidden actors (layer H only)
    if (opt.showHidden) {
      for (const a of frame?.hidden || []) {
        if (!a || !a.c || !a.d) continue;
        const key = CLASS_TO_MODEL[a.cls] || 'car';
        const hIm = this.hiddenPools.get(key);
        if (!hIm || hidCounts[key] >= (POOL_CAPACITY[key] || 32)) continue;
        const slot = hidCounts[key]++;
        const baseY = Math.max(0, a.c[1] - a.d[1] * 0.5);
        hIm.setMatrixAt(slot, this._composeMatrix(a.c[0], baseY, a.c[2], a.yaw || 0, a.d[0], a.d[1], a.d[2], MODEL_YAW_OFFSET[key] || 0));
        labels.push({
          p: new THREE.Vector3(a.c[0], baseY + a.d[1] + 0.35, a.c[2]),
          cls: 'hid',
          priority: 5,
          html: `${clsVi(a.cls)} bị che`,
        });
      }
    }

    for (const k of [...MODEL_KEYS, 'hazard']) {
      for (const im of this.pools.get(k) || []) {
        im.count = counts[k];
        if (counts[k] > 0) {
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
        }
      }
      const hIm = this.hiddenPools.get(k);
      if (hIm) {
        hIm.count = hidCounts[k];
        if (hidCounts[k] > 0) hIm.instanceMatrix.needsUpdate = true;
      }
    }
    this.shadowPool.count = shadowCount;
    if (shadowCount > 0) this.shadowPool.instanceMatrix.needsUpdate = true;

    // Threat halo ring + subtle vertical leader stem
    if (threatActor && !hideModel) {
      const rad = Math.max(0.85, Math.hypot(threatActor.d[0], threatActor.d[2]) * 0.58);
      const isHot = threatActor.id === hotId;
      const col = isHot ? SCENE_COLORS.red : SCENE_COLORS.amber;
      this.threatHalo.position.set(threatActor.c[0], 0.025, threatActor.c[2]);
      this.threatHalo.scale.set(rad, rad, 1);
      this.threatHalo.material.color.set(col);
      this.threatHalo.visible = true;

      const baseY = Math.max(0, threatActor.c[1] - threatActor.d[1] * 0.5);
      const topY = baseY + threatActor.d[1];
      const lift = isDash ? 0.52 : 1.3;
      const lPos = this.threatLeader.geometry.getAttribute('position');
      lPos.setXYZ(0, threatActor.c[0], topY, threatActor.c[2]);
      lPos.setXYZ(1, threatActor.c[0], topY + lift, threatActor.c[2]);
      lPos.needsUpdate = true;
      this.threatLeaderMat.color.set(col);
      this.threatLeader.visible = true;
    } else {
      this.threatHalo.visible = false;
      this.threatLeader.visible = false;
    }

    // ---- Braking stop zone painted flat on the road UNDER actors ----
    const stopDistM = computeStopDistanceM(frame, handled, opt.braking, idx);
    const planPts = opt.plan?.pts || null;
    const stopCurve = opt.showStopZone === false ? [] : sampleStopZoneCurve(activePose, stopDistM, yawRate, activeSpeed, handled ? planPts : null);
    const conflictPt = !hideModel && row?.p >= 0.15 ? row.conflict_point : null;
    const intruded = isStopZoneIntruded(stopCurve, frame?.seen, conflictPt, opt.speeds, frame?.trails);
    this._updateStopZone(stopCurve, intruded, stopDistM, activeSpeed, labels);

    // ---- Live distance line + metres to nearest MOVING actor ----
    const nearest = findNearestMovingActor(frame?.seen, activePose, opt.speeds, frame?.trails);
    const shownNearest = isDash ? (nearest.forward || nearest.overall) : nearest.overall;
    this._updateDistanceLine(shownNearest, stopDistM, threatActor?.id ?? null, labels);

    // ---- Handled ego narrow planned trajectory ribbon (strictly ahead of front bumper in dashcam3d) ----
    if (handled && planPts && planPts.length >= 2 && this.mode !== '4d') {
      const trimmed = isDash ? trimPlanPtsAheadOfBumper(planPts, activePose) : planPts;
      if (trimmed.length >= 2) {
        const o = writeRibbonTriangles(this.planRibbon.arr, 0, trimmed, 0.08, 0.016);
        this.planRibbon.attr.needsUpdate = true;
        this.planRibbon.geo.setDrawRange(0, Math.floor(o / 3));
      } else {
        this.planRibbon.geo.setDrawRange(0, 0);
      }
    } else {
      this.planRibbon.geo.setDrawRange(0, 0);
    }

    // ---- Threat predicted path ribbon + conflict point ring & "xung đột sau X s" label (all 3D modes) ----
    if (!hideModel && row?.p >= 0.15 && Array.isArray(row.pred_path) && row.pred_path.length >= 2 && this.mode !== '4d') {
      const riskCol = row.alert ? SCENE_COLORS.red : SCENE_COLORS.amber;
      this.threatPathRibbon.mesh.material.color.set(riskCol);
      const pts = threatActor ? [[threatActor.c[0], threatActor.c[2]], ...row.pred_path] : row.pred_path;
      const oT = writeRibbonTriangles(this.threatPathRibbon.arr, 0, pts, 0.10, 0.015);
      this.threatPathRibbon.attr.needsUpdate = true;
      this.threatPathRibbon.geo.setDrawRange(0, Math.floor(oT / 3));
    } else {
      this.threatPathRibbon.geo.setDrawRange(0, 0);
    }

    if (conflictPt) {
      const [cx, cz] = conflictPt;
      const riskCol = row.alert ? SCENE_COLORS.red : SCENE_COLORS.amber;
      this.conflictMat.color.set(riskCol);
      this.conflictRings.position.set(cx, 0.022, cz);
      this.conflictRings.visible = true;
      labels.push({
        p: new THREE.Vector3(cx, this.mode === '4d' ? 2.85 : 0.25, cz),
        cls: row.alert ? 'hot cp' : 'warn cp',
        priority: 2,
        below: this.mode !== '4d',
        html: row.tta != null ? `xung đột sau ${row.tta.toFixed(1)} s` : 'điểm xung đột',
      });
    } else {
      this.conflictRings.visible = false;
    }

    // ---- 4D Mode: fading future ghost models + paths + conflict pillar ----
    if (this.mode === '4d') {
      this._update4D(frame, row, { egoPose: activePose, egoSpeed: activeSpeed, yawRate, handled, planPts, speeds: opt.speeds, hideModel });
    } else {
      this.conflictPillar.visible = false;
    }

    // In 360° / 4D show recorded ego ghost tag when separated
    if (this._hasGhostEgo && !isDash && sep > 0.6) {
      labels.push({
        p: new THREE.Vector3(ghostPose[0], EGO_DIMS.h + 0.35, ghostPose[1]),
        cls: 'ghost-ego',
        priority: 4,
        html: 'Bản ghi (không xử lý)',
      });
    }

    return {
      labels,
      threatActor,
      telemetry: {
        stopDistM,
        stopZoneIntruded: intruded,
        nearestMoving: nearest.overall,
        nearestForward: nearest.forward,
        activeSpeedMps: activeSpeed,
      },
    };
  }

  _updateStopZone(curve, intruded, stopDistM, activeSpeed, labels) {
    if (!curve || curve.length < 2) {
      this.stopZoneFill.geo.setDrawRange(0, 0);
      this.stopZoneRails.geo.setDrawRange(0, 0);
      this.stopZoneBar.geo.setDrawRange(0, 0);
      return;
    }
    const zoneColor = intruded ? SCENE_COLORS.red : SCENE_COLORS.teal;
    this.stopZoneFill.mesh.material.color.set(zoneColor);
    this.stopZoneRails.mesh.material.color.set(zoneColor);
    this.stopZoneBar.mesh.material.color.set(zoneColor);

    const pts2 = curve.map((p) => [p[0], p[1]]);
    // Narrow lane-matched ego corridor (exact ego width 1.72 m -> halfW = 0.86 m) strictly flat on road
    const halfW = EGO_DIMS.w * 0.5;
    const oFill = writeRibbonTriangles(this.stopZoneFill.arr, 0, pts2, halfW, 0.013);
    this.stopZoneFill.attr.needsUpdate = true;
    this.stopZoneFill.geo.setDrawRange(0, Math.floor(oFill / 3));

    const leftRail = offsetPolyline2D(pts2, -halfW);
    const rightRail = offsetPolyline2D(pts2, halfW);
    let oRail = writeRibbonTriangles(this.stopZoneRails.arr, 0, leftRail, 0.045, 0.016);
    oRail = writeRibbonTriangles(this.stopZoneRails.arr, oRail, rightRail, 0.045, 0.016);
    this.stopZoneRails.attr.needsUpdate = true;
    this.stopZoneRails.geo.setDrawRange(0, Math.floor(oRail / 3));

    const end = curve[curve.length - 1];
    const rx = Math.cos(end[2]), rz = -Math.sin(end[2]);
    const barW = halfW + 0.1;
    const barPts = [
      [end[0] - rx * barW, end[1] - rz * barW],
      [end[0] + rx * barW, end[1] + rz * barW],
    ];
    let oBar = writeRibbonTriangles(this.stopZoneBar.arr, 0, barPts, 0.11, 0.017);
    for (let k = 4; k < curve.length - 2; k += 5) {
      const p = curve[k];
      const cx = Math.cos(p[2]), cz = -Math.sin(p[2]);
      const fx = Math.sin(p[2]), fz = Math.cos(p[2]);
      const tip = [p[0] + fx * 0.38, p[1] + fz * 0.38];
      const lWing = [p[0] - cx * (halfW * 0.65), p[1] - cz * (halfW * 0.65)];
      const rWing = [p[0] + cx * (halfW * 0.65), p[1] + cz * (halfW * 0.65)];
      oBar = writeRibbonTriangles(this.stopZoneBar.arr, oBar, [lWing, tip, rWing], 0.04, 0.016);
    }
    this.stopZoneBar.attr.needsUpdate = true;
    this.stopZoneBar.geo.setDrawRange(0, Math.floor(oBar / 3));

    const txt = activeSpeed < 0.2 ? 'Đã dừng' : `Vùng dừng ${stopDistM.toFixed(1)} m`;
    labels.push({
      p: new THREE.Vector3(end[0], 0.08, end[1]),
      cls: intruded ? 'stop-lbl hot' : 'stop-lbl',
      priority: 4,
      below: true,
      html: txt,
    });
  }

  _updateDistanceLine(item, stopDistM, threatId, labels) {
    if (!item || item.dist > 60) {
      this.distLine.geo.setDrawRange(0, 0);
      this.distCapA.visible = false;
      this.distCapB.visible = false;
      return;
    }
    const danger = item.dist < 3.0 || (item.ahead && stopDistM > 0.5 && item.dist < stopDistM * 0.85 && Math.abs(item.localX) < 2.2);
    const warn = !danger && item.dist < 8.0;
    const colHex = danger ? SCENE_COLORS.red : warn ? SCENE_COLORS.amber : SCENE_COLORS.green;
    this.distLine.mesh.material.color.set(colHex);
    this.distCapMat.color.set(colHex);

    const y = 0.06;
    const o = writeRibbonTriangles(this.distLine.arr, 0, [item.pEgo, item.pActor], 0.045, y);
    this.distLine.attr.needsUpdate = true;
    this.distLine.geo.setDrawRange(0, Math.floor(o / 3));

    this.distCapA.position.set(item.pEgo[0], y, item.pEgo[1]);
    this.distCapB.position.set(item.pActor[0], y, item.pActor[1]);
    this.distCapA.visible = true;
    this.distCapB.visible = true;

    // Avoid duplicating label when threat actor already displays its distance right above it
    if (threatId != null && item.id === threatId && this.mode === 'dashcam3d') return;
    const mx = (item.pEgo[0] + item.pActor[0]) * 0.5;
    const mz = (item.pEgo[1] + item.pActor[1]) * 0.5;
    const distCls = danger ? 'dist-lbl hot' : warn ? 'dist-lbl warn' : 'dist-lbl ok';
    const text = this.mode === 'dashcam3d'
      ? `${item.dist.toFixed(1)} m`
      : `${clsVi(item.cls)} · ${item.dist.toFixed(1)} m`;
    labels.push({ p: new THREE.Vector3(mx, y + 0.35, mz), cls: distCls, priority: 3, html: text });
  }

  _update4D(frame, row, ctx) {
    const { ghosts, paths } = sample4DGhosts(frame, row, ctx);
    const gCounts = {};
    for (const k of [...MODEL_KEYS, 'hazard']) gCounts[k] = [0, 0, 0, 0];

    for (const g of ghosts) {
      const buckets = this.ghostPools.get(g.modelKey);
      if (!buckets) continue;
      const bi = Math.max(0, Math.min(3, g.stepIdx));
      const cap = GHOST_POOL_CAPACITY[g.modelKey] || 16;
      if (gCounts[g.modelKey][bi] >= cap) continue;
      const slot = gCounts[g.modelKey][bi]++;
      const baseY = Math.max(0, g.c[1] - g.d[1] * 0.5);
      const m = this._composeMatrix(g.c[0], baseY, g.c[2], g.yaw, g.d[0], g.d[1], g.d[2], MODEL_YAW_OFFSET[g.modelKey] || 0);
      const im = buckets[bi];
      im.setMatrixAt(slot, m);
      im.setColorAt(slot, this._col.set(g.color));
    }

    for (const k of [...MODEL_KEYS, 'hazard']) {
      const buckets = this.ghostPools.get(k) || [];
      for (let bi = 0; bi < buckets.length; bi++) {
        const c = gCounts[k][bi];
        buckets[bi].count = c;
        if (c > 0) {
          buckets[bi].instanceMatrix.needsUpdate = true;
          if (buckets[bi].instanceColor) buckets[bi].instanceColor.needsUpdate = true;
        }
      }
    }

    let oN = 0, oE = 0, oT = 0;
    for (const p of paths) {
      if (p.isThreat) {
        this.ribbon4DThreat.mesh.material.color.set(p.color);
        oT = writeRibbonTriangles(this.ribbon4DThreat.arr, oT, p.pts, 0.12, 0.024);
      } else if (p.isEgo) {
        this.ribbon4DEgo.mesh.material.color.set(p.color);
        oE = writeRibbonTriangles(this.ribbon4DEgo.arr, oE, p.pts, 0.12, 0.022);
      } else {
        oN = writeRibbonTriangles(this.ribbon4DNormal.arr, oN, p.pts, 0.07, 0.020);
      }
    }
    this.ribbon4DNormal.attr.needsUpdate = true;
    this.ribbon4DNormal.geo.setDrawRange(0, Math.floor(oN / 3));
    this.ribbon4DEgo.attr.needsUpdate = true;
    this.ribbon4DEgo.geo.setDrawRange(0, Math.floor(oE / 3));
    this.ribbon4DThreat.attr.needsUpdate = true;
    this.ribbon4DThreat.geo.setDrawRange(0, Math.floor(oT / 3));

    let oB = 0;
    if (!ctx.hideModel && row?.p >= 0.15 && Array.isArray(row.pred_path) && row.pred_path.length >= 2) {
      this.band4D.mesh.material.color.set(row.alert ? SCENE_COLORS.red : SCENE_COLORS.amber);
      const pp = row.pred_path;
      for (let i = 0; i + 1 < pp.length; i++) {
        const w0 = 0.4 + 0.08 * i, w1 = 0.4 + 0.08 * (i + 1);
        const [x0, z0] = pp[i], [x1, z1] = pp[i + 1];
        const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz) || 1;
        const nx = -dz / L, nz = dx / L, y = 0.019;
        if (oB + 18 > this.band4D.arr.length) break;
        const a = this.band4D.arr;
        a[oB++] = x0 + nx * w0; a[oB++] = y; a[oB++] = z0 + nz * w0;
        a[oB++] = x0 - nx * w0; a[oB++] = y; a[oB++] = z0 - nz * w0;
        a[oB++] = x1 + nx * w1; a[oB++] = y; a[oB++] = z1 + nz * w1;
        a[oB++] = x0 - nx * w0; a[oB++] = y; a[oB++] = z0 - nz * w0;
        a[oB++] = x1 - nx * w1; a[oB++] = y; a[oB++] = z1 - nz * w1;
        a[oB++] = x1 + nx * w1; a[oB++] = y; a[oB++] = z1 + nz * w1;
      }
    }
    this.band4D.attr.needsUpdate = true;
    this.band4D.geo.setDrawRange(0, Math.floor(oB / 3));

    if (!ctx.hideModel && row?.p >= 0.15 && row.conflict_point) {
      const [cx, cz] = row.conflict_point;
      const riskCol = row.alert ? SCENE_COLORS.red : SCENE_COLORS.amber;
      this.conflictPillarMat.color.set(riskCol);
      this.conflictPillar.position.set(cx, 0.03, cz);
      this.conflictPillar.visible = true;
    } else {
      this.conflictPillar.visible = false;
    }
  }

  dispose() {
    if (this._unsubModels) this._unsubModels();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.skyDome.geometry.dispose();
    this.skyDome.material.dispose();
    this.rangeArcs.geometry.dispose();
    this.rangeArcs.material.dispose();
  }
}
