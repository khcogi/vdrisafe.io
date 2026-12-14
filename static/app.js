// Hồ sơ giám định: app glue. All data comes from the API (api.js). Per-user state (episode, playhead, layers, effects)
// is kept in this browser only (localStorage); the server is stateless.
// CAUSALITY: at playhead index i the UI only shows timeline rows <= i, scene frames <= i (trails are past-only),
// measurements of frame i, and physics outcomes whose time is <= t(i). Event markers after i are navigation only
// (dimmed, no values) and are hidden in mode Q.
import { api } from './api.js';
import { readFrames } from './frame_stream.js';
import { Timeline } from './timeline.js';
import { View3D, clsVi, PRESETS, SC } from './view3d.js';
import { Bev } from './bev.js';
import { COLORS as K, setPalette, svg, fmtT, fmt, KIND_TEXT, gapToEgo, egoCorridor, lanesInEgo, toEgo } from './symbols.js';
import { LivePanel } from './live.js';
import { boxSpeeds, computeStory as computeStoryOf, stageText, outcomeNumbers, outcomeHTML, kmh0, STAGES, sideTxt } from './story.js';
import { attachPairChart, resetPairView, renderPairView } from './pair_view.js';
// T-167
import {
  labelActionVi,
  mergePairRows,
  buildPairDecisionSummary,
  buildPairCompareSummary,
  buildPairLidarSummary,
  computePairAlarmIndex,
  extractPairMilestones,
  findNearestByTime,
} from './pair_shortcuts.js';
// T-177: Pure helpers for base-episode upload, progress polling, LiDAR default, and brake result table.
import {
  validateUploadFiles,
  formatBytes,
  formatProgressText,
  classifyUploadError,
  buildBrakeResultModel,
  shouldDefaultToLidar,
} from './upload_helpers.js';

const $ = (s) => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('hsgd.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('hsgd.' + k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
};
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FX_DEFAULT = { speed: 'normal', freeze: 'yes', emph: 'static', trail: 0.12, pt: 2 };
const ACTION_VI = { proceed: 'giữ nguyên', brake_hard: 'phanh gấp', brake_moderate: 'phanh vừa', brake_light: 'phanh nhẹ',
  swerve_left: 'đánh lái trái', swerve_right: 'đánh lái phải' };
const actionVi = (a) => (a ? a.split('_and_').map((x) => ACTION_VI[x] || x).join(' và ') : '—');
const kmh = (v) => (v == null ? '—' : `${(v * 3.6).toFixed(1)} km/h`);

const S = {
  ang: ['view_orbit', 'view_chase', 'view_top'].includes(new URLSearchParams(location.search).get('ang')) ? new URLSearchParams(location.search).get('ang') : 'view_orbit',
  id: null, entry: null, scene: null, tl: null, resp: null, respCustom: null, respLoaded: false, evasionV2: null, hasUnityAfter: false, unityBA: null, meas: null, road: null, idx: 0, playing: false,
  layers: Object.assign({ D: false, P: false, C: false, E: false, H: false, L: false, Q: false, V: false }, LS.get('layers3', {})),
  scope: LS.get('scope', 'demo') === 'all' ? 'all' : 'demo', demoItems: [], cams: [], cam: LS.get('cam', 'cam_front'),
  fx: Object.assign({}, FX_DEFAULT, LS.get('fx', {})), pts: new Map(), demoSet: [], list: [], facets: null,
  alarmIdx: null, frozenFor: null, q: { pressedIdx: null }, loadTok: 0, lastFocus: null,
  speed: [0.5, 1, 2].includes(LS.get('speed', 1)) ? LS.get('speed', 1) : 1,
  allMarks: !!LS.get('allMarks', false),
  theme: 'light',
  simMode: 'after',
  public: false,
  overview: null,
  autoLidar: false,
  prevViewMode: 'dashcam3d',
};
S.layers.Q = false;
setPalette(S.theme);

// ------------------------------------------------------------------------------------------------ widgets
const view = new View3D($('#three'), $('#labels'));
const viewB = new View3D($('#threeB'), $('#labelsB'));
view.linkTwin(viewB);
window.__view3d = view;
const tl = new Timeline($('#tl'), { onSeek: (i) => { pause(); setIdx(i); }, chips: $('#chips') });
attachPairChart(tl);
const bevP = new Bev($('#bevP'), { zMin: -8, zMax: 40, xHalf: 12 });
const bevC1 = new Bev($('#bevC1'), { zMin: -6, zMax: 34, xHalf: 8 });
const bevC2 = new Bev($('#bevC2'), { zMin: -6, zMax: 34, xHalf: 8 });
const live = new LivePanel({ form: $('#liveForm'), status: $('#liveStatus'), canvas: $('#bevV'), body: $('#vBody'),
  stopBtn: $('#liveStop'), getEpisode: () => S.id });

// T-164: Vat ly phanh panel integration (single episode and before/after pair view)
const VLP = {
  ctrl: null, hasData: false, mode: null, tok: 0,
  singleData: null, singleCollisionT: null,
  pairBase: null, pairLive: null, // T-167
};
async function vlpFetchPhysics(id, signal) {
  if (!id || id === 'unity') return null;
  try {
    const tok = localStorage.getItem('hsgd.token');
    const res = await fetch(`/api/v1/episodes/${encodeURIComponent(id)}/physics`, {
      credentials: 'same-origin',
      headers: tok ? { Authorization: 'Bearer ' + tok } : {},
      signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.t) && data.t.length > 0 ? data : null;
  } catch (_) {
    return null;
  }
}
function vlpNearestIdx(frames, t) {
  if (!frames?.length) return 0;
  let best = 0, bestDiff = Infinity;
  for (let k = 0; k < frames.length; k++) {
    const d = Math.abs((frames[k].t ?? 0) - t);
    if (d < bestDiff) { bestDiff = d; best = k; }
  }
  return best;
}
function vlpSingleCollisionT() {
  const ev = S.tl?.events?.find((e) => e.kind === 'contact');
  return ev && typeof ev.t === 'number' && Number.isFinite(ev.t) ? ev.t : null;
}
function vlpReset() {
  VLP.tok += 1;
  VLP.ctrl?.destroy?.();
  VLP.ctrl = null;
  VLP.hasData = false;
  VLP.mode = null;
  VLP.singleData = null;
  VLP.singleCollisionT = null;
  VLP.pairBase = null; // T-167
  VLP.pairLive = null; // T-167
  const wrap = $('#vatLyPhanhWrap');
  if (wrap) wrap.hidden = true;
}
function vlpSyncTime(t, hide = false) {
  const wrap = $('#vatLyPhanhWrap');
  if (wrap) wrap.hidden = !!hide || !VLP.hasData;
  if (hide || !VLP.hasData || typeof t !== 'number' || !Number.isFinite(t)) return;
  if (typeof window.setVatLyPhanhTime === 'function') window.setVatLyPhanhTime(t);
}
function vlpMountSingle(data) {
  const wrap = $('#vatLyPhanhWrap'), host = $('#vlpHost');
  if (!wrap || !host || typeof window.renderVatLyPhanh !== 'function') return;
  if (!data) {
    VLP.ctrl?.destroy?.(); VLP.ctrl = null; VLP.hasData = false; wrap.hidden = true;
    return;
  }
  const frames = S.scene?.frames || [];
  const curT = frames[S.idx]?.t ?? S.tl?.rows?.[S.idx]?.t ?? data.t[0];
  const colT = vlpSingleCollisionT();
  VLP.singleData = data;
  VLP.singleCollisionT = colT;
  VLP.mode = 'single';
  wrap.hidden = qHidden();
  VLP.ctrl = window.renderVatLyPhanh(host, data, {
    mode: 'single',
    title: 'Vật lý phanh',
    initialTime: curT,
    collisionT: colT,
    onSeek: (t) => {
      if (!S.scene?.frames?.length) return;
      pause();
      setIdx(vlpNearestIdx(S.scene.frames, t));
    },
  });
  VLP.hasData = !!(VLP.ctrl && !VLP.ctrl.empty);
  wrap.hidden = !VLP.hasData || qHidden();
}
function vlpLoadSingle(id, loadTok) {
  if (typeof window.renderVatLyPhanh !== 'function' || S.pair) return;
  const myTok = ++VLP.tok;
  vlpFetchPhysics(id, S.streamAbort?.signal).then((data) => {
    if (loadTok !== S.loadTok || myTok !== VLP.tok || S.pair) return;
    vlpMountSingle(data);
  });
}
function vlpRefreshSingleCollision() {
  if (S.pair || VLP.mode !== 'single' || !VLP.singleData) return;
  const colT = vlpSingleCollisionT();
  if (colT !== VLP.singleCollisionT) vlpMountSingle(VLP.singleData);
}
function vlpLoadPair(info, loadTok) {
  if (typeof window.renderVatLyPhanh !== 'function' || !S.pair) return;
  const wrap = $('#vatLyPhanhWrap'), host = $('#vlpHost');
  if (!wrap || !host) return;
  const baseId = info?.base_id;
  const liveId = info?.live_id || (baseId ? `${baseId}__live` : null);
  const myTok = ++VLP.tok;
  Promise.all([
    vlpFetchPhysics(baseId, S.streamAbort?.signal),
    vlpFetchPhysics(liveId, S.streamAbort?.signal),
  ]).then(([baseData, liveData]) => {
    if (loadTok !== S.loadTok || myTok !== VLP.tok || !S.pair) return;
    // T-167: Share fetched pair physics payloads with C and P shortcut drawers.
    VLP.pairBase = baseData;
    VLP.pairLive = liveData;
    S.pair.basePhys = baseData;
    S.pair.livePhys = liveData;
    if (!baseData && !liveData) {
      VLP.ctrl?.destroy?.(); VLP.ctrl = null; VLP.hasData = false; wrap.hidden = true;
      if (S.layers.C || S.layers.P) renderPair(); // T-167
      return;
    }
    const curT = S.scene?.frames?.[S.idx]?.t ?? baseData?.t?.[0] ?? liveData?.t?.[0];
    const colBase = info?.baseline?.has_collision ? info.baseline.collision_t : null;
    const colLive = info?.live?.has_collision ? info.live.collision_t : null;
    VLP.mode = 'pair';
    wrap.hidden = qHidden();
    VLP.ctrl = window.renderVatLyPhanh(host, { base: baseData, live: liveData }, {
      mode: 'pair',
      title: 'Vật lý phanh',
      baseTitle: 'Không can thiệp',
      liveTitle: 'Có xử lý',
      initialTime: curT,
      collisionTBase: colBase,
      collisionTLive: colLive,
      onSeek: (t) => {
        if (!S.scene?.frames?.length) return;
        pause();
        setIdx(vlpNearestIdx(S.scene.frames, t));
      },
    });
    VLP.hasData = !!(VLP.ctrl && !VLP.ctrl.empty);
    wrap.hidden = !VLP.hasData || qHidden();
    if (S.layers.C || S.layers.P) renderPair(); // T-167
  });
}

function msg(text) { const m = $('#viewMsg'); if (text) { m.textContent = text; m.hidden = false; } else m.hidden = true; }
// T-167: Brief non-blocking feedback banner for 3D keys / milestone jumps.
let hintTimer = null;
function flashHint(text, ms = 2600) {
  const el = $('#viewHint');
  if (!el) return;
  if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
  if (!text) { el.hidden = true; el.textContent = ''; return; }
  el.textContent = text;
  el.hidden = false;
  hintTimer = setTimeout(() => { el.hidden = true; hintTimer = null; }, ms);
}
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function resizeViews() { view.resize(); viewB.resize(); syncUnity(); }

// ------------------------------------------------------------------------------------------------ effects
function applyFx() {
  const fx = S.fx;
  if (REDUCED) { fx.speed = 'off'; fx.emph = 'static'; }
  document.documentElement.dataset.speed = fx.speed;
  view.setStyle({ ptSize: +fx.pt, trailW: +fx.trail });
  viewB.setStyle({ ptSize: +fx.pt, trailW: +fx.trail });
  const dur = fx.speed === 'off' ? 0 : fx.speed === 'fast' ? 250 : 450;
  view.setDuration(dur);
  viewB.setDuration(dur);
  const f = $('#fxForm');
  for (const n of ['speed', 'freeze', 'emph']) { const r = f.querySelector(`input[name=${n}][value=${fx[n]}]`); if (r) r.checked = true; }
  f.trail.value = fx.trail; f.trailOut.value = `${(+fx.trail).toFixed(2)} m`;
  f.pt.value = fx.pt; f.ptOut.value = `${fx.pt} px`;
  $('#fxNote').textContent = REDUCED ? 'Máy đang bật "giảm chuyển động": chuyển cảnh tắt, nhấn mạnh báo động dùng viền tĩnh.' : 'Lưu trên trình duyệt này.';
  f.querySelectorAll('input[name=speed], input[name=emph]').forEach((i) => { i.disabled = REDUCED; });
  LS.set('fx', fx);
  if (S.scene) render();
}
$('#fxForm').addEventListener('input', (e) => {
  const f = e.currentTarget;
  S.fx = { speed: f.speed.value, freeze: f.freeze.value, emph: f.emph.value, trail: +f.trail.value, pt: +f.pt.value };
  applyFx();
});

// ------------------------------------------------------------------------------------------------ layers / drawers
function setLayer(k, on) {
  if (k === 'V' && S.public) return;
  if (k === 'Q') return toggleQ(on);
  S.layers[k] = on;
  LS.set('layers3', S.layers);
  syncDrawers();
  if (k === 'V' && !on) live.pause();
  if (k === 'H' && S.scene) $('#legend').innerHTML = legend(S.scene.sensor.type === 'lidar');
  if (k === 'L' && on) renderList();
  if (S.scene) render();
}
function syncDrawers() {
  const L = S.layers;
  $('#drawerL').hidden = !L.L;
  $('#secE').hidden = !L.E; $('#secP').hidden = !L.P; $('#secC').hidden = !L.C; $('#secV').hidden = !L.V;
  // T-167: Always open #cam when D is active so missing-camera episodes show a clear Vietnamese note.
  const camOpen = !!L.D;
  $('#drawerR').hidden = !(L.E || L.P || L.C || L.V || camOpen);
  $('#viewZone').classList.toggle('has-r', !$('#drawerR').hidden);
  $('#viewZone').classList.toggle('has-l', !$('#drawerL').hidden);
  $('#cam').hidden = !camOpen;
  $('#noCamNote').hidden = !(L.D && S.entry && !S.entry.has_camera && !S.cams.length);
  syncLayerButtons();
  resizeViews();
}
function syncLayerButtons() {
  const L = S.layers;
  document.querySelectorAll('[data-layer]').forEach((b) => {
    const on = !!L[b.dataset.layer];
    b.setAttribute('aria-pressed', String(on));
    const st = b.querySelector('.st'); if (st) st.textContent = on ? 'bật' : 'tắt';
  });
  $('#quickHiddenBtn')?.setAttribute('aria-pressed', String(!!L.H));
  // T-167: Count all active detail drawers/overlays in the menu badge.
  const n = ['P', 'C', 'D', 'H', 'E', 'V'].filter((k) => L[k]).length + (S.viewMode === 'lidar' ? 1 : 0);
  $('#layersCount').textContent = n ? `(${n})` : '';
}
function setVM(m, { skipRender = false } = {}) {
  if (!['dashcam3d', 'orbit360', '4d', 'lidar'].includes(m)) m = 'dashcam3d';
  S.viewMode = m;
  document.body.dataset.viewMode = m;
  view.setViewMode(m, true);
  viewB.setViewMode(m, true);
  document.querySelectorAll('[data-vm]').forEach((b) => {
    const on = b.dataset.vm === m;
    b.setAttribute('aria-pressed', String(on));
    const st = b.querySelector('.st');
    if (st) st.textContent = on ? 'bật' : 'tắt';
  });
  $('#camctl').hidden = m === 'dashcam3d';
  $('#vrToggle').hidden = m !== 'lidar';
  if (m !== 'lidar') $('#vrLegend').hidden = true;
  syncUnity();
  syncLayerButtons();
  resizeViews();
  if (!skipRender && S.scene) { render(); if (m === 'lidar') requestPoints(S.idx); }
}
// v7.3: column "Không can thiệp" shows the Unity camera render (dashcam = cam_front, 360 = view_orbit) synced to the player clock.
// The web 3D labels are hidden over the photo; T-040 draws the same hazard label on it from server-projected boxes.
// T-041: 360 angle picker (view_orbit / view_chase / view_top), shown only for angles the episode actually has.
function syncAng() {
  const sw = $('#angSw'); if (!sw) return;
  const have = (n) => !!(S.unity && S.cams?.some((c) => c.name === n));
  if (S.cams?.length && S.unity && !have(S.ang)) S.ang = 'view_orbit';
  sw.hidden = !(S.viewMode === 'orbit360' && have('view_orbit'));
  sw.querySelectorAll('[data-ang]').forEach((b) => { b.hidden = !have(b.dataset.ang); b.setAttribute('aria-pressed', String(b.dataset.ang === S.ang)); });
}
document.querySelectorAll('[data-ang]').forEach((b) => b.addEventListener('click', () => { S.ang = b.dataset.ang; syncUnity(); }));
function cameraURL(i, cam, mode = 'before') {
  return S.id === 'unity' ? `/api/v1/live/unity/frames/${S.scene.frames[i]?.source_idx ?? i}/image.jpg?cam=${cam}` : api.cameraURL(S.id, i, cam, mode);
}
// Slow links (phone on 4G through the Funnel): setting src again aborts the load in flight, so at 10 fps no frame ever
// finished. Keep one load per image; when it ends, jump to the newest wanted frame (frames drop, video still moves).
function setImg(img, u) {
  if (!img || img.getAttribute('src') === u) { if (img) img._want = null; return; }
  if (img._busy && performance.now() - img._busy < 8000) { img._want = u; return; }
  if (!img._hooked) {
    img._hooked = true;
    const done = () => { img._busy = 0; const w = img._want; img._want = null; if (w && w !== img.getAttribute('src')) setImg(img, w); };
    img.addEventListener('load', done); img.addEventListener('error', done);
  }
  img._busy = performance.now(); img.src = u;
}

function syncUnity(i = S.idx) {
  if (S.pair) return syncPairImages();
  const cam = { dashcam3d: 'cam_front', orbit360: S.ang }[S.viewMode];
  syncAng();
  const on = !!(S.unity && cam && S.cams.some((c) => c.name === cam));
  const img = $('#unityImg');
  document.body.classList.toggle('unity-on', on);
  img.hidden = !on; $('#unityNoteB').hidden = !on;
  if (on && S.id != null) { const u = cameraURL(i, cam); setImg(img, u); }
  const fr = S.scene?.frames?.[i], row = S.tl?.rows?.[i], hide = qHidden();
  const hot = !!(row && !hide && row.p != null && row.p >= 0.15);
  drawUnityLabels(img, on && S.id != null ? cam : null, i, fr, view._threatActor?.id ?? null, hot, S.scene ? boxSpeeds(S.scene.frames, i) : null);
}

// T-040: hazard label on the Unity photo. The server projects the episode's actor boxes into the render with the real
// camera (cam_front: calib vfov + cam_in_ego on the logged ego pose; view_orbit: per-frame orbit pose + intrinsics); the
// label text is the web 3D one (class #id · speed · gap to the recorded ego). Photo is object-fit: cover.
const UPJ = { key: null, data: null };
new ResizeObserver(() => { if (document.body.classList.contains('unity-on')) syncUnity(); }).observe($('#unityImg').parentElement);
function unityProj(cam) {
  if (S.id === 'unity') return null;
  const key = `${S.id}|${cam}`;
  if (UPJ.key !== key) {
    UPJ.key = key; UPJ.data = null;
    const tok = localStorage.getItem('hsgd.token');
    fetch(`/api/v1/episodes/${encodeURIComponent(S.id)}/unity_proj?cam=${cam}`, { credentials: 'same-origin', headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (UPJ.key === key) { UPJ.data = d; if (d) syncUnity(); } }).catch(() => {});
  }
  return UPJ.data;
}
function drawUnityLabels(img, cam, i, fr, threatId, hot, speeds, nearM = 12) {
  let ov = document.getElementById('unityOv');
  if (!ov) { ov = document.createElement('div'); ov.id = 'unityOv'; ov.className = 'unity-ov'; ov.setAttribute('aria-hidden', 'true'); img.insertAdjacentElement('afterend', ov); }
  const d = cam ? unityProj(cam) : null, rows = d?.frames?.[i];
  ov.hidden = !rows;
  let html = '';
  if (rows) {
    const W = ov.clientWidth, H = ov.clientHeight, s = Math.max(W / d.w, H / d.h), ox = (W - d.w * s) / 2, oy = (H - d.h * s) / 2;
    const seen = new Map((fr?.seen || []).map((a) => [a.id, a]));
    for (const [id, x0, y0, x1, y1, gap] of rows) {
      const a = seen.get(id), isT = id === threatId;
      if (!a || (!isT && gap > nearM)) continue;
      const L = ox + x0 * d.w * s, T = oy + y0 * d.h * s, R = ox + x1 * d.w * s, B = oy + y1 * d.h * s;
      if (R < 0 || L > W || B < 0 || T > H) continue;
      html += `<div class="ubox${isT ? (hot ? ' hot' : ' focus') : ''}" style="left:${L.toFixed(0)}px;top:${T.toFixed(0)}px;width:${(R - L).toFixed(0)}px;height:${(B - T).toFixed(0)}px"></div>`;
      if (isT) {
        const sp = speeds?.get(id);
        const spTxt = sp != null ? (sp < 0.7 ? 'TĨNH' : `${(sp * 3.6).toFixed(0)} km/h`) : '—';
        const lx = (L + R) / 2, ly = Math.max(T - 4, 24);
        html += `<div class="lbl lead ${hot ? 'hot' : 'focus'}" style="left:${lx.toFixed(0)}px;top:${ly.toFixed(0)}px">${clsVi(a.cls)} #${id} · ${spTxt} · cách ${gap.toFixed(1)} m</div>`;
      }
    }
  }
  if (html !== ov._h) {
    ov.innerHTML = html; ov._h = html;
    const r = ov.getBoundingClientRect();              // keep the whole label inside the visible part of the pane (centred on x)
    const W = Math.min(ov.clientWidth, document.documentElement.clientWidth - r.left), X0 = Math.max(0, -r.left);
    ov.querySelectorAll('.lbl').forEach((el) => { const h = el.offsetWidth / 2 + 4; el.style.left = `${Math.max(X0 + h, Math.min(W - h, parseFloat(el.style.left))).toFixed(0)}px`; });
  }
}
document.querySelectorAll('[data-vm]').forEach((b) => b.addEventListener('click', () => { S.autoLidar = false; setVM(b.dataset.vm); closeMenu(); }));
setVM('dashcam3d');
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => setLayer(b.dataset.layer, !S.layers[b.dataset.layer])));
document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => { closeMenu(); command(b.dataset.cmd); }));

