// Live page: a local or uploaded dashcam video -> live 3D/4D engine (YOLO11-seg, VO, ground contact, 4 geometric tests)
// -> M1 risk -> M4 response (warning only on camera tracks), frame by frame. The server computes each frame from frames <= k
// only and pushes it as soon as it is ready (server-sent events); this page shows, for the same k, the processed video frame
// with the tracked boxes, the reconstructed top view, the warning, P, the response, and a polled 3D trajectory top-down view.
import { api } from './api.js';
import { Bev } from './bev.js';
import { COLORS as K, corridorPath, headingGlyph, HEADING_VI, fmt } from './symbols.js';
import {
  validateUploadFile,
  formatFileSize,
  parseUploadError,
  parseTrajPayload,
  mergeTrajBatch,
  computePlotLayout,
  egoToCanvas,
  trajFrameToPlot,
} from './live_helpers.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ACTION_VI = {
  proceed: 'giữ nguyên',
  brake_hard: 'phanh gấp',
  brake_moderate: 'phanh vừa',
  brake_light: 'phanh nhẹ',
  swerve_left: 'đánh lái trái',
  swerve_right: 'đánh lái phải',
};
const actionVi = (a) => (a ? a.split('_and_').map((x) => ACTION_VI[x] || x).join(' và ') : '—');
const LSK = 'hsgd.liveVideo';

function authHeaders() {
  const tok = localStorage.getItem('hsgd.token');
  return tok ? { Authorization: 'Bearer ' + tok } : {};
}

const bev = new Bev($('#lpBev'), { zMin: -6, zMax: 50, xHalf: 16 });
const P = {
  sess: null,
  es: null,
  frames: [],
  cur: null,
  poll: null,
  uploading: false,
  xhr: null,
  traj: {
    timer: null,
    inFlight: false,
    from: 0,
    count: 0,
    lastIdx: -1,
    latest: null,
  },
};

function say(t, bad = false) {
  const el = $('#lpStatus');
  if (!el) return;
  el.textContent = t;
  el.classList.toggle('bad', bad);
}

// ------------------------------------------------------------------------------------------------ video list
async function loadVideos() {
  try {
    const res = await fetch('/api/v1/live/videos', { headers: authHeaders(), credentials: 'same-origin' });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) {
      say(r.detail || `Không lấy được danh sách video (lỗi ${res.status}).`, true);
      return;
    }
    const sel = $('#lpVideo');
    const uploadedGroup = sel.querySelector('#lpUploadedGroup');
    const groups = {};
    const videos = Array.isArray(r.videos) ? r.videos : [];
    for (const v of videos) (groups[v.folder_vi] = groups[v.folder_vi] || []).push(v);
    sel.innerHTML = Object.entries(groups)
      .map(
        ([g, vs]) =>
          `<optgroup label="${esc(g)}">${vs
            .map((v) => `<option value="${esc(v.id)}">${esc((v.sub ? v.sub + '/' : '') + v.name)} (${v.size_mb} MB)</option>`)
            .join('')}</optgroup>`,
      )
      .join('');
    if (uploadedGroup) sel.prepend(uploadedGroup);
    const last = localStorage.getItem(LSK);
    if (last && videos.some((v) => v.id === last)) sel.value = last;
    if (!videos.length && !uploadedGroup) {
      const folders = Array.isArray(r.folders_vi) ? r.folders_vi.join(', ') : '';
      say('Không có video nào trong các thư mục được phép' + (folders ? ': ' + folders : '') + '.', true);
    }
  } catch (e) {
    say('Không lấy được danh sách video: ' + e.message, true);
  }
}

function addUploadedOption(videoId, filename, sizeMb, durationS) {
  const sel = $('#lpVideo');
  if (!sel) return;
  let grp = sel.querySelector('#lpUploadedGroup');
  if (!grp) {
    grp = document.createElement('optgroup');
    grp.id = 'lpUploadedGroup';
    grp.label = 'Video vừa tải lên';
    sel.prepend(grp);
  }
  let opt = Array.from(grp.querySelectorAll('option')).find((o) => o.value === videoId);
  if (!opt) {
    opt = document.createElement('option');
    opt.value = videoId;
    grp.prepend(opt);
  }
  const parts = [];
  if (sizeMb != null && Number.isFinite(Number(sizeMb))) parts.push(`${Number(sizeMb).toFixed(1)} MB`);
  if (durationS != null && Number.isFinite(Number(durationS))) parts.push(`${Number(durationS).toFixed(1)} s`);
  opt.textContent = `${filename}${parts.length ? ` (${parts.join(', ')})` : ''}`;
  sel.value = videoId;
}

