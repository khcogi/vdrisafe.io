// Pure helpers for T-177: upload validation, progress formatting, error classification,
// LiDAR default decision, and open-loop brake comparison verdict/view-model.
// Zero DOM or browser globals so Node tests (test_t177.mjs) can import this directly.

export const MAX_UPLOAD_FILES = 4;
export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MiB
export const FORBIDDEN_UPLOAD_MSG = 'Tải tập chỉ bật khi máy chủ cho phép.';
export const OPEN_LOOP_NOTE_FALLBACK = 'Các phương tiện khác chạy theo bản ghi gốc (mô phỏng vòng hở).';

/**
 * Check whether a filename ends with .zip (case-insensitive).
 * @param {string} name
 * @returns {boolean}
 */
export function isZipFilename(name) {
  return typeof name === 'string' && /\.zip$/i.test(name.trim());
}

/**
 * Format byte count into a short human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

/**
 * Validate a FileList or array of file-like objects ({ name, size }).
 * Rules: 1..4 .zip files, each > 0 bytes and <= 150 MB.
 * @param {Iterable<{name?: string, size?: number}>|null|undefined} fileList
 * @param {{ maxFiles?: number, maxBytes?: number }} [opts]
 * @returns {{ ok: boolean, errors: string[], files: Array<{name?: string, size?: number}> }}
 */
export function validateUploadFiles(fileList, opts = {}) {
  const maxFiles = opts.maxFiles ?? MAX_UPLOAD_FILES;
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  const files = fileList ? Array.from(fileList) : [];
  const errors = [];

  if (files.length === 0) {
    errors.push('Chưa chọn tệp .zip nào.');
    return { ok: false, errors, files: [] };
  }
  if (files.length > maxFiles) {
    errors.push(`Chỉ chọn tối đa ${maxFiles} tệp .zip mỗi lần tải (đang chọn ${files.length}).`);
  }

  for (const f of files) {
    const name = typeof f?.name === 'string' && f.name.trim() ? f.name.trim() : '(không tên)';
    const size = typeof f?.size === 'number' && Number.isFinite(f.size) ? f.size : -1;
    if (!isZipFilename(name)) {
      errors.push(`${name}: chỉ chấp nhận tệp .zip.`);
    }
    if (size <= 0) {
      errors.push(`${name}: tệp rỗng hoặc không đọc được kích thước.`);
    } else if (size > maxBytes) {
      errors.push(`${name}: vượt quá giới hạn 150 MB (${formatBytes(size)}).`);
    }
  }

  return { ok: errors.length === 0, errors, files };
}

/**
 * Classify an error thrown by POST /api/v1/episodes/upload.
 * - 403 -> fixed Vietnamese message + forbidden flag + stop batch.
 * - 429 -> preserve server Vietnamese detail + stop batch.
 * - 400 / 413 / others -> preserve server Vietnamese detail as-is.
 * @param {{ status?: number, detail?: string, message?: string }|Error|null|undefined} err
 * @returns {{ status: number|null, forbidden: boolean, stopBatch: boolean, message: string }}
 */
export function classifyUploadError(err) {
  const status = typeof err?.status === 'number' ? err.status : null;
  if (status === 403) {
    return {
      status: 403,
      forbidden: true,
      stopBatch: true,
      message: FORBIDDEN_UPLOAD_MSG,
    };
  }
  const detail = typeof err?.detail === 'string' && err.detail.trim() ? err.detail.trim() : null;
  const rawMsg = typeof err?.message === 'string' && err.message.trim() ? err.message.trim() : null;
  const message = detail || rawMsg || (status != null ? `Lỗi ${status}` : 'Lỗi tải tệp lên máy chủ.');
  return {
    status,
    forbidden: false,
    stopBatch: status === 429,
    message,
  };
}

/**
 * Format the Vietnamese progress status line while the brain runs on LiDAR.
 * @param {number|null|undefined} n
 * @returns {string}
 */
export function formatProgressText(n) {
  const count = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  return `Bộ não đang chạy trên LiDAR… ${count} khung`;
}

