import { matchLocation, applyReadings } from './places.js';
import { summarizeUsage } from './pricing.js';
import { resolveFare } from './fares.js';
import { guardFields } from './guard.js';
import { isRestartRequest } from './restart.js';

export const GREETING =
  'お電話ありがとうございます。阿賀町AIバスの予約ですね。お名前、出発地、目的地、ご希望の時間を教えてください。';

const RESTART_MESSAGE =
  'かしこまりました。最初からお伺いします。お名前、出発地、目的地、ご希望の時間を教えてください。';
const emptySlots = () => ({ name: null, origin: null, destination: null, datetimeText: null, datetimeIso: null });

const MAX_TURNS = 12;
const MAX_UNCLEAR = 3;
const MAX_ERRORS = 3;
const JST = { timeZone: 'Asia/Tokyo' };

const FAIL_MESSAGE = '申し訳ありません。うまくお受けできませんでした。お手数ですが、もう一度おかけ直しください。';

// ISO文字列 → 「11月1日日曜日の午前10時」
export function formatDateJa(iso, now = new Date()) {
  const d = new Date(iso);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ja-JP', {
      ...JST,
      month: 'numeric',
      day: 'numeric',
      weekday: 'long',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  const ymd = (x) =>
    new Intl.DateTimeFormat('en-CA', { ...JST, year: 'numeric', month: '2-digit', day: '2-digit' }).format(x);
  const diffDays = Math.round((new Date(ymd(d)) - new Date(ymd(now))) / 86400000);
  const rel = diffDays === 0 ? '今日、' : diffDays === 1 ? '明日、' : diffDays === 2 ? '明後日、' : '';
  const h = Number(parts.hour);
  const m = Number(parts.minute);
  const ampm = h < 12 ? '午前' : '午後';
  const h12 = h % 12 === 0 && h !== 0 ? 12 : h % 12;
  const hourStr = h === 0 ? '午前0時' : `${ampm}${h12}時`;
  const minStr = m === 0 ? '' : m === 30 ? '半' : `${m}分`;
  return `${rel}${parts.month}月${parts.day}日${parts.weekday}の${hourStr}${minStr}`;
}

const validIso = (s) => {
  if (!s || typeof s !== 'string') return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
};

