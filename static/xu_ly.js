(function () {
  "use strict";

  // SVG viewport layout constants (40 m longitudinal x 20 m lateral around ego).
  const SVG_NS = "http://www.w3.org/2000/svg";
  const VIEW_W = 400;
  const VIEW_H = 200;
  const RANGE_BACK_M = 8;
  const RANGE_AHEAD_M = 32;
  const RANGE_LON_M = RANGE_BACK_M + RANGE_AHEAD_M;
  const RANGE_LAT_M = 10;
  const RANGE_WID_M = RANGE_LAT_M * 2;
  const GRID_STEP_M = 5;
  const EGO_LEN_M = 4.5;
  const EGO_WID_M = 1.9;
  const NEXT_BEST_LIMIT = 2;
  const TOP_ACTORS_LIMIT = 3;
  const LABEL_STACK_STEP = 12;
  const LABEL_MIN_Y = 12;
  const LABEL_MAX_Y = VIEW_H - 6;
  const LABEL_CHAR_W = 6;
  const LABEL_PAD_X = 4;

  // Default reference relative speed (m/s) when config JSON omits v_ref.
  const DEFAULT_SEVERITY_V_REF_MPS = 8;

  // Relative backend endpoints (served by demo/web/server.py).
  const API_CONFIG_URL = "/api/v1/xu-ly/config";
  const API_CASES_URL = "/api/v1/xu-ly/cases";
  const API_CASE_BASE = "/api/v1/xu-ly/cases/";

  // Vietnamese fallback labels when a class is absent from class_weights.
  const FALLBACK_CLASS_LABELS = {
    person: "Người đi bộ",
    bicycle: "Xe đạp",
    motorcycle: "Xe máy",
    tricycle: "Xe ba gác",
    car: "Ô tô",
    van: "Xe van",
    truck: "Xe tải",
    bus: "Xe buýt",
    ambulance: "Xe cứu thương",
    hazard: "Chướng ngại",
    dog: "Chó",
    cow: "Bò",
    buffalo: "Trâu",
    animal: "Động vật chung"
  };

  // Per-class Vietnamese handling rules used when config JSON has placeholder identifiers.
  const CLASS_RULE_FALLBACKS = {
    person: "Ưu tiên tránh cao nhất; nhường khi người quay mặt ra đường trong 25 m",
    bicycle: "Tránh mạnh, cần đồng thuận dự đoán cao",
    motorcycle: "Tránh mạnh, cần đồng thuận dự đoán cao",
    tricycle: "Tránh theo rủi ro",
    car: "Tránh theo rủi ro",
    van: "Tránh theo rủi ro",
    truck: "Tránh theo rủi ro",
    bus: "Tránh theo rủi ro",
    ambulance: "Tránh theo rủi ro",
    hazard: "Tránh theo rủi ro"
  };

  // Vietnamese display names for decision_mode and chosen action enums.
  const ACTION_ENUM_LABELS = {
    keep_watch: "Theo dõi",
    proceed: "Đi tiếp",
    passthrough: "Giữ nguyên",
    keep: "Giữ nguyên",
    cruise: "Giữ hành trình",
    hold: "Giữ nguyên",
    go: "Đi tiếp",
    brake: "Phanh",
    brake_soft: "Phanh nhẹ",
    brake_light: "Phanh nhẹ",
    slow_down: "Giảm tốc",
    slow: "Giảm tốc",
    brake_medium: "Phanh vừa",
    brake_mid: "Phanh vừa",
    brake_moderate: "Phanh vừa",
    brake_hard: "Phanh mạnh",
    brake_full: "Phanh mạnh",
    full_brake: "Phanh mạnh",
    emergency_brake: "Phanh gấp",
    avoid: "Tránh va chạm",
    mitigate: "Giảm thiệt hại",
    yield: "Nhường đường",
    stop: "Dừng",
    none: "Không can thiệp",
    off: "Không can thiệp"
  };

  // Vietnamese labels for case map and category metadata enums.
  const MAP_LABELS = {
    urban: "đô thị",
    alley: "hẻm",
    suburban: "ngoại ô",
    highway: "quốc lộ",
    intersection: "ngã tư",
    rural: "nông thôn"
  };

  const CATEGORY_LABELS = {
    collision: "va chạm",
    near_miss: "suýt va chạm",
    safe: "an toàn"
  };

  const state = {
    usingStatic: false,
    config: null,
    classLabels: new Map(),
    cases: [],
    caseData: null,
    staticCaseData: null,
    frameIndex: 0
  };

  const els = {};

  function byId(id) {
    return document.getElementById(id);
  }

  function isFiniteNum(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function hasValue(value) {
    return value !== null && value !== undefined && String(value).trim() !== "";
  }

  function clamp(val, lo, hi) {
    return Math.min(hi, Math.max(lo, val));
  }

  function formatNumber(value, decimals) {
    if (!isFiniteNum(value)) {
      return "—";
    }
    const d = typeof decimals === "number" ? decimals : 2;
    return new Intl.NumberFormat("vi-VN", {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    }).format(value);
  }

  function formatTrimmed(value, maxDecimals) {
    if (!isFiniteNum(value)) {
      return "—";
    }
    const maxD = typeof maxDecimals === "number" ? maxDecimals : 2;
    return new Intl.NumberFormat("vi-VN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxD
    }).format(value);
  }

  function formatPercent(fraction) {
    if (!isFiniteNum(fraction)) {
      return "—";
    }
    return new Intl.NumberFormat("vi-VN", {
      style: "percent",
      minimumFractionDigits: 0,
      maximumFractionDigits: 1
    }).format(fraction);
  }

  function formatSeconds(value, decimals) {
    if (!isFiniteNum(value)) {
      return "—";
    }
    const d = typeof decimals === "number" ? decimals : 1;
    return formatNumber(value, d) + " s";
  }

  function formatSpeed(value) {
    if (!isFiniteNum(value)) {
      return "—";
    }
    return formatNumber(value, 1) + " m/s";
  }

  function normalizeText(str) {
    return String(str || "")
      .normalize("NFC")
      .trim()
      .toLowerCase();
  }

  function formatDecimalDotsToCommas(text) {
    return String(text)
      .replace(/(\(\d+\.\d+),\s*(\d+\.\d+\))/g, function (_m, a, b) {
        return a.replace(".", ",") + "; " + b.replace(".", ",");
      })
      .replace(/(^|[^\w.])(\d+)\.(\d+)(?!\.\d)/g, "$1$2,$3");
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

  function showError(message) {
    if (!els.error) {
      return;
    }
    if (!message) {
      els.error.textContent = "";
      els.error.hidden = true;
      return;
    }
    els.error.textContent = message;
    els.error.hidden = false;
  }

  function setSourceNote(text) {
    if (!els.pagePill) {
      return;
    }
    if (!text) {
      els.pagePill.textContent = "Cách xe xử lý";
      els.pagePill.className = "pill live";
      return;
    }
    els.pagePill.textContent = "Cách xe xử lý · " + text;
    els.pagePill.className = "pill warn";
  }

  function isSafeRelativeUrl(url) {
    if (typeof url !== "string") {
      return false;
    }
    const trimmed = url.trim();
    if (!trimmed) {
      return false;
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) {
      return false;
    }
    return true;
  }

  async function fetchJson(url) {
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error("HTTP " + resp.status + " (" + url + ")");
    }
    return resp.json();
  }

  function getClassLabel(cls) {
    if (!hasValue(cls)) {
      return "—";
    }
    const key = String(cls);
    if (state.classLabels.has(key)) {
      return state.classLabels.get(key);
    }
    const low = normalizeText(key);
    if (Object.prototype.hasOwnProperty.call(FALLBACK_CLASS_LABELS, low)) {
      return FALLBACK_CLASS_LABELS[low];
    }
    return key;
  }

  function formatActorId(actorId) {
    if (!hasValue(actorId)) {
      return "—";
    }
    const raw = String(actorId).trim();
    if (raw.startsWith("#")) {
      return raw;
    }
    return /^\d+$/.test(raw) ? "#" + raw : raw;
  }

  function mapEnumLabel(raw) {
    if (!hasValue(raw)) {
      return { text: "—", unknown: false };
    }
    const str = String(raw).trim();
    const key = normalizeText(str);
    if (Object.prototype.hasOwnProperty.call(ACTION_ENUM_LABELS, key)) {
      return { text: ACTION_ENUM_LABELS[key], unknown: false };
    }
    if (key === "swerve" || key.startsWith("swerve_")) {
      if (key.startsWith("swerve_l_") || key.startsWith("swerve_left") || key === "swerve_l") {
        return { text: "Lách trái", unknown: false };
      }
      if (key.startsWith("swerve_r_") || key.startsWith("swerve_right") || key === "swerve_r") {
        return { text: "Lách phải", unknown: false };
      }
      return { text: "Lách", unknown: false };
    }
    return { text: str, unknown: true };
  }

  function setEnumField(el, mapped) {
    if (!el) {
      return;
    }
    clearNode(el);
    if (mapped.unknown) {
      el.appendChild(createEl("span", "raw-enum", mapped.text));
    } else {
      el.textContent = mapped.text;
    }
  }

  /* ---- Section 1: 6-step decision chain ---- */
  function isAnimalChainStep(step) {
    if (!step) {
      return false;
    }
    const id = normalizeText(step.id);
    const label = normalizeText(step.label);
    return id === "animal" || id === "animals" || label.indexOf("động vật") !== -1;
  }

  function tryParseCandidateSpecList(detail) {
    if (typeof detail !== "string") {
      return null;
    }
    const trimmed = detail.trim();
    if (!trimmed.startsWith("[")) {
      return null;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every(function (item) {
          return item && typeof item === "object" && typeof item.name === "string";
        })
      ) {
        return parsed;
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function summarizeCandidateSpecs(list) {
    const brakes = [];
    const shifts = [];
    list.forEach(function (item) {
      if (isFiniteNum(item.brake_pct) && item.brake_pct > 0 && brakes.indexOf(item.brake_pct) === -1) {
        brakes.push(item.brake_pct);
      }
      if (isFiniteNum(item.lat_shift_m) && item.lat_shift_m !== 0) {
        const mag = Math.abs(item.lat_shift_m);
        if (shifts.indexOf(mag) === -1) {
          shifts.push(mag);
        }
      }
    });
    brakes.sort(function (a, b) {
      return a - b;
    });
    shifts.sort(function (a, b) {
      return a - b;
    });

    const parts = [];
    if (brakes.length === 1) {
      parts.push("phanh " + formatTrimmed(brakes[0], 1) + " %");
    } else if (brakes.length > 1) {
      parts.push(
        "phanh " +
          formatTrimmed(brakes[0], 1) +
          "–" +
          formatTrimmed(brakes[brakes.length - 1], 1) +
          " %"
      );
    }
    if (shifts.length > 0) {
      parts.push(
        "lách " +
          shifts
            .map(function (s) {
              return "±" + formatTrimmed(s, 2);
            })
            .join(" / ") +
          " m"
      );
    }
    return parts.join(" · ");
  }

  function formatChainDetailText(detail) {
    if (!hasValue(detail)) {
      return "—";
    }
    const cleaned = String(detail)
      .replace(/\bCùng\s+LiveBrain\s*:/g, "Mô hình dự đoán:")
      .replace(/\bLiveBrain\b/g, "bộ dự đoán")
      .replace(/\bfront_of_head\b/g, "vượt trước đầu")
      .replace(/\bbehind_rear\b/g, "vượt sau đuôi")
      .replace(/\bgeneric\b/g, "chung");
    return formatDecimalDotsToCommas(cleaned);
  }

  function findPhysicsValueByPattern(physicsRows, pattern) {
    if (!Array.isArray(physicsRows)) {
      return null;
    }
    for (let i = 0; i < physicsRows.length; i += 1) {
      const row = physicsRows[i];
      if (!row || !hasValue(row.item)) {
        continue;
      }
      if (pattern.test(String(row.item))) {
        if (isFiniteNum(row.python) || Array.isArray(row.python)) {
          return row.python;
        }
        if (isFiniteNum(row.unity) || Array.isArray(row.unity)) {
          return row.unity;
        }
      }
    }
    return null;
  }

  function buildPhysicsMetricSummary(physicsRows) {
    const parts = [];
    const sysDelay = findPhysicsValueByPattern(physicsRows, /độ trễ hệ thống/i);
    if (isFiniteNum(sysDelay)) {
      parts.push("trễ " + formatTrimmed(sysDelay, 2) + " s");
    }
    const steerDelay = findPhysicsValueByPattern(physicsRows, /trễ đánh lái/i);
    if (isFiniteNum(steerDelay)) {
      parts.push("lái " + formatTrimmed(steerDelay, 2) + " s");
    }
    const grip = findPhysicsValueByPattern(physicsRows, /hệ số bám mặc định/i);
    if (Array.isArray(grip) || isFiniteNum(grip)) {
      parts.push("bám " + formatPhysicsValue(grip).text);
    }
    return parts.join(" · ");
  }

  function buildCommandMetricSummary(physicsRows) {
    const brakeT90 = findPhysicsValueByPattern(physicsRows, /phanh.*t90/i);
    if (isFiniteNum(brakeT90)) {
      return "phanh lên 90 % trong " + formatTrimmed(brakeT90, 2) + " s";
    }
    return "";
  }

  function findChainStep(items, idList) {
    for (let i = 0; i < items.length; i += 1) {
      const id = normalizeText(items[i] && items[i].id);
      if (idList.indexOf(id) !== -1) {
        return items[i];
      }
    }
    return null;
  }

  function buildSixStepChain(chain, physicsRows) {
    const rawItems = Array.isArray(chain) ? chain : [];
    const nonAnimal = rawItems.filter(function (step) {
      return step && !isAnimalChainStep(step);
    });

    const sensorStep = findChainStep(nonAnimal, ["sensor", "sensors", "perception"]);
    const predictStep = findChainStep(nonAnimal, ["predict", "prediction", "forecast"]);
    const planStep = findChainStep(nonAnimal, ["plan", "candidates", "options"]);
    const simStep = findChainStep(nonAnimal, ["simulate", "physics", "rollout", "sim"]);
    const scoreStep = findChainStep(nonAnimal, ["score", "risk", "eval"]);
    const cmdStep = findChainStep(nonAnimal, ["command", "unity", "control", "act", "output"]);

    // If backend already sends 6 non-animal steps including simulate & command, preserve them.
    if (nonAnimal.length === 6 && simStep && cmdStep) {
      return nonAnimal.map(function (step) {
        const specList = tryParseCandidateSpecList(step.detail);
        if (specList) {
          return {
            id: step.id || "plan",
            title: formatTrimmed(specList.length, 0) + " phương án",
            detail: "Giữ nguyên, phanh nhiều mức và lách trái / phải kết hợp phanh.",
            metric: summarizeCandidateSpecs(specList)
          };
        }
        return {
          id: step.id || "",
          title: step.label || step.id || "—",
          detail: formatChainDetailText(step.detail),
          metric: hasValue(step.metric) ? formatChainDetailText(step.metric) : ""
        };
      });
    }

    const specList = planStep ? tryParseCandidateSpecList(planStep.detail) : null;
    const planTitle = specList
      ? formatTrimmed(specList.length, 0) + " phương án"
      : (planStep && planStep.label) || "15 phương án";
    const planDetail = specList
      ? "Giữ nguyên, phanh nhiều mức và lách trái / phải kết hợp phanh."
      : formatChainDetailText(planStep ? planStep.detail : null);
    const planMetric = specList ? summarizeCandidateSpecs(specList) : "";

    return [
      {
        id: (sensorStep && sensorStep.id) || "sensor",
        title: (sensorStep && sensorStep.label) || "Cảm biến",
        detail: sensorStep
          ? formatChainDetailText(sensorStep.detail)
          : "LiDAR và camera thu nhận vật thể, ước lượng vận tốc từ chuỗi khung.",
        metric: ""
      },
      {
        id: (predictStep && predictStep.id) || "predict",
        title: (predictStep && predictStep.label) || "Dự đoán",
        detail: predictStep
          ? formatChainDetailText(predictStep.detail)
          : "Dự đoán quỹ đạo 3 s của các đối tượng xung quanh.",
        metric: ""
      },
      {
        id: (planStep && planStep.id) || "plan",
        title: planTitle,
        detail: planDetail,
        metric: planMetric
      },
      {
        id: (simStep && simStep.id) || "simulate",
        title: (simStep && simStep.label) || "Chạy thử vật lý",
        detail:
          simStep && hasValue(simStep.detail)
            ? formatChainDetailText(simStep.detail)
            : "Mô phỏng tiến quỹ đạo từng phương án theo động lực học xe.",
        metric: buildPhysicsMetricSummary(physicsRows)
      },
      {
        id: (scoreStep && scoreStep.id) || "score",
        title: (scoreStep && scoreStep.label) || "Chấm rủi ro",
        detail: scoreStep
          ? formatChainDetailText(scoreStep.detail)
          : "Tính rủi ro va chạm theo mức độ nghiêm trọng cộng chi phí thao tác.",
        metric: ""
      },
      {
        id: (cmdStep && cmdStep.id) || "command",
        title: (cmdStep && cmdStep.label) || "Lệnh gửi Unity",
        detail:
          cmdStep && hasValue(cmdStep.detail)
            ? formatChainDetailText(cmdStep.detail)
            : "Chọn phương án có tổng rủi ro và chi phí thấp nhất, gửi lệnh lái và phanh.",
        metric: buildCommandMetricSummary(physicsRows)
      }
    ];
  }

  function renderChain(chain, physicsRows) {
    const root = els.chain;
    clearNode(root);
    const steps = buildSixStepChain(chain, physicsRows);

    steps.forEach(function (step, index) {
      const li = createEl("li", "chain-step");
      li.dataset.stepId = step.id ? String(step.id) : "";

      const head = createEl("div", "chain-head");
      head.appendChild(createEl("span", "chain-num", String(index + 1)));
      const titleEl = createEl("h3", "chain-title", step.title || "—");
      head.appendChild(titleEl);
      li.appendChild(head);

      li.appendChild(createEl("p", "chain-detail", step.detail || "—"));

      if (hasValue(step.metric)) {
        li.appendChild(createEl("p", "chain-metric mono", step.metric));
      }

      root.appendChild(li);
    });
  }

  /* ---- Section 2: Actor priority, animal rules & severity formula ---- */
  function isPlaceholderRule(ruleText) {
    if (!hasValue(ruleText)) {
      return true;
    }
    const text = String(ruleText).trim();
    // Treat strings containing UPPER_SNAKE_CASE identifiers (e.g. CLASS_SEVERITY) as internal placeholders.
    if (/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/.test(text)) {
      return true;
    }
    return false;
  }

  function resolveClassRule(row) {
    if (row && !isPlaceholderRule(row.rule)) {
      return formatDecimalDotsToCommas(String(row.rule).trim());
    }
    const clsKey = normalizeText(row ? row.cls : "");
    if (Object.prototype.hasOwnProperty.call(CLASS_RULE_FALLBACKS, clsKey)) {
      return CLASS_RULE_FALLBACKS[clsKey];
    }
    return "—";
  }

  function formatAnimalRuleBody(rawRule) {
    if (!hasValue(rawRule)) {
      return "—";
    }
    let text = String(rawRule).trim();
    text = text
      .replace(/^front_of_head\s*,\s*/i, "Vượt trước đầu; ")
      .replace(/^behind_rear\s*,\s*/i, "Vượt sau đuôi hoặc dừng; ")
      .replace(/^generic\s*,\s*/i, "Quy tắc chung; ")
      .replace(/\bfront_of_head\b/gi, "vượt trước đầu")
      .replace(/\bbehind_rear\b/gi, "vượt sau đuôi hoặc dừng")
      .replace(/\bgeneric\b/gi, "chung");
    return formatDecimalDotsToCommas(text);
  }

  function parseAnimalRulesFromChain(chain) {
    const items = Array.isArray(chain) ? chain : [];
    const animalStep = items.find(isAnimalChainStep);
    if (!animalStep || !hasValue(animalStep.detail)) {
      return [];
    }

    const parts = String(animalStep.detail)
      .split(";")
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);

    const rows = [];
    parts.forEach(function (part) {
      const colonIdx = part.indexOf(":");
      if (colonIdx === -1) {
        return;
      }
      const rawName = part.slice(0, colonIdx).trim();
      const rawRule = part.slice(colonIdx + 1).trim();
      if (!rawName) {
        return;
      }
      const low = normalizeText(rawName);
      let cls = low;
      let label = rawName;
      if (low === "chó" || low === "dog") {
        cls = "dog";
        label = "Chó";
      } else if (low === "bò" || low === "cow") {
        cls = "cow";
        label = "Bò";
      } else if (low === "trâu" || low === "buffalo") {
        cls = "buffalo";
        label = "Trâu";
      } else if (low === "động vật" || low === "động vật chung" || low === "animal") {
        cls = "animal";
        label = "Động vật chung";
      }
      rows.push({
        cls: cls,
        label: label,
        w: null,
        rule: formatAnimalRuleBody(rawRule)
      });
    });

    return rows;
  }

  function resolveSeverityFormulaText(config) {
    const formula = config ? config.severity_formula : null;
    if (typeof formula === "string" && formula.trim()) {
      return formatDecimalDotsToCommas(formula.trim());
    }
    if (formula && typeof formula.text === "string" && formula.text.trim()) {
      return formatDecimalDotsToCommas(formula.text.trim());
    }
    const rawVRef =
      (formula && (formula.v_ref_mps || formula.v_ref || formula.v_norm)) ||
      (config && (config.severity_v_ref_mps || config.v_ref_mps || config.v_norm_mps));
    const vRef = isFiniteNum(rawVRef) ? rawVRef : DEFAULT_SEVERITY_V_REF_MPS;
    return "mức nặng = trọng số × (1 + (v tương đối / " + formatTrimmed(vRef, 2) + " m/s)²)";
  }

  function renderClassWeights(config) {
    const tbody = els.weightsBody;
    clearNode(tbody);
    state.classLabels.clear();

    const weights = config && Array.isArray(config.class_weights) ? config.class_weights : [];
    const seenKeys = new Set();

    weights.forEach(function (row) {
      if (!row) {
        return;
      }
      if (hasValue(row.cls)) {
        const clsStr = String(row.cls);
        state.classLabels.set(clsStr, row.label || clsStr);
        seenKeys.add(normalizeText(clsStr));
      }
      if (hasValue(row.label)) {
        seenKeys.add(normalizeText(row.label));
      }

      const tr = createEl("tr");
      const th = createEl("th", null, row.label || row.cls || "—");
      th.setAttribute("scope", "row");
      const tdW = createEl(
        "td",
        "num mono",
        isFiniteNum(row.w) ? formatNumber(row.w, 1) : "—"
      );
      const tdRule = createEl("td", "text-col", resolveClassRule(row));
      tr.appendChild(th);
      tr.appendChild(tdW);
      tr.appendChild(tdRule);
      tbody.appendChild(tr);
    });

    // Move animal rules out of the decision chain and render them as rows here.
    const animalRows = parseAnimalRulesFromChain(config ? config.chain : null);
    animalRows.forEach(function (row) {
      if (seenKeys.has(normalizeText(row.cls)) || seenKeys.has(normalizeText(row.label))) {
        return;
      }
      state.classLabels.set(row.cls, row.label);
      const tr = createEl("tr");
      const th = createEl("th", null, row.label);
      th.setAttribute("scope", "row");
      const tdW = createEl(
        "td",
        "num mono",
        isFiniteNum(row.w) ? formatNumber(row.w, 1) : "—"
      );
      const tdRule = createEl("td", "text-col", hasValue(row.rule) ? row.rule : "—");
      tr.appendChild(th);
      tr.appendChild(tdW);
      tr.appendChild(tdRule);
      tbody.appendChild(tr);
    });

    if (els.severityFormula) {
      els.severityFormula.textContent = resolveSeverityFormulaText(config);
    }
  }

  /* ---- Section 4: Vehicle physics & fleet ABS ---- */
  function sanitizePhysicsText(str) {
    return String(str)
      .replace(
        /\bSampleV72\s+dùng\s+BrakeFixesV72\.DryMuLo\s*\/\s*WetMuLo\b/g,
        "Lấy mẫu theo độ bám mặt đường khô / ướt (v7.2+)"
      )
      .replace(/\bBrakeFixesV72\.DryMuLo\b/g, "độ bám khô (v7.2+)")
      .replace(/\bWetMuLo\b/g, "độ bám ướt")
      .replace(/\bSampleV72\b/g, "mẫu v7.2")
      .replace(/\btrong\s+Dynamics\b/g, "trong mô phỏng vật lý Unity")
      .replace(/\bDynamics\b/g, "mô phỏng vật lý Unity")
      .replace(/\blive đo theo frame\b/gi, "đo trực tiếp theo từng khung hình");
  }

  function formatPhysicsValue(val) {
    if (val === null || val === undefined || val === "") {
      return { text: "—", isNumeric: false };
    }
    if (isFiniteNum(val)) {
      return { text: formatTrimmed(val, 3), isNumeric: true };
    }
    if (Array.isArray(val)) {
      if (val.length === 0) {
        return { text: "—", isNumeric: false };
      }
      const allNums = val.every(isFiniteNum);
      if (allNums && val.length === 2) {
        return {
          text: formatTrimmed(val[0], 3) + "–" + formatTrimmed(val[1], 3),
          isNumeric: true
        };
      }
      return {
        text: val
          .map(function (v) {
            return isFiniteNum(v) ? formatTrimmed(v, 3) : sanitizePhysicsText(v);
          })
          .join(", "),
        isNumeric: allNums
      };
    }
    return { text: sanitizePhysicsText(val), isNumeric: false };
  }

  function renderPhysics(physicsRows, fleetAbsRows) {
    const tbody = els.physicsBody;
    clearNode(tbody);
    const items = Array.isArray(physicsRows) ? physicsRows : [];
    items.forEach(function (row) {
      const tr = createEl("tr");
      const th = createEl("th", null, row && hasValue(row.item) ? row.item : "—");
      th.setAttribute("scope", "row");

      const uVal = formatPhysicsValue(row ? row.unity : null);
      const pVal = formatPhysicsValue(row ? row.python : null);

      const tdUnity = createEl("td", uVal.isNumeric ? "text-col mono" : "text-col", uVal.text);
      const tdPy = createEl("td", pVal.isNumeric ? "text-col mono" : "text-col", pVal.text);

      tr.appendChild(th);
      tr.appendChild(tdUnity);
      tr.appendChild(tdPy);
      tbody.appendChild(tr);
    });

    const absBody = els.fleetAbsBody;
    clearNode(absBody);
    const absRows = Array.isArray(fleetAbsRows) ? fleetAbsRows : [];
    absRows.forEach(function (row) {
      const tr = createEl("tr");
      const th = createEl("th", null, getClassLabel(row ? row.cls : null));
      th.setAttribute("scope", "row");

      const noabs =
        row && isFiniteNum(row.noabs_frac)
          ? clamp(row.noabs_frac, 0, 1)
          : null;
      const tdNoAbs = createEl(
        "td",
        "num mono",
        noabs !== null ? formatPercent(noabs) : "—"
      );

      const tdHasAbs = createEl("td");
      const barCell = createEl("div", "bar-cell");
      const hasAbs = noabs !== null ? 1 - noabs : null;
      const valSpan = createEl(
        "span",
        "bar-val mono",
        hasAbs !== null ? formatPercent(hasAbs) : "—"
      );
      const track = createEl("div", "bar-track");
      const fill = createEl("div", "bar-fill bar-fill-abs");
      fill.style.width = hasAbs !== null ? (hasAbs * 100).toFixed(1) + "%" : "0%";
      track.appendChild(fill);
      barCell.appendChild(valSpan);
      barCell.appendChild(track);
      tdHasAbs.appendChild(barCell);

      tr.appendChild(th);
      tr.appendChild(tdNoAbs);
      tr.appendChild(tdHasAbs);
      absBody.appendChild(tr);
    });
  }

  /* ---- Section 3: Candidate matching, labels & geometry ---- */
  function isKeepCandidate(cand) {
    if (!cand) {
      return false;
    }
    const n = normalizeText(cand.name);
    if (n === "keep" || n === "giữ nguyên" || n === "giu nguyen") {
      return true;
    }
    return cand.brake_pct === 0 && cand.lat_shift_m === 0;
  }

  function isMachineCandidateName(name) {
    if (!hasValue(name)) {
      return true;
    }
    return /^(keep|brake_[0-9.]+|swerve_[lr]_[0-9.]+(_brake[0-9.]+)?)$/i.test(
      String(name).trim()
    );
  }

  function formatCandidateLabel(cand) {
    if (!cand) {
      return "—";
    }
    const hasNums = isFiniteNum(cand.brake_pct) && isFiniteNum(cand.lat_shift_m);
    if (hasNums && isMachineCandidateName(cand.name)) {
      const b = cand.brake_pct;
      const lat = cand.lat_shift_m;
      if (b === 0 && lat === 0) {
        return "Giữ nguyên";
      }
      if (lat === 0 && b > 0) {
        return "Phanh " + formatTrimmed(b, 1) + " %";
      }
      const dir = lat < 0 ? "Lách trái " : "Lách phải ";
      const shiftPart = dir + formatTrimmed(Math.abs(lat), 2) + " m";
      if (b > 0) {
        return shiftPart + " + phanh " + formatTrimmed(b, 1) + " %";
      }
      return shiftPart;
    }
    if (hasValue(cand.name)) {
      const mapped = mapEnumLabel(cand.name);
      return mapped.text;
    }
    return "—";
  }

  function pickLowestTotal(list) {
    let best = null;
    for (let i = 0; i < list.length; i += 1) {
      const c = list[i];
      if (!c || !isFiniteNum(c.total)) {
        continue;
      }
      if (!best || c.total < best.total) {
        best = c;
      }
    }
    return best || (list.length > 0 ? list[0] : null);
  }

  function findChosenCandidate(frame) {
    const cands = frame && Array.isArray(frame.candidates) ? frame.candidates : [];
    if (cands.length === 0 || !frame || !hasValue(frame.chosen)) {
      return null;
    }
    const target = normalizeText(frame.chosen);

    // 1) Exact match against candidate name.
    const exact = cands.find(function (c) {
      return c && normalizeText(c.name) === target;
    });
    if (exact) {
      return exact;
    }

    // 2) Semantic match for keep / no-intervention actions.
    if (
      target === "keep" ||
      target === "proceed" ||
      target === "passthrough" ||
      target === "keep_watch" ||
      target === "cruise" ||
      target === "hold" ||
      target === "go" ||
      target === "none" ||
      target === "off"
    ) {
      return cands.find(isKeepCandidate) || null;
    }

    const pureBrakes = cands.filter(function (c) {
      return c && isFiniteNum(c.brake_pct) && c.brake_pct > 0 && c.lat_shift_m === 0;
    });

    if (
      target === "brake_hard" ||
      target === "emergency_brake" ||
      target === "full_brake" ||
      target === "brake_full"
    ) {
      if (pureBrakes.length > 0) {
        pureBrakes.sort(function (a, b) {
          return b.brake_pct - a.brake_pct;
        });
        return pureBrakes[0];
      }
    }

    if (
      target === "brake_soft" ||
      target === "brake_light" ||
      target === "slow_down" ||
      target === "slow"
    ) {
      if (pureBrakes.length > 0) {
        pureBrakes.sort(function (a, b) {
          return a.brake_pct - b.brake_pct;
        });
        return pureBrakes[0];
      }
    }

    if (target === "brake_medium" || target === "brake_mid" || target === "brake_moderate") {
      if (pureBrakes.length > 0) {
        pureBrakes.sort(function (a, b) {
          return a.brake_pct - b.brake_pct;
        });
        return pureBrakes[Math.floor(pureBrakes.length / 2)];
      }
    }

    if (target === "brake") {
      if (pureBrakes.length > 0) {
        return pickLowestTotal(pureBrakes);
      }
    }

    if (target.indexOf("left") !== -1 || target.indexOf("_l") !== -1) {
      const leftCands = cands.filter(function (c) {
        return c && isFiniteNum(c.lat_shift_m) && c.lat_shift_m < 0;
      });
      if (leftCands.length > 0) {
        return pickLowestTotal(leftCands);
      }
    }

    if (target.indexOf("right") !== -1 || target.indexOf("_r") !== -1) {
      const rightCands = cands.filter(function (c) {
        return c && isFiniteNum(c.lat_shift_m) && c.lat_shift_m > 0;
      });
      if (rightCands.length > 0) {
        return pickLowestTotal(rightCands);
      }
    }

    if (target === "swerve" || target.startsWith("swerve_")) {
      const swerveCands = cands.filter(function (c) {
        return c && isFiniteNum(c.lat_shift_m) && c.lat_shift_m !== 0;
      });
      if (swerveCands.length > 0) {
        return pickLowestTotal(swerveCands);
      }
    }

    return null;
  }

  function findActorById(actors, actorId) {
    if (!hasValue(actorId) || !Array.isArray(actors)) {
      return null;
    }
    const key = String(actorId);
    return (
      actors.find(function (a) {
        return a && hasValue(a.id) && String(a.id) === key;
      }) || null
    );
  }

  function minDistanceSqToEgo(path, ego) {
    if (!Array.isArray(path) || path.length === 0 || !ego) {
      return Number.POSITIVE_INFINITY;
    }
    const ex = isFiniteNum(ego.x) ? ego.x : 0;
    const ey = isFiniteNum(ego.y) ? ego.y : 0;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < path.length; i += 1) {
      const pt = path[i];
      if (!Array.isArray(pt) || pt.length < 2 || !isFiniteNum(pt[0]) || !isFiniteNum(pt[1])) {
        continue;
      }
      const dx = pt[0] - ex;
      const dy = pt[1] - ey;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
      }
    }
    return best;
  }

  function selectTopActors(frame) {
    const actors = frame && Array.isArray(frame.actors) ? frame.actors.slice() : [];
    const ego = (frame && frame.ego) || { x: 0, y: 0, yaw: 0 };
    const hasPrimary = frame && hasValue(frame.actor_id);
    const primaryKey = hasPrimary ? String(frame.actor_id) : null;

    actors.sort(function (a, b) {
      const aPri = hasPrimary && a && hasValue(a.id) && String(a.id) === primaryKey;
      const bPri = hasPrimary && b && hasValue(b.id) && String(b.id) === primaryKey;
      if (aPri && !bPri) {
        return -1;
      }
      if (bPri && !aPri) {
        return 1;
      }
      return minDistanceSqToEgo(a ? a.path : null, ego) - minDistanceSqToEgo(b ? b.path : null, ego);
    });

    return actors.slice(0, TOP_ACTORS_LIMIT);
  }

  function formatAlert(alertVal) {
    if (typeof alertVal === "boolean") {
      return alertVal
        ? { text: "Báo động", level: "high" }
        : { text: "Không", level: "none" };
    }
    if (!hasValue(alertVal)) {
      return { text: "—", level: "none" };
    }
    const raw = String(alertVal).trim();
    const t = normalizeText(raw);
    if (t === "false" || t === "none" || t === "không" || t === "an toàn" || t === "bình thường") {
      return { text: t === "false" || t === "none" ? "Không" : raw, level: "none" };
    }
    if (
      t === "true" ||
      t.indexOf("khẩn") !== -1 ||
      t.indexOf("crit") !== -1 ||
      t.indexOf("cao") !== -1 ||
      t.indexOf("high") !== -1 ||
      t.indexOf("báo động") !== -1
    ) {
      return { text: t === "true" || t === "high" ? "Báo động" : raw, level: "high" };
    }
    return { text: raw, level: "warn" };
  }

  function resolveChosenDisplay(frame, chosenCand) {
    if (!frame || !hasValue(frame.chosen)) {
      if (chosenCand) {
        return { text: formatCandidateLabel(chosenCand), unknown: false };
      }
      return { text: "—", unknown: false };
    }

    const rawChosen = String(frame.chosen).trim();
    const key = normalizeText(rawChosen);
    const mapped = mapEnumLabel(rawChosen);

    // Exact machine candidate name (e.g. brake_100, swerve_L_1.75, keep).
    if (chosenCand && isMachineCandidateName(rawChosen)) {
      return { text: formatCandidateLabel(chosenCand), unknown: false };
    }

    // Known high-level Vietnamese action enum.
    if (!mapped.unknown) {
      if (key === "emergency_brake") {
        return { text: "Phanh gấp", unknown: false };
      }
      if (chosenCand && !isKeepCandidate(chosenCand)) {
        return { text: formatCandidateLabel(chosenCand), unknown: false };
      }
      return { text: mapped.text, unknown: false };
    }

    // Unknown raw enum -> render in small muted mono without guessing.
    return { text: rawChosen, unknown: true };
  }

  function worldToEgoLocal(wx, wy, ego) {
    const ex = ego && isFiniteNum(ego.x) ? ego.x : 0;
    const ey = ego && isFiniteNum(ego.y) ? ego.y : 0;
    const yaw = ego && isFiniteNum(ego.yaw) ? ego.yaw : 0;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const dx = wx - ex;
    const dy = wy - ey;
    // Unity XZ ground plane exported as (x, y): yaw = 0 faces +y, +yaw rotates clockwise toward +x.
    const lon = dx * sinY + dy * cosY;
    const latRight = dx * cosY - dy * sinY;
    return [lon, latRight];
  }

  function localToSvg(lon, latRight) {
    const sx = ((lon + RANGE_BACK_M) / RANGE_LON_M) * VIEW_W;
    const sy = ((RANGE_LAT_M + latRight) / RANGE_WID_M) * VIEW_H;
    return [sx, sy];
  }

  function buildPolylinePoints(path, ego) {
    if (!Array.isArray(path) || path.length === 0) {
      return [];
    }
    const pts = [];
    for (let i = 0; i < path.length; i += 1) {
      const p = path[i];
      if (Array.isArray(p) && p.length >= 2 && isFiniteNum(p[0]) && isFiniteNum(p[1])) {
        const local = worldToEgoLocal(p[0], p[1], ego);
        pts.push(localToSvg(local[0], local[1]));
      }
    }
    return pts;
  }

  function pointsAttr(svgPts) {
    return svgPts
      .map(function (pt) {
        return pt[0].toFixed(1) + "," + pt[1].toFixed(1);
      })
      .join(" ");
  }

  function renderCaseSelect(cases, selectedId) {
    const sel = els.caseSelect;
    clearNode(sel);
    if (!Array.isArray(cases) || cases.length === 0) {
      const opt = createEl("option", null, "Không có tình huống");
      opt.value = "";
      sel.appendChild(opt);
      sel.disabled = true;
      updateCaseMeta("");
      return;
    }
    sel.disabled = false;
    cases.forEach(function (c) {
      const label = c.title_vi || c.title || c.id || "—";
      const opt = createEl("option", null, label);
      opt.value = c.id || "";
      if (c.id === selectedId) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    });
    updateCaseMeta(selectedId);
  }

  function translateMetaValue(val, dict) {
    if (!hasValue(val)) {
      return "";
    }
    const key = normalizeText(val);
    if (Object.prototype.hasOwnProperty.call(dict, key)) {
      return dict[key];
    }
    return String(val);
  }

  function updateCaseMeta(caseId) {
    if (!els.caseMeta) {
      return;
    }
    const item = state.cases.find(function (c) {
      return c && c.id === caseId;
    });
    if (!item) {
      els.caseMeta.textContent = "";
      return;
    }
    const parts = [];
    const mapLabel = item.map_vi || translateMetaValue(item.map, MAP_LABELS);
    const catLabel = item.category_vi || translateMetaValue(item.category, CATEGORY_LABELS);
    if (hasValue(mapLabel)) {
      parts.push("bản đồ: " + mapLabel);
    }
    if (hasValue(catLabel)) {
      parts.push("nhóm: " + catLabel);
    }
    els.caseMeta.textContent = parts.join(" · ");
  }

  function renderRiskBanner(frame, chosenCand) {
    const actors = frame && Array.isArray(frame.actors) ? frame.actors : [];
    const primaryActor = findActorById(actors, frame ? frame.actor_id : null);
    const actorText =
      frame && hasValue(frame.actor_id)
        ? primaryActor
          ? formatActorId(frame.actor_id) + " (" + getClassLabel(primaryActor.cls) + ")"
          : formatActorId(frame.actor_id)
        : "—";

    const alertInfo = formatAlert(frame ? frame.alert : null);
    const modeInfo = mapEnumLabel(frame ? frame.decision_mode : null);
    const chosenInfo = resolveChosenDisplay(frame, chosenCand);

    els.riskPConflict.textContent = formatPercent(frame ? frame.p_conflict : null);
    els.riskTta.textContent = formatSeconds(frame ? frame.tta_s : null, 2);
    els.riskActor.textContent = actorText;
    els.riskAlert.textContent = alertInfo.text;
    setEnumField(els.riskMode, modeInfo);
    setEnumField(els.riskChosen, chosenInfo);
    els.riskEgoV.textContent =
      frame && frame.ego && isFiniteNum(frame.ego.v) ? formatSpeed(frame.ego.v) : "—";

    if (els.riskAlertBox) {
      els.riskAlertBox.classList.toggle("alarm", alertInfo.level === "high");
      els.riskAlertBox.classList.toggle("warn", alertInfo.level === "warn");
    }
  }

  function renderCandidatesNote(frame) {
    const el = els.candidatesNote;
    if (!el) {
      return;
    }
    if (!frame || frame.alert === null || frame.alert === undefined) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    const isAlert =
      typeof frame.alert === "boolean"
        ? frame.alert
        : formatAlert(frame.alert).level !== "none";
    if (isAlert) {
      el.textContent = "Đang cảnh báo: chọn phương án tổng thấp nhất đủ tốt hơn giữ nguyên";
    } else {
      const modeInfo = mapEnumLabel(frame.decision_mode);
      el.textContent =
        "Chưa cảnh báo: xe giữ nguyên, các phương án chỉ để tham khảo (chế độ: " +
        modeInfo.text +
        ")";
    }
    el.hidden = false;
  }

  function renderCandidatesTable(frame, chosenCand) {
    const tbody = els.candidatesBody;
    clearNode(tbody);
    const cands = frame && Array.isArray(frame.candidates) ? frame.candidates : [];

    let maxTotal = 0;
    let lowestCand = null;
    cands.forEach(function (c) {
      if (c && isFiniteNum(c.total)) {
        if (c.total > maxTotal) {
          maxTotal = c.total;
        }
        if (!lowestCand || c.total < lowestCand.total) {
          lowestCand = c;
        }
      }
    });

    const markLowest = Boolean(
      lowestCand &&
        (!chosenCand ||
          (lowestCand !== chosenCand &&
            (!isFiniteNum(chosenCand.total) || lowestCand.total < chosenCand.total)))
    );

    cands.forEach(function (cand) {
      const isChosen = Boolean(chosenCand && cand === chosenCand);
      const isLowest = Boolean(markLowest && cand === lowestCand);
      const tr = createEl("tr", isChosen ? "is-chosen" : "");
      if (isChosen) {
        tr.setAttribute("aria-current", "true");
      }

      const th = createEl("th");
      th.setAttribute("scope", "row");
      const nameWrap = createEl("div", "cand-name-wrap");
      const labelSpan = createEl("span", null, formatCandidateLabel(cand));
      nameWrap.appendChild(labelSpan);
      if (isChosen) {
        nameWrap.appendChild(createEl("span", "chosen-tag", "đã chọn"));
      } else if (isLowest) {
        nameWrap.appendChild(createEl("span", "lowest-tag", "thấp nhất"));
      }
      th.appendChild(nameWrap);

      const tdRisk = createEl("td", "num mono", formatNumber(cand ? cand.risk : null, 2));
      const tdCost = createEl("td", "num mono", formatNumber(cand ? cand.cost : null, 2));

      const tdTotal = createEl("td");
      const barCell = createEl("div", "bar-cell");
      const valSpan = createEl("span", "bar-val mono", formatNumber(cand ? cand.total : null, 2));
      const track = createEl("div", "bar-track");
      const fill = createEl("div", "bar-fill");
      const ratio =
        maxTotal > 0 && cand && isFiniteNum(cand.total)
          ? clamp(cand.total / maxTotal, 0, 1)
          : 0;
      fill.style.width = (ratio * 100).toFixed(1) + "%";
      track.appendChild(fill);
      barCell.appendChild(valSpan);
      barCell.appendChild(track);
      tdTotal.appendChild(barCell);

      const tdPAny = createEl("td", "num mono", formatPercent(cand ? cand.p_any : null));

      tr.appendChild(th);
      tr.appendChild(tdRisk);
      tr.appendChild(tdCost);
      tr.appendChild(tdTotal);
      tr.appendChild(tdPAny);
      tbody.appendChild(tr);
    });
  }

  function estimateSvgLabelWidth(text) {
    return Math.max(20, String(text || "").length * LABEL_CHAR_W);
  }

  function labelsOverlap(x1, y1, w1, placed) {
    const horizOverlap =
      x1 < placed.x + placed.w + LABEL_PAD_X && placed.x < x1 + w1 + LABEL_PAD_X;
    if (!horizOverlap) {
      return false;
    }
    return Math.abs(y1 - placed.y) < LABEL_STACK_STEP;
  }

  function placeActorLabel(baseX, baseY, text, placedLabels) {
    const w = estimateSvgLabelWidth(text);
    const x = clamp(baseX, 4, VIEW_W - Math.max(44, w + 4));
    const y0 = clamp(baseY, LABEL_MIN_Y, LABEL_MAX_Y);
    const offsets = [
      0,
      -LABEL_STACK_STEP,
      LABEL_STACK_STEP,
      -LABEL_STACK_STEP * 2,
      LABEL_STACK_STEP * 2,
      -LABEL_STACK_STEP * 3,
      LABEL_STACK_STEP * 3
    ];

    for (let i = 0; i < offsets.length; i += 1) {
      const candidateY = y0 + offsets[i];
      if (candidateY < LABEL_MIN_Y || candidateY > LABEL_MAX_Y) {
        continue;
      }
      let collides = false;
      for (let j = 0; j < placedLabels.length; j += 1) {
        if (labelsOverlap(x, candidateY, w, placedLabels[j])) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        const result = { x: x, y: candidateY, w: w };
        placedLabels.push(result);
        return result;
      }
    }

    const fallbackY = clamp(y0 + LABEL_STACK_STEP * placedLabels.length, LABEL_MIN_Y, LABEL_MAX_Y);
    const fallback = { x: x, y: fallbackY, w: w };
    placedLabels.push(fallback);
    return fallback;
  }

  function renderTopdownSvg(frame, chosenCand) {
    const svg = els.topdownSvg;
    const ego = (frame && frame.ego) || { x: 0, y: 0, yaw: 0, v: 0 };
    const cands = frame && Array.isArray(frame.candidates) ? frame.candidates : [];

    clearNode(svg);
    const chosenInfo = resolveChosenDisplay(frame, chosenCand);
    const titleEl = createSvgEl("title", { id: "topdown-title" });
    titleEl.textContent =
      "Góc nhìn từ trên xuống quanh xe tại t = " +
      formatSeconds(frame ? frame.t : null, 1) +
      ", phương án chọn: " +
      chosenInfo.text;
    svg.appendChild(titleEl);

    if (els.topdownScale) {
      els.topdownScale.textContent = RANGE_LON_M + " m × " + RANGE_WID_M + " m";
    }

    const defs = createSvgEl("defs");
    const clip = createSvgEl("clipPath", { id: "td-clip" });
    clip.appendChild(createSvgEl("rect", { x: 0, y: 0, width: VIEW_W, height: VIEW_H }));
    defs.appendChild(clip);
    svg.appendChild(defs);

    const worldGroup = createSvgEl("g", { "clip-path": "url(#td-clip)" });
    svg.appendChild(worldGroup);

    // Background grid (5 m spacing) with dashed center axes through ego.
    const lonStart = Math.ceil(-RANGE_BACK_M / GRID_STEP_M) * GRID_STEP_M;
    for (let lon = lonStart; lon <= RANGE_AHEAD_M; lon += GRID_STEP_M) {
      const pTop = localToSvg(lon, -RANGE_LAT_M);
      const pBot = localToSvg(lon, RANGE_LAT_M);
      worldGroup.appendChild(
        createSvgEl("line", {
          x1: pTop[0].toFixed(1),
          y1: pTop[1].toFixed(1),
          x2: pBot[0].toFixed(1),
          y2: pBot[1].toFixed(1),
          class: lon === 0 ? "svg-axis-line" : "svg-grid-line"
        })
      );
    }
    for (let lat = -RANGE_LAT_M; lat <= RANGE_LAT_M; lat += GRID_STEP_M) {
      const pLeft = localToSvg(-RANGE_BACK_M, lat);
      const pRight = localToSvg(RANGE_AHEAD_M, lat);
      worldGroup.appendChild(
        createSvgEl("line", {
          x1: pLeft[0].toFixed(1),
          y1: pLeft[1].toFixed(1),
          x2: pRight[0].toFixed(1),
          y2: pRight[1].toFixed(1),
          class: lat === 0 ? "svg-axis-line" : "svg-grid-line"
        })
      );
    }

    const keepCand =
      cands.find(function (c) {
        return isKeepCandidate(c);
      }) || null;

    const sortedByTotal = cands
      .filter(function (c) {
        return c && isFiniteNum(c.total);
      })
      .slice()
      .sort(function (a, b) {
        return a.total - b.total;
      });

    const nextBest = [];
    for (let i = 0; i < sortedByTotal.length && nextBest.length < NEXT_BEST_LIMIT; i += 1) {
      const c = sortedByTotal[i];
      if (chosenCand && c === chosenCand) {
        continue;
      }
      if (keepCand && c === keepCand) {
        continue;
      }
      nextBest.push(c);
    }

    // 1) Draw 2 next-best candidate paths (dotted).
    nextBest.forEach(function (cand) {
      const pts = buildPolylinePoints(cand.path, ego);
      if (pts.length >= 2) {
        worldGroup.appendChild(
          createSvgEl("polyline", {
            points: pointsAttr(pts),
            class: "svg-path-next"
          })
        );
      }
    });

    // 2) Draw "giữ nguyên" path (dashed) when distinct from chosen.
    if (keepCand && keepCand !== chosenCand) {
      const keepPts = buildPolylinePoints(keepCand.path, ego);
      if (keepPts.length >= 2) {
        worldGroup.appendChild(
          createSvgEl("polyline", {
            points: pointsAttr(keepPts),
            class: "svg-path-keep"
          })
        );
        const end = keepPts[keepPts.length - 1];
        worldGroup.appendChild(
          createSvgEl("circle", {
            cx: end[0].toFixed(1),
            cy: end[1].toFixed(1),
            r: 2.5,
            class: "svg-dot-keep"
          })
        );
      }
    }

    // 3) Draw predicted paths of top-3 actors.
    const topActors = selectTopActors(frame);
    const hasPrimary = frame && hasValue(frame.actor_id);
    const primaryKey = hasPrimary ? String(frame.actor_id) : null;
    const pendingActorLabels = [];

    topActors.forEach(function (actor) {
      const pts = buildPolylinePoints(actor ? actor.path : null, ego);
      const isPrimary = Boolean(
        hasPrimary && actor && hasValue(actor.id) && String(actor.id) === primaryKey
      );
      if (pts.length >= 2) {
        worldGroup.appendChild(
          createSvgEl("polyline", {
            points: pointsAttr(pts),
            class: isPrimary ? "svg-path-actor-primary" : "svg-path-actor"
          })
        );
      }
      if (pts.length >= 1) {
        const start = pts[0];
        worldGroup.appendChild(
          createSvgEl("circle", {
            cx: start[0].toFixed(1),
            cy: start[1].toFixed(1),
            r: isPrimary ? 4.2 : 3.4,
            class: isPrimary ? "svg-actor-node-primary" : "svg-actor-node"
          })
        );
        if (pts.length >= 2) {
          const end = pts[pts.length - 1];
          worldGroup.appendChild(
            createSvgEl("circle", {
              cx: end[0].toFixed(1),
              cy: end[1].toFixed(1),
              r: 2.2,
              class: isPrimary ? "svg-actor-node-primary" : "svg-actor-node"
            })
          );
        }
        const labelText = actor && hasValue(actor.id) ? formatActorId(actor.id) : "";
        if (labelText) {
          pendingActorLabels.push({
            baseX: start[0] + 6,
            baseY: start[1] - 6,
            text: labelText
          });
        }
      }
    });

    // 4) Draw chosen candidate path (solid).
    if (chosenCand) {
      const chosenPts = buildPolylinePoints(chosenCand.path, ego);
      if (chosenPts.length >= 2) {
        worldGroup.appendChild(
          createSvgEl("polyline", {
            points: pointsAttr(chosenPts),
            class: "svg-path-chosen"
          })
        );
        const end = chosenPts[chosenPts.length - 1];
        worldGroup.appendChild(
          createSvgEl("circle", {
            cx: end[0].toFixed(1),
            cy: end[1].toFixed(1),
            r: 3.2,
            class: "svg-dot-chosen"
          })
        );
      }
    }

    // 5) Draw ego car box at local (0, 0), facing +lon (right).
    const egoCenter = localToSvg(0, 0);
    const egoW = (EGO_LEN_M / RANGE_LON_M) * VIEW_W;
    const egoH = (EGO_WID_M / RANGE_WID_M) * VIEW_H;
    worldGroup.appendChild(
      createSvgEl("rect", {
        x: (egoCenter[0] - egoW / 2).toFixed(1),
        y: (egoCenter[1] - egoH / 2).toFixed(1),
        width: egoW.toFixed(1),
        height: egoH.toFixed(1),
        class: "svg-ego-box"
      })
    );
    const noseX = egoCenter[0] + egoW * 0.34;
    const midX = egoCenter[0] + egoW * 0.05;
    const chev =
      midX.toFixed(1) + "," + (egoCenter[1] - egoH * 0.28).toFixed(1) + " " +
      noseX.toFixed(1) + "," + egoCenter[1].toFixed(1) + " " +
      midX.toFixed(1) + "," + (egoCenter[1] + egoH * 0.28).toFixed(1);
    worldGroup.appendChild(createSvgEl("polyline", { points: chev, class: "svg-ego-dir" }));

    // 6) Draw actor id labels on top, stacking vertically when within 12 px to avoid overlap.
    const placedActorLabels = [];
    pendingActorLabels.forEach(function (item) {
      const pos = placeActorLabel(item.baseX, item.baseY, item.text, placedActorLabels);
      const lbl = createSvgEl("text", {
        x: pos.x.toFixed(1),
        y: pos.y.toFixed(1),
        class: "svg-label"
      });
      lbl.textContent = item.text;
      worldGroup.appendChild(lbl);
    });

    // Orientation labels (pure text, no icons).
    const leftLbl = createSvgEl("text", { x: 6, y: 12, class: "svg-label-muted" });
    leftLbl.textContent = "Trái";
    svg.appendChild(leftLbl);

    const rightLbl = createSvgEl("text", { x: 6, y: VIEW_H - 6, class: "svg-label-muted" });
    rightLbl.textContent = "Phải";
    svg.appendChild(rightLbl);

    const dirLbl = createSvgEl("text", {
      x: VIEW_W - 6,
      y: VIEW_H - 6,
      "text-anchor": "end",
      class: "svg-label-muted"
    });
    dirLbl.textContent = "Hướng xe chạy";
    svg.appendChild(dirLbl);

    // Legend under SVG.
    const legend = els.topdownLegend;
    clearNode(legend);
    const legendItems = [
      {
        cls: "is-chosen",
        text: "Đã chọn: " + (chosenCand ? formatCandidateLabel(chosenCand) : chosenInfo.text)
      },
      {
        cls: "is-keep",
        text:
          keepCand && chosenCand && keepCand === chosenCand
            ? "Giữ nguyên (trùng phương án chọn)"
            : "Giữ nguyên"
      },
      {
        cls: "is-next",
        text:
          nextBest.length > 0
            ? "Kế tiếp: " +
              nextBest
                .map(function (c) {
                  return formatCandidateLabel(c);
                })
                .join("; ")
            : "Phương án kế tiếp"
      },
      {
        cls: "is-actor",
        text: "Quỹ đạo dự đoán đối tượng"
      }
    ];
    legendItems.forEach(function (item) {
      const li = createEl("li");
      li.appendChild(createEl("span", "legend-swatch " + item.cls));
      li.appendChild(createEl("span", null, item.text));
      legend.appendChild(li);
    });

    if (els.topdownActorsNote) {
      if (topActors.length > 0) {
        const desc = topActors
          .map(function (a) {
            const isPri = hasPrimary && a && hasValue(a.id) && String(a.id) === primaryKey;
            const tag = isPri ? " [chính]" : "";
            return (
              formatActorId(a ? a.id : null) +
              " (" +
              getClassLabel(a ? a.cls : null) +
              ")" +
              tag
            );
          })
          .join(" · ");
        els.topdownActorsNote.textContent = "Đối tượng hiển thị: " + desc;
      } else {
        els.topdownActorsNote.textContent = "Không có đối tượng trong khung nhìn.";
      }
    }
  }

  function renderFrame(index) {
    const caseData = state.caseData;
    const frames = caseData && Array.isArray(caseData.frames) ? caseData.frames : [];
    if (frames.length === 0) {
      els.frameSlider.min = "0";
      els.frameSlider.max = "0";
      els.frameSlider.value = "0";
      els.frameSlider.disabled = true;
      els.btnPrev.disabled = true;
      els.btnNext.disabled = true;
      els.frameReadout.textContent = "Không có khung hình";
      renderRiskBanner(null, null);
      renderCandidatesNote(null);
      clearNode(els.candidatesBody);
      renderTopdownSvg(null, null);
      return;
    }

    const clamped = clamp(index, 0, frames.length - 1);
    state.frameIndex = clamped;
    const frame = frames[clamped];
    const chosenCand = findChosenCandidate(frame);

    els.frameSlider.min = "0";
    els.frameSlider.max = String(frames.length - 1);
    els.frameSlider.value = String(clamped);
    els.frameSlider.disabled = frames.length <= 1;
    els.frameSlider.setAttribute(
      "aria-valuetext",
      "Khung " + (clamped + 1) + " / " + frames.length + ", t = " + formatSeconds(frame.t, 1)
    );

    els.btnPrev.disabled = clamped <= 0;
    els.btnNext.disabled = clamped >= frames.length - 1;

    const dtPart =
      isFiniteNum(caseData.dt) ? " · dt = " + formatSeconds(caseData.dt, 1) : "";
    els.frameReadout.textContent =
      "Khung " +
      (clamped + 1) +
      "/" +
      frames.length +
      " · t = " +
      formatSeconds(frame.t, 1) +
      dtPart;

    renderRiskBanner(frame, chosenCand);
    renderCandidatesNote(frame);
    renderCandidatesTable(frame, chosenCand);
    renderTopdownSvg(frame, chosenCand);
  }

  async function loadCaseById(caseId) {
    showError("");
    updateCaseMeta(caseId);
    if (state.usingStatic) {
      state.caseData = state.staticCaseData;
      renderFrame(0);
      return;
    }
    if (!hasValue(caseId)) {
      state.caseData = null;
      renderFrame(0);
      return;
    }
    try {
      const data = await fetchJson(API_CASE_BASE + encodeURIComponent(caseId));
      state.caseData = data;
      renderFrame(0);
    } catch (err) {
      showError("Không tải được tình huống (" + caseId + "): " + err.message);
    }
  }

  function bindEvents() {
    els.caseSelect.addEventListener("change", function () {
      loadCaseById(els.caseSelect.value);
    });

    els.frameSlider.addEventListener("input", function () {
      const idx = Number.parseInt(els.frameSlider.value, 10);
      if (Number.isFinite(idx)) {
        renderFrame(idx);
      }
    });

    els.btnPrev.addEventListener("click", function () {
      renderFrame(state.frameIndex - 1);
    });

    els.btnNext.addEventListener("click", function () {
      renderFrame(state.frameIndex + 1);
    });

    document.addEventListener("keydown", function (ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) {
        return;
      }
      if (
        ev.key !== "ArrowLeft" &&
        ev.key !== "ArrowRight" &&
        ev.key !== "Home" &&
        ev.key !== "End"
      ) {
        return;
      }
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName;
        // Let native controls (<select>, <input>, <textarea>) handle keys directly.
        if (
          tag === "SELECT" ||
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          active.isContentEditable
        ) {
          return;
        }
      }
      const frames =
        state.caseData && Array.isArray(state.caseData.frames) ? state.caseData.frames : [];
      if (frames.length <= 1) {
        return;
      }
      ev.preventDefault();
      if (ev.key === "ArrowLeft") {
        renderFrame(state.frameIndex - 1);
      } else if (ev.key === "ArrowRight") {
        renderFrame(state.frameIndex + 1);
      } else if (ev.key === "Home") {
        renderFrame(0);
      } else if (ev.key === "End") {
        renderFrame(frames.length - 1);
      }
    });
  }

  function buildStaticCaseEntry(caseData, fallbackId) {
    return {
      id: (caseData && caseData.id) || fallbackId || "static_case",
      title: (caseData && (caseData.title_vi || caseData.title || caseData.id)) || "Tình huống tĩnh",
      map: (caseData && (caseData.map_vi || caseData.map)) || "",
      category: (caseData && (caseData.category_vi || caseData.category)) || ""
    };
  }

  function normalizeCasesList(raw) {
    if (Array.isArray(raw)) {
      return raw;
    }
    if (raw && Array.isArray(raw.cases)) {
      return raw.cases;
    }
    return [];
  }

  async function loadStaticPair(configUrl, caseUrl, noteText) {
    const results = await Promise.all([fetchJson(configUrl), fetchJson(caseUrl)]);
    state.usingStatic = true;
    state.config = results[0];
    state.staticCaseData = results[1];
    state.caseData = results[1];
    state.cases = [buildStaticCaseEntry(results[1], caseUrl)];
    setSourceNote(noteText);
  }

  async function loadInitialData() {
    const params = new URLSearchParams(window.location.search);
    const customConfig = params.get("config");
    const customCase = params.get("case");
    if (isSafeRelativeUrl(customConfig) && isSafeRelativeUrl(customCase)) {
      await loadStaticPair(customConfig, customCase, "dữ liệu tĩnh");
      return;
    }

    try {
      const results = await Promise.all([
        fetchJson(API_CONFIG_URL),
        fetchJson(API_CASES_URL)
      ]);
      state.usingStatic = false;
      state.config = results[0];
      state.cases = normalizeCasesList(results[1]);
      setSourceNote("");
      if (state.cases.length > 0 && hasValue(state.cases[0].id)) {
        try {
          state.caseData = await fetchJson(
            API_CASE_BASE + encodeURIComponent(state.cases[0].id)
          );
        } catch (caseErr) {
          state.caseData = null;
          showError("Không tải được tình huống (" + state.cases[0].id + "): " + caseErr.message);
        }
      } else {
        state.caseData = null;
      }
      return;
    } catch (apiErr) {
      // Optional static fallback when opened offline without the backend running.
      const fallbackPairs = [
        ["./real_config.json", "./real_case_4frames.json", "dữ liệu tĩnh"],
        ["./sample_config.json", "./sample_case.json", "dữ liệu mẫu"]
      ];
      for (let i = 0; i < fallbackPairs.length; i += 1) {
        try {
          await loadStaticPair(fallbackPairs[i][0], fallbackPairs[i][1], fallbackPairs[i][2]);
          return;
        } catch (_fallbackErr) {
          // Continue to next static candidate.
        }
      }
      throw apiErr;
    }
  }

  function cacheElements() {
    els.error = byId("page-error");
    els.pagePill = byId("page-pill");
    els.chain = byId("decision-chain");
    els.weightsBody = byId("weights-body");
    els.severityFormula = byId("severity-formula");
    els.caseSelect = byId("case-select");
    els.caseMeta = byId("case-meta");
    els.frameSlider = byId("frame-slider");
    els.btnPrev = byId("btn-prev");
    els.btnNext = byId("btn-next");
    els.frameReadout = byId("frame-readout");
    els.riskBanner = byId("risk-banner");
    els.riskAlertBox = byId("risk-alert-box");
    els.riskPConflict = byId("risk-p-conflict");
    els.riskTta = byId("risk-tta");
    els.riskActor = byId("risk-actor");
    els.riskAlert = byId("risk-alert");
    els.riskMode = byId("risk-mode");
    els.riskChosen = byId("risk-chosen");
    els.riskEgoV = byId("risk-ego-v");
    els.candidatesNote = byId("candidates-note");
    els.candidatesBody = byId("candidates-body");
    els.topdownScale = byId("topdown-scale");
    els.topdownSvg = byId("topdown-svg");
    els.topdownLegend = byId("topdown-legend");
    els.topdownActorsNote = byId("topdown-actors-note");
    els.physicsBody = byId("physics-body");
    els.fleetAbsBody = byId("fleet-abs-body");
  }

  async function init() {
    cacheElements();
    bindEvents();
    try {
      await loadInitialData();
      if (state.config) {
        renderChain(state.config.chain, state.config.physics);
        renderClassWeights(state.config);
        renderPhysics(state.config.physics, state.config.fleet_abs);
      }
      const firstId = state.cases.length > 0 ? state.cases[0].id : "";
      renderCaseSelect(state.cases, firstId);
      renderFrame(0);
    } catch (err) {
      showError("Không thể tải dữ liệu cho trang Cách xe xử lý: " + err.message);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
