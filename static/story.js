// Predict -> handle -> outcome story of one episode, shared by the desktop (app.js) and the phone (/m). Pure functions over
// the loaded packs; X = { tl, scene, entry, resp, evasionV2, alarmIdx } (the page state). No DOM here.
import { fmt, fmtT, clsVi, gapToEgo } from './symbols.js';

const REASON_VI = {
  'btn<=soft': 'phanh nhẹ là đủ dừng trước điểm xung đột',
  'btn<=1:abs_brake_stops_in_time': 'lúc quyết định, ước tính phanh ABS hết cỡ đủ dừng trước điểm xung đột',
  'btn<=1:marginal_abs_brake_may_not_stop': 'lúc quyết định, phanh ABS hết cỡ chỉ vừa đủ dừng (dư dưới 10 %), có thể vẫn chạm nhẹ nếu vật tới sớm hơn dự đoán',
  'no_admissible_side:max_abs_brake_to_cut_energy': 'không có bên trống để lách, phanh tối đa để giảm lực va chạm',
  p_below_warn: 'rủi ro dưới ngưỡng, giữ làn và tốc độ',
  no_binding_actor: 'không có vật nào cắt đường xe',
};
const reasonVi = (r) => REASON_VI[r] || (r.startsWith('steer') || r.includes('side') ? 'lách sang bên còn trống, kèm phanh' : r);
const VERB = { brake: 'Phanh', brake_hard: 'Phanh gấp', brake_moderate: 'Giảm tốc', brake_light: 'Giảm tốc nhẹ', proceed: 'Giữ nguyên',
  swerve_left: 'Lách trái', swerve_right: 'Lách phải', none: 'Giữ nguyên', yield: 'Nhường đường' };
export const STAGES = [['detect', 'Phát hiện'], ['predict', 'Dự đoán'], ['decide', 'Quyết định'], ['result', 'Kết quả']];
export const kmh0 = (v) => (v == null ? '—' : `${(v * 3.6).toFixed(0)} km/h`);
const ev2Of = (X) => (X.evasionV2?.available && X.evasionV2.evasion_v2?.triggered ? X.evasionV2 : null);

// speed of every LiDAR-seen actor at frame i = difference of its box centre between frame i-1 and i (world frame), the
// same causal estimate the sensor-only models get (demo/sensor_gate.py sensor_feed); absent when not seen at i-1
export function boxSpeeds(frames, i) {
  const out = new Map(), f1 = frames[i], f0 = frames[i - 1];
  if (!f0 || !f1?.ego || !f0.ego || !(f1.t - f0.t > 0)) return out;
  const w = (fr, c) => { const s = Math.sin(fr.ego.yaw), co = Math.cos(fr.ego.yaw); return [fr.ego.x + c[0] * co + c[2] * s, fr.ego.z - c[0] * s + c[2] * co]; };
  const prev = new Map((f0.seen || []).map((a) => [a.id, a]));
  for (const a of f1.seen || []) {
    const b = prev.get(a.id); if (!b) continue;
    const p1 = w(f1, a.c), p0 = w(f0, b.c);
    out.set(a.id, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / (f1.t - f0.t));
  }
  return out;
}

/** Frame index of each stage (null = the episode never reaches it). */
export function computeStory(X) {
  const rows = X.tl.rows, F = X.scene.frames, ev = X.tl.events || [], al = X.alarmIdx;
  const want = al != null ? rows[al].actor_id : X.entry?.meta?.collided_actor_id ?? null;
  const isPred = (r) => r.conflict_point && r.p != null && r.p >= 0.15;
  const pred = rows.find((r) => isPred(r) && (want == null || r.actor_id === want)) || (al != null ? rows[al] : rows.find(isPred)) || null;
  const aid = want ?? pred?.actor_id ?? null;
  let det = null;
  if (aid != null) { const k = F.findIndex((f) => (f.seen || []).some((a) => a.id === aid)); if (k >= 0) det = k; }
  const e2 = ev2Of(X);
  const dec = al != null ? al : e2 ? e2.evasion_v2.from_idx : (X.tl.plans || []).find((p) => p.action && p.action !== 'proceed')?.idx ?? null;
  const resEv = ev.find((e) => e.kind === 'contact') || ev.find((e) => e.kind === 'closest') || ev.find((e) => e.kind === 'stop');
  const res = resEv ? resEv.idx : (dec != null ? Math.min(F.length - 1, dec + 10) : null);
  return { aid, detect: det, predict: pred ? pred.idx : null, decide: dec, result: res };
}