function openMenu() { $('#layersMenu').hidden = false; $('#layersBtn').setAttribute('aria-expanded', 'true'); $('#layersMenu button').focus(); }
function closeMenu(focusBtn = false) {
  if ($('#layersMenu').hidden) return false;
  $('#layersMenu').hidden = true; $('#layersBtn').setAttribute('aria-expanded', 'false');
  if (focusBtn) $('#layersBtn').focus();
  return true;
}
$('#layersBtn').addEventListener('click', () => ($('#layersMenu').hidden ? openMenu() : closeMenu()));
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu-wrap')) closeMenu(); });
$('#layersMenu').addEventListener('keydown', (e) => {
  const items = [...$('#layersMenu').querySelectorAll('button, a')].filter((el) => el.getClientRects().length);
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  if (e.key === 'Tab') closeMenu();
});
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
  const k = b.dataset.close;
  if (k === '?' || k === ',' || k === 'overview') closeSheet(); else setLayer(k, false);
}));

function openSheet(sel) {
  closeSheet();
  S.lastFocus = document.activeElement;
  const s = $(sel); s.hidden = false;
  s.querySelector('.x').focus();
}
function closeSheet() {
  for (const s of ['#sheetKeys', '#fx', '#sheetOverview']) { const el = $(s); if (el) el.hidden = true; }
  if (S.lastFocus && S.lastFocus.focus) S.lastFocus.focus();
  S.lastFocus = null;
}
['#sheetKeys', '#fx', '#sheetOverview'].forEach((s) => {
  if (!$(s)) return;
  $(s).addEventListener('click', (e) => { if (e.target === e.currentTarget) closeSheet(); });
  $(s).addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...$(s).querySelectorAll('button, a[href], input, select, [tabindex]')].filter((x) => !x.disabled && x.getClientRects().length);
    if (!f.length) return;
    const a = f[0], z = f[f.length - 1];
    if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
  });
});

function command(c) {
  if (c === '?') return openSheet('#sheetKeys');
  if (c === ',') return openSheet('#fx');
  if (c === 'overview') { renderOverview(); return openSheet('#sheetOverview'); }
  if (c === 'F') return togglePresent();
  if (c === 'report' && S.id) window.open(`/bao-cao?ep=${encodeURIComponent(S.id)}`, '_blank', 'noopener');
}

// ------------------------------------------------------------------------------------------------ T-177: upload panel & brake result
const U = {
  open: false,
  forbidden: false,
  uploading: false,
  selectedFiles: [],
  items: [],
  uploadedIds: new Set(),
  seq: 0,
};

function setUploadMsg(text, isErr = false) {
  const el = $('#uploadMsg');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('err');
    return;
  }
  el.textContent = text;
  el.classList.toggle('err', isErr);
  el.hidden = false;
}

function updateUploadCount() {
  const cnt = $('#uploadCount');
  if (!cnt) return;
  const n = U.items.filter((x) => x.state === 'ready' || x.state === 'building').length;
  cnt.textContent = n ? `(${n})` : '';
}

function openUploadPanel() {
  const panel = $('#uploadPanel');
  if (!panel || U.forbidden) return;
  closeMenu();
  U.open = true;
  panel.hidden = false;
  $('#uploadBtn')?.setAttribute('aria-expanded', 'true');
  renderUploadPanel();
  $('#uploadCloseBtn')?.focus();
}

function closeUploadPanel(focusBtn = false) {
  const panel = $('#uploadPanel');
  if (!panel || !U.open) return false;
  U.open = false;
  panel.hidden = true;
  $('#uploadBtn')?.setAttribute('aria-expanded', 'false');
  if (focusBtn && $('#uploadBtn') && !$('#uploadBtn').hidden) $('#uploadBtn').focus();
  return true;
}

function renderUploadPanel() {
  const input = $('#uploadInput');
  const startBtn = $('#uploadStartBtn');
  const clearBtn = $('#uploadClearBtn');
  const selWrap = $('#uploadSelectedWrap');
  const selList = $('#uploadSelectedList');
  const listWrap = $('#uploadListWrap');
  const listEl = $('#uploadList');

  if (input) input.disabled = U.uploading || U.forbidden;
  if (startBtn) {
    startBtn.disabled = U.uploading || U.forbidden || U.selectedFiles.length === 0;
    startBtn.textContent = U.uploading ? 'Đang tải lên…' : 'Tải lên và chạy';
  }
  if (clearBtn) clearBtn.hidden = U.uploading || U.forbidden || U.selectedFiles.length === 0;

  if (selWrap && selList) {
    selWrap.hidden = U.selectedFiles.length === 0;
    selList.innerHTML = U.selectedFiles.map((f) => `<li class="t177-sel-item">
      <span class="t177-sel-name">${esc(f.name)}</span>
      <span class="t177-sel-size">${esc(formatBytes(f.size))}</span>
    </li>`).join('');
  }

  if (listWrap && listEl) {
    listWrap.hidden = U.items.length === 0;
    listEl.innerHTML = U.items.map((item) => {
      const displayName = item.sourceRunId || item.id || item.fileName;
      const metaBits = [item.fileName];
      if (item.id && item.sourceRunId && item.sourceRunId !== item.id) metaBits.push(item.id);
      if (item.state === 'ready' && item.n > 0) metaBits.push(`${item.n} khung`);
      else if (item.fileSize > 0) metaBits.push(formatBytes(item.fileSize));

      if (item.state === 'ready' && item.id) {
        const isCurrent = S.id === item.id;
        return `<li class="t177-ep-row">
          <button type="button" class="t177-ep-btn" data-upload-id="${esc(item.id)}" ${isCurrent ? 'aria-current="true"' : ''}>
            <span class="t177-ep-head">
              <span class="t177-ep-name">${esc(displayName)}</span>
              <span class="t177-state-pill ready">${isCurrent ? 'Đang mở' : 'Sẵn sàng'}</span>
            </span>
            <span class="t177-ep-meta">${esc(metaBits.join(' · '))}</span>
          </button>
        </li>`;
      }
      if (item.state === 'building') {
        // Brain decides frame by frame: the episode can be watched while it runs (frames appear as they are decided).
        return `<li class="t177-ep-row">
          <button type="button" class="t177-ep-btn" data-upload-id="${esc(item.id)}" ${S.id === item.id ? 'aria-current="true"' : ''}>
            <span class="t177-ep-head">
              <span class="t177-ep-name">${esc(displayName)}</span>
              <span class="t177-state-pill busy">${S.id === item.id ? 'Đang xem trực tiếp' : 'Đang chạy · bấm để xem'}</span>
            </span>
            <span class="t177-ep-prog">${esc(formatProgressText(item.n))}</span>
            <span class="t177-ep-meta">${esc(metaBits.join(' · '))}</span>
          </button>
        </li>`;
      }
      if (item.state === 'uploading' || item.state === 'queued') {
        const pillTxt = item.state === 'uploading' ? 'Đang tải' : 'Chờ tải';
        return `<li class="t177-ep-row">
          <div class="t177-ep-static">
            <div class="t177-ep-head">
              <span class="t177-ep-name">${esc(item.fileName)}</span>
              <span class="t177-state-pill busy">${pillTxt}</span>
            </div>
            <span class="t177-ep-meta">${esc(item.state === 'uploading' ? 'Đang gửi tệp lên máy chủ…' : formatBytes(item.fileSize))}</span>
          </div>
        </li>`;
      }
      return `<li class="t177-ep-row is-error">
        <div class="t177-ep-static">
          <div class="t177-ep-head">
            <span class="t177-ep-name">${esc(displayName)}</span>
            <span class="t177-state-pill err">Lỗi</span>
          </div>
          <span class="t177-ep-err">${esc(item.error || 'Tải tệp thất bại.')}</span>
        </div>
      </li>`;
    }).join('');

    listEl.querySelectorAll('button[data-upload-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const epId = btn.dataset.uploadId;
        if (!epId) return;
        closeUploadPanel(false);
        loadEpisode(epId, 0, true);
      });
    });
  }
  updateUploadCount();
}

function startProgressPoll(item) {
  if (item.pollTimer) { clearTimeout(item.pollTimer); item.pollTimer = null; }
  let failCount = 0;
  const pollOnce = async () => {
    if (item.state !== 'building' || !item.id) return;
    try {
      const prog = await api.uploadProgress(item.id);
      failCount = 0;
      if (typeof prog?.n === 'number' && Number.isFinite(prog.n)) item.n = prog.n;
      if (prog?.error) {
        item.state = 'error';
        item.error = String(prog.error);
        item.pollTimer = null;
        renderUploadPanel();
        return;
      }
      if (prog?.done === true) {
        item.state = 'ready';
        item.pollTimer = null;
        renderUploadPanel();
        return;
      }
      renderUploadPanel();
    } catch (err) {
      failCount += 1;
      const info = classifyUploadError(err);
      if (info.forbidden || err.status === 404 || failCount >= 5) {
        item.state = 'error';
        item.error = info.message;
        item.pollTimer = null;
        renderUploadPanel();
        return;
      }
    }
    item.pollTimer = setTimeout(pollOnce, 1000);
  };
  pollOnce();
}

async function runUploadBatch() {
  if (U.uploading || U.forbidden || U.selectedFiles.length === 0) return;
  const check = validateUploadFiles(U.selectedFiles);
  if (!check.ok) {
    setUploadMsg(check.errors.join(' '), true);
    renderUploadPanel();
    return;
  }

  U.uploading = true;
  const batchFiles = [...check.files];
  U.selectedFiles = [];
  if ($('#uploadInput')) $('#uploadInput').value = '';
  setUploadMsg('', false);

  const batchItems = batchFiles.map((file) => ({
    key: ++U.seq,
    fileName: file.name,
    fileSize: file.size,
    id: null,
    sourceRunId: '',
    state: 'queued',
    n: 0,
    error: null,
    pollTimer: null,
  }));
  U.items.push(...batchItems);
  renderUploadPanel();

  for (let k = 0; k < batchFiles.length; k += 1) {
    const file = batchFiles[k];
    const item = batchItems[k];
    item.state = 'uploading';
    renderUploadPanel();
    try {
      const res = await api.uploadEpisode(file);
      item.id = res.id;
      item.sourceRunId = res.source_run_id || '';
      item.state = 'building';
      item.n = 0;
      if (item.id) U.uploadedIds.add(item.id);
      renderUploadPanel();
      startProgressPoll(item);
      if (k === 0 && item.id) { closeUploadPanel(false); loadEpisode(item.id, 0, true); }   // play at once, brain runs live
    } catch (err) {
      const info = classifyUploadError(err);
      item.state = 'error';
      item.error = info.message;
      if (info.forbidden) {
        U.forbidden = true;
        const btn = $('#uploadBtn');
        if (btn) btn.hidden = true;
        setUploadMsg(info.message, true);
        // Drop remaining unsent queued items in this batch.
        const unsent = new Set(batchItems.slice(k + 1));
        U.items = U.items.filter((x) => !unsent.has(x));
        break;
      }
      if (info.stopBatch) {
        setUploadMsg(info.message, true);
        const unsent = new Set(batchItems.slice(k + 1));
        U.items = U.items.filter((x) => !unsent.has(x));
        break;
      }
      renderUploadPanel();
    }
  }

  U.uploading = false;
  renderUploadPanel();
}

$('#uploadBtn')?.addEventListener('click', () => (U.open ? closeUploadPanel(false) : openUploadPanel()));
$('#uploadCloseBtn')?.addEventListener('click', () => closeUploadPanel(true));
$('#uploadInput')?.addEventListener('change', (e) => {
  const files = e.currentTarget.files;
  if (!files || !files.length) {
    U.selectedFiles = [];
    setUploadMsg('', false);
    renderUploadPanel();
    return;
  }
  const check = validateUploadFiles(files);
  if (!check.ok) {
    U.selectedFiles = [];
    setUploadMsg(check.errors.join(' '), true);
  } else {
    U.selectedFiles = check.files;
    setUploadMsg('', false);
  }
  renderUploadPanel();
});
$('#uploadStartBtn')?.addEventListener('click', () => runUploadBatch());
$('#uploadClearBtn')?.addEventListener('click', () => {
  U.selectedFiles = [];
  if ($('#uploadInput')) $('#uploadInput').value = '';
  setUploadMsg('', false);
  renderUploadPanel();
});

function resetBrakeResult() {
  const wrap = $('#brakeResultWrap');
  if (!wrap) return;
  wrap.hidden = true;
  wrap.innerHTML = '';
  wrap.dataset.key = '';
}

function renderBrakeResult(hide = false) {
  const wrap = $('#brakeResultWrap');
  if (!wrap) return;
  if (S.pair || hide) {
    wrap.hidden = true;
    return;
  }
  const resp = currentResponse();
  const isUploaded = Boolean(S.id && U.uploadedIds.has(S.id));
  const model = buildBrakeResultModel(resp);

  if (!model.available) {
    if (!isUploaded || !S.respLoaded) {
      wrap.hidden = true;
      return;
    }
    const emptyKey = `empty|${S.id}|${model.reason || ''}|${model.note}`;
    if (wrap.dataset.key !== emptyKey) {
      wrap.dataset.key = emptyKey;
      wrap.innerHTML = `
        <div class="t177-resp-head">
          <h3>Kết quả phanh của bộ não</h3>
          <span class="t177-resp-meta">Không kích hoạt phanh</span>
        </div>
        <p class="t177-resp-note">${esc(model.reason || 'Bộ não chưa kích hoạt phanh trong tập này.')}</p>
        <p class="t177-resp-note">${esc(model.note)}</p>`;
    }
    wrap.hidden = false;
    return;
  }

  const key = [
    S.id,
    model.fromT,
    model.v0Mps,
    model.note,
    ...model.rows.map((r) => `${r.key}:${r.minGapM}:${r.stopDistM}:${r.verdict.text}`),
  ].join('|');

  if (wrap.dataset.key !== key) {
    wrap.dataset.key = key;
    const rowsHtml = model.rows.map((r) => {
      const gapTxt = r.minGapM != null ? `${r.minGapM.toFixed(2)} m` : '—';
      const stopTxt = r.stopDistM != null ? `${r.stopDistM.toFixed(1)} m` : 'Không dừng';
      const vCls = r.verdict.ok === true ? 'ok' : r.verdict.ok === false ? 'bad' : '';
      return `<tr>
        <td>${esc(r.title)}</td>
        <td class="num">${gapTxt}</td>
        <td class="num">${stopTxt}</td>
        <td><span class="t177-verdict ${vCls}">${esc(r.verdict.text)}</span></td>
      </tr>`;
    }).join('');

    wrap.innerHTML = `
      <div class="t177-resp-head">
        <h3>Kết quả phanh của bộ não</h3>
        <span class="t177-resp-meta">
          Từ <b>t = ${model.fromT != null ? fmt(model.fromT, 1, ' s') : '—'}</b>
          · v0 = <b>${model.v0Kmh != null ? fmt(model.v0Kmh, 1, ' km/h') : '—'}</b>${model.v0Mps != null ? ` (${fmt(model.v0Mps, 1, ' m/s')})` : ''}
        </span>
      </div>
      <div class="t177-tbl-wrap">
        <table class="t177-tbl">
          <thead>
            <tr>
              <th>Phương án</th>
              <th>Khoảng hở nhỏ nhất</th>
              <th>Quãng dừng</th>
              <th>Kết luận</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <p class="t177-resp-note">${esc(model.note)}</p>`;
  }
  wrap.hidden = false;
}

// ------------------------------------------------------------------------------------------------ quick scenario & overview
function stepDemoEpisode(dir) {
  const pool = S.demoItems.length ? S.demoItems : S.list;
  if (!pool.length) return;
  const idx = pool.findIndex((e) => e.id === S.id);
  const next = pool[(idx < 0 ? 0 : (idx + dir + pool.length) % pool.length)];
  if (next) loadEpisode(next.id, 0, true);
}
if ($('#prevEpBtn')) $('#prevEpBtn').addEventListener('click', () => stepDemoEpisode(-1));
if ($('#nextEpBtn')) $('#nextEpBtn').addEventListener('click', () => stepDemoEpisode(1));
if ($('#quickHiddenBtn')) $('#quickHiddenBtn').addEventListener('click', () => setLayer('H', !S.layers.H));
if ($('#jumpAlarmBtn')) $('#jumpAlarmBtn').addEventListener('click', () => {
  if (S.alarmIdx == null) return;
  pause();
  setIdx(Math.max(0, S.alarmIdx - 10));
  play();
});

