import test from 'node:test';
import assert from 'node:assert/strict';
import { ReservationSession } from '../server/engine.js';
import { isRestartRequest } from '../server/restart.js';
import { createMockExtractor } from '../server/llm.js';

const NOW = new Date('2026-10-31T12:00:00+09:00');
const places = [{ name: '室谷' }, { name: '津川病院' }];
const FULL = '田中です。明日の朝10時に室谷から津川病院まで';

function make() {
  const saved = [];
  let calls = 0;
  const mock = createMockExtractor();
  const extractor = (a) => { calls++; return mock(a); };
  const s = new ReservationSession({ extractor, places, save: (r) => saved.push(r), now: () => NOW });
  s.start();
  return { s, saved, calls: () => calls };
}

test('「最初からやり直す」の言い方を見分ける', () => {
  for (const t of ['最初からやり直す', '最初からやり直してください', 'すみません、はじめからやりなおしたいんだけど', 'もう一度最初からお願いします', '最初からもう一回お願い', '一からやり直させて', '全部やり直したい', 'やり直し', '最初から', '最初からでお願いします。']) {
    assert.equal(isRestartRequest(t), true, t);
  }
});

test('似た言葉では、集めた内容を消さない', () => {
  for (const t of ['最初から津川駅で待っています', 'やり直さなくていいです', '最初からやり直さなくて大丈夫', '最初からやり直しはしないで', '時間だけやり直したい', '津川駅からお願いします', '午後一からお願いします', 'もう一度お願いします', 'はい', FULL]) {
    assert.equal(isRestartRequest(t), false, t);
  }
});

test('確認中にやり直すと、内容を消して最初から聞く。AIは呼ばず、保存もしない', async () => {
  const { s, saved, calls } = make();
  assert.equal((await s.turn(FULL)).phase, 'confirming');
  const r = await s.turn('最初からやり直したい');
  assert.equal(calls(), 1);
  assert.equal(r.phase, 'collecting');
  assert.deepEqual(r.slots, { name: null, origin: null, destination: null, datetimeText: null, datetimeIso: null });
  assert.match(r.reply, /最初からお伺いします.*お名前.*出発地.*目的地.*時間/);
  assert.equal(saved.length, 0);

  assert.equal((await s.turn('佐藤です。明日の午後2時に室谷から津川病院まで')).phase, 'confirming');
  assert.equal((await s.turn('はい')).phase, 'done');
  assert.equal(saved[0].name, '佐藤');
  assert.equal(saved[0].datetimeIso, '2026-11-01T14:00:00+09:00');
});

test('途中まで集めた内容も消える', async () => {
  const { s } = make();
  assert.equal((await s.turn('田中です')).slots.name, '田中');
  assert.equal((await s.turn('最初からやり直す')).slots.name, null);
});

test('やり直しを繰り返しても、通話の上限で終わる', async () => {
  const { s, saved } = make();
  let r;
  for (let i = 0; i < 13; i++) r = await s.turn('最初からやり直す');
  assert.equal(r.phase, 'failed');
  assert.equal(saved.length, 0);
});

test('予約が確定したあとは、やり直しで消えない', async () => {
  const { s, saved } = make();
  await s.turn(FULL);
  await s.turn('はい');
  assert.equal((await s.turn('最初からやり直す')).phase, 'done');
  assert.equal(saved.length, 1);
});
