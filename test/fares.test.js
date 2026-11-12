import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFare, normalizeSerial } from '../server/fares.js';
import { ReservationSession } from '../server/engine.js';
import { createMockExtractor } from '../server/llm.js';
import { bookingsToCsv } from '../server/store.js';

const NOW = new Date('2026-10-31T12:00:00+09:00');
const fares = { resident: { label: '日常料金', yen: 500 }, tourist: { label: '観光料金', yen: 800 } };
const serials = new Set(['AGA1001DEMO']);
const fare = (s) => resolveFare(s, { fares, serials });

test('登録済みコード → 日常料金 / 空欄・未登録 → 観光料金', () => {
  assert.equal(fare('AGA-1001-DEMO').fareClass, 'resident');
  assert.equal(fare('AGA-1001-DEMO').yen, 500);
  assert.equal(fare('').fareClass, 'tourist');
  assert.equal(fare('').serialStatus, 'none');
  assert.equal(fare('AGA-9999-XXXX').fareClass, 'tourist');
  assert.equal(fare('AGA-9999-XXXX').serialStatus, 'invalid');
  assert.equal(fare(undefined).yen, 800);
});

test('入力ゆれ(全角・小文字・空白)を吸収し、記録にはコード全桁を残さない', () => {
  assert.equal(normalizeSerial(' aga-1001-demo '), 'AGA1001DEMO');
  assert.equal(fare('ａｇａ－１００１－ｄｅｍｏ').fareClass, 'resident');
  assert.equal(fare('AGA-1001-DEMO').serialLast4, 'DEMO');
  assert.equal(fare('').serialLast4, null);
});

async function book(f) {
  const saved = [];
  const s = new ReservationSession({
    extractor: createMockExtractor(), places: [], save: (r) => saved.push(r), now: () => NOW, makeId: () => 'T', fare: f,
  });
  s.start();
  const r1 = await s.turn('田中です。明日の朝10時に、室谷から津川まで行きたい');
  await s.turn('はい');
  return { r1, booking: saved[0] };
}

test('確認の読み上げに運賃が入り、予約データに区分と運賃が残る', async () => {
  const a = await book(fare('AGA-1001-DEMO'));
  assert.match(a.r1.reply, /運賃は日常料金の500円です/);
  assert.equal(a.booking.fareClass, 'resident');
  assert.equal(a.booking.fareYen, 500);

  const b = await book(fare(''));
  assert.match(b.r1.reply, /運賃は観光料金の800円です/);
  assert.equal(b.booking.fareClass, 'tourist');
  assert.equal(b.booking.fareYen, 800);
});

test('fare 省略時は観光料金、CSVに料金列が出る', async () => {
  const { booking } = await book(undefined);
  assert.equal(booking.fareYen, 800);
  const csv = bookingsToCsv([booking]);
  assert.match(csv, /料金区分,運賃\(円\)/);
  assert.match(csv, /観光料金,800/);
});
