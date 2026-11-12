// 自分のキーで使えるモデルの一覧(generateContent に対応するもの)を表示する。
//   使い方:  npm run models
if (!process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY が設定されていません(.env に書いてください)');
  process.exit(1);
}
const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
  headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY },
  signal: AbortSignal.timeout(60000),
});
if (!res.ok) {
  console.error(`取得に失敗しました: HTTP ${res.status}`);
  process.exit(1);
}
const { models = [] } = await res.json();
const rows = models
  .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
  .map((m) => m.name.replace(/^models\//, ''))
  .filter((id) => /^gemini/.test(id))
  .sort();
console.log('使えるモデル(.env の GEMINI_MODEL に書く名前):');
for (const id of rows) console.log('  ' + id);
