import test from 'node:test';
import assert from 'node:assert/strict';
import { appendToSheet, sheetsConfigFromEnv } from '../server/sheets.js';
import { bookingToRow } from '../server/store.js';

const rec = { id: 'R1', createdAt: '2026-11-07T00:00:00Z', name: '田中', origin: '室谷', destination: '津川', fareLabel: '日常料金', fareYen: 500, turns: 2 };
const cfg = { url: 'https://example.test/exec', token: 'T', timeoutMs: 1000 };
const reply = (status, text) => async () => ({ ok: status < 400, status, text: async () => text });

test('設定が無ければ送らない', async () => {
  assert.equal(sheetsConfigFromEnv({}), null);
  assert.deepEqual(await appendToSheet(rec, null), { ok: false, error: 'not-configured' });
});

test('行は列の順に並び、合言葉つきでPOSTされる', async () => {
  let sent;
  const f = async (url, opts) => { sent = { url, opts }; return { ok: true, status: 200, text: async () => '{"ok":true}' }; };
  const r = await appendToSheet(rec, cfg, f);
  assert.equal(r.ok, true);
  const body = JSON.parse(sent.opts.body);
  assert.equal(body.token, 'T');
  assert.deepEqual(body.row, bookingToRow(rec));
  assert.equal(body.row[0], 'R1');
  assert.equal(body.row[1], '2026/11/07 09:00'); // 日本時間
  assert.equal(body.row[2], '田中');
  assert.equal(body.row[8], '日常料金');
  assert.equal(body.row[9], 500);
  assert.equal(body.row.length, 14);
  assert.equal(sent.opts.redirect, 'follow');
});

test('失敗は例外にせず、理由を返す', async () => {
  assert.deepEqual(await appendToSheet(rec, cfg, reply(200, '{"ok":false,"error":"unauthorized"}')), { ok: false, error: 'unauthorized' });
  assert.match((await appendToSheet(rec, cfg, reply(200, '<html>ログイン</html>'))).error, /JSON/);
  assert.equal((await appendToSheet(rec, cfg, reply(500, ''))).error, 'HTTP 500');
  const boom = async () => { throw new Error('ENOTFOUND'); };
  assert.equal((await appendToSheet(rec, cfg, boom)).error, 'ENOTFOUND');
});