// ------------------------------------------------------------------------------------------------ upload flow
function setUploadMsg(text, kind = 'err') {
  const el = $('#lpUploadMsg');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'lp-upload-msg small';
    return;
  }
  el.textContent = text;
  el.className = `lp-upload-msg small ${kind}`;
  el.hidden = false;
}

function setUploadProgress(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const fill = $('#lpUploadProg');
  const bar = $('#lpUploadProgBar');
  const label = $('#lpUploadPct');
  if (fill) fill.style.width = `${clamped}%`;
  if (bar) bar.setAttribute('aria-valuenow', String(clamped));
  if (label) label.textContent = `${clamped}%`;
}

function setUploadingUi(active) {
  P.uploading = active;
  const pick = $('#lpPickBtn');
  const startBtn = $('#lpStart');
  const progWrap = $('#lpUploadProgWrap');
  if (pick) pick.disabled = active;
  if (startBtn) startBtn.disabled = active;
  if (progWrap) progWrap.hidden = !active;
}

function handlePickedFile(file) {
  if (!file) return;
  if (P.uploading) {
    setUploadMsg('Đang tải một video khác lên. Vui lòng đợi hoặc bấm Hủy.', 'info');
    return;
  }
  const check = validateUploadFile(file);
  const meta = $('#lpUploadMeta');
  if (meta) {
    meta.textContent = `${check.name || file.name || 'video'} · ${formatFileSize(file.size)}`;
    meta.hidden = false;
  }
  if (!check.ok) {
    setUploadMsg(check.error, 'err');
    say(check.error, true);
    return;
  }
  uploadVideo(file);
}

function uploadVideo(file) {
  setUploadMsg('');
  setUploadProgress(0);
  setUploadingUi(true);
  say(`Đang tải video lên: ${file.name} (${formatFileSize(file.size)})...`);

  const fd = new FormData();
  fd.append('file', file);

  const xhr = new XMLHttpRequest();
  P.xhr = xhr;
  xhr.open('POST', '/api/v1/live/upload', true);
  const hdrs = authHeaders();
  for (const [k, v] of Object.entries(hdrs)) xhr.setRequestHeader(k, v);

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable && ev.total > 0) {
      const pct = (ev.loaded / ev.total) * 100;
      setUploadProgress(pct);
      say(`Đang tải video lên: ${Math.round(pct)}% (${formatFileSize(ev.loaded)} / ${formatFileSize(ev.total)})`);
    } else if (ev.loaded > 0) {
      say(`Đang tải video lên: ${formatFileSize(ev.loaded)}...`);
    }
  };

  xhr.onload = () => {
    P.xhr = null;
    setUploadingUi(false);

    if (xhr.status >= 200 && xhr.status < 300) {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch (_) {
        data = null;
      }
      if (!data || !data.video_id) {
        const msg = 'Phản hồi tải video không hợp lệ (thiếu video_id).';
        setUploadMsg(msg, 'err');
        say(msg, true);
        return;
      }
      setUploadProgress(100);
      const sizeStr = data.size_mb != null ? `${Number(data.size_mb).toFixed(1)} MB` : formatFileSize(file.size);
      const durStr = data.duration_s != null ? ` · ${Number(data.duration_s).toFixed(1)} s` : '';
      const meta = $('#lpUploadMeta');
      if (meta) {
        meta.textContent = `${file.name} · ${sizeStr}${durStr}`;
        meta.hidden = false;
      }
      addUploadedOption(data.video_id, file.name, data.size_mb, data.duration_s);
      setUploadMsg('Đã tải xong video, đang bắt đầu phiên trực tiếp...', 'ok');
      start(data.video_id);
      return;
    }

    const err = parseUploadError(xhr.status, xhr.responseText);
    if (err.isForbidden) {
      const drop = $('#lpDrop');
      const meta = $('#lpUploadMeta');
      if (drop) drop.hidden = true;
      if (meta) meta.hidden = true;
      setUploadMsg(err.message, 'info');
      say(err.message, true);
      return;
    }

    setUploadMsg(err.message, 'err');
    say(err.message, true);
  };

  xhr.onerror = () => {
    P.xhr = null;
    setUploadingUi(false);
    const msg = 'Lỗi kết nối khi tải video lên máy chủ.';
    setUploadMsg(msg, 'err');
    say(msg, true);
  };

  xhr.onabort = () => {
    P.xhr = null;
    setUploadingUi(false);
    const msg = 'Đã hủy tải video lên.';
    setUploadMsg(msg, 'info');
    say(msg, false);
  };

  xhr.send(fd);
}

