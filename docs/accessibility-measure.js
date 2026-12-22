// 画面の A-2〜A-6 を測る。画面を開き、ブラウザの開発者ツールのコンソールに全文を貼り付けて実行する。
// 表示中の要素だけを測るので、入力画面・待機中・通話中など、画面の状態ごとに実行すること。
(() => {
  const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const lum = (c) => [0.2126, 0.7152, 0.0722].reduce((a, w, i) => { const v = c[i] / 255; return a + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const bgOf = (el) => { const st = []; for (let e = el; e; e = e.parentElement) st.push(parse(getComputedStyle(e).backgroundColor)); return st.reverse().reduce((b, c) => over(c, b), [255, 255, 255, 1]); };
  const opacityOf = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const modal = document.querySelector('[aria-modal="true"]:not([hidden])');
  const shown = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && (!modal || modal.contains(el) || el.closest('header'));
  const name = (el) => (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).trim().replace(/\s+/g, '.') : ''));
  const all = [...document.body.querySelectorAll('*')].filter(shown);
  const seen = new Map();
  for (const el of all) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const ph = el.matches('input') && el.placeholder && !el.value;
    if (!own && !ph) continue;
    const s = getComputedStyle(el); const p = ph ? getComputedStyle(el, '::placeholder') : s; const bg = bgOf(el);
    const c = parse(p.color); c[3] *= opacityOf(el);
    const row = { text: name(el) + (ph ? '::placeholder' : ''), ratio: ratio(over(c, bg), bg), px: parseFloat(s.fontSize), lineHeight: +(parseFloat(s.lineHeight) / parseFloat(s.fontSize)).toFixed(2), disabled: !!el.disabled };
    const key = JSON.stringify([row.ratio, row.px, row.lineHeight, el.className, el.tagName]);
    if (!seen.has(key)) seen.set(key, row);
  }
  const controls = all.filter((e) => e.matches('button, a[href], input, select')).map((e) => {
    const t = e.matches('input[type=radio], input[type=checkbox]') ? e.closest('label') ?? e : e;
    const r = t.getBoundingClientRect(); const s = getComputedStyle(e); const out = bgOf(e.parentElement);
    const b = parseFloat(s.borderTopWidth) ? ratio(over(parse(s.borderTopColor), out), out) : null;
    return { control: name(e), w: Math.round(r.width), h: Math.round(r.height), border: b, fill: ratio(bgOf(e), out), disabled: !!e.disabled };
  });
  const shadowOnly = all.filter((e) => getComputedStyle(e).boxShadow !== 'none' && !parseFloat(getComputedStyle(e).borderTopWidth)).map(name);
  return { width: innerWidth, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, texts: [...seen.values()], controls, shadowOnly };
})();
