import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'places.json');

export function loadPlaces(file = DEFAULT_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).places ?? [];
  } catch {
    return [];
  }
}

const norm = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function bigrams(s) {
  const set = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    set.set(g, (set.get(g) ?? 0) + 1);
  }
  return set;
}

// 文字2つ組の類似度(Dice係数)。短い地名向けの簡易な近さの指標。
export function similarity(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const bx = bigrams(x);
  const by = bigrams(y);
  let overlap = 0;
  for (const [g, c] of bx) overlap += Math.min(c, by.get(g) ?? 0);
  return (2 * overlap) / (x.length - 1 + (y.length - 1));
}

/**
 * 利用者の言葉(例: 「室谷の自宅」)から、地名リストの地名を探す。
 * 戻り値: { place, kind: 'exact'|'alias'|'fuzzy'|'none', score }
 *  - 地名が文中にそのまま含まれる → exact(長い地名を優先)
 *  - 別表記が含まれる → alias
 *  - どれも含まれないが近い表記がある → fuzzy(しきい値以上)
 */
export function matchPlace(text, places, threshold = 0.6) {
  const t = norm(text);
  if (!t || !places?.length) return { place: null, kind: 'none', score: 0 };

  const byLen = [...places].sort((a, b) => b.name.length - a.name.length);
  for (const p of byLen) {
    if (t.includes(norm(p.name))) return { place: p.name, kind: 'exact', score: 1 };
  }
  for (const p of byLen) {
    for (const al of p.aliases ?? []) {
      if (al && t.includes(norm(al))) return { place: p.name, kind: 'alias', score: 1 };
    }
  }
  let best = { place: null, kind: 'none', score: 0 };
  for (const p of places) {
    for (const cand of [p.name, ...(p.aliases ?? [])]) {
      const s = similarity(t, cand);
      if (s > best.score) best = { place: p.name, kind: 'fuzzy', score: s };
    }
  }
  return best.score >= threshold ? best : { place: null, kind: 'none', score: best.score };
}

// 読み上げ用: 地名に読みが登録されていれば置き換える(長い地名から先に)。
export function applyReadings(text, places) {
  let out = text;
  const withReading = (places ?? []).filter((p) => p.reading).sort((a, b) => b.name.length - a.name.length);
  for (const p of withReading) out = out.split(p.name).join(p.reading);
  return out;
}

// 住所らしい言い方か(番地・丁目・「1234番」・「56-7」など)。町名だけ(「津川」)は住所とみなさない。
export function looksLikeAddress(text) {
  const t = norm(text);
  return /(番地|丁目|\d+番|\d+号|\d+[-ー‐−の]\d+)/.test(t) || /[一二三四五六七八九十百]+(番地|丁目)/.test(t);
}

/**
 * 出発地・目的地の照合。住所なら kind を 'address' にし、含まれる地区名(津川 など)は
 * place に入れる(配車の目安になる地区)。住所そのものは予約データの出発地/目的地の欄に残る。
 */
export function matchLocation(text, places, threshold = 0.6) {
  if (looksLikeAddress(text)) {
    const area = matchPlace(text, places, 1.01); // 文中に地名が含まれる場合だけ拾う(あいまい一致はしない)
    return { place: area.place, kind: 'address', score: 1 };
  }
  return matchPlace(text, places, threshold);
}