export const sideTxt = (x) => (Math.abs(x) < 0.3 ? 'giữa làn' : `lệch ${Math.abs(x).toFixed(1)} m ${x > 0 ? 'phải' : 'trái'}`);
export function stageText(X, st, k) {
  const rows = X.tl.rows, F = X.scene.frames, ref = X.tl.t_ref;
  if (k === 'detect') {
    if (st.detect == null) return 'chưa thấy vật nguy hiểm';
    const a = F[st.detect].seen.find((x) => x.id === st.aid);
    return `${clsVi(a.cls)} #${a.id}, cách ${gapToEgo(a).toFixed(0)} m · ${fmtT(F[st.detect].t, ref)}`;
  }
  if (k === 'predict') {
    const r = rows[st.predict]; if (!r?.conflict_point) return 'không có xung đột dự đoán';
    const [x, z] = r.conflict_point;
    return `xung đột ${z.toFixed(1)} m phía trước, ${sideTxt(x)} · sau ${r.tta != null ? r.tta.toFixed(1) : '?'} s`;
  }
  if (k === 'decide') {
    if (st.decide == null) return 'không cần can thiệp';
    const e2 = ev2Of(X)?.evasion_v2;
    if (e2) return `${e2.family?.startsWith('brake_swerve') ? 'Phanh + lách' : 'Phanh'}${e2.max_brake_frac != null ? ` · phanh tối đa ${Math.round(e2.max_brake_frac * 100)}%` : ''}`;
    const m4 = X.resp?.m4, reason = m4?.response?.reasons?.[0];
    return `${VERB[m4?.action] || VERB[m4?.response?.action] || 'Phanh'}${reason ? `: ${reasonVi(reason)}` : ''}`;
  }
  const o = outcomeNumbers(X);
  if (!o) return '—';
  return o.act.avoided ? `tránh được, còn cách ${fmt(o.act.gap, 2)} m` : `vẫn chạm, ở ${kmh0(o.act.v)} (không xử lý: ${kmh0(o.keep.v)})`;
}

/** Big numbers of the twin columns: keep = no intervention, act = with handling. null when nothing was simulated. */
export function outcomeNumbers(X) {
  const r = X.resp, ew = ev2Of(X);
  if (!r?.available && ew) {          // closed-loop evasion (this machine) works even when the pack response is absent
    const bf = ew.before || {}, e2 = ew.evasion_v2;
    return { from_t: e2.from_t,
      keep: { gap: X.entry?.min_gap_m ?? null, v: bf.impact_v_kmh != null ? bf.impact_v_kmh / 3.6 : null, avoided: !bf.collided, stop: null, label: 'bản ghi gốc' },
      act: { gap: e2.min_gap_m, v: e2.contact?.v_mps ?? null, avoided: !!e2.avoided, stop: null, label: 'phương án tránh (đóng vòng)' } };
  }
  if (!r?.available) return null;
  const keepV = r.variants.find((v) => v.maneuver === 'keep') || r.variants[r.variants.length - 1];
  const keep = { gap: keepV.min_gap_m, v: keepV.contact?.v_mps, avoided: !keepV.contact, stop: null, label: 'thả ga, không phanh' };
  let act;
  if (ew) act = { gap: ew.evasion_v2.min_gap_m, v: ew.evasion_v2.contact?.v_mps ?? null, avoided: !!ew.evasion_v2.avoided, stop: null, label: 'phương án tránh (đóng vòng)' };
  else {
    const m = r.m4 && r.m4.action !== 'proceed' ? r.m4 : r.variants.find((v) => v.maneuver !== 'keep');
    act = { gap: m.min_gap_m, v: m.contact?.v_mps, avoided: !m.contact, stop: m.stop_dist_m, label: m.key === 'm4' ? 'quyết định của hệ thống' : m.label };
  }
  return { keep, act, from_t: r.from_t };
}

/** HTML of one outcome column (escape is the caller's). */
export function outcomeHTML(x, o, ref, esc) {
  return `<div class="ob"><span class="ol">Khoảng cách nhỏ nhất</span><span class="ov">${x.gap == null ? '—' : `${x.gap.toFixed(2)} m`}</span></div>
    <div class="ob"><span class="ol">${x.avoided ? 'Va chạm' : 'Tốc độ lúc chạm'}</span><span class="ov">${x.avoided ? 'tránh được' : kmh0(x.v)}</span></div>
    <div class="ob"><span class="ol">Quãng phanh</span><span class="ov">${x.stop == null ? '—' : `${x.stop.toFixed(1)} m`}</span></div>
    <p class="small muted out-note">${esc(x.label)}, tính từ ${fmtT(o.from_t, ref)}</p>`;
}
