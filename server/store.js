import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function dataDir() {
  return process.env.DATA_DIR || path.join(__dirname, '..', 'data');
}
const file = () => path.join(dataDir(), 'bookings.jsonl');

export function saveBooking(record) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.appendFileSync(file(), JSON.stringify(record) + '\n', 'utf8');
}

export function listBookings() {
  try {
    return fs
      .readFileSync(file(), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

const COLS = [
  ['id', '予約ID'],
  ['createdAt', '受付日時'],
  ['name', '氏名'],
  ['origin', '出発地'],
  ['destination', '目的地'],
  ['datetimeIso', '希望日時'],
  ['originPlace', '出発地(地名リスト照合)'],
  ['destinationPlace', '目的地(地名リスト照合)'],
  ['fareLabel', '料金区分'],
  ['fareYen', '運賃(円)'],
  ['turns', 'やりとり回数'],
  ['durationSec', '通話秒数'],
  ['inputTokens', '入力トークン'],
  ['outputTokens', '出力トークン'],
];

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// スプレッドシートの1行(列の並びは COLS と同じ)
const jst = (iso) => {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return iso ?? '';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(t)).map((x) => [x.type, x.value]),
  );
  return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}`;
};

// 日時は日本時間の読みやすい形にして送る(CSVは従来どおりISO形式のまま)
export function bookingToRow(r) {
  return COLS.map(([k]) => (k === 'createdAt' || k === 'datetimeIso' ? jst(r[k]) : r[k] ?? ''));
}

// Googleスプレッドシートにそのまま取り込めるCSV(UTF-8, BOM付き)
export function bookingsToCsv(rows) {
  const head = COLS.map(([, label]) => csvCell(label)).join(',');
  const body = rows.map((r) => COLS.map(([k]) => csvCell(r[k])).join(','));
  return '﻿' + [head, ...body].join('\n') + '\n';
}