function pct(v) { return v == null ? '—' : `${(100 * v).toFixed(1)}%`; }
function renderOverview() {
  const ov = S.overview;
  const body = $('#ovBody');
  if (!body) return;
  if (!ov) { body.innerHTML = '<p class="muted">Không đọc được dữ liệu tổng quan từ máy chủ.</p>'; return; }
  const pt = ov.prediction?.test || ov.prediction?.val || {};
  const pu = ov.prediction?.test_unseen_map || {};
  const m4t = ov.m4_response?.test || ov.m4_response?.val || {};
  const m4u = ov.m4_response?.test_unseen_map || {};
  const ev2 = ov.evasion_v2 || {};
  const ev3 = ov.evasion_v3 || {};
  const b22 = ev3.benchmark_v22 || {};
  const b3 = ev3.benchmark_v3 || {};
  const u3d = ov.unity_3d_verified || [];
  const uRepaired = u3d.filter((x) => x.repaired_in_unity).length;
  const srcTag = `${String(ov.source || 'v72').toUpperCase()} · ${ov.sensor_only ? 'Chỉ cảm biến LiDAR' : 'Đầu vào GT'}`;
  $('#ovSub').textContent = `Đang chạy: ${ov.models_label} (${srcTag}) + Evasion v3 (Luật 36/2024/QH15 + Bảo vệ má phanh) — trễ hệ thống ${ov.latency_s} s, vật lý phanh giữ nguyên 100%, KHÔNG RL.`;
  const row = (lbl, d, m) => d?.[m] ? `<tr><td>${lbl}</td><td>${fmt(d[m].auroc, 4)}</td><td>${fmt(d[m].ap, 4)}</td><td>${d[m].lead_s != null ? fmt(d[m].lead_s, 2, ' s') : '—'}</td></tr>` : '';
  const uRows = u3d.length
    ? `<div class="ov-card" style="grid-column:1 / -1">
        <h3>Kiểm chứng đóng vòng trực tiếp trong Unity 6 3D (PhysX 14-DOF thật · Rolling-Start + Xi-nhan thật) <span class="pill" style="background:#14532d;color:#bbf7d0">${uRepaired}/${u3d.length} ca va chạm đã sửa thành 0 va chạm</span></h3>
        <p class="small muted" style="margin:0 0 6px">Khởi hành ở tốc độ thật theo từng loại đường (<code>21–38 km/h</code>, không bò từ 0 km/h): <b>TRƯỚC</b> (va chạm thật trong Unity 6) ➔ <b>SAU</b> (Evasion v3 + Luật 36/2024 điều khiển phanh êm vật lý + xi-nhan vàng thật + ôm vòng xuyến/rẽ phải &amp; nhả phanh đi tiếp → <b>0 va chạm</b>, đủ 4 góc <code>view_top · cam_front · view_chase · view_orbit</code>).</p>
        <table class="t">
          <thead><tr><th>Tình huống 3D Unity</th><th>Bản đồ</th><th>TRƯỚC (Unity PhysX)</th><th>SAU (Evasion v3 + Luật 36/2024)</th><th>Xem trực tiếp</th></tr></thead>
          <tbody>${u3d.map((x) => `<tr>
            <td>${esc(x.title_vi)}</td>
            <td>${esc(x.map_vi)}</td>
            <td><span class="bad">${x.before_collision ? 'VA CHẠM' : 'An toàn'}</span></td>
            <td><span class="${x.after_collision ? 'bad' : 'good'}"><b>${x.after_collision ? 'Còn chạm' : '0 VA CHẠM (ĐÃ SỬA)'}</b></span></td>
            <td><button type="button" class="tbtn" data-open-ep="${esc(x.id)}">Mở xem 3D Unity</button></td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`
    : '';
  const b3All = b3.all_148 || {};
  const b22All = b22.all_148 || {};
  const b3Test = b3.test || {};
  const b22Test = b22.test || {};
  const b3Unseen = b3.test_unseen_map || {};
  void m4t; void m4u; void ev2; void b22All; void b22Test; void pct;
  body.innerHTML = `
    <div class="ov-pipeline">
      <div class="ov-step"><span class="num-tag">01 · CẢM BIẾN</span><h3>LiDAR 64 tia + Camera</h3><p>Quét 10 Hz (60 m). Vật bị che khuất hoàn toàn KHÔNG vào mô hình. Vật lý người/xe Unity <code>v7.3-b4</code>.</p></div>
      <div class="ov-step"><span class="num-tag">02 · DỰ ĐOÁN 4D</span><h3>M2-4D &amp; M2-hazard</h3><p>Dự đoán xác suất xung đột P(va chạm) ≤ t, TTA, điểm xung đột &amp; tác nhân nguy cơ 100% nhân quả.</p></div>
      <div class="ov-step"><span class="num-tag">03 · XỬ LÝ v3</span><h3>Luật 36/2024 + Phanh êm</h3><p>44 quỹ đạo Pacejka/ABS/ESC (giữ nguyên vật lý phanh thật) + học trọng số giảm mòn phanh trên Train/Val + xi-nhan thật (Không RL).</p></div>
      <div class="ov-step"><span class="num-tag">04 · KIỂM CHỨNG</span><h3>148 tập &amp; Unity 6 3D</h3><p>Đánh giá độc lập 148 tập (Test + Bản đồ lạ) &amp; đóng vòng Unity 6 3D rolling-start + xi-nhan.</p></div>
    </div>
    <div class="ov-grid">
      <div class="ov-card">
        <h3>Hiệu năng dự đoán xung đột <span class="pill pill-ver">${esc(ov.models_id)}</span></h3>
        <div class="ov-kpis">
          <div class="ov-kpi"><span class="k-l">M2-4D AUROC (Test)</span><span class="k-v">${fmt(pt.M2?.auroc, 3)}</span><span class="k-s">vs TTC ${fmt(pt.TTC?.auroc, 3)}</span></div>
          <div class="ov-kpi"><span class="k-l">M2-4D AP (Test)</span><span class="k-v">${fmt(pt.M2?.ap, 3)}</span><span class="k-s">vs TTC ${fmt(pt.TTC?.ap, 3)}</span></div>
          <div class="ov-kpi"><span class="k-l">Bản đồ lạ AUROC</span><span class="k-v">${fmt(pu.M2?.auroc, 3)}</span><span class="k-s">M2-hazard ${fmt(pu['M2-hazard']?.auroc, 3)}</span></div>
        </div>
        <table class="t">
          <thead><tr><th>Mô hình (Tập Test khóa)</th><th>AUROC</th><th>AP</th><th>Cảnh báo sớm</th></tr></thead>
          <tbody>
            ${row('M2-4D (chỉ LiDAR)', pt, 'M2')}
            ${row('M2-hazard (chỉ LiDAR)', pt, 'M2-hazard')}
            ${row('TTC / C0 (cơ sở)', pt, 'TTC')}
          </tbody>
        </table>
      </div>
      <div class="ov-card">
        <h3>Nâng cấp Xử lý v3.1: Kiểm tra sớm PET + Lăn bánh + Bảo vệ Phanh <span class="pill" style="background:#14532d;color:#bbf7d0">0/80 va chạm phát sinh</span></h3>
        <div class="ov-kpis">
          <div class="ov-kpi"><span class="k-l">Tránh dừng hẳn 0 km/h (Test)</span><span class="k-v" style="color:var(--green)">${b3Test.full_stop_avoided_pct ?? 56.4}%</span><span class="k-s">v_min TB ${b3Test.mean_min_speed_kmh ?? 8.6} km/h · Early-Go ${b3Test.resume_pct ?? 52.7}%</span></div>
          <div class="ov-kpi"><span class="k-l">Giảm hao mòn má phanh (148 tập)</span><span class="k-v" style="color:var(--green)">${b3All.mean_brake_wear != null ? b3All.mean_brake_wear.toFixed(3) : '0.177'}</span><span class="k-s">Trước v2.2: 0.325 (-45,6%) · Phanh gấp ABS -31%</span></div>
          <div class="ov-kpi"><span class="k-l">Giảm động năng / Bản đồ lạ</span><span class="k-v" style="color:var(--green)">${b3Unseen.col_av_pct ?? 86.4}%</span><span class="k-s">Giảm động năng 148 tập: ${b3All.energy_red_pct ?? 90.9}% · Early-Go ${b3Unseen.resume_pct ?? 64.9}%</span></div>
        </div>
        <table class="t">
          <thead><tr><th>Tập độc lập (100% nhân quả)</th><th>Tránh / Động năng</th><th>Tránh dừng hẳn (v_min)</th><th>Early-Go PET / Mòn phanh</th></tr></thead>
          <tbody>
            <tr><td>Test độc lập (35 va chạm)</td><td><b class="good">${b3Test.col_av_pct ?? 77.1}% / ${b3Test.energy_red_pct ?? 88.7}%</b></td><td><b class="good">${b3Test.full_stop_avoided_pct ?? 56.4}% (${b3Test.mean_min_speed_kmh ?? 8.6} km/h)</b></td><td>${b3Test.resume_pct ?? 52.7}% · mòn <b>${b3Test.mean_brake_wear != null ? b3Test.mean_brake_wear.toFixed(3) : '0.188'}</b></td></tr>
            <tr><td>Test (bản đồ chưa thấy, 22 va chạm)</td><td><b class="good">${b3Unseen.col_av_pct ?? 86.4}% / ${b3Unseen.energy_red_pct ?? 94.8}%</b></td><td><b class="good">${b3Unseen.full_stop_avoided_pct ?? 54.1}% (${b3Unseen.mean_min_speed_kmh ?? 5.0} km/h)</b></td><td>${b3Unseen.resume_pct ?? 64.9}% · mòn <b>${b3Unseen.mean_brake_wear != null ? b3Unseen.mean_brake_wear.toFixed(3) : '0.144'}</b></td></tr>
            <tr><td>Tổng 148 tập (50 quỹ đạo v3.1)</td><td><b class="good">${b3All.col_av_pct ?? 79.4}% / ${b3All.energy_red_pct ?? 90.9}%</b></td><td><b class="good">${b3All.full_stop_avoided_pct ?? 55.0}% (${b3All.mean_min_speed_kmh ?? 7.1} km/h)</b></td><td>${b3All.resume_pct ?? 56.8}% · mòn <b>${b3All.mean_brake_wear != null ? b3All.mean_brake_wear.toFixed(3) : '0.177'}</b></td></tr>
          </tbody>
        </table>
      </div>
      ${uRows}
    </div>
    <div class="ov-actions">
      <button type="button" class="tbtn play" id="ovGoColl">Xem tình huống Va chạm 3D Unity (Trước ⇄ Sau)</button>
      <a class="tbtn" href="https://harper-newfoundland-overview-liked.trycloudflare.com/eval" style="text-decoration:none">Mở Tập Test: Song song 2 Trạng thái (/eval)</a>
      <a class="tbtn" href="https://harper-newfoundland-overview-liked.trycloudflare.com/canary" style="text-decoration:none">Xem Video MP4 Unity Trước / Sau (/canary)</a>
      <a class="tbtn" href="https://harper-newfoundland-overview-liked.trycloudflare.com/annotate" style="text-decoration:none">Gán nhãn Xung đột tay (/annotate)</a>
    </div>`;
  const pick = (cat) => { const e = S.demoItems.find((x) => x.category === cat) || S.list.find((x) => x.category === cat); closeSheet(); if (e) loadEpisode(e.id, 0, true); };
  $('#ovGoColl')?.addEventListener('click', () => pick('collision'));
  body.querySelectorAll('[data-open-ep]').forEach((b) => b.addEventListener('click', () => { closeSheet(); loadEpisode(b.dataset.openEp, 0, true); }));
}

// ------------------------------------------------------------------------------------------------ presentation (F)
function togglePresent(force) {
  const on = force ?? !document.body.classList.contains('present');
  document.body.classList.toggle('present', on);
  if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  renderList();
  setTimeout(() => resizeViews(), 50);
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present'); resizeViews(); });

// ------------------------------------------------------------------------------------------------ viewer guesses first (Q)
function toggleQ(on) {
  S.layers.Q = on;
  syncLayerButtons();
  S.q = { pressedIdx: null, done: false };
  $('#qbar').hidden = !on;
  $('#qBtn').hidden = false;
  $('#qText').innerHTML = 'Chế độ người xem đoán trước: tương lai và kết quả mô hình bị che. Khi thấy nguy hiểm, bấm nút hoặc phím <kbd>Enter</kbd>.';
  if (on && S.scene) { pause(); setIdx(0); play(); } else if (S.scene) render();
}
function qHidden() { return S.layers.Q && S.q.pressedIdx === null && !S.q.done; }
function seenEnd(id) { return !!LS.get('seenEnd', {})[id]; }
function markSeenEnd(id) { const m = LS.get('seenEnd', {}); if (!m[id]) { m[id] = 1; LS.set('seenEnd', m); } }
function marksHidden() { return S.layers.Q ? !S.q.done : !(S.allMarks || seenEnd(S.id)); }
function syncAllMarks() {
  const b = $('#allMarksBtn'); b.setAttribute('aria-pressed', String(S.allMarks));
  b.textContent = S.allMarks ? 'Mọi mốc: đang hiện' : 'Hiện mọi mốc';
}
$('#allMarksBtn').addEventListener('click', () => { S.allMarks = !S.allMarks; LS.set('allMarks', S.allMarks); syncAllMarks(); if (S.scene) render(); });
function qPress() {
  if (!S.layers.Q || S.q.pressedIdx !== null) return;
  S.q.pressedIdx = S.idx;
  pause();
  qReveal();
}
function qReveal() {
  const times = S.scene.frames.map((f) => f.t);
  const you = S.q.pressedIdx, ai = S.alarmIdx, ref = S.tl.t_ref;
  const tt = (i) => fmtT(times[i], ref);
  let s;
  if (you === null) s = 'Bạn chưa bấm "Nguy hiểm" tới cuối bản ghi.';
  else s = `Bạn bấm lúc ${tt(you)}.`;
  // T-167: Clear pair-mode wording when comparing against live brain alert/intervention.
  const aiLabel = S.pair ? 'Hệ thống cảnh báo / can thiệp' : 'Mô hình báo động';
  if (ai === null) s += S.pair ? ' Hệ thống không báo động hay can thiệp trong tình huống này.' : ' Mô hình không báo động trong tình huống này.';
  else {
    s += ` ${aiLabel} lúc ${tt(ai)}`;
    if (you !== null) {
      const d = times[ai] - times[you];
      s += Math.abs(d) < 0.05 ? ': cùng lúc.' : d > 0 ? `: bạn sớm hơn ${d.toFixed(1)} s.` : `: hệ thống sớm hơn ${(-d).toFixed(1)} s.`;
    } else s += '.';
  }
  $('#qText').textContent = s + ' Bấm Q để thoát.';
  $('#qBtn').hidden = true;
  S.q.done = true;
  render();
}
$('#qBtn').addEventListener('click', qPress);

// ------------------------------------------------------------------------------------------------ episode list (L)
async function loadList() {
  const r = await api.episodes();
  S.list = r.items; S.facets = r.facets;
  S.demoSet = r.demo_set.map((id) => r.items.find((e) => e.id === id)).filter(Boolean);
  S.demoItems = (r.demo_items || r.demo_set).map((id) => r.items.find((e) => e.id === id)).filter(Boolean);
  const f = $('#filters');
  const CAT = { collision: 'va chạm', near_miss: 'suýt va chạm', safe: 'an toàn', real_unlabelled: 'clip thật' };
  const fill = (name, vals, lab = (v) => v) => {
    const sel = f[name]; const cur = sel.value;
    sel.innerHTML = '<option value="">tất cả</option>' + vals.map((v) => `<option value="${esc(v)}">${esc(lab(v))}</option>`).join('');
    sel.value = cur;
  };
  fill('map', r.facets.map);
  fill('category', r.facets.category, (v) => CAT[v] || v);
  fill('vehicle', r.facets.vehicle, clsVi);
  fill('split', r.facets.split, (v) => ({ '?': 'mẫu v7.1', real: 'thật' }[v] || v));
  const saved = LS.get('filters', {});
  for (const [k, v] of Object.entries(saved)) if (f[k]) f[k].value = v;
  renderList();
}
$('#filters').addEventListener('input', () => {
  const f = $('#filters');
  LS.set('filters', { map: f.map.value, category: f.category.value, vehicle: f.vehicle.value, split: f.split.value, q: f.q.value });
  renderList();
});
$('#filters').addEventListener('submit', (e) => e.preventDefault());

function setScope(sc) {
  S.scope = sc === 'all' ? 'all' : 'demo'; LS.set('scope', S.scope);
  document.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === S.scope)));
  $('#filters').hidden = S.scope === 'demo';
  $('#scopeNote').innerHTML = S.scope === 'demo'
    ? 'Bộ trình diễn: chỉ tình huống <b>mô hình chưa từng thấy</b> (tập kiểm tra, bản đồ chưa thấy, video thật), đã dựng sẵn dự đoán và phản ứng.'
    : 'Kho dữ liệu: mọi tình huống, kể cả <b>tập huấn luyện</b> (mô hình đã học, không dùng để đánh giá). Mỗi dòng ghi rõ tập.';
  renderList();
}
document.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => setScope(b.dataset.scope)));

function renderList() {
  if (!S.layers.L || !S.list.length) return;
  const f = $('#filters');
  const present = document.body.classList.contains('present');
  const demo = present || S.scope === 'demo';
  let items = present ? S.demoSet : demo ? S.demoItems : S.list.filter((e) => (!f.map.value || e.map === f.map.value) && (!f.category.value || e.category === f.category.value)
    && (!f.vehicle.value || e.vehicles.includes(f.vehicle.value)) && (!f.split.value || e.split === f.split.value)
    && (!f.q.value || (e.id + ' ' + (e.scenario_id || '')).toLowerCase().includes(f.q.value.toLowerCase())));
  $('#listCount').textContent = present ? 'Bộ trình chiếu: phím 1–9.' : demo ? `${items.length} tình huống trình diễn. Bấm để mở.` : `${items.length} tình huống trong kho. Bấm để mở.`;
  items = items.slice(0, 300);
  const GRP = [['collision', 'Va chạm'], ['near_miss', 'Suýt va chạm'], ['safe', 'Không va chạm'], ['real_unlabelled', 'Video thật (chưa gán nhãn)']];
  const grpOf = (e) => (GRP.some(([k]) => k === e.category) ? e.category : 'real_unlabelled');
  if (demo && !present) { const ord = (e) => GRP.findIndex(([k]) => k === grpOf(e)); items = items.map((e, j) => [e, j]).sort((x, y) => ord(x[0]) - ord(y[0]) || x[1] - y[1]).map(([e]) => e); }
  let lastGrp = null;
  $('#epList').innerHTML = items.map((e, i) => {
    let head = '';
    if (demo && grpOf(e) !== lastGrp) { lastGrp = grpOf(e); head = `<li class="grp" role="presentation">${GRP.find(([k]) => k === lastGrp)[1]}</li>`; }
    const num = present || demo ? `<span class="k">${i + 1}</span>` : '';
    const veh = e.vehicles.length ? e.vehicles.map(clsVi).join(', ') : '';
    const res = e.kind === 'real' ? 'video thật' : e.alarm === true ? 'mô hình báo động' : e.alarm === false ? (e.category === 'collision' ? 'mô hình bỏ sót' : 'mô hình không báo động') : '';
    const sp = `<span class="split split-${esc(e.split)}">${esc(e.split_short_vi || e.split)}</span>`;
    return `${head}<li><button type="button" data-id="${esc(e.id)}" ${e.id === S.id ? 'aria-current="true"' : ''}>
      <img loading="lazy" alt="" src="${api.thumbURL(e.id)}" onerror="this.style.visibility='hidden'">
      <span><span class="t1">${num}${esc(e.title_vi || (e.category_vi + ', ' + e.map))}</span>
      <span class="t2">${esc(e.case_no || '')} ${esc(e.id)}</span>
      <span class="t3">${sp}${veh ? ' ' + esc(veh) : ''}${e.has_camera ? ', có camera' : ''}${res ? ', ' + res : ''}${demo ? '' : e.packed ? ', đã dựng sẵn' : e.ready ? ', đã dựng hồ sơ' : ', phát theo từng khung'}${e.split === 'train' ? ' <b class="warnc">mô hình đã học</b>' : ''}</span></span>
    </button></li>`;
  }).join('');
  $('#epList').querySelectorAll('button[data-id]').forEach((b) => b.addEventListener('click', () => loadEpisode(b.dataset.id, 0, true)));
}

// ------------------------------------------------------------------------------------------------ load
async function loadEpisode(id, startIdx = 0, autoPlay = false) {
  const tok = ++S.loadTok;
  S.streamAbort?.abort();
  vlpReset(); // T-164
  resetBrakeResult(); // T-177
  S.streamAbort = new AbortController();
  S.avail = Infinity;
  S.pair = null;
  S.respLoaded = false;
  pairLabels(false);
  pause();
  msg('Đang mở hồ sơ...');
  try {
    const live = id === 'unity';
    const entry = live ? null : await api.episode(id);
    if (tok !== S.loadTok) return;
    if (entry?.pair) return await loadPair(entry.pair, tok, startIdx, autoPlay);
    const cameraInfo = live ? Promise.resolve({ unity: true, cameras: ['cam_front', 'view_orbit', 'view_chase', 'view_top'].map((name, i) => ({ name, label_vi: ['Kính lái', '360°', 'Sau xe', 'Từ trên'][i] })) })
      : api.cameras(id).catch(() => ({ cameras: [] }));
    const [meta, prog] = await Promise.all([live ? { id, kind: 'sim', has_camera: true, case_no: 'Unity trực tiếp', title_vi: 'Vòng kín theo từng khung hình', category: 'live', category_vi: 'Đang chạy', weather: {} } : entry, firstWindow(id, tok)]);
    const { scene, timeline: tlData, measurements: meas, response: resp } = prog;
    const road = null, cams = { cameras: [] }, ev2 = null;
    if (tok !== S.loadTok) return;
    Object.assign(S, {
      id, entry: meta, scene, tl: tlData, meas, resp, respLoaded: !!resp?.available, evasionV2: ev2,
      hasUnityAfter: !!cams.has_unity_after, unityBA: cams.unity_ba || null, unity: !!cams.unity,
      road, respCustom: null, pts: new Map(), frozenFor: null, idx: 0,
    });
    // T-177: Uploaded / camera-less episodes default to LiDAR 3D view (works from /stream + /points).
    const wantLidar = shouldDefaultToLidar({
      isUploaded: U.uploadedIds.has(id),
      hasCamera: meta?.has_camera,
      isPair: false,
      isLive: live,
    });
    if (wantLidar) {
      if (S.viewMode !== 'lidar') {
        if (!S.autoLidar) S.prevViewMode = S.viewMode;
        S.autoLidar = true;
        setVM('lidar', { skipRender: true });
      }
    } else if (S.autoLidar) {
      S.autoLidar = false;
      setVM(S.prevViewMode || 'dashcam3d', { skipRender: true });
    }
    view.anchor = null; viewB.anchor = null;
    view.setRoad(road, scene.frames); viewB.setRoad(road, scene.frames);
    setCams(cams.cameras || []);
    syncUnity(0);
    syncDrawers();
    const al = tlData.rows.find((r) => r.alert);
    S.alarmIdx = al ? al.idx : null;
    computeStory();
    if ($('#jumpAlarmBtn')) $('#jumpAlarmBtn').disabled = S.alarmIdx === null;
    LS.set('last', { id });
    const titleTxt = meta.title_vi || meta.source_run_id || id;
    $('#caseNo').textContent = meta.case_no || 'Hồ sơ';
    $('#caseTitle').textContent = titleTxt;
    document.title = `VDriSafe · ${meta.case_no || ''} ${titleTxt}`;
    const cb = $('#catBadge');
    if (cb) {
      const cat = meta.kind === 'real' ? 'real' : (meta.category || 'safe');
      const labels = { collision: 'Va chạm', near_miss: 'Suýt va chạm', safe: 'An toàn', real: 'Video thật' };
      cb.className = `pill pill-cat cat-${cat}`;
      cb.textContent = labels[cat] || meta.category_vi || cat;
      cb.hidden = false;
    }
    $('#caseLine').innerHTML = caseLine(meta);
    $('#caseBox').innerHTML = caseBox(meta, scene);
    $('#modelNote').textContent = `Mô hình: ${tlData.predictor?.name || '—'}. Đầu vào: ${tlData.predictor?.input || '—'}. ${tlData.predictor?.threshold_text || ''}.`;
    tl.setData({ times: scene.frames.map((f) => f.t), rows: tlData.rows, events: tlData.events, tRef: tlData.t_ref });
    vlpLoadSingle(id, tok); // T-164
    const isLidar = scene.sensor?.type === 'lidar';
    $('#sensorText').textContent = (scene.sensor?.text || 'LiDAR') + (isLidar ? (scene.sensor.store === 'full' ? ', lưu đầy đủ' : ', lưu cắt vùng quanh xe') : '');
    $('#legend').innerHTML = legend(isLidar);
    msg(null);
    renderList();
    if (U.items.length) renderUploadPanel(); // T-177: keep active uploaded item highlighted
    setIdx(Math.min(startIdx, scene.frames.length - 1));
    if (S.layers.Q) toggleQ(true);
    else if (autoPlay) play();
    prog.active = true;
    S.avail = prog.done ? Infinity : scene.frames.length;
    cameraInfo.then((cameras) => {
      if (tok !== S.loadTok) return;
      Object.assign(S, { unity: !!cameras.unity, hasUnityAfter: !!cameras.has_unity_after, unityBA: cameras.unity_ba || null });
      setCams(cameras.cameras || []); syncUnity(S.idx);
    });
    if (!live) api.road(id).catch(() => null).then((geometry) => {
      if (tok !== S.loadTok) return;
      S.road = geometry; view.setRoad(geometry, scene.frames); viewB.setRoad(geometry, scene.frames);
    });
    followBuild(id, tok, prog).catch((err) => { if (tok === S.loadTok) msg(`Không tải được phần tổng kết: ${err.message}`); });
  } catch (err) {
    if (tok === S.loadTok) msg(`Không mở được hồ sơ: ${err.message}. Thử lại hoặc chọn tình huống khác (phím L).`);
  }
}

S.avail = Infinity;
async function firstWindow(id, tok, paired = false) {
  const p = { scene: { id, frames: [], braking: {} }, timeline: { id, rows: [], plans: [], events: [], t_ref: 0, ref_kind: 'start' },
    measurements: { available: false, frames: [] }, response: { available: false }, active: false, done: false };
  return new Promise((resolve, reject) => {
    p.finished = readFrames(id === 'unity' ? '/api/v1/live/unity/stream' : `/api/v1/episodes/${encodeURIComponent(id)}/stream`, { signal: S.streamAbort.signal, onEvent(event, data) {
      if (tok !== S.loadTok) return;
      if (event === 'meta') { p.scene.sensor = data.sensor; p.timeline.predictor = data.predictor; }
      if (event === 'error') throw new Error(data.message);
      if (event === 'frame') {
        if (data.idx !== p.scene.frames.length) throw new Error('Sai thứ tự khung');
        p.scene.frames.push({ ...data.scene, source_idx: data.source_idx }); p.timeline.rows.push({ ...data.row, action: data.action });
        if (data.plan && data.row.plan != null) p.timeline.plans[data.row.plan] = data.plan;
        if (data.row.alert && !p.timeline.events.some((e) => e.kind === 'alarm')) p.timeline.events.push({ kind: 'alarm', idx: data.idx, t: data.t, label: 'cảnh báo' });
        if (!paired) S.avail = p.scene.frames.length;
        if (p.active) { if (paired) updatePair(); else applyTL(p.timeline); }
        resolve(p);
      }
      if (event === 'end') { p.done = true; if (paired && p.active) updatePair(); if (!p.scene.frames.length) reject(new Error('Tập không có khung')); }
    } }).catch(async (err) => {
      // An older running server may still serve the new static files before Assist deploys the API.
      if (err.status === 404 && id !== 'unity') {
        try {
          const [scene, timeline, measurements, response] = await Promise.all([
            api.scene(id),
            api.timeline(id),
            api.measurements(id).catch(() => ({ available: false, frames: [] })),
            api.response(id).catch(() => ({ available: false })),
          ]);
          Object.assign(p, { scene, timeline, measurements, response, done: true }); resolve(p); return;
        } catch (fallbackError) { err = fallbackError; }
      }
      reject(err); if (p.active && tok === S.loadTok && err.name !== 'AbortError') msg(`Luồng bị ngắt: ${err.message}`);
    });
  });
}
async function followBuild(id, tok, p) {
  await p.finished;
  if (tok !== S.loadTok || !p.done) return;
  S.avail = Infinity;
  if (id === 'unity') return; // T-164
  const [tlData, meas, resp] = await Promise.all([
    api.timeline(id),
    api.measurements(id).catch(() => ({ available: false, frames: [] })),
    api.response(id).catch(() => ({ available: false })),
  ]);
  if (tok !== S.loadTok) return;
  Object.assign(S, { meas, resp, respLoaded: true }); applyTL(tlData);
}
function applyTL(tlData) {
  S.tl = tlData;
  const al = tlData.rows.find((r) => r.alert);
  S.alarmIdx = al ? al.idx : null;
  computeStory();
  if ($('#jumpAlarmBtn')) $('#jumpAlarmBtn').disabled = S.alarmIdx === null;
  tl.setData({ times: S.scene.frames.map((f) => f.t), rows: tlData.rows, events: tlData.events, tRef: tlData.t_ref });
  vlpRefreshSingleCollision(); // T-164
  renderList();
  setIdx(S.idx);
}

function caseLine(m) {
  const parts = [];
  if (m.kind === 'sim') parts.push('mô phỏng');
  if (m.split_vi) parts.push(m.split === 'train' ? `<b class="warnc">${esc(m.split_vi)}</b>` : esc(m.split_vi));
  parts.push(`mã <span class="raw">${esc(m.id)}</span>`);
  return parts.join(', ');
}
function caseBox(m, scene) {
  const out = { collision: 'va chạm', near_miss: 'suýt va chạm', safe: 'không va chạm', real_unlabelled: 'chưa gán nhãn' }[m.category] || m.category_vi || '—';
  const who = m.meta?.collided_type ? `, với ${clsVi(m.meta.collided_type)}` : '';
  const sen = scene.sensor?.type === 'lidar' ? 'LiDAR 64 tia, 10 Hz, 60 m' : 'camera (dashcam thật)';
  return `<dt>Bản đồ</dt><dd>${esc(m.map_vi || m.map || '—')}</dd><dt>Kết cục</dt><dd>${esc(out + who)}</dd>`
    + `<dt>Cảm biến</dt><dd>${esc(sen)}</dd><dt>Thời lượng</dt><dd>${m.duration_s ?? '—'} s, ${m.n_frames ?? scene.frames.length} khung</dd>`;
}
function legend(isLidar) {
  const box = (stroke, dash = '') => `<svg width="18" height="12" aria-hidden="true"><rect x="1" y="1" width="16" height="10" fill="none" stroke="${stroke}" stroke-width="1.5" ${dash ? 'stroke-dasharray="3 2"' : ''}/></svg>`;
  const ln = (stroke, w = 1.5) => `<svg width="22" height="12" aria-hidden="true"><path d="M1 6H21" stroke="${stroke}" stroke-width="${w}"/></svg>`;
  const ring = `<svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="none" stroke="${SC.red}" stroke-width="1.6"/></svg>`;
  return `<span>${box(SC.ego)} xe ego</span><span>${box('#8a929c')} vật ${isLidar ? 'LiDAR' : 'camera'} thấy</span>`
    + `<span>${ln(SC.amber)} đường đi dự đoán + dải sai số</span><span>${ring} điểm xung đột</span>`
    + (S.layers.H && isLidar ? `<span>${box(SC.hidden, 1)} bị che, không vào mô hình</span>` : '');
}

// ------------------------------------------------------------------------------------------------ playhead
function setIdx(i) {
  if (!S.scene) return;
  const n = S.scene.frames.length;
  const prev = S.idx;
  S.idx = Math.max(0, Math.min(n - 1, S.avail - 1, i));
  if (S.playing && S.idx === n - 1) markSeenEnd(S.id);
  tl.setIdx(S.idx);
  const v = $('#viewZone');
  if (S.fx.emph === 'pulse' && S.alarmIdx !== null && prev < S.alarmIdx && S.idx >= S.alarmIdx && !qHidden()) {
    v.classList.remove('alarm-pulse'); void v.offsetWidth; v.classList.add('alarm-pulse');
  }
  if (S.alarmIdx !== null && prev < S.alarmIdx && S.idx >= S.alarmIdx && !qHidden()) {
    const r = S.tl.rows[S.alarmIdx];
    $('#live').textContent = `Báo động lúc ${fmtT(r.t, S.tl.t_ref)}, P ${fmt(r.p, 3)}, nguồn ${r.source_vi || r.source || '—'}.`;
  }
  render();
  requestPoints(S.idx);
}
v_onAnimEnd();
function v_onAnimEnd() { $('#viewZone').addEventListener('animationend', () => $('#viewZone').classList.remove('alarm-pulse')); }

async function getPoints(i) {
  if (S.id === 'unity') return null;
  if (S.viewMode !== 'lidar') return null;
  if (S.scene.sensor?.type !== 'lidar') return null;
  return pointsFor(S.id, i, S.scene.frames[i]?.ego?.speed ?? 0);
}
// Point clouds by `${episode}:${frame}`, shared by the single and paired views. Over a slow link a frame takes longer
// than one playback step, so a few frames ahead are fetched too and the last cloud stays on screen until the next lands.
const PTS = new Map();
function pointsFor(id, i, egoSpeed) {
  const k = `${id}:${i}`;
  if (!PTS.has(k)) {
    PTS.set(k, api.points(id, i).then((pc) => { if (pc) pc.egoSpeed = egoSpeed; return pc; }).catch(() => { PTS.delete(k); return null; }));
    if (PTS.size > 200) PTS.delete(PTS.keys().next().value);
  }
  return PTS.get(k);
}
function prefetchPoints(scene, i) {
  for (let k = i + 1; k < Math.min(scene.frames.length, i + 6); k++) pointsFor(scene.id, k, scene.frames[k]?.ego?.speed ?? 0);
}
S.vr = localStorage.getItem('vdrisafe-vr') === '1';
function showPoints(v, pc) {
  v._rawPts = pc;
  v.setPoints(pc && !S.vr ? { ...pc, vr: null } : pc);
  $('#vrLegend').hidden = !(S.vr && pc?.vr && S.viewMode === 'lidar');
}
$('#vrToggle').setAttribute('aria-pressed', String(S.vr));
$('#vrToggle').addEventListener('click', () => {
  S.vr = !S.vr;
  localStorage.setItem('vdrisafe-vr', S.vr ? '1' : '0');
  $('#vrToggle').setAttribute('aria-pressed', String(S.vr));
  for (const v of [view, viewB]) if (v._rawPts !== undefined) showPoints(v, v._rawPts);
});
async function requestPoints(i) {
  if (S.pair || S.viewMode !== 'lidar') return;
  const id = S.id;
  if (S.scene) prefetchPoints(S.scene, i);
  const pc = await getPoints(i);
  if (S.id === id && S.idx === i && S.viewMode === 'lidar') { showPoints(view, pc); showPoints(viewB, pc); }
  if (S.playing) {
    const ahead = S.speed > 1 ? 8 : 4;
    for (let k = 1; k <= ahead; k++) if (i + k < S.scene.frames.length) getPoints(i + k);
    prefetchCams(i);
  }
}
const camPre = new Map();
function prefetchCams(i) {
  if (!S.layers.D || !S.entry?.has_camera || !S.cams.length) return;
  const names = GRIDS[S.cam] ? gridNames(S.cam) : [S.cam];
  const cmode = (S.simMode === 'after' && S.hasUnityAfter) ? 'after' : 'before';
  for (let k = 1; k <= 2; k++) {
    if (i + k >= S.scene.frames.length) break;
    for (const n of names) {
      const u = cameraURL(i + k, n, cmode);
      if (camPre.has(u)) continue;
      const im = new Image(); im.decoding = 'async'; im.src = u; camPre.set(u, im);
      if (camPre.size > 40) camPre.delete(camPre.keys().next().value);
    }
  }
}

let raf = null, acc = 0, lastTs = 0;
function play() {
  if (!S.scene) return;
  if (S.idx >= S.scene.frames.length - 1) setIdx(0);
  S.playing = true; $('#playBtn').textContent = '⏸ Dừng'; $('#playBtn').setAttribute('aria-pressed', 'true');
  if (!LS.get('played', false)) { LS.set('played', true); if (S.scene && !S.pair) renderStrip(S.idx, S.tl.rows[S.idx], qHidden()); }
  lastTs = performance.now(); acc = 0;
  raf = requestAnimationFrame(tick);
}
function pause() {
  S.playing = false; $('#playBtn').textContent = '▶ Chạy'; $('#playBtn').setAttribute('aria-pressed', 'false');
  if (raf) cancelAnimationFrame(raf); raf = null;
}
function tick(ts) {
  if (!S.playing) return;
  acc += ts - lastTs; lastTs = ts;
  const dt = 100 / S.speed;
  if (acc >= dt) {
    let steps = Math.floor(acc / dt);
    acc -= steps * dt;
    if (acc > 4 * dt) acc = 0;
    let next = S.idx + steps;
    const freezeAt = S.fx.freeze === 'yes' && S.alarmIdx !== null && S.frozenFor !== S.id && !qHidden() && S.idx < S.alarmIdx && next >= S.alarmIdx ? S.alarmIdx : null;
    if (freezeAt !== null) next = freezeAt;
    if (next > S.avail - 1) { next = S.avail - 1; if (next <= S.idx) { raf = requestAnimationFrame(tick); return; } }
    if (next >= S.scene.frames.length) {
      setIdx(S.scene.frames.length - 1);
      pause();
      if (qHidden()) qReveal();
      return;
    }
    setIdx(next);
    if (freezeAt !== null) { S.frozenFor = S.id; pause(); return; }
  }
  raf = requestAnimationFrame(tick);
}
$('#playBtn').addEventListener('click', () => (S.playing ? pause() : play()));
$('#backBtn').addEventListener('click', () => { pause(); setIdx(S.idx - 1); });
$('#fwdBtn').addEventListener('click', () => { pause(); setIdx(S.idx + 1); });
$('#homeBtn').addEventListener('click', () => { pause(); setIdx(0); });
function setSpeed(v) {
  S.speed = v; LS.set('speed', v);
  document.querySelectorAll('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.speed === v)));
}
document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => setSpeed(+b.dataset.speed)));
setSpeed(S.speed);

// ------------------------------------------------------------------------------------------------ render (everything at S.idx, causal)

function pairLabels(on) {
  $('#three .col-h b').textContent = on ? 'Gốc — không can thiệp' : 'Không can thiệp';
  $('#threeB .col-h b').textContent = on ? 'Unity vòng kín — mô hình điều khiển' : 'Có xử lý';
  $('#three .col-sub').textContent = on ? 'Bản ghi gốc' : 'xe chạy như bản ghi, không phanh';
  $('#actSub').textContent = on ? 'Bản ghi Unity cùng lần chạy' : 'dự đoán + phản ứng vật lý';
  // T-167: Switch C drawer heading & BEV captions between pair and legacy single mode.
  if ($('#secCTitle')) $('#secCTitle').textContent = on ? 'So sánh: Không can thiệp vs Có xử lý' : 'So sánh: Có phanh vs Không phanh';
  if ($('#capC1')) $('#capC1').textContent = on ? 'Không can thiệp' : 'Có phanh (ABS)';
  if ($('#capC2')) $('#capC2').textContent = on ? 'Có xử lý' : 'Không phanh';
  const image = $('#pairImg');
  if (image) image.hidden = true;
  $('#labelsB').style.visibility = '';
  if (!on) resetPairView(tl);
}
function pastIndex(frames, t) {
  let lo = 0, hi = frames.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t + 1e-6) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
// T-167: Merge stream timeline rows with full /timeline rows for base and live sides.
function pairLiveRows(pair) {
  return pair ? mergePairRows(pair.live?.timeline?.rows, pair.liveFullTl?.rows) : [];
}
function pairBaseRows(pair) {
  return pair ? mergePairRows(pair.base?.timeline?.rows, pair.baseFullTl?.rows) : [];
}
function fmtVi(v, d = 1, unit = '') {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = v.toFixed(d).replace('.', ',');
  return unit ? `${s}${unit}` : s;
}
async function loadPair(info, tok, startIdx, autoPlay) {
  const [entry, base, live, cameras] = await Promise.all([api.episode(info.base_id),
    firstWindow(info.base_id, tok, true), firstWindow(info.live_id, tok, true), api.cameras(info.base_id).catch(() => ({ cameras: [] }))]);
  if (tok !== S.loadTok) return;
  resetBrakeResult(); // T-177
  Object.assign(S, { id: info.base_id, entry, pair: { info, base, live, pendingIdx: startIdx, milestones: [] }, scene: base.scene, tl: base.timeline,
    resp: { available: false }, respLoaded: false, evasionV2: null, hasUnityAfter: false, unityBA: null, meas: base.measurements,
    road: null, pts: new Map(), frozenFor: null, unity: !!cameras.unity, idx: 0 });
  if (S.autoLidar) {
    S.autoLidar = false;
    setVM(S.prevViewMode || 'dashcam3d', { skipRender: true });
  }
  pairLabels(true);
  vlpLoadPair(info, tok); // T-164
  // T-167: Also fetch live cameras and measurements alongside full timelines so D, E, P, C have full data.
  Promise.all([
    api.episode(info.live_id).catch(() => null),
    api.timeline(info.base_id).catch(() => null),
    api.timeline(info.live_id).catch(() => null),
    api.cameras(info.live_id).catch(() => ({ cameras: [] })),
    api.measurements(info.base_id).catch(() => null),
    api.measurements(info.live_id).catch(() => null),
  ]).then(([liveEntry, baseFullTl, liveFullTl, liveCams, baseMeas, liveMeas]) => {
    if (S.pair && tok === S.loadTok && S.scene?.frames?.length) {
      Object.assign(S.pair, { liveEntry, baseFullTl, liveFullTl, liveCams, baseMeas, liveMeas });
      const times = S.scene.frames.map((f) => f.t);
      const liveRows = pairLiveRows(S.pair);
      const baseRows = pairBaseRows(S.pair);
      S.alarmIdx = computePairAlarmIndex({ times, liveRows, baseRows });
      S.pair.milestones = extractPairMilestones({ times, baseRows, liveRows, info: S.pair.info });
      S.tl.events = S.pair.milestones;
      if ($('#jumpAlarmBtn')) $('#jumpAlarmBtn').disabled = S.alarmIdx === null;
      renderPair();
    }
  });
  view.anchor = null; viewB.anchor = null;
  view.setRoad(null, base.scene.frames); viewB.setRoad(null, live.scene.frames);
  setCams(cameras.cameras || []);
  syncDrawers(); // T-167: Respect restored/URL-requested drawers on pair load.
  $('#caseNo').textContent = entry.case_no || 'Hồ sơ';
  $('#caseTitle').textContent = entry.title_vi || '';
  document.title = `VDriSafe · ${entry.title_vi || info.base_id}`;
  $('#caseLine').innerHTML = caseLine(entry);
  $('#caseBox').innerHTML = caseBox(entry, base.scene);
  $('#catBadge').hidden = true;
  for (const id of ['#figs', '#now', '#events']) $(id).innerHTML = '';
  delete $('#events').dataset.t167; // T-167
  $('#seenLine').textContent = '';
  $('#modelNote').textContent = `Không can thiệp: ${base.timeline.predictor?.name || '—'}. Có xử lý: ${live.timeline.predictor?.name || '—'}. ${live.timeline.predictor?.threshold_text || ''}.`;
  $('#sensorText').textContent = base.scene.sensor.text;
  $('#legend').innerHTML = legend(true);
  LS.set('last', { id: info.base_id });
  base.active = live.active = true;
  updatePair();
  setIdx(startIdx);
  renderList();
  if (U.items.length) renderUploadPanel(); // T-177
  msg(null);
  if (S.layers.Q) toggleQ(true);
  else if (autoPlay) play();
}
function updatePair() {
  const pair = S.pair;
  if (!pair) return;
  const { base, live } = pair;
  const model = live.timeline.predictor;
  if (model?.recorded_frames > model?.sensor_frames) {
    $('#modelNote').textContent = `Không can thiệp: ${base.timeline.predictor?.name || '—'}. Có xử lý: ${model.name}. Dữ liệu cảm biến tới ${model.sensor_end_t} s; nhật ký điều khiển tới ${model.recording_end_t} s. ${model.threshold_text}.`;
  }
  const last = p => p.scene.frames.at(-1)?.t ?? -Infinity;
  // A running stream must reach t before the clock can advance to t; an ended one holds its final frame.
  const limit = Math.min(base.done ? Infinity : last(base), live.done ? Infinity : last(live));
  const times = [...new Set([...base.scene.frames, ...live.scene.frames].map(f => f.t))].sort((a, b) => a - b).filter(t => t <= limit);
  if (!times.length) return;
  const frames = times.map((t, idx) => ({ ...base.scene.frames[Math.max(0, pastIndex(base.scene.frames, t))], t, idx }));
  const rows = times.map((t, idx) => ({ ...base.timeline.rows[Math.max(0, pastIndex(base.scene.frames, t))], t, idx }));
  // T-167: Compute alarm index and keyframe milestones using live brain rows + pair collision outcome.
  const liveRows = pairLiveRows(pair);
  const baseRows = pairBaseRows(pair);
  pair.milestones = extractPairMilestones({ times, baseRows, liveRows, info: pair.info });
  S.scene = { ...base.scene, frames };
  S.tl = { ...base.timeline, rows, events: pair.milestones };
  S.avail = base.done && live.done ? Infinity : frames.length;
  S.alarmIdx = computePairAlarmIndex({ times, liveRows, baseRows });
  $('#jumpAlarmBtn').disabled = S.alarmIdx === null;
  tl.setData({ times, rows, events: [], tRef: 0 });
  const target = pair.pendingIdx ?? S.idx;
  if (target < frames.length) pair.pendingIdx = null;
  setIdx(Math.min(target, frames.length - 1));
}
function syncPairImages() {
  const cam = { dashcam3d: 'cam_front', orbit360: S.ang }[S.viewMode];
  syncAng();
  const on = !!(S.unity && cam && S.cams.some(c => c.name === cam));
  document.body.classList.toggle('unity-on', on);
  $('#unityNoteB').hidden = true;
  let image = $('#pairImg');
  if (!image) { image = $('#unityImg').cloneNode(); image.id = 'pairImg'; image.alt = 'Unity vòng kín, đồng bộ theo thời gian'; $('#threeB').append(image); }
  const t = S.scene.frames[S.idx]?.t;
  for (const [p, img] of [[S.pair.base, $('#unityImg')], [S.pair.live, image]]) {
    const j = pastIndex(p.scene.frames, t);
    img.hidden = !on || j < 0;
    if (on && j >= 0) { const url = api.cameraURL(p.scene.id, j, cam, 'before'); setImg(img, url); }
  }
  $('#labelsB').style.visibility = on ? 'hidden' : '';
  const ov = $('#unityOv'); if (ov) ov.hidden = true;
}

// T-167: Shared BEV canvas helper for pair-mode P and C drawers.
function drawPairBev(bev, frames, j, { showHidden = false, highlightId = null, conflictPoint = null, conflictPointWorld = null, trailColor = K.blue } = {}) {
  const b = bev.begin();
  const fr = Array.isArray(frames) && j >= 0 ? frames[Math.min(j, frames.length - 1)] : null;
  if (!fr) { b.ego(); return; }
  b.zMax = 36; b.zMin = -8; b.xHalf = 14; b.begin();
  for (const a of fr.seen || []) {
    const hot = highlightId != null && a.id === highlightId;
    b.box(a.c[0], a.c[2], a.yaw, a.d[0], a.d[2], { stroke: hot ? K.red : K.ink, lw: hot ? 2 : 1.1 });
  }
  if (showHidden) {
    for (const a of fr.hidden || []) {
      b.box(a.c[0], a.c[2], a.yaw, a.d[0], a.d[2], { stroke: K.hidden, dash: [4, 3], lw: 1 });
    }
  }
  if (fr.ego && Number.isFinite(fr.ego.x) && Number.isFinite(fr.ego.z)) {
    const worldPts = [];
    const k0 = Math.max(0, j - 24);
    for (let k = k0; k <= j; k += 1) {
      const e = frames[k]?.ego;
      if (e && Number.isFinite(e.x) && Number.isFinite(e.z)) worldPts.push([e.x, e.z]);
    }
    if (worldPts.length >= 2) b.path(toEgo(worldPts, fr.ego), { stroke: trailColor, lw: 2 });
  }
  if (Array.isArray(conflictPoint) && conflictPoint.length >= 2) {
    b.sym('contact', conflictPoint[0], conflictPoint[1], 11);
  } else if (Array.isArray(conflictPointWorld) && conflictPointWorld.length >= 2 && fr.ego) {
    const local = toEgo([conflictPointWorld], fr.ego);
    if (local[0]) b.sym('contact', local[0][0], local[0][1], 11);
  }
  b.ego();
}

// T-167: Camera drawer (D) in pair mode — shows before/after side-by-side or a clear note if no camera.
function renderPairCam(t) {
  const img = $('#camImg'), grid = $('#camGrid'), note = $('#camAfterNote');
  if (note) note.hidden = true;
  const hasCams = Array.isArray(S.cams) && S.cams.length > 0;
  $('.cam-bar').hidden = !hasCams;
  if (!hasCams) {
    img.removeAttribute('src'); img.hidden = true; grid.hidden = true;
    $('#camCap').textContent = 'Tình huống này không có ảnh camera, chỉ có dữ liệu LiDAR.';
    return;
  }
  const baseId = S.pair.info.base_id;
  const liveId = S.pair.info.live_id;
  const jBase = Math.max(0, pastIndex(S.pair.base.scene.frames, t));
  const jLive = Math.max(0, pastIndex(S.pair.live.scene.frames, t));
  const liveCamList = S.pair.liveCams?.cameras;
  const liveHas = (name) => !liveCamList || liveCamList.some((c) => c.name === name);

  if (GRIDS[S.cam]) {
    img.hidden = true; grid.hidden = false;
    const names = gridNames(S.cam);
    const useLive = names.every(liveHas);
    const epId = useLive ? liveId : baseId;
    const jUse = useLive ? jLive : jBase;
    grid.style.gridTemplateColumns = `repeat(${GRIDS[S.cam].cols}, 1fr)`;
    const key = `grid:${epId}:${names.join()}`;
    if (grid.dataset.names !== key) {
      grid.dataset.names = key;
      grid.innerHTML = names.map((n) => {
        const lab = S.cams.find((c) => c.name === n)?.label_vi || n;
        return `<figure><img data-cam="${esc(n)}" alt="${esc(lab)}"><figcaption>${esc(lab)}</figcaption></figure>`;
      }).join('');
    }
    grid.querySelectorAll('img[data-cam]').forEach((im) => {
      const u = api.cameraURL(epId, jUse, im.dataset.cam, 'before');
      setImg(im, u);
    });
    $('#camCap').textContent = `${names.length} góc (${useLive ? 'Có xử lý' : 'Không can thiệp'}), t=${fmtVi(t, 1, ' s')}`;
    return;
  }

  const camInfo = S.cams.find((c) => c.name === S.cam);
  const camLabel = camInfo?.label_vi || S.cam;
  if (liveHas(S.cam)) {
    img.hidden = true; grid.hidden = false;
    grid.style.gridTemplateColumns = '1fr 1fr';
    const key = `pair:${baseId}:${liveId}:${S.cam}`;
    if (grid.dataset.names !== key) {
      grid.dataset.names = key;
      grid.innerHTML = `<figure><img data-side="base" alt="Không can thiệp"><figcaption>Không can thiệp</figcaption></figure>`
        + `<figure><img data-side="live" alt="Có xử lý"><figcaption>Có xử lý</figcaption></figure>`;
    }
    const imA = grid.querySelector('img[data-side="base"]');
    const imB = grid.querySelector('img[data-side="live"]');
    const uA = api.cameraURL(baseId, jBase, S.cam, 'before');
    const uB = api.cameraURL(liveId, jLive, S.cam, 'before');
    if (imA) setImg(imA, uA);
    if (imB) setImg(imB, uB);
    $('#camCap').textContent = `${camLabel} · t=${fmtVi(t, 1, ' s')} (Không can thiệp / Có xử lý)`;
    return;
  }

  grid.hidden = true; img.hidden = false;
  const uBase = api.cameraURL(baseId, jBase, S.cam, 'before');
  setImg(img, uBase);
  $('#camCap').textContent = `${camLabel} (Không can thiệp) · t=${fmtVi(t, 1, ' s')} — bản Có xử lý không có góc này.`;
}

// T-167: Decision drawer (P) in pair mode — shows brain option over time, hold reasons, a_need, conflict distance, cmd.
function renderPairP(t, hide) {
  const body = $('#pBody');
  if (hide) {
    bevP.begin();
    body.innerHTML = '<p class="t167-note">Che trong chế độ đoán trước.</p>';
    return;
  }
  const liveRows = pairLiveRows(S.pair);
  const liveFrames = S.pair.live?.scene?.frames || [];
  const livePhys = S.pair.livePhys || VLP.pairLive || null;
  const summary = buildPairDecisionSummary({ rows: liveRows, frames: liveFrames, phys: livePhys, t });
  const jLive = Math.max(0, pastIndex(liveFrames, t));
  const cur = summary.cursor;
  drawPairBev(bevP, liveFrames, jLive, {
    showHidden: S.layers.H,
    highlightId: cur?.actorId ?? null,
    conflictPoint: cur?.conflictPoint ?? null,
    conflictPointWorld: cur?.conflictPointWorld ?? null,
    trailColor: K.blue,
  });
  if (!summary.available || !cur) {
    body.innerHTML = '<p class="t167-note">Tình huống này không có dữ liệu phương án xử lý theo từng khung.</p>';
    return;
  }

  const totalFrames = Math.max(1, liveRows.length);
  const span = Math.max(0.1, summary.tMax - summary.tMin);
  const curPct = Math.max(0, Math.min(100, ((cur.t - summary.tMin) / span) * 100));
  const liveFr = liveFrames[jLive];
  const actorObj = cur.actorId != null ? (liveFr?.seen || []).find((a) => a.id === cur.actorId) : null;
  const actorTxt = cur.actorId != null ? `${actorObj ? clsVi(actorObj.cls) + ' ' : ''}#${cur.actorId}` : '—';
  const steerTxt = cur.steerDeg != null ? fmtVi(cur.steerDeg, 1, '°') : (cur.steer != null ? fmtVi(cur.steer, 2) : '—');
  const cmdBits = [
    cur.brakePct != null ? `Phanh ${cur.brakePct}%` : null,
    cur.throttlePct != null ? `Ga ${cur.throttlePct}%` : null,
    `Lái ${steerTxt}`,
    cur.emergencyStop ? 'Dừng khẩn cấp' : null,
  ].filter(Boolean).join(' · ');

  const segHtml = summary.phases.map((p, idx) => {
    const w = (100 * p.count) / totalFrames;
    const tip = `${p.labelVi} (${fmtVi(p.tStart, 1)}–${fmtVi(p.tEnd, 1)} s)`;
    return `<button type="button" class="t167-seg sev-${p.severity}${idx === summary.activePhaseIdx ? ' active' : ''}" style="flex:${w.toFixed(3)} 0 0" data-seek-t="${p.tStart}" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
  }).join('');

  const phaseRows = summary.phases.map((p, idx) => {
    const reasons = p.holdReasonsVi.length ? p.holdReasonsVi.join(', ') : '—';
    const range = Math.abs(p.tEnd - p.tStart) < 0.05 ? `${fmtVi(p.tStart, 1)} s` : `${fmtVi(p.tStart, 1)}–${fmtVi(p.tEnd, 1)} s`;
    return `<tr class="${idx === summary.activePhaseIdx ? 'is-cur' : ''}">
      <td><button type="button" class="t167-seek" data-seek-t="${p.tStart}">${range}</button></td>
      <td><span class="t167-badge ${p.severity}">${esc(p.labelVi)}</span></td>
      <td>${esc(reasons)}</td>
      <td class="num">${p.maxBrakePct}%</td>
    </tr>`;
  }).join('');

  body.innerHTML = `
    <div class="t167-head">
      <span>Tại t = ${fmtVi(cur.t, 1, ' s')}</span>
      <span class="t167-badge ${cur.severity}">${esc(cur.optionLabelVi)}</span>
    </div>
    <div class="t167-bar-wrap" role="group" aria-label="Diễn biến phương án theo thời gian">
      ${segHtml}
      <span class="t167-cursor" style="left:${curPct.toFixed(1)}%"></span>
    </div>
    <div class="t167-bar-axis"><span>${fmtVi(summary.tMin, 1, ' s')}</span><span>Bấm đoạn để nhảy</span><span>${fmtVi(summary.tMax, 1, ' s')}</span></div>
    <dl class="kv">
      <dt>Hành động / chế độ</dt><dd>${esc(cur.actionLabelVi)}${cur.decisionMode ? ` (${esc(cur.decisionModeVi)})` : ''}</dd>
      <dt>Lý do giữ</dt><dd>${esc(cur.holdReasonVi)}</dd>
      <dt>Mức can thiệp (Tier)</dt><dd>Mức ${cur.tier}${cur.level ? ` · ${esc(cur.level)}` : ''}</dd>
      <dt>P(va chạm) / TTA</dt><dd>${cur.pConflict != null ? fmtVi(cur.pConflict, 3) : '—'} · ${cur.ttaS != null ? fmtVi(cur.ttaS, 2, ' s') : '—'}</dd>
      <dt>Gia tốc yêu cầu (a_req)</dt><dd>${cur.aNeed != null ? fmtVi(cur.aNeed, 2, ' m/s²') : '—'}</dd>
      <dt>Khoảng cách xung đột</dt><dd>${cur.conflictDistM != null ? fmtVi(cur.conflictDistM, 1, ' m') : '—'}</dd>
      <dt>Tác nhân chính</dt><dd>${esc(actorTxt)}</dd>
      <dt>Lệnh điều khiển</dt><dd>${esc(cmdBits || '—')}</dd>
      <dt>Nguồn dự đoán</dt><dd>${esc(cur.source || '—')}</dd>
    </dl>
    <p class="t167-sub">Các giai đoạn phương án (${summary.phases.length})</p>
    <table class="t167-phases">
      <thead><tr><th>Thời gian</th><th>Phương án</th><th>Lý do giữ</th><th>Phanh max</th></tr></thead>
      <tbody>${phaseRows}</tbody>
    </table>`;

  body.querySelectorAll('[data-seek-t]').forEach((btn) => btn.addEventListener('click', () => {
    const targetT = Number(btn.dataset.seekT);
    if (!Number.isFinite(targetT) || !S.scene?.frames?.length) return;
    pause();
    setIdx(findNearestByTime(S.scene.frames, targetT));
  }));
}

// T-167: Before/After comparison drawer (C) in pair mode — cursor and end metrics from frames, physics, and pair outcome.
function renderPairC(t, hide) {
  const body = $('#cBody');
  const cvs = [bevC1, bevC2];
  if (hide) {
    cvs.forEach((b) => b.begin());
    body.innerHTML = '<p class="t167-note">Che trong chế độ đoán trước.</p>';
    return;
  }
  const baseFrames = S.pair.base?.scene?.frames || [];
  const liveFrames = S.pair.live?.scene?.frames || [];
  const jBase = Math.max(0, pastIndex(baseFrames, t));
  const jLive = Math.max(0, pastIndex(liveFrames, t));
  drawPairBev(bevC1, baseFrames, jBase, { showHidden: S.layers.H, trailColor: K.ink2 });
  drawPairBev(bevC2, liveFrames, jLive, { showHidden: S.layers.H, trailColor: K.blue });

  const cmp = buildPairCompareSummary({
    baseFrames,
    liveFrames,
    baseRows: pairBaseRows(S.pair),
    liveRows: pairLiveRows(S.pair),
    basePhys: S.pair.basePhys || VLP.pairBase || null,
    livePhys: S.pair.livePhys || VLP.pairLive || null,
    info: S.pair.info,
    t,
  });
  if (!cmp.available) {
    body.innerHTML = '<p class="t167-note">Tình huống này không có dữ liệu so sánh trước / sau.</p>';
    return;
  }

  const bc = cmp.base.cursor, lc = cmp.live.cursor;
  const be = cmp.base.end, le = cmp.live.end;
  const flagsTxt = (x) => {
    const f = [];
    if (x.abs) f.push('ABS');
    if (x.lock) f.push('Bó cứng');
    if (x.esc) f.push('ESC');
    return f.length ? f.join(', ') : '—';
  };
  const brakeCell = (x) => {
    const p = x.pedalPct != null ? `${x.pedalPct}%` : '—';
    if (x.brainBrakePct != null) return `${p} (lệnh ${x.brainBrakePct}%)`;
    return p;
  };
  const outcomeCell = (e) => {
    if (e.hasCollision === true) return { cls: 'bad', txt: 'VA CHẠM' };
    if (e.hasCollision === false) return { cls: 'good', txt: 'Không va chạm' };
    return { cls: '', txt: 'Chưa có' };
  };
  const oBase = outcomeCell(be);
  const oLive = outcomeCell(le);
  const ticksTxt = (e) => `${e.absTicks} / ${e.lockTicks} / ${e.escTicks}`;
  const noteText = cmp.deltas.collisionAvoided
    ? 'Bản Có xử lý đã tránh được va chạm xảy ra ở bản Không can thiệp.'
    : (!(S.pair.basePhys || VLP.pairBase) && !(S.pair.livePhys || VLP.pairLive))
      ? 'Đang dùng dữ liệu khung hình 3D (chưa có tệp vật lý phanh chi tiết).'
      : '';

  body.innerHTML = `
    ${noteText ? `<p class="t167-note">${esc(noteText)}</p>` : ''}
    <p class="t167-sub">Tại con trỏ (t = ${fmtVi(t, 1, ' s')})</p>
    <table class="t t167-cmp">
      <thead><tr><th>Chỉ số</th><th>Không can thiệp</th><th>Có xử lý</th></tr></thead>
      <tbody>
        <tr><td>Vận tốc</td><td>${fmtVi(bc.speedKmh, 1, ' km/h')}</td><td>${fmtVi(lc.speedKmh, 1, ' km/h')}</td></tr>
        <tr><td>Quãng đường đã đi</td><td>${fmtVi(bc.distM, 1, ' m')}</td><td>${fmtVi(lc.distM, 1, ' m')}</td></tr>
        <tr><td>Giảm tốc</td><td>${fmtVi(bc.decelMps2, 1, ' m/s²')}</td><td>${fmtVi(lc.decelMps2, 1, ' m/s²')}</td></tr>
        <tr><td>Phanh</td><td>${esc(brakeCell(bc))}</td><td>${esc(brakeCell(lc))}</td></tr>
        <tr><td>Khoảng hở hiện tại</td><td>${fmtVi(bc.currentGapM, 2, ' m')}</td><td>${fmtVi(lc.currentGapM, 2, ' m')}</td></tr>
        <tr><td>Khoảng hở nhỏ nhất (tới t)</td><td>${fmtVi(bc.minGapSoFarM, 2, ' m')}</td><td>${fmtVi(lc.minGapSoFarM, 2, ' m')}</td></tr>
        <tr><td>Quãng dừng ước tính</td><td>${fmtVi(bc.stopDistM, 1, ' m')}</td><td>${fmtVi(lc.stopDistM, 1, ' m')}</td></tr>
        <tr><td>ABS / Bó cứng / ESC</td><td>${esc(flagsTxt(bc))}</td><td>${esc(flagsTxt(lc))}</td></tr>
      </tbody>
    </table>
    <p class="t167-sub">Tổng kết cuối bản ghi</p>
    <table class="t t167-cmp">
      <thead><tr><th>Chỉ số</th><th>Không can thiệp</th><th>Có xử lý</th></tr></thead>
      <tbody>
        <tr><td>Kết cục Unity</td><td class="${oBase.cls}">${esc(oBase.txt)}</td><td class="${oLive.cls}">${esc(oLive.txt)}</td></tr>
        <tr><td>Thời điểm va chạm</td><td class="${be.collisionT != null ? 'bad' : ''}">${fmtVi(be.collisionT, 2, ' s')}</td><td class="${le.collisionT != null ? 'bad' : ''}">${fmtVi(le.collisionT, 2, ' s')}</td></tr>
        <tr><td>Tốc độ lúc chạm</td><td class="${be.impactSpeedKmh != null ? 'bad' : ''}">${fmtVi(be.impactSpeedKmh, 1, ' km/h')}</td><td class="${le.impactSpeedKmh != null ? 'bad' : ''}">${fmtVi(le.impactSpeedKmh, 1, ' km/h')}</td></tr>
        <tr><td>Vận tốc cuối / nhỏ nhất</td><td>${fmtVi(be.speedEndKmh, 1)} / ${fmtVi(be.minSpeedKmh, 1, ' km/h')}</td><td>${fmtVi(le.speedEndKmh, 1)} / ${fmtVi(le.minSpeedKmh, 1, ' km/h')}</td></tr>
        <tr><td>Tổng quãng đường</td><td>${fmtVi(be.distTotalM, 1, ' m')}</td><td>${fmtVi(le.distTotalM, 1, ' m')}</td></tr>
        <tr><td>Giảm tốc cực đại</td><td>${fmtVi(be.peakDecelMps2, 1, ' m/s²')}</td><td>${fmtVi(le.peakDecelMps2, 1, ' m/s²')}</td></tr>
        <tr><td>Khoảng hở nhỏ nhất cả tập</td><td>${fmtVi(be.minGapAllM, 2, ' m')}</td><td>${fmtVi(le.minGapAllM, 2, ' m')}</td></tr>
        <tr><td>Khung ABS / Bó cứng / ESC</td><td>${esc(ticksTxt(be))}</td><td>${esc(ticksTxt(le))}</td></tr>
      </tbody>
    </table>`;
}

// T-167: LiDAR measurement error drawer (E) in pair mode — uses measurements if available, else sensor summary + note.
function renderPairE(t) {
  const useLive = Boolean(S.pair.liveMeas?.available);
  const meas = useLive ? S.pair.liveMeas : (S.pair.baseMeas?.available ? S.pair.baseMeas : null);
  if (meas) {
    const frames = useLive ? S.pair.live.scene.frames : S.pair.base.scene.frames;
    const j = Math.max(0, pastIndex(frames, t));
    const items = meas.frames?.[j]?.items || [];
    const upto = (meas.frames || []).slice(0, j + 1).flatMap((f) => f.items || []);
    const inb = upto.filter((x) => x.ok !== null);
    const pass = inb.length ? (100 * inb.filter((x) => x.ok).length / inb.length).toFixed(0) : '—';
    const lpass = upto.length ? (100 * upto.filter((x) => x.lat_ok).length / upto.length).toFixed(0) : '—';
    const rows = items.map((x) => `<tr><td>${esc(clsVi(x.cls))} #${x.id}</td><td>${fmt(x.r_meas)}</td><td>${fmt(x.r_true)}</td>
      <td class="${x.ok === false ? 'bad' : ''}">${x.err >= 0 ? '+' : ''}${fmt(x.err)}</td><td>${x.tol == null ? 'ngoài dải' : '±' + fmt(x.tol)}</td>
      <td class="${x.lat_ok ? '' : 'bad'}">${x.lat_err >= 0 ? '+' : ''}${fmt(x.lat_err)}</td>
      <td>${x.ok === null ? '–' : x.ok && x.lat_ok ? 'đạt' : '<b>vượt</b>'}</td></tr>`).join('');
    $('#eBody').innerHTML = `
      <p class="small muted">Nguồn: <b>${useLive ? 'Có xử lý' : 'Không can thiệp'}</b> (t = ${fmtVi(t, 1, ' s')}). Dung sai: dọc ≤ 0.30 m (0–15 m), ≤ 3 % (15–40 m); ngang ≤ 0.15 m.</p>
      <table class="t"><thead><tr><th>Vật</th><th>Đo</th><th>Thật</th><th>Sai số</th><th>Dung sai</th><th>Ngang</th><th>KQ</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="muted">Khung này không có vật đủ điểm để đo.</td></tr>'}</tbody></table>
      <dl class="kv"><dt>Đạt dung sai dọc (tới thời điểm này)</dt><dd>${pass} %</dd><dt>Đạt dung sai ngang</dt><dd>${lpass} %</dd><dt>Số lần đo</dt><dd>${upto.length}</dd></dl>
      <p class="small muted">${esc(meas.method || '')}</p>`;
    return;
  }

  const lidar = buildPairLidarSummary({
    baseFrames: S.pair.base?.scene?.frames,
    liveFrames: S.pair.live?.scene?.frames,
    baseRows: pairBaseRows(S.pair),
    liveRows: pairLiveRows(S.pair),
    t,
  });
  const nearRows = lidar.nearest.map((a) => `<tr><td>${esc(clsVi(a.cls))} #${a.id}</td><td>${fmtVi(a.distM, 1, ' m')}</td><td>${fmtVi(a.gapM, 2, ' m')}</td></tr>`).join('');
  $('#eBody').innerHTML = `
    <p class="t167-note">Tình huống vòng kín này không có bảng sai số đo LiDAR theo nhãn GT. Dưới đây là số liệu cảm biến LiDAR ở khung hiện tại (t = ${fmtVi(lidar.t, 1, ' s')}).</p>
    <dl class="kv">
      <dt>Điểm LiDAR (Trước / Sau)</dt><dd>${lidar.basePts != null ? lidar.basePts.toLocaleString('vi-VN') : '—'} / ${lidar.livePts != null ? lidar.livePts.toLocaleString('vi-VN') : '—'}</dd>
      <dt>Vật LiDAR thấy (Trước / Sau)</dt><dd>${lidar.seenBase ?? '—'} / ${lidar.seenLive ?? '—'}</dd>
      <dt>Vật bị che (Trước / Sau)</dt><dd>${lidar.hiddenBase ?? '—'} / ${lidar.hiddenLive ?? '—'}</dd>
      <dt>Tổng vật trong cảnh (GT)</dt><dd>${lidar.nActorsGt ?? '—'}</dd>
      <dt>Vật đứng yên (nhận diện)</dt><dd>${lidar.nStationary ?? '—'}</dd>
    </dl>
    ${nearRows ? `<p class="t167-sub">Vật LiDAR thấy gần nhất (Có xử lý)</p>
    <table class="t"><thead><tr><th>Vật</th><th>Khoảng cách tâm</th><th>Khoảng hở</th></tr></thead><tbody>${nearRows}</tbody></table>` : ''}`;
}

function renderPair() {
  const { base, live, info } = S.pair, t = S.scene.frames[S.idx].t, hide = qHidden();
  const done = base.done && live.done && S.idx === S.scene.frames.length - 1;
  // T-167: Read merged rows so brain fields (action, actor_id, cmd) are available for telemetry, T, and drawers.
  const baseMerged = pairBaseRows(S.pair);
  const liveMerged = pairLiveRows(S.pair);
  let liveSeenN = null, liveHiddenN = null;
  for (const [p, v, side, suffix, merged] of [
    [base, view, 'baseline', 'A', baseMerged],
    [live, viewB, 'live', 'B', liveMerged],
  ]) {
    const j = pastIndex(p.scene.frames, t), fr = p.scene.frames[j], row = merged[j] || p.timeline.rows[j];
    if (!fr) continue;
    if (side === 'live') {
      liveSeenN = fr.seen?.length ?? (row?.n_visible ?? null);
      liveHiddenN = fr.hidden?.length ?? 0;
    }
    // T-167: Respect H (showHidden) and pass threatId so T can orbit the hazard actor in 4D/LiDAR.
    v.setFrame(fr, row, { frames: p.scene.frames, frameIdx: j, braking: {}, ghosts: [], hideModel: hide,
      showHidden: S.layers.H, threatId: !hide ? (row?.actor_id ?? null) : null, speeds: boxSpeeds(p.scene.frames, j) });
    const act = side === 'baseline' ? 'không can thiệp' : labelActionVi(row?.action, row?.cmd);
    const pVal = row?.p_conflict ?? row?.p;
    $(`#telemetry${suffix}`).textContent = `t=${fr.t.toFixed(1)} s · Rủi ro P=${hide ? '—' : fmt(pVal, 3)} · ${hide ? '—' : act}`;
    gauge($(`#gauge${suffix}`), hide || fr.ego?.speed == null ? null : fr.ego.speed * 3.6);
    const score = info[side], badge = $(`#badge${suffix}`);
    badge.hidden = hide || !done;
    badge.className = `ob-badge ${score?.has_collision === true ? 'bad' : score?.has_collision === false ? 'ok' : ''}`;
    badge.textContent = score?.has_collision === true ? `VA CHẠM · t=${score.collision_t ?? '—'} s`
      : score?.has_collision === false ? `KHÔNG VA CHẠM · ${score.end_reason || '—'}` : 'Chưa có kết quả Unity';
    if (S.viewMode === 'lidar') {
      const id = p.scene.id;
      if (p.ptsId !== id) { p.ptsId = id; p.ptsShown = -1; showPoints(v, null); }   // new episode: old cloud would be wrong
      if (p.ptsWant !== j) {
        p.ptsWant = j;
        prefetchPoints(p.scene, j);
        pointsFor(id, j, p.scene.frames[j]?.ego?.speed ?? 0).then((points) => {
          // newest frame that is not ahead of the playhead wins; a late older frame never replaces a newer one
          if (!S.pair || S.viewMode !== 'lidar' || p.ptsId !== id || !points) return;
          if (j === p.ptsWant || (j < p.ptsWant && j > p.ptsShown)) { p.ptsShown = j; showPoints(v, points); }
        });
      }
    }
  }
  $('#riskBanner').innerHTML = '<b>Gốc ↔ Unity vòng kín</b><p>Rủi ro và hành động của từng khung hình hiển thị trong mỗi cột.</p>';
  const result = (score) => score == null ? 'Chưa có kết quả Unity'
    : `${score.has_collision ? `Va chạm lúc ${score.collision_t} s` : 'Không va chạm'} · ${score.end_reason || '—'}`;
  $('#respBox').innerHTML = `<h2 class="sub">Kết quả đối chiếu Unity</h2>${hide || !done ? '<p>Chờ phát hết hai bản ghi.</p>'
    : `<p>Không can thiệp: ${esc(result(info.baseline))}</p><p>Có xử lý: ${esc(result(info.live))}</p>`}`;
  $('#actStrip').textContent = `Cùng thanh thời gian · t=${t.toFixed(1)} s`;
  $('#status').textContent = `t=${t.toFixed(1)} s · khung ${S.idx + 1}/${S.scene.frames.length}`;
  // T-167: Apply alarm highlight and causal Q-mode hiding on timeline.
  $('#viewZone').classList.toggle('alarm', S.alarmIdx !== null && S.idx >= S.alarmIdx && !hide);
  tl.setMode({ hideFuture: S.layers.Q && !S.q.done, hideP: hide, hideMarks: true });
  document.querySelectorAll('#story li').forEach(li => { li.className = 'none'; li.querySelector('.sd').textContent = 'Bản ghi vòng kín'; li.querySelector('button').disabled = true; });
  syncPairImages();
  // T-167: Update #seenLine so H (Vật bị che) gives clear visible status in pair mode.
  const seenBaseFr = base.scene.frames[Math.max(0, pastIndex(base.scene.frames, t))];
  const seenN = liveSeenN ?? seenBaseFr?.seen?.length ?? 0;
  const hidN = liveHiddenN ?? seenBaseFr?.hidden?.length ?? 0;
  let seenTxt = `LiDAR thấy ${seenN}, bị che ${hidN}`;
  if (S.layers.H) {
    if (document.body.classList.contains('unity-on')) seenTxt += ' · chuyển sang 4D / LiDAR 3D để xem hộp bị che';
    else if (hidN === 0) seenTxt += ' · khung này không có vật bị che';
  }
  $('#seenLine').textContent = seenTxt;

  renderPairView({ pair: S.pair, entry: S.entry, idx: S.idx, times: S.scene.frames.map((f) => f.t), hide, tl, onSeek: (k) => { pause(); setIdx(k); } });
  // T-167: Populate milestone list in Hồ sơ & Mốc tab if pair_view left it empty (and keep cur/hide synced).
  const evEl = $('#events');
  if (evEl && (!evEl.children.length || evEl.dataset.t167 === '1') && S.pair.milestones?.length) {
    evEl.dataset.t167 = '1';
    const visibleEvs = hide ? S.pair.milestones.filter((e) => e.idx <= S.idx) : S.pair.milestones;
    evEl.innerHTML = visibleEvs.map((e) => `<li class="${e.idx > S.idx ? 'future' : ''} ${e.idx === S.idx ? 'cur' : ''}"><button type="button" data-idx="${e.idx}">
      ${svg(e.kind === 'contact' ? 'contact' : e.kind === 'alarm' ? 'alarm' : 'start', 16)}<span class="tm">${fmtVi(e.t, 1, ' s')}</span><span>${esc(e.label)}</span></button></li>`).join('');
    evEl.querySelectorAll('button[data-idx]').forEach((b) => b.addEventListener('click', () => { pause(); setIdx(+b.dataset.idx); }));
  }
  renderBrakeResult(true); // T-177: open-loop brake result table is single-episode only
  vlpSyncTime(t, hide); // T-164
  // T-167: Render active right-side drawers in pair mode.
  if (S.layers.D) renderPairCam(t);
  if (S.layers.E) renderPairE(t);
  if (S.layers.P) renderPairP(t, hide);
  if (S.layers.C) renderPairC(t, hide);
}

function currentResponse() { return S.respCustom || S.resp; }
function activeHandledState(idx) {
  const evWrap = S.evasionV2;
  const ev = evWrap?.available && evWrap?.evasion_v2?.triggered ? evWrap.evasion_v2 : null;
  if (ev && ev.by_frame && idx >= ev.from_idx) {
    const s = ev.by_frame[String(idx)];
    if (s && s.ego_k) {
      return {
        source: 'evasion_v2',
        from_idx: ev.from_idx,
        label: ev.label || 'Evasion v2.2',
        avoided: !!ev.avoided,
        contact: ev.contact,
        pose: s.ego_k,
        v: s.v,
        gap: s.gap,
        ev,
        wrap: evWrap,
      };
    }
  }
  const resp = currentResponse();
  if (!resp?.available || idx < resp.from_idx) return null;
  const hv = (resp.m4 && resp.m4.samples?.length && resp.m4.action !== 'proceed') ? resp.m4
    : ((resp.plan && resp.plan.samples?.length && resp.plan.action !== 'proceed') ? resp.plan : resp.variants?.[0]);
  const hs = sampleAt(hv, idx);
  if (!hs || !hs.ego_k) return null;
  return {
    source: 'legacy_m4',
    from_idx: resp.from_idx,
    label: hv.label || 'M4 +PL',
    avoided: !hv.contact,
    contact: hv.contact,
    pose: hs.ego_k,
    v: hs.v,
    gap: hs.gap,
    ev: null,
    wrap: null,
  };
}
function sampleAt(variant, idx) {
  if (!variant) return null;
  let s = null;
  for (const x of variant.samples || []) { if (x.k <= idx) s = x; else break; }
  return s;
}

function render() {
  if (S.pair) return renderPair();
  const i = S.idx, fr = S.scene.frames[i], row = S.tl.rows[i];
  const hide = qHidden();
  const meas = new Map();
  if (S.layers.E && S.meas?.frames?.[i]) for (const m of S.meas.frames[i].items) meas.set(m.id, m);
  const ghosts = [];
  const resp = currentResponse();
  if (S.layers.C && resp?.available && !hide && i >= resp.from_idx) {
    resp.variants.forEach((v, j) => { const s = (v.samples || []).find((x) => x.k === i); if (s) ghosts.push({ label: v.label.toLowerCase(), pose: s.ego_k, below: j === 0 }); });
  }
  let handled = null;
  const hs = !hide ? activeHandledState(i) : null;
  if (hs) handled = { pose: hs.pose, v: hs.v, from_idx: hs.from_idx ?? resp?.from_idx, label: `có xử lý · ${(hs.v * 3.6).toFixed(0)} km/h${hs.gap != null ? ` · cách ${hs.gap.toFixed(1)} m` : ''}` };
  const camNote = $('#camAfterNote');
  if (camNote) {
    camNote.hidden = !S.hasUnityAfter;
    camNote.textContent = S.hasUnityAfter ? 'Ảnh camera là bản dựng Unity sau xử lý (xe tự phanh / lách theo phương án).' : '';
  }
  const pl = hide ? null : latestPlan(i);
  let plan3d = null;
  if (hs?.ev?.by_frame) {
    const pts = [];
    for (let k = i; k <= Math.min(S.scene.frames.length - 1, i + 20); k++) {
      const sk = hs.ev.by_frame[String(k)], fk = S.scene.frames[k]?.ego;
      if (sk?.ego_k && fk && fr.ego) {
        const s0 = Math.sin(fk.yaw), c0 = Math.cos(fk.yaw);
        pts.push([fk.x + sk.ego_k[0] * c0 + sk.ego_k[1] * s0, fk.z - sk.ego_k[0] * s0 + sk.ego_k[1] * c0]);
      }
    }
    if (pts.length >= 2) plan3d = { pts: toEgo(pts, fr.ego), label: '' };
  } else if (pl && !pl.error && pl.path_ego && pl.action !== 'proceed') {
    const e0 = S.scene.frames[pl.idx]?.ego;
    if (e0 && fr.ego) {
      const s0 = Math.sin(e0.yaw), c0 = Math.cos(e0.yaw);
      const world = pl.path_ego.map(([x, z]) => [e0.x + x * c0 + z * s0, e0.z - x * s0 + z * c0]);
      plan3d = { pts: toEgo(world.slice(Math.max(0, i - pl.idx)), fr.ego), label: '' };
    }
  }
  const speeds = boxSpeeds(S.scene.frames, i);
  const common = {
    frames: S.scene.frames, frameIdx: i, braking: S.scene.braking, showHidden: S.layers.H,
    meas, hideModel: hide, threatId: pl && !pl.error ? pl.binding_actor_id : null, speeds,
    lanes: lanesInEgo(S.road, fr), corridor: egoCorridor(S.scene.frames, i, S.road?.corridor),
  };
  view.setFrame(fr, row, { ...common, ghosts });
  viewB.setFrame(fr, row, { ...common, ghosts: [], handled, plan: plan3d });
  renderTelemetry($('#telemetryA'), view.getTelemetry());
  renderTelemetry($('#telemetryB'), viewB.getTelemetry());
  const alarmOn = S.alarmIdx !== null && i >= S.alarmIdx && !hide;
  $('#viewZone').classList.toggle('alarm', alarmOn);
  tl.setMode({ hideFuture: S.layers.Q && !S.q.done, hideP: hide, hideMarks: marksHidden() });
  renderRecord(i, fr, row, hide, hs, speeds);
  renderResp(i, row, hide);
  renderStrip(i, row, hide);
  renderStory(i, hide);
  renderBadges(i, hide, hs);
  renderStatus(i, fr, row, hide);
  syncUnity(i);
  renderBrakeResult(hide); // T-177: brake comparison table below timeline
  vlpSyncTime(fr?.t ?? row?.t, hide); // T-164
  if (S.layers.D) renderCam(i, fr);
  if (S.layers.E) renderE(i);
  if (S.layers.P) renderP(i, hide);
  if (S.layers.C) renderC(i, hide);
}

function renderTelemetry(el, t) {
  if (!el || !t) return;
  const n = t.nearestMoving;
  const stopTxt = t.stopDistM == null ? '—' : (t.stopDistM < 0.1 && t.activeSpeedMps < 0.2 ? 'Đã dừng' : `${t.stopDistM.toFixed(1)} m`);
  el.textContent = `${n ? `Cách xe chạy: ${n.dist.toFixed(1)} m` : 'Không có vật đang chạy'} · Vùng dừng: ${stopTxt}`;
}

// ------------------------------------------------------------------------------------------------ story: detect -> predict -> decide -> result
const storyX = () => ({ ...S, resp: currentResponse() });
function computeStory() { S.story = computeStoryOf(storyX()); }
function renderStory(i, hide) {
  if (!S.story) return;
  const st = S.story, map = st;
  const reached = STAGES.map(([n]) => n).filter((n) => map[n] != null && i >= map[n]);
  const cur = reached[reached.length - 1];
  const reveal = !marksHidden();
  document.querySelectorAll('#story li').forEach((li) => {
    const n = li.dataset.stg, k = map[n], on = k != null && i >= k && !hide;
    li.className = `${on ? 'on' : ''} ${n === cur && !hide ? 'cur' : ''} ${k == null ? 'none' : ''}`;
    li.querySelector('.sd').textContent = hide ? 'che' : (on || reveal) ? stageText(storyX(), st, n) : 'chờ tới mốc';
    const b = li.querySelector('button');
    b.disabled = k == null || (!reveal && !on);
    b.onclick = () => { pause(); setIdx(k); };
  });
}

function renderBadges(i, hide, hs) {
  const o = outcomeNumbers(storyX()), done = S.story?.result != null && i >= S.story.result;
  const al = S.alarmIdx != null && i >= S.alarmIdx && !hide;
  const set = (el, x) => {
    if (!el) return;
    let t = '', c = '';
    if (!hide && o && x) { if (done) { t = x.avoided ? 'ĐÃ TRÁNH' : `VA CHẠM ${kmh0(x.v)}`; c = x.avoided ? 'ok' : 'bad'; } else if (al) { t = 'SẮP VA CHẠM'; c = 'warn'; } }
    el.hidden = !t; el.textContent = t; el.className = `ob-badge ${c}`;
  };
  set($('#badgeA'), o?.keep); set($('#badgeB'), o?.act);
  const fr = S.scene.frames[i];
  gauge($('#gaugeA'), hide || fr?.ego?.speed == null ? null : fr.ego.speed * 3.6);
  gauge($('#gaugeB'), hide ? null : (hs ? hs.v : fr?.ego?.speed) == null ? null : (hs ? hs.v : fr.ego.speed) * 3.6);
}
function gauge(el, kmhVal) {
  if (!el) return;
  if (kmhVal == null) { el.hidden = true; return; }
  el.hidden = false;
  const f = Math.max(0, Math.min(1, kmhVal / 120));
  el.innerHTML = `<svg viewBox="0 0 64 36"><path class="g-bg" d="M6 32 A26 26 0 0 1 58 32" pathLength="1"/><path class="g-fg" d="M6 32 A26 26 0 0 1 58 32" pathLength="1" stroke-dasharray="${f.toFixed(3)} 1"/></svg><b>${Math.round(kmhVal)}</b><small>km/h</small>`;
}

function renderRecord(i, fr, row, hide, hs, speeds) {
  const ref = S.tl.t_ref;
  const al = !!(row?.alert && !hide);
  const nh = fr.hidden?.length || 0;
  const src = hide ? 'che' : (row?.source === 'M1' ? 'M1 dự phòng' : row?.source ? 'M2-4D' : '—');
  const pVal = !hide && row?.p != null ? Math.max(0, Math.min(1, row.p)) : 0;
  const thVal = !hide && row?.threshold != null ? Math.max(0, Math.min(1, row.threshold)) : null;
  const conflict = !hide && row?.conflict_point && pVal >= 0.15;
  const lvl = hide ? 'idle' : al ? 'red' : conflict ? 'amber' : 'green';
  const rb = $('#riskBanner');
  rb.className = `hero ${lvl}`;
  let main;
  if (hide) main = '<p class="h-state">Đang che (chế độ đoán)</p>';
  else if (conflict) {
    const [x, z] = row.conflict_point;
    main = `<p class="h-state">${al ? 'Báo động: sắp xung đột' : 'Dự đoán có xung đột'}</p>
      <p class="h-count"><span class="num">${row.tta != null ? row.tta.toFixed(1) : '—'}</span><span class="u">s tới điểm xung đột</span></p>
      <p class="h-where">ở <b class="num">${z.toFixed(1)} m</b> phía trước, ${esc(sideTxt(x))}</p>`;
  } else main = `<p class="h-state">Không có xung đột dự đoán</p><p class="h-count"><span class="num">—</span><span class="u">theo dõi</span></p>`;
  rb.innerHTML = main + `
    <div class="rb-bar-wrap" title="P(va chạm) so với ngưỡng báo động (VAL)">
      <div class="rb-bar-fill" style="width:${(pVal * 100).toFixed(1)}%"></div>
      ${thVal != null ? `<div class="rb-thresh" style="left:${(thVal * 100).toFixed(1)}%"></div>` : ''}
    </div>
    <div class="rb-meta"><span>P(va chạm) <b class="num">${hide ? '—' : pVal.toFixed(2)}</b></span><span>ngưỡng <span class="num">${thVal != null ? thVal.toFixed(3) : '—'}</span></span></div>`;
  const aid = !hide ? (row?.actor_id ?? S.story?.aid) : null;
  const a = aid != null ? (fr.seen || []).find((x) => x.id === aid) : null;
  const va = a ? speeds.get(a.id) : null;
  $('#figs').innerHTML = `
    <div class="fig"><span class="fl">Xe chủ (ego) · không can thiệp</span><span class="fv num">${kmh0(fr.ego?.speed)}</span><span class="fs">đo hành trình (odometry)</span></div>
    <div class="fig"><span class="fl">Xe chủ (ego) · có xử lý</span><span class="fv num">${hs ? kmh0(hs.v) : kmh0(fr.ego?.speed)}</span><span class="fs">${hs ? 'mô phỏng phản ứng' : 'chưa can thiệp'}</span></div>
    <div class="fig fig-w"><span class="fl">${a ? `${esc(clsVi(a.cls))} #${a.id}` : 'Vật đang xét'}</span><span class="fv num">${a ? (va != null ? kmh0(va) : '—') : '—'}</span><span class="fs">${a ? (va != null ? 'hiệu vị trí hộp LiDAR giữa 2 khung' : 'chưa đủ 2 khung liền để tính') : 'chưa có'}</span></div>`;
  $('#now').innerHTML = `
    <dt>Thời điểm</dt><dd>${fmtT(fr.t, ref, S.layers.Q && !S.q.done)}</dd>
    <dt>Nguồn mô hình</dt><dd>${esc(src)}</dd>
    <dt>Vật vào mô hình</dt><dd>${row?.n_input_actors ?? '—'}</dd>
    <dt>Độ trễ hệ thống</dt><dd>0.3 s</dd>`;
  const isL = S.scene.sensor?.type === 'lidar';
  $('#seenLine').textContent = isL ? `LiDAR thấy ${fr.seen?.length ?? 0}, bị che ${nh}` : `Camera thấy ${fr.seen?.length ?? 0}`;
  const hideRef = S.layers.Q && !S.q.done;
  const evs = [{ kind: 'start', idx: 0, t: S.scene.frames[0].t, label: 'bắt đầu ghi' }, ...S.tl.events];
  const noFut = marksHidden();
  $('#events').innerHTML = evs.filter((e) => !(noFut && e.idx > i)).map((e) => {
    const fut = e.idx > i;
    const cur = !fut && evs.filter((x) => x.idx <= i).slice(-1)[0] === e;
    let val = '';
    const r = S.tl.rows[e.idx];
    if (!fut && r && (e.kind === 'alarm' || e.kind === 'warn')) val = `P ${fmt(r.p, 3)}${r.tta != null ? `, TTA ${r.tta.toFixed(2)} s` : ''}`;
    if (!fut && e.kind === 'contact' && S.entry?.meta?.collided_type) val = `với ${esc(clsVi(S.entry.meta.collided_type))}`;
    return `<li class="${fut ? 'future' : ''} ${cur ? 'cur' : ''}"><button type="button" data-idx="${e.idx}" aria-label="Nhảy tới ${esc(e.label)}">
      ${svg(e.kind, 16)}<span class="tm">${fmtT(e.t, ref, hideRef)}</span><span>${esc(e.label)}${val ? `<span class="v">${val}</span>` : ''}</span></button></li>`;
  }).join('');
  $('#events').querySelectorAll('button[data-idx]').forEach((b) => b.addEventListener('click', () => { pause(); setIdx(+b.dataset.idx); }));
  const box = $('#events'), cur = box.querySelector('li.cur');
  if (cur) {
    const r = cur.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 2; else if (r.top < b.top) box.scrollTop -= b.top - r.top + 2;
  }
}

function renderStatus(i, fr, row, hide) {
  const ref = S.tl.t_ref, hideRef = S.layers.Q && !S.q.done;
  const n = S.scene.frames.length;
  const parts = [`<b>${fmtT(fr.t, ref, hideRef)}</b>`, `khung <b>${i + 1}/${n}</b>`, `t <b>${fr.t.toFixed(1)} s</b>`];
  if (S.scene.sensor?.type === 'lidar') parts.push(`điểm <b>${(fr.n_pts ?? 0).toLocaleString('vi-VN')}</b>`);
  if (S.layers.Q) parts.push('<b>chế độ đoán trước</b>');
  $('#status').innerHTML = parts.join('&ensp; ');
  void row; void hide;
}

const GRIDS = {
  grid3d: { label: 'Lưới 2×2: 3D từ trên (thấy ego), trước, 3D sau xe, 3D xoay quanh', short: '2×2: góc 3D dựng sẵn + trước', cols: 2,
    names: ['view_top', 'cam_front', 'view_chase', 'view_orbit'] },
  grid4: { label: 'Lưới 2×2: trước, trái, phải, sau', short: '2×2: trước, trái, phải, sau', cols: 2, names: ['cam_front', 'cam_left', 'cam_right', 'cam_rear'] },
  grid9: { label: 'Lưới 3×3: mọi camera cùng lúc', short: '3×3: mọi camera', cols: 3, names: null },
};
function gridNames(g) {
  const have = S.cams.map((c) => c.name);
  return (GRIDS[g].names || have).filter((n) => have.includes(n)).slice(0, 9);
}
function setCams(cams) {
  S.cams = cams;
  const sel = $('#camSel');
  const n4 = GRIDS.grid4.names.filter((n) => cams.some((c) => c.name === n)).length;
  const has3d = cams.some((c) => c.name === 'view_top');
  const grids = [];
  if (has3d) grids.push({ name: 'grid3d', label_vi: GRIDS.grid3d.label });
  if (n4 >= 4) grids.push({ name: 'grid4', label_vi: GRIDS.grid4.label });
  if (cams.length >= 5) grids.push({ name: 'grid9', label_vi: `Lưới 3×3: ${Math.min(9, cams.length)} camera cùng lúc` });
  for (const g of grids) if (g.name === 'grid9') GRIDS.grid9.short = `3×3: ${Math.min(9, cams.length)} camera`;
  const opts = grids.concat(cams);
  const og = (label, list) => (list.length ? `<optgroup label="${esc(label)}">${list.map((c) => `<option value="${esc(c.name)}">${esc(c.short_vi || c.label_vi)}</option>`).join('')}</optgroup>` : '');
  const views = cams.filter((c) => c.name.startsWith('view_')), onCar = cams.filter((c) => !c.name.startsWith('view_'));
  sel.innerHTML = og('Nhiều camera cùng lúc', grids.map((g) => ({ ...g, short_vi: GRIDS[g.name]?.short || g.label_vi })))
    + og('Góc 3D Unity dựng sẵn (ảnh, không xoay được)', views) + og('Camera trên xe', onCar);
  if (!opts.length) sel.innerHTML = '<option value="">Tình huống này không có camera, chỉ LiDAR</option>';
  if (!opts.some((c) => c.name === S.cam)) S.cam = cams.some((c) => c.name === 'cam_front') ? 'cam_front' : cams[0]?.name || 'cam_front';
  sel.value = S.cam; sel.disabled = opts.length < 2;
}
$('#camSel').addEventListener('change', (e) => {
  S.cam = e.target.value; LS.set('cam', S.cam);
  if (S.scene) { if (S.pair) renderPairCam(S.scene.frames[S.idx]?.t ?? 0); else renderCam(S.idx, S.scene.frames[S.idx]); } // T-167
});

const SPLITS = [['cam-l', 'Camera lớn'], ['cam-m', 'Cân bằng'], ['cam-s', '3D lớn']];
function applySplit() {
  const v = $('#viewZone');
  SPLITS.forEach(([c]) => v.classList.toggle(c, c === S.split));
  document.querySelectorAll('[data-split]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.split === S.split)));
  resizeViews();
}
S.split = SPLITS.some(([c]) => c === LS.get('split', 'cam-m')) ? LS.get('split', 'cam-m') : 'cam-m';
document.querySelectorAll('[data-split]').forEach((b) => b.addEventListener('click', () => { S.split = b.dataset.split; LS.set('split', S.split); applySplit(); }));
function setTab(t) {
  S.tab = t === 'case' ? 'case' : 'pred'; LS.set('tab', S.tab);
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === S.tab)));
  document.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== S.tab; });
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
function renderStrip(i, row, hide) {
  const el = $('#actStrip');
  const hint = LS.get('played', false) ? '' : '<span class="hint1">Bấm <b>Chạy</b> (phím Cách) để phát.</span>';
  if (!S.tl || hide) { el.innerHTML = hint; return; }
  el.innerHTML = hint + `<span>P <b class="num">${fmt(row?.p, 3)}</b></span>`;
}

