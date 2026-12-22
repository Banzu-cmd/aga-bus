// AIの抽出結果を、利用者の発話と突き合わせて確かめる安全装置。
// AIが「決めつけ」で埋めた項目を取り除き、聞き返しに回す。

const GENERIC_SUFFIX = /(病院|医院|クリニック|診療所|駅|役場|支所|酒造|温泉|センター)$/;
// ひらがなの「あさ」は「あさって」、「よる」は「〜による」と紛れるため入れない
const PERIOD_WORDS = /(午前|午後|朝|昼|正午|夕|夜|晩|深夜|未明|ごぜん|ごご|ゆうがた|おひる|AM|PM|am|pm)/;

const DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const KANA = { いち: 1, に: 2, さん: 3, よ: 4, ご: 5, ろく: 6, しち: 7, なな: 7, はち: 8, く: 9 };
// 「10時」「十時」「じゅうじ」。「10時間」「さんじゅう」「くじら」は時刻ではないので除く
const CLOCK = /(\d{1,2})\s*時(?!間)|(二?十)?([一二三四五六七八九])?時(?!間)|(に?じゅう)?(いち|に|さん|よ|ご|ろく|しち|なな|はち|く)?じ(?!ゅ|ら|かん)/g;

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

/** 発話の中で最後に言われた時刻(言い直しは後のほうが正しい)。なければ null */
function lastClock(text) {
  let last = null;
  for (const m of norm(text).matchAll(CLOCK)) {
    const [, num, kanjiTen, kanjiOne, kanaTen, kanaOne] = m;
    const ten = kanjiTen ?? kanaTen;
    if (!num && !ten && !kanjiOne && !kanaOne) continue; // 「何時」「同じ」など
    const tens = !ten ? 0 : /^[二に]/.test(ten) ? 20 : 10;
    const hour = num ? Number(num) : tens + (DIGITS[kanjiOne] ?? KANA[kanaOne] ?? 0);
    last = { hour, index: m.index, length: m[0].length };
  }
  return last;
}

/** 午前/午後が分からない「10時」を、日時として確定させていないか */
function ambiguousClock(text) {
  if (PERIOD_WORDS.test(norm(text))) return false;
  const clock = lastClock(text);
  return !!clock && clock.hour >= 1 && clock.hour <= 12; // 13時以降の24時間表記は曖昧ではない
}

/** 時刻の前後を、読点・空白までひとまとまりで取り出す(「明日の10時に」) */
function clockPhrase(text) {
  const t = norm(text);
  const { index, length } = lastClock(text);
  const before = t.slice(0, index).match(/[^\s、。]*$/)[0];
  const after = t.slice(index + length).match(/^[^\s、。]*/)[0];
  return before + t.slice(index, index + length) + after;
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
    out.datetimeText = out.datetimeText ?? clockPhrase(text);
  }
  return { fields: out, notes };
}
