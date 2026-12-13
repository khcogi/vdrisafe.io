// Pure helpers for the live dashcam upload flow and 3D trajectory top-down plot.
// Kept free of DOM/browser globals so Node tests can import and verify them directly.

export const MAX_UPLOAD_MB = 300;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const ALLOWED_VIDEO_EXTS = Object.freeze(['.mp4', '.mov', '.avi', '.mkv']);
export const PUBLIC_DEMO_UPLOAD_MSG = 'Tải video chỉ bật khi chạy trên máy nội bộ.';

export const DEFAULT_TRAJ_VIEW = Object.freeze({
  xHalf: 18,
  zMin: -8,
  zMax: 44,
  pad: 12,
  egoW: 1.8,
  egoL: 4.4,
});

/**
 * Extract the lowercase file extension (including leading dot), or '' if absent.
 */
export function getFileExtension(filename) {
  const full = String(filename ?? '').trim();
  const base = full.slice(Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\')) + 1);
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx).toLowerCase();
}

/**
 * Format byte size into a compact human-readable string (B, KB, MB, GB).
 */
export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Validate a selected/dropped video file on the client before uploading.
 * Checks extension (.mp4, .mov, .avi, .mkv), non-empty size, and <= 300 MB limit.
 */
export function validateUploadFile(file, opts = {}) {
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  const allowedExts = opts.allowedExts ?? ALLOWED_VIDEO_EXTS;

  if (!file || typeof file !== 'object') {
    return {
      ok: false,
      code: 'no_file',
      error: 'Chưa chọn tệp video.',
      name: '',
      ext: '',
      sizeBytes: 0,
      sizeMb: 0,
    };
  }

  const name = String(file.name ?? '').trim();
  const ext = getFileExtension(name);
  const rawSize = Number(file.size);
  const sizeBytes = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
  const sizeMb = sizeBytes / (1024 * 1024);

  if (!allowedExts.includes(ext)) {
    return {
      ok: false,
      code: 'bad_ext',
      error: `Định dạng không hỗ trợ. Chỉ nhận ${allowedExts.join(', ')}.`,
      name,
      ext,
      sizeBytes,
      sizeMb,
    };
  }

  if (!Number.isFinite(rawSize) || rawSize <= 0) {
    return {
      ok: false,
      code: 'empty',
      error: 'Tệp video rỗng (0 B).',
      name,
      ext,
      sizeBytes: 0,
      sizeMb: 0,
    };
  }

  if (rawSize > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      code: 'too_large',
      error: `Tệp quá lớn (${sizeMb.toFixed(1)} MB). Giới hạn tối đa là ${maxMb} MB.`,
      name,
      ext,
      sizeBytes,
      sizeMb,
    };
  }

  return {
    ok: true,
    code: 'ok',
    error: null,
    name,
    ext,
    sizeBytes,
    sizeMb,
  };
}

/**
 * Parse an HTTP error response from POST /api/v1/live/upload.
 * Status 403 always maps to the public-demo message and sets isForbidden = true.
 * Other statuses (400, 413, 429, etc.) surface the Vietnamese {detail} as-is.
 */
export function parseUploadError(status, bodyText) {
  const code = Number(status) || 0;
  if (code === 403) {
    return {
      status: 403,
      isForbidden: true,
      message: PUBLIC_DEMO_UPLOAD_MSG,
    };
  }

  let detail = '';
  if (typeof bodyText === 'string' && bodyText.trim()) {
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed.detail === 'string' && parsed.detail.trim()) {
        detail = parsed.detail.trim();
      } else if (parsed && Array.isArray(parsed.detail)) {
        const msgs = parsed.detail.map((d) => (d && typeof d.msg === 'string' ? d.msg : '')).filter(Boolean);
        if (msgs.length) detail = msgs.join('; ');
      }
    } catch (_) {
      // Ignore JSON parse errors and fall back to status message.
    }
  } else if (bodyText && typeof bodyText === 'object' && typeof bodyText.detail === 'string') {
    detail = bodyText.detail.trim();
  }

  return {
    status: code,
    isForbidden: false,
    message: detail || `Tải video thất bại (mã lỗi ${code || 'không rõ'}).`,
  };
}

/**
 * Parse a single trajectory item (already an object or a JSON string).
 */
function parseTrajItem(item) {
  if (!item) return null;
  if (typeof item === 'string') {
    const s = item.trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_) {
      return null;
    }
  }
  return typeof item === 'object' && !Array.isArray(item) ? item : null;
}

/**
 * Parse payload from GET /api/v1/live/session/{sid}/traj?from=k.
 * Supports NDJSON text, JSON array, JSON object {lines|frames|items, next?, total?},
 * or a single trajectory frame object.
 */
