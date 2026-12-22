import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scoreCase, evaluate, summarize, compareBaseline } from '../eval/evaluate.js';
import { guardFields } from '../server/guard.js';
import { loadPlaces } from '../server/places.js';

const load = (f) => JSON.parse(fs.readFileSync(new URL(`../eval/${f}`, import.meta.url), 'utf8'));
const tuning = load('cases.json');
const holdout = load('holdout.json');
const places = loadPlaces();
const usage = { inputTokens: 10, outputTokens: 5, latencyMs: 100 };
const good = { name: '田中', origin: '津川', destination: '津川病院', datetimeIso: '2026-11-01T10:00:00+09:00' };

test('評価文: 合計30件以上で、調整用と評価用に同じ文がない', () => {
  const texts = [...tuning.cases, ...holdout.cases].map((c) => c.text);
  assert.ok(texts.length >= 30);
  assert.equal(new Set(texts).size, texts.length);
  for (const c of [...tuning.cases, ...holdout.cases]) {
    assert.ok(c.category, c.text);
    assert.deepEqual(Object.keys(c.expect).filter((k) => k !== '_comment').sort(), ['datetimeIso', 'destination', 'name', 'origin']);
    if (c.expect.datetimeIso) assert.ok(Date.parse(c.expect.datetimeIso) > Date.parse(tuning.now), c.text);
  }
});

test('調整用の文: AIが正解を返したとき、補正が正解を壊さない', () => {
  for (const c of tuning.cases) {
    const { fields } = guardFields(c.expect, c.text, places);
    for (const k of Object.keys(good)) assert.equal(fields[k], c.expect[k], `${c.text} / ${k}`);
  }
});

test('採点: 正解・取れず(聞き返しで直せる)・誤りを分ける', () => {
  assert.deepEqual(scoreCase({ ...good, origin: '津川の自宅', datetimeIso: '2026-11-01T01:00:00Z' }, good, places), {
    name: 'ok', origin: 'ok', destination: 'ok', datetimeIso: 'ok',
  });
  assert.deepEqual(scoreCase({ ...good, name: null, origin: '津川駅' }, good, places), {
    name: 'missed', origin: 'wrong', destination: 'ok', datetimeIso: 'ok',
  });
  assert.equal(scoreCase(good, { ...good, name: null }, places).name, 'wrong', '言っていない項目を埋めたら誤り');
});

test('集計: 項目別・種類別の正答率と間違いの一覧。通信失敗は正答率に混ぜない', async () => {
  const cases = [
    { category: '基本', text: '田中です', expect: { name: '田中', origin: null, destination: null, datetimeIso: null } },
    { category: '方言', text: '佐藤だがね', expect: { name: '佐藤', origin: null, destination: null, datetimeIso: null } },
    { category: '方言', text: '失敗', expect: { name: null, origin: null, destination: null, datetimeIso: null } },
  ];
  const extractor = async ({ text }) => {
    if (text === '失敗') throw new Error('時間切れ');
    return { fields: { name: '田中', origin: null, destination: null, datetimeText: null, datetimeIso: null }, usage };
  };
  const s = summarize(await evaluate({ cases, extractor, now: new Date(tuning.now), places }));
  assert.deepEqual(s.fields.name, { ok: 1, total: 2 });
  assert.deepEqual(s.fields.origin, { ok: 2, total: 2 });
  assert.deepEqual(s.categories['方言'], { ok: 3, total: 4 });
  assert.deepEqual(s.overall, { ok: 7, total: 8 });
  assert.deepEqual(s.perfect, { ok: 1, total: 2 });
  assert.deepEqual(s.mistakes, [{ text: '佐藤だがね', category: '方言', field: 'name', kind: 'wrong', want: '佐藤', got: '田中' }]);
  assert.deepEqual(s.failures, [{ text: '失敗', message: '時間切れ' }]);
});

test('基準値との比較: 下がった項目を返す。文が変わっていれば比べない', () => {
  const now = { textsHash: 'a', model: 'm', overall: { ok: 6, total: 8 }, fields: { name: { ok: 1, total: 2 }, origin: { ok: 2, total: 2 } } };
  const base = { textsHash: 'a', model: 'm', overall: { ok: 7, total: 8 }, fields: { name: { ok: 2, total: 2 }, origin: { ok: 1, total: 2 } } };
  assert.deepEqual(compareBaseline(now, base), { comparable: true, dropped: ['overall', 'name'] });
  assert.deepEqual(compareBaseline(now, { ...base, textsHash: 'b' }), { comparable: false, dropped: [] });
  assert.deepEqual(compareBaseline(now, { ...base, model: 'x' }), { comparable: false, dropped: [] });
  assert.deepEqual(compareBaseline(now, undefined), { comparable: false, dropped: [] });
});
