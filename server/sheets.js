// 予約を Google スプレッドシート(Apps Script の Webアプリ経由)に1行追加する。
// 失敗しても予約そのものは data/bookings.jsonl に残るので、通話は止めない。
import { bookingToRow } from './store.js';

export function sheetsConfigFromEnv(env = process.env) {
  const url = env.SHEETS_WEBHOOK_URL?.trim();
  if (!url) return null;
  return { url, token: env.SHEETS_WEBHOOK_TOKEN ?? '', timeoutMs: Number(env.SHEETS_TIMEOUT_MS || 15000) };
}

/**
 * @returns {Promise<{ok:boolean, error?:string}>}  例外は投げず、結果を返す
 */
export async function appendToSheet(record, config = sheetsConfigFromEnv(), fetchImpl = fetch) {
  if (!config) return { ok: false, error: 'not-configured' };
  try {
    const res = await fetchImpl(config.url, {
      method: 'POST',
      redirect: 'follow', // Apps Script は結果を返す前にリダイレクトする
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: config.token, row: bookingToRow(record) }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* JSON でない = ログイン画面などが返っている */
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    if (!data) return { ok: false, error: 'Apps Script の応答がJSONではありません(公開設定が「全員」か確認)' };
    return data.ok ? { ok: true } : { ok: false, error: data.error ?? 'unknown' };
  } catch (err) {
    return { ok: false, error: err.name === 'TimeoutError' ? 'タイムアウト' : err.message };
  }
}
