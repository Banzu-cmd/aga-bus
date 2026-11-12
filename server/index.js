import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReservationSession } from './engine.js';
import { createExtractorFromEnv, createExtractorForChoice, checkApiKey } from './llm.js';
import { loadPlaces } from './places.js';
import { loadFares, resolveFare } from './fares.js';
import { saveBooking, listBookings, bookingsToCsv } from './store.js';
import { sheetsConfigFromEnv, appendToSheet } from './sheets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, '..', 'web');
const PORT = Number(process.env.PORT || 3000);
const llm = createExtractorFromEnv();
const MOCK = llm.mock;

const places = loadPlaces();
const sheets = sheetsConfigFromEnv();
const SHEET_VIEW_URL = process.env.SHEET_VIEW_URL?.trim() || null;
let sheetStatus = sheets ? { state: 'ready', message: '未送信' } : { state: 'off', message: '未設定' };

// 予約を保存(ファイル)し、設定があればスプレッドシートにも追加する
function saveAndSync(record) {
  saveBooking(record);
  if (!sheets) return;
  appendToSheet(record, sheets).then((r) => {
    sheetStatus = r.ok
      ? { state: 'ok', message: `送信済み(${record.id})` }
      : { state: 'error', message: `送信失敗: ${r.error}` };
    if (!r.ok) console.error('スプレッドシート送信に失敗:', r.error);
  });
}
const sessions = new Map();
const SESSION_TTL_MS = 60 * 60 * 1000;

setInterval(() => {
  const limit = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of sessions) if (s.startedAt.getTime() < limit) sessions.delete(id);
}, 10 * 60 * 1000).unref();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readJson(req, limit = 50_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// 通話の「AIの使い方」を画面の選択から決める(キーはここで抽出器の中に閉じ込め、保存もログ出力もしない)
const isLocalRequest = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);

export function resolveLlmChoice(choice, req, deps = {}) {
  const fallback = deps.envLlm ?? llm;
  if (!choice) return fallback; // 画面が選択を送らない従来の呼び出し(環境変数どおり)
  if (choice.mode === 'server') {
    // 公開サーバーで、持ち主の .env のキーを他人に使わせないため、手元(localhost)からだけ許す
    if (fallback.mock || !isLocalRequest(req)) throw Object.assign(new Error('サーバーのキーは使えません'), { status: 403 });
    return fallback;
  }
  try {
    return (deps.createChoice ?? createExtractorForChoice)(choice);
  } catch (err) {
    throw Object.assign(new Error(err.message), { status: 400 });
  }
}

// 画面に返す料金情報(シリアルコード本体は返さない)
const publicFare = ({ fareClass, label, yen, serialStatus }) => ({ fareClass, label, yen, serialStatus });

export async function handle(req, res, deps = {}) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  try {
    if (req.method === 'GET' && p === '/api/config') {
      const fares = loadFares();
      return sendJson(res, 200, {
        mock: MOCK,
        model: llm.label,
        fares,
        sheetViewUrl: SHEET_VIEW_URL,
        serverKey: !MOCK && isLocalRequest(req), // サーバー側に設定済みのキーを使う選択肢を出すか
      });
    }

    if (req.method === 'POST' && p === '/api/key/check') {
      const body = await readJson(req);
      const r = await (deps.checkApiKey ?? checkApiKey)({ provider: body.provider, apiKey: body.apiKey });
      return sendJson(res, 200, { ok: r.ok, error: r.ok ? null : r.error }); // キー本体は返さない
    }

    if (req.method === 'POST' && p === '/api/serial/check') {
      const body = await readJson(req);
      return sendJson(res, 200, publicFare(resolveFare(body.serial)));
    }

    if (req.method === 'POST' && p === '/api/session') {
      const body = await readJson(req);
      const fare = resolveFare(body.serial);
      const chosen = resolveLlmChoice(body.llm, req, deps);
      const s = new ReservationSession({ extractor: chosen.extractor, places, save: saveAndSync, fare });
      sessions.set(s.id, s);
      return sendJson(res, 200, {
        id: s.id,
        fare: publicFare(fare),
        ai: { label: chosen.label, mock: chosen.mock, provider: chosen.provider },
        ...s.start(),
      });
    }

    let m = p.match(/^\/api\/session\/([\w-]+)\/turn$/);
    if (req.method === 'POST' && m) {
      const s = sessions.get(m[1]);
      if (!s) return sendJson(res, 404, { error: 'セッションが見つかりません' });
      const body = await readJson(req);
      const out = await s.turn(body.text);
      return sendJson(res, 200, { ...out, usage: s.usageSummary(), error: s.lastError ?? null });
    }

    m = p.match(/^\/api\/session\/([\w-]+)\/summary$/);
    if (req.method === 'GET' && m) {
      const s = sessions.get(m[1]);
      if (!s) return sendJson(res, 404, { error: 'セッションが見つかりません' });
      return sendJson(res, 200, { usage: s.usageSummary(), log: s.log, slots: s.slots, phase: s.phase });
    }

    if (req.method === 'GET' && p === '/api/sheet-status') return sendJson(res, 200, sheetStatus);

    if (req.method === 'GET' && p === '/api/bookings') return sendJson(res, 200, listBookings().reverse());

    if (req.method === 'GET' && p === '/api/bookings.csv') {
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="bookings.csv"',
      });
      return res.end(bookingsToCsv(listBookings()));
    }

    if (req.method === 'GET' && !p.startsWith('/api/')) {
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.normalize(path.join(WEB_DIR, rel));
      if (!file.startsWith(WEB_DIR + path.sep)) {
        res.writeHead(403);
        return res.end();
      }
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
        return fs.createReadStream(file).pipe(res);
      }
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    if (err.status) return sendJson(res, err.status, { error: err.message });
    console.error(err.message); // 通信の内容(キーを含む)は出力しない
    sendJson(res, 500, { error: 'サーバーでエラーが起きました' });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  http.createServer(handle).listen(PORT, () => {
    console.log(`阿賀町AIバス プロトタイプ: http://localhost:${PORT}`);
    console.log(MOCK ? '※ APIキーが未設定のため、簡易版(mock)で動作しています。' : `AIモデル: ${llm.label}`);
  });
}
