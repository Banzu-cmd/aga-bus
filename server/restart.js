// 「最初からやり直す」の聞き分け。内容を消す操作なので、AIの推測に任せず決まった言い方だけを受け付ける。

const FROM_START = '(?:最初|さいしょ|初め|始め|はじめ)から';
const REDO = '(?:やり直|やりなお|遣り直)';
const AGAIN = '(?:もう一度|もう一回|もういちど|もういっかい)';
const REFUSE = new RegExp(`${REDO}(?:さ|し).{0,3}(?:な|ません)|(?:なくて|しなくて)(?:も)?(?:いい|大丈夫|結構)`);

const REQUESTS = [
  new RegExp(`(?:${FROM_START}|(?:^|[、。])(?:一|1|いち)から)、?(?:${AGAIN}|全部)?、?${REDO}`),
  new RegExp(`${AGAIN}、?${FROM_START}`),
  new RegExp(`${FROM_START}、?${AGAIN}`),
  // それだけを言ったとき(「最初から」「全部やり直したい」)。「時間だけやり直したい」は訂正なので含めない
  new RegExp(`(?:^|[、。])${FROM_START}(?:で)?(?:お願い(?:します)?|おねがい(?:します)?)?[、。]*$`),
  new RegExp(`(?:^|[、。])(?:全部|ぜんぶ)?${REDO}(?:す|し|したい|したいです|して|してください|しで|させて|させてください|しお願いします|しをお願いします)?[、。]*$`),
];

export function isRestartRequest(text) {
  const t = String(text ?? '').normalize('NFKC').replace(/\s+/g, '').replace(/,/g, '、');
  return !REFUSE.test(t) && REQUESTS.some((re) => re.test(t));
}