function initUploadControls() {
  const drop = $('#lpDrop');
  const fileInput = $('#lpFile');
  const pickBtn = $('#lpPickBtn');
  const cancelBtn = $('#lpUploadCancel');
  if (!drop || !fileInput || !pickBtn) return;

  let dragDepth = 0;

  pickBtn.addEventListener('click', () => {
    if (!P.uploading) fileInput.click();
  });

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handlePickedFile(file);
  });

  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      if (P.xhr) P.xhr.abort();
    });
  }

  drop.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    drop.classList.add('drag');
  });

  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  drop.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) drop.classList.remove('drag');
  });

  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    drop.classList.remove('drag');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handlePickedFile(file);
  });
}

// ------------------------------------------------------------------------------------------------ session
async function start(overrideVid = null) {
  stopStream(true);
  const vid = overrideVid || $('#lpVideo').value;
  if (!vid) return;
  if (!overrideVid) localStorage.setItem(LSK, vid);
  say('Đang mở phiên: kiểm tra GPU, nạp YOLO11-seg và mô hình...');
  $('#lpStart').disabled = true;
  const r = await fetch('/api/v1/live/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    credentials: 'same-origin',
    body: JSON.stringify({ video_id: vid, max_s: +$('#lpMax').value, det: $('#lpDet').value }),
  });
  const j = await r.json().catch(() => ({}));
  $('#lpStart').disabled = P.uploading;
  if (!r.ok) {
    say('Không chạy được chế độ trực tiếp: ' + (j.detail || r.status), true);
    return;
  }
  P.sess = j;
  P.frames = [];
  $('#lpStop').disabled = false;
  $('#lpReplay').disabled = true;
  $('#lpEmpty').textContent = 'Đang nạp YOLO và mô hình (lần đầu ~10–20 s)...';
  $('#lpEmpty').hidden = false;
  resetTraj('Đang nhận...');
  openStream(0);
  P.poll = setInterval(pollStatus, 1000);
  startTrajPoll();
}

function openStream(from) {
  P.es = new EventSource(api.liveStreamURL(P.sess.id, from, 1));
  P.es.addEventListener('frame', (ev) => {
    const f = JSON.parse(ev.data);
    if (from === 0 && f.k >= P.frames.length) P.frames.push(f);
    show(f);
  });
  P.es.addEventListener('end', () => {
    stopStream(false);
    pollStatus();
    $('#lpReplay').disabled = false;
  });
  P.es.onerror = () => {
    if (P.es) {
      stopStream(false);
      say('Mất kết nối luồng. Bấm Xem lại phiên hoặc Bắt đầu.', true);
    }
  };
}

function stopStream(clearPoll = true) {
  if (P.es) {
    P.es.close();
    P.es = null;
  }
  if (clearPoll && P.poll) {
    clearInterval(P.poll);
    P.poll = null;
  }
  if (clearPoll) stopTrajPoll();
}

async function pollStatus() {
  if (!P.sess) return;
  const s = await fetch(`/api/v1/live/session/${encodeURIComponent(P.sess.id)}`, {
    headers: authHeaders(),
    credentials: 'same-origin',
  })
    .then((x) => x.json())
    .catch(() => null);
  if (!s) return;
  P.sess = { ...P.sess, ...s };
  if (s.error) say(s.error, true);
  else {
    const lag = P.cur?.lag_s;
    say(
      `Phiên ${s.id}, ${s.video_name}: ${s.status_vi || ''} Đã xử lý ${s.frames_done} khung${s.summary ? `, ${s.summary.fps_steady} khung/s` : ''}${lag != null && !s.done ? `, chậm hơn thời gian thật ${lag.toFixed(1)} s` : ''}.`,
    );
  }
  if (s.done) {
    if (P.poll) {
      clearInterval(P.poll);
      P.poll = null;
    }
    $('#lpStop').disabled = true;
    if (!P.es) $('#lpReplay').disabled = false;
    stopTrajPoll();
    pollTraj().finally(() => {
      const st = $('#lpTrajState');
      if (st) st.textContent = 'Hoàn tất';
    });
  }
  renderInfo();
}

