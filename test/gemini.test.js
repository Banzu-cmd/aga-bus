import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiExtractor, createGroqExtractor, createExtractorFromEnv } from '../server/llm.js';

const NOW = new Date('2026-10-31T12:00:00+09:00');

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses.shift();
    return { ok: r.status === 200, status: r.status, json: async () => r.json };
  };
  return { impl, calls };
}

const okBody = {
  candidates: [{ content: { parts: [{ text: JSON.stringify({
    name: '田中', origin: '室谷の自宅', destination: '津川病院',
    datetimeText: '明日の朝10時', datetimeIso: '2026-11-01T10:00:00+09:00', confirmation: 'none',
  }) }] } }],
  usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 55, thoughtsTokenCount: 5 },
};

test('Gemini: リクエストの形と、応答・使用量の読み取り', async () => {
  const f = fakeFetch([{ status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', model: 'gemini-2.5-flash', fetchImpl: f.impl });
  const r = await ex({ text: '田中です', slots: {}, phase: 'collecting', now: NOW, places: [{ name: '津川病院', aliases: ['つがわ病院'] }] });

  assert.equal(r.fields.destination, '津川病院');
  assert.equal(r.confirmation, 'none');
  assert.equal(r.usage.inputTokens, 700);
  assert.equal(r.usage.outputTokens, 60, '考えるトークンも出力に合算');

  const c = f.calls[0];
  assert.match(c.url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(c.init.headers['x-goog-api-key'], 'KEY');
  assert.ok(!c.url.includes('KEY'), 'APIキーをURLに載せない');
  assert.equal(c.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(c.body.generationConfig.temperature, undefined, '3系以降は temperature を送らない');
  assert.deepEqual(c.body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.match(c.body.contents[0].parts[0].text, /2026\/10\/31/);
  assert.match(c.body.contents[0].parts[0].text, /つがわ病院/);
});

test('Gemini: 既定モデルは 3.8 で、thinkingLevel=low を送り、temperature は送らない', async () => {
  const f = fakeFetch([{ status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', fetchImpl: f.impl });
  await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  const c = f.calls[0];
  assert.match(c.url, /models\/gemini-3\.8-flash:generateContent$/);
  assert.deepEqual(c.body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal(c.body.generationConfig.temperature, undefined);
  assert.equal(c.body.generationConfig.thinkingBudget, undefined);
});

test('Gemini: thinkingLevel は引数で変えられる(minimalは送らない前提でlow/medium/high)', async () => {
  const f = fakeFetch([{ status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', fetchImpl: f.impl, thinkingLevel: 'medium' });
  await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  assert.deepEqual(f.calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
});

test('Gemini: 3系・2.5系以外のモデルでは thinkingConfig を付けない', async () => {
  const f = fakeFetch([{ status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', model: 'gemini-2.0-flash', fetchImpl: f.impl });
  await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  assert.equal(f.calls[0].body.generationConfig.thinkingConfig, undefined);
});

test('Gemini: エラー応答は例外にし、メッセージにAPIキーを含めない', async () => {
  const f = fakeFetch([{ status: 400, json: { error: { message: 'API key not valid' } } }]);
  const ex = createGeminiExtractor({ apiKey: 'SECRET', fetchImpl: f.impl });
  await assert.rejects(
    () => ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] }),
    (e) => /400/.test(e.message) && !e.message.includes('SECRET'),
  );
});

test('Gemini: 429 は1回だけ再試行する', async () => {
  const f = fakeFetch([{ status: 429, json: {} }, { status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', fetchImpl: f.impl });
  const r = await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  assert.equal(f.calls.length, 2);
  assert.equal(r.fields.name, '田中');
});

test('Gemini: キー未設定なら作成時にエラー', () => {
  assert.throws(() => createGeminiExtractor({ apiKey: '' }), /GEMINI_API_KEY/);
});

test('Gemini: 応答がなければ時間切れとして分かるエラーにする', async () => {
  const slow = async () => {
    const e = new Error('timeout');
    e.name = 'TimeoutError';
    throw e;
  };
  const ex = createGeminiExtractor({ apiKey: 'KEY', fetchImpl: slow, timeoutMs: 5000 });
  await assert.rejects(
    () => ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] }),
    /5秒以内に応答しませんでした/,
  );
});

test('Gemini: fetch に時間切れの signal を渡す', async () => {
  const f = fakeFetch([{ status: 200, json: okBody }]);
  const ex = createGeminiExtractor({ apiKey: 'KEY', fetchImpl: f.impl });
  await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  assert.ok(f.calls[0].init.signal, 'signal あり');
});

const groqOk = {
  choices: [{ message: { content: JSON.stringify({
    name: '田中', origin: '室谷の自宅', destination: '津川病院',
    datetimeText: '明日の朝10時', datetimeIso: '2026-11-01T10:00:00+09:00', confirmation: 'none',
  }) } }],
  usage: { prompt_tokens: 800, completion_tokens: 70, completion_tokens_details: { reasoning_tokens: 10 } },
};

test('Groq: リクエストの形と、応答・使用量の読み取り', async () => {
  const f = fakeFetch([{ status: 200, json: groqOk }]);
  const ex = createGroqExtractor({ apiKey: 'GKEY', fetchImpl: f.impl });
  const r = await ex({ text: '田中です', slots: {}, phase: 'collecting', now: NOW, places: [{ name: '津川病院', aliases: [] }] });
  assert.equal(r.fields.name, '田中');
  assert.equal(r.usage.inputTokens, 800);
  assert.equal(r.usage.outputTokens, 70);
  assert.equal(r.usage.thoughtTokens, 10);

  const c = f.calls[0];
  assert.equal(c.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(c.init.headers.authorization, 'Bearer GKEY');
  assert.ok(!c.url.includes('GKEY'));
  assert.deepEqual(c.body.response_format, { type: 'json_object' });
  assert.equal(c.body.reasoning_effort, 'low');
  assert.equal(c.body.model, 'openai/gpt-oss-20b');
  assert.match(c.body.messages[0].content, /JSON オブジェクト/);
  assert.match(c.body.messages[1].content, /津川病院/);
});

test('Groq: gpt-oss 以外のモデルでは reasoning_effort を送らない', async () => {
  const f = fakeFetch([{ status: 200, json: groqOk }]);
  const ex = createGroqExtractor({ apiKey: 'K', model: 'qwen/some-model', fetchImpl: f.impl });
  await ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] });
  assert.equal(f.calls[0].body.reasoning_effort, undefined);
});

test('Groq: エラー時はキーを含めずに例外にする', async () => {
  const f = fakeFetch([{ status: 401, json: { error: { message: 'Invalid API Key' } } }]);
  const ex = createGroqExtractor({ apiKey: 'SECRET', fetchImpl: f.impl });
  await assert.rejects(
    () => ex({ text: 'x', slots: {}, phase: 'collecting', now: NOW, places: [] }),
    (e) => /401/.test(e.message) && !e.message.includes('SECRET'),
  );
});

test('プロバイダ選択: キーの有無と LLM_PROVIDER で切り替わる', () => {
  assert.equal(createExtractorFromEnv({}).mock, true);
  assert.equal(createExtractorFromEnv({ GEMINI_API_KEY: 'a' }).provider, 'gemini');
  assert.equal(createExtractorFromEnv({ GROQ_API_KEY: 'a' }).provider, 'groq');
  assert.equal(createExtractorFromEnv({ GEMINI_API_KEY: 'a', GROQ_API_KEY: 'b' }).provider, 'groq', '両方あれば groq を優先');
  assert.equal(createExtractorFromEnv({ GEMINI_API_KEY: 'a', GROQ_API_KEY: 'b', LLM_PROVIDER: 'gemini' }).provider, 'gemini');
  assert.equal(createExtractorFromEnv({ GROQ_API_KEY: 'a', MOCK_LLM: '1' }).mock, true);
  assert.throws(() => createExtractorFromEnv({ LLM_PROVIDER: 'xyz' }), /不正/);
  assert.match(createExtractorFromEnv({ GROQ_API_KEY: 'a', GROQ_MODEL: 'm1' }).label, /m1/);
});
