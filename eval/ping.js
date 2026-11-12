// 速度の診断用: 実際の抽出と同じ呼び出しを数回行い、1回ごとの時間と内訳を表示する。
//   使い方:  npm run ping            (既定は3回)
//            npm run ping -- 5       (回数を指定)
import { createExtractorFromEnv } from '../server/llm.js';
import { loadPlaces } from '../server/places.js';

const n = Number(process.argv[2]) || 3;
process.env.LLM_TIMEOUT_MS ??= '120000';
const llm = createExtractorFromEnv();
if (llm.mock) {
  console.error('APIキーが設定されていません(.env に GEMINI_API_KEY か GROQ_API_KEY を書いてください)');
  process.exit(1);
}
console.log(`使用: ${llm.label}`);

// 通信そのものが遅いのか、AIの応答が遅いのかを切り分けるため、軽い問い合わせの時間も測る
{
  const t0 = Date.now();
  const isGroq = llm.provider === 'groq';
  const url = isGroq ? 'https://api.groq.com/openai/v1/models' : 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
  const headers = isGroq ? { authorization: `Bearer ${process.env.GROQ_API_KEY}` } : { 'x-goog-api-key': process.env.GEMINI_API_KEY };
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
    console.log(`通信の確認(モデル一覧の問い合わせ): ${((Date.now() - t0) / 1000).toFixed(1)}秒 / HTTP ${r.status}`);
  } catch (e) {
    console.log(`通信の確認: 失敗(${((Date.now() - t0) / 1000).toFixed(1)}秒) ${e?.cause?.code ?? e.message}`);
  }
}

const t = [];
for (let i = 1; i <= n; i++) {
  const t0 = Date.now();
  try {
    const r = await llm.extractor({
      text: '田中です。明日の朝10時に、室谷の自宅から津川病院まで行きたいんだけど',
      slots: {}, phase: 'collecting', now: new Date(), places: loadPlaces(),
    });
    const sec = (Date.now() - t0) / 1000;
    t.push(sec);
    console.log(`${i}回目: ${sec.toFixed(1)}秒 / 入力${r.usage.inputTokens} 出力${r.usage.outputTokens}(うち考えた分${r.usage.thoughtTokens}) / 試行${r.usage.attempts}回`);
    if (i === 1) console.log('  読み取り結果:', JSON.stringify(r.fields));
  } catch (e) {
    console.log(`${i}回目: 失敗(${((Date.now() - t0) / 1000).toFixed(1)}秒) ${e.message}`);
  }
}
if (t.length) console.log(`平均 ${(t.reduce((a, b) => a + b, 0) / t.length).toFixed(1)}秒`);
