// AIの抽出結果を、利用者の発話と突き合わせて確かめる安全装置。
// AIが「決めつけ」で埋めた項目を取り除き、聞き返しに回す。

const GENERIC_SUFFIX = /(病院|医院|クリニック|診療所|駅|役場|支所|酒造|温泉|センター)$/;
const PERIOD_WORDS = /(午前|午後|朝|昼|正午|夕|夜|晩|深夜|未明|AM|PM|am|pm)/;

/** 全角数字などを半角に */
const norm = (s) => String(s ?? '').normalize('NFKC');

/** 地名リストの地名として出てきた値が、発話の根拠なしに当てはめられていないか */
function groundedPlace(value, text, places) {
  const p = places.find((x) => x.name === value);
  if (!p) return true; // リストにない言葉はそのまま(聞こえたままの出力)
  const t = norm(text);
  const keys = [p.name, ...(p.aliases ?? []), p.reading].filter(Boolean).map(norm);
  if (keys.some((k) => t.includes(k))) return true;
  const stem = p.name.replace(GENERIC_SUFFIX, '');
  // 「病院」だけでは根拠にならない。固有の部分(津川 など)が発話にあるか
  return stem.length >= 2 && stem !== p.name && t.includes(norm(stem));
}

/** 午前/午後が分からない「10時」を、日時として確定させていないか */
function ambiguousClock(text) {
  const t = norm(text);
  if (PERIOD_WORDS.test(t)) return false;
  const m = t.match(/(\d{1,2})\s*時/);
  if (!m) return false;
  const h = Number(m[1]);
  return h >= 1 && h <= 12; // 13時以降の24時間表記は曖昧ではない
}

/** AIの出力が別表記とぴったり同じなら、地名リストの正式名称に直す(「麒麟山」→「麒麟山酒造」) */
function canonicalName(value, places) {
  const v = norm(value).replace(/\s+/g, '').toLowerCase();
  for (const p of places) {
    if ((p.aliases ?? []).some((a) => norm(a).replace(/\s+/g, '').toLowerCase() === v)) return p.name;
  }
  return value;
}

/**
 * @returns {{ fields: object, notes: string[] }}
 */
export function guardFields(fields = {}, text = '', places = []) {
  const out = { ...fields };
  const notes = [];
  for (const k of ['origin', 'destination']) {
    if (typeof out[k] === 'string' && out[k] && !groundedPlace(out[k], text, places)) {
      notes.push(`${k}: 発話に根拠がないため取り消し(${out[k]})`);
      out[k] = null;
    }
  }
  for (const k of ['origin', 'destination']) {
    if (typeof out[k] === 'string' && out[k]) {
      const c = canonicalName(out[k], places);
      if (c !== out[k]) {
        notes.push(`${k}: 別表記を正式名称に変更(${out[k]}→${c})`);
        out[k] = c;
      }
    }
  }
  if (out.datetimeIso && ambiguousClock(text)) {
    notes.push('datetimeIso: 午前/午後が不明なため取り消し');
    out.datetimeIso = null;
    out.datetimeText = out.datetimeText ?? norm(text).match(/[^\s、。]*\d{1,2}\s*時[^\s、。]*/)?.[0] ?? null;
  }
  return { fields: out, notes };
}
