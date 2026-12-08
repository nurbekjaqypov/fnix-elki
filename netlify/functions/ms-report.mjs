// Отчёт из МойСклад для Google Таблицы: остаток на дату начала и списания (продажи) по дням.
// Переменная Netlify: MS_TOKEN — токен МойСклад (Настройки → Пользователи → Токены).
// Таблица берёт данные формулой =IMPORTDATA("https://fnixelki.netlify.app/api/ms-report?key=...&store=astana")
//   store=astana — склад «Астана елки Каспи», store=kaspi — склад «Елки Каспи».
//   from=2026-12-05 — с какой даты (по умолчанию 05.12.2026). fmt=json&what=stores — список складов (проверка).
// key = первые 16 символов sha256(MS_TOKEN): без него отчёт не отдаётся.
export const config = { path: '/api/ms-report' };
import { createHash } from 'node:crypto';
const env = k => (globalThis.Netlify?.env?.get?.(k) ?? process.env[k] ?? '');
const API = 'https://api.moysklad.ru/api/remap/1.2';
const txt = (s, st = 200) => new Response(s, { status: st, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' } });
const json = (o, st = 200) => new Response(JSON.stringify(o, null, 1), { status: st, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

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
    if (!j.meta || off >= (j.meta.size || 0) || off > 5000) break;
  }
  return out;
}
const low = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
function pickStore(stores, kind) {
  const el = s => /ел(ка|ки|к)/.test(low(s.name));
  if (kind === 'astana') return stores.find(s => el(s) && /астан/.test(low(s.name)) && /каспи|kaspi/.test(low(s.name))) || stores.find(s => el(s) && /астан/.test(low(s.name)));
  return stores.find(s => el(s) && /каспи|kaspi/.test(low(s.name)) && !/астан/.test(low(s.name)));
}
const q = s => { s = String(s ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const dm = d => d.slice(8, 10) + '.' + d.slice(5, 7);

export default async (req) => {
  const u = new URL(req.url), p = u.searchParams;
  const token = env('MS_TOKEN');
  if (!token) return txt('Нет переменной MS_TOKEN в Netlify', 500);
  const key = createHash('sha256').update(token).digest('hex').slice(0, 16);
  if (p.get('key') !== key) return txt('Неверный ключ', 403);
  try {
    const stores = await all('/entity/store', token);
    if (p.get('what') === 'stores') return json(stores.map(s => s.name));
    const kind = p.get('store') === 'kaspi' ? 'kaspi' : 'astana';
    const store = pickStore(stores, kind);
    if (!store) return txt('Склад не найден. Склады: ' + stores.map(s => s.name).join(' | '), 404);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(p.get('from') || '') ? p.get('from') : '2026-12-05';
    const sHref = store.meta.href;
    const enc = s => encodeURIComponent(s);
    // остаток на начало дня from и сейчас
    const stock0 = await all(`/report/stock/all?filter=${enc(`store=${sHref};stockMode=nonEmpty;moment=${from} 00:00:00`)}`, token);
    const stockNow = await all(`/report/stock/all?filter=${enc(`store=${sHref};stockMode=nonEmpty`)}`, token);
    // списания и отгрузки с даты from
    const flt = enc(`store=${sHref};moment>=${from} 00:00:00`);
    const losses = await all(`/entity/loss?filter=${flt}&expand=positions.assortment`, token);
    const demands = await all(`/entity/demand?filter=${flt}&expand=positions.assortment`, token);

    const items = new Map(); // name -> {code, s0, now, days:{}, dem}
    const it = (name, code) => { if (!items.has(name)) items.set(name, { code: code || '', s0: 0, now: 0, days: {}, dem: 0 }); const x = items.get(name); if (!x.code && code) x.code = code; return x; };
    stock0.forEach(r => { if (r.stock) it(r.name, r.code || r.article).s0 = r.stock; });
    stockNow.forEach(r => { if (r.stock) it(r.name, r.code || r.article).now = r.stock; });
    const days = new Set();
    for (const d of losses) {
      const day = String(d.moment).slice(0, 10); days.add(day);
      for (const ps of (d.positions?.rows || [])) { const a = ps.assortment || {}; const x = it(a.name || '?', a.code || a.article); x.days[day] = (x.days[day] || 0) + (ps.quantity || 0); }
    }
    for (const d of demands) for (const ps of (d.positions?.rows || [])) { const a = ps.assortment || {}; it(a.name || '?', a.code || a.article).dem += ps.quantity || 0; }
    // все дни от from до сегодня
    const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    const dl = []; for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= today; d.setUTCDate(d.getUTCDate() + 1)) dl.push(d.toISOString().slice(0, 10));
    days.forEach(d => { if (!dl.includes(d)) dl.push(d); }); dl.sort();
    const rows = [...items.entries()].filter(([, x]) => x.s0 || x.now || Object.keys(x.days).length || x.dem)
      .sort((a, b) => a[0].localeCompare(b[0], 'ru'));
    const showDem = rows.some(([, x]) => x.dem);
    const head = ['Товар', 'Код', `Остаток на ${dm(from)}`, ...dl.map(d => 'Продано ' + dm(d)), 'Итого продано', 'Остаток расчётный', 'Остаток сейчас (МойСклад)'];
    if (showDem) head.push('Отгрузки (для сверки)');
    const tot = { s0: 0, sold: 0, now: 0, dem: 0, days: {} };
    const lines = [[`Склад: ${store.name}`, `Обновлено: ${new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}`, 'Продажи = списания МойСклад'], head];
    rows.forEach(([name, x]) => {
      const sold = Object.values(x.days).reduce((a, b) => a + b, 0);
      tot.s0 += x.s0; tot.sold += sold; tot.now += x.now; tot.dem += x.dem; dl.forEach(d => tot.days[d] = (tot.days[d] || 0) + (x.days[d] || 0));
      const l = [name, x.code, x.s0, ...dl.map(d => x.days[d] || 0), sold, x.s0 - sold, x.now]; if (showDem) l.push(x.dem); lines.push(l);
    });
    const t = ['ИТОГО', '', tot.s0, ...dl.map(d => tot.days[d] || 0), tot.sold, tot.s0 - tot.sold, tot.now]; if (showDem) t.push(tot.dem); lines.push(t);
    if (p.get('fmt') === 'json') return json({ store: store.name, lines });
    return txt(lines.map(l => l.map(q).join(',')).join('\n'));
  } catch (e) { return txt('Ошибка МойСклад: ' + e.message, 502); }
};