/**
 * Compute collision verdict from min_gap_m.
 * Contract: "Không va chạm" if min_gap_m > 0 else "Va chạm".
 * Null/non-finite values return a neutral "Chưa có dữ liệu" state.
 * @param {number|null|undefined} minGapM
 * @returns {{ text: string, ok: boolean|null, collision: boolean|null }}
 */
export function brakeVerdict(minGapM) {
  if (typeof minGapM !== 'number' || !Number.isFinite(minGapM)) {
    return { text: 'Chưa có dữ liệu', ok: null, collision: null };
  }
  if (minGapM > 0) {
    return { text: 'Không va chạm', ok: true, collision: false };
  }
  return { text: 'Va chạm', ok: false, collision: true };
}

/**
 * Build the normalized 2-row brake comparison view model from GET /api/v1/episodes/{id}/response.
 * Rows: "Có bộ não phanh" (key: 'phanh') vs "Không phanh" (key: 'khong_phanh').
 * @param {object|null|undefined} resp
 * @returns {{
 *   available: boolean,
 *   reason: string|null,
 *   fromT: number|null,
 *   v0Mps: number|null,
 *   v0Kmh: number|null,
 *   rows: Array<{ key: string, title: string, label: string, minGapM: number|null, stopDistM: number|null, verdict: { text: string, ok: boolean|null, collision: boolean|null } }>,
 *   note: string
 * }}
 */
export function buildBrakeResultModel(resp) {
  const note = typeof resp?.note === 'string' && resp.note.trim()
    ? resp.note.trim()
    : OPEN_LOOP_NOTE_FALLBACK;

  if (!resp || !resp.available) {
    return {
      available: false,
      reason: typeof resp?.reason === 'string' && resp.reason.trim() ? resp.reason.trim() : null,
      fromT: null,
      v0Mps: null,
      v0Kmh: null,
      rows: [],
      note,
    };
  }

  const variants = Array.isArray(resp.variants) ? resp.variants : [];
  const findVariant = (key, fallbackIdx) =>
    variants.find((v) => v && v.key === key) || (variants[fallbackIdx] && !variants[fallbackIdx].key ? variants[fallbackIdx] : null);

  const vBrake = findVariant('phanh', 0);
  const vKeep = findVariant('khong_phanh', 1);

  const toRow = (key, title, v) => {
    const minGapM = typeof v?.min_gap_m === 'number' && Number.isFinite(v.min_gap_m) ? v.min_gap_m : null;
    const stopDistM = typeof v?.stop_dist_m === 'number' && Number.isFinite(v.stop_dist_m) ? v.stop_dist_m : null;
    const label = typeof v?.label === 'string' && v.label.trim() ? v.label.trim() : title;
    return {
      key,
      title,
      label,
      minGapM,
      stopDistM,
      verdict: brakeVerdict(minGapM),
    };
  };

  const fromT = typeof resp.from_t === 'number' && Number.isFinite(resp.from_t) ? resp.from_t : null;
  const v0Mps = typeof resp.v0_mps === 'number' && Number.isFinite(resp.v0_mps) ? resp.v0_mps : null;
  const v0Kmh = v0Mps != null ? v0Mps * 3.6 : null;

  return {
    available: true,
    reason: null,
    fromT,
    v0Mps,
    v0Kmh,
    rows: [
      toRow('phanh', 'Có bộ não phanh', vBrake),
      toRow('khong_phanh', 'Không phanh', vKeep),
    ],
    note,
  };
}

/**
 * Decide whether an episode should default to LiDAR 3D view on open.
 * Uploaded episodes have no camera images and should default to LiDAR 3D.
 * @param {{ isUploaded?: boolean, hasCamera?: boolean|null, isPair?: boolean, isLive?: boolean }} info
 * @returns {boolean}
 */
export function shouldDefaultToLidar(info) {
  if (!info || info.isLive || info.isPair) return false;
  if (info.isUploaded) return true;
  return info.hasCamera === false;
}