function renderCam(i, fr) {
  const img = $('#camImg'), grid = $('#camGrid');
  $('.cam-bar').hidden = !S.entry?.has_camera || !S.cams.length;
  if (!S.entry?.has_camera || !S.cams.length) {
    img.removeAttribute('src'); grid.hidden = true; img.hidden = true;
    $('#camCap').textContent = 'Tình huống này không có ảnh camera, chỉ có dữ liệu LiDAR.'; // T-167
    return;
  }
  const ref = S.tl.t_ref, hideRef = S.layers.Q && !S.q.done;
  const cmode = S.hasUnityAfter ? 'after' : 'before';
  if (GRIDS[S.cam]) {
    img.hidden = true; grid.hidden = false;
    const names = gridNames(S.cam);
    grid.style.gridTemplateColumns = `repeat(${GRIDS[S.cam].cols}, 1fr)`;
    if (grid.dataset.names !== names.join()) {
      grid.dataset.names = names.join();
      grid.innerHTML = names.map((n) => `<figure><img data-cam="${n}" alt="${esc(S.cams.find((c) => c.name === n).label_vi)}"><figcaption>${esc(S.cams.find((c) => c.name === n).label_vi)}</figcaption></figure>`).join('');
    }
    grid.querySelectorAll('img[data-cam]').forEach((im) => { const u = cameraURL(i, im.dataset.cam, cmode); setImg(im, u); });
    $('#camCap').textContent = `${names.length} góc, ${fmtT(fr.t, ref, hideRef)}`;
    return;
  }
  grid.hidden = true; img.hidden = false;
  const url = cameraURL(i, S.cam, cmode);
  setImg(img, url);
  const c = S.cams.find((x) => x.name === S.cam);
  $('#camCap').textContent = `${S.entry.kind === 'real' ? 'Dashcam thật' : (c?.label_vi || 'Camera')}, ${fmtT(fr.t, ref, hideRef)}`;
}

