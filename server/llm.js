// 抽出器(extractor)の実装。エンジンは「関数」として受け取るだけなので、差し替え可能。
//   extractor({ text, slots, phase, now, places }) =>
//     { fields: {name, origin, destination, datetimeText, datetimeIso}, confirmation: 'yes'|'no'|'none',
//       usage: { inputTokens, outputTokens, latencyMs, model } }

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const SYSTEM_PROMPT = `あなたは新潟県阿賀町のデマンドバス予約受付システムの「情報抽出器」です。
利用者(主に高齢の方)の電話での発話(音声認識の文字起こし)から、予約に必要な項目を抜き出し、JSONだけを返してください。会話の返答文は作りません。

【抜き出す項目】
- name: 氏名。苗字だけでも可。
- origin: 出発地。利用者の言葉のまま(例「室谷の自宅」)。
- destination: 目的地。同上(例「津川病院」)。
- datetimeText: 日時についての利用者の言葉(例「明日の朝10時」)。
- datetimeIso: 日時を ISO 8601(日本時間 +09:00)に変換したもの。

【ルール】
1. 発話に明示されていない項目は null にする。推測や補完をしない。
2. 地名リストにある地名・施設名と、読み違い・音声認識の誤りと思われる近い表記があれば、リストの正式名称に直して出力する。リストにない地名は、聞こえたまま出力する。
3. 日時は「現在日時」を基準に変換する。「朝」「午前」→午前、「午後」「夕方」「夜」→午後。「朝10時」は 10:00、「夕方5時」は 17:00。
4. 時刻が決まらない(「朝」だけ、「午後」だけ)、日付が決まらない(「来週」だけ、時刻だけ)場合は、datetimeIso を null にし、聞き取れた言葉を datetimeText に入れる。
5. 「現在の段階」が「確認中」のとき、直前の確認の質問に対する返事を confirmation に入れる。はっきり肯定(はい、お願いします、それでいい)なら "yes"。否定や訂正(いいえ、違う、〜じゃなくて)なら "no"。それ以外、または確認中でないときは "none"。
6. 確認中に利用者が項目を訂正したときは、訂正された項目だけを新しい値で出力し、他は null にする。confirmation は "no" にする。
7. 「現在入力済みの項目」は参考情報。今回の発話で触れられていない項目は、入力済みでも null を返す。
8. 「病院」「駅」「役場」「家」のような一般的な言葉だけで、地名リストのどれのことか特定できない場合は、リストの名称に当てはめず null にする。リストの施設名や別表記が発話に含まれているときだけ、その名称にする。
9. 「朝」「午前」「午後」「昼」「夕方」「夜」などの言葉も、24時間表記(14時など)もなく、「10時」「3時」のように時刻だけが言われた場合は、午前か午後か決められないので datetimeIso を null にし、datetimeText に聞き取れた言葉を入れる。
10. 出発地や目的地が住所(町名・番地・丁目・「1234番地」「56-7」など)で言われたときは、省略せず、言われたままの住所全体を origin / destination に入れる。町名の部分だけに縮めない。地名リストの正式名称に直すのは、住所ではなく地名・施設名だけで言われたときに限る。`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING', nullable: true },
    origin: { type: 'STRING', nullable: true },
    destination: { type: 'STRING', nullable: true },
    datetimeText: { type: 'STRING', nullable: true },
    datetimeIso: { type: 'STRING', nullable: true },
    confirmation: { type: 'STRING', enum: ['yes', 'no', 'none'] },
  },
  required: ['name', 'origin', 'destination', 'datetimeText', 'datetimeIso', 'confirmation'],
};

