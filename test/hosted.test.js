import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

// HOSTED=1 でサーバーを別プロセスで起こして、公開デモ特有の挙動を確かめる
async function startHosted(extraEnv = {}) {
  const port = 4300 + Math.floor(Math.random() * 500);
  const child = spawn('node', ['server/index.js'], {
    env: { PATH: process.env.PATH, PORT: String(port), HOSTED: '1', GROQ_API_KEY: 'test-key-not-real', DATA_DIR: '/tmp/aga-hosted-test', ...extraEnv },
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return { port, stop: async () => { child.kill(); await once(child, 'exit'); } };
}

test('公開デモ: 設定・ヘッダー・https転送・訪問者ごとの予約', async () => {
  const { port, stop } = await startHosted();
  try {
    const base = `http://127.0.0.1:${port}`;
    const cfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(cfg.hosted, true);
    assert.equal(cfg.serverKey, true);

    const r = await fetch(`${base}/`);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('set-cookie'), /vid=.*HttpOnly.*Secure/);

    const redir = await fetch(`${base}/`, { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' });
    assert.equal(redir.status, 308);

    const list = await (await fetch(`${base}/api/bookings`)).json();
    assert.deepEqual(list, []);
  } finally { await stop(); }
});

test('公開デモ: 運営キーの利用は訪問者ごとの上限で止まる', async () => {
  const { port, stop } = await startHosted({ DEMO_VISITOR_SESSIONS: '2' });
  try {
    const base = `http://127.0.0.1:${port}`;
    const cookie = 'vid=aaaaaaaaaaaaaaaaaaaa';
    const post = () => fetch(`${base}/api/session`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ llm: { mode: 'server' } }) });
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 429);
  } finally { await stop(); }
});
