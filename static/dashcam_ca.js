'use strict';

/*
 * dashcam_ca.js — Client controller for /dashcam-ca (real car dashcam test cases).
 * Reads exclusively from the /api/v1/dashcam/* JSON/JSONL/JPEG endpoints.
 * Only renders split === "test_demo" clips, grouped into VN and foreign optgroups.
 * Preserves T-126 synchronized playback (playToken, nowMs, Promise.all decode)
 * and bridges Panel 3 (window.Dashcam3D) for 3D reconstruction & fork simulation.
 */
(() => {
  const PLAY_FPS = 10;
  let PLAY_INTERVAL_MS = 1000 / PLAY_FPS;
  const EGO_STOPPED_MPS = 0.5;
  const STOPPED_TOOLTIP = 'Xe đang đứng yên; lệnh phanh chỉ giữ xe dừng';

  const GROUP_LABELS = {
    vn: 'Dashcam Việt Nam (test/demo)',
    foreign: 'Dashcam nước ngoài',
  };

  const ACTION_META = {
    keep: {
      key: 'keep',
      label: 'Giữ nguyên',
      cellClass: 'act-keep',
      pillClass: 'live',
      cardClass: 'ok',
    },
    watch: {
      key: 'watch',
      label: 'Theo dõi',
      cellClass: 'act-watch',
      pillClass: 'info',
      cardClass: 'info',
    },
    brake: {
      key: 'brake',
      label: 'Phanh',
      cellClass: 'act-brake',
      pillClass: 'warn',
      cardClass: 'warn',
    },
    brake_hard: {
      key: 'brake_hard',
      label: 'Phanh gấp',
      cellClass: 'act-brake-hard',
      pillClass: 'bad',
      cardClass: 'alarm',
    },
    steer: {
      key: 'steer',
      label: 'Lách',
      cellClass: 'act-steer',
      pillClass: 'steer',
      cardClass: 'steer',
    },
    stopped: {
      key: 'stopped',
      label: 'Đang dừng',
      cellClass: 'act-stopped',
      pillClass: 'stopped',
      cardClass: 'stopped',
    },
  };

  const SUMMARY_ACTION_LABELS = {
    brake_hard: 'Phanh gấp',
    emergency_brake: 'Phanh gấp',
    emergency_stop: 'Phanh gấp',
    hard_brake: 'Phanh gấp',
    aeb: 'Phanh gấp',
    brake: 'Phanh',
    brake_medium: 'Phanh vừa',
    brake_soft: 'Phanh nhẹ',
    slow_down: 'Giảm tốc',
    yield: 'Nhường đường',
    steer: 'Lách',
    steer_left: 'Lách trái',
    steer_right: 'Lách phải',
    swerve: 'Lách tránh',
    evade: 'Lách tránh',
    keep_watch: 'Theo dõi',
    watch: 'Theo dõi',
    keep_low_risk: 'Giữ nguyên',
    keep: 'Giữ nguyên',
    proceed: 'Giữ nguyên',
    passthrough: 'Giữ nguyên',
    none: 'Không can thiệp',
  };

  const GRADE_PILL_CLASS = {
    A: 'live',
    B: 'warn',
    C: 'bad',
  };

  const dom = {
    pageError: document.getElementById('page-error'),
    caseTitle: document.getElementById('case-title'),
    caseSelect: document.getElementById('case-select'),
    metaCamHeight: document.getElementById('meta-cam-height'),
    metaFov: document.getElementById('meta-fov'),
    badgeScale: document.getElementById('badge-scale'),
    badgeMode: document.getElementById('badge-mode'),
    badgeClipInfo: document.getElementById('badge-clip-info'),

    origFrameMeta: document.getElementById('orig-frame-meta'),
    overlayActionPill: document.getElementById('overlay-action-pill'),
    overlayActionRaw: document.getElementById('overlay-action-raw'),
    imgOrig: document.getElementById('img-orig'),
    imgOverlay: document.getElementById('img-overlay'),
    origFallback: document.getElementById('orig-fallback'),
    overlayFallback: document.getElementById('overlay-fallback'),

    btnPlay: document.getElementById('btn-play'),
    btnPlayLabel: document.getElementById('btn-play-label'),
    iconPlay: document.getElementById('icon-play'),
    iconPause: document.getElementById('icon-pause'),
    btnPrev: document.getElementById('btn-prev'),
    btnNext: document.getElementById('btn-next'),
    frameSlider: document.getElementById('frame-slider'),
    frameReadout: document.getElementById('frame-readout'),

    decisionStrip: document.getElementById('decision-strip'),
    timelineTicks: document.getElementById('timeline-ticks'),

    metricsFrameNote: document.getElementById('metrics-frame-note'),
    cardPConflict: document.getElementById('card-p-conflict'),
    valPConflict: document.getElementById('val-p-conflict'),
    subPConflict: document.getElementById('sub-p-conflict'),
    cardTtc: document.getElementById('card-ttc'),
    valTtc: document.getElementById('val-ttc'),
    subTtc: document.getElementById('sub-ttc'),
    cardActor: document.getElementById('card-actor'),
    valActor: document.getElementById('val-actor'),
    pillLane: document.getElementById('pill-lane'),
    subActorDist: document.getElementById('sub-actor-dist'),
    cardAction: document.getElementById('card-action'),
    valAction: document.getElementById('val-action'),
    subAction: document.getElementById('sub-action'),
    rawAction: document.getElementById('raw-action'),
    cardSpeed: document.getElementById('card-speed'),
    valSpeed: document.getElementById('val-speed'),
    subSpeed: document.getElementById('sub-speed'),
    frameReason: document.getElementById('frame-reason'),
    frameReasonText: document.getElementById('frame-reason-text'),

    compareVerdict: document.getElementById('compare-verdict'),
    compareJumps: document.getElementById('compare-jumps'),
    gtOutcome: document.getElementById('gt-outcome'),
    gtDetails: document.getElementById('gt-details'),
    sysDetails: document.getElementById('sys-details'),
    compareCallout: document.getElementById('compare-callout'),
    scaleFootnote: document.getElementById('scale-footnote'),
  };

  const state = {
    cases: [],
    currentCase: null,
    summary: null,
    events: [],
    lanes: null,
    lanesByFrame: null,
    frameCount: 0,
    pos: 0,
    displayedPos: -1,
    fps: PLAY_FPS,
    playing: false,
    playTimer: null,
    playToken: 0,
    stripCells: [],
    activeStripPos: -1,
    loadToken: 0,
    frameToken: 0,
  };

  const preloadOrig = new Image();
  const preloadOverlay = new Image();
  let ctrl3d = null;

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function fmtSec(v, digits) {
    const d = digits === undefined ? 1 : digits;
    return isNum(v) ? `${v.toFixed(d)} s` : '—';
  }

  function fmtPct(ratio, digits) {
    const d = digits === undefined ? 0 : digits;
    return isNum(ratio) ? `${(ratio * 100).toFixed(d)}%` : '—';
  }

  function fmtUncPct(pct) {
    if (!isNum(pct)) return '—';
    return pct >= 10 ? pct.toFixed(0) : pct.toFixed(1);
  }

  function fmtCamHeight(v) {
    return isNum(v) ? `${v.toFixed(2)} m` : '—';
  }

  function fmtFovDeg(v) {
    if (!isNum(v)) return '—';
    return `${Number(v.toFixed(1))}°`;
  }

  function fmtFps(v) {
    if (!isNum(v)) return String(PLAY_FPS);
    return String(Number(v.toFixed(2)));
  }

  function fmtLaneId(laneId) {
    if (!isNum(laneId)) return 'không rõ';
    const n = Math.trunc(laneId);
    if (n === 0) return 'cùng làn';
    if (n < 0) return `làn trái ${Math.abs(n)}`;
    return `làn phải ${n}`;
  }

  function translateSummaryAction(rawAction) {
    if (!rawAction) return 'Không can thiệp';
    const key = String(rawAction).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SUMMARY_ACTION_LABELS, key)) {
      return SUMMARY_ACTION_LABELS[key];
    }
    if (key.includes('hard') || key.includes('emerg')) return 'Phanh gấp';
    if (key.includes('brake') || key.includes('slow')) return 'Phanh';
    if (key.includes('steer') || key.includes('swerve') || key.includes('evade')) return 'Lách';
    if (key.includes('watch')) return 'Theo dõi';
    if (key.includes('keep') || key.includes('pass') || key.includes('proceed')) return 'Giữ nguyên';
    return 'Can thiệp';
  }

  function translateMode(summary) {
    const raw = summary && summary.mode ? String(summary.mode).trim().toLowerCase() : 'online';
    const modePrefix = raw === 'offline' ? 'Ngoại tuyến' : 'Nhân quả (trực tuyến)';
    return `${modePrefix} · M1 + M4 · chỉ camera`;
  }

  function isCleanReasonText(text) {
    if (typeof text !== 'string') return false;
    const trimmed = text.trim();
    if (!trimmed) return false;
    // Guard against accidentally rendering raw snake_case code identifiers
    if (/\b[a-z]+_[a-z0-9_]+\b/i.test(trimmed)) return false;
    return true;
  }

  function getEventTtc(ev) {
    if (!ev) return null;
    if (isNum(ev.tta_s)) return ev.tta_s;
    if (isNum(ev.ttc_s)) return ev.ttc_s;
    if (isNum(ev.ttc)) return ev.ttc;
    return null;
  }

  function getEventBrakePct(ev) {
    if (!ev) return 0;
    if (isNum(ev.brake_pct)) return ev.brake_pct;
    if (ev.cmd && isNum(ev.cmd.brake)) return ev.cmd.brake * 100;
    return 0;
  }

  function isEgoStopped(ev) {
    return Boolean(ev && isNum(ev.v_ego_mps) && ev.v_ego_mps < EGO_STOPPED_MPS);
  }

  function getRawActionText(ev) {
    if (!ev) return '';
    if (typeof ev.action === 'string' && ev.action.trim()) return ev.action.trim();
    if (typeof ev.plan_action === 'string' && ev.plan_action.trim()) return ev.plan_action.trim();
    if (ev.cmd && typeof ev.cmd.mode === 'string' && ev.cmd.mode.trim()) return ev.cmd.mode.trim();
    return '';
  }

  function classifyRawEventAction(ev) {
    if (!ev) return ACTION_META.keep;

    const actionStr = String(ev.action || '').trim().toLowerCase();
    const planStr = String(ev.plan_action || '').trim().toLowerCase();
    const modeStr = String(ev.decision_mode || '').trim().toLowerCase();
    const cmdMode = ev.cmd && ev.cmd.mode ? String(ev.cmd.mode).trim().toLowerCase() : '';
    const combined = `${actionStr} ${planStr} ${cmdMode}`;

    const lateralShift = isNum(ev.lateral_shift_m) ? ev.lateral_shift_m : 0;
    const cmdSteer = ev.cmd && isNum(ev.cmd.steer) ? ev.cmd.steer : 0;
    const brakePct = getEventBrakePct(ev);
    const emergencyStop = Boolean(ev.cmd && ev.cmd.emergency_stop);

    if (
      Math.abs(lateralShift) >= 0.25 ||
      Math.abs(cmdSteer) >= 0.15 ||
      combined.includes('steer') ||
      combined.includes('swerve') ||
      combined.includes('evade') ||
      combined.includes('lane_change')
    ) {
      return ACTION_META.steer;
    }

    if (
      emergencyStop ||
      combined.includes('brake_hard') ||
      combined.includes('hard_brake') ||
      combined.includes('emergency_brake') ||
      combined.includes('emergency_stop') ||
      combined.includes('aeb') ||
      brakePct >= 75
    ) {
      return ACTION_META.brake_hard;
    }

    if (
      combined.includes('brake') ||
      combined.includes('slow') ||
      combined.includes('decel') ||
      combined.includes('yield') ||
      brakePct > 0.5
    ) {
      return ACTION_META.brake;
    }

    if (
      modeStr.includes('watch') ||
      modeStr.includes('caution') ||
      modeStr.includes('monitor') ||
      ev.alert === true
    ) {
      return ACTION_META.watch;
    }

    return ACTION_META.keep;
  }

  function resolveEventAction(ev) {
    const base = classifyRawEventAction(ev);
    const rawAction = getRawActionText(ev);
    const isStoppedBrake =
      isEgoStopped(ev) && (base.key === 'brake_hard' || base.key === 'brake');

    if (isStoppedBrake) {
      return {
        meta: ACTION_META.stopped,
        baseMeta: base,
        isStoppedOverride: true,
        tooltip: STOPPED_TOOLTIP,
        rawAction: rawAction || base.key,
      };
    }

    return {
      meta: base,
      baseMeta: base,
      isStoppedOverride: false,
      tooltip: '',
      rawAction,
    };
  }

  function describeActionDetail(ev, actionMeta) {
    if (!ev) return '—';
    const brakePct = getEventBrakePct(ev);
    const lateralShift = isNum(ev.lateral_shift_m) ? ev.lateral_shift_m : 0;
    const emergencyStop = Boolean(ev.cmd && ev.cmd.emergency_stop);

    if (actionMeta.key === 'stopped') {
      return brakePct > 0
        ? `Xe đang đứng yên · giữ phanh ${Math.round(brakePct)}%`
        : 'Xe đang đứng yên';
    }

    if (actionMeta.key === 'steer') {
      const parts = [];
      if (Math.abs(lateralShift) >= 0.05) {
        const dir = lateralShift < 0 ? 'trái' : 'phải';
        parts.push(`Lách ${dir} ${Math.abs(lateralShift).toFixed(1)} m`);
      } else {
        parts.push('Đánh lái tránh nguy cơ');
      }
      if (brakePct > 0.5) {
        parts.push(`phanh ${Math.round(brakePct)}%`);
      }
      return parts.join(' · ');
    }

    if (actionMeta.key === 'brake_hard') {
      const parts = [];
      if (brakePct > 0) {
        parts.push(`Lực phanh ${Math.round(brakePct)}%`);
      }
      if (emergencyStop) {
        parts.push('dừng khẩn cấp');
      }
      return parts.length ? parts.join(' · ') : 'Phanh mức tối đa';
    }

    if (actionMeta.key === 'brake') {
      return brakePct > 0 ? `Lực phanh ${Math.round(brakePct)}%` : 'Giảm tốc chủ động';
    }

    if (actionMeta.key === 'watch') {
      return ev.alert ? 'Đang phát cảnh báo · sẵn sàng phanh' : 'Theo dõi sát · chưa phanh';
    }

    return 'Giữ làn và tốc độ hiện tại';
  }

  function getScaleInfo(caseItem, summary) {
    const gradeRaw =
      (summary && (summary.grade || summary.scale_grade)) ||
      (caseItem && (caseItem.grade || caseItem.scale_grade)) ||
      null;
    const grade = gradeRaw ? String(gradeRaw).trim().toUpperCase() : null;

    const unc = summary && summary.scale_uncertainty ? summary.scale_uncertainty : null;
    let uncPct = null;
    if (unc && isNum(unc.camera_height_sigma_rel)) {
      uncPct = unc.camera_height_sigma_rel * 100;
    } else if (caseItem && isNum(caseItem.grade_unc_pct)) {
      uncPct = caseItem.grade_unc_pct;
    }

    const focalPct = unc && isNum(unc.focal_sigma_rel) ? unc.focal_sigma_rel * 100 : null;
    const heightRange =
      unc &&
      Array.isArray(unc.height_q05_q95) &&
      unc.height_q05_q95.length >= 2 &&
      isNum(unc.height_q05_q95[0]) &&
      isNum(unc.height_q05_q95[1])
        ? [unc.height_q05_q95[0], unc.height_q05_q95[1]]
        : null;

    return { grade, uncPct, focalPct, heightRange };
  }

  function getClipCameraSpecs(caseItem, summary) {
    const camHeightM =
      summary && isNum(summary.cam_height_m)
        ? summary.cam_height_m
        : caseItem && isNum(caseItem.cam_height_m)
          ? caseItem.cam_height_m
          : null;
    const fovDeg =
      summary && isNum(summary.fov_deg)
        ? summary.fov_deg
        : caseItem && isNum(caseItem.fov_deg)
          ? caseItem.fov_deg
          : null;
    return { camHeightM, fovDeg };
  }

  function setError(message) {
    if (!message) {
      dom.pageError.hidden = true;
      dom.pageError.textContent = '';
      return;
    }
    dom.pageError.textContent = message;
    dom.pageError.hidden = false;
  }

  function clearChildren(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function appendKv(dl, label, value, isMono) {
    const wrap = document.createElement('div');
    wrap.className = 'kv-item';

    const dt = document.createElement('dt');
    dt.textContent = label;

    const dd = document.createElement('dd');
    dd.textContent = value;
    if (isMono) {
      dd.className = 'mono';
    }

    wrap.appendChild(dt);
    wrap.appendChild(dd);
    dl.appendChild(wrap);
  }

  function normalizeSplit(value) {
    if (typeof value !== 'string') return '';
    return value.trim().toLowerCase();
  }

  function normalizeGroup(value) {
    if (typeof value !== 'string') return 'foreign';
    return value.trim().toLowerCase() === 'vn' ? 'vn' : 'foreign';
  }

  function normalizeCasesPayload(data) {
    const list = Array.isArray(data)
      ? data
      : data && Array.isArray(data.cases)
        ? data.cases
        : data && Array.isArray(data.items)
          ? data.items
          : [];
    // Show only split === "test_demo" clips; train_trial clips must never appear on this page.
    return list.filter(
      (item) => item && item.id != null && normalizeSplit(item.split) === 'test_demo'
    );
  }

  function groupCases(cases) {
    const vn = [];
    const foreign = [];
    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      if (normalizeGroup(c.group) === 'vn') {
        vn.push(c);
      } else {
        foreign.push(c);
      }
    }
    return { vn, foreign, ordered: vn.concat(foreign) };
  }

  function parseEventsPayload(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    }
    const lines = trimmed.split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      out.push(JSON.parse(line));
    }
    return out;
  }

  function buildLanesIndex(lanesData) {
    if (!lanesData || !Array.isArray(lanesData.frames)) return null;
    const map = new Map();
    for (let i = 0; i < lanesData.frames.length; i += 1) {
      const f = lanesData.frames[i];
      if (!f) continue;
      const key = isNum(f.frame) ? f.frame : isNum(f.idx) ? f.idx : i;
      map.set(key, f);
    }
    return map;
  }

  function lookupActorLane(frameIdx, actorId) {
    if (!state.lanesByFrame || actorId == null) {
      return { laneId: null, distM: null };
    }
    const laneFrame = state.lanesByFrame.get(frameIdx);
    if (!laneFrame || !Array.isArray(laneFrame.actors)) {
      return { laneId: null, distM: null };
    }
    for (let i = 0; i < laneFrame.actors.length; i += 1) {
      const a = laneFrame.actors[i];
      if (!a) continue;
      const aid = a.id != null ? a.id : a.actor_id;
      if (aid === actorId) {
        const laneId = isNum(a.lane_id) ? a.lane_id : null;
        let distM = null;
        if (
          Array.isArray(a.ground_contact_ego) &&
          a.ground_contact_ego.length >= 3 &&
          isNum(a.ground_contact_ego[2])
        ) {
          distM = a.ground_contact_ego[2];
        }
        return { laneId, distM };
      }
    }
    return { laneId: null, distM: null };
  }

  function computeClipFps(events) {
    if (events.length >= 2) {
      for (let i = 1; i < events.length; i += 1) {
        if (isNum(events[i].t) && isNum(events[i - 1].t)) {
          const dt = events[i].t - events[i - 1].t;
          if (dt > 0.001 && dt < 2.0) {
            return 1 / dt;
          }
        }
      }
    }
    return PLAY_FPS;
  }

  function getFrameIdxAtPos(pos) {
    const ev = state.events[pos];
    if (ev && isNum(ev.idx)) return Math.trunc(ev.idx);
    return pos;
  }

  function getTimeAtPos(pos) {
    const ev = state.events[pos];
    if (ev && isNum(ev.t)) return ev.t;
    return null;
  }

  function findClosestPosByTime(targetT) {
    if (!isNum(targetT) || state.events.length === 0) return 0;
    let bestPos = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < state.events.length; i += 1) {
      const t = state.events[i] && isNum(state.events[i].t) ? state.events[i].t : null;
      if (t == null) continue;
      const diff = Math.abs(t - targetT);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPos = i;
      }
    }
    return bestPos;
  }

  function findPosByFrameIdx(targetIdx) {
    if (!isNum(targetIdx)) return 0;
    for (let i = 0; i < state.events.length; i += 1) {
      if (state.events[i] && state.events[i].idx === targetIdx) {
        return i;
      }
    }
    return Math.max(0, Math.min(state.frameCount - 1, Math.trunc(targetIdx)));
  }

  function updatePlayButton() {
    dom.btnPlay.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
    dom.btnPlay.classList.toggle('is-active', state.playing);
    dom.iconPlay.hidden = state.playing;
    dom.iconPause.hidden = !state.playing;
    dom.btnPlayLabel.textContent = state.playing ? 'Tạm dừng' : 'Phát';
  }

  function pause(opts) {
    const notify3d = !(opts && opts.notify3d === false);
    if (state.playTimer !== null) {
      window.clearTimeout(state.playTimer);
      state.playTimer = null;
    }
    const wasPlaying = state.playing;
    state.playToken += 1;
    state.playing = false;
    updatePlayButton();
    if (wasPlaying && notify3d && ctrl3d) {
      ctrl3d.onVideoPlayStateChange(false);
    }
  }

  function play(opts) {
    if (state.frameCount <= 1) return;
    const notify3d = !(opts && opts.notify3d === false);
    if (notify3d && ctrl3d && ctrl3d.isForkActive()) {
      ctrl3d.resumeVideo();
      return;
    }

    const hasExplicitStart = opts && isNum(opts.startAtPos);
    const restartFromStart = !hasExplicitStart && state.pos >= state.frameCount - 1;
    pause({ notify3d: false });
    state.playing = true;
    updatePlayButton();

    if (notify3d && ctrl3d) {
      ctrl3d.onVideoPlayStateChange(true);
      if (!state.playing) return;
    }

    const playToken = state.playToken;
    const intervalMs = PLAY_INTERVAL_MS > 0 ? PLAY_INTERVAL_MS : 1000 / PLAY_FPS;

    (async () => {
      if (hasExplicitStart) {
        await setPos(opts.startAtPos, { source: 'resume' });
        if (!state.playing || playToken !== state.playToken) return;
      } else if (restartFromStart) {
        await setPos(0, { source: 'restart' });
        if (!state.playing || playToken !== state.playToken) return;
      }

      const startPos = state.pos;
      const startTime = nowMs();
      let lastPos = startPos;

      const scheduleNext = () => {
        if (!state.playing || playToken !== state.playToken) return;
        if (lastPos >= state.frameCount - 1) {
          pause();
          return;
        }
        const nextDue = startTime + (lastPos + 1 - startPos) * intervalMs;
        const waitMs = Math.max(0, nextDue - nowMs());
        state.playTimer = window.setTimeout(runTick, waitMs);
      };

      const runTick = async () => {
        state.playTimer = null;
        if (!state.playing || playToken !== state.playToken) return;
        if (lastPos >= state.frameCount - 1) {
          pause();
          return;
        }

        // Skip ahead to match wall-clock elapsed time if previous frame took >1 interval
        const elapsed = nowMs() - startTime;
        const timeBasedPos = startPos + Math.floor(elapsed / intervalMs);
        const nextPos = Math.min(
          state.frameCount - 1,
          Math.max(lastPos + 1, timeBasedPos)
        );
        lastPos = nextPos;

        await setPos(nextPos, { source: 'play' });
        scheduleNext();
      };

      scheduleNext();
    })();
  }

  function togglePlay() {
    if (state.playing) {
      pause();
    } else {
      play();
    }
  }

  function stepFrame(delta) {
    if (state.frameCount <= 0) return;
    const next = Math.max(0, Math.min(state.frameCount - 1, state.pos + delta));
    setPos(next, { source: 'step' });
  }

  function syncConflictMarkerOnStrip() {
    if (!ctrl3d || !state.stripCells.length) return;
    const st = ctrl3d.getState();
    const cPos =
      st && st.hasConflict && st.conflictIdx !== null
        ? findPosByFrameIdx(st.conflictIdx)
        : -1;
    for (let i = 0; i < state.stripCells.length; i += 1) {
      state.stripCells[i].classList.toggle('is-conflict-idx', cPos >= 0 && i === cPos);
    }
  }

  function onPauseRequestedBy3D(conflictIdx) {
    pause({ notify3d: false });
    if (state.frameCount <= 0 || !isNum(conflictIdx)) return;
    const cPos = findPosByFrameIdx(conflictIdx);
    if (cPos !== state.pos) {
      setPos(cPos, { source: 'conflict-lock', notify3d: false });
    }
  }

  function onResumeRequestedBy3D(conflictIdx) {
    if (state.frameCount <= 0) return;
    const basePos = isNum(conflictIdx) ? findPosByFrameIdx(conflictIdx) : state.pos;
    if (basePos >= state.frameCount - 1) {
      pause({ notify3d: false });
      return;
    }
    const nextPos = Math.min(state.frameCount - 1, basePos + 1);
    play({ startAtPos: nextPos, notify3d: false });
  }

  function onSeekRequestedBy3D(targetIdx) {
    pause({ notify3d: false });
    if (state.frameCount <= 0 || !isNum(targetIdx)) return;
    const targetPos = findPosByFrameIdx(targetIdx);
    setPos(targetPos, { source: '3d-seek', notify3d: false });
  }

  function init3DController() {
    if (
      typeof window !== 'undefined' &&
      window.Dashcam3D &&
      typeof window.Dashcam3D.init === 'function'
    ) {
      ctrl3d = window.Dashcam3D.init({
        pauseVideo: onPauseRequestedBy3D,
        resumeVideo: onResumeRequestedBy3D,
        seekVideo: onSeekRequestedBy3D,
        onStateChange: syncConflictMarkerOnStrip,
      });
    }
  }

  function renderCaseHeader() {
    const item = state.currentCase;
    const summary = state.summary;

    const title = (item && item.title) || 'Tình huống dashcam';
    dom.caseTitle.textContent = title;
    document.title = `VDriSafe · ${title}`;

    const camSpecs = getClipCameraSpecs(item, summary);
    dom.metaCamHeight.textContent = fmtCamHeight(camSpecs.camHeightM);
    dom.metaFov.textContent = fmtFovDeg(camSpecs.fovDeg);

    const scale = getScaleInfo(item, summary);
    const gradeCls = scale.grade && GRADE_PILL_CLASS[scale.grade] ? GRADE_PILL_CLASS[scale.grade] : '';
    dom.badgeScale.className = gradeCls ? `pill ${gradeCls}` : 'pill';

    if (scale.grade && isNum(scale.uncPct)) {
      dom.badgeScale.textContent = `${scale.grade} (±${fmtUncPct(scale.uncPct)}%)`;
    } else if (scale.grade) {
      dom.badgeScale.textContent = scale.grade;
    } else {
      dom.badgeScale.textContent = '—';
    }

    const tooltipParts = [];
    if (isNum(scale.uncPct)) {
      tooltipParts.push(`Sai số tỉ lệ chiều cao camera: ±${scale.uncPct.toFixed(1)}%`);
    }
    if (isNum(scale.focalPct)) {
      tooltipParts.push(`Sai số tiêu cự: ±${scale.focalPct.toFixed(1)}%`);
    }
    if (tooltipParts.length) {
      dom.badgeScale.title = tooltipParts.join(' · ');
    } else {
      dom.badgeScale.removeAttribute('title');
    }

    dom.badgeMode.textContent = translateMode(summary);

    const nFrames =
      (summary && isNum(summary.n_frames) && summary.n_frames) ||
      (item && isNum(item.n_frames) && item.n_frames) ||
      state.frameCount;
    const lastEv = state.events.length ? state.events[state.events.length - 1] : null;
    const infoParts = [];
    if (isNum(nFrames) && nFrames > 0) {
      infoParts.push(`${nFrames} khung`);
    }
    if (lastEv && isNum(lastEv.t)) {
      infoParts.push(`${lastEv.t.toFixed(1)} s`);
    }
    if (state.lanes && state.lanes.metrics && isNum(state.lanes.metrics.ego_lane_width_median_m)) {
      infoParts.push(`Bề rộng làn trung vị: ${state.lanes.metrics.ego_lane_width_median_m.toFixed(2)} m`);
    }
    dom.badgeClipInfo.textContent = infoParts.join(' · ');
  }

  function renderDecisionStrip() {
    clearChildren(dom.decisionStrip);
    clearChildren(dom.timelineTicks);
    state.stripCells = [];
    state.activeStripPos = -1;

    if (state.frameCount <= 0) {
      const empty = document.createElement('div');
      empty.className = 'strip-empty';
      empty.textContent = 'Chưa có dữ liệu khung hình.';
      dom.decisionStrip.appendChild(empty);
      return;
    }

    const gt = state.summary && state.summary.ground_truth_in_video;
    const collisionFrame = gt && isNum(gt.collision_frame) ? gt.collision_frame : null;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < state.frameCount; i += 1) {
      const ev = state.events[i] || null;
      const frameIdx = getFrameIdxAtPos(i);
      const actionInfo = ev ? resolveEventAction(ev) : null;
      const act = actionInfo ? actionInfo.meta : null;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `strip-cell ${act ? act.cellClass : 'act-unknown'}`;
      if (ev && ev.alert === true) {
        btn.classList.add('has-alert');
      }
      if (collisionFrame !== null && frameIdx === collisionFrame) {
        btn.classList.add('has-collision');
      }

      const tStr = ev && isNum(ev.t) ? `${ev.t.toFixed(1)} s` : `khung #${frameIdx}`;
      const pStr = ev && isNum(ev.p_conflict) ? ` · P=${ev.p_conflict.toFixed(2)}` : '';
      const alertStr = ev && ev.alert === true ? ' · Cảnh báo' : '';
      const rawStr =
        actionInfo && actionInfo.isStoppedOverride && actionInfo.rawAction
          ? ` [${actionInfo.rawAction}]`
          : '';
      const baseLabel = `Khung #${frameIdx} (${tStr}) — ${act ? act.label : 'Không rõ'}${rawStr}${pStr}${alertStr}`;
      if (actionInfo && actionInfo.tooltip) {
        btn.title = `${actionInfo.tooltip} — ${baseLabel}`;
        btn.setAttribute('aria-label', `${baseLabel} · ${actionInfo.tooltip}`);
      } else {
        btn.title = baseLabel;
        btn.setAttribute('aria-label', baseLabel);
      }
      btn.dataset.pos = String(i);

      frag.appendChild(btn);
      state.stripCells.push(btn);
    }
    dom.decisionStrip.appendChild(frag);

    // Time ticks underneath the strip (strictly from event timestamps)
    const tickCount = Math.min(5, state.frameCount);
    if (tickCount >= 2) {
      for (let k = 0; k < tickCount; k += 1) {
        const idxPos = Math.round((k * (state.frameCount - 1)) / (tickCount - 1));
        const t = getTimeAtPos(idxPos);
        const span = document.createElement('span');
        span.textContent = t !== null ? `${t.toFixed(1)} s` : `#${getFrameIdxAtPos(idxPos)}`;
        dom.timelineTicks.appendChild(span);
      }
    }

    syncConflictMarkerOnStrip();
  }

  function renderCompareBox() {
    clearChildren(dom.gtDetails);
    clearChildren(dom.sysDetails);
    clearChildren(dom.compareJumps);

    const summary = state.summary;
    if (!summary) {
      dom.compareVerdict.className = 'pill text-pill';
      dom.compareVerdict.textContent = '—';
      dom.gtOutcome.textContent = '—';
      dom.compareCallout.hidden = true;
      dom.scaleFootnote.hidden = true;
      return;
    }

    const gt = summary.ground_truth_in_video || {};
    const impact = gt.impact || {};
    const tImpact = isNum(impact.t_impact) ? impact.t_impact : null;
    const collisionFrame = isNum(gt.collision_frame) ? gt.collision_frame : null;
    const hasCollision = tImpact !== null || collisionFrame !== null;

    // Left column: what happened in the video
    if (hasCollision) {
      const whenParts = [];
      if (tImpact !== null) whenParts.push(`lúc ${tImpact.toFixed(1)} s`);
      if (collisionFrame !== null) whenParts.push(`khung #${collisionFrame}`);
      dom.gtOutcome.textContent = `Có va chạm trong video (${whenParts.join(', ')})`;
    } else {
      dom.gtOutcome.textContent = 'Không có va chạm trong video gốc';
    }

    if (isNum(impact.score_max)) {
      appendKv(dom.gtDetails, 'Chỉ số giật cực đại', impact.score_max.toFixed(2), true);
    }
    if (isNum(impact.threshold)) {
      appendKv(dom.gtDetails, 'Ngưỡng nhận diện va chạm', impact.threshold.toFixed(1), true);
    }
    if (tImpact !== null) {
      appendKv(dom.gtDetails, 'Thời điểm va chạm', fmtSec(tImpact, 1), true);
    }
    if (collisionFrame !== null) {
      appendKv(dom.gtDetails, 'Khung va chạm', `#${collisionFrame}`, true);
    }

    // Right column: system reaction from summary.json
    const nFrames = isNum(summary.n_frames) ? summary.n_frames : state.frameCount;
    const firstAlertT = isNum(summary.first_alert_t) ? summary.first_alert_t : null;
    const firstActionT = isNum(summary.first_action_t) ? summary.first_action_t : null;
    const actionLabel = translateSummaryAction(summary.action);

    appendKv(dom.sysDetails, 'Cảnh báo đầu tiên', firstAlertT !== null ? fmtSec(firstAlertT, 1) : 'Không có', firstAlertT !== null);
    appendKv(dom.sysDetails, 'Can thiệp đầu tiên', firstActionT !== null ? fmtSec(firstActionT, 1) : 'Không có', firstActionT !== null);
    appendKv(dom.sysDetails, 'Hành động mạnh nhất', actionLabel, false);
    appendKv(dom.sysDetails, 'Lực phanh tối đa', isNum(summary.max_brake) ? fmtPct(summary.max_brake, 0) : '—', true);
    appendKv(
      dom.sysDetails,
      'Xác suất xung đột cực đại',
      isNum(summary.p_max)
        ? isNum(summary.theta_m1)
          ? `${summary.p_max.toFixed(2)} (ngưỡng ${summary.theta_m1.toFixed(2)})`
          : summary.p_max.toFixed(2)
        : '—',
      true
    );
    appendKv(dom.sysDetails, 'TTC nhỏ nhất dự đoán', isNum(summary.min_ttc_pred_s) ? fmtSec(summary.min_ttc_pred_s, 1) : '—', true);

    if (isNum(summary.n_alert_frames)) {
      appendKv(dom.sysDetails, 'Số khung cảnh báo', nFrames ? `${summary.n_alert_frames} / ${nFrames}` : String(summary.n_alert_frames), true);
    }
    if (isNum(summary.n_action_frames)) {
      appendKv(dom.sysDetails, 'Số khung can thiệp', nFrames ? `${summary.n_action_frames} / ${nFrames}` : String(summary.n_action_frames), true);
    }

    // Quick jump buttons for key timestamps
    if (firstActionT !== null && state.events.length > 0) {
      const btnAct = document.createElement('button');
      btnAct.type = 'button';
      btnAct.className = 'tbtn tbtn-sm';
      btnAct.textContent = `Tới can thiệp đầu (${firstActionT.toFixed(1)} s)`;
      btnAct.addEventListener('click', () => {
        pause();
        setPos(findClosestPosByTime(firstActionT), { source: 'scrub' });
      });
      dom.compareJumps.appendChild(btnAct);
    }

    if (firstAlertT !== null && state.events.length > 0) {
      const btnAlert = document.createElement('button');
      btnAlert.type = 'button';
      btnAlert.className = 'tbtn tbtn-sm';
      btnAlert.textContent = `Tới cảnh báo đầu (${firstAlertT.toFixed(1)} s)`;
      btnAlert.addEventListener('click', () => {
        pause();
        setPos(findClosestPosByTime(firstAlertT), { source: 'scrub' });
      });
      dom.compareJumps.appendChild(btnAlert);
    }

    if (hasCollision && state.events.length > 0) {
      const btnImpact = document.createElement('button');
      btnImpact.type = 'button';
      btnImpact.className = 'tbtn tbtn-sm';
      btnImpact.textContent =
        tImpact !== null
          ? `Tới lúc va chạm (${tImpact.toFixed(1)} s)`
          : `Tới khung va chạm (#${collisionFrame})`;
      btnImpact.addEventListener('click', () => {
        pause();
        if (collisionFrame !== null) {
          setPos(findPosByFrameIdx(collisionFrame), { source: 'scrub' });
        } else if (tImpact !== null) {
          setPos(findClosestPosByTime(tImpact), { source: 'scrub' });
        }
      });
      dom.compareJumps.appendChild(btnImpact);
    }

    // Honest verdict + callout
    const rawAction = String(summary.action || '').trim().toLowerCase();
    const systemBraked =
      (isNum(summary.max_brake) && summary.max_brake > 0.01) ||
      rawAction.includes('brake') ||
      rawAction.includes('emergency') ||
      rawAction.includes('slow');
    const systemSteered =
      rawAction.includes('steer') || rawAction.includes('swerve') || rawAction.includes('evade');
    const systemAlerted =
      firstAlertT !== null || (isNum(summary.n_alert_frames) && summary.n_alert_frames > 0);
    const systemActed =
      systemBraked ||
      systemSteered ||
      firstActionT !== null ||
      (isNum(summary.n_action_frames) && summary.n_action_frames > 0);

    clearChildren(dom.compareCallout);
    const leadStrong = document.createElement('strong');
    const bodySpan = document.createElement('span');

    if (!hasCollision && (systemBraked || systemActed || systemAlerted)) {
      const isBrakeFault = systemBraked || systemActed;
      dom.compareVerdict.className = isBrakeFault ? 'pill bad text-pill' : 'pill warn text-pill';
      dom.compareVerdict.textContent = 'Cảnh báo nhầm';
      dom.compareCallout.className = isBrakeFault
        ? 'compare-callout is-false-alarm'
        : 'compare-callout is-warn';

      leadStrong.textContent = 'Cảnh báo nhầm: ';
      const detailBits = [];
      if (systemBraked) {
        detailBits.push(
          `hệ thống đã kích hoạt ${actionLabel.toLowerCase()}` +
            (isNum(summary.max_brake) ? ` (lực phanh tối đa ${fmtPct(summary.max_brake, 0)})` : '')
        );
      } else if (systemSteered) {
        detailBits.push(`hệ thống đã kích hoạt ${actionLabel.toLowerCase()}`);
      } else {
        detailBits.push('hệ thống đã phát cảnh báo');
      }
      if (firstActionT !== null) {
        detailBits.push(`can thiệp từ ${firstActionT.toFixed(1)} s`);
      }
      if (firstAlertT !== null) {
        detailBits.push(`cảnh báo từ ${firstAlertT.toFixed(1)} s`);
      }
      if (isNum(summary.n_action_frames) && nFrames > 0) {
        detailBits.push(`${summary.n_action_frames}/${nFrames} khung can thiệp`);
      }
      bodySpan.textContent =
        `Video thực tế không xảy ra va chạm, nhưng ${detailBits.join(', ')}. ` +
        'Đây là trường hợp báo động / phanh thừa trên dữ liệu dashcam thực tế.';
    } else if (!hasCollision) {
      dom.compareVerdict.className = 'pill live text-pill';
      dom.compareVerdict.textContent = 'Phù hợp';
      dom.compareCallout.className = 'compare-callout is-ok';
      leadStrong.textContent = 'Phù hợp với thực tế: ';
      bodySpan.textContent =
        'Video thực tế không xảy ra va chạm và hệ thống không phát cảnh báo nhầm hay phanh thừa.';
    } else if (systemActed || systemAlerted) {
      const candidates = [];
      if (firstAlertT !== null) candidates.push(firstAlertT);
      if (firstActionT !== null) candidates.push(firstActionT);
      const earliestT = candidates.length ? Math.min(...candidates) : null;

      if (tImpact !== null && earliestT !== null && earliestT < tImpact) {
        const leadS = tImpact - earliestT;
        dom.compareVerdict.className = 'pill live text-pill';
        dom.compareVerdict.textContent = `Cảnh báo sớm ${leadS.toFixed(1)} s`;
        dom.compareCallout.className = 'compare-callout is-ok';
        leadStrong.textContent = 'Phát hiện trước va chạm: ';
        bodySpan.textContent =
          `Hệ thống phản ứng từ ${earliestT.toFixed(1)} s (trước va chạm ${leadS.toFixed(1)} s) với hành động ${actionLabel.toLowerCase()}.`;
      } else if (tImpact !== null && earliestT !== null) {
        const lateS = earliestT - tImpact;
        dom.compareVerdict.className = 'pill warn text-pill';
        dom.compareVerdict.textContent = 'Cảnh báo muộn';
        dom.compareCallout.className = 'compare-callout is-warn';
        leadStrong.textContent = 'Cảnh báo muộn: ';
        bodySpan.textContent =
          `Hệ thống chỉ phản ứng lúc ${earliestT.toFixed(1)} s (muộn hơn thời điểm va chạm ${lateS.toFixed(1)} s) với hành động ${actionLabel.toLowerCase()}.`;
      } else {
        dom.compareVerdict.className = 'pill live text-pill';
        dom.compareVerdict.textContent = 'Đã phát hiện';
        dom.compareCallout.className = 'compare-callout is-ok';
        leadStrong.textContent = 'Hệ thống có phản ứng: ';
        bodySpan.textContent = `Hệ thống chọn hành động ${actionLabel.toLowerCase()} trong clip có va chạm.`;
      }
    } else {
      dom.compareVerdict.className = 'pill bad text-pill';
      dom.compareVerdict.textContent = 'Bỏ sót cảnh báo';
      dom.compareCallout.className = 'compare-callout is-false-alarm';
      leadStrong.textContent = 'Bỏ sót cảnh báo: ';
      bodySpan.textContent =
        'Video thực tế xảy ra va chạm nhưng hệ thống không phát cảnh báo và không can thiệp.';
    }

    dom.compareCallout.appendChild(leadStrong);
    dom.compareCallout.appendChild(bodySpan);
    dom.compareCallout.hidden = false;

    // Scale uncertainty & camera-only footnote (strictly from summary.json numbers)
    const scale = getScaleInfo(state.currentCase, summary);
    const notes = [];
    if (isNum(scale.uncPct)) {
      let s = `Độ sâu ước lượng từ camera đơn có sai số chiều cao camera ±${scale.uncPct.toFixed(1)}%`;
      if (scale.heightRange) {
        s += ` (khoảng tin cậy 90%: ${scale.heightRange[0].toFixed(2)}–${scale.heightRange[1].toFixed(2)} m)`;
      }
      if (isNum(scale.focalPct)) {
        s += ` và sai số tiêu cự ±${scale.focalPct.toFixed(1)}%`;
      }
      s += '; TTC gần như không phụ thuộc tỉ lệ, nhưng khoảng cách phanh chịu sai số tương ứng.';
      notes.push(s);
    }
    if (summary.m2_4d) {
      notes.push('Không chạy mô hình 4D dùng LiDAR vì clip dashcam chỉ có hình ảnh camera.');
    }

    if (notes.length > 0) {
      dom.scaleFootnote.textContent = notes.join(' ');
      dom.scaleFootnote.hidden = false;
    } else {
      dom.scaleFootnote.hidden = true;
    }
  }

  async function updateFrameImages(caseId, pos, frameIdx, tSec, clipTitle, token, loadToken, onCommit) {
    const encodedId = encodeURIComponent(caseId);
    const base = `/api/v1/dashcam/cases/${encodedId}/frames/${frameIdx}`;
    const origUrl = `${base}/orig.jpg`;
    const overlayUrl = `${base}/overlay.jpg`;
    const timeLabel = tSec !== null ? ` (${tSec.toFixed(1)} s)` : '';

    const nextOrig = new Image();
    const nextOverlay = new Image();
    nextOrig.src = origUrl;
    nextOverlay.src = overlayUrl;

    try {
      await Promise.all([nextOrig.decode(), nextOverlay.decode()]);
    } catch (_err) {
      // Fallback: proceed to set both visible src directly below
    }

    // Discard stale decode if another frame or case was requested meanwhile
    if (token !== state.frameToken || loadToken !== state.loadToken) {
      return false;
    }

    dom.origFallback.hidden = true;
    dom.overlayFallback.hidden = true;
    dom.imgOrig.classList.remove('is-broken');
    dom.imgOverlay.classList.remove('is-broken');

    dom.imgOrig.alt = `Khung hình gốc #${frameIdx}${timeLabel} — ${clipTitle}`;
    dom.imgOverlay.alt = `Khung hình hệ thống xử lý #${frameIdx}${timeLabel} — ${clipTitle}`;

    // Swap both visible images and synchronized frame UI in the same tick
    dom.imgOrig.src = origUrl;
    dom.imgOverlay.src = overlayUrl;
    state.displayedPos = pos;

    if (typeof onCommit === 'function') {
      onCommit();
    }

    // Preload next frame smoothly (both orig and overlay)
    if (pos + 1 < state.frameCount) {
      const nextIdx = getFrameIdxAtPos(pos + 1);
      const nextBase = `/api/v1/dashcam/cases/${encodedId}/frames/${nextIdx}`;
      preloadOrig.src = `${nextBase}/orig.jpg`;
      preloadOverlay.src = `${nextBase}/overlay.jpg`;
    }

    return true;
  }

  function renderCurrentFrame(opts) {
    const token = state.frameToken + 1;
    state.frameToken = token;
    const loadToken = state.loadToken;
    const source = (opts && opts.source) || 'sync';
    const notify3d = !(opts && opts.notify3d === false);

    const item = state.currentCase;
    if (!item || state.frameCount <= 0) {
      state.displayedPos = -1;
      dom.frameReadout.textContent = '—';
      dom.origFrameMeta.textContent = '—';
      dom.overlayActionPill.className = 'pill text-pill';
      dom.overlayActionPill.textContent = '—';
      dom.overlayActionPill.removeAttribute('title');
      dom.overlayActionRaw.textContent = '';
      dom.overlayActionRaw.hidden = true;
      dom.cardAction.className = 'fig';
      dom.cardAction.removeAttribute('title');
      dom.valAction.textContent = '—';
      dom.valAction.removeAttribute('title');
      dom.subAction.textContent = '—';
      dom.rawAction.textContent = '';
      dom.rawAction.hidden = true;
      return Promise.resolve(false);
    }

    const pos = state.pos;
    const ev = state.events[pos] || null;
    const frameIdx = getFrameIdxAtPos(pos);
    const tSec = getTimeAtPos(pos);
    const lastT = getTimeAtPos(state.frameCount - 1);

    // Keep clip-level slider bounds and play availability updated immediately
    dom.frameSlider.max = String(Math.max(0, state.frameCount - 1));
    dom.btnPlay.disabled = state.frameCount <= 1;

    const commitFrameUi = () => {
      // Sync slider and prev/next buttons
      dom.frameSlider.value = String(pos);
      dom.btnPrev.disabled = pos <= 0;
      dom.btnNext.disabled = pos >= state.frameCount - 1;

      // Frame readout
      const tPart = tSec !== null
        ? lastT !== null
          ? `${tSec.toFixed(1)} s / ${lastT.toFixed(1)} s`
          : `${tSec.toFixed(1)} s`
        : '';
      dom.frameReadout.textContent =
        `Khung ${pos + 1} / ${state.frameCount}` +
        (tPart ? ` · ${tPart}` : '') +
        ` · ${fmtFps(state.fps)} fps`;

      dom.origFrameMeta.textContent =
        `Khung #${frameIdx}` + (tSec !== null ? ` · ${tSec.toFixed(1)} s` : '');
      dom.metricsFrameNote.textContent =
        `Khung #${frameIdx}` +
        (tSec !== null ? ` · t = ${tSec.toFixed(1)} s` : '') +
        (ev && isNum(ev.n_visible) ? ` · ${ev.n_visible} đối tượng quan sát được` : '');

      // Update decision strip active marker in O(1)
      if (state.activeStripPos >= 0 && state.stripCells[state.activeStripPos]) {
        state.stripCells[state.activeStripPos].classList.remove('is-current');
        state.stripCells[state.activeStripPos].removeAttribute('aria-current');
      }
      if (state.stripCells[pos]) {
        state.stripCells[pos].classList.add('is-current');
        state.stripCells[pos].setAttribute('aria-current', 'true');
      }
      state.activeStripPos = pos;

      // Action classification (with ego speed < 0.5 m/s -> "Đang dừng" override)
      const actionInfo = resolveEventAction(ev);
      const actionMeta = actionInfo.meta;
      dom.overlayActionPill.className = ev ? `pill ${actionMeta.pillClass} text-pill` : 'pill text-pill';
      dom.overlayActionPill.textContent = ev ? actionMeta.label : '—';
      if (ev && actionInfo.isStoppedOverride) {
        dom.overlayActionPill.title = actionInfo.tooltip;
        dom.overlayActionRaw.textContent = actionInfo.rawAction;
        dom.overlayActionRaw.title = actionInfo.tooltip;
        dom.overlayActionRaw.hidden = false;
      } else {
        dom.overlayActionPill.removeAttribute('title');
        dom.overlayActionRaw.textContent = '';
        dom.overlayActionRaw.removeAttribute('title');
        dom.overlayActionRaw.hidden = true;
      }

      // Card 1: Conflict probability
      const pConflict = ev && isNum(ev.p_conflict) ? ev.p_conflict : null;
      const theta = state.summary && isNum(state.summary.theta_m1) ? state.summary.theta_m1 : null;
      dom.valPConflict.textContent = pConflict !== null ? pConflict.toFixed(2) : '—';

      const pSubParts = [];
      if (pConflict !== null) pSubParts.push(fmtPct(pConflict, 0));
      if (ev && ev.alert === true) {
        pSubParts.push('Đang cảnh báo');
      } else if (theta !== null) {
        pSubParts.push(`Ngưỡng ${theta.toFixed(2)}`);
      }
      dom.subPConflict.textContent = pSubParts.length ? pSubParts.join(' · ') : '—';

      dom.cardPConflict.className = 'fig';
      if (ev && ev.alert === true) {
        dom.cardPConflict.classList.add('alarm');
      } else if (pConflict !== null && pConflict >= 0.35) {
        dom.cardPConflict.classList.add('warn');
      }

      // Card 2: TTC (uses tta_s from sample events JSONL, fallback ttc_s/ttc)
      const ttcVal = getEventTtc(ev);
      dom.valTtc.textContent = ttcVal !== null ? `${ttcVal.toFixed(2)} s` : '—';
      dom.cardTtc.className = 'fig';
      if (ttcVal === null) {
        dom.subTtc.textContent = 'Không có nguy cơ trực diện';
      } else if (ttcVal <= 1.0) {
        dom.cardTtc.classList.add('alarm');
        dom.subTtc.textContent = 'Rất gấp (≤ 1.0 s)';
      } else if (ttcVal <= 2.0) {
        dom.cardTtc.classList.add('warn');
        dom.subTtc.textContent = 'Cần chú ý (≤ 2.0 s)';
      } else {
        dom.subTtc.textContent = 'Còn thời gian phản ứng';
      }

      // Card 3: Primary actor + lane (from lanes_v2.json, or "không rõ" if 404/missing)
      const actorId = ev && ev.actor_id != null ? ev.actor_id : null;
      const laneInfo = lookupActorLane(frameIdx, actorId);
      const laneLabel = fmtLaneId(laneInfo.laneId);

      dom.valActor.textContent = actorId !== null ? `Đối tượng #${actorId}` : 'Không có';
      dom.pillLane.textContent = laneLabel;
      if (laneInfo.laneId === 0) {
        dom.pillLane.className = 'pill warn text-pill';
      } else if (isNum(laneInfo.laneId)) {
        dom.pillLane.className = 'pill info text-pill';
      } else {
        dom.pillLane.className = 'pill text-pill';
      }
      dom.subActorDist.textContent =
        laneInfo.distM !== null && laneInfo.distM > 0 ? `cách ${laneInfo.distM.toFixed(1)} m` : '';

      // Card 4: Action
      dom.valAction.textContent = ev ? actionMeta.label : '—';
      dom.subAction.textContent = describeActionDetail(ev, actionMeta);
      dom.cardAction.className = ev ? `fig ${actionMeta.cardClass}` : 'fig';
      if (ev && actionInfo.isStoppedOverride) {
        dom.cardAction.title = actionInfo.tooltip;
        dom.valAction.title = actionInfo.tooltip;
        dom.rawAction.textContent = actionInfo.rawAction;
        dom.rawAction.title = actionInfo.tooltip;
        dom.rawAction.hidden = false;
      } else {
        dom.cardAction.removeAttribute('title');
        dom.valAction.removeAttribute('title');
        dom.rawAction.textContent = '';
        dom.rawAction.removeAttribute('title');
        dom.rawAction.hidden = true;
      }

      // Card 5: Ego speed
      const vMps = ev && isNum(ev.v_ego_mps) ? ev.v_ego_mps : null;
      if (vMps !== null) {
        dom.valSpeed.textContent = `${(vMps * 3.6).toFixed(1)} km/h`;
        dom.subSpeed.textContent = `${vMps.toFixed(1)} m/s`;
      } else {
        dom.valSpeed.textContent = '—';
        dom.subSpeed.textContent = '—';
      }

      // Per-frame Vietnamese reason from events JSONL (guarded against raw identifiers)
      if (ev && isCleanReasonText(ev.reason)) {
        dom.frameReasonText.textContent = ev.reason.trim();
        dom.frameReason.hidden = false;
      } else {
        dom.frameReason.hidden = true;
        dom.frameReasonText.textContent = '';
      }

      // Sync Panel 3 (3D scene + conflict auto-pause trigger) in the same commit tick
      if (notify3d && ctrl3d) {
        ctrl3d.onFrame(frameIdx, {
          isPlaying: state.playing,
          source,
        });
      }
    };

    // Load and decode both images off-screen, then swap images + UI in the same tick
    return updateFrameImages(
      item.id,
      pos,
      frameIdx,
      tSec,
      item.title || 'Dashcam ô tô',
      token,
      loadToken,
      commitFrameUi
    );
  }

  function setPos(nextPos, opts) {
    if (state.frameCount <= 0) return Promise.resolve(false);
    const clamped = Math.max(0, Math.min(state.frameCount - 1, Math.trunc(nextPos)));
    state.pos = clamped;
    return renderCurrentFrame(opts);
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

  async function fetchOptionalJson(url) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json();
    } catch (_err) {
      return null;
    }
  }

  async function fetchEvents(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    return parseEventsPayload(text);
  }

  function syncUrlCase(caseId) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('case', String(caseId));
      window.history.replaceState(null, '', url.toString());
    } catch (_err) {
      // Ignore history API restrictions
    }
  }

  async function loadCase(caseId, initialFrameParam) {
    const token = state.loadToken + 1;
    state.loadToken = token;
    state.frameToken += 1;
    state.displayedPos = -1;
    pause();
    setError('');

    const item = state.cases.find((c) => String(c.id) === String(caseId)) || state.cases[0];
    if (!item) return;

    state.currentCase = item;
    dom.caseSelect.value = String(item.id);
    dom.caseTitle.textContent = item.title || 'Đang tải tình huống…';

    if (ctrl3d) {
      ctrl3d.loadCase(item.id, item);
    }

    const encodedId = encodeURIComponent(item.id);
    const base = `/api/v1/dashcam/cases/${encodedId}`;

    try {
      const [summary, events, lanes] = await Promise.all([
        fetchJson(`${base}/summary`),
        fetchEvents(`${base}/events`),
        fetchOptionalJson(`${base}/lanes`),
      ]);

      if (token !== state.loadToken) return;

      state.summary = summary || null;
      if (ctrl3d) {
        ctrl3d.setCaseMeta(state.summary);
      }
      state.events = Array.isArray(events) ? events : [];
      state.lanes = lanes || null;
      state.lanesByFrame = buildLanesIndex(lanes);
      state.fps = computeClipFps(state.events);
      PLAY_INTERVAL_MS = 1000 / state.fps;

      const summaryFrames = summary && isNum(summary.n_frames) ? summary.n_frames : 0;
      const caseFrames = isNum(item.n_frames) ? item.n_frames : 0;
      state.frameCount = state.events.length > 0 ? state.events.length : Math.max(summaryFrames, caseFrames);

      let startPos = 0;
      if (isNum(initialFrameParam) && initialFrameParam >= 0) {
        startPos = findPosByFrameIdx(initialFrameParam);
      }
      state.pos = Math.max(0, Math.min(Math.max(0, state.frameCount - 1), startPos));

      renderCaseHeader();
      renderDecisionStrip();
      renderCompareBox();
      renderCurrentFrame({ source: 'load' });
      syncUrlCase(item.id);
    } catch (_err) {
      if (token !== state.loadToken) return;
      state.summary = null;
      state.events = [];
      state.lanes = null;
      state.lanesByFrame = null;
      state.fps = PLAY_FPS;
      PLAY_INTERVAL_MS = 1000 / state.fps;
      state.frameCount = 0;
      state.pos = 0;

      renderCaseHeader();
      renderDecisionStrip();
      renderCompareBox();
      renderCurrentFrame();
      setError('Không tải được dữ liệu cho tình huống đã chọn. Vui lòng kiểm tra kết nối máy chủ hoặc thử lại.');
    }
  }

  function buildCaseOption(c, fallbackIndex) {
    const opt = document.createElement('option');
    opt.value = String(c.id);

    const title = c.title || `Tình huống #${fallbackIndex + 1}`;
    const metaParts = [];
    const grade = c.grade || c.scale_grade;
    if (grade) {
      metaParts.push(`Mức ${String(grade).trim().toUpperCase()}`);
    }
    if (isNum(c.n_frames)) {
      metaParts.push(`${c.n_frames} khung`);
    }
    opt.textContent = metaParts.length ? `${title} (${metaParts.join(' · ')})` : title;
    return opt;
  }

  function populateCaseSelect(grouped) {
    clearChildren(dom.caseSelect);
    let idx = 0;
    const sections = [
      { label: GROUP_LABELS.vn, items: grouped.vn },
      { label: GROUP_LABELS.foreign, items: grouped.foreign },
    ];
    for (let s = 0; s < sections.length; s += 1) {
      const sec = sections[s];
      if (!sec.items.length) continue;
      const og = document.createElement('optgroup');
      og.label = sec.label;
      for (let i = 0; i < sec.items.length; i += 1) {
        og.appendChild(buildCaseOption(sec.items[i], idx));
        idx += 1;
      }
      dom.caseSelect.appendChild(og);
    }
  }

  function bindEvents() {
    dom.caseSelect.addEventListener('change', () => {
      loadCase(dom.caseSelect.value, null);
    });

    dom.btnPlay.addEventListener('click', () => {
      togglePlay();
    });

    dom.btnPrev.addEventListener('click', () => {
      pause();
      stepFrame(-1);
    });

    dom.btnNext.addEventListener('click', () => {
      pause();
      stepFrame(1);
    });

    dom.frameSlider.addEventListener('input', () => {
      pause();
      const v = Number(dom.frameSlider.value);
      if (Number.isFinite(v)) {
        setPos(v, { source: 'scrub' });
      }
    });

    dom.decisionStrip.addEventListener('click', (e) => {
      const cell = e.target && e.target.closest ? e.target.closest('.strip-cell') : null;
      if (!cell) return;
      const pos = Number(cell.dataset.pos);
      if (Number.isFinite(pos)) {
        pause();
        setPos(pos, { source: 'scrub' });
      }
    });

    dom.imgOrig.addEventListener('load', () => {
      dom.imgOrig.classList.remove('is-broken');
      dom.origFallback.hidden = true;
    });

    dom.imgOrig.addEventListener('error', () => {
      if (!state.currentCase) return;
      const errPos = state.displayedPos >= 0 ? state.displayedPos : state.pos;
      dom.imgOrig.classList.add('is-broken');
      dom.origFallback.textContent = `Không tải được khung hình gốc #${getFrameIdxAtPos(errPos)}.`;
      dom.origFallback.hidden = false;
    });

    dom.imgOverlay.addEventListener('load', () => {
      dom.imgOverlay.classList.remove('is-broken');
      dom.overlayFallback.hidden = true;
    });

    dom.imgOverlay.addEventListener('error', () => {
      if (!state.currentCase) return;
      const errPos = state.displayedPos >= 0 ? state.displayedPos : state.pos;
      dom.imgOverlay.classList.add('is-broken');
      dom.overlayFallback.textContent = `Không tải được khung hình xử lý #${getFrameIdxAtPos(errPos)}.`;
      dom.overlayFallback.hidden = false;
    });

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const active = document.activeElement;
      const tag = active ? active.tagName : '';
      const isTextControl =
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        (tag === 'INPUT' && active.type !== 'range');

      if (isTextControl) return;

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        togglePlay();
        return;
      }

      if (active && active.id === 'fork-slider') return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        pause();
        stepFrame(e.shiftKey ? -10 : -1);
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        pause();
        stepFrame(e.shiftKey ? 10 : 1);
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        pause();
        setPos(0, { source: 'scrub' });
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        pause();
        setPos(state.frameCount - 1, { source: 'scrub' });
      }
    });
  }

  async function init() {
    bindEvents();
    init3DController();
    updatePlayButton();

    try {
      const payload = await fetchJson('/api/v1/dashcam/cases');
      const filteredCases = normalizeCasesPayload(payload);
      const grouped = groupCases(filteredCases);
      const cases = grouped.ordered;
      state.cases = cases;

      if (cases.length === 0) {
        dom.caseTitle.textContent = 'Chưa có tình huống dashcam';
        setError('Chưa có clip dashcam (test/demo) nào được trả về từ máy chủ.');
        dom.btnPlay.disabled = true;
        dom.btnPrev.disabled = true;
        dom.btnNext.disabled = true;
        return;
      }

      populateCaseSelect(grouped);

      let initialCaseId = cases[0].id;
      let initialFrame = null;
      try {
        const params = new URLSearchParams(window.location.search);
        const qCase = params.get('case');
        if (qCase && cases.some((c) => String(c.id) === qCase)) {
          initialCaseId = qCase;
        }
        const qFrame = params.get('frame');
        if (qFrame !== null && qFrame !== '') {
          const parsed = Number(qFrame);
          if (Number.isFinite(parsed)) {
            initialFrame = Math.trunc(parsed);
          }
        }
      } catch (_err) {
        // Ignore URL parsing errors
      }

      await loadCase(initialCaseId, initialFrame);
    } catch (_err) {
      dom.caseTitle.textContent = 'Không tải được dữ liệu';
      setError('Không kết nối được tới máy chủ để tải danh sách tình huống dashcam.');
      dom.btnPlay.disabled = true;
      dom.btnPrev.disabled = true;
      dom.btnNext.disabled = true;
    }
  }

  init();
})();
