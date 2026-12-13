// One-page printable report ("Biên bản giám định"). Data: GET /api/v1/episodes/{id}/report (post-hoc record of the
// causal run: every P/TTA value in it was computed at its own time from past frames only).
import { api } from './api.js';
import { svg, fmtT, fmt, COLORS as K, clsVi } from './symbols.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const kmh = (v) => (v == null ? '—' : `${(v * 3.6).toFixed(1)} km/h`);
const ACTION_VI = { proceed: 'giữ nguyên', brake_hard: 'phanh gấp', brake_moderate: 'phanh vừa', brake_light: 'phanh nhẹ',
  swerve_left: 'đánh lái trái', swerve_right: 'đánh lái phải' };
const actionVi = (a) => (a ? a.split('_and_').map((x) => ACTION_VI[x] || x).join(' và ') : '—');
const CATEGORY_VI = {
  collision: 'Va chạm',
  near_miss: 'Suýt va chạm',
  nearmiss: 'Suýt va chạm',
  safe: 'An toàn',
  normal: 'An toàn',
  non_collision: 'An toàn',
  no_collision: 'An toàn',
};
const cleanText = (v) => (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v).trim() : '');
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

function lookupLabel(table, key) {
  if (!table || !key) return '';
  if (Object.prototype.hasOwnProperty.call(table, key)) return cleanText(table[key]);
  const lower = key.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(table, lower)) return cleanText(table[lower]);
  return '';
}

function formatSeed(raw) {
  const s = cleanText(raw);
  if (!s) return '';
  if (s.startsWith('#')) return s.length > 1 ? s : '';
  const m = s.match(/^(?:s|seed)?(\d+)$/i);
  if (m) return `#${m[1]}`;
  return `#${s}`;
}

// Parse fallback category, map key, and seed from ids like v73_vn18_hanoi_real_osm_collision_s20615.
function parseEpisodeId(epId) {
  let rest = epId;
  let matchedStructured = false;

  const verMatch = rest.match(/^v\d+(?:[._]\d+)*_(.+)$/i);
  if (verMatch) {
    rest = verMatch[1];
    matchedStructured = true;
  }

  let seed = '';
  const seedMatch = rest.match(/^(.*?)(?:^|[_-])(?:s|seed)(\d+)$/i);
  if (seedMatch) {
    rest = seedMatch[1];
    seed = seedMatch[2];
    matchedStructured = true;
  }

  let category = '';
  const catMatch = rest.match(/^(.*?)(?:^|[_-])(near_miss|near-miss|nearmiss|non_collision|no_collision|collision|safe|normal)$/i);
  if (catMatch) {
    rest = catMatch[1];
    category = catMatch[2].toLowerCase();
    matchedStructured = true;
  }

  const map = matchedStructured ? rest.replace(/^[_-]+|[_-]+$/g, '') : '';
  return { category, map, seed };
}

function resolveCategoryLabel(item, parsed, categoryMap) {
  const directVi = cleanText(item.category_vi);
  if (directVi) return capFirst(directVi);
  const rawCategory = cleanText(item.category) || parsed.category;
  if (!rawCategory) return '';
  const mappedApi = lookupLabel(categoryMap, rawCategory);
  if (mappedApi) return capFirst(mappedApi);
  const normKey = rawCategory.toLowerCase().replace(/[\s-]+/g, '_');
  const mappedLocal = lookupLabel(CATEGORY_VI, normKey);
  if (mappedLocal) return mappedLocal;
  return rawCategory;
}

function resolveMapLabel(item, parsed, mapTable) {
  const directVi = cleanText(item.map_vi);
  if (directVi) return directVi;
  const rawMap = cleanText(item.map) || parsed.map;
  if (!rawMap) return '';
  const mappedApi = lookupLabel(mapTable, rawMap);
  if (mappedApi) return mappedApi;
  return rawMap;
}