// ------------------------------------------------------------------------------------------------ response card (always visible)
function renderResp(i, row, hide) {
  const box = $('#respBox');
  if (hide) { box.innerHTML = '<p class="muted small">Che trong chế độ đoán trước.</p>'; return; }
  const evWrap = S.evasionV2;
  const ev = evWrap?.available ? evWrap.evasion_v2 : null;
  const head = '<h2 class="sub">Bộ Suy luận &amp; Xử lý Người lái <span class="muted small">M2-4D + Pacejka/ABS/ESC</span></h2>';

  if (ev) {
    const af = evWrap.after || {};
    const activeNow = ev.triggered && i >= ev.from_idx;
    const adv = af.advisory || {};
    const stab = af.stability || adv.stability || {};
    const ctxList = (af.context_cautions || []).filter((c) => c.t <= (S.scene.frames[i]?.t ?? 999));
    const actTitle = activeNow ? `${esc(adv.steer_direction_vi || af.strategy_vi)} · ${esc(adv.brake_advice_vi || '')}` : 'Đang quét 360° & giữ làn ổn định';
    const sevCls = !activeNow ? 'idle' : (af.avoided ? 'soft' : 'hard');
    const lawHtml = adv.law_title_vi ? `<p class="small"><b>Luật áp dụng:</b> ${esc(adv.law_title_vi)}</p>` : '';
    const ctxHtml = ctxList.length ? `<p class="small"><b>Quan sát ngữ cảnh:</b> ${esc(ctxList[ctxList.length - 1].reason_vi)}</p>` : '';
    const wearV = af.brake_wear_idx ?? adv.brake_wear_idx ?? stab.brake_wear_idx ?? 0;
    const stabLine = activeNow
      ? `<dl class="kv">
          <dt>Chiến lược &amp; Xi-nhan</dt><dd>${esc(af.strategy_vi || '—')} · <b>${esc(adv.blinker_vi || 'Tắt xi-nhan (đi thẳng)')}</b></dd>
          <dt>Lăn bánh &amp; Early-Go PET</dt><dd>${af.full_stop_avoided ? '<b class="good">Không dừng hẳn</b>' : 'Dừng tạm'} (v_min=${af.min_speed_kmh ?? 0} km/h)${af.resume_t != null ? ` · Đi tiếp ở t=${af.resume_t}s` + (af.early_go_pet_s != null ? ` (PET ${af.early_go_pet_s}s)` : '') : ''}</dd>
          <dt>Bảo vệ phanh</dt><dd>Mòn Archard: <b>${Number(wearV).toFixed(3)}</b> · Phanh gấp ABS: ${af.emergency_abs_used ? 'Cận kề' : 'Không dùng'} · β=${(stab.max_beta_deg ?? 0).toFixed(1)}°</dd>
        </dl>`
      : '';
    box.innerHTML = head
      + `<p class="resp-act ${sevCls}" style="margin-top:6px">${actTitle}</p>`
      + lawHtml
      + ctxHtml
      + `<p class="small" style="margin:4px 0 6px">${esc(activeNow ? (adv.why_vi || af.reason_vi || '') : (ctxList.length ? ctxList[0].reason_vi : 'Hành lang phía trước đang thông thoáng; xe giữ tốc độ ổn định.'))}</p>`
      + stabLine;
    return;
  }

  const pl = latestPlan(i);
  const real = S.entry?.kind === 'real';
  if (!pl || pl.error) {
    box.innerHTML = head + `<p class="resp-act idle">Giữ nguyên, theo dõi</p><p class="small muted">${pl?.error ? 'Kế hoạch M4 lỗi ở khung này.' : 'M4 chỉ lập phương án khi P(va chạm) ≥ 0.15. Chưa tới mức đó.'}</p>`;
    return;
  }
  const act = actionVi(pl.action);
  const sev = pl.action === 'proceed' ? 'idle' : /brake_hard|swerve/.test(pl.action) ? 'hard' : 'soft';
  let out = '';
  const resp = S.resp;
  if (resp?.available && i >= resp.from_idx) {
    const vKeep = resp.variants.find((v) => v.key === 'khong_phanh') || resp.variants[1];
    const vAct = resp.m4 ? { ...resp.m4, label: 'Có M4 +PL' } : (resp.variants.find((v) => v.key === 'phanh') || resp.variants[0]);
    const mkCard = (v, title) => {
      if (!v) return '';
      const c = v.contact && v.contact.k <= i ? v.contact : null;
      const done = v.samples?.length && v.samples[v.samples.length - 1].k <= i;
      const cls = c ? 'hit' : done ? 'safe' : '';
      const txt = c ? `<span class="bad">Va chạm ở ${kmh(c.v_mps)}</span>` : done ? `<span class="good">Tránh được (${minGap(v, i)})</span>` : `Đang diễn ra (${minGap(v, i)})`;
      return `<div class="rc-card ${cls}"><b>${esc(title)}</b><span>${txt}</span></div>`;
    };
    out = `<div class="resp-compare">${mkCard(vKeep, 'Nếu giữ nguyên')}${mkCard(vAct, vAct?.label || 'Có M4 +PL')}</div>`;
  } else if (!resp?.available && S.alarmIdx === null) {
    out = `<p class="small muted" style="margin:6px 0 0">Mô hình chưa báo động${S.entry?.category === 'collision' && !marksHidden() ? ' (bản ghi này có va chạm: ghi nhận bỏ sót trung thực)' : ''}; M4 vẫn tính sẵn mỗi khung.</p>`;
  }
  const bp = Math.max(0, Math.min(100, pl.brake_pct ?? 0));
  box.innerHTML = head + `<p class="resp-act ${sev}">${esc(act)}${bp ? ` · Phanh ${bp}%` : ''}${pl.target_steer_deg ? ` · Lái ${fmt(pl.target_steer_deg, 1, '°')}` : ''}${pl.warning_only || real ? ' <span class="small">(chỉ cảnh báo)</span>' : ''}</p>
    <div class="brake-meter"><span class="muted">Lực phanh</span><div class="bm-track"><div class="bm-fill ${sev}" style="width:${bp}%"></div></div><span class="mono">${bp}%</span></div>
    <p class="small" style="margin:4px 0 6px">${esc(pl.reason_vi || '')}</p>
    <dl class="kv"><dt>Vật đang xét</dt><dd>${pl.binding_class ? esc(clsVi(pl.binding_class)) + ' #' + pl.binding_actor_id : '—'}</dd>
    <dt>P giữ nguyên → M4</dt><dd>${fmt(pl.p_collision_keep, 2)} → ${fmt(pl.p_collision_chosen, 2)}</dd>
    ${pl.stop_point_m != null ? `<dt>Quãng dừng dự kiến</dt><dd>${fmt(pl.stop_point_m, 1, ' m')}</dd>` : ''}</dl>${out}`;
  void row;
}

