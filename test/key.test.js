import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { checkApiKey, validateKeyShape, createExtractorForChoice } from '../server/llm.js';
import { handle, resolveLlmChoice } from '../server/index.js';

const SECRET = 'gsk_TEST_SECRET_KEY_1234567890';

// ---------- キーの形 ----------
test('validateKeyShape: 空・空白入り・長すぎるキーは不可、前後の空白は取り除く', () => {
  assert.equal(validateKeyShape('').ok, false);
  assert.equal(validateKeyShape('   ').ok, false);
  assert.equal(validateKeyShape('abc def').ok, false);
  assert.equal(validateKeyShape('abc\ndef').ok, false);
  assert.equal(validateKeyShape('x'.repeat(301)).ok, false);
  assert.deepEqual(validateKeyShape('  abc123  '), { ok: true, key: 'abc123' });
  assert.equal(validateKeyShape(undefined).ok, false);
});

// ---------- キーの確認(通信は模擬) ----------
function fakeFetch(status, { throwErr } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (throwErr) throw throwErr;
    return { ok: status >= 200 && status < 300, status };
  };
  return { impl, calls };
}

test('checkApiKey(Groq): 成功時は Bearer で モデル一覧を呼ぶ。キーはURLに載せない', async () => {
  const f = fakeFetch(200);
  const r = await checkApiKey({ provider: 'groq', apiKey: SECRET, fetchImpl: f.impl });
  assert.deepEqual(r, { ok: true });
  assert.equal(f.calls[0].url, 'https://api.groq.com/openai/v1/models');
  assert.equal(f.calls[0].init.headers.authorization, `Bearer ${SECRET}`);
  assert.ok(!f.calls[0].url.includes(SECRET));
});

test('checkApiKey(Gemini): ヘッダでキーを送る。URLに載せない', async () => {
  const f = fakeFetch(200);
  const r = await checkApiKey({ provider: 'gemini', apiKey: 'AIza_TEST', fetchImpl: f.impl });
  assert.equal(r.ok, true);
  assert.equal(f.calls[0].init.headers['x-goog-api-key'], 'AIza_TEST');
  assert.ok(!f.calls[0].url.includes('AIza_TEST'));
});

test('checkApiKey: 401/403/Geminiの400は「使えない」、429は上限、通信失敗・時間切れも文で返す。エラー文にキーは入らない', async () => {
  for (const [provider, status] of [['groq', 401], ['groq', 403], ['gemini', 400]]) {
    const r = await checkApiKey({ provider, apiKey: SECRET, fetchImpl: fakeFetch(status).impl });
    assert.equal(r.ok, false);
    assert.match(r.error, /使えませんでした/);
    assert.ok(!r.error.includes(SECRET));
  }
  assert.match((await checkApiKey({ provider: 'groq', apiKey: SECRET, fetchImpl: fakeFetch(429).impl })).error, /上限/);
  assert.match((await checkApiKey({ provider: 'groq', apiKey: SECRET, fetchImpl: fakeFetch(500).impl })).error, /500/);
  const net = await checkApiKey({ provider: 'groq', apiKey: SECRET, fetchImpl: fakeFetch(0, { throwErr: new Error('boom ' + SECRET) }).impl });
  assert.equal(net.ok, false);
  assert.ok(!net.error.includes(SECRET), '通信エラーの元の文(キーを含みうる)を画面に出さない');
  const to = new Error('t'); to.name = 'TimeoutError';
  assert.match((await checkApiKey({ provider: 'groq', apiKey: SECRET, fetchImpl: fakeFetch(0, { throwErr: to }).impl })).error, /時間切れ/);
});

test('checkApiKey: 提供元が不正・キーが空なら通信しない', async () => {
  const f = fakeFetch(200);
  assert.equal((await checkApiKey({ provider: 'x', apiKey: 'k', fetchImpl: f.impl })).ok, false);
  assert.equal((await checkApiKey({ provider: 'groq', apiKey: '', fetchImpl: f.impl })).ok, false);
  assert.equal(f.calls.length, 0);
});

// ---------- 選択から抽出器を作る ----------
test('createExtractorForChoice: mock / user(groq, gemini) / 不正', () => {
  assert.equal(createExtractorForChoice({ mode: 'mock' }).mock, true);
  const g = createExtractorForChoice({ mode: 'user', provider: 'groq', apiKey: SECRET }, { env: {} });
  assert.equal(g.mock, false);
  assert.equal(g.provider, 'groq');
  assert.match(g.label, /^Groq /);
  assert.ok(!JSON.stringify({ label: g.label, provider: g.provider, model: g.model }).includes(SECRET));
  assert.equal(createExtractorForChoice({ mode: 'user', provider: 'gemini', apiKey: 'AIza_X' }, { env: {} }).provider, 'gemini');
  assert.throws(() => createExtractorForChoice({ mode: 'user', provider: 'groq', apiKey: '' }), /空/);
  assert.throws(() => createExtractorForChoice({ mode: 'user', provider: 'zzz', apiKey: 'k' }), /提供元/);
  assert.throws(() => createExtractorForChoice({ mode: 'nope' }), /モード/);
});

