import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = () => process.env.DATA_DIR_STATIC || path.join(__dirname, '..', 'data');

const DEFAULT_FARES = {
  resident: { label: '日常料金', yen: 500 },
  tourist: { label: '観光料金', yen: 800 },
};

function readJson(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), name), 'utf8'));
  } catch {
    return null;
  }
}

export function loadFares() {
  const f = readJson('fares.json');
  return {
    resident: { ...DEFAULT_FARES.resident, ...(f?.resident ?? {}) },
    tourist: { ...DEFAULT_FARES.tourist, ...(f?.tourist ?? {}) },
  };
}

/** 全角→半角、空白・ハイフン除去、大文字化 */
export function normalizeSerial(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[\s\-‐‑–—ー_]/g, '')
    .toUpperCase();
}

export function loadSerials() {
  const s = readJson('serials.json');
  return new Set((s?.codes ?? []).map(normalizeSerial).filter(Boolean));
}

/**
 * シリアルコードから料金区分を決める。
 * - 登録済み → 住民(日常料金)
 * - 空欄 / 未登録 → 観光料金
 * @returns {{ fareClass:'resident'|'tourist', label:string, yen:number, serialStatus:'none'|'valid'|'invalid', serialLast4:string|null }}
 */
export function resolveFare(serial, { fares = loadFares(), serials = loadSerials() } = {}) {
  const norm = normalizeSerial(serial);
  const status = !norm ? 'none' : serials.has(norm) ? 'valid' : 'invalid';
  const fareClass = status === 'valid' ? 'resident' : 'tourist';
  return {
    fareClass,
    label: fares[fareClass].label,
    yen: fares[fareClass].yen,
    serialStatus: status,
    serialLast4: status === 'valid' ? norm.slice(-4) : null, // 全桁は記録に残さない
  };
}