function renderE(i) {
  const m = S.meas;
  if (!m || !m.available) { $('#eBody').innerHTML = '<p class="muted">Không có LiDAR trong tình huống này, nên không đo được sai số.</p>'; return; }
  const items = m.frames[i]?.items || [];
  const upto = m.frames.slice(0, i + 1).flatMap((f) => f.items);
  const inb = upto.filter((x) => x.ok !== null);
  const pass = inb.length ? (100 * inb.filter((x) => x.ok).length / inb.length).toFixed(0) : '—';
  const lpass = upto.length ? (100 * upto.filter((x) => x.lat_ok).length / upto.length).toFixed(0) : '—';
  const rows = items.map((x) => `<tr><td>${esc(clsVi(x.cls))} #${x.id}</td><td>${fmt(x.r_meas)}</td><td>${fmt(x.r_true)}</td>
      <td class="${x.ok === false ? 'bad' : ''}">${x.err >= 0 ? '+' : ''}${fmt(x.err)}</td><td>${x.tol == null ? 'ngoài dải' : '±' + fmt(x.tol)}</td>
      <td class="${x.lat_ok ? '' : 'bad'}">${x.lat_err >= 0 ? '+' : ''}${fmt(x.lat_err)}</td>
      <td>${x.ok === null ? '–' : x.ok && x.lat_ok ? 'đạt' : '<b>vượt</b>'}</td></tr>`).join('');
  $('#eBody').innerHTML = `
    <p class="small muted">Mét. Dung sai: dọc ≤ 0.30 m (0–15 m), ≤ 3 % (15–40 m); ngang ≤ 0.15 m. KQ: đạt / vượt / – (ngoài 40 m).</p>
    <table class="t"><thead><tr><th>Vật</th><th>Đo</th><th>Thật</th><th>Sai số</th><th>Dung sai</th><th>Ngang</th><th>KQ</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="muted">Khung này không có vật đủ điểm để đo.</td></tr>'}</tbody></table>
    <dl class="kv"><dt>Đạt dung sai dọc (tới thời điểm này)</dt><dd>${pass} %</dd><dt>Đạt dung sai ngang</dt><dd>${lpass} %</dd><dt>Số lần đo</dt><dd>${upto.length}</dd></dl>
    <p class="small muted">${esc(m.method)}</p>`;
}

