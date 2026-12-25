// Отчёт для шефа (страница /shef, на казахском): продажи Kaspi по дням и остатки по моделям из МойСклад.
// Алматы = склад «Ёлки»; Астана = «Ёлка Астана Каспи» + «ФБС Астана ВБ Елки».
// Продажа = списание. Опт, самовывоз, ревизия, WB-отгрузки и фуры не считаются.
// Дата продажи: склад пишет в комментарии списания «Каспи» и дату продаж (например «Каспи 24.12») — берём её;
// если даты в комментарии нет — дата документа.
// Алматы: в воскресенье не отправляют — если за воскресенье нет продаж, а у понедельника нет даты в комментарии,
// продажи понедельника делятся пополам на вс и пн (кроме рабочих воскресений WORK_SUNDAYS).
// Переменная Netlify: MS_TOKEN — токен МойСклад. Вход без ПИН-кода. Каждый запрос — свежие данные (без кэша).
export const config = { path: '/api/shef' };

const env = k => (globalThis.Netlify?.env?.get?.(k) ?? process.env[k] ?? '');
const API = 'https://api.moysklad.ru/api/remap/1.2';
const FROM = '2026-12-01';
const CITIES = { 'Ёлки': 'almaty', 'Ёлка Астана Каспи': 'astana', 'ФБС Астана ВБ Елки': 'astana' };
// воскресенья, когда склад в Алматы работает — понедельник после них не делим
const WORK_SUNDAYS = new Set(['2026-12-27']);
const KASPI = /каспи|kaspi/i;
const NOT_SALE = /опт|самовывоз|ревизи|наличка/i;                       // не продажа Kaspi, даже если написано «Каспи»
const OTHER = /\bwb\b|вб|фура|авто|отправка|доставка|машин/i;            // без «Каспи» — отгрузки WB и фуры
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

// МойСклад ограничивает одновременные запросы (≈5 на аккаунт, часть занимают сотрудники):
// не больше 2 запросов сразу, при «превышено ограничение» (429) — пауза и повтор
let active = 0; const waiters = [];
const slot = () => active < 2 ? (active++, Promise.resolve()) : new Promise(r => waiters.push(r));
const release = () => { const w = waiters.shift(); if (w) w(); else active--; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function ms(path, token) {
  for (let attempt = 0; ; attempt++) {
    await slot();
    let r, j;
    try {
      r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'gzip' } });
      j = await r.json().catch(() => ({}));
    } finally { release(); }
    if (r.status === 429 && attempt < 6) { await sleep(+(r.headers.get('X-Lognex-Retry-After') || 0) || 600 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error((j.errors || []).map(e => e.error).join('; ') || ('HTTP ' + r.status));
    return j;
  }
}
async function all(path, token) {
  const out = []; let off = 0;
  for (;;) {
    const j = await ms(path + (path.includes('?') ? '&' : '?') + 'limit=100&offset=' + off, token);
    out.push(...(j.rows || [])); off += 100;
    if (!j.meta || off >= (j.meta.size || 0) || off > 3000) break;
  }
  return out;
}
// XG/XSG — те же G/SG; «NEW» убираем
function model(name) {
  const s = String(name || '').toUpperCase().replace(/\s+NEW\b/, '').trim();
  let m = s.match(/^X?(S?G) ?(\d{3})$/); if (m) return m[1] + m[2];
  m = s.match(/^LUX ([A-Z]) ?(\d{3})$/); if (m) return `LUX ${m[1]} ${m[2]}`;
  return s;
}
const almatyToday = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const addDay = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// дата продаж из комментария: «Каспи 24.12», «kaspi 24.12.2026», «каспи 24/12» — не позже даты документа и не раньше чем за 10 дней
function noteDate(text, docDay) {
  const m = String(text || '').match(/(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?/); if (!m) return null;
  const dd = +m[1], mm = +m[2]; if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
  let y = m[3] ? +m[3] : +docDay.slice(0, 4); if (y < 100) y += 2000;
  let d = `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  if (!m[3] && d > docDay) d = `${y - 1}${d.slice(4)}`;                  // «31.12» в документе от 02.01
  return d <= docDay && d >= addDay(docDay, -10) ? d : null;
}

export default async () => {
  const token = env('MS_TOKEN');
  if (!token) return json({ ok: false, error: 'setup' });
  try {
    const stores = await all('/entity/store', token);
    const today = almatyToday();
    const sales = {}, dated = {}, stock = {};   // sales[date][city][model]; dated[date] — у Алматы дата из комментария; stock[city][model]
    await Promise.all(Object.entries(CITIES).map(async ([name, city]) => {
      const st = stores.find(s => s.name === name); if (!st) return;
      const href = st.meta.href;
      const [docs, rest] = await Promise.all([
        all(`/entity/loss?filter=${encodeURIComponent(`store=${href};moment>=${FROM} 00:00:00`)}&expand=positions.assortment`, token),
        all(`/report/stock/all?filter=${encodeURIComponent(`store=${href};stockMode=positiveOnly`)}`, token)
      ]);
      rest.forEach(r => { const m = model(r.name), q = Math.round(r.stock || 0); if (q > 0) { const c = (stock[city] ||= {}); c[m] = (c[m] || 0) + q; } });
      docs.forEach(d => {
        const note = d.description || '', docDay = String(d.moment).slice(0, 10);
        if (NOT_SALE.test(note)) return;
        const kaspi = KASPI.test(note);
        if (!kaspi && OTHER.test(note)) return;
        const nd = kaspi ? noteDate(note, docDay) : null, day = nd || docDay;
        if (nd && city === 'almaty') dated[day] = 1;
        (d.positions?.rows || []).forEach(p => {
          const m = model(p.assortment?.name), q = Math.round(p.quantity || 0); if (!q) return;
          const c = ((sales[day] ||= {})[city] ||= {}); c[m] = (c[m] || 0) + q;
        });
      });
    }));
    const days = []; for (let d = FROM; d <= today; d = addDay(d, 1)) days.push(d);
    days.forEach(d => {
      if (new Date(d + 'T00:00:00Z').getUTCDay() !== 1 || dated[d]) return;
      const sun = addDay(d, -1), mon = sales[d]?.almaty;
      if (!mon || sales[sun]?.almaty || WORK_SUNDAYS.has(sun)) return;
      const s = ((sales[sun] ||= {}).almaty = {});
      Object.entries(mon).forEach(([m, q]) => { s[m] = Math.floor(q / 2); mon[m] = q - Math.floor(q / 2); });
    });
    const out = days.map(d => ({ d, almaty: sales[d]?.almaty || {}, astana: sales[d]?.astana || {} }));
    return json({ ok: true, today, updated: new Date().toISOString(), days: out, stock: { almaty: stock.almaty || {}, astana: stock.astana || {} } });
  } catch (e) { return json({ ok: false, error: 'ms', message: e.message }, 502); }
};
