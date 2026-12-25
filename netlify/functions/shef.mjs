// Отчёт для шефа (страница /shef, на казахском): продажи Kaspi по дням из МойСклад.
// Алматы = склад «Ёлки»; Астана = «Ёлка Астана Каспи» + «ФБС Астана ВБ Елки».
// Продажа = списание; опт, самовывоз, ревизия, WB-отгрузки и фуры не считаются.
// Алматы: в воскресенье не отправляют — если в воскресенье 0, продажи понедельника делятся пополам на вс и пн.
// Переменная Netlify: MS_TOKEN — токен МойСклад. Вход без ПИН-кода (по ссылке). Ответ кэшируется на 1 минуту.
export const config = { path: '/api/shef' };

const env = k => (globalThis.Netlify?.env?.get?.(k) ?? process.env[k] ?? '');
const API = 'https://api.moysklad.ru/api/remap/1.2';
const FROM = '2026-12-01';
const CITIES = { 'Ёлки': 'almaty', 'Ёлка Астана Каспи': 'astana', 'ФБС Астана ВБ Елки': 'astana' };
const EXCL = /опт|самовывоз|ревизи|наличка|\bwb\b|вб|фура|авто|отправка|доставка|машин/i;
const json = (o, s = 200, cache = false) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
  ...(cache ? { 'Netlify-CDN-Cache-Control': 'public, s-maxage=60' } : {}), 'X-Robots-Tag': 'noindex' } });

async function ms(path, token) {
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'gzip' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.errors || []).map(e => e.error).join('; ') || ('HTTP ' + r.status));
  return j;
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

export default async (req) => {
  const token = env('MS_TOKEN');
  if (!token) return json({ ok: false, error: 'setup' });
  try {
    const stores = await all('/entity/store', token);
    const today = almatyToday();
    const sales = {};   // sales[date][city][model] = qty
    await Promise.all(Object.entries(CITIES).map(async ([name, city]) => {
      const st = stores.find(s => s.name === name); if (!st) return;
      const f = encodeURIComponent(`store=${st.meta.href};moment>=${FROM} 00:00:00`);
      const docs = await all(`/entity/loss?filter=${f}&expand=positions.assortment`, token);
      docs.forEach(d => {
        if (EXCL.test(d.description || '')) return;
        const day = String(d.moment).slice(0, 10);
        (d.positions?.rows || []).forEach(p => {
          const m = model(p.assortment?.name), q = Math.round(p.quantity || 0); if (!q) return;
          const c = ((sales[day] ||= {})[city] ||= {}); c[m] = (c[m] || 0) + q;
        });
      });
    }));
    const days = []; for (let d = FROM; d <= today; d = addDay(d, 1)) days.push(d);
    // Алматы: воскресенье без продаж — понедельник пополам
    days.forEach(d => {
      if (new Date(d + 'T00:00:00Z').getUTCDay() !== 1) return;
      const sun = addDay(d, -1), mon = sales[d]?.almaty;
      if (!mon || sales[sun]?.almaty) return;
      const s = ((sales[sun] ||= {}).almaty = {});
      Object.entries(mon).forEach(([m, q]) => { s[m] = Math.floor(q / 2); mon[m] = q - Math.floor(q / 2); });
    });
    const out = days.map(d => ({ d, almaty: sales[d]?.almaty || {}, astana: sales[d]?.astana || {} }));
    return json({ ok: true, today, updated: new Date().toISOString(), days: out }, 200, true);
  } catch (e) { return json({ ok: false, error: 'ms', message: e.message }, 502); }
};