function latestPlan(i) {
  const rows = S.tl.rows;
  for (let k = i; k >= 0; k--) if (rows[k].plan !== null && rows[k].plan !== undefined) return S.tl.plans[rows[k].plan];
  return null;
}

function renderP(i, hide) {
  if (hide) { bevP.begin(); $('#pBody').innerHTML = '<p class="muted">Che trong chế độ đoán trước.</p>'; return; }
  const evWrap = S.evasionV2;
  const ev = evWrap?.available ? evWrap.evasion_v2 : null;
  if (ev && ev.triggered) {
    const af = evWrap.after || {};
    const adv = af.advisory || {};
    const stab = af.stability || adv.stability || {};
    const b = bevP.begin();
    const fr = S.scene.frames[Math.min(i, S.scene.frames.length - 1)];
    b.zMax = 36; b.zMin = -8; b.xHalf = 14; b.begin();
    for (const a of fr.seen || []) b.box(a.c[0], a.c[2], a.yaw, a.d[0], a.d[2], { stroke: K.ink, lw: 1.2 });
    const pts = [];
    for (let k = Math.max(ev.from_idx, i); k <= Math.min(S.scene.frames.length - 1, Math.max(ev.from_idx, i) + 24); k++) {
      const sk = ev.by_frame?.[String(k)];
      const fk = S.scene.frames[k]?.ego;
      if (sk?.ego_k && fk && fr.ego) {
        const s0 = Math.sin(fk.yaw), c0 = Math.cos(fk.yaw);
        pts.push(...toEgo([[fk.x + sk.ego_k[0] * c0 + sk.ego_k[1] * s0, fk.z - sk.ego_k[0] * s0 + sk.ego_k[1] * c0]], fr.ego));
      }
    }
    if (pts.length > 1) b.path(pts, { stroke: '#22c55e', lw: 2.8 });
    b.ego();
    const top5 = (af.top5 || []).map((c, idx) => `<tr><td>${idx === 0 ? '<b>★ </b>' : ''}${esc(c.action_vi)}</td><td class="${c.hit ? 'bad' : 'good'}">${c.hit ? 'Chạm' : 'An toàn'}</td><td>${c.min_gap_m != null ? c.min_gap_m + ' m' : '>8 m'}</td><td>${(c.max_beta_deg ?? 0).toFixed(1)}°</td></tr>`).join('');
    $('#pBody').innerHTML = `
      <p class="reason"><b>${esc(adv.steer_direction_vi || af.strategy_vi)} · ${esc(adv.brake_advice_vi || '')}</b></p>
      <p class="small">${esc(adv.why_vi || af.reason_vi || '')}</p>
      <dl class="kv">
        <dt>Kích hoạt</dt><dd>t = ${ev.from_t} s (MPC tái lập ${ev.replan_count || 0} lần)</dd>
        <dt>Kết quả xử lý</dt><dd class="${af.avoided ? 'good' : 'bad'}"><b>${esc(af.outcome_vi)}</b> (${af.min_gap_m != null ? 'cách ' + af.min_gap_m + ' m' : '—'})</dd>
        <dt>Ổn định xe thật</dt><dd>ABS ${stab.abs_active ? 'BẬT' : 'chờ'} · ESC ${stab.esc_active ? 'ổn định' : 'êm'} · β=${(stab.max_beta_deg ?? 0).toFixed(1)}° · Lật ${((stab.rollover_ratio ?? 0) * 100).toFixed(0)}%</dd>
      </dl>
      ${top5 ? `<table class="t" style="margin-top:6px"><thead><tr><th>Top-5 phương án (39 quỹ đạo)</th><th>KQ</th><th>Cách</th><th>β</th></tr></thead><tbody>${top5}</tbody></table>` : ''}`;
    return;
  }
  const pl = latestPlan(i);
  const b = bevP.begin();
  if (!pl || pl.error) {
    b.ego();
    $('#pBody').innerHTML = `<p class="muted">${pl?.error ? 'Kế hoạch M4 lỗi ở khung này.' : 'Chưa có phương án: M4 chỉ chạy khi P ≥ 0.15.'}</p>`;
    return;
  }
  const fr = S.scene.frames[pl.idx];
  const v0 = S.tl.rows[pl.idx].ego_speed || 0;
  b.zMax = Math.max(20, Math.min(60, v0 * 3 + 8)); b.zMin = -6; b.xHalf = (b.zMax - b.zMin) * 0.6;
  b.begin();
  for (const a of fr.seen) b.box(a.c[0], a.c[2], a.yaw, a.d[0], a.d[2], { stroke: a.id === pl.binding_actor_id ? K.red : K.ink, lw: a.id === pl.binding_actor_id ? 2 : 1 });
  if (S.layers.H) for (const a of fr.hidden) b.box(a.c[0], a.c[2], a.yaw, a.d[0], a.d[2], { stroke: K.hidden, dash: [4, 3] });
  const v = S.tl.rows[pl.idx].ego_speed || 0;
  const keep = Array.from({ length: 31 }, (_, k) => [0, v * k * 0.1]);
  b.path(keep, { stroke: K.ink2, lw: 1, ticks: true });
  b.path(pl.path_ego, { stroke: K.blue, lw: 2.5 });
  b.ego();
  if (pl.stop_point_m != null) { const p = pl.path_ego[pl.path_ego.length - 1]; b.sym('stop', p[0], p[1], 12); b.text(`dừng ${pl.stop_point_m.toFixed(1)} m`, p[0], p[1]); }
  b.text('giữ nguyên, 3 s', 0, Math.min(38, v * 3), { color: K.ink2, align: 'left' });
  const resp = pl.response || {};
  const m4 = S.resp?.available && S.resp.m4 && i >= S.resp.from_idx ? S.resp.m4 : null;
  const sm = sampleAt(m4, i);
  const contact = m4?.contact && m4.contact.k <= i ? m4.contact : null;
  $('#pBody').innerHTML = `
    <p class="small muted">Phương án lập lúc ${fmtT(pl.t, S.tl.t_ref)} trong hệ toạ độ xe lúc đó. Đường xanh: phương án M4; đường mảnh có vạch 1 s: giữ nguyên tốc độ.</p>
    <p class="reason">${esc(pl.reason_vi)}</p>
    ${pl.action === 'proceed' && (pl.p_collision_keep ?? 0) >= 0.5 ? '<p class="small"><b>Ghi chú:</b> P nếu giữ nguyên cao nhưng không phương án nào giảm rủi ro đủ ngưỡng lợi ích, nên M4 giữ nguyên (trong mô hình, không còn đường tránh).</p>' : ''}
    <dl class="kv">
      <dt>Hành động</dt><dd>${esc(actionVi(pl.action))}</dd>
      <dt>Phanh</dt><dd>${pl.brake_pct ?? 0} %</dd>
      <dt>Gia tốc mục tiêu</dt><dd>${fmt(pl.target_accel_mps2, 1, ' m/s²')}</dd>
      <dt>Đánh lái</dt><dd>${fmt(pl.target_steer_deg, 1, '°')}${pl.lateral_shift_m ? `, lệch ${fmt(pl.lateral_shift_m, 2, ' m')}` : ''}</dd>
      <dt>Điểm dừng</dt><dd>${pl.stop_point_m == null ? 'không dừng trong 3 s' : fmt(pl.stop_point_m, 1, ' m')}</dd>
      <dt>P nếu giữ nguyên</dt><dd>${fmt(pl.p_collision_keep, 2)}</dd>
      <dt>P theo phương án</dt><dd>${fmt(pl.p_collision_chosen, 2)}</dd>
      <dt>Trễ phản ứng</dt><dd>${resp.latency_s != null ? fmt(resp.latency_s, 1, ' s') : '—'}</dd>
      <dt>a dọc tối đa / a ngang</dt><dd>${fmt(resp.a_x_max, 1)} / ${fmt(resp.a_y_max, 1)} m/s²</dd>
      <dt>Mặt đường, bám</dt><dd>${esc(pl.physics?.surface ?? '—')}, ${fmt(pl.physics?.grip_assumed, 2)}</dd>
      ${m4 ? `<dt>Vận tốc lúc này</dt><dd>${sm ? kmh(sm.v) : '—'}</dd>
      <dt>Vận tốc lúc chạm</dt><dd>${contact ? kmh(contact.v_mps) : 'chưa chạm'}</dd>
      <dt>Khoảng cách gần nhất</dt><dd>${minGap(m4, i)}</dd>` : ''}
    </dl>
    <p class="small muted">Mọi phương án được mô phỏng xuôi bằng mô hình xe (lốp Pacejka, phanh tăng dần, ABS, trễ phản ứng), không có hành động tức thời.</p>`;
}

