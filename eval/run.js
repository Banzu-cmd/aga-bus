// 抽出の正確さを、実際のAIで測るスクリプト(APIキーが必要)。
//   npm run eval                              調整用の文(cases.json)
//   npm run eval -- holdout                   評価用の文(holdout.json)。実装の調整には使わない
//   npm run eval -- holdout --save-baseline   結果を基準値として eval/baseline.json に保存
// 基準値より正答率が下がったとき、または通信に失敗した文があるときは、終了コード1で終わる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExtractorFromEnv } from '../server/llm.js';
import { loadPlaces } from '../server/places.js';
import { evaluate, summarize, compareBaseline } from './evaluate.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const LABEL = { name: '氏名', origin: '出発地', destination: '目的地', datetimeIso: '日時', overall: '全体' };
const SETS = { tuning: ['cases.json', '調整用'], holdout: ['holdout.json', '評価用'] };

const args = process.argv.slice(2);
const save = args.includes('--save-baseline');
const set = args.find((a) => !a.startsWith('--')) ?? 'tuning';
if (!Object.hasOwn(SETS, set)) {
  console.error('文の種類は tuning(調整用)か holdout(評価用)を指定してください');
  process.exit(1);
}
const llm = createExtractorFromEnv();
if (llm.mock) {
  console.error('APIキーが設定されていません(環境変数 GROQ_API_KEY か GEMINI_API_KEY)');
  process.exit(1);
}

const [file, setLabel] = SETS[set];
const { now, cases } = readJson(file);
// Groq無料枠は1分あたりのトークン数に上限があるため、既定で間隔をあける(EVAL_DELAY_MS で変更可)
const delayMs = Number(process.env.EVAL_DELAY_MS ?? (llm.provider === 'groq' ? 7000 : 0));
console.log(`${setLabel} ${cases.length}文 / ${llm.label} / 文の間隔 ${delayMs / 1000}秒\n`);

const results = await evaluate({
  cases,
  extractor: llm.extractor,
  now: new Date(now),
  places: loadPlaces(),
  beforeEach: (i) => (i && delayMs ? new Promise((r) => setTimeout(r, delayMs)) : undefined),
  onResult: (r) => {
    if (r.error) return console.log(`! 通信失敗 ${r.text}\n    ${r.error}`);
    const ok = Object.values(r.score).every((v) => v === 'ok');
    console.log(`${ok ? '○' : '✗'} (${(r.usage.latencyMs / 1000).toFixed(1)}秒) [${r.category}] ${r.text}`);
    for (const n of r.notes) console.log(`    (補正) ${n}`);
  },
});

const s = { model: llm.label, ...summarize(results) };
const pct = (t) => (t.total ? `${t.ok} / ${t.total} (${((t.ok / t.total) * 100).toFixed(1)}%)` : '測定なし');
console.log(`\n==== 結果: ${setLabel} ====`);
console.log(`全項目が正解の文: ${pct(s.perfect)}`);
console.log(`全体: ${pct(s.overall)}`);
for (const [k, t] of Object.entries(s.fields)) console.log(`  ${LABEL[k]}: ${pct(t)}`);
console.log('種類別:');
for (const [k, t] of Object.entries(s.categories)) console.log(`  ${k}: ${pct(t)}`);

console.log(`\n間違いの一覧(${s.mistakes.length}件):`);
for (const m of s.mistakes) {
  console.log(`  [${m.kind === 'missed' ? '取れず→聞き返し' : '違う値'}] ${LABEL[m.field]} 期待=${JSON.stringify(m.want)} 実際=${JSON.stringify(m.got)} | ${m.text}`);
}
const answered = results.filter((r) => r.usage);
if (answered.length) {
  const avg = (k) => (answered.reduce((a, r) => a + (r.usage[k] ?? 0), 0) / answered.length).toFixed(0);
  console.log(`\n1回の抽出あたり平均: 入力${avg('inputTokens')} + 出力${avg('outputTokens')}トークン、${avg('latencyMs')}ms`);
}

if (s.failures.length) {
  console.log(`\n通信に失敗した文が${s.failures.length}件あります(正答率には含めていません)。基準値との比較・保存は行いません。`);
  process.exitCode = 1;
} else {
  const baseFile = path.join(dir, 'baseline.json');
  const all = fs.existsSync(baseFile) ? readJson('baseline.json') : {};
  const { comparable, dropped } = compareBaseline(s, all[set]);
  if (save) {
    const { model, textsHash, overall, perfect, fields } = s;
    all[set] = { measuredAt: new Date().toISOString(), model, textsHash, overall, perfect, fields };
    fs.writeFileSync(baseFile, JSON.stringify(all, null, 2) + '\n');
    console.log('\n基準値として eval/baseline.json に保存しました。');
  } else if (!comparable) {
    console.log('\n比べられる基準値がありません(未保存か、文・モデルが変わっています)。');
  } else if (dropped.length) {
    console.log(`\n基準値より下がりました: ${dropped.map((k) => LABEL[k]).join('、')}`);
    process.exitCode = 1;
  } else console.log('\n基準値から下がっていません。');
}
