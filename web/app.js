'use strict';

const $ = (id) => document.getElementById(id);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const hasTTS = 'speechSynthesis' in window;

let sessionId = null;
let inCall = false;
let typedResolve = null;
let activeRec = null;
let micAvailable = !!SR;
let knownIds = new Set();
let firstLoad = true;

// ---------- 画面の部品 ----------
function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + kind;
}

function addLog(role, text) {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + role;
  const span = document.createElement('span');
  span.textContent = text; // textContent: 発話内容をHTMLとして解釈させない
  wrap.appendChild(span);
  $('log').appendChild(wrap);
  $('log').scrollTop = $('log').scrollHeight;
}

function setTyping(enabled) {
  $('typeInput').disabled = !enabled;
  $('typeBtn').disabled = !enabled;
  if (enabled) $('typeInput').focus();
}

const fmtWhen = (iso) =>
  iso
    ? new Date(iso).toLocaleString('ja-JP', {
        timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
      })
    : '';

const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function cell(tr, text) {
  const td = document.createElement('td');
  td.textContent = text ?? '';
  tr.appendChild(td);
}

// ---------- API ----------
async function api(path, opts) {
  const res = await fetch(path, opts && { ...opts, headers: { 'content-type': 'application/json' } });
  if (!res.ok) {
    let msg = `通信エラー(${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* 本文が読めなければ既定の文 */ }
    throw new Error(msg);
  }
  return res.json();
}

// ---------- AIの使い方(APIキー) ----------
// キーはこのタブのメモリ(sessionStorage)にだけ置く。タブを閉じると消える。ファイルやログには出さない。
const STORE_KEY = 'aga.llmChoice';
let llmChoice = null; // { mode: 'user'|'server'|'mock', provider?, apiKey? }
let serverKeyAvailable = false;
let hostedDemo = false;

function loadChoice() {
  try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null'); } catch { return null; }
}
function saveChoice(c) {
  try { c ? sessionStorage.setItem(STORE_KEY, JSON.stringify(c)) : sessionStorage.removeItem(STORE_KEY); } catch { /* 保存できなくても動く */ }
}

function setBadge(label, mock) {
  const b = $('modeBadge');
  b.textContent = mock ? '簡易版(AIなし・画面確認用)' : `AI: ${label}`;
  b.classList.toggle('mock', !!mock);
}

function showKeyScreen(msg = '') {
  $('keyScreen').hidden = false;
  document.querySelector('main').inert = true;
  $('keyServer').hidden = !serverKeyAvailable;
  $('keyServer').textContent = hostedDemo ? '運営のデモ用キーで試す(キー入力なし・回数制限あり)' : 'このパソコンに設定済みのキーを使う';
  $('hostedNote').hidden = !hostedDemo;
  $('keyMsg').textContent = msg;
  $('keyMsg').className = 'keymsg';
  $('keyInput').value = '';
  $('keyInput').focus();
}

function hideKeyScreen() {
  $('keyScreen').hidden = true;
  document.querySelector('main').inert = false;
  $('keyInput').value = ''; // 入力欄にキーを残さない
  $('keyChange').hidden = false;
}

function applyChoice(c, label) {
  llmChoice = c;
  saveChoice(c);
  if (c.mode === 'mock') setBadge('', true);
  else setBadge(label || (c.mode === 'server' ? 'このパソコンのキー' : (c.provider === 'groq' ? 'Groq' : 'Gemini') + '(自分のキー)'), false);
  hideKeyScreen();
  $('callBtn').focus(); // 入力画面が消えても、キーボードの現在位置を失わない
}

async function submitKey() {
  const provider = document.querySelector('input[name="provider"]:checked').value;
  const apiKey = $('keyInput').value.trim();
  if (!apiKey) { $('keyMsg').textContent = 'APIキーを入力してください。'; return; }
  $('keyGo').disabled = true;
  $('keyMsg').className = 'keymsg';
  $('keyMsg').textContent = '確認中…';
  try {
    const r = await api('/api/key/check', { method: 'POST', body: JSON.stringify({ provider, apiKey }) });
    if (!r.ok) { $('keyMsg').textContent = r.error || 'このキーは使えませんでした。'; return; }
    applyChoice({ mode: 'user', provider, apiKey });
  } catch (err) {
    $('keyMsg').textContent = '確認できませんでした: ' + err.message;
  } finally {
    $('keyGo').disabled = false;
  }
}

$('keyGo').addEventListener('click', submitKey);
$('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitKey(); });
$('keyShow').addEventListener('change', (e) => { $('keyInput').type = e.target.checked ? 'text' : 'password'; });
$('keyMock').addEventListener('click', () => applyChoice({ mode: 'mock' }));
$('keyServer').addEventListener('click', () => applyChoice({ mode: 'server' }));
$('keyChange').addEventListener('click', () => {
  if (inCall) return;
  llmChoice = null;
  saveChoice(null);
  $('keyShow').checked = false;
  $('keyInput').type = 'password';
  showKeyScreen('保存していたキーを消しました。新しく選んでください。');
});

// ---------- 音声 ----------
function pickVoice() {
  const voices = speechSynthesis.getVoices();
  return voices.find((v) => v.lang === 'ja-JP') || voices.find((v) => v.lang?.startsWith('ja')) || null;
}

function speak(text) {
  return new Promise((resolve) => {
    if (!hasTTS) return resolve();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ja-JP';
    u.rate = 0.9; // 高齢の方向けに少しゆっくり
    const v = pickVoice();
    if (v) u.voice = v;
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    u.onend = finish;
    u.onerror = finish;
    setTimeout(finish, text.length * 400 + 4000); // onend が来ない環境への保険
    speechSynthesis.speak(u);
  });
}

/** マイクで1回だけ聞き取る。聞き取れなければ null */
function listenOnce() {
  return new Promise((resolve, reject) => {
    const rec = new SR();
    activeRec = rec;
    rec.lang = 'ja-JP';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let got = null;
    rec.onresult = (e) => {
      const r = e.results[e.results.length - 1];
      if (r.isFinal) got = r[0].transcript;
      else setStatus('聞き取り中: ' + r[0].transcript, 'listening'); // 認識の途中経過を見せる
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech') $('micNote').textContent = '音声が検出されませんでした(マイクの入力が小さいか、別のマイクが選ばれている可能性)。下の「マイクを診断する」を試してください。';
      // 無音(no-speech)・中断(aborted)以外は、マイクが使えない状態とみなして文字入力に切り替える
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        micAvailable = false;
        $('micNote').textContent = 'マイクが使えないため、文字入力に切り替えました。(' + e.error + ')';
        reject(new Error('mic-' + e.error));
      }
    };
    rec.onend = () => { activeRec = null; resolve(got); };
    try { rec.start(); } catch { resolve(null); }
  });
}

/** 音声または文字入力の、先に来たほうを返す */
async function waitInput() {
  const typed = new Promise((resolve) => { typedResolve = resolve; });
  setTyping(true);
  let result;
  if (micAvailable) {
    setStatus('お話しください(聞いています)', 'listening');
    const voice = listenOnce().catch(() => null);
    result = await Promise.race([voice, typed]);
    if (activeRec) { try { activeRec.abort(); } catch {} }
    if (result === null && !micAvailable && inCall) {
      // マイクが使えなかった場合は、そのまま文字入力を待つ
      setStatus('文字で入力してください', 'listening');
      result = await typed;
    }
  } else {
    setStatus('文字で入力してください', 'listening');
    result = await typed;
  }
  typedResolve = null;
  setTyping(false);
  return result;
}

// ---------- 通話の流れ ----------
async function startCall() {
  inCall = true;
  $('serialInput').disabled = true;
  $('keyChange').disabled = true; // 通話中はキーの変更を止める
  $('log').textContent = '';
  $('callBtn').textContent = '電話を切る';
  $('callBtn').classList.add('hangup');
  setStatus('呼び出し中…');
  try {
    if (!llmChoice) { showKeyScreen('先にAIの設定を選んでください。'); throw new Error('AIの設定が未選択です'); }
    const first = await api('/api/session', { method: 'POST', body: JSON.stringify({ serial: $('serialInput').value, llm: llmChoice }) });
    if (first.ai) setBadge(first.ai.label, first.ai.mock);
    showFare(first.fare);
    sessionId = first.id;
    addLog('ai', first.reply);
    setStatus('AIが話しています');
    await speak(first.speech);

    let silent = 0;
    let lastShownError = null;
    while (inCall) {
      const text = await waitInput();
      if (!inCall) break;
      if (!text || !text.trim()) {
        silent++;
        if (silent >= 3) {
          addLog('sys', '声が聞こえなかったため、通話を終了しました。');
          break;
        }
        const msg = 'もしもし、聞こえていますか。もう一度お話しください。';
        addLog('ai', msg);
        setStatus('AIが話しています');
        await speak(msg);
        continue;
      }
      silent = 0;
      addLog('user', text);
      setStatus('考え中…', 'thinking');
      const out = await api(`/api/session/${sessionId}/turn`, { method: 'POST', body: JSON.stringify({ text }) });
      if (out.error && out.error !== lastShownError) {
        lastShownError = out.error; // AIとの通信の失敗(キーの誤り・回数上限など)を利用者に見せる
        addLog('sys', 'AIとの通信でエラー: ' + out.error);
      }
      addLog('ai', out.reply);
      renderUsage(out.usage);
      setStatus('AIが話しています');
      await speak(out.speech);
      if (out.done) {
        addLog('sys', out.phase === 'done' ? '予約が完了しました。通話を終了します。' : '通話を終了しました。');
        break;
      }
    }
  } catch (err) {
    addLog('sys', 'エラー: ' + err.message);
  } finally {
    endCall();
    loadBookings();
  }
}

function endCall() {
  inCall = false;
  $('serialInput').disabled = false;
  $('keyChange').disabled = false;
  if (activeRec) { try { activeRec.abort(); } catch {} }
  if (hasTTS) speechSynthesis.cancel();
  if (typedResolve) typedResolve(null);
  setTyping(false);
  if (document.activeElement === document.body) $('callBtn').focus(); // 入力欄が使えなくなり、現在位置が失われたとき
  $('callBtn').textContent = '電話をかける';
  $('callBtn').classList.remove('hangup');
  setStatus('待機中');
}

$('callBtn').addEventListener('click', () => (inCall ? endCall() : startCall()));

$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('typeInput').value.trim();
  $('typeInput').value = '';
  if (v && typedResolve) typedResolve(v);
});

// ---------- 料金区分 ----------
function showFare(f) {
  if (!f) return;
  const b = $('fareBadge');
  b.textContent = `${f.label} ${f.yen}円`;
  b.className = 'fare ' + f.fareClass;
  const note = $('serialNote');
  if (f.serialStatus === 'valid') note.textContent = 'シリアルコードを確認しました。日常料金が適用されます。';
  else if (f.serialStatus === 'invalid') note.textContent = 'このコードは登録されていません。観光料金になります。コードをご確認ください。';
  else note.textContent = 'コードなし → 観光料金。役場で発行されたコードを入れると日常料金になります。(デモ用コード: AGA-1001-DEMO)';
}

let serialTimer = null;
$('serialInput').addEventListener('input', () => {
  clearTimeout(serialTimer);
  serialTimer = setTimeout(async () => {
    try {
      showFare(await api('/api/serial/check', { method: 'POST', body: JSON.stringify({ serial: $('serialInput').value }) }));
    } catch { /* 一時的な通信エラーは無視 */ }
  }, 300);
});

// ---------- 予約一覧・使用量 ----------
async function loadBookings() {
  try {
    const rows = await api('/api/bookings');
    const body = $('rows');
    body.textContent = '';
    for (const b of rows) {
      const tr = document.createElement('tr');
      if (!firstLoad && !knownIds.has(b.id)) tr.className = 'new';
      cell(tr, fmtTime(b.createdAt));
      cell(tr, b.name);
      cell(tr, b.origin);
      cell(tr, b.destination);
      cell(tr, fmtWhen(b.datetimeIso));
      cell(tr, b.fareLabel);
      cell(tr, b.fareYen == null ? '' : `${b.fareYen}円`);
      body.appendChild(tr);
    }
    knownIds = new Set(rows.map((r) => r.id));
    const st = await api('/api/sheet-status');
    $('sheetStatus').textContent = st.state === 'off' ? '' : 'スプレッドシート連携: ' + st.message;
    firstLoad = false;
    $('empty').style.display = rows.length ? 'none' : 'block';
  } catch { /* 通信が一時的に切れても画面は止めない */ }
}

function renderUsage(u) {
  if (!u) return;
  const box = $('usage');
  box.textContent = '';
  const table = document.createElement('table');
  for (const item of u.items) {
    const tr = document.createElement('tr');
    cell(tr, item.label);
    cell(tr, item.usage);
    cell(tr, item.cost == null ? '単価未設定' : `${item.cost.toFixed(5)} ${u.currency}`);
    table.appendChild(tr);
  }
  const tr = document.createElement('tr');
  tr.className = 'total';
  cell(tr, '合計');
  cell(tr, `通話${u.durationSec}秒 / AI応答待ち計${(u.llmLatencyMs / 1000).toFixed(1)}秒`);
  cell(tr, u.totalCost == null ? '—' : `${u.totalCost.toFixed(5)} ${u.currency}${u.totalIsPartial ? '(一部のみ)' : ''}`);
  table.appendChild(tr);
  box.appendChild(table);
  const p = document.createElement('p');
  p.className = 'small';
  p.textContent = '単価は data/pricing.json に公式料金を入力すると金額が出ます。トークン数・秒数・文字数は常に記録されます。';
  box.appendChild(p);
}

// ---------- マイク診断 ----------
function diagLine(t) {
  const el = $('diagLog');
  el.textContent += (el.textContent ? '\n' : '') + t;
}

async function runMicDiag() {
  $('diagBtn').disabled = true;
  $('diagLog').textContent = '';
  let stream = null;
  let ctx = null;
  try {
    diagLine('1. マイクの使用を要求中…(許可の表示が出たら「許可」)');
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const track = stream.getAudioTracks()[0];
    diagLine('   → 許可OK。使用中のマイク: ' + (track?.label || '(名前不明)'));
    diagLine('2. 5秒間、何か話してください。上のバーが動けば、音は拾えています。');
    ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    let peak = 0;
    const t0 = Date.now();
    await new Promise((resolve) => {
      (function tick() {
        analyser.getByteTimeDomainData(data);
        let m = 0;
        for (const v of data) m = Math.max(m, Math.abs(v - 128));
        const level = m / 128;
        peak = Math.max(peak, level);
        $('meterBar').style.width = Math.min(100, level * 300) + '%';
        if (Date.now() - t0 < 5000) requestAnimationFrame(tick); else resolve();
      })();
    });
    $('meterBar').style.width = '0';
    diagLine('   → 最大の音量: ' + (peak * 100).toFixed(0) + '%' + (peak < 0.02 ? '  ← ほぼ無音です。Windowsの入力デバイスや音量、ミュートを確認してください。' : '  ← 音は拾えています。'));
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
    await ctx.close();

    if (!SR) { diagLine('3. このブラウザは音声認識(SpeechRecognition)に対応していません。Chrome か Edge を使ってください。'); return; }
    diagLine('3. 音声認識のテスト。「あいうえお」など短く話してください(最大8秒)。');
    await new Promise((resolve) => {
      const rec = new SR();
      rec.lang = 'ja-JP';
      rec.interimResults = true;
      rec.onstart = () => diagLine('   · 認識を開始');
      rec.onaudiostart = () => diagLine('   · マイクの音声を受信開始');
      rec.onspeechstart = () => diagLine('   · 話し声を検知');
      rec.onresult = (e) => diagLine('   · 認識結果: ' + e.results[e.results.length - 1][0].transcript + (e.results[e.results.length - 1].isFinal ? '(確定)' : ''));
      rec.onerror = (e) => diagLine('   · エラー: ' + e.error + (e.error === 'network' ? '  ← 音声認識サービス(Google)に接続できていません。ネットワーク・VPN・セキュリティソフトを確認' : e.error === 'not-allowed' || e.error === 'service-not-allowed' ? '  ← Chromeのサイト設定でマイクが「ブロック」になっていないか確認' : ''));
      rec.onend = () => { diagLine('   · 認識を終了'); resolve(); };
      setTimeout(() => { try { rec.stop(); } catch {} }, 8000);
      try { rec.start(); } catch (e) { diagLine('   · 開始できません: ' + e.message); resolve(); }
    });
    diagLine('診断おわり。この画面の文字を、そのまま教えてください。');
  } catch (err) {
    diagLine('   → 失敗: ' + err.name + ' / ' + err.message);
    if (err.name === 'NotAllowedError') diagLine('   ← マイクが許可されていません。アドレスバー左の鍵(またはカメラ)アイコン → サイトの設定 → マイク → 許可 にして、ページを再読み込みしてください。');
    if (err.name === 'NotFoundError') diagLine('   ← マイクが見つかりません。Windowsの「サウンド設定 → 入力」で既定のマイクを確認してください。');
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    $('diagBtn').disabled = false;
  }
}
$('diagBtn').addEventListener('click', runMicDiag);

// ---------- 起動時 ----------
(async function init() {
  try {
    const cfg = await api('/api/config');
    serverKeyAvailable = !!cfg.serverKey;
    hostedDemo = !!cfg.hosted;
    const saved = loadChoice();
    if (saved && (saved.mode === 'mock' || (saved.mode === 'server' && serverKeyAvailable) || (saved.mode === 'user' && saved.apiKey))) {
      applyChoice(saved, saved.mode === 'server' ? cfg.model : undefined);
    } else {
      setBadge('', false);
      $('modeBadge').textContent = 'AIの設定が未選択';
      showKeyScreen();
    }
    if (cfg.sheetViewUrl) {
      $('sheetLink').href = cfg.sheetViewUrl;
      $('sheetLink').style.display = '';
    }
  } catch {
    $('modeBadge').textContent = 'サーバーに接続できません';
  }
  $('micNote').textContent = SR
    ? 'マイクの使用を求められたら「許可」を選んでください。Chrome または Edge で動作します。'
    : 'このブラウザは音声認識に対応していません。Chrome または Edge を使うか、文字入力でお試しください。';
  if (hasTTS) speechSynthesis.getVoices(); // 音声一覧の先読み
  showFare((await api('/api/serial/check', { method: 'POST', body: JSON.stringify({ serial: '' }) }).catch(() => null)));
  loadBookings();
  setInterval(loadBookings, 2000);
})();