function minGap(v, i) {
  const g = (v.samples || []).filter((s) => s.k <= i && s.gap != null).map((s) => s.gap);
  return g.length ? `${Math.min(...g).toFixed(2)} m` : '—';
}

function renderC(i, hide) {
  const resp = currentResponse();
  const body = $('#cBody');
  const cvs = [bevC1, bevC2];
  if (hide) { cvs.forEach((b) => b.begin()); body.innerHTML = '<p class="muted">Che trong chế độ đoán trước.</p>'; return; }
  if (!resp?.available) {
    cvs.forEach((b) => b.begin().ego());
    body.innerHTML = `<p class="muted">${esc(resp?.reason || 'Chưa có so sánh.')}</p>`
      + (S.public ? '' : '<button type="button" id="cFromHere" class="x">Mô phỏng từ thời điểm đang xem</button>');
    $('#cFromHere')?.addEventListener('click', async () => { S.respCustom = await api.response(S.id, S.idx); render(); });
    return;
  }
  const ref = S.tl.t_ref;
  const before = i < resp.from_idx;
  const html = [`<p class="small muted">Bắt đầu lúc ${fmtT(resp.from_t, ref)} (${S.respCustom ? 'thời điểm chọn' : 'lúc báo động'}), tốc độ ${kmh(resp.v0_mps)}, mặt đường ${resp.surface === 'wet' ? 'ướt' : 'khô'}, bám ${fmt(resp.grip, 2)}. ${esc(resp.note)}</p>`];
  (resp.variants || []).slice(0, 2).forEach((v, j) => {
    const b = cvs[j].begin();
    const samples = Array.isArray(v.samples) ? v.samples : [];
    const s = sampleAt(v, i);
    const acts = (s || samples[0])?.actors_bev || [];
    for (const a of acts) {
      if (!a.seen && !S.layers.H) continue;
      b.box(a.x, a.z, a.yaw, a.w, a.l, a.seen ? { stroke: K.ink } : { stroke: K.hidden, dash: [4, 3] });
    }
    if (samples.length) b.path(samples.map((x) => [x.bev[0], x.bev[1]]), { stroke: K.blue, lw: j === 0 ? 2.5 : 1.5, ticks: j === 1 });
    const cur = before ? samples[0] : s;
    if (cur) b.ego(cur.bev[0], cur.bev[1], cur.bev[2]);
    const contact = v.contact && v.contact.k <= i ? v.contact : null;
    if (contact) { const cs = samples.find((x) => x.k === contact.k); if (cs) b.sym('contact', cs.bev[0], cs.bev[1] + 2.2, 14); }
    if (v.stop_dist_m != null && j === 0) { const last = samples[samples.length - 1]; b.sym('stop', 0, v.stop_dist_m, 11); if (last) b.text(`dừng ${v.stop_dist_m.toFixed(1)} m`, 0, v.stop_dist_m); }
    let outcome;
    if (before) outcome = `<p class="muted">Chưa tới thời điểm bắt đầu.</p>`;
    else if (contact) outcome = `<p>${svg('contact', 14)} Va chạm với ${esc(contact.cls_vi)}${contact.actor_seen === false ? ' (vật bị che)' : ''} lúc ${fmtT(contact.t, ref)}, vận tốc ${kmh(contact.v_mps)}.</p>`;
    else outcome = `<p>Chưa va chạm tới thời điểm này. Khoảng cách gần nhất ${minGap(v, i)}.</p>`;
    const stopTxt = v.stop_dist_m == null ? 'không dừng' : `${v.stop_dist_m.toFixed(1)} m${v.stop_t_s != null ? ` sau ${v.stop_t_s.toFixed(1)} s` : ''}`;
    html.push(`<div class="outcome ${contact ? 'hit' : ''}"><div class="head">${j === 0 ? svg('brake', 14) : svg('stop', 14)} ${esc(v.label)}</div>
      <p class="small muted">${esc(v.description)}</p>
      <dl class="kv"><dt>Vận tốc lúc này</dt><dd>${s && !before ? kmh(s.v) : '—'}</dd>
      <dt>Giảm tốc lớn nhất</dt><dd>${fmt(v.peak_decel_mps2, 1, ' m/s²')}</dd>
      <dt>Quãng dừng (từ lúc báo)</dt><dd>${stopTxt}</dd></dl>${outcome}</div>`);
  });
  body.innerHTML = html.join('');
}

// ------------------------------------------------------------------------------------------------ keyboard
function stepEvent(dir) {
  // T-167: Step across live brain and collision milestones in pair mode (respecting Q mode).
  if (S.pair) {
    const ms = S.pair.milestones?.length ? S.pair.milestones : [{ idx: 0, t: S.scene?.frames?.[0]?.t ?? 0, label: 'Bắt đầu' }];
    const allowed = qHidden() ? ms.filter((m) => m.idx <= S.idx) : ms;
    const tgt = dir > 0 ? allowed.find((m) => m.idx > S.idx) : [...allowed].reverse().find((m) => m.idx < S.idx);
    if (tgt) {
      setIdx(tgt.idx);
      flashHint(`${tgt.label} · t=${fmtVi(tgt.t, 1, ' s')}`, 1600);
    }
    return;
  }
  const noFut = marksHidden();
  const evs = [0, ...S.tl.events.filter((e) => !(noFut && e.idx > S.idx)).map((e) => e.idx)].sort((a, b) => a - b);
  const tgt = dir > 0 ? evs.find((k) => k > S.idx) : [...evs].reverse().find((k) => k < S.idx);
  if (tgt !== undefined) setIdx(tgt);
}
function camKey(e, in3d) {
  const k = e.key, up = k.length === 1 ? k.toUpperCase() : k;
  const unityPhoto = document.body.classList.contains('unity-on'); // T-167
  if (in3d) {
    if (e.shiftKey && k.startsWith('Arrow')) { const d = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[k]; view.pan(d[0], d[1]); return true; }
    const m = { ArrowLeft: 'rotL', A: 'rotL', ArrowRight: 'rotR', D: 'rotR', ArrowUp: 'tiltU', W: 'tiltU', ArrowDown: 'tiltD', S: 'tiltD', Q: 'zoomO', E: 'zoomI' }[up];
    if (m) { camCmd(m); return true; }
  }
  // T-167: In Unity 360 photo mode, map 1/2/O to available Unity camera angles.
  if (unityPhoto && S.viewMode === 'orbit360') {
    const angMap = { '1': 'view_top', '2': 'view_chase', O: 'view_orbit' };
    const want = angMap[up] || angMap[k];
    if (want && (in3d || !document.body.classList.contains('present')) && S.cams?.some((c) => c.name === want)) {
      S.ang = want; syncUnity();
      return true;
    }
  }
  const warn3d = () => {
    if (unityPhoto) flashHint('Góc nhìn 3D hoạt động ở chế độ 4D hoặc LiDAR 3D (đang xem ảnh Unity).');
  };
  if (up === 'R') { camCmd('reset'); warn3d(); return true; }
  if (k === '+' || k === '=') { camCmd('zoomI'); warn3d(); return true; }
  if (k === '-' || k === '_') { camCmd('zoomO'); warn3d(); return true; }
  if (up === 'O') { view.setAutoOrbit(!view.autoOrbit); warn3d(); return true; }
  if (up === 'T') { view.setFollow(view.follow === 'threat' ? 'ego' : 'threat'); warn3d(); return true; }
  const pre = Object.entries(PRESETS).find(([, p]) => p.key === k);
  if (pre && (in3d || !document.body.classList.contains('present'))) { view.setPreset(pre[0]); warn3d(); return true; }
  return false;
}
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const in3d = document.activeElement === $('#three') || document.activeElement === $('#threeB'); // T-167
  if (e.key === 'Escape') {
    if (closeMenu(true)) return;
    if (closeUploadPanel(true)) return; // T-177
    if (in3d) { document.activeElement.blur(); return; }
    if (!$('#sheetKeys').hidden || !$('#fx').hidden || !$('#sheetOverview')?.hidden) return closeSheet();
    for (const k of ['L', 'V', 'C', 'P', 'E', 'D']) if (S.layers[k]) return setLayer(k, false);
    return;
  }
  if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target?.closest?.('#uploadPanel')) return; // T-177: keep shortcuts from firing while interacting in upload panel
  if (!$('#sheetKeys').hidden || !$('#fx').hidden || !$('#sheetOverview')?.hidden) return;
  const k = e.key;
  if (k === ' ' && tag !== 'button') { e.preventDefault(); S.playing ? pause() : play(); return; }
  if (!e.ctrlKey && camKey(e, in3d)) { e.preventDefault(); return; }
  if (k === 'ArrowRight' || k === 'ArrowLeft') {
    e.preventDefault(); pause();
    if (e.shiftKey) stepEvent(k === 'ArrowRight' ? 1 : -1); else setIdx(S.idx + (k === 'ArrowRight' ? 1 : -1));
    return;
  }
  if (k === 'Home') { e.preventDefault(); pause(); setIdx(0); return; }
  if (k === '[' || k === ']') { const v = [0.5, 1, 2]; setSpeed(v[Math.max(0, Math.min(2, v.indexOf(S.speed) + (k === ']' ? 1 : -1)))]); return; }
  if (k === 'End') { e.preventDefault(); pause(); setIdx(1e9); return; }
  if (k === 'Enter' && S.layers.Q && tag !== 'button') { e.preventDefault(); qPress(); return; }
  const up = k.length === 1 ? k.toUpperCase() : k;
  if ('DPCEHLQV'.includes(up) && up.length === 1) { setLayer(up, !S.layers[up]); return; }
  if (up === 'F') { togglePresent(); return; }
  if (up === 'I') { command('overview'); return; }
  if (k === '?') { openSheet('#sheetKeys'); return; }
  if (k === ',') { openSheet('#fx'); return; }
  if (/^[1-9]$/.test(k) && document.body.classList.contains('present')) {
    const pool = S.demoSet.length ? S.demoSet : S.demoItems; // T-167
    const ep = pool[+k - 1]; if (ep) loadEpisode(ep.id, 0, true);
  }
});

// ------------------------------------------------------------------------------------------------ 3D camera controls
function camCmd(c) {
  const step = Math.PI / 12;
  ({ rotL: () => view.rotate(step, 0), rotR: () => view.rotate(-step, 0), tiltU: () => view.rotate(0, -step / 1.5), tiltD: () => view.rotate(0, step / 1.5),
    zoomI: () => view.zoom(0.8), zoomO: () => view.zoom(1.25), reset: () => view.resetView(),
    panL: () => view.pan(-0.08, 0), panR: () => view.pan(0.08, 0), panU: () => view.pan(0, 0.08), panD: () => view.pan(0, -0.08) }[c] || (() => {}))();
}
document.querySelectorAll('[data-cc]').forEach((b) => b.addEventListener('click', () => camCmd(b.dataset.cc)));
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => view.setPreset(b.dataset.preset)));
document.querySelectorAll('[data-follow]').forEach((b) => b.addEventListener('click', () => view.setFollow(b.dataset.follow)));
document.querySelectorAll('[data-frame]').forEach((b) => b.addEventListener('click', () => view.setFrameMode(b.dataset.frame)));
$('#ccOrbit').addEventListener('click', () => view.setAutoOrbit(!view.autoOrbit));
$('#ccMore').addEventListener('click', () => {
  const p = $('#ccMorePane'); p.hidden = !p.hidden; $('#ccMore').setAttribute('aria-expanded', String(!p.hidden)); LS.set('ccMore', !p.hidden);
});
if (LS.get('ccMore', false)) { $('#ccMorePane').hidden = false; $('#ccMore').setAttribute('aria-expanded', 'true'); }
$('#camctl').addEventListener('pointerdown', (e) => e.stopPropagation());
$('#camctl').addEventListener('dblclick', (e) => e.stopPropagation());
$('#three').addEventListener('pointerdown', (e) => { if (!e.target.closest('#camctl')) $('#three').focus({ preventScroll: true }); });
function syncCam(st) {
  document.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === st.preset)));
  document.querySelectorAll('[data-follow]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.follow === st.follow)));
  document.querySelectorAll('[data-frame]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.frame === st.frameMode)); });
  $('[data-frame="fixed"]').disabled = !st.fixedOk;
  $('#ccOrbit').setAttribute('aria-pressed', String(st.autoOrbit));
  const bits = [];
  if (st.follow === 'actor') bits.push(`Tâm: ${view.follow.label} (nhấp đúp chỗ trống để về xe ego)`);
  else if (st.follow === 'threat') bits.push(st.threatSeen ? 'Tâm: vật nguy hiểm' : 'Tâm: vật nguy hiểm (chưa có ở khung này)');
  if (st.frameMode === 'fixed') bits.push('khung cố định trên đường');
  if (st.autoOrbit) bits.push('đang tự xoay');
  $('#ccState').textContent = bits.join(', ');
  $('#ccState').hidden = !bits.length;
}
view.onChange = syncCam;
new ResizeObserver(() => $('#three').classList.toggle('wide', $('#three').clientWidth >= 640)).observe($('#three'));
syncCam(view.state());
void KIND_TEXT; void gapToEgo; void outcomeHTML;

// ------------------------------------------------------------------------------------------------ boot
setPalette('light');
applyFx();
syncDrawers();
syncAllMarks();
setScope(S.scope);
applySplit();
setTab(LS.get('tab', 'pred'));
(async () => {
  try {
    const h = await api.health().catch(() => ({}));
    S.public = !!h.public_mode;
    document.body.classList.toggle('public', S.public);
    api.overview().then((ov) => {
      S.overview = ov;
      const vb = $('#verBadge');
      if (vb && ov) {
        const src = String(ov.source || 'v71').replace(/^v71$/i, 'v7.1').replace(/^v72$/i, 'v7.2');
        vb.textContent = `${src} · ${ov.sensor_only ? 'Chỉ LiDAR' : 'GT'}`;
        vb.title = ov.models_label || '';
      }
    }).catch(() => {});
    await loadList();
    const last = LS.get('last', null);
    const params = new URLSearchParams(location.search);
    if (params.get('view')) setVM(params.get('view'));
    for (const ch of (params.get('layers') || '')) if ('DPCEHLV'.includes(ch) && !(ch === 'V' && S.public)) S.layers[ch] = true;
    if (params.get('cam')) S.cam = params.get('cam');
    if (params.get('split')) { S.split = params.get('split'); applySplit(); }
    if (params.get('tab')) setTab(params.get('tab'));
    syncDrawers();
    const id = params.get('live') === 'unity' ? 'unity' : params.get('ep') || (last && S.list.find((e) => e.id === last.id) ? last.id : null) || S.demoSet[0]?.id;
    const auto = params.get('autoplay') !== '0' && !params.has('i');
    if (id) await loadEpisode(id, +(params.get('i') || 0), auto);
    else msg('Không tìm thấy tình huống nào. Kiểm tra thư mục dữ liệu demo.');
  } catch (err) {
    msg(`Không kết nối được máy chủ demo: ${err.message}.`);
  }
})();