const JST = { timeZone: 'Asia/Tokyo' };
export function nowJaString(now) {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    ...JST,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  return `${parts}(日本時間)`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_MODEL = 'gemini-3.8-flash';

// 「考える」量の設定。3系は thinkingLevel(low/medium/high。minimal は 3.8 では使えない)、
// 2.5系は thinkingBudget。抽出だけの用途なので、費用と待ち時間を抑えるため最小限にする。
export function thinkingConfigFor(model, level = process.env.GEMINI_THINKING_LEVEL || 'low') {
  if (/^gemini-3/.test(model)) return { thinkingLevel: level };
  if (/2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  return undefined;
}

function buildUserContent({ text, slots, phase, now, places }) {
  const placeList = (places ?? []).map((p) => p.name + (p.aliases?.length ? `(別表記: ${p.aliases.join('、')})` : '')).join('\n');
  return [
    `現在日時: ${nowJaString(now)}`,
    `現在の段階: ${phase === 'confirming' ? '確認中' : '聞き取り中'}`,
    `現在入力済みの項目: ${JSON.stringify({
      name: slots.name ?? null,
      origin: slots.origin ?? null,
      destination: slots.destination ?? null,
      datetimeText: slots.datetimeText ?? null,
    })}`,
    `地名リスト:\n${placeList || '(なし)'}`,
    `利用者の発話: ${text}`,
  ].join('\n');
}

const defaultTimeout = () => Number(process.env.LLM_TIMEOUT_MS || process.env.GEMINI_TIMEOUT_MS) || 30000;

/** POST して、混雑(503)・回数制限(429)なら待って最大2回まで再試行する。時間切れ・接続失敗は分かるエラーにする。 */
async function postWithRetry({ fetchImpl, url, headers, body, timeoutMs, label }) {
  let res;
  let attempts = 0;
  for (; attempts < 3; attempts++) {
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new Error(`${label} が${Math.round(timeoutMs / 1000)}秒以内に応答しませんでした(混雑・回数制限・通信の問題の可能性)`);
      }
      throw new Error(`${label} に接続できませんでした: ${err?.cause?.code ?? err?.message ?? err}`);
    }
    if (res.status !== 429 && res.status !== 503) break;
    if (attempts === 2) break;
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 20) * 1000 : (attempts + 1) * 2000);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j?.error?.message ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(`${label} エラー ${res.status}: ${detail}`.slice(0, 300));
  }
  return { res, attempts };
}

const cleanFields = (parsed) => ({
  name: parsed.name ?? null,
  origin: parsed.origin ?? null,
  destination: parsed.destination ?? null,
  datetimeText: parsed.datetimeText ?? null,
  datetimeIso: parsed.datetimeIso ?? null,
});

export function createGeminiExtractor({
  apiKey,
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  thinkingLevel,
  timeoutMs = defaultTimeout(),
}) {
  if (!apiKey) throw new Error('GEMINI_API_KEY が設定されていません');
  const url = `${API_BASE}/models/${model}:generateContent`;

  return async function extract(args) {
    // Gemini 3 以降は temperature / top_p / top_k を指定しない(公式の移行ガイドで削除済みの扱い)
    const generationConfig = { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA };
    const thinking = thinkingConfigFor(model, thinkingLevel);
    if (thinking) generationConfig.thinkingConfig = thinking;

    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: buildUserContent(args) }] }],
      generationConfig,
    };

    const started = Date.now();
    const { res, attempts } = await postWithRetry({
      fetchImpl, url, body, timeoutMs, label: 'Gemini API',
      headers: { 'x-goog-api-key': apiKey },
    });
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Gemini の応答をJSONとして読めませんでした');
    }
    const u = data.usageMetadata ?? {};
    return {
      fields: cleanFields(parsed),
      confirmation: ['yes', 'no'].includes(parsed.confirmation) ? parsed.confirmation : 'none',
      usage: {
        model,
        inputTokens: u.promptTokenCount ?? 0,
        // 「考える」トークンも出力として課金されるため合算する
        outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        thoughtTokens: u.thoughtsTokenCount ?? 0,
        attempts: attempts + 1,
        latencyMs: Date.now() - started,
      },
    };
  };
}

// ---------------------------------------------------------------
// Groq(OpenAI互換の形式)。Geminiが遅いときの代替。
// ---------------------------------------------------------------
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

const JSON_HINT = `

【出力形式】次のキーだけを持つ JSON オブジェクトだけを返してください(説明文は不要)。
{"name": 文字列かnull, "origin": 文字列かnull, "destination": 文字列かnull, "datetimeText": 文字列かnull, "datetimeIso": 文字列かnull, "confirmation": "yes" か "no" か "none"}`;

export function createGroqExtractor({
  apiKey,
  model = DEFAULT_GROQ_MODEL,
  fetchImpl = fetch,
  baseUrl = 'https://api.groq.com/openai/v1',
  reasoningEffort = process.env.GROQ_REASONING_EFFORT || 'low',
  timeoutMs = defaultTimeout(),
}) {
  if (!apiKey) throw new Error('GROQ_API_KEY が設定されていません');
  const url = `${baseUrl}/chat/completions`;

  return async function extract(args) {
    const body = {
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT + JSON_HINT },
        { role: 'user', content: buildUserContent(args) },
      ],
      response_format: { type: 'json_object' },
      temperature: 0,
    };
    // gpt-oss 系は「考える」量を指定できる(小さい用途なので low)
    if (/gpt-oss/.test(model)) body.reasoning_effort = reasoningEffort;

    const started = Date.now();
    const { res, attempts } = await postWithRetry({
      fetchImpl, url, body, timeoutMs, label: 'Groq API',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content ?? '';
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Groq の応答をJSONとして読めませんでした');
    }
    const u = data.usage ?? {};
    return {
      fields: cleanFields(parsed),
      confirmation: ['yes', 'no'].includes(parsed.confirmation) ? parsed.confirmation : 'none',
      usage: {
        model,
        inputTokens: u.prompt_tokens ?? 0,
        outputTokens: u.completion_tokens ?? 0,
        thoughtTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
        attempts: attempts + 1,
        latencyMs: Date.now() - started,
      },
    };
  };
}

