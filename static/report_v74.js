// Self-contained "Kết quả v7.4" jury summary module for report.html.
// Consumes GET /api/v1/report/v74 -> { report, chosen, v73 } (zero external dependencies).

export const DEFAULT_ENDPOINT = '/api/v1/report/v74';

const PRIMARY_MODELS = ['M2', 'M2-hazard', 'M1', 'TTC'];

const MODEL_LABELS_VI = {
  M2: 'M2-4D',
  'M2-hazard': 'M2-hazard',
  M1: 'M1 (dự phòng)',
  TTC: 'Đường cơ sở TTC',
  M2_geom: 'M2-4D (kèm hình học)',
  'M2-hazard_geom': 'M2-hazard (kèm hình học)',
  C0: 'C0 (hiệu chuẩn TTC)',
};

const VARIANT_LABELS_VI = {
  calib: 'hiệu chuẩn',
  uncalib: 'chưa hiệu chuẩn',
  raw: 'nguyên bản',
};

const SPLIT_LABELS_VI = {
  train: 'huấn luyện',
  val: 'thẩm định',
  test: 'kiểm thử',
  test_unseen_map: 'bản đồ chưa thấy',
  unseen: 'bản đồ chưa thấy',
};

const SPLIT_TABLE_META = [
  {
    key: 'test',
    title: 'Tập kiểm thử',
    subtitle: 'Bản đồ đã biết · đánh giá đóng băng',
  },
  {
    key: 'test_unseen_map',
    title: 'Tập bản đồ chưa thấy',
    subtitle: 'Khái quát sang bản đồ mới · đánh giá đóng băng',
  },
];

// Escape dynamic text before inserting into HTML strings.
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function fmtFixed(value, digits = 3) {
  return isNum(value) ? value.toFixed(digits) : '—';
}

function fmtPct(value, digits = 1) {
  return isNum(value) ? `${(value * 100).toFixed(digits)} %` : '—';
}

function fmtInt(value) {
  return isNum(value) ? String(Math.round(value)) : '—';
}

// Compute signed delta string and semantic direction (+1 better, -1 worse, 0 neutral).
function computeDelta(current, baseline, digits = 3, opts = {}) {
  const { isPct = false, lowerIsBetter = false } = opts;
  if (!isNum(current) || !isNum(baseline)) return null;
  const scale = isPct ? 100 : 1;
  const diff = (current - baseline) * scale;
  const eps = (10 ** (-digits)) / 2;
  const unit = isPct ? ' đ%' : '';
  if (Math.abs(diff) < eps) {
    return { text: `0.${'0'.repeat(digits)}${unit}`, tone: 'neutral' };
  }
  const sign = diff > 0 ? '+' : '−';
  const improved = lowerIsBetter ? diff < 0 : diff > 0;
  return {
    text: `${sign}${Math.abs(diff).toFixed(digits)}${unit}`,
    tone: improved ? 'pos' : 'neg',
  };
}

function humanizeModel(key) {
  if (Object.prototype.hasOwnProperty.call(MODEL_LABELS_VI, key)) {
    return MODEL_LABELS_VI[key];
  }
  return String(key || '').replace(/_/g, ' ');
}

function humanizeVariant(variant) {
  if (!variant) return null;
  return VARIANT_LABELS_VI[variant] || String(variant).replace(/_/g, ' ');
}

function humanizeSplit(splitKey) {
  if (!splitKey) return null;
  return SPLIT_LABELS_VI[splitKey] || String(splitKey).replace(/_/g, ' ');
}

// Replace raw split tokens in backend reason strings with Vietnamese labels.
function humanizeReason(reason) {
  if (!reason) return '';
  return String(reason)
    .replace(/\btest_unseen_map\b/g, 'bản đồ chưa thấy')
    .replace(/\bval\b/g, 'thẩm định')
    .replace(/\btest\b/g, 'kiểm thử')
    .replace(/\btrain\b/g, 'huấn luyện');
}

function getChosenModelKey(report, chosen) {
  if (report?.chosen?.model) return report.chosen.model;
  if (chosen?.model) return chosen.model;
  return 'M2';
}