test('createExtractorForChoice(user): 入力したキーでAPIを呼ぶ(環境変数のキーは使わない)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true, status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ name: '田中', origin: null, destination: null, datetimeText: null, datetimeIso: null, confirmation: 'none' }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    };
  };
  const c = createExtractorForChoice({ mode: 'user', provider: 'groq', apiKey: SECRET }, { env: { GROQ_API_KEY: 'ENV_KEY' }, fetchImpl });
  const r = await c.extractor({ text: '田中です', slots: {}, phase: 'collecting', now: new Date(), places: [] });
  assert.equal(r.fields.name, '田中');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${SECRET}`);
});

// ---------- 選択の解決(サーバーのキーは手元からだけ) ----------
test('resolveLlmChoice: 選択なしは環境変数どおり。serverは手元(localhost)かつキー設定済みのときだけ', () => {
  const envLlm = { extractor: () => {}, label: 'Groq x', mock: false };
  const local = { socket: { remoteAddress: '127.0.0.1' } };
  const remote = { socket: { remoteAddress: '203.0.113.5' } };
  assert.equal(resolveLlmChoice(undefined, local, { envLlm }), envLlm);
  assert.equal(resolveLlmChoice({ mode: 'server' }, local, { envLlm }), envLlm);
  assert.equal(resolveLlmChoice({ mode: 'server' }, { socket: { remoteAddress: '::1' } }, { envLlm }), envLlm);
  assert.throws(() => resolveLlmChoice({ mode: 'server' }, remote, { envLlm }), (e) => e.status === 403);
  assert.throws(() => resolveLlmChoice({ mode: 'server' }, local, { envLlm: { ...envLlm, mock: true } }), (e) => e.status === 403);
  assert.throws(() => resolveLlmChoice({ mode: 'user', provider: 'groq', apiKey: '' }, local, { envLlm }), (e) => e.status === 400);
});

// ---------- HTTP(本物のサーバーを一時的に起動) ----------
async function withServer(deps, fn) {
  const server = http.createServer((req, res) => handle(req, res, deps));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise((r) => server.close(r)); }
}
const post = (base, path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('HTTP: /api/key/check はキーを返さず、結果だけ返す', async () => {
  await withServer({ checkApiKey: async ({ apiKey }) => (apiKey === SECRET ? { ok: true } : { ok: false, error: 'このキーは使えませんでした' }) }, async (base) => {
    const ok = await (await post(base, '/api/key/check', { provider: 'groq', apiKey: SECRET })).text();
    assert.deepEqual(JSON.parse(ok), { ok: true, error: null });
    assert.ok(!ok.includes(SECRET));
    const bad = await (await post(base, '/api/key/check', { provider: 'groq', apiKey: 'wrong' })).json();
    assert.equal(bad.ok, false);
  });
});

test('HTTP: /api/session は mock / user を選べ、応答にキーを含めない。不正な選択は400', async () => {
  await withServer({ createChoice: (c) => createExtractorForChoice(c, { env: {} }) }, async (base) => {
    const mock = await (await post(base, '/api/session', { serial: '', llm: { mode: 'mock' } })).json();
    assert.equal(mock.ai.mock, true);
    assert.ok(mock.reply);

    const res = await post(base, '/api/session', { serial: '', llm: { mode: 'user', provider: 'groq', apiKey: SECRET } });
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.ok(!text.includes(SECRET), '応答にキーを含めない');
    const user = JSON.parse(text);
    assert.equal(user.ai.mock, false);
    assert.equal(user.ai.provider, 'groq');

    const bad = await post(base, '/api/session', { serial: '', llm: { mode: 'user', provider: 'groq', apiKey: '' } });
    assert.equal(bad.status, 400);
    const badText = await bad.text();
    assert.ok(!badText.includes(SECRET));
  });
});

test('HTTP: /api/config は serverKey を返す(キー未設定の環境では false)', async () => {
  await withServer({}, async (base) => {
    const cfg = await (await fetch(base + '/api/config')).json();
    assert.equal(typeof cfg.serverKey, 'boolean');
    assert.ok(!JSON.stringify(cfg).includes('KEY'));
  });
});