async function stop() {
  stopStream(true);
  if (P.sess) {
    await fetch(`/api/v1/live/session/${encodeURIComponent(P.sess.id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
      credentials: 'same-origin',
    }).catch(() => {});
  }
  $('#lpStop').disabled = true;
  $('#lpReplay').disabled = !P.frames.length;
  const st = $('#lpTrajState');
  if (st) st.textContent = 'Đã dừng';
  say('Đã dừng phiên.');
}

$('#lpForm').addEventListener('submit', (e) => {
  e.preventDefault();
  start();
});
$('#lpStop').addEventListener('click', stop);
$('#lpReplay').addEventListener('click', () => {
  if (P.sess) {
    stopStream(false);
    $('#lpReplay').disabled = true;
    openStream(0);
  }
});

// ------------------------------------------------------------------------------------------------ 3D trajectory panel
function resetTraj(stateText = 'Chưa có phiên') {
  P.traj.from = 0;
  P.traj.count = 0;
  P.traj.lastIdx = -1;
  P.traj.latest = null;
  const st = $('#lpTrajState');
  if (st) st.textContent = stateText;
  renderTraj();
}

function startTrajPoll() {
  stopTrajPoll();
  pollTraj();
  P.traj.timer = setInterval(pollTraj, 1000);
}

function stopTrajPoll() {
  if (P.traj.timer) {
    clearInterval(P.traj.timer);
    P.traj.timer = null;
  }
}

async function pollTraj() {
  if (!P.sess || P.traj.inFlight) return;
  const sid = P.sess.id;
  const from = P.traj.from;
  P.traj.inFlight = true;
  try {
    const r = await fetch(`/api/v1/live/session/${encodeURIComponent(sid)}/traj?from=${from}`, {
      headers: authHeaders(),
      credentials: 'same-origin',
    });
    if (!P.sess || P.sess.id !== sid) return;
    if (r.status === 204) return;
    if (r.status === 404) {
      const st = $('#lpTrajState');
      if (st && P.traj.count === 0) st.textContent = 'Đang chờ quỹ đạo...';
      return;
    }
    if (!r.ok) return;
    const text = await r.text();
    if (!P.sess || P.sess.id !== sid) return;
    const batch = parseTrajPayload(text);
    const merged = mergeTrajBatch(P.traj, batch);
    P.traj.from = merged.from;
    P.traj.count = merged.count;
    P.traj.lastIdx = merged.lastIdx;
    P.traj.latest = merged.latest;
    const st = $('#lpTrajState');
    if (st && P.traj.timer) st.textContent = P.traj.count > 0 ? 'Đang đồng bộ' : 'Đang chờ khung...';
    renderTraj();
  } catch (_) {
    // Keep polling quietly on transient network hiccups.
  } finally {
    P.traj.inFlight = false;
  }
}

function cssVar(name, fallback) {
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

function renderTraj() {
  const framesEl = $('#lpTrajFrames');
  const actorsEl = $('#lpTrajActors');
  const capEl = $('#lpTrajCap');
  const latest = P.traj.latest;
  const nActors = Array.isArray(latest?.actors) ? latest.actors.length : 0;

  if (framesEl) framesEl.textContent = String(P.traj.count);
  if (actorsEl) actorsEl.textContent = String(nActors);
  if (capEl) {
    if (latest) {
      const idxPart = typeof latest.i === 'number' ? `khung #${latest.i}` : 'khung mới nhất';
      const tPart = typeof latest.t === 'number' ? ` · t ${latest.t.toFixed(1)} s` : '';
      capEl.textContent = `${idxPart}${tPart} · ego ở gốc (m)`;
    } else {
      capEl.textContent = 'Ego ở gốc toạ độ · x phải, z trước (m)';
    }
  }
  drawTrajPlot(latest);
}

