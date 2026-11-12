import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReservationSession, formatDateJa } from '../server/engine.js';
import { createMockExtractor } from '../server/llm.js';
import { matchPlace, similarity } from '../server/places.js';
import { summarizeUsage } from '../server/pricing.js';
import { bookingsToCsv } from '../server/store.js';

// 2026-10-31(土) 12:00 JST を「現在」に固定
const NOW = new Date('2026-10-31T12:00:00+09:00');
const places = [
  { name: '津川', aliases: ['つがわ'], reading: '' },
  { name: '室谷', aliases: [], reading: '' },
  { name: '津川病院', aliases: ['つがわ病院', 'ツガワ病院'], reading: '' },
];

function make(extractor = createMockExtractor()) {
  const saved = [];
  const s = new ReservationSession({ extractor, places, save: (r) => saved.push(r), now: () => NOW, makeId: () => 'T1' });
  return { s, saved };
}

test('要件定義書の例: 1回の発話で4項目が揃い、確認→予約確定まで進む', async () => {
  const { s, saved } = make();
  s.start();
  const r1 = await s.turn('田中です。明日の朝10時に、室谷の自宅から津川病院まで行きたいんだけど');
  assert.equal(r1.phase, 'confirming');
  assert.match(r1.reply, /田中様/);
  assert.match(r1.reply, /明日、11月1日日曜日の午前10時/);
  assert.match(r1.reply, /室谷の自宅から津川病院まで/);
  assert.equal(saved.length, 0, '確認前は保存しない');

  const r2 = await s.turn('はい');
  assert.equal(r2.phase, 'done');
  assert.equal(r2.done, true);
  assert.match(r2.reply, /予約を受け付けました/);
  assert.equal(saved.length, 1);
  const b = saved[0];
  assert.equal(b.name, '田中');
  assert.equal(b.origin, '室谷の自宅');
  assert.equal(b.destination, '津川病院');
  assert.equal(b.datetimeIso, '2026-11-01T10:00:00+09:00');
  assert.equal(b.originPlace, '室谷');
  assert.equal(b.destinationPlace, '津川病院');
});

test('不足項目は1つずつ聞き返す', async () => {
  const { s } = make();
  s.start();
  const r1 = await s.turn('田中です。室谷の自宅から津川病院まで');
  assert.equal(r1.phase, 'collecting');
  assert.match(r1.reply, /日にちと時間/);
  const r2 = await s.turn('明日の朝9時');
  assert.equal(r2.phase, 'confirming');
  assert.match(r2.reply, /午前9時/);
});

test('時刻があいまい(朝だけ)なら、時刻を聞き返す', async () => {
  const { s } = make();
  s.start();
  const r1 = await s.turn('田中です。明日の朝、室谷から津川病院まで');
  assert.equal(r1.phase, 'collecting');
  assert.match(r1.reply, /何時ごろ/);
});

test('確認で「いいえ」+訂正 → 直して確認し直す(保存はまだしない)', async () => {
  const { s, saved } = make();
  s.start();
  await s.turn('田中です。明日の朝10時に室谷から津川病院まで');
  const r = await s.turn('いいえ、明日の午後2時にしてください');
  assert.equal(r.phase, 'confirming');
  assert.match(r.reply, /午後2時/);
  assert.equal(saved.length, 0);
  const r2 = await s.turn('はい');
  assert.equal(r2.phase, 'done');
  assert.equal(saved[0].datetimeIso, '2026-11-01T14:00:00+09:00');
});

test('確認で「いいえ」だけ → 直す場所を聞く', async () => {
  const { s } = make();
  s.start();
  await s.turn('田中です。明日の朝10時に室谷から津川病院まで');
  const r = await s.turn('いいえ');
  assert.equal(r.phase, 'collecting');
  assert.match(r.reply, /どの部分を直しますか/);
});

test('過去の日時は受け付けない', async () => {
  const { s } = make();
  s.start();
  const past = async () => ({
    fields: { name: '田中', origin: '室谷', destination: '津川病院', datetimeText: '昨日の10時', datetimeIso: '2026-10-30T10:00:00+09:00' },
    confirmation: 'none',
    usage: { inputTokens: 1, outputTokens: 1, latencyMs: 1 },
  });
  s.extractor = past;
  const r = await s.turn('田中です。昨日の朝10時に室谷から津川病院まで');
  assert.equal(r.phase, 'collecting');
  assert.match(r.reply, /すでに過ぎています/);
});