function formatEpisodeDisplay(item, epId, labelTables) {
  const parsed = parseEpisodeId(epId);
  const categoryLabel = resolveCategoryLabel(item, parsed, labelTables.categoryMap);
  const mapLabel = resolveMapLabel(item, parsed, labelTables.mapMap);
  const seedLabel = formatSeed(cleanText(item.seed) || parsed.seed);
  const title = cleanText(item.title);
  const rawSplit = cleanText(item.split);
  const splitLabel =
    cleanText(item.split_short_vi) ||
    cleanText(item.split_vi) ||
    lookupLabel(labelTables.splitMap, rawSplit) ||
    rawSplit;

  const mainParts = [categoryLabel, mapLabel, seedLabel].filter(Boolean);
  const mainLabel = mainParts.length ? mainParts.join(' · ') : (title || epId);

  const seen = new Set(
    [epId, mainLabel, categoryLabel, mapLabel]
      .filter(Boolean)
      .map((s) => s.toLowerCase()),
  );
  const metaParts = [];
  if (title && !seen.has(title.toLowerCase())) metaParts.push(title);
  if (splitLabel) metaParts.push(splitLabel);

  return { mainLabel, metaText: metaParts.join(' · ') };
}

function chart(r) {
  const W = 680, H = 130, L = 40, R = 60, T = 8, B = 22;
  const ser = r.p_series.filter((p) => p[1] != null);
  if (!ser.length) return '';
  const t0 = ser[0][0], t1 = ser[ser.length - 1][0];
  const lo = 0.005, hi = 0.9995, lg = (p) => Math.log(p / (1 - p));
  const x = (t) => L + (W - L - R) * (t - t0) / Math.max(0.1, t1 - t0);
  const y = (p) => T + (H - T - B) * (1 - (lg(Math.min(hi, Math.max(lo, p))) - lg(lo)) / (lg(hi) - lg(lo)));
  const ref = r.t_ref;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="P(va chạm) theo thời gian, thang logit">`;
  for (const p of [0.1, 0.5, 0.9, 0.99]) s += `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="${K.rule2}"/><text x="${W - R + 4}" y="${y(p) + 4}" font-size="10" font-family="Consolas" fill="${K.ink2}">${p}</text>`;
  const th = r.alarm?.threshold ?? r.predictor.thresholds?.M2;
  if (th) s += `<line x1="${L}" x2="${W - R}" y1="${y(th)}" y2="${y(th)}" stroke="${K.red}"/><text x="${L + 4}" y="${y(th) - 4}" font-size="10" fill="${K.red}">ngưỡng VAL ${th}</text>`;
  s += `<polyline fill="none" stroke="${K.ink}" stroke-width="1.6" points="${ser.map(([t, p]) => `${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(' ')}"/>`;
  for (let k = Math.ceil(t0); k <= t1; k++) s += `<line x1="${x(k)}" x2="${x(k)}" y1="${H - B}" y2="${H - B + 4}" stroke="${K.ink2}"/><text x="${x(k)}" y="${H - 6}" font-size="10" text-anchor="middle" font-family="Consolas" fill="${K.ink2}">${ref == null ? k : (Math.round(k - ref) === 0 ? 0 : Math.round(k - ref))}</text>`;
  s += `<text x="${L - 4}" y="${H - 6}" font-size="10" text-anchor="end" fill="${K.ink2}">${ref == null ? 't (s)' : 'T (s)'}</text>`;
  for (const e of r.events) {
    if (!['alarm', 'contact', 'brake', 'closest'].includes(e.kind)) continue;
    s += `<line x1="${x(e.t)}" x2="${x(e.t)}" y1="${T}" y2="${H - B}" stroke="${e.kind === 'contact' || e.kind === 'alarm' ? K.red : K.blue}" stroke-dasharray="${e.kind === 'brake' ? '3 2' : ''}"/>`;
    s += `<g transform="translate(${x(e.t) - 6.5},${T - 2}) scale(0.8125)">${svg(e.kind, 16).replace(/<svg[^>]*>|<\/svg>/g, '')}</g>`;
  }
  return s + '</svg>';
}

// Build the container for the demo episode picker when /bao-cao is opened without ?ep=.
function buildPickerShell(page) {
  page.classList.add('page--picker');
  page.textContent = '';

  const section = document.createElement('section');
  section.className = 'ep-picker';
  section.setAttribute('aria-labelledby', 'ep-picker-title');

  const head = document.createElement('div');
  head.className = 'ep-picker-head';

  const heading = document.createElement('h1');
  heading.id = 'ep-picker-title';
  heading.className = 'ep-picker-title';
  heading.textContent = 'Chọn tình huống để xem biên bản';
  head.appendChild(heading);

  section.appendChild(head);
  page.appendChild(section);
  return { section, head };
}

function setPickerStatus(section, text) {
  const existing = section.querySelector('.ep-picker-status');
  const p = existing || document.createElement('p');
  p.className = 'ep-picker-status';
  p.textContent = text;
  if (!existing) section.appendChild(p);
}

// Fetch curated demo episodes and render links to /bao-cao?ep=<id> using textContent only.
async function renderEpisodePicker(page) {
  const { section, head } = buildPickerShell(page);
  setPickerStatus(section, 'Đang tải danh sách tình huống...');

  let data;
  try {
    const res = await fetch('/api/v1/episodes?scope=demo', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (_err) {
    setPickerStatus(section, 'Không tải được danh sách tình huống mẫu.');
    return;
  }

  const rawItems = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  const labelTables = {
    categoryMap: asObject(data?.category_vi),
    mapMap: asObject(data?.map_vi),
    splitMap: asObject(data?.split_vi),
  };

  const list = document.createElement('ul');
  list.className = 'ep-picker-list';

  let rendered = 0;
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const epId = cleanText(item.id);
    if (!epId) continue;

    const { mainLabel, metaText } = formatEpisodeDisplay(item, epId, labelTables);

    const li = document.createElement('li');
    li.className = 'ep-picker-item';

    const link = document.createElement('a');
    link.className = 'ep-picker-link';
    link.href = `/bao-cao?ep=${encodeURIComponent(epId)}`;

    const primary = document.createElement('span');
    primary.className = 'ep-picker-primary';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'ep-picker-name';
    nameSpan.textContent = mainLabel;
    primary.appendChild(nameSpan);

    if (mainLabel !== epId) {
      const idSpan = document.createElement('span');
      idSpan.className = 'ep-picker-id';
      idSpan.textContent = epId;
      primary.appendChild(idSpan);
    }

    link.appendChild(primary);

    if (metaText) {
      const metaSpan = document.createElement('span');
      metaSpan.className = 'ep-picker-meta';
      metaSpan.textContent = metaText;
      link.appendChild(metaSpan);
    }

    li.appendChild(link);
    list.appendChild(li);
    rendered += 1;
  }

  if (rendered === 0) {
    setPickerStatus(section, 'Chưa có tình huống mẫu nào để hiển thị.');
    return;
  }

  const statusEl = section.querySelector('.ep-picker-status');
  if (statusEl) statusEl.remove();

  const countSpan = document.createElement('span');
  countSpan.className = 'ep-picker-count';
  countSpan.textContent = `${rendered} tình huống`;
  head.appendChild(countSpan);
  section.appendChild(list);
}

async function main() {
  const id = (new URLSearchParams(location.search).get('ep') || '').trim();
  const page = document.getElementById('page');
  if (!id) { await renderEpisodePicker(page); return; }
  let r;
  try { r = await api.report(id); } catch (e) { page.innerHTML = `<p>Không tải được biên bản: ${esc(e.message)}.</p>`; return; }
  const e = r.entry, m = r.meta, ref = r.t_ref;
  document.title = `VDriSafe · Biên bản giám định ${id}`;
  const outRows = r.outcomes.map((o) => `<tr><td>${esc(o.label)}${o.plan_t != null ? `<br><span class="note">lập lúc ${fmtT(o.plan_t, ref)}</span>` : o.t_react_s != null ? `<br><span class="note">trễ ${o.t_react_s} s</span>` : ''}</td>
    <td>${o.contact ? `<span class="hit">${svg('contact', 13)} va chạm ${esc(o.contact.cls_vi)}</span> lúc ${fmtT(o.contact.t, ref)}` : 'không va chạm'}</td>
    <td class="n">${o.contact ? kmh(o.contact.v_mps) : '—'}</td><td class="n">${o.min_gap_m == null ? '—' : o.min_gap_m.toFixed(2) + ' m'}</td>
    <td class="n">${o.stop_dist_m == null ? '—' : o.stop_dist_m.toFixed(1) + ' m'}</td><td class="n">${fmt(o.peak_decel_mps2, 1)}</td></tr>`).join('');
  const evRows = r.events.map((v) => `<tr><td>${svg(v.kind, 13)}</td><td class="n">${fmtT(v.t, ref)}</td><td>${esc(v.label)}</td></tr>`).join('');
  const ms = r.measurement_summary || {};
  const d = r.decision;
  page.innerHTML = `
  <header class="head">
    <div><h1>Biên bản giám định tình huống</h1><div>${esc(e.category_vi)}, bản đồ ${esc(e.map)}${m.collided_type ? `, va chạm với ${esc(clsVi(m.collided_type))}` : ''}</div></div>
    <div class="no">${esc(id)}<br>lập ${esc(r.generated)}</div>
  </header>
  <div class="grid2">
    <section><h2>Hồ sơ</h2><table class="kv">
      <tr><td>Nguồn dữ liệu</td><td>${e.kind === 'real' ? 'dashcam thật' : 'mô phỏng, tập ' + esc(e.split)}</td></tr>
      <tr><td>Cảm biến</td><td>${esc(r.sensor.text)}</td></tr>
      <tr><td>Thời tiết, giờ</td><td>mưa ${fmt(m.rain, 1)}, sương ${fmt(m.fog, 1)}, ${esc(m.time_of_day || '—')}</td></tr>
      <tr><td>Loại sự kiện</td><td>${esc(m.event_type || '—')}</td></tr>
      <tr><td>Thời lượng</td><td>${e.duration_s} s, ${e.n_frames} khung</td></tr>
    </table></section>
    <section><h2>Mô hình</h2><table class="kv">
      <tr><td>Bộ dự đoán</td><td>${esc(r.predictor.name)}</td></tr>
      <tr><td>Đầu vào</td><td>${esc(r.predictor.input)}</td></tr>
      <tr><td>Ngưỡng (VAL)</td><td>M2 ${r.predictor.thresholds.M2}, M2-hazard ${r.predictor.thresholds.M2h}, M1 ${r.predictor.thresholds.M1}</td></tr>
      <tr><td>Độ trễ tính / khung</td><td>tb ${fmt(r.predictor.latency_ms_mean, 0)} ms, p95 ${fmt(r.predictor.latency_ms_p95, 0)} ms</td></tr>
    </table></section>
  </div>
  <h2>Diễn biến: P(va chạm) theo thời gian</h2>
  ${chart(r)}
  <div class="grid2">
    <section><h2>Mốc thời gian</h2><table>${evRows}</table></section>
    <section><h2>Báo động</h2><table class="kv">
      <tr><td>Lúc báo động</td><td>${r.alarm ? fmtT(r.alarm.t, ref) : 'không báo động'}</td></tr>
      <tr><td>P, TTA lúc báo</td><td>${r.alarm ? `${fmt(r.alarm.p, 3)}, ${r.alarm.tta == null ? '—' : r.alarm.tta.toFixed(2) + ' s'}` : '—'}</td></tr>
      <tr><td>Mô hình cấp giá trị</td><td>${esc(r.alarm?.source_vi || '—')}</td></tr>
      <tr><td>Báo trước va chạm</td><td>${r.lead_time_s == null ? '—' : r.lead_time_s.toFixed(2) + ' s'}</td></tr>
      ${r.alarm_candidate ? `<tr><td>Báo động ứng viên (θ ${fmt(r.alarm_candidate.theta, 3)}, ${r.alarm_candidate.persist_frames} khung)<br><small>${esc(r.alarm_candidate.label_vi)}</small></td><td>${r.alarm_candidate.alarm ? fmtT(r.alarm_candidate.alarm.t, ref) + (r.alarm_candidate.lead_time_s == null ? '' : `, báo trước ${r.alarm_candidate.lead_time_s.toFixed(2)} s`) : 'không báo động'}</td></tr>` : ''}
      <tr><td>P lớn nhất</td><td>${r.peak ? `${fmt(r.peak.p, 3)} lúc ${fmtT(r.peak.t, ref)}` : '—'}</td></tr>
    </table></section>
  </div>
  <h2>Quyết định của lớp phản ứng (M4 +PL) lúc báo động</h2>
  ${d ? `<p class="reason">${esc(d.reason_vi)}</p><table class="kv"><tr><td>Hành động</td><td>${esc(actionVi(d.action))}, phanh ${d.brake_pct ?? 0} %, gia tốc mục tiêu ${fmt(d.target_accel_mps2, 1)} m/s²</td></tr>
    <tr><td>P giữ nguyên / theo phương án</td><td>${fmt(d.p_collision_keep, 2)} / ${fmt(d.p_collision_chosen, 2)}</td></tr></table>` : '<p class="note">Không có phương án tại thời điểm báo động.</p>'}
  ${r.unity_outcome ? `<h2>Kết quả thực thi Unity</h2><p>${r.unity_outcome.has_collision ? `Va chạm lúc ${esc(r.unity_outcome.collision_t)} s` : 'Không va chạm trong bản ghi'} · ${esc(r.unity_outcome.end_reason)}</p>`
    : '<h2>Kết cục mô phỏng vật lý (từ trạng thái xe lúc báo động)</h2>'}
  ${r.response.available ? `<p class="note">Tốc độ đầu ${kmh(r.response.v0_mps)}, mặt đường ${r.response.surface === 'wet' ? 'ướt' : 'khô'}, bám ${fmt(r.response.grip, 2)}, trễ hệ thống ${r.response.latency_s} s, ${esc(r.response.vehicle)}. ${esc(r.response.note)}</p>
  <table><tr><th>Phương án</th><th>Kết cục</th><th class="n">V lúc chạm</th><th class="n">Gần nhất</th><th class="n">Quãng dừng</th><th class="n">Giảm tốc max</th></tr>${outRows}</table>`
    : `<p class="note">${esc(r.response.reason || '')}</p>`}
  <h2>Sai số đo LiDAR trên nhãn</h2>
  ${ms.n ? `<table class="kv"><tr><td>Số lần đo (vật LiDAR thấy)</td><td>${ms.n}</td></tr>
    <tr><td>Đạt dung sai dọc (≤0.30 m 0–15 m, ≤3 % 15–40 m)</td><td>${ms.long_pass_rate == null ? '—' : (100 * ms.long_pass_rate).toFixed(0) + ' %'}</td></tr>
    <tr><td>Đạt dung sai ngang (≤0.15 m)</td><td>${ms.lat_pass_rate == null ? '—' : (100 * ms.lat_pass_rate).toFixed(0) + ' %'}</td></tr>
    <tr><td>|sai số dọc| trung vị / p95</td><td>${fmt(ms.long_abs_err_p50, 2)} / ${fmt(ms.long_abs_err_p95, 2)} m</td></tr></table>` : '<p class="note">Không có LiDAR, không đo.</p>'}
  <p class="note">Mọi giá trị P, TTA được tính tại chính thời điểm của nó, chỉ từ các khung trước đó, chỉ với vật LiDAR thật sự chạm. Phương án phanh và không phanh được mô phỏng xuôi bằng mô hình xe (lốp Pacejka, phanh tăng dần, ABS, trễ phản ứng), không có hành động tức thời. Biên bản lập và lưu trên máy này.</p>
  <div class="sign"><div>Người lập</div><div>Người kiểm tra</div></div>`;
}
main();