function drawTrajPlot(frame) {
  const cv = $('#lpTrajCanvas');
  if (!cv) return;
  const W = cv.clientWidth || 300;
  const H = cv.clientHeight || 190;
  if (W <= 0 || H <= 0) return;

  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const bg = cssVar('--canvas-bg', '#ffffff');
  const grid = cssVar('--canvas-grid', '#e2e6ec');
  const ink = cssVar('--ink', '#1d2228');
  const ink2 = cssVar('--ink-2', '#5a636e');
  const blue = cssVar('--blue', '#1f5fbf');
  const blueBg = cssVar('--blue-bg', '#e7eef9');
  const red = cssVar('--red', '#c62828');

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const plot = trajFrameToPlot(frame, W, H);
  const layout = computePlotLayout(W, H, plot.view);

  // Subtle metric grid (10 m spacing)
  ctx.strokeStyle = grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = -10; x <= 10; x += 10) {
    const [u1, v1] = egoToCanvas(x, plot.view.zMin, layout);
    const [u2, v2] = egoToCanvas(x, plot.view.zMax, layout);
    ctx.moveTo(u1, v1);
    ctx.lineTo(u2, v2);
  }
  for (let z = 0; z <= 40; z += 10) {
    const [u1, v1] = egoToCanvas(-plot.view.xHalf, z, layout);
    const [u2, v2] = egoToCanvas(plot.view.xHalf, z, layout);
    ctx.moveTo(u1, v1);
    ctx.lineTo(u2, v2);
  }
  ctx.stroke();

  // Range labels along right side
  ctx.font = '10px Consolas, monospace';
  ctx.fillStyle = ink2;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let z = 10; z <= 40; z += 10) {
    const [, vy] = egoToCanvas(0, z, layout);
    ctx.fillText(`${z}m`, W - 4, vy);
  }

  // Ego vehicle box at origin
  const egoCorners = plot.ego.cornersPx;
  ctx.beginPath();
  egoCorners.forEach(([u, v], idx) => (idx ? ctx.lineTo(u, v) : ctx.moveTo(u, v)));
  ctx.closePath();
  ctx.fillStyle = blueBg;
  ctx.fill();
  ctx.strokeStyle = blue;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Ego forward direction tick
  ctx.beginPath();
  ctx.moveTo(plot.ego.centerPx[0], plot.ego.centerPx[1]);
  ctx.lineTo(plot.ego.headingEndPx[0], plot.ego.headingEndPx[1]);
  ctx.strokeStyle = blue;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = blue;
  ctx.fillText('Ego', plot.origin[0], Math.min(H - 12, plot.origin[1] + (plot.ego.l * plot.scale) / 2 + 2));

  // Actors as oriented boxes with id labels
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  for (const a of plot.actors) {
    if (!a.inBounds) continue;
    const stroke = a.flagged ? red : ink;
    ctx.beginPath();
    a.cornersPx.forEach(([u, v], idx) => (idx ? ctx.lineTo(u, v) : ctx.moveTo(u, v)));
    ctx.closePath();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = a.flagged ? 2 : 1.4;
    ctx.stroke();

    // Short heading line from box center toward front
    ctx.beginPath();
    ctx.moveTo(a.centerPx[0], a.centerPx[1]);
    ctx.lineTo(a.headingEndPx[0], a.headingEndPx[1]);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Compact actor id label
    const label = `#${a.id}`;
    const lx = Math.min(W - 26, Math.max(2, a.centerPx[0] + 4));
    const ly = Math.max(11, Math.min(H - 2, a.centerPx[1] - 3));
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = bg;
    ctx.fillRect(lx - 1, ly - 10, tw + 2, 10);
    ctx.fillStyle = stroke;
    ctx.fillText(label, lx, ly);
  }
}

// ------------------------------------------------------------------------------------------------ one frame
function show(f) {
  P.cur = f;
  const msgEl = $('#lpUploadMsg');
  if (msgEl && msgEl.classList.contains('ok')) setUploadMsg('');
  $('#lpEmpty').hidden = true;
  const img = $('#lpImg');
  img.onload = () => drawOverlay(f);
  img.src = f.img;
  img.hidden = false;
  drawBev(f);
  renderSide(f);
  drawTl(f.k);
  $('#lpCap').textContent = `khung ${f.k + 1}, t video ${f.t.toFixed(1)} s, ${f.actors.length} vật, chất lượng hiệu chỉnh ${fmt(f.calib_q, 2)}; ảnh = đúng khung bộ dựng 3D vừa xử lý`;
}

function actorColor(a, f) {
  if (a.threat?.brake) return K.red;
  if (a.threat) return K.yellow;
  if (f.model?.actor_id === a.id && f.model.p >= 0.15) return K.red;
  return '#e9e6da';
}

