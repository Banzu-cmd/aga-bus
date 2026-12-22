import test from 'node:test';
import assert from 'node:assert/strict';
import { guardFields } from '../server/guard.js';

const places = [
  { name: '津川', aliases: ['つがわ'], reading: '' },
  { name: '室谷', aliases: [], reading: '' },
  { name: '津川病院', aliases: ['つがわ病院', 'ツガワ病院'], reading: '' },
];
const g = (fields, text) => guardFields(fields, text, places);

test('「病院」だけで津川病院と決めつけたら取り消す', () => {
  const r = g({ destination: '津川病院' }, 'えーと、明日の10時にね、病院に行きたいんだけど');
  assert.equal(r.fields.destination, null);
  assert.equal(r.notes.length, 1);
});

test('根拠(正式名・別表記・固有部分)があれば残す', () => {
  assert.equal(g({ destination: '津川病院' }, '津川病院まで').fields.destination, '津川病院');
  assert.equal(g({ destination: '津川病院' }, 'つがわ病院まで').fields.destination, '津川病院');
  assert.equal(g({ destination: '津川病院' }, 'ツガワ病院に行きたい').fields.destination, '津川病院');
  assert.equal(g({ destination: '津川病院' }, '津川の病院まで').fields.destination, '津川病院');
  assert.equal(g({ origin: '室谷' }, '室谷の家から').fields.origin, '室谷');
});

test('地名リストにない言葉はそのまま通す', () => {
  assert.equal(g({ destination: '麒麟山酒造' }, '麒麟山酒造まで').fields.destination, '麒麟山酒造');
});

test('午前/午後が不明な「10時」は日時を確定させない', () => {
  const r = g({ datetimeIso: '2026-11-01T10:00:00+09:00', datetimeText: '明日の10時' }, '明日の10時にね');
  assert.equal(r.fields.datetimeIso, null);
  assert.equal(r.fields.datetimeText, '明日の10時');
});

test('時間帯の言葉や24時間表記があれば日時を残す', () => {
  for (const t of ['明日の朝10時', '明日の午後2時', '今日の夕方5時', '明日の14時', '11月5日の午前9時半', '明日の夜8時']) {
    assert.equal(g({ datetimeIso: '2026-11-01T10:00:00+09:00' }, t).fields.datetimeIso, '2026-11-01T10:00:00+09:00', t);
  }
});

import { loadPlaces, matchPlace, applyReadings } from '../server/places.js';

test('実際の地名リスト: 津川駅・麒麟山酒造が引ける', () => {
  const real = loadPlaces();
  assert.equal(matchPlace('津川駅の前', real).place, '津川駅');
  assert.equal(matchPlace('つがわ駅から', real).place, '津川駅');
  assert.equal(matchPlace('津川病院まで', real).place, '津川病院');
  assert.equal(matchPlace('きりんざん酒造に', real).place, '麒麟山酒造');
  assert.equal(matchPlace('麒麟山の酒蔵', real).place, '麒麟山酒造');
  assert.match(applyReadings('津川駅から麒麟山酒造まで', real), /つがわえき.*きりんざんしゅぞう/);
});

test('実際の地名リスト: 「駅」だけなら津川駅と決めつけない', () => {
  const real = loadPlaces();
  const gd = (f, t) => guardFields(f, t, real).fields;
  assert.equal(gd({ destination: '津川駅' }, '室谷から駅まで行きたい').destination, null);
  assert.equal(gd({ destination: '津川駅' }, '津川駅まで').destination, '津川駅');
  assert.equal(gd({ destination: '麒麟山酒造' }, '麒麟山の酒蔵に行きたい').destination, '麒麟山酒造');
  assert.equal(gd({ destination: '麒麟山酒造' }, 'きりんざん酒造まで').destination, '麒麟山酒造');
});

test('AIの出力が別表記と同じなら、正式名称に直す', () => {
  const real = loadPlaces();
  const r = guardFields({ origin: '津川駅', destination: '麒麟山' }, '津川駅から麒麟山までお願いします', real);
  assert.equal(r.fields.destination, '麒麟山酒造');
  assert.equal(r.fields.origin, '津川駅');
  assert.equal(guardFields({ origin: 'つがわ駅' }, 'つがわ駅から', real).fields.origin, '津川駅');
  // 「室谷の自宅」のように別表記と完全一致しない言葉は、利用者の言葉のまま残す
  assert.equal(guardFields({ origin: '室谷の自宅' }, '室谷の自宅から', real).fields.origin, '室谷の自宅');
});

import { looksLikeAddress, matchLocation } from '../server/places.js';

test('住所の判定: 番地・丁目・数字-数字は住所、町名だけは住所でない', () => {
  for (const t of ['津川1234番地', '阿賀町鹿瀬56-7', '上川3丁目', '津川１２３４番地の自宅', '津川五番地']) assert.equal(looksLikeAddress(t), true, t);
  for (const t of ['津川', '室谷の自宅', '津川病院', '津川駅']) assert.equal(looksLikeAddress(t), false, t);
});

test('住所は kind=address。含まれる地区名は place に入り、住所はそのまま残る', () => {
  const real = loadPlaces();
  const m = matchLocation('阿賀町鹿瀬56-7', real);
  assert.equal(m.kind, 'address');
  assert.equal(m.place, '鹿瀬');
  assert.equal(matchLocation('津川1234番地の自宅', real).place, '津川');
  assert.equal(matchLocation('津川病院', real).kind, 'exact');
  // 住所はガードで取り消されない
  assert.equal(guardFields({ origin: '津川1234番地' }, '津川1234番地の自宅から', real).fields.origin, '津川1234番地');
});

test('漢数字・ひらがなの時刻も、午前/午後が不明なら確定させない', () => {
  const iso = '2026-11-01T10:00:00+09:00';
  for (const t of ['明日の十時に', '明日の十一時半', '明日の三時に', '明日のじゅうじに', '明日のじゅういちじ', '明日のくじに', '明日のよじに', '明日の１０時に']) {
    const r = g({ datetimeIso: iso, datetimeText: t }, t);
    assert.equal(r.fields.datetimeIso, null, t);
    assert.equal(r.fields.datetimeText, t);
  }
});

test('漢数字・ひらがなでも、午前/午後か24時間表記が分かれば残す', () => {
  const iso = '2026-11-01T14:00:00+09:00';
  for (const t of ['明日の十四時に', '明日の二十時に', '明日のじゅうよじに', '明日のにじゅうじに', '明日の午後三時', '明日のごご三時', '明日の夕方ごじ']) {
    assert.equal(g({ datetimeIso: iso }, t).fields.datetimeIso, iso, t);
  }
});

test('時刻ではない「時」や「じ」は、午前/午後の確認に使わない', () => {
  const iso = '2026-11-01T14:00:00+09:00';
  for (const t of ['十時間くらい先', '3時間後', 'くじらの前から', 'さんじゅう分後', 'にじゅう日の件']) {
    assert.equal(g({ datetimeIso: iso }, t).fields.datetimeIso, iso, t);
  }
});

test('時刻を言い直したときは、最後の時刻で判断する', () => {
  const iso = '2026-11-01T15:00:00+09:00';
  assert.equal(g({ datetimeIso: iso }, '明日の10時、いや、15時に').fields.datetimeIso, iso);
  assert.equal(g({ datetimeIso: iso }, '明日の15時、いや、十時に').fields.datetimeIso, null);
});