// Pick the primary M4 post-mitigation metrics block for a split.
function getM4SplitMetrics(report, splitKey) {
  const split = report?.m4?.[splitKey];
  if (!split || !split.configs) return null;
  const cfg = split.configs['M2+PL tuned']
    || split.configs['M2+PL demo']
    || Object.values(split.configs)[0];
  if (!cfg) return null;
  return cfg.after || cfg.before || null;
}

// Simple inline SVG horizontal bar for AUROC on [0.5, 1.0] scale.
function renderAurocBarSvg(value, ttcValue, v73Value, ariaLabel) {
  const lo = 0.5;
  const hi = 1.0;
  const toX = (v) => {
    const clamped = Math.max(lo, Math.min(hi, v));
    return ((clamped - lo) / (hi - lo)) * 200;
  };
  const valW = isNum(value) ? toX(value) : 0;
  const ttcX = isNum(ttcValue) ? toX(ttcValue) : null;
  const v73X = isNum(v73Value) ? toX(v73Value) : null;

  let parts = `<svg class="v74-bar-svg" viewBox="0 0 200 14" role="img" aria-label="${esc(ariaLabel)}">`;
  parts += '<rect x="0" y="3" width="200" height="8" rx="2" fill="var(--panel)" stroke="var(--line-soft)" stroke-width="1"/>';
  if (valW > 0) {
    parts += `<rect x="0" y="3" width="${valW.toFixed(1)}" height="8" rx="2" fill="var(--accent)"/>`;
  }
  if (ttcX !== null) {
    parts += `<line x1="${ttcX.toFixed(1)}" x2="${ttcX.toFixed(1)}" y1="1" y2="13" stroke="var(--muted)" stroke-width="2"/>`;
  }
  if (v73X !== null) {
    parts += `<line x1="${v73X.toFixed(1)}" x2="${v73X.toFixed(1)}" y1="1" y2="13" stroke="var(--text)" stroke-width="1.5" stroke-dasharray="2 1"/>`;
  }
  parts += '</svg>';
  return parts;
}

// Simple inline SVG bar for M4 induced collision rate (0% target).
function renderM4InducedBarSvg(rate, ariaLabel) {
  let parts = `<svg class="v74-bar-svg" viewBox="0 0 200 14" role="img" aria-label="${esc(ariaLabel)}">`;
  if (isNum(rate) && rate === 0) {
    parts += '<rect x="0" y="3" width="200" height="8" rx="2" fill="var(--ok-bg)" stroke="var(--ok-border)" stroke-width="1"/>';
    parts += '<rect x="0" y="3" width="4" height="8" rx="1" fill="var(--ok)"/>';
  } else {
    const w = isNum(rate) ? Math.max(0, Math.min(200, rate * 200)) : 0;
    parts += '<rect x="0" y="3" width="200" height="8" rx="2" fill="var(--panel)" stroke="var(--line-soft)" stroke-width="1"/>';
    if (w > 0) {
      parts += `<rect x="0" y="3" width="${w.toFixed(1)}" height="8" rx="2" fill="var(--bad)"/>`;
    }
  }
  parts += '</svg>';
  return parts;
}

// Inline SVG comparison bar for M4 critical-frame intervention vs physics ceiling.
function renderCeilingBarSvg(intervRate, ceilingRate) {
  const intervW = isNum(intervRate) ? Math.max(0, Math.min(400, intervRate * 400)) : 0;
  const ceilW = isNum(ceilingRate) ? Math.max(0, Math.min(400, ceilingRate * 400)) : 0;
  const label = `Can thiệp khi nguy cấp ${fmtPct(intervRate, 1)} so với trần vật lý ${fmtPct(ceilingRate, 1)}`;
  let parts = `<svg class="v74-ceiling-svg" viewBox="0 0 400 22" role="img" aria-label="${esc(label)}">`;
  parts += '<rect x="0" y="4" width="400" height="14" rx="3" fill="var(--panel)" stroke="var(--line)" stroke-width="1"/>';
  if (ceilW > 0) {
    parts += `<rect x="0" y="4" width="${ceilW.toFixed(1)}" height="14" rx="2" fill="var(--info-bg)"/>`;
  }
  if (intervW > 0) {
    parts += `<rect x="0" y="6" width="${intervW.toFixed(1)}" height="10" rx="2" fill="var(--accent)"/>`;
  }
  if (ceilW > 0) {
    parts += `<line x1="${ceilW.toFixed(1)}" x2="${ceilW.toFixed(1)}" y1="1" y2="21" stroke="var(--info-border)" stroke-width="2"/>`;
  }
  parts += '</svg>';
  return parts;
}