test('AI呼び出しが失敗しても落ちず、3回続けば終了する', async () => {
  const { s, saved } = make(async () => {
    throw new Error('boom');
  });
  s.start();
  assert.match((await s.turn('あ')).reply, /もう一度お願いします/);
  await s.turn('あ');
  const r = await s.turn('あ');
  assert.equal(r.phase, 'failed');
  assert.equal(saved.length, 0);
});

test('確認に答えない状態が続くと失敗終了(無限ループしない)', async () => {
  const { s } = make();
  s.start();
  await s.turn('田中です。明日の朝10時に室谷から津川病院まで');
  await s.turn('えーと');
  await s.turn('うーん');
  const r = await s.turn('えっと');
  assert.equal(r.phase, 'failed');
});

test('空の発話は聞き返す', async () => {
  const { s } = make();
  s.start();
  const r = await s.turn('   ');
  assert.match(r.reply, /聞こえませんでした/);
  assert.equal(r.phase, 'collecting');
});

test('地名照合: そのまま/別表記/近い表記/不一致', () => {
  assert.deepEqual(matchPlace('室谷の自宅', places).place, '室谷');
  assert.equal(matchPlace('津川病院まで', places).place, '津川病院'); // 長い地名を優先
  assert.equal(matchPlace('つがわ病院', places).kind, 'alias');
  assert.equal(matchPlace('東京駅', places).kind, 'none');
  assert.ok(similarity('津川病院', '津川病') > 0.6);
});

test('日時の読み上げ表現', () => {
  assert.equal(formatDateJa('2026-11-01T10:00:00+09:00', NOW), '明日、11月1日日曜日の午前10時');
  assert.equal(formatDateJa('2026-11-05T13:30:00+09:00', NOW), '11月5日木曜日の午後1時半');
  assert.equal(formatDateJa('2026-11-05T12:00:00+09:00', NOW), '11月5日木曜日の午後12時');
});

test('使用量: 単価が未設定なら金額は出さず、設定すれば計算する', () => {
  const calls = [
    { inputTokens: 1000, outputTokens: 50, latencyMs: 400 },
    { inputTokens: 1200, outputTokens: 60, latencyMs: 500 },
  ];
  const none = summarizeUsage({ llmCalls: calls, durationSec: 60, ttsChars: 200 }, {});
  assert.equal(none.inputTokens, 2200);
  assert.equal(none.outputTokens, 110);
  assert.equal(none.totalCost, null);

  const priced = summarizeUsage(
    { llmCalls: calls, durationSec: 60, ttsChars: 1_000_000 },
    { currency: 'USD', llm: { inputPerMillionTokens: 1, outputPerMillionTokens: 2 }, tts: { perMillionChars: 10 } },
  );
  // 2200*1/1e6 + 110*2/1e6 = 0.00242 、tts = 10
  assert.ok(Math.abs(priced.items.find((i) => i.key === 'llm').cost - 0.00242) < 1e-12);
  assert.equal(priced.items.find((i) => i.key === 'tts').cost, 10);
  assert.equal(priced.totalIsPartial, true);
});

test('CSV: カンマや改行を含む値をエスケープする', () => {
  const csv = bookingsToCsv([{ id: 'R1', name: '田中', origin: 'a,b', destination: '津川病院', datetimeIso: 'x' }]);
  assert.ok(csv.startsWith('﻿予約ID'));
  assert.match(csv, /"a,b"/);
});

test('保存先: 予約が1行のJSONとして追記される', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aga-'));
  process.env.DATA_DIR = dir;
  const { saveBooking, listBookings } = await import('../server/store.js');
  saveBooking({ id: 'R1', name: '田中' });
  saveBooking({ id: 'R2', name: '佐藤' });
  assert.deepEqual(listBookings().map((b) => b.id), ['R1', 'R2']);
  delete process.env.DATA_DIR;
});