/**
 * 環境変数から使う抽出器を選ぶ。
 *   LLM_PROVIDER=gemini | groq (省略時: GROQ_API_KEY があれば groq、なければ GEMINI_API_KEY があれば gemini、どちらもなければ簡易版)
 *   (Gemini の無料枠が遅く不安定だったため、両方のキーがあるときは groq を優先する)
 * 戻り値: { extractor, label, mock, provider, model }
 */
export function createExtractorFromEnv(env = process.env) {
  let provider = (env.LLM_PROVIDER || '').toLowerCase();
  if (!provider) provider = env.GROQ_API_KEY ? 'groq' : env.GEMINI_API_KEY ? 'gemini' : 'mock';

  if (env.MOCK_LLM === '1' || provider === 'mock') {
    return { extractor: createMockExtractor(), label: 'mock(ルールベース)', mock: true, provider: 'mock', model: 'mock' };
  }
  if (provider === 'groq') {
    const model = env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
    return { extractor: createGroqExtractor({ apiKey: env.GROQ_API_KEY, model }), label: `Groq ${model}`, mock: false, provider, model };
  }
  if (provider === 'gemini') {
    const model = env.GEMINI_MODEL || DEFAULT_MODEL;
    return { extractor: createGeminiExtractor({ apiKey: env.GEMINI_API_KEY, model }), label: `Gemini ${model}`, mock: false, provider, model };
  }
  throw new Error(`LLM_PROVIDER が不正です: ${provider}(gemini / groq / mock のどれか)`);
}


// ---------------------------------------------------------------
// 利用者が画面から入れたAPIキーで使う場合の部品。
//   ・キーはファイルに保存せず、ログにも出さない(呼び出し側のメモリにだけ置く)。
//   ・エラー文にもキーを含めない。
// ---------------------------------------------------------------
export const PROVIDERS = ['groq', 'gemini'];

/** キーの形だけ確かめる(空・長すぎ・空白や制御文字を含む場合は不可)。通信はしない */
export function validateKeyShape(apiKey) {
  const k = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!k) return { ok: false, error: 'APIキーが空です' };
  if (k.length > 300) return { ok: false, error: 'APIキーが長すぎます' };
  if (/[\s\u0000-\u001f\u007f]/.test(k)) return { ok: false, error: 'APIキーに空白や改行が含まれています' };
  return { ok: true, key: k };
}

/**
 * 実際にそのキーで使えるかを、モデル一覧の取得(課金されない軽い呼び出し)で確かめる。
 * 戻り値: { ok: true } または { ok: false, error: 画面に出す文 }
 */
export async function checkApiKey({ provider, apiKey, fetchImpl = fetch, timeoutMs = 10000 }) {
  if (!PROVIDERS.includes(provider)) return { ok: false, error: '提供元が不正です' };
  const shape = validateKeyShape(apiKey);
  if (!shape.ok) return shape;
  const url = provider === 'groq' ? 'https://api.groq.com/openai/v1/models' : `${API_BASE}/models?pageSize=1`;
  const headers = provider === 'groq' ? { authorization: `Bearer ${shape.key}` } : { 'x-goog-api-key': shape.key };
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return { ok: false, error: timedOut ? '確認が時間切れでした。通信を確認して、もう一度お試しください' : '接続できませんでした。通信を確認してください' };
  }
  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403 || (provider === 'gemini' && res.status === 400)) {
    return { ok: false, error: 'このキーは使えませんでした。コピーした内容と、選んだ提供元(Groq/Gemini)を確認してください' };
  }
  if (res.status === 429) return { ok: false, error: '回数の上限に達しています。しばらく待ってからお試しください' };
  return { ok: false, error: `確認に失敗しました(状態 ${res.status})` };
}