function renderDeltaBadge(delta) {
  if (!delta) return '';
  const cls = delta.tone === 'pos'
    ? 'v74-delta v74-delta--pos'
    : delta.tone === 'neg'
      ? 'v74-delta v74-delta--neg'
      : 'v74-delta';
  return `<span class="${cls}">${esc(delta.text)}</span>`;
}

function renderAurocCard({ label, value, v73Value, ttcValue, isChosen }) {
  const v73Delta = computeDelta(value, v73Value, 3);
  const ttcDelta = computeDelta(value, ttcValue, 3);
  const v73Html = isNum(v73Value)
    ? `<span>v7.3: ${fmtFixed(v73Value, 3)}</span>${renderDeltaBadge(v73Delta)}`
    : '<span>v7.3: —</span>';
  const refHtml = isNum(ttcValue)
    ? `Đường cơ sở TTC: ${fmtFixed(ttcValue, 3)}${ttcDelta ? ` (${esc(ttcDelta.text)})` : ''}`
    : 'Đường cơ sở TTC: —';
  const ariaBar = `${label}: ${fmtFixed(value, 3)}, TTC: ${fmtFixed(ttcValue, 3)}`;

  return `
    <article class="v74-card${isChosen ? ' v74-card--chosen' : ''}">
      <div class="v74-card-head">
        <div class="v74-card-label">${esc(label)}</div>
        ${isChosen ? '<span class="v74-badge-chosen">đã chọn</span>' : ''}
      </div>
      <div class="v74-card-value" title="${esc(fmtFixed(value, 4))}">${esc(fmtFixed(value, 3))}</div>
      <div class="v74-card-cmp">${v73Html}</div>
      ${renderAurocBarSvg(value, ttcValue, v73Value, ariaBar)}
      <div class="v74-card-ref">${refHtml}</div>
    </article>`;
}

function renderM4Card({ inducedMain, inducedVal, inducedTest, inducedUnseen, v73Induced }) {
  const isZero = isNum(inducedMain) && inducedMain === 0;
  const valCls = isZero ? 'v74-card-value v74-card-value--ok' : (isNum(inducedMain) ? 'v74-card-value v74-card-value--bad' : 'v74-card-value');
  const delta = computeDelta(inducedMain, v73Induced, 1, { isPct: true, lowerIsBetter: true });
  const v73Html = isNum(v73Induced)
    ? `<span>v7.3: ${fmtPct(v73Induced, 1)}</span>${renderDeltaBadge(delta)}`
    : '<span>v7.3: — · mục tiêu: 0.0 %</span>';

  const splitBits = [];
  if (isNum(inducedVal)) splitBits.push(`thẩm định ${fmtPct(inducedVal, 1)}`);
  if (isNum(inducedTest)) splitBits.push(`kiểm thử ${fmtPct(inducedTest, 1)}`);
  if (isNum(inducedUnseen)) splitBits.push(`chưa thấy ${fmtPct(inducedUnseen, 1)}`);
  const refText = splitBits.length
    ? `${splitBits.join(' · ')} (TTC không áp dụng cho M4)`
    : 'Tham chiếu TTC không áp dụng cho lớp phản ứng M4';

  return `
    <article class="v74-card${isZero ? ' v74-card--safe' : ''}">
      <div class="v74-card-head">
        <div class="v74-card-label">Can thiệp gây va chạm (M4)</div>
        ${isZero ? '<span class="v74-badge-chosen">đạt 0 %</span>' : ''}
      </div>
      <div class="${valCls}">${esc(fmtPct(inducedMain, 1))}</div>
      <div class="v74-card-cmp">${v73Html}</div>
      ${renderM4InducedBarSvg(inducedMain, `Can thiệp gây va chạm M4: ${fmtPct(inducedMain, 1)}`)}
      <div class="v74-card-ref">${esc(refText)}</div>
    </article>`;
}