function drawOverlay(f) {
  const img = $('#lpImg');
  const cv = $('#lpOver');
  const W = cv.clientWidth;
  const H = cv.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (!iw) return;
  const s = Math.min(W / iw, H / ih);
  const ox = (W - iw * s) / 2;
  const oy = (H - ih * s) / 2;
  ctx.font = '12px Consolas, monospace';
  ctx.textBaseline = 'bottom';
  for (const a of f.actors) {
    const [x1, y1, x2, y2] = a.box;
    const c = actorColor(a, f);
    const u = ox + x1 * s;
    const v = oy + y1 * s;
    const w = (x2 - x1) * s;
    const h = (y2 - y1) * s;
    ctx.lineWidth = a.threat ? 3 : 1.5;
    ctx.strokeStyle = c;
    ctx.setLineDash(a.heading_known ? [] : [5, 3]);
    ctx.strokeRect(u, v, w, h);
    ctx.setLineDash([]);
    const t = `#${a.id} ${a.cls_vi}${a.range_m != null ? ` ${a.range_m.toFixed(1)} m` : ''}${a.threat ? ' ' + a.threat.kind_vi : ''}`;
    const tw = ctx.measureText(t).width;
    ctx.fillStyle = 'rgba(28,28,26,0.78)';
    ctx.fillRect(u, v - 15, tw + 6, 15);
    ctx.fillStyle = c === '#e9e6da' ? '#f5f5f3' : c;
    ctx.fillText(t, u + 3, v - 2);
  }
  const lvl = f.warning.level;
  if (lvl !== 'none') {
    ctx.lineWidth = 6;
    ctx.strokeStyle = lvl === 'brake' ? K.red : K.yellow;
    ctx.strokeRect(ox + 3, oy + 3, iw * s - 6, ih * s - 6);
    ctx.font = 'bold 18px Bahnschrift, Arial';
    ctx.fillStyle = lvl === 'brake' ? K.red : K.yellow;
    const t = f.warning.level_vi + (f.warning.top_kind_vi ? ': ' + f.warning.top_kind_vi : '');
    ctx.fillStyle = 'rgba(28,28,26,0.8)';
    ctx.fillRect(ox + 10, oy + 10, ctx.measureText(t).width + 16, 28);
    ctx.fillStyle = lvl === 'brake' ? '#ff5a6e' : K.yellow;
    ctx.textBaseline = 'middle';
    ctx.fillText(t, ox + 18, oy + 24);
  }
}

function fitBev() {
  // Keep metres square: the z range follows the canvas aspect.
  const cv = $('#lpBev');
  const w = cv.clientWidth || 640;
  const h = cv.clientHeight || 640;
  bev._W = w;
  bev._H = h;
  bev.xHalf = 16;
  bev.zMin = -6;
  bev.zMax = -6 + (2 * 16 * h) / w;
}

