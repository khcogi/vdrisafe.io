(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.renderVatLyPhanh = api.renderVatLyPhanh;
    root.setVatLyPhanhTime = api.setVatLyPhanhTime;
    root.VatLyPhanh = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const G_MPS2 = 9.81;
  const DEFAULT_WIDTH = 720;
  const DEFAULT_DT_S = 0.1;

  // Unified stacked SVG vertical layout (all sub-charts share the exact same X axis).
  const PAD_LEFT = 46;
  const PAD_RIGHT = 12;
  const SPEED_TOP = 14;
  const SPEED_H = 52;
  const SPEED_BOT = SPEED_TOP + SPEED_H; // 66
  const DECEL_TOP = 84;
  const DECEL_H = 56;
  const DECEL_BOT = DECEL_TOP + DECEL_H; // 140
  const PEDAL_TOP = 158;
  const PEDAL_H = 46;
  const PEDAL_BOT = PEDAL_TOP + PEDAL_H; // 204
  const EV_TOP = 208;
  const EV_H = 16;
  const EV_BOT = EV_TOP + EV_H; // 224
  const SVG_HEIGHT = 242;

  const VEHICLE_KIND_VI = {
    car: "Xe con",
    sedan: "Xe con",
    passenger: "Xe con",
    hatchback: "Xe con",
    suv: "Xe SUV",
    pickup: "Xe bán tải",
    van: "Xe van",
    truck: "Xe tải",
    bus: "Xe buýt",
    motorbike: "Xe máy",
    motorcycle: "Xe máy",
    moto: "Xe máy",
    scooter: "Xe máy",
    bicycle: "Xe đạp",
    bike: "Xe đạp"
  };

  const SURFACE_VI = {
    dry_asphalt: "Nhựa khô",
    wet_asphalt: "Nhựa ướt",
    damp_asphalt: "Nhựa ẩm",
    dry_concrete: "Bê tông khô",
    wet_concrete: "Bê tông ướt",
    damp_concrete: "Bê tông ẩm",
    asphalt: "Nhựa đường",
    concrete: "Bê tông",
    gravel: "Đá dăm",
    dirt: "Đường đất",
    mud: "Đường bùn",
    cobble: "Lát đá",
    brick: "Lát gạch",
    standing_water: "Đọng nước",
    puddle: "Đọng nước",
    ice: "Trơn băng",
    snow: "Tuyết",
    dry: "Đường khô",
    wet: "Đường ướt"
  };

  const mountedInstances = [];

  function isFiniteNum(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function toFiniteNum(value) {
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : null;
    }
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function clamp(val, lo, hi) {
    return Math.min(hi, Math.max(lo, val));
  }

  function formatNumberVi(value, decimals) {
    if (!isFiniteNum(value)) {
      return "—";
    }
    const d = typeof decimals === "number" ? decimals : 1;
    const rounded = Number(value.toFixed(d));
    const safeVal = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
    return safeVal.toFixed(d).replace(".", ",");
  }

  function formatSurfaceVi(surf) {
    if (surf === null || surf === undefined) {
      return "—";
    }
    const raw = String(surf).trim();
    if (!raw) {
      return "—";
    }
    const key = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SURFACE_VI, key)) {
      return SURFACE_VI[key];
    }
    return raw.replace(/_/g, " ");
  }

  function cleanTyreLabel(raw) {
    if (!raw || typeof raw !== "string") {
      return "";
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return "";
    }
    // Extract canonical tyre size token like "185/60R15" when followed by class suffix.
    const parts = trimmed.split(/\s+/);
    if (parts.length > 1 && /\d/.test(parts[0])) {
      return parts[0];
    }
    return trimmed;
  }

  function firstFinite(arr) {
    if (!Array.isArray(arr)) {
      return null;
    }
    for (let i = 0; i < arr.length; i += 1) {
      if (isFiniteNum(arr[i])) {
        return arr[i];
      }
    }
    return null;
  }

  function formatSpecHeader(spec, data) {
    const s = spec && typeof spec === "object" ? spec : {};
    const parts = [];

    // 1. Vehicle kind + mass
    const kindKey = typeof s.kind === "string" ? s.kind.trim().toLowerCase() : "";
    const kindVi = Object.prototype.hasOwnProperty.call(VEHICLE_KIND_VI, kindKey)
      ? VEHICLE_KIND_VI[kindKey]
      : (kindKey ? s.kind.trim() : "");
    const massStr = isFiniteNum(s.mass) ? Math.round(s.mass) + " kg" : "";
    if (kindVi && massStr) {
      parts.push(kindVi + " " + massStr);
    } else if (kindVi) {
      parts.push(kindVi);
    } else if (massStr) {
      parts.push(massStr);
    }

    // 2. Tyre size
    const tf = cleanTyreLabel(s.tyre_front);
    const tr = cleanTyreLabel(s.tyre_rear);
    if (tf && tr && tf !== tr) {
      parts.push("lốp " + tf + " / " + tr);
    } else if (tf || tr) {
      parts.push("lốp " + (tf || tr));
    }

    // 3. ABS / ESC
    const hasAbsFlag = s.abs !== undefined && s.abs !== null;
    const hasEscFlag = s.esc !== undefined && s.esc !== null;
    if (hasAbsFlag || hasEscFlag) {
      const absOn = Boolean(s.abs);
      const escOn = Boolean(s.esc);
      if (absOn && escOn) {
        parts.push("ABS+ESC");
      } else if (absOn) {
        parts.push("ABS");
      } else if (escOn) {
        parts.push("ESC");
      } else {
        parts.push("Không ABS");
      }
    } else if (typeof s.bs === "string" && s.bs.trim()) {
      const bsKey = s.bs.trim().toLowerCase();
      if (bsKey === "abs_esc") {
        parts.push("ABS+ESC");
      } else if (bsKey === "abs" || bsKey === "abs_only") {
        parts.push("ABS");
      } else if (bsKey === "none") {
        parts.push("Không ABS");
      } else {
        parts.push(s.bs.trim());
      }
    }

    // 4. Max brake capacity
    if (isFiniteNum(s.brake_capacity_mps2)) {
      parts.push("phanh tối đa " + formatNumberVi(s.brake_capacity_mps2, 1) + " m/s²");
    }

    // 5. Road condition + peak mu
    let roadText = "";
    if (isFiniteNum(s.road_wetness)) {
      if (s.road_wetness > 0.5) {
        roadText = "mặt đường ướt";
      } else if (s.road_wetness > 0.05) {
        roadText = "mặt đường ẩm";
      } else {
        roadText = "mặt đường khô";
      }
    } else if (data && Array.isArray(data.surf) && data.surf.length > 0 && typeof data.surf[0] === "string") {
      const s0 = data.surf[0].toLowerCase();
      if (s0.indexOf("wet") !== -1 || s0.indexOf("water") !== -1) {
        roadText = "mặt đường ướt";
      } else if (s0.indexOf("damp") !== -1) {
        roadText = "mặt đường ẩm";
      } else if (s0.indexOf("dry") !== -1) {
        roadText = "mặt đường khô";
      }
    }
    const muRef = data ? firstFinite(data.mu_peak) : null;
    if (roadText && isFiniteNum(muRef)) {
      parts.push(roadText + " μ " + formatNumberVi(muRef, 2));
    } else if (roadText) {
      parts.push(roadText);
    } else if (isFiniteNum(muRef)) {
      parts.push("μ " + formatNumberVi(muRef, 2));
    }

    return parts.join(" · ");
  }

  function isValidPhysics(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.t) || data.t.length === 0) {
      return false;
    }
    for (let i = 0; i < data.t.length; i += 1) {
      if (isFiniteNum(data.t[i])) {
        return true;
      }
    }
    return false;
  }

  function findNearestIndex(times, t) {
    if (!Array.isArray(times) || times.length === 0) {
      return -1;
    }
    if (!isFiniteNum(t)) {
      return 0;
    }
    if (t <= times[0]) {
      return 0;
    }
    const last = times.length - 1;
    if (t >= times[last]) {
      return last;
    }
    let lo = 0;
    let hi = last;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const mt = times[mid];
      if (mt === t) {
        return mid;
      }
      if (mt < t) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const dLo = Math.abs(times[lo] - t);
    const dHi = Math.abs(times[hi] - t);
    return dHi <= dLo ? hi : lo;
  }

  // Assist 12/12: at the current deceleration while braking; when not braking (< 1 m/s2) use full braking at the grip limit
  // (mu_peak * g), otherwise v^2/(2*0.1) gives hundreds of metres that mean nothing.
  function computeStoppingDistance(vMps, axMps2, gripLimitMps2) {
    if (!isFiniteNum(vMps)) {
      return null;
    }
    const decel = isFiniteNum(axMps2) ? -axMps2 : 0;
    const full = isFiniteNum(gripLimitMps2) && gripLimitMps2 > 1 ? gripLimitMps2 : 7.0;
    const use = decel >= 1.0 ? decel : full;
    return (vMps * vMps) / (2 * use);
  }

  function computeWheelLoadShare(fz) {
    if (!Array.isArray(fz) || fz.length < 4) {
      return {
        wheels: null,
        frontN: null,
        rearN: null,
        totalN: null,
        frontPct: null,
        rearPct: null
      };
    }
    const fl = isFiniteNum(fz[0]) ? fz[0] : 0;
    const fr = isFiniteNum(fz[1]) ? fz[1] : 0;
    const rl = isFiniteNum(fz[2]) ? fz[2] : 0;
    const rr = isFiniteNum(fz[3]) ? fz[3] : 0;
    const frontN = fl + fr;
    const rearN = rl + rr;
    const totalN = frontN + rearN;
    if (totalN <= 0) {
      return {
        wheels: [fl, fr, rl, rr],
        frontN: frontN,
        rearN: rearN,
        totalN: totalN,
        frontPct: null,
        rearPct: null
      };
    }
    const frontPct = (frontN / totalN) * 100;
    const rearPct = (rearN / totalN) * 100;
    return {
      wheels: [fl, fr, rl, rr],
      frontN: frontN,
      rearN: rearN,
      totalN: totalN,
      frontPct: frontPct,
      rearPct: rearPct
    };
  }

  function computeConflictVerdict(conflictDM, stopDistM) {
    if (!isFiniteNum(conflictDM) || !isFiniteNum(stopDistM)) {
      return null;
    }
    const marginM = conflictDM - stopDistM;
    const ok = marginM >= 0;
    const absMargin = Math.abs(marginM);
    return {
      conflictDM: conflictDM,
      marginM: marginM,
      ok: ok,
      text: ok
        ? "Dừng kịp, dư " + formatNumberVi(absMargin, 1) + " m"
        : "Không kịp, thiếu " + formatNumberVi(absMargin, 1) + " m"
    };
  }

  function normalizePhysics(data) {
    if (!isValidPhysics(data)) {
      return null;
    }
    const n = data.t.length;
    const t = new Array(n);
    const v = new Array(n);
    const vKmh = new Array(n);
    const ax = new Array(n);
    const decel = new Array(n);
    const pedal = new Array(n);
    const brainBrake = new Array(n);
    const muPeak = new Array(n);
    const muEff = new Array(n);
    const gripLimit = new Array(n);
    const surf = new Array(n);
    const absArr = new Array(n);
    const escArr = new Array(n);
    const lockArr = new Array(n);
    const pBar = new Array(n);
    const fz = new Array(n);
    const conflictDM = new Array(n);

    let hasBrainBrake = false;
    let hasAbs = false;
    let hasEsc = false;
    let hasLock = false;
    let maxVKmh = 0;
    let maxDecel = 0;
    let maxGripMps2 = 0;

    const rawBrain = Array.isArray(data.brain_brake) ? data.brain_brake : null;
    const rawConflictIsArr = Array.isArray(data.conflict_d_m);
    const rawConflictScalar = !rawConflictIsArr && isFiniteNum(data.conflict_d_m) ? data.conflict_d_m : null;

    for (let i = 0; i < n; i += 1) {
      const ti = isFiniteNum(data.t[i]) ? data.t[i] : i * DEFAULT_DT_S;
      const vi = Array.isArray(data.v) && isFiniteNum(data.v[i]) ? data.v[i] : 0;
      const axi = Array.isArray(data.ax) && isFiniteNum(data.ax[i]) ? data.ax[i] : 0;
      const pi = Array.isArray(data.pedal) && isFiniteNum(data.pedal[i]) ? clamp(data.pedal[i], 0, 1) : 0;
      const bi = rawBrain && isFiniteNum(rawBrain[i]) ? clamp(rawBrain[i], 0, 1) : null;
      const mp = Array.isArray(data.mu_peak) && isFiniteNum(data.mu_peak[i]) ? data.mu_peak[i] : null;
      const me = Array.isArray(data.mu_eff) && isFiniteNum(data.mu_eff[i]) ? data.mu_eff[i] : null;
      const gp = mp !== null ? mp * G_MPS2 : null;
      const sf = Array.isArray(data.surf) && data.surf[i] != null ? String(data.surf[i]) : null;
      const ab = Array.isArray(data.abs) && data.abs[i] ? 1 : 0;
      const es = Array.isArray(data.esc) && data.esc[i] ? 1 : 0;
      const lk = Array.isArray(data.lock) && data.lock[i] ? 1 : 0;
      const pb = Array.isArray(data.p_bar) && Array.isArray(data.p_bar[i]) ? data.p_bar[i] : null;
      const fzi = Array.isArray(data.fz) && Array.isArray(data.fz[i]) ? data.fz[i] : null;
      const cd = rawConflictIsArr
        ? (isFiniteNum(data.conflict_d_m[i]) ? data.conflict_d_m[i] : null)
        : rawConflictScalar;

      t[i] = ti;
      v[i] = vi;
      vKmh[i] = vi * 3.6;
      ax[i] = axi;
      decel[i] = -axi;
      pedal[i] = pi;
      brainBrake[i] = bi;
      muPeak[i] = mp;
      muEff[i] = me;
      gripLimit[i] = gp;
      surf[i] = sf;
      absArr[i] = ab;
      escArr[i] = es;
      lockArr[i] = lk;
      pBar[i] = pb;
      fz[i] = fzi;
      conflictDM[i] = cd;

      if (bi !== null) {
        hasBrainBrake = true;
      }
      if (ab) {
        hasAbs = true;
      }
      if (es) {
        hasEsc = true;
      }
      if (lk) {
        hasLock = true;
      }
      if (vKmh[i] > maxVKmh) {
        maxVKmh = vKmh[i];
      }
      if (decel[i] > maxDecel) {
        maxDecel = decel[i];
      }
      if (gp !== null && gp > maxGripMps2) {
        maxGripMps2 = gp;
      }
    }

    let dt = DEFAULT_DT_S;
    if (n >= 2) {
      const diffs = [];
      for (let i = 0; i < n - 1; i += 1) {
        const d = t[i + 1] - t[i];
        if (d > 1e-6) {
          diffs.push(d);
        }
      }
      if (diffs.length > 0) {
        diffs.sort(function (a, b) {
          return a - b;
        });
        dt = diffs[Math.floor(diffs.length / 2)];
      }
    }

    const tFirst = t[0];
    const tLast = t[n - 1];
    const tMin = n === 1 || tLast <= tFirst ? tFirst - 0.5 : tFirst;
    const tMax = n === 1 || tLast <= tFirst ? tFirst + 0.5 : tLast;

    return {
      raw: data,
      spec: data.spec && typeof data.spec === "object" ? data.spec : {},
      specHeader: formatSpecHeader(data.spec, data),
      n: n,
      dt: dt,
      tMin: tMin,
      tMax: tMax,
      t: t,
      v: v,
      vKmh: vKmh,
      ax: ax,
      decel: decel,
      pedal: pedal,
      brainBrake: brainBrake,
      hasBrainBrake: hasBrainBrake,
      muPeak: muPeak,
      muEff: muEff,
      gripLimit: gripLimit,
      surf: surf,
      abs: absArr,
      esc: escArr,
      lock: lockArr,
      hasAbs: hasAbs,
      hasEsc: hasEsc,
      hasLock: hasLock,
      pBar: pBar,
      fz: fz,
      conflictDM: conflictDM,
      maxVKmh: maxVKmh,
      maxDecel: maxDecel,
      maxGripMps2: maxGripMps2
    };
  }

  function computeReadoutAtIndex(norm, idx) {
    if (!norm || idx < 0 || idx >= norm.n) {
      return null;
    }
    const vMps = norm.v[idx];
    const axMps2 = norm.ax[idx];
    const decelMps2 = -axMps2;
    const decelG = decelMps2 / G_MPS2;
    const pedal = norm.pedal[idx];
    const brainBrake = norm.hasBrainBrake ? norm.brainBrake[idx] : null;
    const pBarRaw = norm.pBar[idx];
    const pBar = Array.isArray(pBarRaw) && pBarRaw.length >= 4
      ? [
          isFiniteNum(pBarRaw[0]) ? pBarRaw[0] : 0,
          isFiniteNum(pBarRaw[1]) ? pBarRaw[1] : 0,
          isFiniteNum(pBarRaw[2]) ? pBarRaw[2] : 0,
          isFiniteNum(pBarRaw[3]) ? pBarRaw[3] : 0
        ]
      : null;
    const load = computeWheelLoadShare(norm.fz[idx]);
    const muPeak = norm.muPeak[idx];
    const muEff = norm.muEff[idx];
    const gripLimitMps2 = norm.gripLimit[idx];
    const surfRaw = norm.surf[idx];
    const stopDistM = computeStoppingDistance(vMps, axMps2, gripLimitMps2);
    const conflictDM = norm.conflictDM[idx];
    const verdict = computeConflictVerdict(conflictDM, stopDistM);

    return {
      idx: idx,
      t: norm.t[idx],
      vMps: vMps,
      vKmh: vMps * 3.6,
      axMps2: axMps2,
      decelMps2: decelMps2,
      decelG: decelG,
      pedal: pedal,
      pedalPct: pedal * 100,
      hasBrainBrake: norm.hasBrainBrake,
      brainBrake: brainBrake,
      brainBrakePct: brainBrake !== null ? brainBrake * 100 : null,
      pBar: pBar,
      fz: load.wheels,
      frontN: load.frontN,
      rearN: load.rearN,
      totalN: load.totalN,
      frontPct: load.frontPct,
      rearPct: load.rearPct,
      muEff: muEff,
      muPeak: muPeak,
      gripLimitMps2: gripLimitMps2,
      gripLimitG: muPeak,
      surfRaw: surfRaw,
      surfVi: formatSurfaceVi(surfRaw),
      abs: norm.abs[idx] === 1,
      esc: norm.esc[idx] === 1,
      lock: norm.lock[idx] === 1,
      stopDistM: stopDistM,
      conflictDM: conflictDM,
      verdict: verdict
    };
  }

  function computeReadoutAt(data, t) {
    const norm = data && Array.isArray(data.vKmh) && isFiniteNum(data.n)
      ? data
      : normalizePhysics(data);
    if (!norm) {
      return null;
    }
    const idx = findNearestIndex(norm.t, t);
    return computeReadoutAtIndex(norm, idx);
  }

  function extractEventRuns(times, flags, dt, tMin, tMax) {
    const runs = [];
    const halfDt = Math.max(dt * 0.5, 0.04);
    let start = -1;
    for (let i = 0; i <= flags.length; i += 1) {
      const on = i < flags.length && flags[i] === 1;
      if (on && start === -1) {
        start = i;
      } else if (!on && start !== -1) {
        const end = i - 1;
        runs.push({
          startIdx: start,
          endIdx: end,
          tStart: clamp(times[start] - halfDt, tMin, tMax),
          tEnd: clamp(times[end] + halfDt, tMin, tMax)
        });
        start = -1;
      }
    }
    return runs;
  }

  function chooseNiceCeiling(rawMax, steps) {
    const target = Math.max(0, rawMax);
    for (let i = 0; i < steps.length; i += 1) {
      if (target <= steps[i]) {
        return steps[i];
      }
    }
    const last = steps[steps.length - 1];
    return Math.ceil(target / 20) * 20 || last;
  }

  function chooseTimeTickStep(spanSeconds, plotWidth) {
    const candidates = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const maxTicks = Math.max(2, Math.floor(plotWidth / 64));
    for (let i = 0; i < candidates.length; i += 1) {
      if (spanSeconds / candidates[i] <= maxTicks) {
        return candidates[i];
      }
    }
    return 60;
  }

  function buildLinePath(times, values, timeToX, valToY) {
    const segments = [];
    const singles = [];
    let current = [];
    for (let i = 0; i < times.length; i += 1) {
      const val = values[i];
      if (!isFiniteNum(val)) {
        if (current.length === 1) {
          singles.push(current[0]);
        } else if (current.length >= 2) {
          segments.push("M " + current.join(" L "));
        }
        current = [];
        continue;
      }
      const pt = timeToX(times[i]).toFixed(1) + "," + valToY(val).toFixed(1);
      current.push(pt);
    }
    if (current.length === 1) {
      singles.push(current[0]);
    } else if (current.length >= 2) {
      segments.push("M " + current.join(" L "));
    }
    return {
      pathD: segments.join(" "),
      singles: singles
    };
  }

  function buildAreaPath(times, values, timeToX, valToY, baselineY) {
    if (times.length < 2) {
      return "";
    }
    const pts = [];
    for (let i = 0; i < times.length; i += 1) {
      const val = isFiniteNum(values[i]) ? values[i] : 0;
      pts.push(timeToX(times[i]).toFixed(1) + "," + valToY(val).toFixed(1));
    }
    const firstX = timeToX(times[0]).toFixed(1);
    const lastX = timeToX(times[times.length - 1]).toFixed(1);
    const base = baselineY.toFixed(1);
    return "M " + firstX + "," + base + " L " + pts.join(" L ") + " L " + lastX + "," + base + " Z";
  }

  function clearNode(node) {
    if (!node) {
      return;
    }
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text !== undefined && text !== null) {
      el.textContent = String(text);
    }
    return el;
  }

  function createSvgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function unregisterContainer(container) {
    for (let i = mountedInstances.length - 1; i >= 0; i -= 1) {
      if (mountedInstances[i].container === container) {
        mountedInstances[i].cleanup();
        mountedInstances.splice(i, 1);
      }
    }
  }

  function setVatLyPhanhTime(t, targetContainer) {
    for (let i = mountedInstances.length - 1; i >= 0; i -= 1) {
      const inst = mountedInstances[i];
      if (inst.container && inst.container.isConnected === false) {
        inst.cleanup();
        mountedInstances.splice(i, 1);
        continue;
      }
      if (targetContainer && inst.container !== targetContainer) {
        continue;
      }
      inst.setTime(t);
    }
  }

  function formatWheelPressure(pBar) {
    if (!pBar) {
      return "—";
    }
    return (
      "Trước " +
      formatNumberVi(pBar[0], 1) +
      " / " +
      formatNumberVi(pBar[1], 1) +
      " · Sau " +
      formatNumberVi(pBar[2], 1) +
      " / " +
      formatNumberVi(pBar[3], 1) +
      " bar"
    );
  }

  function formatWheelLoad(ro) {
    if (!ro.fz) {
      return "—";
    }
    const base =
      "Trước " +
      Math.round(ro.fz[0]) +
      " / " +
      Math.round(ro.fz[1]) +
      " · Sau " +
      Math.round(ro.fz[2]) +
      " / " +
      Math.round(ro.fz[3]) +
      " N";
    if (!isFiniteNum(ro.frontPct) || !isFiniteNum(ro.rearPct)) {
      return base;
    }
    const fPct = Math.round(ro.frontPct);
    const rPct = 100 - fPct;
    return base + " (Trước " + fPct + "% / Sau " + rPct + "%)";
  }

  function buildColumn(colHost, norm, colOpts) {
    const colTitle = colOpts.title || "";
    const colSpecText = colOpts.specText || "";
    const collisionT = toFiniteNum(colOpts.collisionT);
    const onSeek = typeof colOpts.onSeek === "function" ? colOpts.onSeek : null;
    const shared = colOpts.shared;

    const colEl = createEl("div", "vlp-col");
    if (colTitle || colSpecText) {
      const colHead = createEl("div", "vlp-col-head");
      if (colTitle) {
        colHead.appendChild(createEl("span", "vlp-col-title", colTitle));
      }
      if (colSpecText) {
        colHead.appendChild(createEl("span", "vlp-col-spec", colSpecText));
      }
      colEl.appendChild(colHead);
    }

    if (!norm) {
      colEl.appendChild(createEl("p", "vlp-empty", "Không có dữ liệu vật lý cho bản ghi này."));
      colHost.appendChild(colEl);
      return {
        setTime: function () {},
        cleanup: function () {}
      };
    }

    const tMin = shared ? shared.tMin : norm.tMin;
    const tMax = shared ? shared.tMax : norm.tMax;
    const speedMax = shared
      ? shared.speedMax
      : chooseNiceCeiling(Math.max(norm.maxVKmh * 1.1, 20), [20, 30, 40, 50, 60, 80, 100, 120, 140, 160]);
    const decelMax = shared
      ? shared.decelMax
      : chooseNiceCeiling(Math.max(norm.maxDecel * 1.12, norm.maxGripMps2 * 1.15, 10), [10, 12, 14, 16, 18, 20, 24]);

    const absRuns = extractEventRuns(norm.t, norm.abs, norm.dt, tMin, tMax);
    const lockRuns = extractEventRuns(norm.t, norm.lock, norm.dt, tMin, tMax);
    const escRuns = extractEventRuns(norm.t, norm.esc, norm.dt, tMin, tMax);
    const hasCollision = collisionT !== null && collisionT >= tMin - 0.5 && collisionT <= tMax + 0.5;

    const stage = createEl("div", "vlp-stage");
    const svg = createSvgEl("svg", {
      class: "vlp-svg",
      role: "img",
      "aria-label": colTitle ? "Biểu đồ vật lý phanh: " + colTitle : "Biểu đồ vật lý phanh"
    });
    stage.appendChild(svg);
    colEl.appendChild(stage);

    // Compact legend
    const legend = createEl("ul", "vlp-legend");
    legend.setAttribute("aria-label", "Chú giải biểu đồ vật lý phanh");
    function addLegend(swClass, label) {
      const li = createEl("li");
      li.appendChild(createEl("span", "vlp-sw " + swClass));
      li.appendChild(createEl("span", null, label));
      legend.appendChild(li);
    }
    addLegend("vlp-sw-line vlp-sw-speed", "Vận tốc");
    addLegend("vlp-sw-line vlp-sw-decel", "Giảm tốc");
    addLegend("vlp-sw-dash vlp-sw-grip", "Giới hạn bám");
    addLegend("vlp-sw-line vlp-sw-pedal", "Bàn đạp phanh");
    if (norm.hasBrainBrake) {
      addLegend("vlp-sw-dash vlp-sw-brain", "Lệnh phanh hệ thống");
    }
    addLegend("vlp-sw-tick vlp-sw-abs", "ABS");
    addLegend("vlp-sw-tick vlp-sw-lock", "Bó cứng");
    addLegend("vlp-sw-tick vlp-sw-esc", "ESC");
    if (hasCollision) {
      addLegend("vlp-sw-dash vlp-sw-col", "Va chạm");
    }
    colEl.appendChild(legend);

    // Cursor readout box
    const readoutBox = createEl("div", "vlp-readout");
    const roTop = createEl("div", "vlp-ro-top");
    const roTime = createEl("span", "vlp-ro-time");
    const roFlags = createEl("span", "vlp-ro-flags");
    const flagAbs = createEl("span", "vlp-flag is-abs", "ABS");
    const flagLock = createEl("span", "vlp-flag is-lock", "Bó cứng");
    const flagEsc = createEl("span", "vlp-flag is-esc", "ESC");
    flagAbs.hidden = true;
    flagLock.hidden = true;
    flagEsc.hidden = true;
    roFlags.appendChild(flagAbs);
    roFlags.appendChild(flagLock);
    roFlags.appendChild(flagEsc);
    roTop.appendChild(roTime);
    roTop.appendChild(roFlags);
    readoutBox.appendChild(roTop);

    const roGrid = createEl("dl", "vlp-ro-grid");
    function addMetric(label, wide, titleAttr) {
      const wrap = createEl("div", wide ? "vlp-ro-item is-wide" : "vlp-ro-item");
      if (titleAttr) {
        wrap.setAttribute("title", titleAttr);
      }
      wrap.appendChild(createEl("dt", null, label));
      const dd = createEl("dd", null, "—");
      wrap.appendChild(dd);
      roGrid.appendChild(wrap);
      return dd;
    }
    const ddSpeed = addMetric("Vận tốc");
    const ddDecel = addMetric("Giảm tốc");
    const ddPedal = addMetric("Bàn đạp phanh");
    const ddMu = addMetric("μ đang dùng / μ tối đa");
    const ddSurf = addMetric("Mặt đường");
    const ddStopDist = addMetric("Quãng dừng (giảm tốc hiện tại, hoặc phanh hết cỡ)");
    const ddPBar = addMetric("Áp suất phanh 4 bánh", true, "Trái trước / Phải trước · Trái sau / Phải sau");
    const ddFz = addMetric("Tải 4 bánh", true, "Tải thẳng đứng 4 bánh (N) và tỷ lệ trước / sau");
    readoutBox.appendChild(roGrid);

    const conflictRow = createEl("div", "vlp-conflict");
    conflictRow.hidden = true;
    const conflictDistWrap = createEl("span", "vlp-conflict-dist");
    conflictDistWrap.appendChild(document.createTextNode("Khoảng cách tới điểm xung đột: "));
    const conflictDistVal = createEl("b", null, "—");
    conflictDistWrap.appendChild(conflictDistVal);
    const conflictVerdictEl = createEl("span", "vlp-verdict");
    conflictRow.appendChild(conflictDistWrap);
    conflictRow.appendChild(conflictVerdictEl);
    readoutBox.appendChild(conflictRow);

    colEl.appendChild(readoutBox);
    colHost.appendChild(colEl);

    let currentWidth =
      stage && isFiniteNum(stage.clientWidth) && stage.clientWidth >= 200
        ? Math.round(stage.clientWidth)
        : DEFAULT_WIDTH;
    let activePlotW = Math.max(40, currentWidth - PAD_LEFT - PAD_RIGHT);
    let currentTime = isFiniteNum(colOpts.initialTime) ? colOpts.initialTime : norm.t[0];
    let cursorGroup = null;
    let cursorSpeedDot = null;
    let cursorDecelDot = null;
    let cursorPedalDot = null;
    let cursorBrainDot = null;
    let hoverLine = null;
    let resizeObserver = null;

    function timeToX(t) {
      const denom = tMax - tMin;
      const frac = denom > 0 ? clamp((t - tMin) / denom, 0, 1) : 0.5;
      return PAD_LEFT + frac * activePlotW;
    }

    function xToTime(svgX) {
      const frac = activePlotW > 0 ? clamp((svgX - PAD_LEFT) / activePlotW, 0, 1) : 0;
      return tMin + frac * (tMax - tMin);
    }

    function speedToY(kmh) {
      return SPEED_BOT - clamp(kmh / speedMax, 0, 1) * SPEED_H;
    }

    function decelToY(val) {
      return DECEL_BOT - clamp(Math.max(0, val) / decelMax, 0, 1) * DECEL_H;
    }

    function pedalToY(val) {
      return PEDAL_BOT - clamp(val, 0, 1) * PEDAL_H;
    }

    function updateReadout(ro) {
      if (!ro) {
        return;
      }
      roTime.textContent = "t = " + formatNumberVi(ro.t, 1) + " s";
      flagAbs.hidden = !ro.abs;
      flagLock.hidden = !ro.lock;
      flagEsc.hidden = !ro.esc;

      ddSpeed.textContent = formatNumberVi(ro.vKmh, 1) + " km/h";
      ddDecel.textContent =
        formatNumberVi(ro.decelMps2, 1) + " m/s² (" + formatNumberVi(ro.decelG, 2) + " g)";
      if (ro.hasBrainBrake) {
        const brainTxt = ro.brainBrakePct !== null ? formatNumberVi(ro.brainBrakePct, 0) + " %" : "—";
        ddPedal.textContent = formatNumberVi(ro.pedalPct, 0) + " % · lệnh " + brainTxt;
      } else {
        ddPedal.textContent = formatNumberVi(ro.pedalPct, 0) + " %";
      }
      ddMu.textContent =
        (isFiniteNum(ro.muEff) ? formatNumberVi(ro.muEff, 2) : "—") +
        " / " +
        (isFiniteNum(ro.muPeak) ? formatNumberVi(ro.muPeak, 2) : "—");
      ddSurf.textContent = ro.surfVi;
      ddStopDist.textContent = isFiniteNum(ro.stopDistM)
        ? formatNumberVi(ro.stopDistM, 1) + " m"
        : "—";
      ddPBar.textContent = formatWheelPressure(ro.pBar);
      ddFz.textContent = formatWheelLoad(ro);

      if (ro.verdict) {
        conflictRow.hidden = false;
        conflictDistVal.textContent = formatNumberVi(ro.conflictDM, 1) + " m";
        conflictVerdictEl.textContent = ro.verdict.text;
        conflictVerdictEl.className = "vlp-verdict " + (ro.verdict.ok ? "is-ok" : "is-bad");
      } else {
        conflictRow.hidden = true;
      }
    }

    function updateCursorVisual() {
      const idx = findNearestIndex(norm.t, currentTime);
      const ro = computeReadoutAtIndex(norm, idx >= 0 ? idx : 0);
      if (!ro) {
        return;
      }
      if (cursorGroup) {
        const clampedT = clamp(isFiniteNum(currentTime) ? currentTime : ro.t, tMin, tMax);
        const cx = timeToX(clampedT);
        cursorGroup.setAttribute("transform", "translate(" + cx.toFixed(1) + ", 0)");
        if (cursorSpeedDot) {
          cursorSpeedDot.setAttribute("cy", speedToY(ro.vKmh).toFixed(1));
        }
        if (cursorDecelDot) {
          cursorDecelDot.setAttribute("cy", decelToY(ro.decelMps2).toFixed(1));
        }
        if (cursorPedalDot) {
          cursorPedalDot.setAttribute("cy", pedalToY(ro.pedal).toFixed(1));
        }
        if (cursorBrainDot) {
          if (ro.brainBrake !== null) {
            cursorBrainDot.style.display = "";
            cursorBrainDot.setAttribute("cy", pedalToY(ro.brainBrake).toFixed(1));
          } else {
            cursorBrainDot.style.display = "none";
          }
        }
      }
      updateReadout(ro);
    }

    function clientEventToSvgX(ev) {
      if (typeof svg.getBoundingClientRect !== "function") {
        return PAD_LEFT;
      }
      const rect = svg.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return PAD_LEFT;
      }
      return ((ev.clientX - rect.left) / rect.width) * currentWidth;
    }

    function onPointerMove(ev) {
      if (!hoverLine) {
        return;
      }
      const sx = clamp(clientEventToSvgX(ev), PAD_LEFT, PAD_LEFT + activePlotW);
      hoverLine.style.display = "";
      hoverLine.setAttribute("x1", sx.toFixed(1));
      hoverLine.setAttribute("x2", sx.toFixed(1));
    }

    function onPointerLeave() {
      if (hoverLine) {
        hoverLine.style.display = "none";
      }
    }

    function onChartClick(ev) {
      const sx = clientEventToSvgX(ev);
      const t = xToTime(sx);
      const idx = findNearestIndex(norm.t, t);
      if (idx < 0) {
        return;
      }
      const targetT = norm.t[idx];
      currentTime = targetT;
      updateCursorVisual();
      if (onSeek) {
        onSeek(targetT, idx);
      }
    }

    function drawPlotFrame(parent, top, height, titleText, yTicks, valToY, fmtTick) {
      const titleEl = createSvgEl("text", {
        x: PAD_LEFT,
        y: top - 4,
        class: "vlp-sub-title"
      });
      titleEl.textContent = titleText;
      parent.appendChild(titleEl);

      parent.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: top,
          width: activePlotW,
          height: height,
          class: "vlp-plot-bg"
        })
      );

      for (let i = 0; i < yTicks.length; i += 1) {
        const val = yTicks[i];
        const y = valToY(val);
        parent.appendChild(
          createSvgEl("line", {
            x1: PAD_LEFT,
            y1: y.toFixed(1),
            x2: PAD_LEFT + activePlotW,
            y2: y.toFixed(1),
            class: i > 0 && i < yTicks.length - 1 ? "vlp-grid-line vlp-grid-mid" : "vlp-grid-line"
          })
        );
        const lbl = createSvgEl("text", {
          x: PAD_LEFT - 5,
          y: (y + 3).toFixed(1),
          "text-anchor": "end",
          class: "vlp-axis-label"
        });
        lbl.textContent = fmtTick(val);
        parent.appendChild(lbl);
      }
    }

    function drawSvg(width) {
      currentWidth = Math.max(240, Math.round(width));
      activePlotW = Math.max(40, currentWidth - PAD_LEFT - PAD_RIGHT);

      svg.setAttribute("viewBox", "0 0 " + currentWidth + " " + SVG_HEIGHT);
      svg.setAttribute("height", String(SVG_HEIGHT));
      clearNode(svg);

      // 1. Speed sub-chart (km/h)
      drawPlotFrame(
        svg,
        SPEED_TOP,
        SPEED_H,
        "Vận tốc (km/h)",
        [0, speedMax / 2, speedMax],
        speedToY,
        function (v) {
          return String(Math.round(v));
        }
      );

      if (norm.n >= 2) {
        const speedAreaD = buildAreaPath(norm.t, norm.vKmh, timeToX, speedToY, SPEED_BOT);
        if (speedAreaD) {
          svg.appendChild(createSvgEl("path", { d: speedAreaD, class: "vlp-speed-area" }));
        }
        const speedLine = buildLinePath(norm.t, norm.vKmh, timeToX, speedToY);
        if (speedLine.pathD) {
          svg.appendChild(createSvgEl("path", { d: speedLine.pathD, class: "vlp-speed-line" }));
        }
      } else {
        svg.appendChild(
          createSvgEl("circle", {
            cx: timeToX(norm.t[0]).toFixed(1),
            cy: speedToY(norm.vKmh[0]).toFixed(1),
            r: 2.8,
            class: "vlp-speed-dot"
          })
        );
      }
      svg.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: SPEED_TOP,
          width: activePlotW,
          height: SPEED_H,
          class: "vlp-plot-border"
        })
      );

      // 2. Deceleration sub-chart (m/s², positive = -ax) + dashed grip limit (mu_peak * 9.81)
      drawPlotFrame(
        svg,
        DECEL_TOP,
        DECEL_H,
        "Giảm tốc (m/s²)",
        [0, decelMax / 2, decelMax],
        decelToY,
        function (v) {
          return String(Math.round(v));
        }
      );

      const clampedDecel = norm.decel.map(function (d) {
        return Math.max(0, d);
      });
      if (norm.n >= 2) {
        const decelAreaD = buildAreaPath(norm.t, clampedDecel, timeToX, decelToY, DECEL_BOT);
        if (decelAreaD) {
          svg.appendChild(createSvgEl("path", { d: decelAreaD, class: "vlp-decel-area" }));
        }
        const decelLine = buildLinePath(norm.t, clampedDecel, timeToX, decelToY);
        if (decelLine.pathD) {
          svg.appendChild(createSvgEl("path", { d: decelLine.pathD, class: "vlp-decel-line" }));
        }
      } else {
        svg.appendChild(
          createSvgEl("circle", {
            cx: timeToX(norm.t[0]).toFixed(1),
            cy: decelToY(clampedDecel[0]).toFixed(1),
            r: 2.8,
            class: "vlp-decel-dot"
          })
        );
      }

      // Dashed grip limit line: mu_peak * 9.81
      const gripLine = buildLinePath(norm.t, norm.gripLimit, timeToX, decelToY);
      if (gripLine.pathD) {
        svg.appendChild(createSvgEl("path", { d: gripLine.pathD, class: "vlp-grip-line" }));
      } else if (norm.n === 1 && isFiniteNum(norm.gripLimit[0])) {
        const gy = decelToY(norm.gripLimit[0]).toFixed(1);
        svg.appendChild(
          createSvgEl("line", {
            x1: PAD_LEFT,
            y1: gy,
            x2: PAD_LEFT + activePlotW,
            y2: gy,
            class: "vlp-grip-line"
          })
        );
      }
      const refMu = firstFinite(norm.muPeak);
      if (isFiniteNum(refMu)) {
        const refGrip = refMu * G_MPS2;
        const gripY = decelToY(refGrip);
        const labelY = gripY - 3 < DECEL_TOP + 10 ? Math.min(DECEL_BOT - 3, gripY + 10) : gripY - 3;
        const gripLbl = createSvgEl("text", {
          x: PAD_LEFT + activePlotW - 4,
          y: labelY.toFixed(1),
          "text-anchor": "end",
          class: "vlp-grip-label"
        });
        gripLbl.textContent =
          "giới hạn bám " + formatNumberVi(refGrip, 1) + " m/s² (" + formatNumberVi(refMu, 2) + " g)";
        svg.appendChild(gripLbl);
      }
      svg.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: DECEL_TOP,
          width: activePlotW,
          height: DECEL_H,
          class: "vlp-plot-border"
        })
      );

      // 3. Brake pedal sub-chart (%): solid applied pedal + dashed brain command (only if present)
      drawPlotFrame(
        svg,
        PEDAL_TOP,
        PEDAL_H,
        "Bàn đạp phanh (%)",
        [0, 0.5, 1],
        pedalToY,
        function (v) {
          return Math.round(v * 100) + "%";
        }
      );

      if (norm.n >= 2) {
        const pedalAreaD = buildAreaPath(norm.t, norm.pedal, timeToX, pedalToY, PEDAL_BOT);
        if (pedalAreaD) {
          svg.appendChild(createSvgEl("path", { d: pedalAreaD, class: "vlp-pedal-area" }));
        }
        const pedalLine = buildLinePath(norm.t, norm.pedal, timeToX, pedalToY);
        if (pedalLine.pathD) {
          svg.appendChild(createSvgEl("path", { d: pedalLine.pathD, class: "vlp-pedal-line" }));
        }
      } else {
        svg.appendChild(
          createSvgEl("circle", {
            cx: timeToX(norm.t[0]).toFixed(1),
            cy: pedalToY(norm.pedal[0]).toFixed(1),
            r: 2.8,
            class: "vlp-pedal-dot"
          })
        );
      }

      if (norm.hasBrainBrake) {
        const brainLine = buildLinePath(norm.t, norm.brainBrake, timeToX, pedalToY);
        if (brainLine.pathD) {
          svg.appendChild(createSvgEl("path", { d: brainLine.pathD, class: "vlp-brain-line" }));
        }
        for (let s = 0; s < brainLine.singles.length; s += 1) {
          const xy = brainLine.singles[s].split(",");
          svg.appendChild(
            createSvgEl("circle", {
              cx: xy[0],
              cy: xy[1],
              r: 2.4,
              class: "vlp-brain-dot"
            })
          );
        }
      }
      svg.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: PEDAL_TOP,
          width: activePlotW,
          height: PEDAL_H,
          class: "vlp-plot-border"
        })
      );

      // 4. Event track on shared time axis (ABS, lock, ESC, collision)
      const evLabel = createSvgEl("text", {
        x: PAD_LEFT - 5,
        y: EV_TOP + 11,
        "text-anchor": "end",
        class: "vlp-axis-label"
      });
      evLabel.textContent = "Sự kiện";
      svg.appendChild(evLabel);

      svg.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: EV_TOP,
          width: activePlotW,
          height: EV_H,
          class: "vlp-ev-bg"
        })
      );

      function drawEventRuns(runs, laneY, cls) {
        for (let i = 0; i < runs.length; i += 1) {
          const x1 = timeToX(runs[i].tStart);
          const x2 = timeToX(runs[i].tEnd);
          const w = Math.max(2.5, x2 - x1);
          svg.appendChild(
            createSvgEl("rect", {
              x: x1.toFixed(1),
              y: laneY.toFixed(1),
              width: w.toFixed(1),
              height: "3.5",
              rx: "1",
              class: cls
            })
          );
        }
      }
      drawEventRuns(absRuns, EV_TOP + 2, "vlp-ev-abs");
      drawEventRuns(lockRuns, EV_TOP + 6.5, "vlp-ev-lock");
      drawEventRuns(escRuns, EV_TOP + 11, "vlp-ev-esc");

      svg.appendChild(
        createSvgEl("rect", {
          x: PAD_LEFT,
          y: EV_TOP,
          width: activePlotW,
          height: EV_H,
          class: "vlp-ev-border"
        })
      );

      // Collision marker across all sub-charts if available
      if (hasCollision) {
        const colX = timeToX(clamp(collisionT, tMin, tMax));
        svg.appendChild(
          createSvgEl("line", {
            x1: colX.toFixed(1),
            y1: SPEED_TOP,
            x2: colX.toFixed(1),
            y2: EV_BOT,
            class: "vlp-col-line"
          })
        );
        svg.appendChild(
          createSvgEl("polygon", {
            points:
              colX.toFixed(1) +
              "," +
              (EV_TOP + 2) +
              " " +
              (colX + 4).toFixed(1) +
              "," +
              (EV_TOP + 8) +
              " " +
              colX.toFixed(1) +
              "," +
              (EV_TOP + 14) +
              " " +
              (colX - 4).toFixed(1) +
              "," +
              (EV_TOP + 8),
            class: "vlp-col-mark"
          })
        );
        const nearRight = colX > PAD_LEFT + activePlotW - 56;
        const colTxt = createSvgEl("text", {
          x: (nearRight ? colX - 4 : colX + 4).toFixed(1),
          y: (SPEED_TOP + 10).toFixed(1),
          "text-anchor": nearRight ? "end" : "start",
          class: "vlp-col-label"
        });
        colTxt.textContent = "Va chạm " + formatNumberVi(collisionT, 1) + "s";
        svg.appendChild(colTxt);
      }

      // Shared X-axis time ticks
      const spanS = Math.max(0.1, tMax - tMin);
      const step = chooseTimeTickStep(spanS, activePlotW);
      const firstTick = Math.ceil(tMin / step) * step;
      const tickGroup = createSvgEl("g", { class: "vlp-ticks" });
      for (let tk = firstTick; tk <= tMax + 1e-6; tk += step) {
        const tx = timeToX(tk);
        tickGroup.appendChild(
          createSvgEl("line", {
            x1: tx.toFixed(1),
            y1: EV_BOT,
            x2: tx.toFixed(1),
            y2: EV_BOT + 4,
            class: "vlp-tick"
          })
        );
        const tLbl = createSvgEl("text", {
          x: tx.toFixed(1),
          y: SVG_HEIGHT - 4,
          "text-anchor":
            tx > PAD_LEFT + activePlotW - 18 ? "end" : tx < PAD_LEFT + 16 ? "start" : "middle",
          class: "vlp-axis-label"
        });
        const dec = step < 1 ? 1 : 0;
        tLbl.textContent = formatNumberVi(tk, dec) + "s";
        tickGroup.appendChild(tLbl);
      }
      svg.appendChild(tickGroup);

      // Hover crosshair line
      hoverLine = createSvgEl("line", {
        x1: PAD_LEFT,
        y1: SPEED_TOP,
        x2: PAD_LEFT,
        y2: EV_BOT,
        class: "vlp-hover-line"
      });
      hoverLine.style.display = "none";
      svg.appendChild(hoverLine);

      // Synced cursor group spanning all sub-charts
      cursorGroup = createSvgEl("g", { class: "vlp-cursor" });
      cursorGroup.appendChild(
        createSvgEl("line", {
          x1: 0,
          y1: SPEED_TOP - 2,
          x2: 0,
          y2: EV_BOT,
          class: "vlp-cursor-line"
        })
      );
      cursorGroup.appendChild(
        createSvgEl("polygon", {
          points: "-4," + (SPEED_TOP - 5) + " 4," + (SPEED_TOP - 5) + " 0," + SPEED_TOP,
          class: "vlp-cursor-head"
        })
      );
      cursorSpeedDot = createSvgEl("circle", { cx: 0, cy: SPEED_BOT, r: 3, class: "vlp-speed-dot" });
      cursorDecelDot = createSvgEl("circle", { cx: 0, cy: DECEL_BOT, r: 3, class: "vlp-decel-dot" });
      cursorPedalDot = createSvgEl("circle", { cx: 0, cy: PEDAL_BOT, r: 3, class: "vlp-pedal-dot" });
      cursorGroup.appendChild(cursorSpeedDot);
      cursorGroup.appendChild(cursorDecelDot);
      cursorGroup.appendChild(cursorPedalDot);
      if (norm.hasBrainBrake) {
        cursorBrainDot = createSvgEl("circle", { cx: 0, cy: PEDAL_BOT, r: 2.6, class: "vlp-brain-dot" });
        cursorGroup.appendChild(cursorBrainDot);
      } else {
        cursorBrainDot = null;
      }
      svg.appendChild(cursorGroup);

      // Transparent hit rect for pointer hover & click-to-seek
      const hitRect = createSvgEl("rect", {
        x: PAD_LEFT,
        y: SPEED_TOP,
        width: activePlotW,
        height: EV_BOT - SPEED_TOP,
        class: "vlp-hit"
      });
      const usePointer = typeof window !== "undefined" && "PointerEvent" in window;
      hitRect.addEventListener(usePointer ? "pointermove" : "mousemove", onPointerMove);
      hitRect.addEventListener(usePointer ? "pointerleave" : "mouseleave", onPointerLeave);
      hitRect.addEventListener("click", onChartClick);
      svg.appendChild(hitRect);

      updateCursorVisual();
    }

    drawSvg(currentWidth);

    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(function (entries) {
        if (!entries || entries.length === 0) {
          return;
        }
        const nextW = Math.round(entries[0].contentRect.width);
        if (nextW >= 200 && Math.abs(nextW - currentWidth) >= 2) {
          drawSvg(nextW);
        }
      });
      resizeObserver.observe(stage);
    }

    return {
      setTime: function (t) {
        if (!isFiniteNum(t)) {
          return;
        }
        currentTime = t;
        updateCursorVisual();
      },
      cleanup: function () {
        if (resizeObserver) {
          resizeObserver.disconnect();
          resizeObserver = null;
        }
      }
    };
  }

  function renderVatLyPhanh(container, payload, opts) {
    if (!container) {
      return null;
    }
    const options = opts && typeof opts === "object" ? opts : {};
    const mode = options.mode === "pair" ? "pair" : "single";

    unregisterContainer(container);
    clearNode(container);

    let normSingle = null;
    let normBase = null;
    let normLive = null;

    if (mode === "pair") {
      const p = payload && typeof payload === "object" ? payload : {};
      normBase = normalizePhysics(p.base);
      normLive = normalizePhysics(p.live);
      if (!normBase && !normLive) {
        return {
          empty: true,
          setTime: function () {},
          getTime: function () {
            return null;
          },
          destroy: function () {
            unregisterContainer(container);
            clearNode(container);
          }
        };
      }
    } else {
      normSingle = normalizePhysics(payload);
      if (!normSingle) {
        return {
          empty: true,
          setTime: function () {},
          getTime: function () {
            return null;
          },
          destroy: function () {
            unregisterContainer(container);
            clearNode(container);
          }
        };
      }
    }

    const rootEl = createEl("div", "vlp-root");
    const head = createEl("div", "vlp-head");
    head.appendChild(createEl("span", "vlp-head-title", options.title || "Vật lý phanh"));

    // Show vehicle spec once in the panel header if single mode or if both pair specs match.
    let sharedSpecText = "";
    let showPerColSpec = false;
    if (mode === "pair") {
      const baseSpec = normBase ? normBase.specHeader : "";
      const liveSpec = normLive ? normLive.specHeader : "";
      if (baseSpec && liveSpec && baseSpec === liveSpec) {
        sharedSpecText = baseSpec;
      } else if (baseSpec && !liveSpec) {
        sharedSpecText = baseSpec;
      } else if (!baseSpec && liveSpec) {
        sharedSpecText = liveSpec;
      } else {
        showPerColSpec = true;
      }
    } else {
      sharedSpecText = normSingle.specHeader;
    }

    if (sharedSpecText) {
      head.appendChild(createEl("span", "vlp-spec", sharedSpecText));
    }
    rootEl.appendChild(head);

    const colsWrap = createEl("div", mode === "pair" ? "vlp-cols is-pair" : "vlp-cols");
    const columns = [];
    let currentTime = isFiniteNum(options.initialTime)
      ? options.initialTime
      : (normSingle ? normSingle.t[0] : (normBase ? normBase.t[0] : normLive.t[0]));

    if (mode === "pair") {
      const validList = [normBase, normLive].filter(Boolean);
      const sharedTMin = Math.min.apply(null, validList.map(function (d) { return d.tMin; }));
      const sharedTMax = Math.max.apply(null, validList.map(function (d) { return d.tMax; }));
      const maxV = Math.max.apply(null, validList.map(function (d) { return d.maxVKmh; }));
      const maxD = Math.max.apply(null, validList.map(function (d) { return d.maxDecel; }));
      const maxG = Math.max.apply(null, validList.map(function (d) { return d.maxGripMps2; }));
      const shared = {
        tMin: sharedTMin,
        tMax: sharedTMax,
        speedMax: chooseNiceCeiling(Math.max(maxV * 1.1, 20), [20, 30, 40, 50, 60, 80, 100, 120, 140, 160]),
        decelMax: chooseNiceCeiling(Math.max(maxD * 1.12, maxG * 1.15, 10), [10, 12, 14, 16, 18, 20, 24])
      };

      columns.push(
        buildColumn(colsWrap, normBase, {
          title: options.baseTitle || "Không can thiệp",
          specText: showPerColSpec && normBase ? normBase.specHeader : "",
          collisionT: options.collisionTBase,
          initialTime: currentTime,
          shared: shared,
          onSeek: options.onSeek
        })
      );
      columns.push(
        buildColumn(colsWrap, normLive, {
          title: options.liveTitle || "Có xử lý",
          specText: showPerColSpec && normLive ? normLive.specHeader : "",
          collisionT: options.collisionTLive,
          initialTime: currentTime,
          shared: shared,
          onSeek: options.onSeek
        })
      );
    } else {
      columns.push(
        buildColumn(colsWrap, normSingle, {
          title: options.singleTitle || "",
          specText: "",
          collisionT: options.collisionT,
          initialTime: currentTime,
          shared: null,
          onSeek: options.onSeek
        })
      );
    }

    rootEl.appendChild(colsWrap);
    container.appendChild(rootEl);

    function setTime(t) {
      if (!isFiniteNum(t)) {
        return;
      }
      currentTime = t;
      for (let i = 0; i < columns.length; i += 1) {
        columns[i].setTime(t);
      }
    }

    function cleanup() {
      for (let i = 0; i < columns.length; i += 1) {
        columns[i].cleanup();
      }
    }

    const controller = {
      empty: false,
      setTime: setTime,
      getTime: function () {
        return currentTime;
      },
      destroy: function () {
        unregisterContainer(container);
        clearNode(container);
      }
    };

    mountedInstances.push({
      container: container,
      setTime: setTime,
      cleanup: cleanup
    });

    return controller;
  }

  return {
    G_MPS2: G_MPS2,
    isValidPhysics: isValidPhysics,
    normalizePhysics: normalizePhysics,
    findNearestIndex: findNearestIndex,
    computeStoppingDistance: computeStoppingDistance,
    computeWheelLoadShare: computeWheelLoadShare,
    computeConflictVerdict: computeConflictVerdict,
    computeReadoutAt: computeReadoutAt,
    formatSpecHeader: formatSpecHeader,
    formatSurfaceVi: formatSurfaceVi,
    formatNumberVi: formatNumberVi,
    renderVatLyPhanh: renderVatLyPhanh,
    setVatLyPhanhTime: setVatLyPhanhTime
  };
});
