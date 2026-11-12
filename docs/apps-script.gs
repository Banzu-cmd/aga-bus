// 阿賀町AIバス: 予約を受け取ってスプレッドシートの末尾に1行追加する Apps Script
// 使い方は README の「Googleスプレッドシートへの自動追加」を見てください。

// ★ここを自分で決めた「合言葉」に書き換える(.env の SHEETS_WEBHOOK_TOKEN と同じ文字列)
const TOKEN = '合言葉をここに入れる';
const SHEET_NAME = '予約';

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const body = JSON.parse(e.postData.contents);
    if (body.token !== TOKEN) return reply({ ok: false, error: 'unauthorized' });
    if (!Array.isArray(body.row)) return reply({ ok: false, error: 'bad request' });
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
    if (!sheet) return reply({ ok: false, error: 'sheet not found' });
    sheet.appendRow(body.row);
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
