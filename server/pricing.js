import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'pricing.json');

export function loadPricing(file = DEFAULT_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

const sum = (arr, k) => arr.reduce((a, x) => a + (x?.[k] ?? 0), 0);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 1回の通話(予約1件)あたりの使用量と費用を集計する。
 * 単価が未設定(null)の項目は金額を出さず、使用量だけ返す。
 */
export function summarizeUsage({ llmCalls, durationSec, ttsChars }, pricing = loadPricing()) {
  const inputTokens = sum(llmCalls, 'inputTokens');
  const outputTokens = sum(llmCalls, 'outputTokens');
  const latencyMs = sum(llmCalls, 'latencyMs');

  const items = [];
  const llm = pricing.llm ?? {};
  items.push({
    key: 'llm',
    label: 'AI(文章理解)',
    usage: `${llmCalls.length}回 / 入力${inputTokens} + 出力${outputTokens}トークン`,
    cost:
      isNum(llm.inputPerMillionTokens) && isNum(llm.outputPerMillionTokens)
        ? (inputTokens * llm.inputPerMillionTokens + outputTokens * llm.outputPerMillionTokens) / 1e6
        : null,
  });
  const stt = pricing.stt ?? {};
  items.push({
    key: 'stt',
    label: '音声認識',
    usage: `${(durationSec / 60).toFixed(2)}分`,
    cost: isNum(stt.perMinute) ? (durationSec / 60) * stt.perMinute : null,
  });
  const tts = pricing.tts ?? {};
  items.push({
    key: 'tts',
    label: '音声合成',
    usage: `${ttsChars}文字`,
    cost: isNum(tts.perMillionChars) ? (ttsChars * tts.perMillionChars) / 1e6 : null,
  });
  const tel = pricing.telephony ?? {};
  items.push({
    key: 'telephony',
    label: '電話回線',
    usage: `${(durationSec / 60).toFixed(2)}分`,
    cost: isNum(tel.perMinute) ? (durationSec / 60) * tel.perMinute : null,
  });

  const priced = items.filter((i) => i.cost != null);
  return {
    currency: pricing.currency ?? 'USD',
    inputTokens,
    outputTokens,
    llmCalls: llmCalls.length,
    llmLatencyMs: latencyMs,
    durationSec,
    ttsChars,
    items,
    totalCost: priced.length ? priced.reduce((a, i) => a + i.cost, 0) : null,
    // 単価が入っていない項目があるとき、合計は「一部のみ」
    totalIsPartial: priced.length < items.length,
  };
}