export function parseTrajPayload(payload) {
  if (payload == null || payload === '') {
    return { lines: [], next: null, total: null };
  }

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return { lines: [], next: null, total: null };

    try {
      const parsed = JSON.parse(trimmed);
      return parseTrajPayload(parsed);
    } catch (_) {
      // Fall back to NDJSON (one JSON object per line).
      const lines = trimmed
        .split(/\r?\n/)
        .map((row) => parseTrajItem(row))
        .filter(Boolean);
      return { lines, next: null, total: null };
    }
  }

  if (Array.isArray(payload)) {
    const lines = payload.map(parseTrajItem).filter(Boolean);
    return { lines, next: null, total: null };
  }

  if (typeof payload === 'object') {
    const next = Number.isInteger(payload.next)
      ? payload.next
      : Number.isInteger(payload.next_from)
        ? payload.next_from
        : null;
    const total = Number.isInteger(payload.total)
      ? payload.total
      : Number.isInteger(payload.n_frames)
        ? payload.n_frames
        : null;

    const rawList = Array.isArray(payload.lines)
      ? payload.lines
      : Array.isArray(payload.frames)
        ? payload.frames
        : Array.isArray(payload.items)
          ? payload.items
          : null;

    if (rawList) {
      return { lines: rawList.map(parseTrajItem).filter(Boolean), next, total };
    }

    if ('ego' in payload || 'actors' in payload) {
      return { lines: [payload], next, total };
    }
  }

  return { lines: [], next: null, total: null };
}

/**
 * Merge a newly polled trajectory batch into accumulated polling state.
 * Deduplicates by numeric frame index `i` if the server replays earlier lines.
 */
export function mergeTrajBatch(state, batch) {
  const prev = {
    from: state?.from ?? 0,
    count: state?.count ?? 0,
    lastIdx: state?.lastIdx ?? -1,
    latest: state?.latest ?? null,
  };
  const lines = Array.isArray(batch?.lines) ? batch.lines : [];

  const fresh = [];
  let maxIdx = prev.lastIdx;
  for (const line of lines) {
    const idx = typeof line?.i === 'number' && Number.isFinite(line.i) ? line.i : null;
    if (idx !== null && prev.lastIdx >= 0 && idx <= prev.lastIdx) continue;
    fresh.push(line);
    if (idx !== null && idx > maxIdx) maxIdx = idx;
  }

  let count = prev.count + fresh.length;
  if (typeof batch?.total === 'number' && batch.total > count) {
    count = batch.total;
  }

  let from = prev.from + fresh.length;
  if (typeof batch?.next === 'number' && batch.next > from) {
    from = batch.next;
  } else if (typeof batch?.total === 'number' && batch.total > from) {
    from = batch.total;
  }

  const latest = fresh.length
    ? fresh[fresh.length - 1]
    : prev.latest || (lines.length ? lines[lines.length - 1] : null);

  return {
    from,
    count,
    lastIdx: maxIdx,
    latest,
  };
}

/**
 * Wrap angle in radians to [-PI, PI].
 */