/**
 * 画面の選択から抽出器を作る。
 *   mode: 'mock'(簡易版) | 'server'(サーバーの環境変数のキー) | 'user'(画面で入力されたキー)
 * 戻り値: { extractor, label, mock, provider, model }
 */
export function createExtractorForChoice({ mode, provider, apiKey } = {}, { env = process.env, fetchImpl = fetch } = {}) {
  if (mode === 'mock') {
    return { extractor: createMockExtractor(), label: 'mock(ルールベース)', mock: true, provider: 'mock', model: 'mock' };
  }
  if (mode === 'server') return createExtractorFromEnv(env);
  if (mode === 'user') {
    if (!PROVIDERS.includes(provider)) throw new Error('提供元が不正です');
    const shape = validateKeyShape(apiKey);
    if (!shape.ok) throw new Error(shape.error);
    if (provider === 'groq') {
      const model = env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
      return { extractor: createGroqExtractor({ apiKey: shape.key, model, fetchImpl }), label: `Groq ${model}`, mock: false, provider, model };
    }
    const model = env.GEMINI_MODEL || DEFAULT_MODEL;
    return { extractor: createGeminiExtractor({ apiKey: shape.key, model, fetchImpl }), label: `Gemini ${model}`, mock: false, provider, model };
  }
  throw new Error('モードが不正です');
}

// ---------------------------------------------------------------
// キーなしで画面を試すための簡易版(ルールベース)。精度の評価やコスト算出には使えません。
// ---------------------------------------------------------------
export function createMockExtractor() {
  return async function extract({ text, phase, now }) {
    const t = String(text).normalize('NFKC');
    const fields = { name: null, origin: null, destination: null, datetimeText: null, datetimeIso: null };

    const nm = t.match(/([一-龥ぁ-んァ-ン]{1,5})(?:です|と申します|といいます|と言います)/);
    if (nm && !/行き|お願い|予約/.test(nm[1])) fields.name = nm[1];

    const seg = t.split(/[、。,]/).find((s) => s.includes('から'));
    if (seg) {
      const m = seg.match(/(.+?)から(.+?)(?:まで|へ|に|を|$)/);
      if (m) {
        fields.origin = m[1].replace(/^(?:に|で|を)/, '').trim() || null;
        fields.destination = m[2].trim() || null;
      }
    }

    // 日付
    const jst = new Date(now.getTime() + 9 * 3600 * 1000);
    let day = null;
    if (/明後日/.test(t)) day = 2;
    else if (/明日/.test(t)) day = 1;
    else if (/今日|本日/.test(t)) day = 0;
    let y = jst.getUTCFullYear();
    let mo = jst.getUTCMonth() + 1;
    let d = jst.getUTCDate();
    const md = t.match(/(\d{1,2})月(\d{1,2})日/);
    if (md) {
      mo = Number(md[1]);
      d = Number(md[2]);
      day = 0;
    } else if (day != null) {
      const base = new Date(Date.UTC(y, mo - 1, d + day));
      y = base.getUTCFullYear();
      mo = base.getUTCMonth() + 1;
      d = base.getUTCDate();
    }
    // 時刻
    const hm = t.match(/(\d{1,2})時(?:(\d{1,2})分|半)?/);
    const pm = /午後|夕方|夜/.test(t);
    const am = /朝|午前/.test(t);
    const dateWord = t.match(/今日|本日|明後日|明日|\d{1,2}月\d{1,2}日/)?.[0] ?? '';
    const periodWord = t.match(/朝|午前|午後|夕方|夜/)?.[0] ?? '';
    const timeWord = hm?.[0] ?? '';
    const whenText = [dateWord, periodWord, timeWord].join("");
    fields.datetimeText = whenText || null;
    if (day != null && hm && (am || pm || Number(hm[1]) >= 7)) {
      let h = Number(hm[1]);
      if (pm && h < 12) h += 12;
      const min = hm[2] ? Number(hm[2]) : /半/.test(hm[0]) ? 30 : 0;
      const pad = (n) => String(n).padStart(2, '0');
      fields.datetimeIso = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(min)}:00+09:00`;
    }

    let confirmation = 'none';
    if (phase === 'confirming') {
      if (/^(はい|ええ|うん|お願い|それで|よろしい|大丈夫|そうです)/.test(t)) confirmation = 'yes';
      else if (/(いいえ|違|ちが|やめ|じゃなく|ではなく)/.test(t)) confirmation = 'no';
    }

    return {
      fields,
      confirmation,
      usage: { model: 'mock', inputTokens: Math.ceil(t.length * 1.5) + 600, outputTokens: 60, latencyMs: 1 },
    };
  };
}