function renderModelRow(modelKey, metrics, isChosen) {
  const label = humanizeModel(modelKey);
  const missing = !metrics;
  const rowCls = isChosen ? 'v74-row-chosen' : (missing ? 'v74-row-missing' : '');
  const marker = isChosen
    ? '<span class="v74-badge-chosen">đã chọn</span>'
    : (missing ? '<span class="v74-badge-muted">chưa có số liệu</span>' : '');

  return `
    <tr${rowCls ? ` class="${rowCls}"` : ''}>
      <td><span class="v74-model-cell"><span>${esc(label)}</span>${marker}</span></td>
      <td class="v74-num">${esc(fmtFixed(metrics?.AUROC, 4))}</td>
      <td class="v74-num">${esc(fmtFixed(metrics?.AP, 4))}</td>
      <td class="v74-num">${esc(fmtFixed(metrics?.Brier, 4))}</td>
      <td class="v74-num">${esc(fmtFixed(metrics?.ECE, 4))}</td>
      <td class="v74-num">${esc(fmtFixed(metrics?.lead_s, 2))}</td>
      <td class="v74-num">${esc(fmtPct(metrics?.detected, 1))}</td>
      <td class="v74-num">${esc(fmtPct(metrics?.far_realised, 1))}</td>
    </tr>`;
}

function renderSplitTable({ title, subtitle, splitObj, modelKeys, chosenKey }) {
  const rowsHtml = modelKeys
    .map((k) => renderModelRow(k, splitObj?.[k] || null, k === chosenKey))
    .join('');

  return `
    <div class="v74-split">
      <div class="v74-split-head">
        <h3 class="v74-split-title">${esc(title)}</h3>
        ${subtitle ? `<span class="v74-split-note">${esc(subtitle)}</span>` : ''}
      </div>
      <div class="v74-tbl-wrap">
        <table class="v74-table">
          <thead>
            <tr>
              <th>Mô hình</th>
              <th class="v74-num" title="Diện tích dưới đường cong ROC">AUROC</th>
              <th class="v74-num" title="Độ chính xác trung bình (Average Precision)">AP</th>
              <th class="v74-num" title="Điểm Brier (càng thấp càng tốt)">Brier</th>
              <th class="v74-num" title="Sai số hiệu chuẩn kỳ vọng (càng thấp càng tốt)">ECE</th>
              <th class="v74-num" title="Thời gian báo động trước va chạm (giây)">Báo trước (s)</th>
              <th class="v74-num" title="Tỉ lệ tình huống va chạm được phát hiện">Phát hiện</th>
              <th class="v74-num" title="Tỉ lệ báo động giả thực tế (FAR)">Báo giả</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`;
}

function renderExtraVariants(frozen, chosenKey) {
  const primarySet = new Set(PRIMARY_MODELS);
  const sections = [];
  for (const meta of SPLIT_TABLE_META) {
    const splitObj = frozen?.[meta.key];
    if (!splitObj) continue;
    const extras = Object.keys(splitObj).filter((k) => !primarySet.has(k));
    if (!extras.length) continue;
    sections.push(renderSplitTable({
      title: `${meta.title} · biến thể bổ sung`,
      subtitle: 'Các biến thể hình học và hiệu chuẩn tham khảo',
      splitObj,
      modelKeys: extras,
      chosenKey,
    }));
  }
  if (!sections.length) return '';
  return `
    <details class="v74-more">
      <summary>Xem thêm biến thể hình học và hiệu chuẩn tham khảo</summary>
      <div class="v74-more-body">${sections.join('')}</div>
    </details>`;
}

