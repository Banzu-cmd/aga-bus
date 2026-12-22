// 抽出の正確さを採点・集計する部品(通信はしない。run.js と自動テストから使う)
import crypto from 'node:crypto';
import { guardFields } from '../server/guard.js';
import { matchLocation } from '../server/places.js';

export const FIELDS = ['name', 'origin', 'destination', 'datetimeIso'];

function isCorrect(field, got, want, places) {
  if (want == null) return got == null;
  if (typeof got !== 'string') return false;
  if (field === 'datetimeIso') return Date.parse(got) === Date.parse(want);
  if (!got.includes(want)) return false; // 「室谷の自宅」は「室谷」の正解に含める
  // 「津川」が正解のとき「津川駅」「津川病院」は別の場所なので誤り
  return field === 'name' || matchLocation(got, places).place === matchLocation(want, places).place;
}

/** 項目ごとに ok / missed(取れず。聞き返しで直せる)/ wrong(違う値が入った)を返す */
export function scoreCase(fields, expect, places) {
  return Object.fromEntries(
    FIELDS.map((k) => [k, isCorrect(k, fields[k], expect[k], places) ? 'ok' : fields[k] == null ? 'missed' : 'wrong']),
  );
}

/** 1文ずつ抽出し、本番と同じ補正を通して採点する */
export async function evaluate({ cases, extractor, now, places, beforeEach = async () => {}, onResult = () => {} }) {
  const results = [];
  for (const [i, c] of cases.entries()) {
    await beforeEach(i);
    const r = { text: c.text, category: c.category, expect: c.expect };
    try {
      const ex = await extractor({ text: c.text, slots: {}, phase: 'collecting', now, places });
      const { fields, notes } = guardFields(ex.fields, c.text, places);
      Object.assign(r, { fields, notes, usage: ex.usage, score: scoreCase(fields, c.expect, places) });
    } catch (err) {
      r.error = err.message;
    }
    results.push(r);
    onResult(r);
  }
  return results;
}

export function summarize(results) {
  const tally = () => ({ ok: 0, total: 0 });
  const add = (t, ok) => { t.total++; if (ok) t.ok++; };
  const s = {
    textsHash: crypto.createHash('sha256').update(JSON.stringify(results.map((r) => [r.text, r.expect]))).digest('hex').slice(0, 16),
    overall: tally(), perfect: tally(), fields: Object.fromEntries(FIELDS.map((k) => [k, tally()])),
    categories: {}, mistakes: [], failures: [],
  };
  for (const r of results) {
    if (r.error) { s.failures.push({ text: r.text, message: r.error }); continue; }
    add(s.perfect, FIELDS.every((k) => r.score[k] === 'ok'));
    for (const k of FIELDS) {
      const ok = r.score[k] === 'ok';
      add(s.overall, ok);
      add(s.fields[k], ok);
      add((s.categories[r.category] ??= tally()), ok);
      if (!ok) s.mistakes.push({ text: r.text, category: r.category, field: k, kind: r.score[k], want: r.expect[k], got: r.fields[k] ?? null });
    }
  }
  return s;
}

/** 前に保存した基準値より下がった項目を返す。文かモデルが違うときは比べない */
export function compareBaseline(summary, base) {
  if (!base || base.textsHash !== summary.textsHash || base.model !== summary.model) return { comparable: false, dropped: [] };
  const rate = (t) => t.ok / t.total;
  const dropped = [];
  if (rate(summary.overall) < rate(base.overall)) dropped.push('overall');
  for (const k of Object.keys(summary.fields)) if (rate(summary.fields[k]) < rate(base.fields[k])) dropped.push(k);
  return { comparable: true, dropped };
}