export class ReservationSession {
  /**
   * @param {object} opts
   * @param {Function} opts.extractor  抽出器(llm.js 参照)
   * @param {Array}    opts.places     地名リスト
   * @param {Function} opts.save       予約を保存する関数 (record) => void
   * @param {Function} [opts.now]      現在時刻を返す関数(テスト用に差し替え可)
   * @param {Function} [opts.makeId]
   * @param {object}   [opts.fare]     料金区分 (resolveFare の結果)。省略時は観光料金
   */
  constructor({ extractor, places = [], save, now = () => new Date(), makeId, fare }) {
    this.fare = fare ?? resolveFare('');
    this.extractor = extractor;
    this.places = places;
    this.save = save;
    this.now = now;
    this.id = makeId ? makeId() : `S${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.startedAt = now();
    this.phase = 'collecting'; // collecting | confirming | done | failed
    this.slots = emptySlots();
    this.log = [];
    this.llmCalls = [];
    this.turnCount = 0;
    this.unclear = 0;
    this.errors = 0;
    this.ttsChars = 0;
    this.booking = null;
    this.pastDate = false;
    this.guardNotes = [];
    this.endedAt = null;
  }

  start() {
    return this.#say(GREETING);
  }

  async turn(text) {
    const said = String(text ?? '').trim();
    if (this.phase === 'done' || this.phase === 'failed') return this.#say(this.lastReply ?? FAIL_MESSAGE);
    if (!said) return this.#say(this.#repeatPrompt('すみません、聞こえませんでした。'));

    this.turnCount++;
    this.log.push({ role: 'user', text: said });

    if (this.turnCount > MAX_TURNS) return this.#fail();
    if (isRestartRequest(said)) return this.#restart();

    let ex;
    try {
      ex = await this.extractor({ text: said, slots: { ...this.slots }, phase: this.phase, now: this.now(), places: this.places });
    } catch (err) {
      this.errors++;
      this.lastError = err.message;
      if (this.errors >= MAX_ERRORS) return this.#fail();
      return this.#say('すみません、うまく聞き取れませんでした。もう一度お願いします。');
    }
    this.llmCalls.push(ex.usage ?? {});

    const guarded = guardFields(ex.fields, said, this.places);
    if (guarded.notes.length) this.guardNotes.push(...guarded.notes);
    const changed = this.#apply(guarded.fields);

    if (this.phase === 'confirming') {
      if (ex.confirmation === 'yes' && !changed) return this.#finalize();
      if (changed) return this.#next(); // 訂正があれば、直したうえで確認し直す
      if (ex.confirmation === 'no') {
        this.phase = 'collecting';
        return this.#say('失礼しました。どの部分を直しますか。出発地、目的地、日時、お名前の中からお話しください。');
      }
      this.unclear++;
      if (this.unclear >= MAX_UNCLEAR) return this.#fail();
      return this.#say(this.#confirmText(true));
    }

    return this.#next();
  }

  // ---- 内部処理 ------------------------------------------------

  /** 集めた内容を消して最初から聞く。無限に続かないよう、通話の回数と通信失敗の回数は戻さない */
  #restart() {
    this.slots = emptySlots();
    this.phase = 'collecting';
    this.unclear = 0;
    this.pastDate = false;
    return this.#say(RESTART_MESSAGE);
  }

  /** 抽出結果をスロットへ反映。内容が変わったら true */
  #apply(f = {}) {
    let changed = false;
    for (const k of ['name', 'origin', 'destination']) {
      const v = typeof f[k] === 'string' ? f[k].trim() : '';
      if (v && v !== this.slots[k]) {
        this.slots[k] = v;
        changed = true;
      }
    }
    const when = validIso(f.datetimeIso);
    this.pastDate = false;
    if (when) {
      if (when.getTime() < this.now().getTime() - 5 * 60 * 1000) {
        this.pastDate = true; // 過去の日時は受け付けない
      } else if (f.datetimeIso !== this.slots.datetimeIso) {
        this.slots.datetimeIso = f.datetimeIso;
        this.slots.datetimeText = f.datetimeText ?? this.slots.datetimeText;
        changed = true;
      }
    } else if (typeof f.datetimeText === 'string' && f.datetimeText.trim() && !this.slots.datetimeIso) {
      this.slots.datetimeText = f.datetimeText.trim();
    }
    return changed;
  }

  #missing() {
    const m = [];
    if (!this.slots.name) m.push('name');
    if (!this.slots.origin) m.push('origin');
    if (!this.slots.destination) m.push('destination');
    if (!this.slots.datetimeIso) m.push('datetime');
    return m;
  }

  #next() {
    const missing = this.#missing();
    if (missing.length === 0) {
      this.phase = 'confirming';
      this.unclear = 0;
      return this.#say(this.#confirmText(false));
    }
    this.phase = 'collecting';
    const who = this.slots.name ? `${this.slots.name}様、` : '';
    const first = missing[0];
    const ack = this.turnCount > 0 && missing.length < 4 ? 'ありがとうございます。' : '';
    const q = {
      name: 'お名前を教えてください。',
      origin: '出発地はどちらですか。',
      destination: '目的地はどちらですか。',
      datetime: this.pastDate
        ? 'その日時はすでに過ぎています。ご希望の日と時間を、もう一度教えてください。'
        : this.slots.datetimeText
          ? /(午前|午後|朝|昼|夕|夜|晩)/.test(this.slots.datetimeText)
            ? `「${this.slots.datetimeText}」ですね。何月何日の、何時ごろがよろしいですか。`
            : `「${this.slots.datetimeText}」ですね。午前ですか、午後ですか。何月何日かも含めて、もう一度教えてください。`
          : 'ご希望の日にちと時間を教えてください。',
    }[first];
    return this.#say(`${first === 'name' ? '' : who}${ack}${q}`);
  }

  #confirmText(again) {
    const s = this.slots;
    const body = `${formatDateJa(s.datetimeIso, this.now())}、${s.origin}から${s.destination}まで`;
    const fare = `運賃は${this.fare.label}の${this.fare.yen}円です。`;
    return again
      ? `すみません、もう一度確認します。${body}で、${fare}よろしいですか。「はい」か「いいえ」でお答えください。`
      : `${s.name}様、ありがとうございます。${body}ですね。${fare}この内容でよろしいですか。`;
  }

  #repeatPrompt(prefix) {
    if (this.phase === 'confirming') return `${prefix}${this.#confirmText(true)}`;
    const missing = this.#missing();
    const label = { name: 'お名前', origin: '出発地', destination: '目的地', datetime: 'ご希望の日時' }[missing[0]] ?? '';
    return `${prefix}${label}をもう一度教えてください。`;
  }

  #finalize() {
    const s = this.slots;
    const now = this.now();
    this.endedAt = now;
    const durationSec = Math.max(1, Math.round((now - this.startedAt) / 1000));
    const o = matchLocation(s.origin, this.places);
    const d = matchLocation(s.destination, this.places);
    const usage = summarizeUsage({ llmCalls: this.llmCalls, durationSec, ttsChars: this.ttsChars + 30 });
    this.booking = {
      id: `R${now.getTime().toString(36).toUpperCase()}`,
      createdAt: now.toISOString(),
      sessionId: this.id,
      name: s.name,
      origin: s.origin,
      destination: s.destination,
      datetimeText: s.datetimeText,
      datetimeIso: s.datetimeIso,
      originPlace: o.place,
      originMatch: o.kind,
      destinationPlace: d.place,
      destinationMatch: d.kind,
      fareClass: this.fare.fareClass,
      fareLabel: this.fare.label,
      fareYen: this.fare.yen,
      serialLast4: this.fare.serialLast4,
      turns: this.turnCount,
      durationSec,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      model: this.llmCalls[0]?.model ?? null,
    };
    this.save?.(this.booking);
    this.phase = 'done';
    return this.#say('予約を受け付けました。ご利用ありがとうございました。');
  }

  #fail() {
    this.phase = 'failed';
    this.endedAt = this.now();
    return this.#say(FAIL_MESSAGE);
  }

  #say(reply) {
    this.lastReply = reply;
    this.log.push({ role: 'ai', text: reply });
    this.ttsChars += reply.length;
    return {
      reply,
      speech: applyReadings(reply, this.places),
      phase: this.phase,
      done: this.phase === 'done' || this.phase === 'failed',
      slots: { ...this.slots },
      booking: this.booking,
    };
  }

  /** 画面表示・提案書用の使用量サマリー */
  usageSummary() {
    const end = this.endedAt ?? this.now();
    const durationSec = Math.max(1, Math.round((end - this.startedAt) / 1000));
    return summarizeUsage({ llmCalls: this.llmCalls, durationSec, ttsChars: this.ttsChars });
  }
}