function renderDataLine(report, envelope) {
  const passed = report?.n_passed;
  const total = report?.n_total;
  const cat = report?.by_category || {};
  const quarantine = report?.quarantine;

  const catParts = [];
  if (isNum(cat.collision)) catParts.push(`${fmtInt(cat.collision)} va chạm`);
  if (isNum(cat.near_miss)) catParts.push(`${fmtInt(cat.near_miss)} suýt va chạm`);
  if (isNum(cat.safe)) catParts.push(`${fmtInt(cat.safe)} an toàn`);
  const catText = catParts.length ? ` (${catParts.join(', ')})` : '';

  const splits = report?.splits || envelope?.splits || null;
  let splitHtml;
  if (splits && typeof splits === 'object') {
    const tr = fmtInt(splits.train);
    const va = fmtInt(splits.val);
    const te = fmtInt(splits.test);
    const un = fmtInt(splits.test_unseen_map ?? splits.unseen);
    splitHtml = `<span class="v74-k">Huấn luyện / Thẩm định / Kiểm thử / Bản đồ chưa thấy:</span> <strong>${esc(tr)} / ${esc(va)} / ${esc(te)} / ${esc(un)} tập</strong>`;
  } else {
    const valFrames = report?.m4?.val?.n_frames;
    const testFrames = report?.m4?.test?.n_frames;
    const unseenFrames = report?.m4?.test_unseen_map?.n_frames;
    splitHtml = `<span class="v74-k">Phân tập (Huấn luyện / Thẩm định / Kiểm thử / Chưa thấy):</span> <strong>— / ${esc(fmtInt(valFrames))} khung / ${esc(fmtInt(testFrames))} khung / ${esc(fmtInt(unseenFrames))} khung</strong>`;
  }

  return `
    <div class="v74-data-line">
      <div class="v74-data-items">
        <span class="v74-data-item"><span class="v74-k">Tập đạt:</span> <strong>${esc(fmtInt(passed))}/${esc(fmtInt(total))}</strong>${esc(catText)}</span>
        <span class="v74-data-item"><span class="v74-k">Cách ly:</span> <strong>${esc(fmtInt(quarantine))}</strong></span>
        <span class="v74-data-item">${splitHtml}</span>
      </div>
      <span class="v74-sensor-pill">Dữ liệu chỉ từ cảm biến (LiDAR); không dùng RL</span>
    </div>`;
}

function renderHonestNote(report, envelope) {
  const splits = report?.splits || envelope?.splits || null;
  const testEp = splits?.test ?? report?.test_episodes ?? null;
  const testFrames = report?.m4?.test?.n_frames;
  const m4Test = getM4SplitMetrics(report, 'test');
  const testCritFrames = m4Test?.n_critical;

  const b0Interv = report?.t021?.B0?.metrics?.intervention_critical;
  const testInterv = m4Test?.intervention_critical;
  const ep = report?.m4_episode || {};
  const ceiling = ep.physics_ceiling_frame;
  const avoidable = ep.crit_frames_avoidable;
  const critTotal = ep.crit_frames;

  const sampleBullet = isNum(testEp)
    ? `<strong>Cỡ mẫu tập kiểm thử nhỏ:</strong> Tập kiểm thử chỉ có <strong>${esc(fmtInt(testEp))} tập</strong> nên AUROC có biên dao động thống kê khoảng <strong>±0,05</strong>; chênh lệch nhỏ giữa các mô hình chưa đủ để kết luận tuyệt đối.`
    : `<strong>Cỡ mẫu tập kiểm thử nhỏ:</strong> Tập kiểm thử chỉ gồm <strong>${esc(fmtInt(testFrames))} khung</strong> (${esc(fmtInt(testCritFrames))} khung nguy cấp trong tổng ${esc(fmtInt(report?.n_passed))} tập đạt), tương đương cỡ mẫu vài chục tập nên AUROC có biên dao động khoảng <strong>±0,05</strong>; chênh lệch nhỏ chưa đủ để kết luận tuyệt đối.`;

  const m4Parts = [];
  if (isNum(b0Interv)) {
    m4Parts.push(`tập thẩm định đạt <strong>${esc(fmtPct(b0Interv, 1))}</strong>`);
  }
  if (isNum(testInterv)) {
    m4Parts.push(`tập kiểm thử đạt <strong>${esc(fmtPct(testInterv, 1))}</strong>`);
  }
  const m4Summary = m4Parts.length ? m4Parts.join(', ') : '—';

  const epDetail = (isNum(ep.ep_acted) && isNum(ep.ep_critical) && isNum(ep.ep_first_action_avoids) && isNum(ep.ep_avoidable_first_crit_frame))
    ? ` Ở mức tập thẩm định: can thiệp <strong>${esc(fmtInt(ep.ep_acted))}/${esc(fmtInt(ep.ep_critical))}</strong> tập nguy cấp, tránh được ngay ở hành động đầu <strong>${esc(fmtInt(ep.ep_first_action_avoids))}/${esc(fmtInt(ep.ep_avoidable_first_crit_frame))}</strong> tập còn khả năng tránh.`
    : '';

  const ceilingBullet = `<strong>Lớp phản ứng M4 so với trần vật lý:</strong> Tỉ lệ can thiệp khi nguy cấp ${m4Summary}, so với trần vật lý <strong>${esc(fmtPct(ceiling, 1))}</strong> (${esc(fmtInt(avoidable))}/${esc(fmtInt(critTotal))} khung nguy cấp còn phương án tránh được khi mô phỏng xuôi động lực học xe thật). Các khung vượt trần vật lý là giới hạn vật lý của xe và mặt đường, không phải lỗi thuật toán.${epDetail}`;

  const showBar = isNum(b0Interv) && isNum(ceiling);
  const barHtml = showBar
    ? `
      <div class="v74-ceiling-wrap">
        ${renderCeilingBarSvg(b0Interv, ceiling)}
        <div class="v74-ceiling-legend">
          <span>■ M4 can thiệp khi nguy cấp (thẩm định): ${esc(fmtPct(b0Interv, 1))}</span>
          <span>│ Trần vật lý còn tránh được: ${esc(fmtPct(ceiling, 1))} (${esc(fmtInt(avoidable))}/${esc(fmtInt(critTotal))} khung)</span>
          <span>□ Bất khả kháng vật lý: ${esc(fmtPct(1 - ceiling, 1))}</span>
        </div>
      </div>`
    : '';

  return `
    <aside class="v74-honest" aria-label="Lưu ý trung thực về số liệu">
      <div class="v74-honest-title">Lưu ý trung thực về giới hạn số liệu</div>
      <ul class="v74-honest-list">
        <li>${sampleBullet}</li>
        <li>${ceilingBullet}</li>
      </ul>
      ${barHtml}
    </aside>`;
}

