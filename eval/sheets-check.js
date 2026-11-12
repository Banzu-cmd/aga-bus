// スプレッドシート連携の接続テスト。ダミーの予約を1行だけ送ります。
//   使い方:  npm run sheets:test      (.env に SHEETS_WEBHOOK_URL と SHEETS_WEBHOOK_TOKEN が必要)
import { sheetsConfigFromEnv, appendToSheet } from '../server/sheets.js';

const config = sheetsConfigFromEnv();
if (!config) {
  console.error('SHEETS_WEBHOOK_URL が .env に設定されていません。README の手順を確認してください。');
  process.exit(1);
}
const t0 = Date.now();
const r = await appendToSheet(
  {
    id: 'TEST' + Date.now().toString(36).toUpperCase(),
    createdAt: new Date().toISOString(),
    name: '接続テスト',
    origin: '室谷',
    destination: '津川病院',
    datetimeIso: new Date(Date.now() + 86400000).toISOString(),
    originPlace: '室谷',
    destinationPlace: '津川病院',
    fareLabel: '日常料金',
    fareYen: 500,
    turns: 0,
    durationSec: 0,
    inputTokens: 0,
    outputTokens: 0,
  },
  config,
);
const sec = ((Date.now() - t0) / 1000).toFixed(1);
console.log(r.ok ? `成功(${sec}秒): スプレッドシートの末尾に「接続テスト」の行が追加されたはずです。` : `失敗(${sec}秒): ${r.error}`);
process.exit(r.ok ? 0 : 1);
