# 精度評価・やり直し・アクセシビリティ 作業計画

**Goal:** 設計書の A → F-12 → E を、試験を先に書いて順に作る。
**Spec:** `docs/superpowers/specs/2026-12-22-eval-restart-a11y-design.md`
**実行方法:** このセッションで順に実装する。`npm test` を各段階で通し、段階ごとにコミットする。

## Review Focus(見落としやすい入力)
- 「じゅうよじ」(14時)を「よじ」(4時)と取り違えない → 作業1
- 「十時間」は時刻ではない → 作業1
- 「10時、いや15時」は最後の時刻で判断する → 作業1
- 「最初から津川駅で待っています」「やり直さなくていい」で内容を消さない → 作業3
- やり直しを繰り返しても上限で終わる → 作業3

## 作業1: 時刻の補正 — `server/guard.js`, `test/guard.test.js`
- [x] 失敗する試験: 十時・十一時・じゅうじ・くじ → 取り消し / 二十時・じゅうよじ・十時間・ごご三時 → 残す
- [x] `lastClock(text): { hour, text } | null` を作り、`ambiguousClock` で使う
- [x] 試験を通してコミット

## 作業2: 評価 — `eval/evaluate.js`, `eval/run.js`, `eval/cases.json`, `eval/holdout.json`, `test/eval.test.js`
- [x] 失敗する試験: 採点、項目別・種類別の集計、間違い一覧、通信失敗の扱い、基準値との比較、文の重複なし・合計30件以上
- [x] `scoreCase(fields, expect)`, `evaluate({ cases, extractor, now, places })`, `summarize(results)`, `compareBaseline(summary, base)` を作る
- [x] `npm run eval`(調整用)、`npm run eval -- holdout`(評価用)、`--save-baseline`
- [x] 試験を通してコミット

## 作業3: 最初からやり直す — `server/engine.js`, `web/index.html`, `test/engine.test.js`
- [x] 失敗する試験: 収集中・確認中のどちらでも消える、AIを呼ばない、似た言葉で消えない、上限で終わる
- [x] `isRestartRequest(text): boolean` を作り、`turn()` でAIの前に判定する
- [x] 試験を通してコミット

## 作業4: アクセシビリティ — `docs/accessibility-check.md`, `web/*`
- [x] 実際の画面で A-2〜A-6 を測り、直す前の値を記録してコミット
- [x] 不合格を直し、同じ方法で測り直す。キーボード操作と拡大200%も確認する
- [x] README を更新し、試験を通してコミット