function drawBev(f) {
  fitBev();
  const b = bev.begin();
  const cor = corridorPath(f.ego?.speed, f.ego?.yaw_rate ?? 0);
  b.band(cor.left, cor.right, { fill: 'rgba(0, 87, 168, 0.06)', stroke: K.blue, dash: [6, 5] });
  const ctx = b.ctx;
  for (const a of f.actors) {
    if (!a.c) continue;
    const c = a.threat ? (a.threat.brake ? K.red : '#a87300') : f.model?.actor_id === a.id && f.model.p >= 0.15 ? K.red : K.ink;
    if (a.sigma_m) {
      // 1-sigma position uncertainty (dashed ellipse).
      const [u, v] = b.px(a.c[0], a.c[1]);
      ctx.beginPath();
      ctx.ellipse(u, v, Math.max(2, a.sigma_m[0] * b.s), Math.max(2, a.sigma_m[1] * b.s), 0, 0, Math.PI * 2);
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = K.rule;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const gl = headingGlyph(a);
    b.box(a.c[0], a.c[1], a.yaw, a.d[0], a.d[2], { stroke: c, lw: a.threat ? 2.5 : 1.2, dash: gl.kind === 'arrow' ? null : [4, 3] });
    b.heading(a.c[0], a.c[1], a.yaw, Math.max(2.4, a.d[2] / 2 + 1.6), gl, { stroke: c });
    if (a.range_m != null && a.range_m < 40) {
      b.text(`#${a.id} ${a.range_m.toFixed(1)} m`, a.c[0] + a.d[0] / 2 + 0.3, a.c[1] - 0.8, { color: c === K.ink ? K.ink2 : c });
    }
  }
  if (f.model?.pred_path && f.model.p >= 0.15) b.path(f.model.pred_path, { stroke: K.red, lw: 1.5 });
  if (f.model?.conflict_point && f.model.p >= 0.15) b.sym('contact', f.model.conflict_point[0], f.model.conflict_point[1], 12);
  if (f.plan?.path_ego && f.plan.action !== 'proceed') b.path(f.plan.path_ego, { stroke: K.blue, lw: 2.5, dash: [8, 4] });
  b.ego();
}

function renderSide(f) {
  const lvl = f.warning.level;
  $('#fWarn').className = 'fig ' + (lvl === 'none' ? '' : lvl);
  $('#vWarn').textContent = f.warning.level_vi + (f.warning.top_id != null ? ` (#${f.warning.top_id})` : '');
  $('#fP').className = 'fig ' + (f.model?.alert ? 'alarm' : '');
  $('#vP').textContent = f.model?.p == null ? '—' : f.model.p.toFixed(3);
  $('#vT').textContent = `${f.t.toFixed(1)} s`;
  $('#vV').textContent = `${((f.ego?.speed || 0) * 3.6).toFixed(1)} km/h`;
  const pl = f.plan;
  const sev = lvl === 'brake' ? 'hard' : lvl === 'warn' ? 'soft' : 'idle';
  const act = lvl === 'brake' ? 'Gợi ý phanh, cảnh báo tài xế' : lvl === 'warn' ? 'Cảnh báo tài xế' : 'Giữ nguyên, theo dõi';
  $('#lpResp').innerHTML = `<h2 class="sub">Phản ứng <span class="muted small">chỉ cảnh báo (camera thật)</span></h2>
    <p class="resp-act ${sev}">${esc(act)}</p>
    <p class="small">${lvl !== 'none' ? `Lý do: vật #${f.warning.top_id} ${esc(f.warning.top_kind_vi || '')} (luật hình học trực tiếp, không học).` : 'Không vật nào vào hành lang hoặc sắp chạm theo các phép thử hình học.'}</p>
    <dl class="kv"><dt>M1: P(va chạm)</dt><dd>${fmt(f.model?.p, 3)}${f.model?.alert ? ' báo động' : ''}</dd><dt>TTA (M1)</dt><dd>${f.model?.tta == null ? '—' : f.model.tta.toFixed(2) + ' s'}</dd>
    <dt>M4 (lập lúc ${pl ? pl.t.toFixed(1) + ' s' : '—'})</dt><dd>${pl ? esc(actionVi(pl.action)) + (pl.brake_pct ? ` ${pl.brake_pct} %` : '') : 'chưa lập (P < 0.15)'}</dd></dl>
    ${pl?.reason_vi ? `<p class="small muted">${esc(pl.reason_vi)}</p>` : ''}`;
  const rows = [...f.actors]
    .filter((a) => a.range_m != null)
    .sort((x, y) => x.range_m - y.range_m)
    .slice(0, 14)
    .map((a) => {
      const sig = a.sigma_m ? `±${Math.hypot(a.sigma_m[0], a.sigma_m[1]).toFixed(1)}` : '';
      const corr = a.cutin ? (a.cutin_reason === 'entered' ? 'đã lấn' : 'sắp lấn') : a.inside ? 'trong' : '';
      return `<tr class="${a.threat ? 'hot' : ''}"><td>#${a.id} ${esc(a.cls_vi)}</td><td>${a.range_m.toFixed(1)} ${sig}</td><td>${a.speed_mps == null ? '—' : (a.speed_mps * 3.6).toFixed(0)}</td>
      <td>${esc(HEADING_VI[a.heading_source] || a.heading_source || '—')}</td><td>${a.ttc_s == null ? '—' : a.ttc_s.toFixed(1)}</td><td>${corr}</td></tr>`;
    })
    .join('');
  $('#lpTable').innerHTML = `<table class="t live-t"><thead><tr><th>Vật</th><th>Cách (m)</th><th>km/h</th><th>Hướng</th><th>TTC</th><th>Hành lang</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="muted">Chưa có vật có vị trí mặt đất.</td></tr>'}</tbody></table>`;
}

function renderInfo() {
  const s = P.sess;
  if (!s) return;
  $('#lpInfo').innerHTML = `<p>Bộ phát hiện: ${esc(s.model || '')}; ${esc(s.gpu || '')}. Dự đoán: ${esc(s.predictor?.name || '')}. ${esc(s.predictor?.threshold_text || '')}.</p>
    <p>${esc(s.note_vi || '')}</p>
    ${(s.calib_flags || []).length ? `<p>Hiệu chỉnh: ${s.calib_flags.map(esc).join('; ')}.</p>` : ''}
    <p>Giới hạn đã biết: khoảng cách dashcam sai số trung vị khoảng 0.91 m (lớn hơn ở xa và khi chưa hiệu chỉnh tiêu cự / độ cao); cảnh báo trên đường lạ còn báo nhầm; M1 / M4 chưa qua cổng camera thật nên chỉ cảnh báo.</p>
    ${s.summary ? `<p>Tốc độ xử lý: ${s.summary.fps_steady} khung/s, YOLO ${s.summary.det_ms_median} ms, CPU ${s.summary.cpu_ms_median} ms mỗi khung.</p>` : ''}`;
}

// ------------------------------------------------------------------------------------------------ timeline strip (processed frames only)
function drawTl(curK) {
  const cv = $('#lpTl');
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth;
  const H = cv.clientHeight;
  if (W <= 0 || H <= 0) return;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = K.paper3;
  ctx.fillRect(0, 0, W, H);
  const fr = P.frames;
  if (!fr.length) return;
  const L = W < 420 ? 92 : 110;
  const R = W - 10;
  const tMax = Math.max(10, +$('#lpMax').value, fr[fr.length - 1].t);
  const x = (t) => L + ((R - L) * t) / tMax;
  ctx.font = '12px Bahnschrift, Arial';
  ctx.fillStyle = K.ink2;
  ctx.textBaseline = 'middle';
  ctx.fillText('cảnh báo', 8, 16);
  ctx.fillText('P(va chạm) M1', 8, 52);
  for (let i = 0; i < fr.length; i++) {
    const f = fr[i];
    const l = f.warning.level;
    if (l === 'none') continue;
    const x0 = x(f.t);
    const x1 = i + 1 < fr.length ? x(fr[i + 1].t) : x0 + 3;
    ctx.fillStyle = l === 'brake' ? K.red : K.yellow;
    ctx.fillRect(x0, 6, Math.max(1, x1 - x0), 20);
  }
  ctx.strokeStyle = K.rule2;
  ctx.strokeRect(L, 6, R - L, 20);
  ctx.strokeRect(L, 34, R - L, 40);
  ctx.beginPath();
  fr.forEach((f, i) => {
    const y = 74 - 40 * (f.model?.p || 0);
    if (i) ctx.lineTo(x(f.t), y);
    else ctx.moveTo(x(f.t), y);
  });
  ctx.strokeStyle = K.ink;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const th = fr[fr.length - 1].model?.threshold;
  if (th != null) {
    ctx.beginPath();
    ctx.moveTo(L, 74 - 40 * th);
    ctx.lineTo(R, 74 - 40 * th);
    ctx.strokeStyle = K.red;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  const span = Math.max(1, R - L);
  const tickStep = span < 320 ? Math.max(10, Math.ceil(tMax / 5 / 5) * 5) : 5;
  for (let t = 0; t <= tMax; t += tickStep) {
    ctx.fillStyle = K.ink2;
    ctx.fillText(`${t} s`, x(t) - 8, 88);
  }
  const cur = fr.find((f) => f.k === curK);
  if (cur) {
    ctx.beginPath();
    ctx.moveTo(x(cur.t), 2);
    ctx.lineTo(x(cur.t), 80);
    ctx.strokeStyle = K.blue;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

window.addEventListener('resize', () => {
  if (P.cur) {
    drawOverlay(P.cur);
    drawBev(P.cur);
    drawTl(P.cur.k);
  } else {
    fitBev();
    bev.begin().ego();
  }
  drawTrajPlot(P.traj.latest);
});

// Keep the 3D trajectory canvas colors in sync when light/dark theme toggles.
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver(() => drawTrajPlot(P.traj.latest)).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
}

initUploadControls();
fitBev();
bev.begin().ego();
drawTrajPlot(null);
loadVideos();
