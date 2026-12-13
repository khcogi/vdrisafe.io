/* VDriSafe /annotate — CVAT Studio Client Logic
 * Preserves 100% API endpoint, method, query param, and JSON payload parity with legacy annotate.html.
 * No fake metrics, no new endpoints, no external dependencies.
 */
(() => {
  "use strict";

  // ==================== APPLICATION STATE ====================
  let SCHEMA = null;
  let SPLITS = null;
  let SUMMARY = null;
  let EP_DATA = null;
  let curFr = 0;
  let timer = null;
  let playSpeed = 1.0;

  let clickMode = "zone";     // "zone" | "actor"
  let bevView = "2d";         // "2d" | "3d"
  let stageLayout = "split";  // "split" | "bev" | "cam"
  let activeInspTab = "form"; // "form" | "actors" | "check"

  let events = [];
  let curEvIdx = 0;
  let undoStack = [];
  let redoStack = [];
  let isDirty = false;

  // 3D perspective camera state (purely for inspecting real frame actors in Ego frame)
  const cam3d = { yaw: 0.34, pitch: 0.44, zoom: 1.0 };
  let lastProj3D = null;
  let hoverBev = null;

  const EMPTY_GUIDE_VI = "Chưa có nhãn nào — chọn một tình huống bên trái để bắt đầu";
  const $ = (id) => document.getElementById(id);

  // ==================== HELPERS ====================
  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function setSaveMsg(text, kind) {
    const el = $("saveMsg");
    if (!el) return;
    el.textContent = text;
    el.className = "save-msg num" + (kind ? " " + kind : "");
  }

  function setDirty(val) {
    isDirty = !!val;
    const badge = $("dirtyBadge");
    if (badge) badge.hidden = !isDirty;
    updateSheetBadge();
  }

  function updateUndoButtons() {
    const u = $("btnUndo");
    const r = $("btnRedo");
    if (u) u.disabled = !EP_DATA || undoStack.length === 0;
    if (r) r.disabled = !EP_DATA || redoStack.length === 0;
  }

  function pushUndo() {
    if (!EP_DATA) return;
    undoStack.push({ events: JSON.stringify(events), curEvIdx });
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
    setDirty(true);
    updateUndoButtons();
  }

  function undo() {
    if (!EP_DATA || undoStack.length === 0) {
      showToast("Không còn bước để hoàn tác");
      return;
    }
    syncFormToEv();
    redoStack.push({ events: JSON.stringify(events), curEvIdx });
    const prev = undoStack.pop();
    events = JSON.parse(prev.events);
    curEvIdx = Math.max(0, Math.min(events.length - 1, prev.curEvIdx));
    setDirty(true);
    updateUndoButtons();
    renderEvTabs();
    loadEvToForm();
    renderFrame();
    showToast("Đã hoàn tác (Ctrl+Z)");
  }

  function redo() {
    if (!EP_DATA || redoStack.length === 0) {
      showToast("Không còn bước để làm lại");
      return;
    }
    syncFormToEv();
    undoStack.push({ events: JSON.stringify(events), curEvIdx });
    const next = redoStack.pop();
    events = JSON.parse(next.events);
    curEvIdx = Math.max(0, Math.min(events.length - 1, next.curEvIdx));
    setDirty(true);
    updateUndoButtons();
    renderEvTabs();
    loadEvToForm();
    renderFrame();
    showToast("Đã làm lại (Ctrl+Y)");
  }

  function blankEvent(i) {
    return {
      event_id: `ev_${i + 1}`,
      milestones: {
        t_precursor_onset: null,
        t_critical: null,
        t_impact_or_min_ttc: null,
        t_resolved: null,
      },
      conflict_zone: {
        frame_idx: curFr,
        ego_x: null,
        ego_z: null,
        radius_m: 2.0,
        cam_u: null,
        cam_v: null,
        cam_w: null,
        cam_h: null,
      },
      risk_actors: [],
      precursors: [],
      triplet: { agent: "", action: "", location: "ego_lane_ahead" },
      severity: "near_miss",
      ideal_handling: {
        primary_action: "caution_decel",
        brake_before_t: null,
        target_decel_mps2: null,
        target_lane_shift_m: 0,
        reason_vi: "",
      },
      notes_vi: "",
    };
  }

  function normalizeEvent(raw, i) {
    const base = blankEvent(i);
    if (!raw || typeof raw !== "object") return base;
    return {
      ...base,
      ...raw,
      event_id: raw.event_id || base.event_id,
      milestones: { ...base.milestones, ...(raw.milestones || {}) },
      conflict_zone: { ...base.conflict_zone, ...(raw.conflict_zone || {}) },
      risk_actors: Array.isArray(raw.risk_actors) ? raw.risk_actors.map((a) => ({ ...a })) : [],
      precursors: Array.isArray(raw.precursors) ? [...raw.precursors] : [],
      triplet: { ...base.triplet, ...(raw.triplet || {}) },
      severity: raw.severity || base.severity,
      ideal_handling: { ...base.ideal_handling, ...(raw.ideal_handling || {}) },
      notes_vi: raw.notes_vi != null ? raw.notes_vi : (raw.ideal_handling && raw.ideal_handling.reason_vi) || "",
    };
  }

  function actorHeightByClass(cls) {
    const c = String(cls || "").toLowerCase();
    if (c.includes("person") || c.includes("ped")) return 1.7;
    if (c.includes("motor") || c.includes("bike") || c.includes("cycle")) return 1.45;
    if (c.includes("bus") || c.includes("truck")) return 2.75;
    return 1.5;
  }

  function actorColor(a, isRisk) {
    if (isRisk) return "#ef4444";
    if (a.cls === "person") return "#f59e0b";
    if (a.cls === "motorcycle") return "#38bdf8";
    return "#22c55e";
  }

  function currentFrameObj() {
    if (!EP_DATA || !Array.isArray(EP_DATA.frames) || !EP_DATA.frames.length) return null;
    const idx = Math.max(0, Math.min(EP_DATA.frames.length - 1, curFr));
    return EP_DATA.frames[idx] || null;
  }

  // ==================== API INITIALIZATION ====================
  async function init() {
    try {
      const [sc, sp, sm] = await Promise.all([
        fetch("/api/v1/annotations/schema").then((r) => {
          if (!r.ok) throw new Error(`schema HTTP ${r.status}`);
          return r.json();
        }),
        fetch("/api/v1/eval/splits").then((r) => {
          if (!r.ok) throw new Error(`splits HTTP ${r.status}`);
          return r.json();
        }),
        fetch("/api/v1/annotations/summary").then((r) => {
          if (!r.ok) throw new Error(`summary HTTP ${r.status}`);
          return r.json();
        }),
      ]);
      SCHEMA = sc || {};
      SPLITS = sp || { splits: {} };
      SUMMARY = sm || { total_episodes: 0, total_events: 0 };

      updateSummaryBadge(SUMMARY);
      fillSelect("f_loc", SCHEMA.locations || []);
      fillSelect("f_sev", SCHEMA.severities || []);
      fillSelect("f_hand", SCHEMA.handlings || []);
      renderSchemaReferences();
      renderEpList();
      renderTimeline();

      const urlEp = new URLSearchParams(location.search).get("ep");
      if (urlEp) {
        $("spSel").value = "all";
        renderEpList();
        await loadEpisode(urlEp);
      }
    } catch (err) {
      $("sumBadge").textContent = "Lỗi kết nối API";
      $("sumBadge").className = "pill warn";
      setSaveMsg("Không tải được dữ liệu máy chủ", "err");
      $("epList").innerHTML = `<div class="ep-empty">Không thể tải danh sách tình huống từ máy chủ (${escHtml(err.message)}).</div>`;
    }
  }

  function updateSummaryBadge(sm) {
    SUMMARY = sm || { total_episodes: 0, total_events: 0 };
    const totalEp = Number(SUMMARY.total_episodes || 0);
    const totalEv = Number(SUMMARY.total_events || 0);
    const badge = $("sumBadge");

    if (totalEp === 0 && totalEv === 0) {
      badge.textContent = "Chưa có nhãn · 0 tập";
      badge.className = "pill warn";
      if ($("emptyTitle")) $("emptyTitle").textContent = EMPTY_GUIDE_VI;
      if ($("inspEmptyMsg")) $("inspEmptyMsg").textContent = EMPTY_GUIDE_VI;
    } else {
      badge.textContent = `Đã gán: ${totalEp} tập · ${totalEv} sự kiện`;
      badge.className = "pill ok";
      if ($("emptyTitle")) $("emptyTitle").textContent = "Chọn một tình huống bên trái để tiếp tục gán nhãn";
      if ($("inspEmptyMsg")) $("inspEmptyMsg").textContent = "Chọn một tình huống bên trái để xem hoặc chỉnh sửa nhãn";
    }
  }

  function fillSelect(id, arr) {
    const el = $(id);
    if (!el) return;
    el.innerHTML = (arr || [])
      .map((o) => `<option value="${escHtml(o.id)}">${escHtml(o.label_vi)}</option>`)
      .join("");
  }

  function renderSchemaReferences() {
    const box = $("schemaRefBox");
    const list = $("schemaRefList");
    const ver = $("schemaVerPill");
    if (!box || !list || !SCHEMA) return;
    const refs = Array.isArray(SCHEMA.references) ? SCHEMA.references : [];
    if (!refs.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (ver) ver.textContent = SCHEMA.schema_version || "v1";
    list.innerHTML = refs.map((r) => `<li>${escHtml(r)}</li>`).join("");
  }

  // ==================== LEFT PANEL: EPISODE LIST ====================
  function allEpisodes() {
    if (!SPLITS || !SPLITS.splits) return [];
    const sp = $("spSel").value;
    if (sp === "all") return Object.values(SPLITS.splits).flat();
    return SPLITS.splits[sp] || [];
  }

  function setAnnFilter(val) {
    $("annFilter").value = val;
    document.querySelectorAll("#annChips .schip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.ann === val);
    });
    renderEpList();
  }

  function renderEpList() {
    const base = allEpisodes();
    const q = $("epSearch").value.trim().toLowerCase();
    const af = $("annFilter").value;

    // Update real counts on status chips for the currently selected split
    let cntYes = 0;
    let cntNo = 0;
    for (const x of base) {
      if (x.annotated) cntYes++;
      else cntNo++;
    }
    if ($("cntAnnAll")) $("cntAnnAll").textContent = base.length;
    if ($("cntAnnYes")) $("cntAnnYes").textContent = cntYes;
    if ($("cntAnnNo")) $("cntAnnNo").textContent = cntNo;

    const items = base.filter((x) => {
      if (af === "yes" && !x.annotated) return false;
      if (af === "no" && x.annotated) return false;
      if (q && !(String(x.id || "").toLowerCase().includes(q) || String(x.map_vi || x.map || "").toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });

    if ($("epCountBadge")) $("epCountBadge").textContent = items.length;

    const el = $("epList");
    el.innerHTML = "";
    if (!items.length) {
      let msg = "Không tìm thấy tình huống phù hợp bộ lọc.";
      if (af === "yes" && cntYes === 0) {
        msg = EMPTY_GUIDE_VI;
      } else if (base.length === 0) {
        msg = "Tập dữ liệu này hiện chưa có tình huống nào.";
      }
      const empty = document.createElement("div");
      empty.className = "ep-empty";
      empty.textContent = msg;
      el.appendChild(empty);
      return;
    }

    for (const it of items) {
      const selected = !!(EP_DATA && EP_DATA.episode && EP_DATA.episode.id === it.id);
      const d = document.createElement("div");
      d.className = "ep-it" + (selected ? " sel" : "") + (it.annotated ? " is-done" : "");
      d.setAttribute("role", "option");
      d.setAttribute("aria-selected", selected ? "true" : "false");
      d.tabIndex = 0;

      const mapLabel = escHtml(it.map_vi || it.map || "-");
      const splitLabel = escHtml(it.split_short_vi || "");
      const statusBadge = it.annotated
        ? `<span class="badge done">✓ ${escHtml(it.n_annotations)}</span>`
        : `<span class="badge todo">Chưa gán</span>`;
      const catBadge = it.category_vi ? `<span class="badge col">${escHtml(it.category_vi)}</span>` : "";

      d.innerHTML = `
        <div class="t">
          <span>${mapLabel}${splitLabel ? " · " + splitLabel : ""}</span>
          <span class="ep-badges">${statusBadge}${catBadge}</span>
        </div>
        <div class="id">${escHtml(it.id)}</div>`;

      d.onclick = () => loadEpisode(it.id);
      d.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          loadEpisode(it.id);
        }
      };
      el.appendChild(d);
    }
  }

  // ==================== EPISODE LOADING ====================
  async function loadEpisode(eid) {
    stopPlay();
    setSaveMsg("Đang tải khung...", "muted");
    let r;
    try {
      r = await fetch(`/api/v1/annotations/${encodeURIComponent(eid)}/frames`);
    } catch (_) {
      setSaveMsg("Lỗi tải tập!", "err");
      showToast("Không thể kết nối máy chủ khi tải tập");
      return;
    }
    if (!r.ok) {
      setSaveMsg("Lỗi tải tập!", "err");
      showToast(`Lỗi tải tình huống (${r.status})`);
      return;
    }

    EP_DATA = await r.json();
    const frames = Array.isArray(EP_DATA.frames) ? EP_DATA.frames : [];
    const maxIdx = Math.max(0, frames.length - 1);

    $("curEpLbl").textContent = EP_DATA.episode.split_short_vi || "-";
    $("epPill").hidden = false;
    $("epPillSplit").textContent = EP_DATA.episode.split_short_vi || "-";
    $("epPillId").textContent = EP_DATA.episode.id || "-";

    $("frSlider").max = maxIdx;
    $("frameJump").max = maxIdx;

    if (EP_DATA.episode.collision_t != null && frames.length > 0) {
      curFr = Math.max(0, Math.min(maxIdx, Math.round(EP_DATA.episode.collision_t * 10) - 10));
    } else {
      curFr = 0;
    }

    if (EP_DATA.annotation && Array.isArray(EP_DATA.annotation.events) && EP_DATA.annotation.events.length) {
      events = EP_DATA.annotation.events.map((ev, i) => normalizeEvent(ev, i));
      setSaveMsg(`Đã nạp nhãn lưu lúc ${EP_DATA.annotation.updated_at}`, "");
    } else {
      events = [blankEvent(0)];
      if (EP_DATA.episode.collision_t != null) {
        events[0].milestones.t_impact_or_min_ttc = +Number(EP_DATA.episode.collision_t).toFixed(1);
      }
      setSaveMsg("Tập mới (chưa lưu)", "muted");
    }

    curEvIdx = 0;
    undoStack = [];
    redoStack = [];
    setDirty(false);
    updateUndoButtons();

    // Switch from empty state to active workspace
    $("emptyStage").hidden = true;
    $("activeStage").hidden = false;
    $("inspectorEmpty").hidden = true;
    $("formBody").hidden = false;
    $("saveBtn").disabled = false;
    $("delBtn").disabled = false;
    if ($("btnMobSaveTop")) $("btnMobSaveTop").disabled = false;

    // Close mobile left drawer so the stage is immediately visible
    closeMobileDrawer();
    updateSheetBadge();
    renderEpList();
    renderEvTabs();
    loadEvToForm();
    renderFrame();
  }

  // ==================== INSPECTOR FORM & EVENT TABS ====================
  function updateSheetBadge() {
    const b = $("sheetBadge");
    if (!b) return;
    if (!EP_DATA) {
      b.textContent = "Chưa chọn tập";
      b.className = "pill sm";
      return;
    }
    const label = `Sự kiện #${curEvIdx + 1}/${events.length}` + (isDirty ? " · Chưa lưu" : "");
    b.textContent = label;
    b.className = "pill sm" + (isDirty ? " warn" : " ok");
  }

  function renderEvTabs() {
    const el = $("evTabs");
    el.innerHTML = "";
    events.forEach((ev, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ev-tab" + (i === curEvIdx ? " active" : "");
      b.textContent = `Sự kiện #${i + 1}`;
      b.onclick = () => {
        syncFormToEv();
        curEvIdx = i;
        renderEvTabs();
        loadEvToForm();
        renderFrame();
      };
      el.appendChild(b);
    });

    const add = document.createElement("button");
    add.type = "button";
    add.className = "ev-tab";
    add.textContent = "+ Thêm sự kiện";
    add.onclick = () => {
      syncFormToEv();
      pushUndo();
      events.push(blankEvent(events.length));
      curEvIdx = events.length - 1;
      renderEvTabs();
      loadEvToForm();
      renderFrame();
    };
    el.appendChild(add);

    if (events.length > 1) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "ev-tab ev-rm";
      rm.textContent = "✕ Xóa sự kiện này";
      rm.onclick = () => {
        syncFormToEv();
        pushUndo();
        events.splice(curEvIdx, 1);
        events.forEach((ev, idx) => { ev.event_id = `ev_${idx + 1}`; });
        curEvIdx = Math.max(0, Math.min(curEvIdx, events.length - 1));
        renderEvTabs();
        loadEvToForm();
        renderFrame();
      };
      el.appendChild(rm);
    }
    updateSheetBadge();
  }

  function renderPrecursorChips() {
    const ev = events[curEvIdx];
    const pc = $("preChips");
    if (!ev || !pc) return;
    const allPre = (SCHEMA && Array.isArray(SCHEMA.precursors)) ? SCHEMA.precursors : [];
    const q = ($("preSearch") ? $("preSearch").value : "").trim().toLowerCase();

    const selectedSet = new Set(ev.precursors || []);
    if ($("preCount")) $("preCount").textContent = `${selectedSet.size} đã chọn`;

    // Group precursors by SCHEMA group preserving schema order
    const groups = new Map();
    for (const p of allPre) {
      if (q && !(String(p.label_vi || "").toLowerCase().includes(q) || String(p.group || "").toLowerCase().includes(q))) {
        continue;
      }
      const gName = p.group || "Khác";
      if (!groups.has(gName)) groups.set(gName, []);
      groups.get(gName).push(p);
    }

    pc.innerHTML = "";
    if (!groups.size) {
      pc.innerHTML = '<div class="muted-txt">Không tìm thấy biểu hiện phù hợp.</div>';
      return;
    }

    for (const [gName, list] of groups.entries()) {
      const wrap = document.createElement("div");
      const lbl = document.createElement("div");
      lbl.className = "chip-grp-lbl";
      lbl.textContent = gName;
      wrap.appendChild(lbl);

      const row = document.createElement("div");
      row.className = "chips";
      for (const p of list) {
        const on = selectedSet.has(p.id);
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip" + (on ? " on" : "");
        b.textContent = p.label_vi;
        b.title = gName;
        b.onclick = () => {
          const curEv = events[curEvIdx];
          if (!curEv) return;
          syncFormToEv();
          pushUndo();
          const ix = curEv.precursors.indexOf(p.id);
          if (ix >= 0) curEv.precursors.splice(ix, 1);
          else curEv.precursors.push(p.id);
          renderPrecursorChips();
          renderValidatorAndPreview();
        };
        row.appendChild(b);
      }
      wrap.appendChild(row);
      pc.appendChild(wrap);
    }
  }

  function loadEvToForm() {
    const ev = events[curEvIdx];
    if (!ev) return;

    $("f_t_pre").value = ev.milestones.t_precursor_onset ?? "";
    $("f_t_crit").value = ev.milestones.t_critical ?? "";
    $("f_t_imp").value = ev.milestones.t_impact_or_min_ttc ?? "";
    $("f_t_res").value = ev.milestones.t_resolved ?? "";

    $("f_ex").value = ev.conflict_zone.ego_x ?? "";
    $("f_ez").value = ev.conflict_zone.ego_z ?? "";
    $("f_rad").value = ev.conflict_zone.radius_m ?? 2.0;
    $("f_fidx").value = ev.conflict_zone.frame_idx ?? curFr;

    $("f_agent").value = ev.triplet.agent || "";
    $("f_action").value = ev.triplet.action || "";
    $("f_loc").value = ev.triplet.location || "ego_lane_ahead";
    $("f_sev").value = ev.severity || "near_miss";

    $("f_hand").value = ev.ideal_handling.primary_action || "caution_decel";
    $("f_bt").value = ev.ideal_handling.brake_before_t ?? "";
    $("f_dec").value = ev.ideal_handling.target_decel_mps2 ?? "";
    $("f_lat").value = ev.ideal_handling.target_lane_shift_m ?? 0;
    $("f_reason").value = ev.ideal_handling.reason_vi || ev.notes_vi || "";

    renderPrecursorChips();
    renderRiskActors();
    updateMilestoneStrip();
    updateCamPinReadout();
    renderValidatorAndPreview();
    updateSheetBadge();
  }

  function renderRiskActorsInto(containerId) {
    const ev = events[curEvIdx];
    const el = $(containerId);
    if (!ev || !el) return;

    if (!ev.risk_actors.length) {
      el.innerHTML = '<div class="muted-txt">Chưa chọn tác nhân. Bấm nút "Chọn trên BEV (A)" rồi bấm vào xe/người trên BEV, hoặc chọn trong mục Vật thể bên dưới.</div>';
      return;
    }

    el.innerHTML = "";
    ev.risk_actors.forEach((ra, i) => {
      const row = document.createElement("div");
      row.className = "actor-row";

      const title = document.createElement("span");
      title.className = "num";
      title.textContent = `#${ra.id} (${ra.cls})`;

      const right = document.createElement("div");
      right.style.cssText = "display:flex;align-items:center;gap:5px;";

      const sel = document.createElement("select");
      sel.innerHTML =
        '<option value="primary">Gây nguy cơ chính</option>' +
        '<option value="occluder">Vật che khuất</option>' +
        '<option value="secondary">Thứ cấp</option>';
      sel.value = ra.role || "primary";
      sel.onchange = () => {
        const curEv = events[curEvIdx];
        if (!curEv || !curEv.risk_actors[i]) return;
        pushUndo();
        curEv.risk_actors[i].role = sel.value;
        renderRiskActors();
        renderValidatorAndPreview();
      };

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "mini-btn";
      rm.textContent = "✕";
      rm.title = "Gỡ tác nhân này";
      rm.onclick = () => {
        const curEv = events[curEvIdx];
        if (!curEv) return;
        pushUndo();
        curEv.risk_actors.splice(i, 1);
        renderRiskActors();
        renderFrame();
        renderValidatorAndPreview();
      };

      right.appendChild(sel);
      right.appendChild(rm);
      row.appendChild(title);
      row.appendChild(right);
      el.appendChild(row);
    });
  }

  function renderRiskActors() {
    const ev = events[curEvIdx];
    if ($("cntActors")) $("cntActors").textContent = ev ? ev.risk_actors.length : 0;
    renderRiskActorsInto("actorList");
    renderRiskActorsInto("actorListFull");
  }

  function syncFormToEv() {
    const ev = events[curEvIdx];
    if (!ev) return;
    const nf = (id) => {
      const v = $(id).value;
      return v === "" ? null : +v;
    };

    ev.milestones.t_precursor_onset = nf("f_t_pre");
    ev.milestones.t_critical = nf("f_t_crit");
    ev.milestones.t_impact_or_min_ttc = nf("f_t_imp");
    ev.milestones.t_resolved = nf("f_t_res");

    ev.conflict_zone.ego_x = nf("f_ex");
    ev.conflict_zone.ego_z = nf("f_ez");
    ev.conflict_zone.radius_m = nf("f_rad") || 2.0;
    ev.conflict_zone.frame_idx = nf("f_fidx");

    ev.triplet.agent = $("f_agent").value.trim();
    ev.triplet.action = $("f_action").value.trim();
    ev.triplet.location = $("f_loc").value;
    ev.severity = $("f_sev").value;

    ev.ideal_handling.primary_action = $("f_hand").value;
    ev.ideal_handling.brake_before_t = nf("f_bt");
    ev.ideal_handling.target_decel_mps2 = nf("f_dec");
    ev.ideal_handling.target_lane_shift_m = nf("f_lat");
    ev.ideal_handling.reason_vi = $("f_reason").value.trim();
    ev.notes_vi = ev.ideal_handling.reason_vi;
  }

  function updateMilestoneStrip() {
    const ev = events[curEvIdx];
    const m = ev ? ev.milestones : {};
    const h = ev ? ev.ideal_handling : {};

    const pairs = [
      ["mBtnOnset", m.t_precursor_onset, "Vào"],
      ["mBtnCrit", m.t_critical, "Tới hạn"],
      ["mBtnImp", m.t_impact_or_min_ttc, "Chạm"],
      ["mBtnRes", m.t_resolved, "Ra"],
      ["mBtnBrake", h.brake_before_t, "Phanh"],
    ];
    for (const [id, val, lbl] of pairs) {
      const btn = $(id);
      if (!btn) continue;
      btn.classList.toggle("set", val != null);
      const kbd = btn.querySelector("kbd");
      const kHtml = kbd ? kbd.outerHTML + " " : "";
      btn.innerHTML = val != null ? `${kHtml}${lbl} <span class="num">${Number(val).toFixed(1)}s</span>` : `${kHtml}${lbl}`;
    }
  }

  function updateCamPinReadout() {
    const ev = events[curEvIdx];
    const hasPin = !!(ev && ev.conflict_zone.cam_u != null && ev.conflict_zone.cam_v != null);
    const uvStr = hasPin
      ? `u=${Number(ev.conflict_zone.cam_u).toFixed(2)}, v=${Number(ev.conflict_zone.cam_v).toFixed(2)}`
      : "-";
    if ($("camUv")) $("camUv").textContent = uvStr;
    if ($("camPinReadout")) $("camPinReadout").textContent = hasPin ? `Ảnh: ${uvStr}` : "Ảnh: -";
    if ($("btnClearCamPin")) $("btnClearCamPin").hidden = !hasPin;
  }

  // Real-time client-side consistency checks (purely derived from user's entered event data)
  function validateCurrentEvents() {
    const issues = [];
    events.forEach((ev, idx) => {
      const tag = events.length > 1 ? `[Sự kiện #${idx + 1}] ` : "";
      const m = ev.milestones || {};
      const cz = ev.conflict_zone || {};
      const ih = ev.ideal_handling || {};

      if (m.t_precursor_onset != null && m.t_critical != null && m.t_precursor_onset > m.t_critical) {
        issues.push({ lv: "err", msg: `${tag}Mốc bắt đầu biểu hiện (${m.t_precursor_onset}s) đang lớn hơn điểm tới hạn (${m.t_critical}s).` });
      }
      if (m.t_critical != null && m.t_impact_or_min_ttc != null && m.t_critical > m.t_impact_or_min_ttc) {
        issues.push({ lv: "err", msg: `${tag}Điểm tới hạn (${m.t_critical}s) đang sau mốc chạm / Min TTC (${m.t_impact_or_min_ttc}s).` });
      }
      if (m.t_precursor_onset != null && m.t_impact_or_min_ttc != null && m.t_precursor_onset > m.t_impact_or_min_ttc) {
        issues.push({ lv: "err", msg: `${tag}Mốc bắt đầu biểu hiện (${m.t_precursor_onset}s) đang sau mốc chạm / Min TTC (${m.t_impact_or_min_ttc}s).` });
      }
      if (m.t_impact_or_min_ttc != null && m.t_resolved != null && m.t_resolved < m.t_impact_or_min_ttc) {
        issues.push({ lv: "warn", msg: `${tag}Mốc hết nguy cơ (${m.t_resolved}s) đang nhỏ hơn mốc chạm / Min TTC (${m.t_impact_or_min_ttc}s).` });
      }
      if (ih.brake_before_t != null && m.t_impact_or_min_ttc != null && ih.brake_before_t > m.t_impact_or_min_ttc) {
        issues.push({ lv: "warn", msg: `${tag}Mốc phải phanh trước (${ih.brake_before_t}s) đang sau mốc chạm (${m.t_impact_or_min_ttc}s).` });
      }
      if (!ev.precursors || !ev.precursors.length) {
        issues.push({ lv: "warn", msg: `${tag}Chưa chọn biểu hiện nguy cơ sớm nào.` });
      }
      if (cz.ego_x == null || cz.ego_z == null) {
        issues.push({ lv: "warn", msg: `${tag}Chưa chấm tọa độ vùng xung đột (x, z) trên bản đồ BEV.` });
      }
      if (!ev.risk_actors || !ev.risk_actors.length) {
        issues.push({ lv: "warn", msg: `${tag}Chưa chọn tác nhân liên quan nào.` });
      }
    });
    return issues;
  }

  function renderValidatorAndPreview() {
    const valList = $("valList");
    const cnt = $("cntCheck");
    const pre = $("jsonPreview");
    if (!EP_DATA) return;

    const issues = validateCurrentEvents();
    const errCount = issues.filter((x) => x.lv === "err").length;

    if (cnt) {
      cnt.textContent = issues.length;
      cnt.className = "tab-cnt num " + (errCount > 0 ? "err" : (issues.length > 0 ? "warn" : "ok"));
    }

    if (valList) {
      if (!issues.length) {
        valList.innerHTML = '<div class="val-row ok">✓ Hồ sơ nhãn đầy đủ và nhất quán về thứ tự mốc thời gian.</div>';
      } else {
        valList.innerHTML = issues
          .map((x) => `<div class="val-row ${x.lv}">${escHtml(x.msg)}</div>`)
          .join("");
      }
    }

    if (pre) {
      pre.textContent = JSON.stringify({ annotator: "owner", events }, null, 2);
    }
  }

  // Global milestone helpers preserved for backward compatibility
  window.capT = (field) => {
    const fr = currentFrameObj();
    if (!fr) return;
    syncFormToEv();
    pushUndo();
    events[curEvIdx].milestones[field] = +Number(fr.t).toFixed(1);
    loadEvToForm();
    renderTimeline();
    const names = {
      t_precursor_onset: "Vào / Bắt đầu biểu hiện",
      t_critical: "Điểm tới hạn",
      t_impact_or_min_ttc: "Chạm / Min TTC",
      t_resolved: "Ra / Hết nguy cơ",
    };
    showToast(`Đã đặt ${names[field] || field} = ${Number(fr.t).toFixed(1)}s`);
  };

  window.capBrakeT = () => {
    const fr = currentFrameObj();
    if (!fr) return;
    syncFormToEv();
    pushUndo();
    events[curEvIdx].ideal_handling.brake_before_t = +Number(fr.t).toFixed(1);
    loadEvToForm();
    renderTimeline();
    showToast(`Đã đặt mốc phanh trước = ${Number(fr.t).toFixed(1)}s`);
  };

  function toggleRiskActor(actor) {
    const ev = events[curEvIdx];
    if (!ev || !actor) return;
    syncFormToEv();
    pushUndo();
    const idx = ev.risk_actors.findIndex((r) => r.id === actor.id);
    if (idx >= 0) {
      ev.risk_actors.splice(idx, 1);
      showToast(`Đã gỡ tác nhân #${actor.id}`);
    } else {
      ev.risk_actors.push({
        id: actor.id,
        cls: actor.cls,
        role: ev.risk_actors.length === 0 ? "primary" : "secondary",
      });
      if (!ev.triplet.agent) ev.triplet.agent = actor.cls;
      showToast(`Đã chọn tác nhân nguy cơ #${actor.id} (${actor.cls})`);
    }
    loadEvToForm();
    renderFrame();
  }

  // ==================== BEV 2D & 3D PERSPECTIVE RENDERER ====================
  function bevTransform(W, H) {
    // Isotropic scale keeping Ego at (W * 0.5, H * 0.82), covering z in [-10m, +48m]
    const scale = Math.min(W / 40, H / 58);
    return {
      sx: (x) => W * 0.5 + x * scale,
      sy: (z) => H * 0.82 - z * scale,
      ix: (px) => (px - W * 0.5) / scale,
      iz: (py) => (H * 0.82 - py) / scale,
      scaleX: scale,
      scaleZ: scale,
    };
  }

  function makeProj3D(W, H) {
    const cx = W * 0.5;
    const cy = H * 0.54;
    const f = Math.min(W, H) * 0.92 * cam3d.zoom;
    const dist = 26 / cam3d.zoom;
    const lookX = 0;
    const lookY = 0.8;
    const lookZ = 12;
    const camX = lookX + dist * Math.sin(cam3d.yaw) * Math.cos(cam3d.pitch);
    const camY = Math.max(2.2, dist * Math.sin(cam3d.pitch));
    const camZ = lookZ - dist * Math.cos(cam3d.yaw) * Math.cos(cam3d.pitch);

    let fx = lookX - camX, fy = lookY - camY, fz = lookZ - camZ;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;

    let rx = fz, ry = 0, rz = -fx;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; rz /= rl;

    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;

    const project = (wx, wy, wz) => {
      const dx = wx - camX, dy = wy - camY, dz = wz - camZ;
      const zc = dx * fx + dy * fy + dz * fz;
      if (zc <= 0.35) return null;
      const xc = dx * rx + dy * ry + dz * rz;
      const yc = dx * ux + dy * uy + dz * uz;
      return { u: cx + (xc / zc) * f, v: cy - (yc / zc) * f, zc };
    };

    const unprojectGround = (u, v) => {
      const xn = (u - cx) / f;
      const yn = (cy - v) / f;
      const dx = fx + xn * rx + yn * ux;
      const dy = fy + xn * ry + yn * uy;
      const dz = fz + xn * rz + yn * uz;
      if (dy >= -1e-4) return null;
      const s = -camY / dy;
      if (s <= 0 || s > 180) return null;
      return { x: camX + s * dx, z: camZ + s * dz };
    };

    return { project, unprojectGround };
  }

  function quad3D(ctx, P, pts, fill, stroke, lw = 1) {
    const pr = pts.map(([x, y, z]) => P.project(x, y, z));
    if (pr.some((p) => !p)) return;
    ctx.beginPath();
    ctx.moveTo(pr[0].u, pr[0].v);
    for (let i = 1; i < pr.length; i++) ctx.lineTo(pr[i].u, pr[i].v);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
  }

  function drawSpeedHud(ctx, cx, cy, R, speedMps) {
    const v = Number(speedMps || 0);
    const kmh = v * 3.6;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15, 21, 32, 0.88)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
    ctx.stroke();

    const a0 = Math.PI * 0.75;
    const a1 = Math.PI * 2.25;
    ctx.beginPath();
    ctx.arc(cx, cy, R - 6, a0, a1);
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineCap = "round";
    ctx.stroke();

    const aCur = a0 + Math.min(1, Math.max(0, kmh / 80)) * (a1 - a0);
    ctx.beginPath();
    ctx.arc(cx, cy, R - 6, a0, aCur);
    ctx.strokeStyle = "#38bdf8";
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(aCur) * (R - 12), cy + Math.sin(aCur) * (R - 12));
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = "#f8fafc";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fillStyle = "#38bdf8";
    ctx.fill();

    ctx.font = "700 13px Consolas, monospace";
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(kmh.toFixed(0), cx, cy + 12);
    ctx.font = "600 8px system-ui, sans-serif";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("km/h", cx, cy + 22);
    ctx.restore();
  }

  function renderBev2D(ctx, W, H, fr, ev) {
    const tf = bevTransform(W, H);
    ctx.fillStyle = "#0f1520";
    ctx.fillRect(0, 0, W, H);

    // Distance rings centered on Ego (15m, 30m, 45m)
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    for (const r of [15, 30, 45]) {
      ctx.beginPath();
      ctx.arc(tf.sx(0), tf.sy(0), r * tf.scaleX, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Rectangular metric grid (z: -10..50m, x: -20..20m)
    ctx.strokeStyle = "#1c2638";
    ctx.lineWidth = 1;
    for (let z = -10; z <= 50; z += 10) {
      const y = tf.sy(z);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      ctx.fillStyle = "#64748b";
      ctx.font = "10px Consolas, monospace";
      ctx.fillText(z + "m", 6, y - 3);
    }
    for (let x = -20; x <= 20; x += 5) {
      const px = tf.sx(x);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
      ctx.stroke();
    }

    // Ego forward corridor
    ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
    ctx.fillRect(tf.sx(-1.2), tf.sy(45), tf.sx(1.2) - tf.sx(-1.2), tf.sy(0) - tf.sy(45));
    ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
    ctx.strokeRect(tf.sx(-1.2), tf.sy(45), tf.sx(1.2) - tf.sx(-1.2), tf.sy(0) - tf.sy(45));

    // Real frame actors
    const riskIds = new Set((ev ? ev.risk_actors : []).map((a) => a.id));
    for (const a of (fr.actors || [])) {
      const cx = tf.sx(a.x);
      const cy = tf.sy(a.z);
      const w = Math.max(7, (a.w || 0.8) * tf.scaleX);
      const l = Math.max(9, (a.l || 1.8) * tf.scaleZ);
      const isRisk = riskIds.has(a.id);
      const col = actorColor(a, isRisk);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a.yaw || 0);
      ctx.fillStyle = col + "44";
      ctx.strokeStyle = col;
      ctx.lineWidth = isRisk ? 2.5 : 1.5;
      ctx.fillRect(-w / 2, -l / 2, w, l);
      ctx.strokeRect(-w / 2, -l / 2, w, l);
      ctx.restore();

      // Velocity arrow
      if ((a.spd || 0) > 0.3) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(tf.sx(a.x + (a.vx || 0) * 0.8), tf.sy(a.z + (a.vz || 0) * 0.8));
        ctx.stroke();
      }

      ctx.fillStyle = isRisk ? "#fecaca" : "#e2e8f0";
      ctx.font = (isRisk ? "bold " : "") + "10px Consolas, monospace";
      ctx.fillText(`#${a.id}`, cx + 6, cy - 4);
    }

    // Ego vehicle at origin (0, 0)
    const ew = 1.85 * tf.scaleX;
    const el = 4.5 * tf.scaleZ;
    ctx.fillStyle = "rgba(56, 189, 248, 0.32)";
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.fillRect(tf.sx(0) - ew / 2, tf.sy(0) - el / 2, ew, el);
    ctx.strokeRect(tf.sx(0) - ew / 2, tf.sy(0) - el / 2, ew, el);
    ctx.fillStyle = "#bae6fd";
    ctx.font = "bold 9.5px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("EGO", tf.sx(0), tf.sy(0) + 3);
    ctx.textAlign = "left";

    // Marked Conflict Zone
    if (ev && ev.conflict_zone.ego_x != null && ev.conflict_zone.ego_z != null) {
      const cx = tf.sx(ev.conflict_zone.ego_x);
      const cy = tf.sy(ev.conflict_zone.ego_z);
      const rr = Math.max(6, (ev.conflict_zone.radius_m || 2.0) * tf.scaleX);
      ctx.fillStyle = "rgba(239, 68, 68, 0.22)";
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#fecaca";
      ctx.font = "bold 10.5px Consolas, monospace";
      ctx.fillText("VỊ TRÍ XUNG ĐỘT", cx + rr + 5, cy + 4);
    }

    // Hover crosshair
    if (hoverBev) {
      const hx = tf.sx(hoverBev.ex);
      const hy = tf.sy(hoverBev.ez);
      ctx.save();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, 0); ctx.lineTo(hx, H);
      ctx.moveTo(0, hy); ctx.lineTo(W, hy);
      ctx.stroke();
      ctx.restore();
    }

    // Compact real Ego speed badge (bottom-left)
    const spd = Number(fr.ego && fr.ego.speed != null ? fr.ego.speed : 0);
    ctx.fillStyle = "rgba(15, 21, 32, 0.85)";
    ctx.fillRect(8, H - 30, 122, 22);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.3)";
    ctx.strokeRect(8, H - 30, 122, 22);
    ctx.fillStyle = "#38bdf8";
    ctx.font = "bold 11px Consolas, monospace";
    ctx.fillText(`${(spd * 3.6).toFixed(0)} km/h (${spd.toFixed(1)} m/s)`, 14, H - 15);
  }

  function renderBev3D(ctx, W, H, fr, ev) {
    ctx.fillStyle = "#0b1019";
    ctx.fillRect(0, 0, W, H);

    const P = makeProj3D(W, H);
    lastProj3D = P;

    // Ground grid & LiDAR concentric range rings
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    for (const r of [15, 30, 45]) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const p = P.project(Math.cos(a) * r, 0.02, Math.sin(a) * r);
        if (!p) { started = false; continue; }
        if (!started) { ctx.moveTo(p.u, p.v); started = true; }
        else ctx.lineTo(p.u, p.v);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(51, 65, 85, 0.45)";
    for (let z = -10; z <= 50; z += 10) {
      const a = P.project(-20, 0, z), b = P.project(20, 0, z);
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.u, a.v); ctx.lineTo(b.u, b.v); ctx.stroke(); }
    }
    for (let x = -20; x <= 20; x += 5) {
      const a = P.project(x, 0, -10), b = P.project(x, 0, 50);
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.u, a.v); ctx.lineTo(b.u, b.v); ctx.stroke(); }
    }

    // Ego swept corridor
    quad3D(
      ctx,
      P,
      [[-1.2, 0.02, 0], [1.2, 0.02, 0], [1.2, 0.02, 45], [-1.2, 0.02, 45]],
      "rgba(56, 189, 248, 0.1)",
      "rgba(56, 189, 248, 0.35)",
      1
    );

    const riskIds = new Set((ev ? ev.risk_actors : []).map((a) => a.id));

    // Painter's depth-sorted list of real actors + Ego
    const drawList = [
      ...(fr.actors || []).map((a) => ({
        x: a.x || 0,
        z: a.z || 0,
        w: a.w || 0.8,
        l: a.l || 1.8,
        h: actorHeightByClass(a.cls),
        yaw: a.yaw || 0,
        id: a.id,
        cls: a.cls,
        spd: a.spd || 0,
        isEgo: false,
        isRisk: riskIds.has(a.id),
      })),
      { x: 0, z: 0, w: 1.85, l: 4.5, h: 1.5, yaw: 0, id: "EGO", cls: "ego", spd: Number(fr.ego?.speed || 0), isEgo: true, isRisk: false },
    ].sort((a, b) => {
      const pa = P.project(a.x, 0.5, a.z);
      const pb = P.project(b.x, 0.5, b.z);
      return (pb ? pb.zc : 999) - (pa ? pa.zc : 999);
    });

    for (const a of drawList) {
      const hw = a.w * 0.5;
      const hl = a.l * 0.5;
      const c = Math.cos(a.yaw || 0);
      const s = Math.sin(a.yaw || 0);
      const localCorners = [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]];
      const base = localCorners.map(([lx, lz]) => [a.x + lx * c - lz * s, 0, a.z + lx * s + lz * c]);
      const top = base.map(([wx, , wz]) => [wx, a.h, wz]);

      const col = a.isEgo ? "#38bdf8" : actorColor(a, a.isRisk);
      const fillSide = a.isEgo ? "rgba(56, 189, 248, 0.25)" : col + "36";
      const fillTop = a.isEgo ? "rgba(186, 230, 253, 0.45)" : col + "55";
      const lw = a.isEgo || a.isRisk ? 1.8 : 1.2;

      quad3D(ctx, P, base, "rgba(0, 0, 0, 0.35)", col, lw);
      quad3D(ctx, P, [base[0], base[1], top[1], top[0]], fillSide, col, lw);
      quad3D(ctx, P, [base[2], base[3], top[3], top[2]], fillSide, col, lw);
      quad3D(ctx, P, [base[1], base[2], top[2], top[1]], fillSide, col, lw);
      quad3D(ctx, P, [base[3], base[0], top[0], top[3]], fillSide, col, lw);
      quad3D(ctx, P, top, fillTop, col, lw);

      if (!a.isEgo) {
        const lp = P.project(a.x, a.h + 0.5, a.z);
        if (lp && lp.zc < 58) {
          const txt = `#${a.id} · ${(a.spd * 3.6).toFixed(0)} km/h`;
          ctx.font = "600 10px Consolas, monospace";
          const tw = ctx.measureText(txt).width;
          ctx.fillStyle = a.isRisk ? "rgba(185, 28, 28, 0.9)" : "rgba(15, 23, 42, 0.82)";
          ctx.fillRect(lp.u - tw / 2 - 4, lp.v - 8, tw + 8, 15);
          ctx.fillStyle = "#f8fafc";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(txt, lp.u, lp.v);
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
        }
      }
    }

    // 3D Conflict Zone ground ring & pin
    if (ev && ev.conflict_zone.ego_x != null && ev.conflict_zone.ego_z != null) {
      const gx = ev.conflict_zone.ego_x;
      const gz = ev.conflict_zone.ego_z;
      const rad = ev.conflict_zone.radius_m || 2.0;
      ctx.save();
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 24; i++) {
        const ang = (i / 24) * Math.PI * 2;
        const q = P.project(gx + Math.cos(ang) * rad, 0.04, gz + Math.sin(ang) * rad);
        if (!q) continue;
        if (!started) { ctx.moveTo(q.u, q.v); started = true; }
        else ctx.lineTo(q.u, q.v);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(239, 68, 68, 0.25)";
      ctx.fill();
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2;
      ctx.stroke();

      const p0 = P.project(gx, 0.04, gz);
      const pt = P.project(gx, 2.2, gz);
      if (p0 && pt) {
        ctx.beginPath();
        ctx.moveTo(p0.u, p0.v);
        ctx.lineTo(pt.u, pt.v);
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.u, pt.v, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ef4444";
        ctx.fill();

        const lbl = "VỊ TRÍ XUNG ĐỘT";
        ctx.font = "bold 10px Consolas, monospace";
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.fillRect(pt.u - tw / 2 - 5, pt.v - 23, tw + 10, 16);
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 1;
        ctx.strokeRect(pt.u - tw / 2 - 5, pt.v - 23, tw + 10, 16);
        ctx.fillStyle = "#fecaca";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, pt.u, pt.v - 15);
      }
      ctx.restore();
    }

    // Automotive circular speedometer HUD using real fr.ego.speed
    const spd = Number(fr.ego && fr.ego.speed != null ? fr.ego.speed : 0);
    drawSpeedHud(ctx, 50, H - 50, 38, spd);
  }

  // ==================== FRAME RENDERING ====================
  function renderFrameActorList(fr, ev) {
    const el = $("actList");
    if (!el) return;
    const actors = Array.isArray(fr.actors) ? fr.actors : [];
    const egoX = Number(fr.ego && fr.ego.x != null ? fr.ego.x : 0);
    const egoZ = Number(fr.ego && fr.ego.z != null ? fr.ego.z : 0);
    const riskIds = new Set((ev ? ev.risk_actors : []).map((r) => r.id));

    if ($("bevActorCount")) $("bevActorCount").textContent = `${actors.length} vật thể`;
    if ($("frameActorsBadge")) $("frameActorsBadge").textContent = actors.length;

    if (!actors.length) {
      el.innerHTML = '<div class="muted-txt">Không có vật thể nào trong khung hiện tại.</div>';
      return;
    }

    const sorted = actors.slice().sort(
      (p, q) => Math.hypot((p.x || 0) - egoX, (p.z || 0) - egoZ) - Math.hypot((q.x || 0) - egoX, (q.z || 0) - egoZ)
    );

    el.innerHTML = "";
    for (const a of sorted) {
      const dist = Math.hypot((a.x || 0) - egoX, (a.z || 0) - egoZ);
      const kmh = ((a.spd || 0) * 3.6).toFixed(0);
      const isRisk = riskIds.has(a.id);

      const row = document.createElement("div");
      row.className = "f-actor-row" + (isRisk ? " is-risk" : "");
      row.innerHTML = `
        <div class="f-actor-info">
          <span class="f-actor-top num">#${escHtml(a.id)} · ${escHtml(a.cls)}</span>
          <span class="f-actor-sub num">${kmh} km/h · cách ${dist.toFixed(1)} m</span>
        </div>`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn";
      btn.textContent = isRisk ? "✓ Đã chọn" : "+ Nguy cơ";
      btn.onclick = () => toggleRiskActor(a);
      row.appendChild(btn);
      el.appendChild(row);
    }
  }

  function renderFrame() {
    const fr = currentFrameObj();
    if (!fr) {
      renderTimeline();
      return;
    }

    const total = EP_DATA.frames.length;
    $("frSlider").value = curFr;
    if (document.activeElement !== $("frameJump")) $("frameJump").value = curFr;

    const egoSpd = fr.ego && fr.ego.speed != null ? fr.ego.speed : 0;
    $("frReadout").textContent = `f=${curFr}/${total - 1} · t=${Number(fr.t).toFixed(1)}s · v=${egoSpd}m/s`;

    const ev = events[curEvIdx];
    renderFrameActorList(fr, ev);

    // Camera image & pin
    const img = $("camImg");
    const stage = $("camStage");
    const noCam = $("noCamTxt");
    const pin = $("camPin");
    if (EP_DATA.episode.has_camera) {
      const nextSrc = `/api/v1/episodes/${encodeURIComponent(EP_DATA.episode.id)}/frames/${curFr}/camera.jpg`;
      noCam.style.display = "none";
      img.style.display = "block";
      if (stage) stage.classList.remove("no-img");
      if (img.getAttribute("data-src") !== nextSrc) {
        img.setAttribute("data-src", nextSrc);
        img.src = nextSrc;
      }
    } else {
      img.style.display = "none";
      img.removeAttribute("data-src");
      if (stage) stage.classList.add("no-img");
      noCam.style.display = "block";
      noCam.textContent = "Tập này chỉ có dữ liệu LiDAR (chọn Demo có Cam hoặc Dashcam thật để xem ảnh Camera).";
    }

    if (ev && ev.conflict_zone.cam_u != null && ev.conflict_zone.cam_v != null) {
      pin.style.display = "block";
      pin.style.left = ev.conflict_zone.cam_u * 100 + "%";
      pin.style.top = ev.conflict_zone.cam_v * 100 + "%";
    } else {
      pin.style.display = "none";
    }
    updateCamPinReadout();

    // BEV / 3D Canvas rendering (HiDPI aware)
    renderBevCanvas();

    renderTimeline();
  }

  function renderBevCanvas() {
    const fr = currentFrameObj();
    if (!fr) return;
    const ev = events[curEvIdx];
    const cv = $("bevCv");
    const wrap = $("bevWrap");
    if (!cv || !wrap || $("paneBev").hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    if (W <= 0 || H <= 0) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (bevView === "3d") renderBev3D(ctx, W, H, fr, ev);
    else renderBev2D(ctx, W, H, fr, ev);
  }

  // ==================== BOTTOM EVENT TRACK TIMELINE ====================
  function timelineBounds() {
    const cv = $("tlCanvas");
    const wrap = $("tlTrackWrap");
    const lbl = wrap ? wrap.querySelector(".tl-track-labels") : null;
    const W = cv ? cv.clientWidth : 0;
    const H = cv ? cv.clientHeight : 0;
    const L = (lbl ? lbl.offsetWidth : 98) + 8;
    const R = Math.max(L + 10, W - 12);
    return { W, H, L, R, span: R - L };
  }

  function tlCss(name, fb) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
  }
  window.addEventListener("vdrisafe-theme-change", () => { if (typeof renderTimeline === "function") renderTimeline(); });
  function renderTimeline() {
    const cv = $("tlCanvas");
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const { W, H, L, R, span } = timelineBounds();
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }

    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Light studio canvas backdrop
    ctx.fillStyle = tlCss("--chrome", "#ffffff");
    ctx.fillRect(0, 0, W, H);

    // Row divider
    const midY = Math.round(H * 0.52);
    ctx.strokeStyle = tlCss("--line", "#e2e8f0");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(L - 8, midY);
    ctx.lineTo(W, midY);
    ctx.stroke();

    if (!EP_DATA || !Array.isArray(EP_DATA.frames) || !EP_DATA.frames.length) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "11px system-ui, sans-serif";
      ctx.fillText("Chưa mở tình huống — rãnh sự kiện & tốc độ Ego sẽ hiển thị tại đây", L + 6, midY - 12);
      return;
    }

    const frames = EP_DATA.frames;
    const n = frames.length;
    const maxIdx = Math.max(1, n - 1);
    const t0 = Number(frames[0].t || 0);
    const t1 = Number(frames[n - 1].t || 0);
    const tSpan = t1 > t0 ? t1 - t0 : maxIdx * 0.1;

    const xOfFrame = (fi) => L + (Math.max(0, Math.min(maxIdx, fi)) / maxIdx) * span;
    const xOfTime = (tVal) => {
      const frac = Math.max(0, Math.min(1, (Number(tVal) - t0) / Math.max(0.001, tSpan)));
      return L + frac * span;
    };

    // Subtle second ticks
    const secStep = tSpan > 20 ? 5 : (tSpan > 8 ? 2 : 1);
    ctx.strokeStyle = tlCss("--line", "#f1f5f9");
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px Consolas, monospace";
    for (let ts = Math.ceil(t0); ts <= t1; ts += secStep) {
      const tx = xOfTime(ts);
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, H);
      ctx.stroke();
      ctx.fillText(`${ts}s`, tx + 2, 10);
    }

    // Simulation collision reference line (if provided by episode metadata)
    if (EP_DATA.episode && EP_DATA.episode.collision_t != null) {
      const cx = xOfTime(EP_DATA.episode.collision_t);
      ctx.save();
      ctx.strokeStyle = "rgba(220, 38, 38, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, H);
      ctx.stroke();
      ctx.restore();
    }

    // Track 1: All event intervals (highlight active event)
    events.forEach((ev, idx) => {
      const m = ev.milestones || {};
      const active = idx === curEvIdx;
      const tStart = m.t_precursor_onset ?? m.t_critical ?? m.t_impact_or_min_ttc;
      const tEnd = m.t_resolved ?? m.t_impact_or_min_ttc ?? m.t_critical ?? tStart;
      if (tStart != null && tEnd != null) {
        const x1 = xOfTime(Math.min(tStart, tEnd));
        const x2 = Math.max(x1 + 6, xOfTime(Math.max(tStart, tEnd)));
        ctx.fillStyle = active ? "rgba(0, 87, 168, 0.16)" : "rgba(100, 116, 139, 0.12)";
        ctx.fillRect(x1, 13, x2 - x1, midY - 18);
        ctx.strokeStyle = active ? "#0057a8" : "#94a3b8";
        ctx.lineWidth = active ? 1.5 : 1;
        ctx.strokeRect(x1, 13, x2 - x1, midY - 18);
      }
    });

    // Track 1: Active event milestone pins
    const curEv = events[curEvIdx];
    if (curEv) {
      const pins = [
        { t: curEv.milestones.t_precursor_onset, col: "#d97706", tag: "I" },
        { t: curEv.milestones.t_critical, col: "#ea580c", tag: "2" },
        { t: curEv.milestones.t_impact_or_min_ttc, col: "#dc2626", tag: "3" },
        { t: curEv.milestones.t_resolved, col: "#0f766e", tag: "O" },
        { t: curEv.ideal_handling.brake_before_t, col: "#7c3aed", tag: "B" },
      ];
      for (const p of pins) {
        if (p.t == null) continue;
        const px = xOfTime(p.t);
        ctx.fillStyle = p.col;
        ctx.fillRect(px - 1.5, 11, 3, midY - 14);
        ctx.beginPath();
        ctx.arc(px, 12, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Track 2: Real Ego speed sparkline v(t)
    let maxV = 5;
    for (const f of frames) {
      const v = Number(f.ego && f.ego.speed != null ? f.ego.speed : 0);
      if (v > maxV) maxV = v;
    }
    const baseY = H - 5;
    const plotH = Math.max(10, H - midY - 10);

    ctx.beginPath();
    ctx.moveTo(xOfFrame(0), baseY);
    for (let i = 0; i < n; i++) {
      const v = Number(frames[i].ego && frames[i].ego.speed != null ? frames[i].ego.speed : 0);
      ctx.lineTo(xOfFrame(i), baseY - (v / maxV) * plotH);
    }
    ctx.lineTo(xOfFrame(n - 1), baseY);
    ctx.closePath();
    ctx.fillStyle = "rgba(2, 132, 199, 0.14)";
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = Number(frames[i].ego && frames[i].ego.speed != null ? frames[i].ego.speed : 0);
      const x = xOfFrame(i);
      const y = baseY - (v / maxV) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#0284c7";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Track 2: Conflict zone frame diamond marker
    if (curEv && curEv.conflict_zone.ego_x != null && curEv.conflict_zone.ego_z != null && curEv.conflict_zone.frame_idx != null) {
      const dx = xOfFrame(curEv.conflict_zone.frame_idx);
      const dy = midY + (H - midY) * 0.5;
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.moveTo(dx, dy - 5);
      ctx.lineTo(dx + 5, dy);
      ctx.lineTo(dx, dy + 5);
      ctx.lineTo(dx - 5, dy);
      ctx.closePath();
      ctx.fill();
    }

    // Playhead
    const phX = xOfFrame(curFr);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(phX - 1, 0, 2, H);
    ctx.fillStyle = "#0057a8";
    ctx.beginPath();
    ctx.moveTo(phX - 5, 0);
    ctx.lineTo(phX + 5, 0);
    ctx.lineTo(phX, 6);
    ctx.closePath();
    ctx.fill();
  }

  // ==================== SAVE & DELETE API FLOWS ====================
  async function saveNow() {
    if (!EP_DATA) return;
    syncFormToEv();
    setSaveMsg("Đang lưu...", "muted");
    let r;
    try {
      r = await fetch(`/api/v1/annotations/${encodeURIComponent(EP_DATA.episode.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ annotator: "owner", events }),
      });
    } catch (_) {
      setSaveMsg("Lỗi khi lưu!", "err");
      showToast("Lỗi mạng khi lưu nhãn");
      return;
    }
    if (!r.ok) {
      setSaveMsg("Lỗi khi lưu!", "err");
      showToast(`Lưu thất bại (HTTP ${r.status})`);
      return;
    }

    const res = await r.json();
    setDirty(false);
    setSaveMsg(`Đã lưu (${res.total_annotated_episodes} tập) · ${res.annotation.updated_at}`, "");
    showToast("Đã lưu nhãn thành công");

    try {
      const [sp, sm] = await Promise.all([
        fetch("/api/v1/eval/splits").then((x) => x.json()),
        fetch("/api/v1/annotations/summary").then((x) => x.json()),
      ]);
      SPLITS = sp;
      updateSummaryBadge(sm);
      renderEpList();
    } catch (_) {
      // Save already succeeded; keep current list if refresh fails
    }
  }

  async function deleteNow() {
    if (!EP_DATA || !confirm("Xóa toàn bộ nhãn tay của tình huống này?")) return;
    try {
      const r = await fetch(`/api/v1/annotations/${encodeURIComponent(EP_DATA.episode.id)}`, { method: "DELETE" });
      if (!r.ok) {
        setSaveMsg("Lỗi khi xóa nhãn!", "err");
        return;
      }
    } catch (_) {
      setSaveMsg("Lỗi khi xóa nhãn!", "err");
      return;
    }

    events = [blankEvent(0)];
    curEvIdx = 0;
    undoStack = [];
    redoStack = [];
    setDirty(false);
    updateUndoButtons();
    renderEvTabs();
    loadEvToForm();
    renderFrame();
    setSaveMsg("Đã xóa nhãn", "muted");
    showToast("Đã xóa nhãn của tình huống này");

    try {
      const [sp, sm] = await Promise.all([
        fetch("/api/v1/eval/splits").then((x) => x.json()),
        fetch("/api/v1/annotations/summary").then((x) => x.json()),
      ]);
      SPLITS = sp;
      updateSummaryBadge(sm);
      renderEpList();
    } catch (_) {
      // Ignore refresh failure after delete
    }
  }

  // ==================== VIEWPORT MODES & PLAYBACK ====================
  function setMode(m) {
    clickMode = m;
    $("modeZoneBtn").classList.toggle("active", m === "zone");
    $("modeActorBtn").classList.toggle("active", m === "actor");
    $("bevMode").textContent = m === "zone" ? "Chế độ: Đặt vùng xung đột" : "Chế độ: Chọn tác nhân nguy cơ";
    if ($("bevHint")) {
      $("bevHint").textContent =
        bevView === "3d"
          ? (m === "zone" ? "Kéo xoay 3D · Cuộn zoom · Bấm mặt đường đặt vùng xung đột" : "Kéo xoay 3D · Cuộn zoom · Bấm gần vật thể để chọn tác nhân")
          : (m === "zone" ? "Bấm trên mặt bằng đặt vùng xung đột · J/K bước khung" : "Bấm vào xe/người để chọn hoặc bỏ chọn tác nhân nguy cơ");
    }
  }

  function setBevView(v) {
    bevView = v;
    $("view2dBtn").classList.toggle("active", v === "2d");
    $("view3dBtn").classList.toggle("active", v === "3d");
    document.querySelectorAll("#bevViewSeg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.bevView === v);
    });
    $("bevCv").classList.toggle("mode-3d", v === "3d");
    setMode(clickMode);
    renderFrame();
  }

  function setStageLayout(lay) {
    stageLayout = lay;
    $("laySplitBtn").classList.toggle("active", lay === "split");
    $("layBevBtn").classList.toggle("active", lay === "bev");
    $("layCamBtn").classList.toggle("active", lay === "cam");

    const grid = $("activeStage");
    $("paneBev").hidden = lay === "cam";
    $("paneCam").hidden = lay === "bev";
    grid.classList.toggle("single-pane", lay !== "split");
    renderFrame();
  }

  function setInspectorTab(tabName) {
    activeInspTab = tabName;
    document.querySelectorAll(".itab").forEach((btn) => {
      const on = btn.dataset.itab === tabName;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".ipane").forEach((p) => {
      p.classList.toggle("active", p.id === "ipane-" + tabName);
    });
    if (tabName === "check") {
      syncFormToEv();
      renderValidatorAndPreview();
    }
  }

  function stopPlay() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    $("playBtn").textContent = "Chạy";
  }

  function startPlay() {
    if (!EP_DATA || !EP_DATA.frames || !EP_DATA.frames.length) return;
    stopPlay();
    $("playBtn").textContent = "Dừng";
    const intervalMs = Math.max(30, Math.round(120 / playSpeed));
    timer = setInterval(() => {
      if (!EP_DATA || !EP_DATA.frames.length) { stopPlay(); return; }
      curFr = (curFr + 1) % EP_DATA.frames.length;
      renderFrame();
    }, intervalMs);
  }

  function stepFrame(delta) {
    if (!EP_DATA || !EP_DATA.frames || !EP_DATA.frames.length) return;
    stopPlay();
    curFr = Math.max(0, Math.min(EP_DATA.frames.length - 1, curFr + delta));
    renderFrame();
  }

  // ==================== OVERLAYS: HELP POPOVER, MOBILE DRAWER & BOTTOM SHEET ====================
  function updateBackdrop() {
    const drawerOpen = $("colEpisodes").classList.contains("drawer-open");
    const sheetOpen = $("colInspector").classList.contains("sheet-open");
    $("drawerBackdrop").hidden = !(drawerOpen || sheetOpen);
  }

  function openMobileDrawer() {
    closeBottomSheet();
    $("colEpisodes").classList.add("drawer-open");
    updateBackdrop();
  }

  function closeMobileDrawer() {
    $("colEpisodes").classList.remove("drawer-open");
    updateBackdrop();
  }

  function openBottomSheet() {
    closeMobileDrawer();
    $("colInspector").classList.add("sheet-open");
    $("sheetHandle").setAttribute("aria-expanded", "true");
    $("btnSheetToggle").textContent = "Thu gọn ▼";
    updateBackdrop();
  }

  function closeBottomSheet() {
    $("colInspector").classList.remove("sheet-open");
    $("sheetHandle").setAttribute("aria-expanded", "false");
    $("btnSheetToggle").textContent = "Mở rộng ▲";
    updateBackdrop();
  }

  function toggleBottomSheet() {
    if ($("colInspector").classList.contains("sheet-open")) closeBottomSheet();
    else openBottomSheet();
  }

  function setHelpOpen(open) {
    const pop = $("kbdPopover");
    if (!pop) return;
    pop.hidden = !open;
    const val = open ? "true" : "false";
    if ($("btnHelpTop")) $("btnHelpTop").setAttribute("aria-expanded", val);
    if ($("btnHelpBottom")) $("btnHelpBottom").setAttribute("aria-expanded", val);
  }

  // ==================== CANVAS INTERACTIONS ====================
  // 2D BEV + 3D Orbit & Click
  let drag3 = false;
  let moved3 = false;
  let lx3 = 0;
  let ly3 = 0;

  function applyBevGroundClick(ex, ez) {
    const fr = currentFrameObj();
    if (!fr) return;
    const x = +Number(ex).toFixed(2);
    const z = +Number(ez).toFixed(2);
    $("bevCoords").textContent = `x=${x}m, z=${z}m`;
    syncFormToEv();
    const ev = events[curEvIdx];
    if (!ev) return;

    if (clickMode === "zone") {
      pushUndo();
      ev.conflict_zone.ego_x = x;
      ev.conflict_zone.ego_z = z;
      ev.conflict_zone.frame_idx = curFr;
      loadEvToForm();
      renderFrame();
      showToast(`Đã đặt vùng xung đột (${x}m, ${z}m)`);
    } else {
      let best = null;
      let bd = 4.0;
      for (const a of (fr.actors || [])) {
        const d = Math.hypot((a.x || 0) - x, (a.z || 0) - z);
        if (d < bd) { bd = d; best = a; }
      }
      if (best) {
        toggleRiskActor(best);
      } else {
        showToast("Không có vật thể nào trong bán kính 4 m quanh điểm bấm");
      }
    }
  }

  $("bevCv").addEventListener("pointerdown", (e) => {
    if (bevView !== "3d") return;
    drag3 = true;
    moved3 = false;
    lx3 = e.clientX;
    ly3 = e.clientY;
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag3 || bevView !== "3d") return;
    const dx = e.clientX - lx3;
    const dy = e.clientY - ly3;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved3 = true;
    lx3 = e.clientX;
    ly3 = e.clientY;
    cam3d.yaw += dx * 0.008;
    cam3d.pitch = Math.max(0.14, Math.min(1.38, cam3d.pitch + dy * 0.006));
    renderBevCanvas();
  });

  window.addEventListener("pointerup", () => { drag3 = false; });

  $("bevCv").addEventListener("wheel", (e) => {
    if (bevView !== "3d") return;
    e.preventDefault();
    cam3d.zoom = Math.max(0.55, Math.min(2.4, cam3d.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
    renderBevCanvas();
  }, { passive: false });

  $("bevCv").addEventListener("mousemove", (e) => {
    if (!EP_DATA || bevView !== "2d") return;
    const rect = $("bevCv").getBoundingClientRect();
    const tf = bevTransform(rect.width, rect.height);
    const ex = +tf.ix(e.clientX - rect.left).toFixed(2);
    const ez = +tf.iz(e.clientY - rect.top).toFixed(2);
    hoverBev = { ex, ez };
    $("bevCoords").textContent = `x=${ex}m, z=${ez}m`;
    renderBevCanvas();
  });

  $("bevCv").addEventListener("mouseleave", () => {
    if (hoverBev) {
      hoverBev = null;
      renderBevCanvas();
    }
  });

  $("bevCv").addEventListener("click", (e) => {
    if (!EP_DATA) return;
    const rect = $("bevCv").getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (bevView === "3d") {
      if (moved3 || !lastProj3D) return;
      const pt = lastProj3D.unprojectGround(px, py);
      if (pt) applyBevGroundClick(pt.x, pt.z);
    } else {
      const tf = bevTransform(rect.width, rect.height);
      applyBevGroundClick(tf.ix(px), tf.iz(py));
    }
  });

  // Camera click to pin (u, v)
  $("camBox").addEventListener("click", (e) => {
    if (!EP_DATA) return;
    const hasCam = !!(EP_DATA.episode && EP_DATA.episode.has_camera && $("camImg").style.display !== "none");
    const targetRect = hasCam && $("camStage").getBoundingClientRect().width > 10
      ? $("camStage").getBoundingClientRect()
      : e.currentTarget.getBoundingClientRect();
    const u = +Math.max(0, Math.min(1, (e.clientX - targetRect.left) / targetRect.width)).toFixed(3);
    const v = +Math.max(0, Math.min(1, (e.clientY - targetRect.top) / targetRect.height)).toFixed(3);
    syncFormToEv();
    pushUndo();
    events[curEvIdx].conflict_zone.cam_u = u;
    events[curEvIdx].conflict_zone.cam_v = v;
    events[curEvIdx].conflict_zone.frame_idx = curFr;
    renderFrame();
    renderValidatorAndPreview();
    showToast(`Đã chấm vị trí ảnh (u=${u.toFixed(2)}, v=${v.toFixed(2)})`);
  });

  $("camImg").addEventListener("load", () => {
    if (!EP_DATA || !EP_DATA.episode.has_camera) return;
    $("noCamTxt").style.display = "none";
    $("camImg").style.display = "block";
    if ($("camStage")) $("camStage").classList.remove("no-img");
  });

  $("camImg").addEventListener("error", () => {
    if (!EP_DATA || !EP_DATA.episode.has_camera) return;
    $("camImg").style.display = "none";
    if ($("camStage")) $("camStage").classList.add("no-img");
    $("noCamTxt").style.display = "block";
    $("noCamTxt").textContent = "Không tải được ảnh camera cho khung hình này.";
  });

  $("btnClearCamPin").addEventListener("click", () => {
    if (!EP_DATA) return;
    syncFormToEv();
    pushUndo();
    events[curEvIdx].conflict_zone.cam_u = null;
    events[curEvIdx].conflict_zone.cam_v = null;
    renderFrame();
    renderValidatorAndPreview();
  });

  // Bottom Timeline Scrub (Pointer Events for mouse + mobile touch)
  let scrubbingTl = false;
  function scrubTimelineAt(clientX) {
    if (!EP_DATA || !EP_DATA.frames || !EP_DATA.frames.length) return;
    const rect = $("tlCanvas").getBoundingClientRect();
    const { L, span } = timelineBounds();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left - L) / Math.max(10, span)));
    curFr = Math.round(frac * (EP_DATA.frames.length - 1));
    renderFrame();
  }

  $("tlCanvas").addEventListener("pointerdown", (e) => {
    if (!EP_DATA) return;
    scrubbingTl = true;
    stopPlay();
    scrubTimelineAt(e.clientX);
  });
  window.addEventListener("pointermove", (e) => {
    if (scrubbingTl) scrubTimelineAt(e.clientX);
  });
  window.addEventListener("pointerup", () => { scrubbingTl = false; });

  // ==================== UI EVENT WIRING ====================
  $("modeZoneBtn").onclick = () => setMode("zone");
  $("modeActorBtn").onclick = () => setMode("actor");
  $("btnPickOnBev").onclick = () => { setMode("actor"); closeBottomSheet(); showToast("Chế độ chọn tác nhân: bấm vào xe/người trên BEV"); };
  $("btnPickOnBev2").onclick = () => { setMode("actor"); closeBottomSheet(); showToast("Chế độ chọn tác nhân: bấm vào xe/người trên BEV"); };

  $("view2dBtn").onclick = () => setBevView("2d");
  $("view3dBtn").onclick = () => setBevView("3d");
  document.querySelectorAll("#bevViewSeg button").forEach((b) => {
    b.onclick = () => setBevView(b.dataset.bevView);
  });

  $("laySplitBtn").onclick = () => setStageLayout("split");
  $("layBevBtn").onclick = () => setStageLayout("bev");
  $("layCamBtn").onclick = () => setStageLayout("cam");
  $("btnReset3d").onclick = () => {
    cam3d.yaw = 0.34;
    cam3d.pitch = 0.44;
    cam3d.zoom = 1.0;
    renderBevCanvas();
    showToast("Đã đặt lại góc nhìn 3D");
  };

  $("btnToggleLeft").onclick = () => {
    $("studioBody").classList.toggle("left-collapsed");
    setTimeout(() => renderFrame(), 200);
  };
  $("btnMobEpisodes").onclick = openMobileDrawer;
  $("btnEmptyOpenEps").onclick = openMobileDrawer;
  $("btnCloseEpisodes").onclick = closeMobileDrawer;
  $("drawerBackdrop").onclick = () => {
    closeMobileDrawer();
    closeBottomSheet();
  };

  // Bottom sheet click + touch swipe
  let sheetTouchY = null;
  $("sheetHandle").addEventListener("click", (e) => {
    if (e.target && e.target.closest("#btnSheetToggle")) return;
    toggleBottomSheet();
  });
  $("btnSheetToggle").addEventListener("click", toggleBottomSheet);
  $("sheetHandle").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleBottomSheet();
    }
  });
  $("sheetHandle").addEventListener("touchstart", (e) => {
    if (e.touches && e.touches.length) sheetTouchY = e.touches[0].clientY;
  }, { passive: true });
  $("sheetHandle").addEventListener("touchend", (e) => {
    if (sheetTouchY == null || !e.changedTouches || !e.changedTouches.length) return;
    const dy = e.changedTouches[0].clientY - sheetTouchY;
    sheetTouchY = null;
    if (dy < -28) openBottomSheet();
    else if (dy > 28) closeBottomSheet();
  }, { passive: true });

  // Inspector tabs
  document.querySelectorAll(".itab").forEach((b) => {
    b.onclick = () => setInspectorTab(b.dataset.itab);
  });

  // Left filters
  $("spSel").onchange = renderEpList;
  $("annFilter").onchange = () => setAnnFilter($("annFilter").value);
  $("epSearch").oninput = renderEpList;
  document.querySelectorAll("#annChips .schip").forEach((btn) => {
    btn.onclick = () => setAnnFilter(btn.dataset.ann);
  });

  // Precursor filter
  $("preSearch").oninput = renderPrecursorChips;

  // Milestone quick buttons
  document.querySelectorAll("[data-cap-t]").forEach((btn) => {
    btn.onclick = () => window.capT(btn.dataset.capT);
  });
  $("mBtnBrake").onclick = () => window.capBrakeT();
  $("btnCapBrake").onclick = () => window.capBrakeT();

  // Save / Delete / Undo / Redo
  $("saveBtn").onclick = saveNow;
  if ($("btnMobSaveTop")) $("btnMobSaveTop").onclick = saveNow;
  $("delBtn").onclick = deleteNow;
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;

  // Transport controls
  $("playBtn").onclick = () => {
    if (!EP_DATA) return;
    if (timer) stopPlay();
    else startPlay();
  };
  $("firstBtn").onclick = () => { if (!EP_DATA) return; stopPlay(); curFr = 0; renderFrame(); };
  $("lastBtn").onclick = () => { if (!EP_DATA || !EP_DATA.frames.length) return; stopPlay(); curFr = EP_DATA.frames.length - 1; renderFrame(); };
  $("prev10Btn").onclick = () => stepFrame(-10);
  $("next10Btn").onclick = () => stepFrame(10);
  $("prevBtn").onclick = () => stepFrame(-1);
  $("nextBtn").onclick = () => stepFrame(1);
  $("frSlider").oninput = (e) => {
    if (!EP_DATA) return;
    stopPlay();
    curFr = +e.target.value;
    renderFrame();
  };
  $("frameJump").onchange = (e) => {
    if (!EP_DATA || !EP_DATA.frames.length) return;
    stopPlay();
    curFr = Math.max(0, Math.min(EP_DATA.frames.length - 1, Math.round(+e.target.value || 0)));
    renderFrame();
  };
  $("speedSel").onchange = (e) => {
    playSpeed = Number(e.target.value) || 1;
    if (timer) startPlay();
  };

  // Live form input syncing (snapshots pre-edit state on focus for accurate Undo/Redo)
  const formFieldIds = [
    "f_t_pre", "f_t_crit", "f_t_imp", "f_t_res",
    "f_ex", "f_ez", "f_rad", "f_fidx",
    "f_agent", "f_action", "f_loc", "f_sev",
    "f_hand", "f_bt", "f_dec", "f_lat", "f_reason",
  ];
  for (const id of formFieldIds) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener("focus", () => {
      if (!EP_DATA) return;
      syncFormToEv();
      el.dataset.undoSnap = JSON.stringify(events);
    });
    el.addEventListener("change", () => {
      if (!EP_DATA) return;
      const beforeSnap = el.dataset.undoSnap;
      syncFormToEv();
      const afterSnap = JSON.stringify(events);
      if (beforeSnap && beforeSnap !== afterSnap) {
        undoStack.push({ events: beforeSnap, curEvIdx });
        if (undoStack.length > 40) undoStack.shift();
        redoStack = [];
        setDirty(true);
        updateUndoButtons();
      }
      el.dataset.undoSnap = afterSnap;
      updateMilestoneStrip();
      renderBevCanvas();
      renderTimeline();
      renderValidatorAndPreview();
    });
    el.addEventListener("input", () => {
      if (!EP_DATA) return;
      syncFormToEv();
      setDirty(true);
      updateMilestoneStrip();
      if (id === "f_ex" || id === "f_ez" || id === "f_rad") renderBevCanvas();
      else renderTimeline();
      renderValidatorAndPreview();
    });
  }

  // Help popover wiring
  $("btnHelpTop").onclick = (e) => {
    e.stopPropagation();
    setHelpOpen($("kbdPopover").hidden);
  };
  $("btnHelpBottom").onclick = (e) => {
    e.stopPropagation();
    setHelpOpen($("kbdPopover").hidden);
  };
  $("btnCloseHelp").onclick = () => setHelpOpen(false);
  document.addEventListener("click", (e) => {
    const pop = $("kbdPopover");
    if (!pop || pop.hidden) return;
    if (pop.contains(e.target) || e.target.closest("#btnHelpTop") || e.target.closest("#btnHelpBottom")) return;
    setHelpOpen(false);
  });

  // ==================== KEYBOARD SHORTCUTS ====================
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement ? document.activeElement.tagName : "";
    const inEditable = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || (document.activeElement && document.activeElement.isContentEditable);
    const k = e.key.toLowerCase();

    if ((e.ctrlKey || e.metaKey) && k === "s") {
      e.preventDefault();
      saveNow();
      return;
    }

    if (inEditable) {
      if (e.key === "Escape") document.activeElement.blur();
      return;
    }

    if (e.key === "Escape") {
      setHelpOpen(false);
      closeMobileDrawer();
      closeBottomSheet();
      return;
    }

    if (e.key === "?" || (e.shiftKey && e.key === "/")) {
      e.preventDefault();
      setHelpOpen($("kbdPopover").hidden);
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      if (k === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (k === "y") { e.preventDefault(); redo(); return; }
      return;
    }
    if (e.altKey) return;

    if (!EP_DATA) return;

    if (e.code === "Space") { e.preventDefault(); $("playBtn").click(); }
    else if (k === "j" || e.key === "ArrowLeft") { e.preventDefault(); stepFrame(-1); }
    else if (k === "k" || e.key === "ArrowRight") { e.preventDefault(); stepFrame(1); }
    else if (e.key === "[") { e.preventDefault(); stepFrame(-10); }
    else if (e.key === "]") { e.preventDefault(); stepFrame(10); }
    else if (k === "i" || e.key === "1") { e.preventDefault(); window.capT("t_precursor_onset"); }
    else if (e.key === "2") { e.preventDefault(); window.capT("t_critical"); }
    else if (e.key === "3") { e.preventDefault(); window.capT("t_impact_or_min_ttc"); }
    else if (k === "o" || e.key === "4") { e.preventDefault(); window.capT("t_resolved"); }
    else if (k === "b") { e.preventDefault(); window.capBrakeT(); }
    else if (k === "p") { e.preventDefault(); setMode("zone"); showToast("Chế độ: Đặt vùng xung đột (P)"); }
    else if (k === "a") { e.preventDefault(); setMode("actor"); showToast("Chế độ: Chọn tác nhân nguy cơ (A)"); }
    else if (e.key === "0") { e.preventDefault(); $("btnReset3d").click(); }
    else if (k === "s") { e.preventDefault(); saveNow(); }
  });

  // ==================== RESPONSIVE CANVAS RESIZE ====================
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (EP_DATA) renderBevCanvas();
      renderTimeline();
    });
    if ($("bevWrap")) ro.observe($("bevWrap"));
    if ($("tlTrackWrap")) ro.observe($("tlTrackWrap"));
  }
  window.addEventListener("resize", () => {
    if (window.innerWidth > 960) {
      closeMobileDrawer();
      closeBottomSheet();
    }
    if (EP_DATA) renderBevCanvas();
    renderTimeline();
  });

  // Boot
  setMode("zone");
  init();
})();
