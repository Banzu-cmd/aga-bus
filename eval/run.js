// 抽出の正確さを、実際のGemini APIで測るスクリプト。
//   使い方:  npm run eval      (GEMINI_API_KEY が必要。.env に書いておけます)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExtractorFromEnv } from '../server/llm.js';
import { loadPlaces } from '../server/places.js';
import { guardFields } from '../server/guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { now: nowStr, cases } = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));
const llm = createExtractorFromEnv();
if (llm.mock) {
  console.error('APIキーが設定されていません(.env に GEMINI_API_KEY か GROQ_API_KEY を書いてください)');
  process.exit(1);
}
const extractor = llm.extractor;
const model = llm.label;
const places = loadPlaces();
const now = new Date(nowStr);
// Groq無料枠は1分あたりのトークン数に上限があるため、既定で間隔をあける(EVAL_DELAY_MS で変更可)
const delayMs = Number(process.env.EVAL_DELAY_MS ?? (llm.provider === 'groq' ? 7000 : 0));
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const sameInstant = (a, b) => (a == null || b == null ? a == b : Date.parse(a) === Date.parse(b));
const contains = (got, want) => (want == null ? got == null : typeof got === 'string' && got.includes(want));

let fieldOk = 0;
let fieldTotal = 0;
let caseOk = 0;
let inTok = 0;
let outTok = 0;
let ms = 0;

let first = true;
for (const c of cases) {
  if (!first && delayMs) await sleep(delayMs);
  first = false;
  let ex;
  const t0 = Date.now();
  process.stdout.write(`… 実行中: ${c.text.slice(0, 30)}`);
  try {
    ex = await extractor({ text: c.text, slots: {}, phase: 'collecting', now, places });
  } catch (e) {
    process.stdout.write('\r\x1b[K');
    console.log(`✗ 呼び出し失敗(${((Date.now() - t0) / 1000).toFixed(1)}秒): ${c.text}\n   ${e.message}`);
    fieldTotal += 4;
    continue;
  }
  process.stdout.write('\r\x1b[K');
  const raw = ex.fields;
  const { fields: f, notes } = guardFields(raw, c.text, places); // 本番と同じ安全装置を通した結果で判定
  const checks = {
    name: contains(f.name, c.expect.name),
    origin: contains(f.origin, c.expect.origin),
    destination: contains(f.destination, c.expect.destination),
    datetimeIso: sameInstant(f.datetimeIso, c.expect.datetimeIso),
  };
  const ok = Object.values(checks).filter(Boolean).length;
  fieldOk += ok;
  fieldTotal += 4;
  if (ok === 4) caseOk++;
  inTok += ex.usage.inputTokens;
  outTok += ex.usage.outputTokens;
  ms += ex.usage.latencyMs;
  console.log(`${ok === 4 ? '○' : '✗'} (${(ex.usage.latencyMs / 1000).toFixed(1)}秒・考えたトークン${ex.usage.thoughtTokens ?? 0}・試行${ex.usage.attempts ?? 1}回) ${c.text}`);
  for (const n of notes) console.log(`    (安全装置) ${n}`);
  if (ok !== 4) {
    for (const [k, v] of Object.entries(checks)) {
      if (!v) console.log(`    ${k}: 期待=${JSON.stringify(c.expect[k])} 実際=${JSON.stringify(f[k])}`);
    }
  }
}

console.log('\n==== 結果 ====');
console.log(`モデル: ${model}`);
console.log(`全項目が正解の文: ${caseOk} / ${cases.length}`);
console.log(`項目ごとの正解率: ${fieldOk} / ${fieldTotal} (${((fieldOk / fieldTotal) * 100).toFixed(1)}%)`);
console.log(`1回の抽出あたり平均: 入力${(inTok / cases.length).toFixed(0)} + 出力${(outTok / cases.length).toFixed(0)}トークン、${(ms / cases.length).toFixed(0)}ms`);