/**
 * Render the complete HTML inner markup for the "Kết quả v7.4" section.
 * @param {object} envelope - Expected shape: { report, chosen, v73 }
 * @returns {string}
 */
export function renderReportV74(envelope) {
  if (!envelope || typeof envelope !== 'object' || !envelope.report) {
    return '<p class="v74-status v74-status--error">Dữ liệu báo cáo v7.4 không hợp lệ hoặc bị thiếu.</p>';
  }

  const report = envelope.report;
  const chosen = envelope.chosen || {};
  const v73 = envelope.v73 || {};
  const frozen = report.frozen || {};
  const testFrozen = frozen.test || {};
  const unseenFrozen = frozen.test_unseen_map || {};

  const versionTitle = report.title || 'v7.4';
  const trainedDate = report.trained_date || '11/12/2026';
  const chosenKey = getChosenModelKey(report, chosen);
  const variantVi = humanizeVariant(chosen.variant ?? report.chosen?.variant);
  const seed = chosen.m2_seed ?? report.chosen?.seed;
  const selectedOnVi = humanizeSplit(chosen.selected_on || 'val');
  const reasonVi = humanizeReason(report.chosen?.reason);

  const rawVariant = chosen.variant ?? report.chosen?.variant;
  const valRun = (rawVariant && seed != null)
    ? (chosen.val?.[rawVariant]?.[`s${seed}`] || report.m2_four_runs?.[rawVariant]?.[`s${seed}`] || null)
    : null;

  const chosenMetaBits = [];
  if (variantVi) chosenMetaBits.push(variantVi);
  if (seed != null) chosenMetaBits.push(`hạt giống ${seed}`);
  if (valRun && isNum(valRun.AUROC)) {
    chosenMetaBits.push(`AUROC ${selectedOnVi} ${fmtFixed(valRun.AUROC, 3)}`);
  }
  const chosenPillText = `Đã chọn: ${humanizeModel(chosenKey)}${chosenMetaBits.length ? ` (${chosenMetaBits.join(' · ')})` : ''}`;

  const subText = reasonVi
    ? `Tiêu chí chọn trên tập ${selectedOnVi}: ${reasonVi}.`
    : `Lựa chọn mô hình chỉ thực hiện trên tập ${selectedOnVi}, đóng băng hoàn toàn trước khi chấm kiểm thử.`;

  // Extract M4 induced collision rates across splits.
  const m4Val = report.t021?.B0?.metrics || getM4SplitMetrics(report, 'val');
  const m4Test = getM4SplitMetrics(report, 'test');
  const m4Unseen = getM4SplitMetrics(report, 'test_unseen_map');
  const inducedMain = m4Test?.induced_collision_benign
    ?? m4Val?.induced_collision_benign
    ?? m4Unseen?.induced_collision_benign
    ?? null;

  const cardsHtml = [
    renderAurocCard({
      label: 'AUROC kiểm thử (M2-4D)',
      value: testFrozen.M2?.AUROC,
      v73Value: v73.test_auroc_m2,
      ttcValue: testFrozen.TTC?.AUROC,
      isChosen: chosenKey === 'M2',
    }),
    renderAurocCard({
      label: 'AUROC bản đồ chưa thấy (M2-4D)',
      value: unseenFrozen.M2?.AUROC,
      v73Value: v73.unseen_auroc_m2,
      ttcValue: unseenFrozen.TTC?.AUROC,
      isChosen: chosenKey === 'M2',
    }),
    renderAurocCard({
      label: 'AUROC kiểm thử (M2-hazard)',
      value: testFrozen['M2-hazard']?.AUROC,
      v73Value: v73.test_auroc_m2_hazard,
      ttcValue: testFrozen.TTC?.AUROC,
      isChosen: chosenKey === 'M2-hazard',
    }),
    renderM4Card({
      inducedMain,
      inducedVal: m4Val?.induced_collision_benign,
      inducedTest: m4Test?.induced_collision_benign,
      inducedUnseen: m4Unseen?.induced_collision_benign,
      v73Induced: v73.m4_induced_collision ?? v73.induced_collision_benign,
    }),
  ].join('');

  const tablesHtml = SPLIT_TABLE_META
    .map((meta) => renderSplitTable({
      title: meta.title,
      subtitle: meta.subtitle,
      splitObj: frozen[meta.key] || {},
      modelKeys: PRIMARY_MODELS,
      chosenKey,
    }))
    .join('');

  return `
    <header class="v74-head">
      <div>
        <h2 class="v74-title">Kết quả ${esc(versionTitle)} (huấn luyện ${esc(trainedDate)})</h2>
        <p class="v74-sub">${esc(subText)}</p>
      </div>
      <div class="v74-chosen-pill">${esc(chosenPillText)}</div>
    </header>
    <div class="v74-cards">${cardsHtml}</div>
    <div class="v74-splits">${tablesHtml}</div>
    ${renderExtraVariants(frozen, chosenKey)}
    ${renderDataLine(report, envelope)}
    ${renderHonestNote(report, envelope)}`;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Fetch the v7.4 report envelope and mount the section into `container`.
 * @param {HTMLElement} container
 * @param {{ url?: string, fallbackUrl?: string, data?: object }} [options]
 */
export async function mountReportV74(container, options = {}) {
  if (!container) return;
  if (options.data) {
    container.innerHTML = renderReportV74(options.data);
    return;
  }

  const url = options.url || container.dataset?.src || DEFAULT_ENDPOINT;
  const fallbackUrl = options.fallbackUrl || container.dataset?.fallbackSrc || null;
  container.innerHTML = '<p class="v74-status">Đang tải kết quả v7.4…</p>';

  try {
    const data = await fetchJson(url);
    container.innerHTML = renderReportV74(data);
  } catch (err) {
    if (fallbackUrl && fallbackUrl !== url) {
      try {
        const fallbackData = await fetchJson(fallbackUrl);
        container.innerHTML = renderReportV74(fallbackData);
        return;
      } catch (fallbackErr) {
        container.innerHTML = `<p class="v74-status v74-status--error">Không tải được kết quả v7.4 (${esc(fallbackErr.message)}).</p>`;
        return;
      }
    }
    container.innerHTML = `<p class="v74-status v74-status--error">Không tải được kết quả v7.4 (${esc(err.message)}).</p>`;
  }
}

// Auto-mount when loaded in a browser page containing #report-v74.
if (typeof document !== 'undefined') {
  const autoInit = () => {
    const el = document.getElementById('report-v74');
    if (el && !el.dataset.v74Manual) {
      mountReportV74(el);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoInit, { once: true });
  } else {
    autoInit();
  }
}