export function normalizeAngle(rad) {
  let a = Number(rad) || 0;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Transform a point from world metres (x right, z forward) into the ego frame
 * (ego at origin, +x right, +z forward, heading vector (sin yaw, cos yaw)).
 */
export function worldToEgo(point, ego) {
  const ex = Number(ego?.x) || 0;
  const ez = Number(ego?.z) || 0;
  const eyaw = Number(ego?.yaw) || 0;
  const dx = (Number(point?.x) || 0) - ex;
  const dz = (Number(point?.z) || 0) - ez;
  const c = Math.cos(eyaw);
  const s = Math.sin(eyaw);
  return {
    x: dx * c - dz * s,
    z: dx * s + dz * c,
  };
}

/**
 * Default actor footprint (width, length in metres) if a trajectory line omits w/l.
 */
export function defaultActorDims(cls) {
  const k = String(cls ?? '').toLowerCase();
  if (k.includes('ped') || k.includes('person') || k.includes('nguoi')) return { w: 0.6, l: 0.6 };
  if (k.includes('moto') || k.includes('bike') || k.includes('bicycle') || k.includes('rider') || k.includes('xe_may')) {
    return { w: 0.8, l: 2.0 };
  }
  if (k.includes('truck') || k.includes('bus') || k.includes('tai')) return { w: 2.4, l: 7.5 };
  return { w: 1.8, l: 4.2 };
}

/**
 * Compute oriented rectangle corners in ego metres [FL, FR, RR, RL].
 * Heading vector is (sin yaw, cos yaw), right vector is (cos yaw, -sin yaw).
 */
export function orientedBoxCorners(cx, cz, yaw, w, l) {
  const hw = w / 2;
  const hl = l / 2;
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  return [
    [cx + hl * fx - hw * rx, cz + hl * fz - hw * rz],
    [cx + hl * fx + hw * rx, cz + hl * fz + hw * rz],
    [cx - hl * fx + hw * rx, cz - hl * fz + hw * rz],
    [cx - hl * fx - hw * rx, cz - hl * fz - hw * rz],
  ];
}

/**
 * Determine whether an actor's flags field indicates an alert/highlight state.
 */
export function isActorFlagged(flags) {
  if (!flags) return false;
  if (Array.isArray(flags)) return flags.length > 0;
  if (typeof flags === 'string') return flags.trim().length > 0;
  if (typeof flags === 'number') return flags !== 0;
  if (typeof flags === 'object') return Object.values(flags).some(Boolean);
  return Boolean(flags);
}

/**
 * Compute uniform-scale canvas projection parameters for a given view box.
 */
export function computePlotLayout(width, height, opts = {}) {
  const W = Math.max(1, Number(width) || 1);
  const H = Math.max(1, Number(height) || 1);
  const xHalf = opts.xHalf ?? DEFAULT_TRAJ_VIEW.xHalf;
  const zMin = opts.zMin ?? DEFAULT_TRAJ_VIEW.zMin;
  const zMax = opts.zMax ?? DEFAULT_TRAJ_VIEW.zMax;
  const pad = Math.min(opts.pad ?? DEFAULT_TRAJ_VIEW.pad, W / 4, H / 4);

  const availW = Math.max(1, W - 2 * pad);
  const availH = Math.max(1, H - 2 * pad);
  const scale = Math.min(availW / (2 * xHalf), availH / (zMax - zMin));
  const usedH = (zMax - zMin) * scale;
  const bottomY = (H + usedH) / 2;

  return {
    width: W,
    height: H,
    scale,
    u0: W / 2,
    v0: bottomY + zMin * scale,
    view: { xHalf, zMin, zMax, pad },
  };
}

/**
 * Project a point in ego metres (x right, z forward) to canvas pixels [u, v].
 */
export function egoToCanvas(x, z, layout) {
  return [
    layout.u0 + x * layout.scale,
    layout.v0 - z * layout.scale,
  ];
}

/**
 * Convert a single trajectory frame {i, t, ego, actors} from world metres
 * into top-down plot coordinates with ego at origin and actors as oriented boxes.
 */
export function trajFrameToPlot(frame, width, height, opts = {}) {
  const layout = computePlotLayout(width, height, opts);
  const egoW = opts.egoW ?? DEFAULT_TRAJ_VIEW.egoW;
  const egoL = opts.egoL ?? DEFAULT_TRAJ_VIEW.egoL;
  const egoWorld = frame?.ego ?? { x: 0, z: 0, yaw: 0, vx: 0, vz: 0 };
  const eyaw = Number(egoWorld.yaw) || 0;

  const egoCornersEgo = orientedBoxCorners(0, 0, 0, egoW, egoL);
  const egoCornersPx = egoCornersEgo.map(([x, z]) => egoToCanvas(x, z, layout));
  const egoHeadingEndPx = egoToCanvas(0, egoL / 2 + 1.8, layout);

  const rawActors = Array.isArray(frame?.actors) ? frame.actors : [];
  const actors = rawActors.map((a) => {
    const pos = worldToEgo(a, egoWorld);
    const relYaw = normalizeAngle((Number(a?.yaw) || 0) - eyaw);
    const fallback = defaultActorDims(a?.cls);
    const w = Number(a?.w) > 0 ? Number(a.w) : fallback.w;
    const l = Number(a?.l) > 0 ? Number(a.l) : fallback.l;
    const cornersEgo = orientedBoxCorners(pos.x, pos.z, relYaw, w, l);
    const cornersPx = cornersEgo.map(([x, z]) => egoToCanvas(x, z, layout));
    const centerPx = egoToCanvas(pos.x, pos.z, layout);
    const tipDist = l / 2 + 1.1;
    const headingEndPx = egoToCanvas(
      pos.x + tipDist * Math.sin(relYaw),
      pos.z + tipDist * Math.cos(relYaw),
      layout,
    );
    const { xHalf, zMin, zMax } = layout.view;
    const inBounds =
      Math.abs(pos.x) <= xHalf + l &&
      pos.z >= zMin - l &&
      pos.z <= zMax + l;

    return {
      id: a?.id ?? '?',
      cls: a?.cls ?? '',
      xEgo: pos.x,
      zEgo: pos.z,
      yawEgo: relYaw,
      w,
      l,
      cornersEgo,
      cornersPx,
      centerPx,
      headingEndPx,
      inBounds,
      flagged: isActorFlagged(a?.flags),
    };
  });

  return {
    width: layout.width,
    height: layout.height,
    scale: layout.scale,
    origin: [layout.u0, layout.v0],
    view: layout.view,
    ego: {
      centerPx: [layout.u0, layout.v0],
      cornersPx: egoCornersPx,
      headingEndPx: egoHeadingEndPx,
      w: egoW,
      l: egoL,
    },
    actors,
    actorCount: actors.length,
    frameIndex: typeof frame?.i === 'number' ? frame.i : null,
    t: typeof frame?.t === 'number' ? frame.t : null,
  };
}
