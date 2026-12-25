/* FNIX Ёлки — отчёт по продажам */
(() => {
'use strict';
const CFG = window.CONFIG || {};
const COMM = CFG.KASPI_COMMISSION ?? 0.12;
const TAX = CFG.TAX_RATE ?? 0.03;
const TAXL = 'Налог ' + +(TAX * 100).toFixed(2) + '%';
const SHEETS = { dds: 'ДДС', cost: 'Себестоимость', map: 'Сопоставление', kaspi: 'Kaspi', stores: 'Магазины', leads: 'Лиды', fact: 'ПланФакт', kstock: 'КаспиОстатки', wbfact: 'WBФакт', wbstock: 'WBОстатки', opt: 'Опт', trucks: 'Фуры' };
const NUMS = ['amount', 'cost', 'sum', 'qty', 'logistics', 'goodsSum', 'driver', 'customs', 'border'];
const LS = { state: 'fnix_state', outbox: 'fnix_outbox', pin: 'fnix_pin', period: 'fnix_period' };
const CHANNELS = ['Kaspi', 'Опт', 'WB', 'Общее'];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0; };
const fmt = n => Math.round(n).toLocaleString('ru-RU') + ' ₸';
const fmtN = n => Math.round(n).toLocaleString('ru-RU');
const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '—';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const hash = s => { let h = 5381; for (const c of String(s)) h = ((h << 5) + h + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const nowIso = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 19); };
const ruDate = d => d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) : '';
const isFnix = name => /FNIX/i.test(name || '');
const isTree = r => r.trees === true || /^(да|true|1)$/i.test(String(r.trees ?? '').trim());
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } };

/* ================= Хранилище ================= */
let S = { dds: [], cost: [], map: [], kaspi: [], stores: [], leads: [], fact: [], kstock: [], wbfact: [], wbstock: [], opt: [], trucks: [] };
let outbox = lsGet(LS.outbox, []);
let pin = lsGet(LS.pin, '');
let user = lsGet('fnix_user', '');
const authed = () => !!(pin || user);
const remote = !!CFG.API_URL;
let role = lsGet('fnix_role', 'owner');
// шеф (Калихан): вход по своему ПИН без Apps Script, видит только «Күнделікті заказ»
const SHEF = () => role === 'shef';
const SHEF_PIN_HASH = '8947322b2e907d7a0c5ee4573570c7f78d029a53ee3b46b0f09889b23721f5c9';   // sha256('fnix-shef:' + ПИН)
const RO = () => SHEF() || (remote && (role === 'manager' || role === 'wb'));
const WBONLY = () => remote && role === 'wb';
const ROLE_KEYS = { manager: ['leads', 'opt'], wb: ['wbfact'] };
const canEdit = key => !RO() || (ROLE_KEYS[role] || []).includes(key);
const whoAmI = () => SHEF() ? 'Калихан' : !remote ? 'Владелец' : role === 'wb' ? (user || 'Сотрудник WB') : role === 'manager' ? 'Менеджер' : 'Владелец';
let flushing = false;

function normalize(key, rows) {
  return (rows || []).map(r => {
    const o = { ...r };
    o.id = String(o.id);
    NUMS.forEach(k => { if (k in o) o[k] = num(o[k]); });
    if (o.date) o.date = String(o.date).slice(0, 10);
    if (key === 'kaspi' && o.order !== undefined) o.order = String(o.order);
    if (key === 'leads') { o.phone = String(o.phone ?? ''); if (o.next) o.next = String(o.next).slice(0, 10); }
    delete o.ID;
    return o;
  }).filter((o, i, a) => (a._last ||= new Map(a.map((x, j) => [x.id, j]))).get(o.id) === i);   // повтор одной записи — берём последнюю
}
function persist() { lsSet(LS.state, S); lsSet(LS.outbox, outbox); }

function setSync(cls, text) {
  const el = $('#sync'); el.className = 'sync ' + cls; $('#syncText').textContent = text;
}
function syncStatus() {
  if (!remote) return setSync('bad', 'Локальный режим');
  if (outbox.length) return setSync(flushing ? 'busy' : 'bad', flushing ? 'Сохраняю в Google…' : `Нет связи · в очереди ${outbox.length}`);
  setSync('ok', 'Сохранено в Google');
}

async function api(body) {
  const res = await fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify({ ...body, pin, user: pin ? '' : user }), headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || 'error');
  return j;
}
async function flush() {
  if (!remote || flushing || !outbox.length) return syncStatus();
  flushing = true; syncStatus();
  try {
    let i = 0, failed = 0;
    while (i < outbox.length) {
      try { await api(outbox[i]); outbox.splice(i, 1); persist(); syncStatus(); }
      catch (e) {
        if (e instanceof TypeError) throw e;          // нет сети — пробуем позже
        if (String(e.message) === 'pin') throw e;
        i++; failed++;                                // ошибка на сервере — не блокируем остальные
      }
    }
    if (failed) setTimeout(flush, 60000);
  } catch (e) {
    if (String(e.message) === 'pin') { lsSet(LS.pin, ''); showLogin('ПИН изменился, войдите заново'); }
    setTimeout(flush, 15000);
  } finally { flushing = false; syncStatus(); }
}
function queue(op) { outbox.push(op); persist(); flush(); }

function put(key, rows, silent) {
  if (!canEdit(key)) { toast('Нет доступа к изменению этих данных'); return; }
  const idx = new Map(S[key].map((r, i) => [r.id, i]));
  rows.forEach(r => { if (idx.has(r.id)) S[key][idx.get(r.id)] = r; else { idx.set(r.id, S[key].length); S[key].push(r); } });
  // у листов без схемы в таблице первая колонка называется «ID» — по ней сервер находит строку для обновления
  const send = NOSCHEMA[key] ? rows.map(r => ({ ...r, ID: r.id })) : rows;
  for (let i = 0; i < send.length; i += 800) queue({ action: 'upsert', sheet: SHEETS[key], rows: send.slice(i, i + 800) });
  persist(); if (!silent) render();
}
const NOSCHEMA = { fact: 1, kstock: 1, wbfact: 1, wbstock: 1 };
function del(key, ids) {
  if (!canEdit(key)) { toast('Нет доступа к изменению этих данных'); return; }
  const set = new Set(ids);
  if (key === 'dds') S.dds.forEach(r => { if (set.has(r.id)) r.deleted = nowIso(); });
  else S[key] = S[key].filter(r => !set.has(r.id));
  for (let i = 0; i < ids.length; i += 2000) queue({ action: 'delete', sheet: SHEETS[key], ids: ids.slice(i, i + 2000) });
  persist(); render();
}

async function loadRemote() {
  setSync('busy', 'Загрузка…');
  await flush();
  const res = await fetch(CFG.API_URL + '?pin=' + encodeURIComponent(pin) + (pin ? '' : '&user=' + encodeURIComponent(user)));
  const j = await res.json();
  if (!j.ok) { if (j.error === 'pin') { lsSet(LS.pin, ''); lsSet('fnix_user', ''); showLogin(pin ? 'Неверный ПИН' : 'Вход по имени пока не включён — обновите скрипт Google'); return false; } throw new Error(j.error); }
  role = j.role || 'owner'; lsSet('fnix_role', role); applyRole();
  Object.entries(SHEETS).forEach(([k, name]) => { S[k] = normalize(k, j.data[name]); });
  const keyOf = Object.fromEntries(Object.entries(SHEETS).map(([k, n]) => [n, k]));
  outbox.forEach(op => {   // не потерять то, что ещё не дошло до Google
    const k = keyOf[op.sheet]; if (!k) return;
    if (op.action === 'upsert') { const idx = new Map(S[k].map((r, i) => [r.id, i])); normalize(k, op.rows).forEach(r => idx.has(r.id) ? S[k][idx.get(r.id)] = r : S[k].push(r)); }
    else if (op.action === 'delete') { const set = new Set(op.ids); if (k === 'dds') S.dds.forEach(r => { if (set.has(r.id)) r.deleted = r.deleted || nowIso(); }); else S[k] = S[k].filter(r => !set.has(r.id)); }
  });
  msImport(); msStockImport();
  persist(); syncStatus(); render();
  return true;
}
// Импорт факта продаж Kaspi из МойСклад (msfact.js): на каждом устройстве владельца — один раз на версию.
// День склада заполняется, если он пуст или в нём только цифры прошлого импорта; внесённое вручную не трогаем.
function msImport() {
  const M = window.MSFACT; if (!M || role !== 'owner' || lsGet('fnix_msfact', '') === M.v) return;
  const fw = factMapWh(), groups = {}, rows = [], kept = [];
  M.rows.forEach(r => (groups[r[0] + '|' + r[1]] ||= []).push(r));
  Object.values(groups).forEach(g => {
    const [date, wh] = g[0], have = fw[wh]?.[date] || {};
    const ok = Object.entries(have).every(([m, q]) => { const r = g.find(x => x[2] === m); return r && (r[3] === q || r.slice(4).includes(q)); });
    if (!ok) { kept.push(ruDate(date).slice(0, 5) + ' ' + wh); return; }
    g.forEach(([d, w, m, q]) => { if (have[m] !== q) rows.push({ id: d + '_' + w + '_' + m, date: d, wh: w, model: m, qty: q, updated: nowIso() }); });
  });
  lsSet('fnix_msfact', M.v); if (rows.length) put('fact', rows, true);
  if (rows.length || kept.length) toast(`Продажи Kaspi из МойСклад внесены по ${ruDate(M.rows[M.rows.length - 1][0]).slice(0, 5)}` + (kept.length ? `. Не тронуты (внесено вручную): ${kept.join(', ')}` : ''));
}
// Разовый импорт остатков из МойСклад (msfact.js → MSSTOCK) в «КаспиОстатки»
function msStockImport() {
  const M = window.MSSTOCK; if (!M || role !== 'owner' || lsGet('fnix_msstock', '') === M.v) return;
  const rows = M.rows.map(([wh, model, stock]) => ({ id: M.date + '_' + wh + '_' + model, date: M.date, wh, model, stock, updated: nowIso() }));
  lsSet('fnix_msstock', M.v); put('kstock', rows, true);
  toast(`Остатки на ${ruDate(M.date)} из МойСклад внесены: ${fmtN(rows.reduce((a, r) => a + r.stock, 0))} шт, план пересчитан`);
}

/* ================= Утилиты ================= */
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
function segVal(el) { return $('button.on', el)?.dataset.v; }
function setSeg(el, v) { $$('button', el).forEach(b => b.classList.toggle('on', b.dataset.v === v)); }
$$('.seg').forEach(el => el.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  setSeg(el, b.dataset.v); if (!el.classList.contains('seg-input')) render();
}));

// периоды
const periods = lsGet(LS.period, {});
function monthRange(off) { const d = new Date(); const a = new Date(d.getFullYear(), d.getMonth() + off, 1); const b = new Date(d.getFullYear(), d.getMonth() + off + 1, 0);
  const f = x => new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); return { from: f(a), to: f(b) }; }
$$('.period').forEach(el => {
  const k = el.dataset.period; periods[k] = periods[k] || { from: '', to: '' };
  el.innerHTML = `<input type="date" data-f="from"><span style="color:var(--muted)">—</span><input type="date" data-f="to">
    <button class="btn ghost sm" data-p="0">Этот месяц</button><button class="btn ghost sm" data-p="-1">Прошлый</button><button class="btn ghost sm" data-p="all">Всё время</button>`;
  const sync = () => { $('[data-f=from]', el).value = periods[k].from; $('[data-f=to]', el).value = periods[k].to; };
  sync();
  el.addEventListener('change', e => { periods[k][e.target.dataset.f] = e.target.value; lsSet(LS.period, periods); render(); });
  el.addEventListener('click', e => { const p = e.target.dataset.p; if (p === undefined) return;
    periods[k] = p === 'all' ? { from: '', to: '' } : monthRange(+p); sync(); lsSet(LS.period, periods); render(); });
});
const inP = (d, k) => { const p = periods[k]; return (!p.from || d >= p.from) && (!p.to || d <= p.to); };

/* ================= Справочники ================= */
function mapIndex() { const m = new Map(); S.map.forEach(r => { if (r.name) m.set(r.kaspi, r.name); }); return m; }
function costIndex() { const m = new Map(); S.cost.forEach(r => m.set(String(r.name).trim().toLowerCase(), num(r.cost))); return m; }
function costOf(ci, name) { return name ? ci.get(String(name).trim().toLowerCase()) : undefined; }

function kaspiCalc(periodKey, seg, store = 'all') {
  const mi = mapIndex(), ci = costIndex();
  const out = { rev: 0, comm: 0, log: 0, cogs: 0, tax: 0, qty: 0, orders: 0, cancel: 0, ret: 0, noCost: 0, rows: [] };
  S.kaspi.forEach(r => {
    if (!inP(r.date, periodKey)) return;
    if (store !== 'all' && (r.store || '') !== store) return;
    const fn = isFnix(r.kaspi);
    if (seg === 'fnix' && !fn) return;
    if (seg === 'other' && fn) return;
    if (r.status === 'Отменен') { out.cancel++; return; }
    if (r.status === 'Возврат') { out.ret++; return; }
    if (r.status !== 'Выдан') return;
    const name = mi.get(r.kaspi);
    const unit = costOf(ci, name);
    const x = { ...r, fnix: fn, name, unit, comm: r.sum * COMM, tax: r.sum * TAX, cogs: (unit || 0) * r.qty };
    x.profit = r.sum - x.comm - r.logistics - x.cogs - x.tax;
    if (unit === undefined) out.noCost += r.qty;
    out.rev += r.sum; out.comm += x.comm; out.log += r.logistics; out.cogs += x.cogs; out.tax += x.tax; out.qty += r.qty; out.orders++;
    out.rows.push(x);
  });
  out.profit = out.rev - out.comm - out.log - out.cogs - out.tax;
  return out;
}
function optCalc(periodKey) {
  const ci = costIndex();
  const rows = S.opt.filter(r => inP(r.date, periodKey)).map(r => { const unit = costOf(ci, r.model); return { ...r, unit, cogs: (unit || 0) * r.qty, tax: r.sum * TAX, profit: r.sum - (unit || 0) * r.qty - r.sum * TAX }; });
  return { rows, rev: sum(rows, 'sum'), cogs: sum(rows, 'cogs'), tax: sum(rows, 'tax'), qty: sum(rows, 'qty'), profit: sum(rows, 'profit'), noCost: rows.filter(r => r.unit === undefined).length };
}
const sum = (a, k) => a.reduce((s, r) => s + num(typeof k === 'function' ? k(r) : r[k]), 0);
const kpi = (l, v, s = '', cls = '') => `<div class="kpi ${cls}"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
const sign = n => `<span class="${n < 0 ? 'neg' : 'pos'}">${fmt(n)}</span>`;

/* ================= Графики ================= */
const charts = {};
function chart(id, cfg) {
  if (typeof Chart === 'undefined') return;
  if (charts[id]) charts[id].destroy();
  Chart.defaults.color = '#9fb3c4'; Chart.defaults.font.family = 'Manrope';
  Chart.defaults.borderColor = 'rgba(255,255,255,.06)';
  charts[id] = new Chart(document.getElementById(id), cfg);
}
const chartOpts = { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
  plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10 } }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${fmt(c.raw)}` } } },
  scales: { y: { ticks: { callback: v => (v / 1000).toLocaleString('ru-RU') + 'k' } }, x: { grid: { display: false } } } };

/* ================= Kaspi ================= */
let lastHints = {};
$('#kaspiFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    const h = aoa[0].map(x => String(x).trim());
    const col = n => h.indexOf(n);
    const c = { order: col('№ заказа'), date: col('Дата поступления заказа'), kaspi: col('Название товара в Kaspi Магазине'),
      seller: col('Название в системе продавца'), sku: col('Артикул'), sum: col('Сумма'), cat: col('Категория'), city: col('Адрес самовывоза/доставки'),
      status: col('Статус'), qty: col('Количество'), log: col('Стоимость доставки для продавца'), wh: col('Склад передачи КД') };
    if (c.log < 0) c.log = 23; // столбец X
    if (c.order < 0 || c.kaspi < 0 || c.sum < 0) throw new Error('Не похоже на архив заказов Kaspi');
    const store = pickStore(aoa.slice(1), c.wh, f.name);
    if (!store) return;
    const rows = [];
    let skipped = 0;
    // только ёлки: по категории Kaspi, а если её нет — по названию товара
    const treeRe = /(^|[^а-яё])[её]л(к|оч)/i;
    const isTreeRow = r => c.cat >= 0 && String(r[c.cat]).trim()
      ? String(r[c.cat]).trim().toLowerCase().replace(/ё/g, 'е') === String(CFG.TREE_CATEGORY || 'Новогодние елки').toLowerCase().replace(/ё/g, 'е')
      : treeRe.test(String(r[c.kaspi]));
    aoa.slice(1).forEach(r => {
      if (!r[c.order]) return;
      if (!isTreeRow(r)) { skipped++; return; }
      const d = String(r[c.date]).trim(); const m = d.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
      const kaspi = String(r[c.kaspi]).trim();
      if (c.seller >= 0 && r[c.seller]) lastHints[kaspi] = String(r[c.seller]).trim();
      rows.push({ id: String(r[c.order]) + '_' + String(r[c.sku] || ''), order: String(r[c.order]), date: m ? `${m[3]}-${m[2]}-${m[1]}` : d.slice(0, 10),
        kaspi, sku: String(r[c.sku] || ''), sum: num(r[c.sum]), qty: num(r[c.qty]) || 1, status: String(r[c.status]).trim(),
        logistics: num(r[c.log]), city: String(r[c.city] || '').replace(/^г\.\s*/, ''), store: store.id });
    });
    if (!rows.length) throw new Error('В файле нет заказов категории «' + CFG.TREE_CATEGORY + '»');
    put('kaspi', rows);
    toast(`${store.name}: загружено заказов ёлок ${rows.length}` + (skipped ? ` · других товаров убрано ${skipped}` : ''));
  } catch (err) { toast('Ошибка: ' + err.message); }
});

// Магазин определяется по ID продавца в столбце «Склад передачи КД» (например 30383279_PP2)
function pickStore(rows, whCol, fileName) {
  let mid = '';
  if (whCol >= 0) {
    const cnt = {};
    rows.forEach(r => { const m = String(r[whCol] || '').match(/^(\d{5,})_/); if (m) cnt[m[1]] = (cnt[m[1]] || 0) + 1; });
    mid = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || '';
  }
  let st = mid && S.stores.find(x => String(x.mid) === mid);
  if (st) return st;
  const known = S.stores.map(x => x.name).join(', ');
  const name = (prompt(`Новый Kaspi магазин${mid ? ' (ID ' + mid + ')' : ''}.\nКак его назвать?` + (known ? `\n\nУже есть: ${known}\nЕсли это один из них — впишите точно так же.` : ''), '') || '').trim();
  if (!name) { toast('Загрузка отменена: не указан магазин'); return null; }
  st = S.stores.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (st) { if (mid && !st.mid) put('stores', [{ ...st, mid }], true); return st; }
  st = { id: 's_' + (mid || hash(name)), mid, name };
  put('stores', [st], true);
  return st;
}
const storeName = id => (S.stores.find(x => x.id === id) || {}).name || 'Магазин не указан';
function fillStoreSelect(sel) {
  const v = sel.value || 'all';
  const ids = [...new Set(S.kaspi.map(r => r.store || ''))];
  const opts = [['all', 'Все магазины'], ...S.stores.filter(x => ids.includes(x.id)).map(x => [x.id, x.name])];
  if (ids.includes('')) opts.push(['', 'Магазин не указан']);
  sel.innerHTML = opts.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
  sel.value = opts.some(o => o[0] === v) ? v : 'all';
  sel.classList.toggle('hidden', opts.length <= 2 && !ids.includes(''));
  return sel.value;
}
$('#kaspiStore').addEventListener('change', render);
$('#pnlStore').addEventListener('change', render);
$('#kaspiStores').addEventListener('click', e => {
  const b = e.target.closest('[data-rename]'); if (!b) return;
  const st = S.stores.find(x => x.id === b.dataset.rename); if (!st) return;
  const name = (prompt('Новое название магазина', st.name) || '').trim();
  if (name && name !== st.name) put('stores', [{ ...st, name }]);
});

function unmappedNames() {
  const mi = mapIndex();
  return [...new Set(S.kaspi.map(r => r.kaspi))].filter(n => !mi.has(n));
}
$('#tplBtn').addEventListener('click', downloadTemplate);
function downloadTemplate() {
  const mi = mapIndex();
  const names = [...new Set(S.kaspi.map(r => r.kaspi))].sort((a, b) => (mi.has(a) - mi.has(b)) || a.localeCompare(b, 'ru'));
  if (!names.length) return toast('Сначала загрузите архив Kaspi');
  const aoa = [['Название в Kaspi', 'Тип карточки', 'Подсказка: название в системе продавца', 'Наше наименование (заполнить)']];
  names.forEach(n => aoa.push([n, isFnix(n) ? 'FNIX (закрытая)' : 'Общая', lastHints[n] || '', mi.get(n) || '']));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 60 }, { wch: 16 }, { wch: 50 }, { wch: 40 }];
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Сопоставление');
  XLSX.writeFile(wb, 'Шаблон сопоставления Kaspi.xlsx');
}
$('#tplFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    const h = aoa[0].map(x => String(x).trim());
    const ck = h.indexOf('Название в Kaspi'), cn = h.findIndex(x => x.startsWith('Наше наименование'));
    if (ck < 0 || cn < 0) throw new Error('Нужны столбцы «Название в Kaspi» и «Наше наименование»');
    const rows = aoa.slice(1).filter(r => String(r[ck]).trim() && String(r[cn]).trim()).map(r => {
      const k = String(r[ck]).trim();
      return { id: 'm_' + hash(k), kaspi: k, name: String(r[cn]).trim(), type: isFnix(k) ? 'FNIX' : 'Общая' };
    });
    if (!rows.length) throw new Error('Не заполнено ни одного наименования');
    put('map', rows);
    toast(`Сопоставлено карточек: ${rows.length}`);
  } catch (err) { toast('Ошибка: ' + err.message); }
});
$('#kaspiClear').addEventListener('click', () => {
  const st = $('#kaspiStore').value;
  const rows = st === 'all' ? S.kaspi : S.kaspi.filter(r => (r.store || '') === st);
  if (!rows.length) return;
  const what = st === 'all' ? 'весь архив Kaspi всех магазинов' : `архив магазина «${storeName(st)}»`;
  if (!confirm(`Удалить ${what} (${rows.length} строк)? ДДС, себестоимость и сопоставления останутся.`)) return;
  del('kaspi', rows.map(r => r.id)); toast('Архив очищен');
});
$('#mapAlert').addEventListener('click', e => { if (e.target.closest('[data-tpl]')) downloadTemplate(); });

function renderKaspi() {
  const seg = segVal($('#kaspiSeg'));
  const st = fillStoreSelect($('#kaspiStore'));
  const k = kaspiCalc('kaspi', seg, st);
  const um = unmappedNames();
  const al = $('#mapAlert');
  if (um.length) { al.classList.remove('hidden'); al.innerHTML = `<span>⚠️ ${um.length} карточек Kaspi без нашего наименования — их себестоимость не посчитается.</span><button class="btn gold sm" data-tpl>Скачать шаблон</button>`; }
  else al.classList.add('hidden');

  $('#kaspiKpis').innerHTML =
    kpi('Выручка', fmt(k.rev), `${fmtN(k.qty)} шт · ${fmtN(k.orders)} заказов`) +
    kpi('Kaspi 12%', fmt(k.comm)) +
    kpi('Логистика', fmt(k.log)) +
    kpi('Себестоимость', fmt(k.cogs), k.noCost ? `<span class="neg">без себестоимости: ${fmtN(k.noCost)} шт</span>` : '') +
    kpi(TAXL, fmt(k.tax), 'упрощёнка, с выручки') +
    kpi('Прибыль', sign(k.profit), 'маржа ' + pct(k.profit, k.rev), 'hl') +
    kpi('Отмены / возвраты', `${fmtN(k.cancel)} / ${fmtN(k.ret)}`);

  // по дням
  const days = {};
  k.rows.forEach(r => { const d = days[r.date] ||= { rev: 0, profit: 0 }; d.rev += r.sum; d.profit += r.profit; });
  const dk = Object.keys(days).sort();
  chart('kaspiChart', { type: 'bar', data: { labels: dk.map(d => d.slice(8, 10) + '.' + d.slice(5, 7)), datasets: [
    { label: 'Выручка', data: dk.map(d => days[d].rev), backgroundColor: 'rgba(232,194,107,.55)', borderRadius: 4, order: 2 },
    { label: 'Прибыль', data: dk.map(d => days[d].profit), type: 'line', borderColor: '#4cc28a', backgroundColor: '#4cc28a', pointRadius: 0, tension: .3, order: 1 }] }, options: chartOpts });

  const f = kaspiCalc('kaspi', 'fnix', st), o = kaspiCalc('kaspi', 'other', st);
  $('#kaspiSplit').innerHTML = `<div class="split">
    <div></div><div class="h n"><span class="tag fnix">FNIX</span></div><div class="h n"><span class="tag">Общие</span></div>
    <div class="h">Выручка</div><div class="n">${fmt(f.rev)}</div><div class="n">${fmt(o.rev)}</div>
    <div class="h">Продано, шт</div><div class="n">${fmtN(f.qty)}</div><div class="n">${fmtN(o.qty)}</div>
    <div class="h">Kaspi + логистика</div><div class="n">${fmt(f.comm + f.log)}</div><div class="n">${fmt(o.comm + o.log)}</div>
    <div class="h">Себестоимость</div><div class="n">${fmt(f.cogs)}</div><div class="n">${fmt(o.cogs)}</div>
    <div class="h">${TAXL}</div><div class="n">${fmt(f.tax)}</div><div class="n">${fmt(o.tax)}</div>
    <div class="h">Прибыль</div><div class="n">${sign(f.profit)}</div><div class="n">${sign(o.profit)}</div>
    <div class="h">Маржа</div><div class="n">${pct(f.profit, f.rev)}</div><div class="n">${pct(o.profit, o.rev)}</div>
    <div class="h">Доля выручки</div><div class="n">${pct(f.rev, f.rev + o.rev)}</div><div class="n">${pct(o.rev, f.rev + o.rev)}</div></div>`;

  // по магазинам
  const sids = [...new Set(S.kaspi.map(r => r.store || ''))];
  const card = $('#kaspiStoresCard');
  card.classList.toggle('hidden', sids.length < 2);
  const per = sids.map(id => ({ id, ...kaspiCalc('kaspi', seg, id) })).sort((a, b) => b.rev - a.rev);
  const tr = per.reduce((s, x) => s + x.rev, 0);
  $('#kaspiStores').innerHTML = `<thead><tr><th>Магазин</th><th class="n">Шт</th><th class="n">Выручка</th><th class="n">Доля</th><th class="n">Kaspi + логистика</th><th class="n">Себестоимость</th><th class="n">${TAXL}</th><th class="n">Прибыль</th><th class="n">Маржа</th><th></th></tr></thead><tbody>` +
    per.map(x => `<tr><td>${esc(storeName(x.id))}</td><td class="n">${fmtN(x.qty)}</td><td class="n">${fmt(x.rev)}</td><td class="n">${pct(x.rev, tr)}</td>
      <td class="n">${fmt(x.comm + x.log)}</td><td class="n">${fmt(x.cogs)}</td><td class="n">${fmt(x.tax)}</td><td class="n">${sign(x.profit)}</td><td class="n">${pct(x.profit, x.rev)}</td>
      <td class="n">${x.id ? `<button class="icon-btn" data-rename="${esc(x.id)}" title="Переименовать">✎</button>` : ''}</td></tr>`).join('') + '</tbody>';

  // по товарам
  const g = {};
  k.rows.forEach(r => {
    const key = r.name || r.kaspi;
    const x = g[key] ||= { name: key, mapped: !!r.name, fnix: r.fnix, unit: r.unit, qty: 0, rev: 0, comm: 0, log: 0, cogs: 0, tax: 0, profit: 0 };
    x.qty += r.qty; x.rev += r.sum; x.comm += r.comm; x.log += r.logistics; x.cogs += r.cogs; x.tax += r.tax; x.profit += r.profit;
  });
  const list = Object.values(g).sort((a, b) => b.rev - a.rev);
  $('#kaspiTable').innerHTML = list.length ? `<thead><tr><th>Наименование</th><th>Тип</th><th class="n">Шт</th><th class="n">Выручка</th><th class="n">Kaspi 12%</th><th class="n">Логистика</th><th class="n">Себест. ед.</th><th class="n">Себестоимость</th><th class="n">${TAXL}</th><th class="n">Прибыль</th><th class="n">Маржа</th></tr></thead><tbody>` +
    list.map(x => `<tr><td>${esc(x.name)} ${x.mapped ? '' : '<span class="tag warn">нет сопоставления</span>'}</td>
      <td><span class="tag ${x.fnix ? 'fnix' : ''}">${x.fnix ? 'FNIX' : 'Общая'}</span></td>
      <td class="n">${fmtN(x.qty)}</td><td class="n">${fmt(x.rev)}</td><td class="n">${fmt(x.comm)}</td><td class="n">${fmt(x.log)}</td>
      <td class="n">${x.unit === undefined ? '<span class="tag warn">нет</span>' : fmt(x.unit)}</td><td class="n">${fmt(x.cogs)}</td><td class="n">${fmt(x.tax)}</td>
      <td class="n">${sign(x.profit)}</td><td class="n">${pct(x.profit, x.rev)}</td></tr>`).join('') + '</tbody>'
    : `<tr><td class="empty">Загрузите архив заказов Kaspi (.xlsx)</td></tr>`;
}

/* ================= Себестоимость ================= */
function costNames() {
  const ci = new Map(S.cost.map(r => [String(r.name).trim().toLowerCase(), r]));
  const names = new Map();
  S.cost.forEach(r => names.set(String(r.name).trim().toLowerCase(), { name: r.name, row: r }));
  S.map.forEach(r => { if (r.name) { const k = r.name.trim().toLowerCase(); if (!names.has(k)) names.set(k, { name: r.name, row: ci.get(k) }); } });
  S.opt.forEach(r => { if (r.model) { const k = r.model.trim().toLowerCase(); if (!names.has(k)) names.set(k, { name: r.model, row: ci.get(k) }); } });
  return [...names.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
}
function renderCost() {
  const mi = mapIndex();
  const usage = {};
  S.kaspi.forEach(r => { if (r.status === 'Выдан') { const n = (mi.get(r.kaspi) || '').toLowerCase(); if (n) usage[n] = (usage[n] || 0) + r.qty; } });
  const list = costNames();
  $('#costTable').innerHTML = list.length ? `<thead><tr><th>Наименование</th><th class="n">Себестоимость, ₸</th><th class="n">Продано на Kaspi, шт</th><th></th></tr></thead><tbody>` +
    list.map(x => `<tr><td>${esc(x.name)} ${x.row ? '' : '<span class="tag warn">не указана</span>'}</td>
      <td class="n"><input class="cost-input" ${RO() ? 'disabled' : ''} type="number" step="any" data-name="${esc(x.name)}" value="${x.row ? x.row.cost : ''}" placeholder="0"></td>
      <td class="n">${fmtN(usage[String(x.name).trim().toLowerCase()] || 0)}</td>
      <td class="n">${x.row ? `<button class="icon-btn owner-only" title="Удалить цену" data-del-cost="${esc(x.row.id)}">🗑</button>` : ''}</td></tr>`).join('') + '</tbody>'
    : `<tr><td class="empty">Наименования появятся после сопоставления карточек Kaspi или добавьте вручную</td></tr>`;
}
$('#costTable').addEventListener('change', e => {
  const i = e.target.closest('.cost-input'); if (!i || i.value === '') return;
  const name = i.dataset.name, k = name.trim().toLowerCase();
  const ex = S.cost.find(r => String(r.name).trim().toLowerCase() === k);
  put('cost', [{ id: ex ? ex.id : 'c_' + hash(k), name, cost: num(i.value), updated: nowIso() }], true);
  i.closest('tr').querySelector('.tag.warn')?.remove();
  toast('Себестоимость сохранена');
});
$('#costTable').addEventListener('click', e => {
  const b = e.target.closest('[data-del-cost]'); if (!b) return;
  if (confirm('Удалить себестоимость этого товара?')) del('cost', [b.dataset.delCost]);
});
$('#costAdd').addEventListener('submit', e => {
  e.preventDefault(); const f = e.target; const name = f.name.value.trim(); if (!name) return;
  const k = name.toLowerCase(); const ex = S.cost.find(r => String(r.name).trim().toLowerCase() === k);
  put('cost', [{ id: ex ? ex.id : 'c_' + hash(k), name, cost: num(f.cost.value), updated: nowIso() }]);
  f.reset(); toast('Добавлено');
});

/* ================= ДДС ================= */
const ddsForm = $('#ddsForm');
function ddsReset() {
  ddsForm.reset(); delete ddsForm.dataset.id; ddsForm.date.value = today();
  $('#ddsFormTitle').textContent = 'Новый расход'; $('#ddsCancel').classList.add('hidden');
}
ddsReset();
$('#ddsCancel').addEventListener('click', ddsReset);
ddsForm.addEventListener('submit', e => {
  e.preventDefault();
  const id = ddsForm.dataset.id;
  const prev = id ? S.dds.find(r => r.id === id) : null;
  const row = { id: id || uid(), date: ddsForm.date.value, channel: segVal($('[data-name=channel]', ddsForm)), kind: segVal($('[data-name=kind]', ddsForm)),
    item: ddsForm.item.value.trim(), counterparty: ddsForm.counterparty.value.trim(), payment: ddsForm.payment.value.trim(),
    amount: num(ddsForm.amount.value), purpose: ddsForm.purpose.value.trim(), trees: ddsForm.trees.checked ? 'да' : '', created: prev ? prev.created : nowIso(), updated: nowIso(), deleted: prev ? prev.deleted : '' };
  put('dds', [row]); toast(id ? 'Расход изменён' : 'Расход сохранён');
  const keep = { channel: row.channel, kind: row.kind, date: row.date };
  ddsReset(); ddsForm.date.value = keep.date;
  setSeg($('[data-name=channel]', ddsForm), keep.channel); setSeg($('[data-name=kind]', ddsForm), keep.kind);
  ddsForm.item.focus();
});
// автозаполнение: по знакомой статье подставляем вид, контрагента и способ оплаты
ddsForm.item.addEventListener('change', () => {
  if (ddsForm.dataset.id) return;
  const v = ddsForm.item.value.trim().toLowerCase();
  const last = [...S.dds].reverse().find(r => !r.deleted && String(r.item).toLowerCase() === v);
  if (!last) return;
  setSeg($('[data-name=kind]', ddsForm), last.kind);
  if (!ddsForm.counterparty.value) ddsForm.counterparty.value = last.counterparty || '';
  if (!ddsForm.payment.value) ddsForm.payment.value = last.payment || '';
});

/* ================= ДДС: голосовой ввод ================= */
const NUMW = { 'ноль':0,'один':1,'одна':1,'два':2,'две':2,'три':3,'четыре':4,'пять':5,'шесть':6,'семь':7,'восемь':8,'девять':9,'десять':10,'одиннадцать':11,'двенадцать':12,'тринадцать':13,'четырнадцать':14,'пятнадцать':15,'шестнадцать':16,'семнадцать':17,'восемнадцать':18,'девятнадцать':19,'двадцать':20,'тридцать':30,'сорок':40,'пятьдесят':50,'шестьдесят':60,'семьдесят':70,'восемьдесят':80,'девяносто':90,'сто':100,'двести':200,'триста':300,'четыреста':400,'пятьсот':500,'шестьсот':600,'семьсот':700,'восемьсот':800,'девятьсот':900,'полтора':1.5,'полторы':1.5 };
function parseAmount(t) {
  // «1,5 млн», «50 тысяч», «50 000», «пятьдесят тысяч», «200к»
  let s = t.toLowerCase().replace(/(\d)\s+(?=\d{3}\b)/g, '$1');
  let m = s.match(/(\d+(?:[.,]\d+)?)\s*(млн|миллион[а-я]*|тыс[а-я]*|тыщ[а-я]*|к(?![а-яё]))?/);
  if (m) { let v = parseFloat(m[1].replace(',', '.')); const u = m[2] || ''; if (/^млн|^миллион/.test(u)) v *= 1e6; else if (u) v *= 1e3; return Math.round(v); }
  let total = 0, cur = 0, hit = false;
  for (const w of s.split(/[\s,]+/)) {
    if (w in NUMW) { cur += NUMW[w]; hit = true; }
    else if (/^тысяч|^тыщ|^тысяча|^тысячи/.test(w)) { total += (cur || 1) * 1000; cur = 0; hit = true; }
    else if (/^миллион|^млн/.test(w)) { total += (cur || 1) * 1e6; cur = 0; hit = true; }
  }
  return hit ? Math.round(total + cur) : null;
}
const MONTHS = ['январ','феврал','март','апрел','ма[йя]','июн','июл','август','сентябр','октябр','ноябр','декабр'];
function parseDate(t) {
  const d = new Date(); const iso = x => new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  if (/позавчера/.test(t)) { d.setDate(d.getDate() - 2); return iso(d); }
  if (/вчера/.test(t)) { d.setDate(d.getDate() - 1); return iso(d); }
  if (/сегодня/.test(t)) return iso(d);
  let m = t.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\b/);
  if (m) { const y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : d.getFullYear(); return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  for (let i = 0; i < 12; i++) { m = t.match(new RegExp('(\\d{1,2})\\s+' + MONTHS[i])); if (m) return `${d.getFullYear()}-${String(i + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return null;
}
const lc = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
function findKnown(t, list) {
  const tt = lc(t); let best = null;
  list.forEach(v => { const x = lc(v).trim(); if (x.length >= 3 && tt.includes(x) && (!best || x.length > lc(best).length)) best = v; });
  if (best) return best;
  // по корню слова: «гылымхану» → «Гылымхан»
  list.forEach(v => { const x = lc(v).trim(); if (x.length >= 5 && !best && tt.split(/[^а-яa-z0-9]+/).some(w => w.length >= 5 && (w.startsWith(x.slice(0, -1)) || x.startsWith(w.slice(0, -1))))) best = v; });
  return best;
}
function parseDdsLocal(text, known) {
  const t = lc(text), f = {};
  f.amount = parseAmount(t); f.date = parseDate(t);
  // явные метки: «статья …», «контрагент …», «назначение …», «оплата …»
  const labels = { item: 'статья', counterparty: 'контрагент', purpose: 'назначение', payment: 'оплата|способ оплаты' };
  const all = 'статья|контрагент|назначение|способ оплаты|оплата|сумма|канал|дата';
  for (const [k, l] of Object.entries(labels)) {
    const m = text.match(new RegExp('(?:' + l + ')\\s*[:\\-]?\\s*(.+?)(?=\\s*(?:,|\\.|;|(?<![а-яёa-z])(?:' + all + ')(?![а-яёa-z])|$))', 'i'));
    if (m && m[1].trim()) f[k] = m[1].trim();
  }
  if (/наличн|налом|кеш|cash/.test(t)) f.payment = f.payment || 'Наличные';
  else if (/каспи\s*голд|kaspi\s*gold|через\s*каспи|каспи\s*банк|kaspi\s*bank|каспи\s*перевод|переводом/.test(t)) f.payment = f.payment || 'Kaspi Bank';
  else if (/халык|halyk/.test(t)) f.payment = f.payment || 'Halyk Bank';
  const tNoPay = t.replace(/каспи\s*(голд|банк|переводом)|kaspi\s*(gold|bank)|через\s*каспи/g, '');
  if (/(?<![а-яёa-z])опт/.test(t)) f.channel = 'Опт'; else if (/(?<![а-яёa-z])вб(?![а-яёa-z])|wildberries|вайлдберр|валдбер|(?<![а-яёa-z])wb(?![а-яёa-z])/.test(t)) f.channel = 'WB';
  else if (/каспи|kaspi/.test(tNoPay)) f.channel = 'Kaspi'; else if (/общ/.test(t)) f.channel = 'Общее';
  if (/постоянн/.test(t)) f.kind = 'Постоянный'; else if (/переменн/.test(t)) f.kind = 'Переменный';
  if (/[её]л(ок|к|очн)/.test(t)) f.trees = true;
  f.item = f.item || findKnown(text, known.items);
  f.counterparty = f.counterparty || findKnown(text, known.counterparties);
  f.payment = findKnown(f.payment || text, known.payments) || f.payment;
  if (!f.purpose) { const m = text.match(/(?<![а-яёa-z])за\s+(.+?)(?=,|\.|;|$)/i); if (m) f.purpose = m[1].trim(); }
  if (!f.item && f.purpose) f.item = findKnown(f.purpose, known.items) || f.purpose;
  return f;
}
function ddsKnown() {
  const live = S.dds.filter(r => !r.deleted), u = k => [...new Set(live.map(r => String(r[k] || '').trim()).filter(Boolean))];
  return { items: u('item'), counterparties: u('counterparty'), payments: [...new Set([...u('payment'), 'Наличные', 'Kaspi Bank', 'Halyk Bank'])], purposes: u('purpose') };
}
async function voiceFill(text) {
  text = String(text || '').trim(); if (!text) return;
  const st = $('#voiceStatus'); st.classList.remove('hidden'); st.textContent = 'Разбираю…';
  const known = ddsKnown();
  let f = null, how = 'сайт';
  try {
    const r = await fetch('/api/parse-dds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, today: today(), known }) });
    const j = await r.json(); if (j.ok && j.fields) { f = j.fields; how = 'ИИ'; }
  } catch { }
  const loc = parseDdsLocal(text, known);
  if (!f) f = loc; else Object.keys(loc).forEach(k => { if ((f[k] === null || f[k] === undefined || f[k] === '') && loc[k] != null) f[k] = loc[k]; });
  const set = (name, v) => { if (v === null || v === undefined || v === '') return; const el = ddsForm[name]; el.value = v; el.classList.add('filled'); setTimeout(() => el.classList.remove('filled'), 2500); };
  set('date', f.date); set('item', f.item); set('counterparty', f.counterparty); set('payment', f.payment); set('purpose', f.purpose);
  if (f.amount) set('amount', Math.round(num(f.amount)));
  if (['Kaspi', 'WB', 'Опт', 'Общее'].includes(f.channel)) setSeg($('[data-name=channel]', ddsForm), f.channel);
  if (['Постоянный', 'Переменный'].includes(f.kind)) setSeg($('[data-name=kind]', ddsForm), f.kind);
  if (f.trees === true) ddsForm.trees.checked = true;
  const miss = [!f.amount && 'сумма', !f.item && 'статья'].filter(Boolean);
  st.textContent = `«${text}» → разобрал (${how}). ` + (miss.length ? `Не понял: ${miss.join(', ')} — допишите. ` : '') + 'Проверьте поля и нажмите «Сохранить».';
}
$('#voiceParse').addEventListener('click', () => voiceFill($('#voiceText').value));
$('#voiceText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); voiceFill($('#voiceText').value); } });
function attachVoice(btn, input, status, onText) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { btn.addEventListener('click', () => { toast('Браузер не поддерживает голос — нажмите на поле и используйте микрофон клавиатуры'); input.focus(); }); return; }
  let rec = null, finalText = '';
  const label = () => btn.querySelector('.rb-label');
  btn.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'ru-RU'; rec.interimResults = true; rec.continuous = true; finalText = '';
    rec.onresult = e => { let interim = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript; } input.value = (finalText + interim).trim(); };
    rec.onerror = e => { toast(e.error === 'not-allowed' ? 'Разрешите доступ к микрофону для сайта' : 'Ошибка микрофона: ' + e.error); };
    rec.onend = () => { btn.classList.remove('rec'); if (label()) label().textContent = 'Помощник'; rec = null; if (input.value.trim()) onText(input.value); };
    try { rec.start(); btn.classList.add('rec'); if (label()) label().textContent = 'Слушаю… нажмите, чтобы закончить'; status.classList.remove('hidden'); status.textContent = 'Говорите… Нажмите на робота, когда закончите.'; }
    catch { rec = null; toast('Не удалось включить микрофон'); }
  });
}
attachVoice($('#voiceBtn'), $('#voiceText'), $('#voiceStatus'), voiceFill);

function fillDatalists() {
  const freq = (rows, k, extra = []) => {
    const c = {}; extra.forEach(x => c[x] = 0);
    rows.forEach(r => { const v = String(r[k] || '').trim(); if (v) c[v] = (c[v] || 0) + 1; });
    return Object.keys(c).sort((a, b) => c[b] - c[a]);
  };
  const live = S.dds.filter(r => !r.deleted);
  const set = (id, list) => { $('#' + id).innerHTML = list.map(v => `<option value="${esc(v)}">`).join(''); };
  set('dl-item', freq(live, 'item')); set('dl-counterparty', freq(live, 'counterparty'));
  set('dl-payment', freq(live, 'payment', ['Kaspi Bank', 'Halyk Bank', 'Наличные']));
  set('dl-purpose', freq(live, 'purpose'));
  set('dl-buyer', freq(S.opt, 'buyer'));
  set('dl-model', costNames().map(x => x.name));
  set('dl-city', freq(S.leads, 'city')); set('dl-source', freq(S.leads, 'source'));
}
$('#ddsSearch').addEventListener('input', () => renderDds());
$('#ddsTable').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const r = S.dds.find(x => x.id === b.dataset.id); if (!r) return;
  if (b.dataset.act === 'edit') {
    ddsForm.dataset.id = r.id; ddsForm.date.value = r.date; setSeg($('[data-name=channel]', ddsForm), r.channel); setSeg($('[data-name=kind]', ddsForm), r.kind);
    ddsForm.item.value = r.item; ddsForm.counterparty.value = r.counterparty; ddsForm.payment.value = r.payment; ddsForm.amount.value = r.amount; ddsForm.purpose.value = r.purpose; ddsForm.trees.checked = isTree(r);
    $('#ddsFormTitle').textContent = 'Правка расхода'; $('#ddsCancel').classList.remove('hidden'); ddsForm.scrollIntoView({ behavior: 'smooth' });
  } else if (b.dataset.act === 'del') {
    if (confirm(`Удалить расход «${r.item}» на ${fmt(r.amount)}? Он останется в «Удалённых» и в Google Таблице.`)) { del('dds', [r.id]); toast('Перемещено в удалённые'); }
  } else if (b.dataset.act === 'restore') {
    put('dds', [{ ...r, deleted: '' }]); toast('Восстановлено');
  }
});
function ddsInPeriod(k) { return S.dds.filter(r => !r.deleted && inP(r.date, k)); }
function renderDds() {
  const ch = segVal($('#ddsChan')), q = $('#ddsSearch').value.trim().toLowerCase();
  const trash = ch === 'trash';
  let rows = S.dds.filter(r => (trash ? !!r.deleted : !r.deleted) && inP(r.date, 'dds'));
  if (!trash && ch !== 'all') rows = rows.filter(r => r.channel === ch);
  if (q) rows = rows.filter(r => [r.item, r.counterparty, r.payment, r.purpose, r.channel].join(' ').toLowerCase().includes(q));
  rows.sort((a, b) => b.date.localeCompare(a.date) || String(b.created).localeCompare(String(a.created)));
  const base = ddsInPeriod('dds');
  const byCh = c => sum(base.filter(r => r.channel === c), 'amount');
  $('#ddsKpis').innerHTML = kpi('Всего расходов', fmt(sum(base, 'amount')), `${base.length} записей`, 'hl') +
    CHANNELS.map(c => kpi(c, fmt(byCh(c)))).join('') +
    kpi('Постоянные', fmt(sum(base.filter(r => r.kind === 'Постоянный'), 'amount'))) +
    kpi('Переменные', fmt(sum(base.filter(r => r.kind !== 'Постоянный'), 'amount'))) +
    kpi('🎄 Связано с ёлками', fmt(sum(base.filter(isTree), 'amount')));
  $('#ddsTable').innerHTML = rows.length ? `<thead><tr><th>Дата</th><th>Канал</th><th>Вид</th><th>Статья</th><th>Контрагент</th><th>Оплата</th><th>Назначение</th><th class="n">Сумма</th><th></th></tr></thead><tbody>` +
    rows.map(r => `<tr class="${trash ? 'del' : ''}"><td>${ruDate(r.date)}</td><td><span class="tag">${esc(r.channel)}</span></td><td>${esc(r.kind)}</td>
      <td>${esc(r.item)}${isTree(r) ? '<span class="tag tree" title="Связано с ёлками">🎄</span>' : ''}</td><td>${esc(r.counterparty)}</td><td>${esc(r.payment)}</td><td>${esc(r.purpose)}</td><td class="n">${fmt(r.amount)}</td>
      <td class="n" style="text-decoration:none;opacity:1">${trash ? `<button class="icon-btn owner-only" data-act="restore" data-id="${esc(r.id)}" title="Восстановить">↺</button>`
        : `<button class="icon-btn owner-only" data-act="edit" data-id="${esc(r.id)}" title="Изменить">✎</button><button class="icon-btn owner-only" data-act="del" data-id="${esc(r.id)}" title="Удалить">🗑</button>`}</td></tr>`).join('') +
    `<tr><td colspan="7"><b>Итого</b></td><td class="n"><b>${fmt(sum(rows, 'amount'))}</b></td><td></td></tr></tbody>`
    : `<tr><td class="empty">${trash ? 'Удалённых записей нет' : 'Расходов за период нет'}</td></tr>`;
}

/* ================= ОПиУ ================= */
function pnlFor(periodKey, seg, store = 'all') {
  const k = kaspiCalc(periodKey, seg, store), o = optCalc(periodKey);
  let d = ddsInPeriod(periodKey);
  const tm = segVal($('#pnlTrees'));
  if (tm === 'no') d = d.filter(r => !isTree(r)); else if (tm === 'only') d = d.filter(isTree);
  const exp = (ch, kind) => sum(d.filter(r => r.channel === ch && (kind === 'Постоянный' ? r.kind === 'Постоянный' : r.kind !== 'Постоянный')), 'amount');
  const col = {
    Kaspi: { rev: k.rev, comm: k.comm, log: k.log, cogs: k.cogs },
    'Опт': { rev: o.rev, comm: 0, log: 0, cogs: o.cogs },
    WB: { rev: 0, comm: 0, log: 0, cogs: 0 },
    'Общее': { rev: 0, comm: 0, log: 0, cogs: 0 }
  };
  CHANNELS.forEach(c => { const x = col[c]; x.gross = x.rev - x.comm - x.log - x.cogs; x.vari = exp(c, 'Переменный'); x.fixed = exp(c, 'Постоянный');
    x.ebt = x.gross - x.vari - x.fixed; x.tax = x.rev * TAX; x.net = x.ebt - x.tax; });
  const tot = {}; ['rev', 'comm', 'log', 'cogs', 'gross', 'vari', 'fixed', 'ebt', 'tax', 'net'].forEach(f => tot[f] = CHANNELS.reduce((s, c) => s + col[c][f], 0));
  col['Итого'] = tot;
  return { col, k, o, d };
}
function renderPnl() {
  const seg = segVal($('#pnlSeg'));
  const st = fillStoreSelect($('#pnlStore'));
  const { col, k, d } = pnlFor('pnl', seg, st);
  const t = col['Итого'];
  $('#pnlKpis').innerHTML = kpi('Выручка', fmt(t.rev)) + kpi('Валовая прибыль', sign(t.gross), 'маржа ' + pct(t.gross, t.rev)) +
    kpi('Расходы ДДС', fmt(t.vari + t.fixed)) + kpi(TAXL, fmt(t.tax), 'упрощёнка, с выручки') + kpi('Чистая прибыль', sign(t.net), 'рентабельность ' + pct(t.net, t.rev), 'hl');
  const cols = [...CHANNELS, 'Итого'];
  const line = (label, f, cls = '', neg = false) => `<tr class="${cls}"><td>${label}</td>${cols.map(c => `<td class="n">${cls === 'sum' ? sign(col[c][f]) : (col[c][f] ? (neg ? '−' : '') + fmt(col[c][f]) : '—')}</td>`).join('')}</tr>`;
  const pline = (label, f) => `<tr class="sub"><td>${label}</td>${cols.map(c => `<td class="n">${pct(col[c][f], col[c].rev)}</td>`).join('')}</tr>`;
  $('#pnlTable').innerHTML = `<thead><tr><th>Статья</th>${cols.map(c => `<th class="n">${c}</th>`).join('')}</tr></thead><tbody>` +
    line('Выручка', 'rev') + line('Комиссия Kaspi 12%', 'comm', 'sub', true) + line('Логистика Kaspi', 'log', 'sub', true) + line('Себестоимость', 'cogs', 'sub', true) +
    line('Валовая прибыль', 'gross', 'sum') + pline('Валовая маржа', 'gross') +
    line('Переменные расходы', 'vari', 'sub', true) + line('Постоянные расходы', 'fixed', 'sub', true) +
    line('Прибыль до налога', 'ebt', 'sum') + line(TAXL + ' (упрощёнка, с выручки)', 'tax', 'sub', true) +
    line('Чистая прибыль', 'net', 'sum') + pline('Рентабельность', 'net') + '</tbody>';
  const warn = [];
  if (k.noCost) warn.push(`${fmtN(k.noCost)} шт на Kaspi без себестоимости`);
  // по месяцам
  const months = new Set();
  S.kaspi.forEach(r => inP(r.date, 'pnl') && months.add(r.date.slice(0, 7)));
  S.opt.forEach(r => inP(r.date, 'pnl') && months.add(r.date.slice(0, 7)));
  d.forEach(r => months.add(r.date.slice(0, 7)));
  const ms = [...months].sort();
  const saved = periods.pnl;
  const series = ms.map(m => {
    const [y, mo] = m.split('-').map(Number); const last = new Date(y, mo, 0).getDate();
    let from = m + '-01', to = m + '-' + String(last).padStart(2, '0');
    if (saved.from && saved.from > from) from = saved.from; if (saved.to && saved.to < to) to = saved.to;
    periods._m = { from, to }; const c = pnlFor('_m', seg, st).col['Итого']; return { m, rev: c.rev, net: c.net };
  });
  const mn = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  chart('pnlChart', { type: 'bar', data: { labels: series.map(s => mn[+s.m.slice(5) - 1] + ' ' + s.m.slice(2, 4)), datasets: [
    { label: 'Выручка', data: series.map(s => s.rev), backgroundColor: 'rgba(232,194,107,.55)', borderRadius: 4 },
    { label: 'Чистая прибыль', data: series.map(s => s.net), backgroundColor: series.map(s => s.net < 0 ? 'rgba(224,90,82,.7)' : 'rgba(76,194,138,.7)'), borderRadius: 4 }] }, options: chartOpts });
  renderPnlItems(d, warn);
}

// Расходы по статьям → по назначению → записи (фильтр по клику)
const pnlDrill = { item: null, purpose: null };
function renderPnlItems(d, warn = []) {
  const key = v => String(v || '').trim() || '—';
  const group = (rows, f) => { const g = {}; rows.forEach(r => { const k = key(r[f]); g[k] = (g[k] || 0) + r.amount; }); return Object.entries(g).sort((a, b) => b[1] - a[1]); };
  const bars = (list, attr) => { const max = list[0]?.[1] || 1, tot = list.reduce((s, x) => s + x[1], 0);
    return list.map(([n, v]) => `<button class="bar-row click" ${attr}="${esc(n)}"><span>${esc(n)}</span><span class="n">${fmt(v)} <small>${pct(v, tot)}</small></span><div class="bar"><i style="width:${v / max * 100}%"></i></div></button>`).join(''); };
  let html = warn.length ? `<p class="hint neg">⚠️ ${warn.join(', ')}</p>` : '';
  const { item, purpose } = pnlDrill;
  const inItem = item ? d.filter(r => key(r.item) === item) : [];
  if (item && !inItem.length) pnlDrill.item = pnlDrill.purpose = null;
  if (!pnlDrill.item) {
    const il = group(d, 'item');
    html += il.length ? bars(il, 'data-item') + '<p class="hint">Нажмите на статью, чтобы увидеть назначения и записи.</p>' : '<div class="empty">Расходов за период нет</div>';
  } else {
    const crumbs = `<div class="crumbs"><button data-crumb="all">Все статьи</button> › ` + (purpose ? `<button data-crumb="item">${esc(item)}</button> › <b>${esc(purpose)}</b>` : `<b>${esc(item)}</b>`) + `</div>`;
    const rows = purpose ? inItem.filter(r => key(r.purpose) === purpose) : inItem;
    html += crumbs + `<div class="drill-total">Итого: <b>${fmt(sum(rows, 'amount'))}</b> · записей: ${rows.length}</div>`;
    if (!purpose) html += bars(group(inItem, 'purpose'), 'data-purpose');
    html += `<div class="drill-list">` + [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50).map(r =>
      `<div><span>${ruDate(r.date)} · ${esc(r.counterparty || '—')}${purpose ? '' : ' · ' + esc(r.purpose || '—')}<small>${esc(r.channel)} · ${esc(r.kind)}${r.payment ? ' · ' + esc(r.payment) : ''}</small></span><b>${fmt(r.amount)}</b></div>`).join('') + `</div>`;
  }
  $('#pnlItems').innerHTML = html;
}
$('#pnlItems').addEventListener('click', e => {
  const b = e.target.closest('[data-item],[data-purpose],[data-crumb]'); if (!b) return;
  if (b.dataset.item !== undefined) { pnlDrill.item = b.dataset.item; pnlDrill.purpose = null; }
  else if (b.dataset.purpose !== undefined) pnlDrill.purpose = b.dataset.purpose;
  else if (b.dataset.crumb === 'all') pnlDrill.item = pnlDrill.purpose = null;
  else pnlDrill.purpose = null;
  render();
});

/* ================= Опт ================= */
const optForm = $('#optForm');
function optReset() { optForm.reset(); delete optForm.dataset.id; delete optForm.dataset.lead; optForm.date.value = today(); $('#optFormTitle').textContent = 'Новая оптовая продажа'; $('#optCancel').classList.add('hidden'); }
optReset();
$('#optCancel').addEventListener('click', optReset);
optForm.addEventListener('submit', e => {
  e.preventDefault(); const id = optForm.dataset.id; const prev = id ? S.opt.find(r => r.id === id) : null;
  const saleId = id || uid(), leadId = optForm.dataset.lead || (prev && prev.lead) || '';
  put('opt', [{ id: saleId, date: optForm.date.value, buyer: optForm.buyer.value.trim(), model: optForm.model.value.trim(), qty: num(optForm.qty.value),
    sum: num(optForm.sum.value), note: optForm.note.value.trim(), lead: leadId, created: prev ? prev.created : nowIso() }]);
  if (leadId && !id) { const l = S.leads.find(x => x.id === leadId); if (l) put('leads', [{ ...l, stage: 'Сделка', sale: saleId, updated: nowIso(), by: whoAmI(),
    log: JSON.stringify([...leadLog(l), { ts: nowIso(), by: whoAmI(), text: `Сделка: ${optForm.model.value.trim()}, ${optForm.qty.value} шт, ${fmt(num(optForm.sum.value))}` }]) }], true); }
  toast(id ? 'Продажа изменена' : 'Продажа сохранена'); optReset();
});
$('#optTable').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return; const r = S.opt.find(x => x.id === b.dataset.id); if (!r) return;
  if (b.dataset.act === 'edit') {
    optForm.dataset.id = r.id; ['date', 'buyer', 'model', 'qty', 'sum', 'note'].forEach(k => optForm[k].value = r[k] ?? '');
    $('#optFormTitle').textContent = 'Правка продажи'; $('#optCancel').classList.remove('hidden'); optForm.scrollIntoView({ behavior: 'smooth' });
  } else if (confirm(`Удалить продажу ${r.buyer} — ${r.model}?`)) del('opt', [r.id]);
});
function renderOpt() {
  const view = segVal($('#optView'));
  $('#crmView').classList.toggle('hidden', view !== 'crm');
  $('#salesView').classList.toggle('hidden', view !== 'sales');
  if (view === 'crm') return renderCrm();
  const o = optCalc('opt');
  $('#optKpis').innerHTML = kpi('Выручка опт', fmt(o.rev), `${fmtN(o.qty)} шт`) + kpi('Себестоимость', fmt(o.cogs), o.noCost ? `<span class="neg">без себестоимости: ${o.noCost}</span>` : '') +
    kpi(TAXL, fmt(o.tax)) + kpi('Прибыль после налога', sign(o.profit), 'маржа ' + pct(o.profit, o.rev), 'hl') + kpi('Покупателей', fmtN(new Set(o.rows.map(r => r.buyer)).size));
  const rows = o.rows.sort((a, b) => b.date.localeCompare(a.date));
  $('#optTable').innerHTML = rows.length ? `<thead><tr><th>Дата</th><th>Покупатель</th><th>Модель</th><th class="n">Шт</th><th class="n">Сумма</th><th class="n">Себестоимость</th><th class="n">Прибыль</th><th>Примечание</th><th></th></tr></thead><tbody>` +
    rows.map(r => `<tr><td>${ruDate(r.date)}</td><td>${esc(r.buyer)}</td><td>${esc(r.model)}</td><td class="n">${fmtN(r.qty)}</td><td class="n">${fmt(r.sum)}</td>
      <td class="n">${r.unit === undefined ? '<span class="tag warn">нет</span>' : fmt(r.cogs)}</td><td class="n">${sign(r.profit)}</td><td>${esc(r.note)}</td>
      <td class="n"><button class="icon-btn" data-act="edit" data-id="${esc(r.id)}">✎</button><button class="icon-btn" data-act="del" data-id="${esc(r.id)}">🗑</button></td></tr>`).join('') + '</tbody>'
    : `<tr><td class="empty">Оптовых продаж за период нет</td></tr>`;
}

/* ================= CRM: лиды ================= */
const STAGES = ['Новый', 'Связались', 'Отправили прайс', 'Сделка', 'Отказ'];
const OPEN = ['Новый', 'Связались', 'Отправили прайс'];
const leadLog = l => { try { const a = Array.isArray(l.log) ? l.log : JSON.parse(l.log || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const phoneDigits = p => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1); if (d.length === 10) d = '7' + d; return d; };
const phoneFmt = p => { const d = phoneDigits(p); return d.length === 11 ? `+${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : (p || ''); };
const waLink = p => 'https://wa.me/' + phoneDigits(p);
const dueTag = l => { if (!l.next || !OPEN.includes(l.stage)) return ''; const t = today();
  return l.next < t ? `<span class="tag due">просрочено ${ruDate(l.next).slice(0, 5)}</span>` : l.next === t ? '<span class="tag today">сегодня</span>' : `<span class="tag">${ruDate(l.next).slice(0, 5)}</span>`; };

$('#optView').addEventListener('click', () => setTimeout(render));
$('#crmSearch').addEventListener('input', () => renderCrm());

const leadForm = $('#leadForm');
leadForm.addEventListener('submit', e => {
  e.preventDefault();
  const d = phoneDigits(leadForm.phone.value);
  if (d.length < 10) return toast('Проверьте номер телефона');
  const dup = S.leads.find(l => phoneDigits(l.phone) === d && OPEN.includes(l.stage || 'Новый'));
  if (dup) { toast('Этот номер уже есть — открыл карточку'); leadForm.phone.value = ''; openLead(dup.id); return; }
  const note = leadForm.note.value.trim();
  const l = { id: uid(), created: nowIso(), name: leadForm.name.value.trim(), phone: d, city: leadForm.city.value.trim(), source: leadForm.source.value.trim(),
    stage: 'Новый', next: today(), note, lost: '', sale: '', updated: nowIso(), by: whoAmI(),
    log: JSON.stringify(note ? [{ ts: nowIso(), by: whoAmI(), text: note }] : []) };
  put('leads', [l]); toast('Лид добавлен');
  const src = l.source; leadForm.reset(); leadForm.source.value = src; leadForm.name.focus();
});

// доска
const board = $('#board');
let dragId = null;
board.addEventListener('dragstart', e => { const c = e.target.closest('.lead'); if (!c) return; dragId = c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
board.addEventListener('dragend', e => { e.target.closest('.lead')?.classList.remove('dragging'); $$('.col.over').forEach(x => x.classList.remove('over')); });
board.addEventListener('dragover', e => { const col = e.target.closest('.col'); if (!col || !dragId) return; e.preventDefault(); $$('.col.over').forEach(x => x !== col && x.classList.remove('over')); col.classList.add('over'); });
board.addEventListener('drop', e => {
  const col = e.target.closest('.col'); if (!col || !dragId) return; e.preventDefault();
  const id = dragId; dragId = null; moveLead(id, col.dataset.stage);
});
board.addEventListener('click', e => {
  if (e.target.closest('a')) return;
  const c = e.target.closest('.lead'); if (c) openLead(c.dataset.id);
});
function moveLead(id, stage) {
  const l = S.leads.find(x => x.id === id); if (!l || l.stage === stage) return;
  if (stage === 'Сделка') { openLead(id); setTimeout(() => $('#lmDeal').focus(), 50); return toast('Оформите продажу — лид перейдёт в «Сделку»'); }
  let lost = l.lost;
  if (stage === 'Отказ') { lost = (prompt('Причина отказа', l.lost || '') ?? '').trim(); if (!lost) return; }
  put('leads', [{ ...l, stage, lost, updated: nowIso(), by: whoAmI(),
    log: JSON.stringify([...leadLog(l), { ts: nowIso(), by: whoAmI(), text: `Этап: ${l.stage} → ${stage}` + (stage === 'Отказ' ? ` (${lost})` : '') }]) }]);
}

function renderCrm() {
  const q = $('#crmSearch').value.trim().toLowerCase(), qd = q.replace(/\D/g, '');
  const match = l => !q || [l.name, l.city, l.source, l.note].join(' ').toLowerCase().includes(q) || (qd.length >= 3 && phoneDigits(l.phone).includes(qd));
  const inPer = l => inP(String(l.created).slice(0, 10), 'crm');
  const shown = S.leads.filter(l => match(l) && (OPEN.includes(l.stage) || inPer(l) || (l.stage === 'Сделка' && saleIn(l))));
  const per = S.leads.filter(inPer);
  const deals = per.filter(l => l.stage === 'Сделка');
  const leadSales = S.opt.filter(r => r.lead && inP(r.date, 'crm'));
  const t = today();
  const due = S.leads.filter(l => OPEN.includes(l.stage) && l.next && l.next <= t).length;
  $('#crmKpis').innerHTML = kpi('Лидов за период', fmtN(per.length)) + kpi('В работе', fmtN(S.leads.filter(l => OPEN.includes(l.stage)).length)) +
    kpi('Позвонить сегодня', due ? `<span class="${S.leads.some(l => OPEN.includes(l.stage) && l.next && l.next < t) ? 'neg' : ''}">${due}</span>` : '0', 'включая просроченные') +
    kpi('Сделок', fmtN(deals.length), 'из лидов за период') + kpi('Конверсия в сделку', pct(deals.length, per.length)) +
    kpi('Выручка с лидов', fmt(sum(leadSales, 'sum')), `продаж: ${leadSales.length}`, 'hl');
  board.innerHTML = STAGES.map(st => {
    const ls = shown.filter(l => (l.stage || 'Новый') === st).sort((a, b) => OPEN.includes(st) ? String(a.next || '9').localeCompare(String(b.next || '9')) : String(b.updated).localeCompare(String(a.updated)));
    const money = st === 'Сделка' ? fmt(sum(ls, l => (S.opt.find(r => r.id === l.sale) || {}).sum || 0)) : '';
    return `<div class="col" data-stage="${st}"><div class="col-h"><span>${st} <span class="c">${ls.length}</span></span><span class="s">${money}</span></div>` +
      ls.map(l => `<div class="lead" draggable="true" data-id="${esc(l.id)}">
        <div class="ln">${esc(l.name || 'Без имени')}</div>
        <div class="lp"><a class="wa" href="${waLink(l.phone)}" target="_blank" rel="noopener">${esc(phoneFmt(l.phone))}</a>${l.city ? ' · ' + esc(l.city) : ''}</div>
        ${l.stage === 'Отказ' && l.lost ? `<div class="lnote">✕ ${esc(l.lost)}</div>` : l.note ? `<div class="lnote">${esc(l.note)}</div>` : ''}
        <div class="lmeta">${dueTag(l)}${l.source ? `<span class="tag src">${esc(l.source)}</span>` : ''}</div></div>`).join('') + '</div>';
  }).join('');
  // источники
  const src = {};
  per.forEach(l => { const k = l.source || 'Не указан'; const x = src[k] ||= { n: 0, deals: 0, rev: 0 }; x.n++; if (l.stage === 'Сделка') x.deals++; });
  leadSales.forEach(r => { const l = S.leads.find(x => x.id === r.lead); const k = (l && l.source) || 'Не указан'; (src[k] ||= { n: 0, deals: 0, rev: 0 }).rev += r.sum; });
  const sl = Object.entries(src).sort((a, b) => b[1].n - a[1].n);
  $('#crmSources').innerHTML = sl.length ? `<thead><tr><th>Источник / кампания</th><th class="n">Лидов</th><th class="n">Сделок</th><th class="n">Конверсия</th><th class="n">Выручка</th></tr></thead><tbody>` +
    sl.map(([k, x]) => `<tr><td>${esc(k)}</td><td class="n">${fmtN(x.n)}</td><td class="n">${fmtN(x.deals)}</td><td class="n">${pct(x.deals, x.n)}</td><td class="n">${fmt(x.rev)}</td></tr>`).join('') + '</tbody>'
    : '<tr><td class="empty">Лидов за период нет</td></tr>';
}
const saleIn = l => { const r = S.opt.find(x => x.id === l.sale); return r && inP(r.date, 'crm'); };

// карточка лида
const lm = $('#leadModal'), lmf = $('#lmForm');
$('#lmStage').innerHTML = STAGES.map(s => `<option>${s}</option>`).join('');
$('#lmStage').addEventListener('change', () => $('#lmLostWrap').classList.toggle('hidden', $('#lmStage').value !== 'Отказ'));
let lmPending = [];
function openLead(id) {
  const l = S.leads.find(x => x.id === id); if (!l) return;
  lmf.dataset.id = id; lmPending = [];
  ['name', 'city', 'source', 'next', 'lost'].forEach(k => lmf[k].value = l[k] || '');
  lmf.phone.value = phoneFmt(l.phone); lmf.stage.value = l.stage || 'Новый';
  $('#lmLostWrap').classList.toggle('hidden', lmf.stage.value !== 'Отказ');
  $('#lmTitle').textContent = (l.name || 'Лид') + ' · создан ' + ruDate(String(l.created).slice(0, 10));
  $('#lmWa').href = waLink(l.phone);
  const ad = $('#lmAd'); ad.classList.toggle('hidden', !l.adUrl); if (l.adUrl) ad.href = l.adUrl;
  const sale = S.opt.find(r => r.id === l.sale);
  $('#lmDeal').textContent = sale ? `Продажа: ${fmt(sale.sum)} — открыть` : 'Сделка → оформить продажу';
  renderLog(l); lm.classList.remove('hidden');
}
function renderLog(l) {
  const items = [...leadLog(l), ...lmPending].reverse();
  $('#lmLog').innerHTML = items.length ? items.map(x => `<div><small>${ruDate(String(x.ts).slice(0, 10))} ${String(x.ts).slice(11, 16)} · ${esc(x.by || '')}</small>${esc(x.text)}</div>`).join('') : '<div class="empty">Пока пусто</div>';
}
const closeLead = () => { lm.classList.add('hidden'); lmPending = []; };
$('#lmClose').addEventListener('click', closeLead);
lm.addEventListener('click', e => { if (e.target === lm) closeLead(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !lm.classList.contains('hidden')) closeLead(); });
function addNote() {
  const t = $('#lmNote').value.trim(); if (!t) return;
  lmPending.push({ ts: nowIso(), by: whoAmI(), text: t }); $('#lmNote').value = '';
  renderLog(S.leads.find(x => x.id === lmf.dataset.id));
}
$('#lmNoteAdd').addEventListener('click', addNote);
$('#lmNote').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addNote(); } });
function saveLead() {
  const l = S.leads.find(x => x.id === lmf.dataset.id); if (!l) return null;
  addNote();
  let stage = lmf.stage.value;
  if (stage === 'Сделка' && !l.sale) stage = l.stage === 'Сделка' ? 'Сделка' : l.stage;   // «Сделка» — только через продажу
  if (stage === 'Отказ' && !lmf.lost.value.trim()) { toast('Укажите причину отказа'); lmf.lost.focus(); return null; }
  const log = [...leadLog(l), ...lmPending];
  if (stage !== l.stage) log.push({ ts: nowIso(), by: whoAmI(), text: `Этап: ${l.stage} → ${stage}` });
  const last = lmPending.length ? lmPending[lmPending.length - 1].text : l.note;
  const n = { ...l, name: lmf.name.value.trim(), phone: phoneDigits(lmf.phone.value) || l.phone, city: lmf.city.value.trim(), source: lmf.source.value.trim(),
    stage, next: lmf.next.value, lost: stage === 'Отказ' ? lmf.lost.value.trim() : '', note: last, log: JSON.stringify(log), updated: nowIso(), by: whoAmI() };
  put('leads', [n]); lmPending = [];
  return n;
}
lmf.addEventListener('submit', e => { e.preventDefault(); if (saveLead()) { closeLead(); toast('Лид сохранён'); } });
$('#lmDeal').addEventListener('click', () => {
  const l = saveLead(); if (!l) return; closeLead();
  setSeg($('#optView'), 'sales'); render();
  const sale = S.opt.find(r => r.id === l.sale);
  if (sale) { $(`#optTable [data-act=edit][data-id="${sale.id}"]`)?.click(); return; }
  optReset(); optForm.dataset.lead = l.id;
  optForm.buyer.value = l.name || phoneFmt(l.phone); optForm.note.value = 'Лид ' + phoneFmt(l.phone) + (l.source ? ' · ' + l.source : '');
  $('#optFormTitle').textContent = 'Продажа по лиду: ' + (l.name || phoneFmt(l.phone)); $('#optCancel').classList.remove('hidden');
  optForm.scrollIntoView({ behavior: 'smooth' }); optForm.model.focus();
});
// новые лиды из WhatsApp подтягиваются сами, пока открыта воронка
setInterval(() => {
  if (!remote || !pin || document.hidden || current !== 'opt' || segVal($('#optView')) !== 'crm') return;
  if (!lm.classList.contains('hidden') || outbox.length || flushing) return;
  const before = S.leads.length;
  loadRemote().then(() => { const n = S.leads.length - before; if (n > 0) toast(`Новых лидов: ${n}`); }).catch(() => {});
}, 60000);
$('#lmDel').addEventListener('click', () => {
  const id = lmf.dataset.id; if (!confirm('Удалить лид совсем?')) return; closeLead(); del('leads', [id]);
});

/* ================= Фуры ================= */
const usd = n => '$' + (Math.round(n * 100) / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const truckForm = $('#truckForm');
function extraRow(n = '', v = '') {
  const d = document.createElement('div'); d.className = 'extra-row';
  d.innerHTML = `<input placeholder="Статья" value="${esc(n)}"><input type="number" step="any" placeholder="Сумма, $" value="${esc(v)}"><button type="button" class="icon-btn">✕</button>`;
  d.querySelector('button').onclick = () => d.remove(); $('#extraList').appendChild(d);
}
$('#extraAdd').addEventListener('click', () => extraRow());
// Товары в фуре: строки «модель + количество»
function goodsRow(m = '', q = '') {
  const d = document.createElement('div'); d.className = 'goods-row';
  d.innerHTML = `<input placeholder="Модель" list="dl-model" autocomplete="off" value="${esc(m)}"><input type="number" min="0" step="1" placeholder="Кол-во, шт" value="${esc(q)}"><button type="button" class="icon-btn" title="Убрать">✕</button>`;
  d.querySelector('button').onclick = () => { d.remove(); goodsTotal(); };
  d.addEventListener('input', goodsTotal);
  $('#goodsList').appendChild(d); goodsTotal(); return d;
}
function goodsTotal() {
  const q = $$('.goods-row', truckForm).reduce((s, d) => s + num($$('input', d)[1].value), 0);
  $('#goodsTotal').textContent = q ? `Всего: ${fmtN(q)} шт` : '';
}
$('#goodsAdd').addEventListener('click', () => goodsRow().querySelector('input').focus());
// старые записи были текстом «модель — кол-во» по строкам
const goodsOf = r => {
  if (Array.isArray(r.goods)) return r.goods;
  const t = String(r.goods || '').trim(); if (!t) return [];
  try { const a = JSON.parse(t); if (Array.isArray(a)) return a; } catch { }
  return t.split(/\n+/).map(l => { const m = l.match(/^(.*?)[\s—–:-]+(\d[\d\s]*)\s*(шт)?\s*$/); return m ? { model: m[1].trim(), qty: num(m[2]) } : { model: l.trim(), qty: 0 }; });
};
function truckReset() { truckForm.reset(); delete truckForm.dataset.id; truckForm.date.value = today(); $('#extraList').innerHTML = ''; $('#goodsList').innerHTML = ''; goodsRow(); setSeg($('[data-name=payStatus]', truckForm), 'Не оплачено');
  $('#truckFormTitle').textContent = 'Новая фура'; $('#truckCancel').classList.add('hidden'); }
truckReset();
$('#truckCancel').addEventListener('click', truckReset);
const extras = r => { try { return Array.isArray(r.extra) ? r.extra : JSON.parse(r.extra || '[]'); } catch { return []; } };
truckForm.addEventListener('submit', e => {
  e.preventDefault(); const id = truckForm.dataset.id;
  const goods = $$('.goods-row', truckForm).map(d => { const [a, b] = $$('input', d); return { model: a.value.trim(), qty: num(b.value) }; }).filter(x => x.model || x.qty);
  const extra = $$('.extra-row', truckForm).map(d => { const [a, b] = $$('input', d); return { name: a.value.trim(), amount: num(b.value) }; }).filter(x => x.name || x.amount);
  put('trucks', [{ id: id || uid(), date: truckForm.date.value, truck: truckForm.truck.value.trim(), contract: truckForm.contract.value.trim(), goods: JSON.stringify(goods),
    goodsSum: num(truckForm.goodsSum.value), payStatus: segVal($('[data-name=payStatus]', truckForm)), driver: num(truckForm.driver.value), customs: num(truckForm.customs.value), border: num(truckForm.border.value),
    extra: JSON.stringify(extra), note: truckForm.note.value.trim() }]);
  toast(id ? 'Фура изменена' : 'Фура сохранена'); truckReset();
});
$('#truckList').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return; const r = S.trucks.find(x => x.id === b.dataset.id); if (!r) return;
  if (b.dataset.act === 'edit') {
    truckReset(); truckForm.dataset.id = r.id;
    $('#goodsList').innerHTML = ''; const gl = goodsOf(r); (gl.length ? gl : [{}]).forEach(x => goodsRow(x.model || '', x.qty || ''));
    ['date', 'truck', 'contract', 'goodsSum', 'driver', 'customs', 'border', 'note'].forEach(k => truckForm[k].value = r[k] || '');
    setSeg($('[data-name=payStatus]', truckForm), r.payStatus || 'Не оплачено'); extras(r).forEach(x => extraRow(x.name, x.amount));
    $('#truckFormTitle').textContent = 'Правка фуры'; $('#truckCancel').classList.remove('hidden'); truckForm.scrollIntoView({ behavior: 'smooth' });
  } else if (confirm(`Удалить фуру «${r.truck}»?`)) del('trucks', [r.id]);
});
function renderTrucks() {
  const list = [...S.trucks].sort((a, b) => b.date.localeCompare(a.date));
  const ex = r => sum(extras(r), 'amount');
  const tot = r => r.goodsSum + r.driver + num(r.customs) + r.border + ex(r);
  $('#truckKpis').innerHTML = kpi('Фур', fmtN(list.length), `не оплачено: ${list.filter(r => r.payStatus !== 'Оплачено').length}`) +
    kpi('Товара в фурах', fmtN(sum(list, r => sum(goodsOf(r), 'qty'))) + ' шт') +
    kpi('Оплата за товар', usd(sum(list, 'goodsSum'))) + kpi('Оплата водителю', usd(sum(list, 'driver'))) + kpi('Растаможка', usd(sum(list, 'customs'))) +
    kpi('Китайцам на границе', usd(sum(list, 'border'))) + kpi('Доп. расходы', usd(sum(list, ex))) + kpi('Итого по фурам', usd(sum(list, tot)), '', 'hl');
  $('#truckList').innerHTML = list.length ? list.map(r => {
    const st = r.payStatus === 'Оплачено' ? 'paid' : r.payStatus === 'Частично' ? 'part' : 'warn';
    return `<div class="truck"><div class="t-head"><div><div class="t-name">🚛 ${esc(r.truck)}</div><div class="t-meta">${ruDate(r.date)}${r.contract ? ' · контракт ' + esc(r.contract) : ''}</div></div>
      <div><span class="tag ${st}">${esc(r.payStatus || 'Не оплачено')}</span>
      <button class="icon-btn owner-only" data-act="edit" data-id="${esc(r.id)}">✎</button><button class="icon-btn owner-only" data-act="del" data-id="${esc(r.id)}">🗑</button></div></div>
      ${(g => g.length ? `<table class="goods-t">${g.map(x => `<tr><td>${esc(x.model)}</td><td class="n">${fmtN(x.qty)} шт</td></tr>`).join('')}${g.length > 1 ? `<tr class="sum"><td>Всего</td><td class="n">${fmtN(sum(g, 'qty'))} шт</td></tr>` : ''}</table>` : '')(goodsOf(r))}
      <dl><dt>Оплата за товар</dt><dd>${usd(r.goodsSum)}</dd><dt>Оплата водителю</dt><dd>${usd(r.driver)}</dd><dt>Растаможка</dt><dd>${usd(num(r.customs))}</dd><dt>Китайцам на границе</dt><dd>${usd(r.border)}</dd>
      ${extras(r).map(x => `<dt>${esc(x.name)}</dt><dd>${usd(x.amount)}</dd>`).join('')}
      <dt class="total">Итого</dt><dd class="total">${usd(tot(r))}</dd></dl>${r.note ? `<div class="t-meta" style="margin-top:8px">${esc(r.note)}</div>` : ''}</div>`;
  }).join('') : '<div class="card empty">Фур пока нет</div>';
}


/* ================= План продаж ================= */
const PLAN = window.PLAN || { models: [], days: [], profit: {}, info: {}, weeks: [] };
const PM = PLAN.models;
const planDay = d => PLAN.days.find(x => x.d === d);
const planQ = (d, m) => { const x = planDay(d); return x ? x.q[PM.indexOf(m)] || 0 : 0; };
const planTot = d => { const x = planDay(d); return x ? x.q.reduce((a, b) => a + b, 0) : 0; };
function factMap() { const f = {}; S.fact.forEach(r => { const x = (f[r.date] ||= {}); x[r.model] = (x[r.model] || 0) + num(r.qty); }); return f; }

/* --- Остатки по складам и план поровну по дням --- */
const WH = ['Алматы', 'Астана'], K_END_DEF = '2026-12-27';
// последний день продаж Kaspi (меняется на сайте, хранится строкой _end в «КаспиОстатки»); план — поровну на оставшиеся дни
const kEnd = () => { const r = S.kstock.find(x => x.id === '_end'); return r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.end || '')) ? String(r.end) : K_END_DEF; };
const paceW = d => d <= kEnd() ? 1 : 0;
const isoD = x => new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
function kStockInfo() {
  const rows = S.kstock.filter(r => r.id !== '_end'); if (!rows.length) return null;
  const date = rows.map(r => String(r.date).slice(0, 10)).sort().pop(), st = {};
  rows.filter(r => String(r.date).slice(0, 10) === date).forEach(r => { (st[r.wh] ||= {})[r.model] = num(r.stock); });
  return { date, st };
}
function factMapWh() { const f = {}; S.fact.forEach(r => { if (!r.wh) return; ((f[r.wh] ||= {})[r.date] ||= {})[r.model] = num(r.qty); }); return f; }
function kDaysFrom(from) { const out = []; const d = new Date(from + 'T00:00:00'), e = new Date(kEnd() + 'T00:00:00'); while (d <= e) { out.push(isoD(d)); d.setDate(d.getDate() + 1); } return out; }
// План на день = остаток на утро / оставшиеся дни (поровну). Внесённый факт уменьшает остаток,
// по дням без факта считается, что план выполнен — поэтому недопродажа/перепродажа сама перераспределяется на следующие дни.
function kSchedule(info, fw, wh, m) {
  const days = kDaysFrom(info.date), W = days.map(paceW); let rest = info.st[wh]?.[m] || 0; const rows = [];
  days.forEach((d, i) => {
    const wrem = W.slice(i).reduce((a, b) => a + b, 0), lastDay = W.slice(i + 1).every(x => x <= 0);
    const plan = rest <= 0 || W[i] <= 0 ? 0 : lastDay ? rest : Math.ceil(rest * W[i] / wrem);
    const fact = fw[wh]?.[d]?.[m];
    rows.push({ d, plan, fact, w: W[i] });
    rest -= fact !== undefined ? fact : plan;
  });
  return rows;
}
function kCalc() {
  const info = kStockInfo(); if (!info) return null;
  const fw = factMapWh(), sch = {};
  WH.forEach(w => { sch[w] = {}; PM.forEach(m => sch[w][m] = kSchedule(info, fw, w, m)); });
  return { info, fw, sch, days: kDaysFrom(info.date) };
}
const kPlan = (K, w, m, d) => K?.sch[w]?.[m]?.find(x => x.d === d)?.plan ?? 0;
const factTot = (fm, d) => Object.values(fm[d] || {}).reduce((a, b) => a + b, 0);
const factProfit = (fm, d) => Object.entries(fm[d] || {}).reduce((a, [m, q]) => a + q * (PLAN.profit[m] || 0), 0);
const planProfit = d => { const x = planDay(d); return x ? x.q.reduce((a, q, i) => a + q * (PLAN.profit[PM[i]] || 0), 0) : 0; };
function planDefaultDate() { const t = today(), f = PLAN.days[0]?.d, l = PLAN.days[PLAN.days.length - 1]?.d; return !f ? t : t < f ? f : t > l ? l : t; }
const planDateEl = $('#planDate');
if (PLAN.days.length) { planDateEl.min = PLAN.days[0].d; planDateEl.max = PLAN.days[PLAN.days.length - 1].d; }
planDateEl.value = planDefaultDate();
planDateEl.addEventListener('change', () => fillPlanGrid());
function fillPlanGrid() {
  const d = planDateEl.value, K = kCalc(), fw = factMapWh(), legacy = (factMap()[d] && !WH.some(w => fw[w]?.[d])) ? factMap()[d] : null;
  let pt = 0, ft = 0, any = false;
  $('#planGrid').innerHTML = PM.map(m => {
    const ins = WH.map(w => { const p = K ? kPlan(K, w, m, d) : 0, v = fw[w]?.[d]?.[m]; pt += p; if (v !== undefined) { ft += v; any = true; }
      const cls = v === undefined ? '' : v >= p ? 'ok' : 'bad';
      return `<span class="wh-in"><small>${w === 'Алматы' ? 'Алм' : 'Аст'}${K ? ' · план ' + p : ''}</small><input class="${cls}" type="number" min="0" step="1" inputmode="numeric" data-m="${esc(m)}" data-wh="${w}" value="${v ?? ''}" placeholder="0"></span>`; }).join('');
    return `<div class="plan-cell"><span class="m">${esc(m)}${K ? '' : ` <small>план ${planQ(d, m)}</small>`}</span><div class="wh-pair">${ins}</div></div>`; }).join('');
  if (!K) pt = planTot(d);
  $('#planDayInfo').textContent = `${ruDate(d)}: план ${fmtN(pt)} шт` + (any ? ` · факт ${fmtN(ft)} шт (${pct(ft, pt)})` : legacy ? ` · внесено без склада: ${fmtN(Object.values(legacy).reduce((a, b) => a + b, 0))} шт` : ' · факт не внесён');
}
$('#planGrid').addEventListener('input', () => { const s = w => $$(`#planGrid input[data-wh="${w}"]`).reduce((a, i) => a + num(i.value), 0); $('#planDayInfo').textContent = `${ruDate(planDateEl.value)}: вводится Алматы ${fmtN(s('Алматы'))} · Астана ${fmtN(s('Астана'))} шт`; });
$('#planClear').addEventListener('click', () => $$('#planGrid input').forEach(i => i.value = ''));
$('#planSave').addEventListener('click', () => {
  const d = planDateEl.value; if (!d) return toast('Выберите дату');
  const fw = factMapWh();
  const rows = $$('#planGrid input').filter(i => i.value !== '' || fw[i.dataset.wh]?.[d]?.[i.dataset.m] !== undefined)
    .map(i => ({ id: d + '_' + i.dataset.wh + '_' + i.dataset.m, date: d, wh: i.dataset.wh, model: i.dataset.m, qty: Math.max(0, Math.round(num(i.value))), updated: nowIso() }));
  if (!rows.length) return toast('Введите хотя бы одну модель');
  put('fact', rows); toast(`Сохранено: ${ruDate(d)}, ${fmtN(rows.reduce((a, r) => a + r.qty, 0))} шт. План на следующие дни пересчитан.`);
});

// голос: «G180 пять, SG210 три, люкс B 210 один, вчера» (XG/XSG засчитываются как G/SG)
function normModels(text) {
  let t = ' ' + lc(text).replace(/[,;.]/g, ' , ') + ' ';
  const H = [['сто пятьдесят', '150'], ['сто восемьдесят', '180'], ['двести десять', '210'], ['двести сорок', '240']];
  H.forEach(([w, n]) => { t = t.replace(new RegExp(w, 'g'), n); });
  const rep = [[/(?<![а-яa-z])(икс|экс)\s*(эс|s)\s*(джи|жи|g)(?![а-я])/g, ' xsg'], [/(?<![а-яa-z])(икс|экс)\s*(джи|жи|g)(?![а-я])/g, ' xg'],
    [/(?<![а-яa-z])(эс|s)\s*(джи|жи)(?![а-я])/g, ' sg'], [/(?<![а-яa-z])(джи|жи)(?![а-я])/g, ' g'], [/(?<![a-z])x\s+(s?g)/g, 'x$1'], [/(?<![a-z])s\s+g/g, 'sg'],
    [/(?<![а-яa-z])(люкс|лакс|lux)\s*/g, 'lux '], [/lux (а|a)(?![а-я])/g, 'lux a'], [/lux (бэ|би|б|be|b)(?![а-я])/g, 'lux b']];
  rep.forEach(([a, b]) => { t = t.replace(a, b); });
  return t.replace(/(x?s?g)\s+(\d{3})/g, '$1$2').replace(/lux ([ab])\s*(\d{3})/g, 'LUX $1 $2');
}
function parsePlanLocal(text, list = PM) {
  const t = normModels(text), out = {};
  const models = [...list].sort((a, b) => b.length - a.length);
  const re = /(lux [ab] \d{3}|x?s?g\d{3})\s*(?:[-—–:=]|\sпо\s)?\s*([^,]*?)(?=\s(?:lux [ab] \d{3}|x?s?g\d{3})|,|$)/gi;
  let m;
  while ((m = re.exec(t))) {
    const key = m[1].toUpperCase();
    const model = models.find(x => x.toUpperCase() === key) || models.find(x => x.toUpperCase() === key.replace(/^X(S?G)/, '$1')); if (!model) continue;
    const q = parseAmount(m[2].replace(/шт\w*/g, '')); if (q !== null) out[model] = (out[model] || 0) + q;
  }
  return { qty: out, date: parseDate(lc(text)) };
}
async function planVoiceFill(text) {
  text = String(text || '').trim(); if (!text) return;
  const st = $('#planVoiceStatus'); st.classList.remove('hidden'); st.textContent = 'Разбираю…';
  let r = null, how = 'сайт';
  try { const res = await fetch('/api/parse-plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, today: today(), models: PM }) });
    const j = await res.json(); if (j.ok && j.fields) { r = j.fields; how = 'ИИ'; } } catch { }
  // разбиваем фразу по складам: «Алматы … Астана …»; без склада — Алматы
  const parts = []; const reWh = /(алмат\S*|алма-ат\S*|астан\S*|нур-султан\S*)/gi; let last = 0, cur = 'Алматы', mm;
  while ((mm = reWh.exec(text))) { if (mm.index > last) parts.push([cur, text.slice(last, mm.index)]); cur = /астан|нур/i.test(mm[1]) ? 'Астана' : 'Алматы'; last = mm.index + mm[0].length; }
  parts.push([cur, text.slice(last)]);
  const byWh = {}; parts.forEach(([w, t]) => { const q = parsePlanLocal(t).qty; Object.assign((byWh[w] ||= {}), q); });
  const named = /алмат|алма-ат|астан|нур-султан/i.test(text);
  if (named || !r || !r.qty || !Object.keys(r.qty).length) { how = 'сайт'; r = { date: parsePlanLocal(text).date }; } else byWh['Алматы'] = r.qty;
  if (r.date && r.date !== planDateEl.value) { planDateEl.value = r.date; fillPlanGrid(); }
  let n = 0;
  Object.entries(byWh).forEach(([w, qs]) => Object.entries(qs).forEach(([m, q]) => { const i = $(`#planGrid input[data-wh="${w}"][data-m="${CSS.escape(m)}"]`); if (i && q !== null) { i.value = Math.round(num(q)); i.classList.add('filled'); setTimeout(() => i.classList.remove('filled'), 2500); n++; } }));
  $('#planGrid').dispatchEvent(new Event('input'));
  st.textContent = n ? `«${text}» → заполнено полей: ${n} (${how})${named ? '' : ', склад не назван — записал в Алматы'}. Проверьте и нажмите «Сохранить день».` : `«${text}» — не нашёл моделей. Говорите так: «Алматы G180 пять, Астана G210 три».`;
}
$('#planVoiceBtn').innerHTML = $('#voiceBtn').innerHTML;
$('#planVoiceParse').addEventListener('click', () => planVoiceFill($('#planVoiceText').value));
$('#planVoiceText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); planVoiceFill($('#planVoiceText').value); } });
attachVoice($('#planVoiceBtn'), $('#planVoiceText'), $('#planVoiceStatus'), planVoiceFill);

$('#kWhView').addEventListener('click', () => setTimeout(render));
$('#kEndSave').addEventListener('click', () => {
  const v = $('#kEnd').value; if (!v) return toast('Выберите дату');
  put('kstock', [{ id: '_end', date: '', wh: '_end', model: '_end', end: v, updated: nowIso() }]);
  toast('Последний день продаж Kaspi: ' + ruDate(v) + '. План пересчитан');
});
const kStockDateEl = $('#kStockDate');
$('#kStockSave').addEventListener('click', () => {
  const date = kStockDateEl.value || today();
  const rows = $$('#kStockTable input').filter(i => i.value !== '').map(i => ({ id: date + '_' + i.dataset.wh + '_' + i.dataset.m, date, wh: i.dataset.wh, model: i.dataset.m, stock: Math.max(0, Math.round(num(i.value))), updated: nowIso() }));
  if (!rows.length) return toast('Впишите остатки');
  put('kstock', rows); toast(`Остатки на ${ruDate(date)} сохранены, план пересчитан`);
});
function renderK() {
  const K = kCalc(), view = segVal($('#kWhView')), whs = view === 'all' ? WH : [view], t = today();
  if (document.activeElement !== $('#kEnd')) $('#kEnd').value = kEnd();
  // редактор остатков
  if (document.activeElement?.closest?.('#kStockTable') == null) {
    if (!kStockDateEl.value) kStockDateEl.value = K?.info.date || t;
    $('#kStockTable').innerHTML = `<thead><tr><th>Модель</th>${WH.map(w => `<th class="n">${w}</th>`).join('')}</tr></thead><tbody>` +
      PM.map(m => `<tr><td><b>${esc(m)}</b></td>${WH.map(w => `<td class="n"><input type="number" min="0" step="1" inputmode="numeric" data-m="${esc(m)}" data-wh="${w}" value="${K?.info.st[w]?.[m] ?? ''}" placeholder="0"></td>`).join('')}</tr>`).join('') + '</tbody>';
  }
  if (!K) {
    $('#kStockInfo').textContent = '';
    $('#kKpis').innerHTML = `<div class="kpi" style="grid-column:1/-1"><div class="l">Остатки не внесены</div><div class="s">Внесите остатки по складам ниже — и план поровну по дням появится здесь.</div></div>`;
    ['#kModels', '#kDays', '#kMatrix'].forEach(s => $(s).innerHTML = '<tr><td class="empty">Нет остатков</td></tr>'); chart('kDayChart', { type: 'bar', data: { labels: [], datasets: [] } }); return;
  }
  const { info, sch, days } = K, cut = t < info.date ? info.date : t > kEnd() ? kEnd() : t;
  const yd = isoD(new Date(new Date(t + 'T00:00:00') - 864e5));
  const sum = (f) => whs.reduce((a, w) => a + PM.reduce((b, m) => b + f(w, m), 0), 0);
  const stock0 = sum((w, m) => info.st[w]?.[m] || 0);
  const sold = sum((w, m) => sch[w][m].reduce((a, x) => a + (x.fact || 0), 0));
  const dayPlan = d => sum((w, m) => kPlan(K, w, m, d));
  const dayFact = d => { let any = false; const v = sum((w, m) => { const x = sch[w][m].find(y => y.d === d)?.fact; if (x !== undefined) any = true; return x || 0; }); return any ? v : null; };
  const left = stock0 - sold, daysLeft = days.filter(d => d >= cut && paceW(d) > 0 && dayFact(d) === null).length;
  $('#kStockInfo').textContent = `Остатки на ${ruDate(info.date)} · план поровну до ${ruDate(kEnd())}`;
  const ydP = dayPlan(yd), ydF = dayFact(yd);
  $('#kKpis').innerHTML =
    (days.includes(yd) ? kpi(`${ruDate(yd).slice(0, 5)}: план / факт`, `${fmtN(ydP)} / ${ydF === null ? '—' : fmtN(ydF)}`, ydF === null ? '<span class="neg">факт ещё не внесён</span>' : `<span class="${ydF >= ydP ? 'pos' : 'neg'}">${pct(ydF, ydP)}</span>`) : '') +
    kpi('План на сегодня', `${fmtN(dayPlan(cut))} шт`, ruDate(cut)) +
    kpi('Продано с ' + ruDate(info.date).slice(0, 5), `${fmtN(sold)} шт`, `из ${fmtN(stock0)} · ${pct(sold, stock0)}`) +
    kpi('Осталось на складе', `${fmtN(left)} шт`, view === 'all' ? WH.map(w => `${w}: ${fmtN(PM.reduce((a, m) => a + (info.st[w]?.[m] || 0) - sch[w][m].reduce((s, x) => s + (x.fact || 0), 0), 0))}`).join(' · ') : view, 'hl') +
    kpi('Средний нужный темп', daysLeft ? `${fmtN(Math.ceil(left / daysLeft))} шт/день` : '—', `продажных дней осталось: ${daysLeft}`);
  // график
  const labels = days.filter(d => paceW(d) > 0 || dayFact(d) !== null).map(d => d);
  const qOpts = { ...chartOpts, plugins: { ...chartOpts.plugins, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${fmtN(c.raw)} шт` } } }, scales: { y: { beginAtZero: true }, x: { grid: { display: false } } } };
  chart('kDayChart', { type: 'bar', data: { labels: labels.map(d => d.slice(8, 10) + '.' + d.slice(5, 7)), datasets: [
    { label: 'План', data: labels.map(dayPlan), backgroundColor: 'rgba(232,194,107,.5)', borderRadius: 3 },
    { label: 'Факт', data: labels.map(dayFact), backgroundColor: 'rgba(76,194,138,.85)', borderRadius: 3 }] }, options: qOpts });
  // по моделям
  const restOf = (w, m) => (info.st[w]?.[m] || 0) - sch[w][m].reduce((a, x) => a + (x.fact || 0), 0);
  $('#kModels').innerHTML = `<thead><tr><th>Модель</th>${whs.map(w => `<th class="n">${w}: осталось</th><th class="n">план сегодня</th>`).join('')}</tr></thead><tbody>` +
    PM.filter(m => whs.some(w => info.st[w]?.[m])).map(m => `<tr><td><b>${esc(m)}</b></td>${whs.map(w => `<td class="n">${fmtN(restOf(w, m))}</td><td class="n">${fmtN(kPlan(K, w, m, cut))}</td>`).join('')}</tr>`).join('') +
    `<tr><td><b>Итого</b></td>${whs.map(w => `<td class="n"><b>${fmtN(PM.reduce((a, m) => a + restOf(w, m), 0))}</b></td><td class="n"><b>${fmtN(PM.reduce((a, m) => a + kPlan(K, w, m, cut), 0))}</b></td>`).join('')}</tr></tbody>`;
  // по дням
  const totW = days.reduce((a, d) => a + paceW(d), 0);
  const cell = (p, f) => `<td class="n wb-cell ${f === null ? 'fut' : f >= p ? 'ok' : 'bad'}">${f === null ? '—' : fmtN(f)} / ${fmtN(p)}</td>`;
  $('#kDays').innerHTML = `<thead><tr><th>Дата</th>${WH.map(w => `<th class="n">${w}</th>`).join('')}<th class="n">Итого</th></tr></thead><tbody>` +
    days.filter(d => paceW(d) > 0 || dayFact(d) !== null).map(d => {
      const per = WH.map(w => { const p = PM.reduce((a, m) => a + kPlan(K, w, m, d), 0); let any = false; const f = PM.reduce((a, m) => { const x = sch[w][m].find(y => y.d === d)?.fact; if (x !== undefined) any = true; return a + (x || 0); }, 0); return [p, any ? f : null]; });
      const tp = per.reduce((a, x) => a + x[0], 0), tf = per.some(x => x[1] !== null) ? per.reduce((a, x) => a + (x[1] || 0), 0) : null;
      return `<tr class="${d === cut ? 'today' : ''}"><td>${ruDate(d)}${d === cut ? ' <span class="tag today">сегодня</span>' : ''}</td>${per.map(([p, f]) => cell(p, f)).join('')}${cell(tp, tf).replace('<td class="n', '<td class="n b')}</tr>`; }).join('') + '</tbody>';
  renderKMatrix(K, whs, cut);
}
// Таблица «модель × день»: с K_FROM — продано (факт), с даты остатков до последнего дня — план (и факт, если внесён)
const K_FROM = '2026-12-10';
function renderKMatrix(K, whs, cut) {
  const { info, fw, sch } = K, end = kEnd(), dl = [];
  for (let d = new Date(K_FROM + 'T00:00:00'); isoD(d) <= end; d.setDate(d.getDate() + 1)) dl.push(isoD(d));
  const fact = (m, d) => { let any = false, s = 0; whs.forEach(w => { const x = fw[w]?.[d]?.[m]; if (x !== undefined) { any = true; s += x; } }); return any ? s : null; };
  const plan = (m, d) => d < info.date ? null : whs.reduce((a, w) => a + kPlan(K, w, m, d), 0);
  const models = PM.filter(m => whs.some(w => info.st[w]?.[m]) || dl.some(d => fact(m, d) !== null));
  const td = (m, d) => { const f = fact(m, d), p = plan(m, d);
    if (p === null) return `<td class="n wb-cell">${f === null ? '—' : fmtN(f)}</td>`;
    if (f === null) return `<td class="n wb-cell fut">${p ? fmtN(p) : '·'}</td>`;
    return `<td class="n wb-cell ${f >= p ? 'ok' : 'bad'}">${fmtN(f)} / ${fmtN(p)}</td>`; };
  const sum = (arr) => arr.reduce((a, x) => a + (x || 0), 0);
  const soldM = m => sum(dl.map(d => fact(m, d))), restPlanM = m => sum(dl.filter(d => d >= cut && fact(m, d) === null).map(d => plan(m, d)));
  const head = dl.map(d => `<th class="n${d === cut ? ' today' : ''}" title="${d < info.date ? 'продано' : 'план'}">${d.slice(8, 10)}.${d.slice(5, 7)}${d < info.date ? '' : '<br><small>план</small>'}</th>`).join('');
  const totRow = `<tr><td><b>Итого</b></td>${dl.map(d => { const f = sum(models.map(m => fact(m, d))), anyF = models.some(m => fact(m, d) !== null), p = d < info.date ? null : sum(models.map(m => plan(m, d)));
      return `<td class="n wb-cell"><b>${p === null ? (anyF ? fmtN(f) : '—') : anyF ? fmtN(f) + ' / ' + fmtN(p) : fmtN(p)}</b></td>`; }).join('')}<td class="n"><b>${fmtN(sum(models.map(soldM)))}</b></td><td class="n"><b>${fmtN(sum(models.map(restPlanM)))}</b></td></tr>`;
  $('#kMatrix').innerHTML = `<thead><tr><th>Модель</th>${head}<th class="n">Продано с ${K_FROM.slice(8, 10)}.${K_FROM.slice(5, 7)}</th><th class="n">Осталось продать</th></tr></thead><tbody>` +
    models.map(m => `<tr><td><b>${esc(m)}</b></td>${dl.map(d => td(m, d)).join('')}<td class="n"><b>${fmtN(soldM(m))}</b></td><td class="n">${fmtN(restPlanM(m))}</td></tr>`).join('') + totRow + '</tbody>';
}

function renderPlan() {
  if (!PLAN.days.length) { $('#planKpis').innerHTML = '<div class="empty">План не загружен</div>'; return; }
  renderK();
  if (document.activeElement?.closest?.('#planGrid') == null) fillPlanGrid();
  const fm = factMap(), t = today();
  const last = PLAN.days[PLAN.days.length - 1].d, first = PLAN.days[0].d;
  const cut = t < first ? first : t > last ? last : t;          // «сегодня» в пределах плана
  const pastDays = PLAN.days.filter(x => x.d <= cut);
  const pCum = pastDays.reduce((a, x) => a + planTot(x.d), 0);
  const fCum = Object.keys(fm).filter(d => d <= cut).reduce((a, d) => a + factTot(fm, d), 0);
  const fAll = Object.keys(fm).reduce((a, d) => a + factTot(fm, d), 0);
  const pAll = PLAN.days.reduce((a, x) => a + planTot(x.d), 0);
  const pPrCum = pastDays.reduce((a, x) => a + planProfit(x.d), 0);
  const fPrCum = Object.keys(fm).filter(d => d <= cut).reduce((a, d) => a + factProfit(fm, d), 0);
  const left = pAll - fAll, daysLeft = PLAN.days.filter(x => x.d > cut && planTot(x.d) > 0).length + (fm[cut] ? 0 : 1);
  const devCls = fCum >= pCum ? 'pos' : 'neg';
  $('#planKpis').innerHTML =
    kpi('Сегодня: план / факт', `${fmtN(planTot(cut))} / ${fm[cut] ? fmtN(factTot(fm, cut)) : '—'}`, ruDate(cut)) +
    kpi('С начала: план / факт', `${fmtN(pCum)} / ${fmtN(fCum)}`, `<span class="${devCls}">${fCum - pCum >= 0 ? '+' : ''}${fmtN(fCum - pCum)} шт</span>`) +
    kpi('Выполнение плана', `<span class="${devCls}">${pct(fCum, pCum)}</span>`, 'накопленно на сегодня', 'hl') +
    kpi('Прибыль: план / факт', `${fmtN(pPrCum / 1000)}k / ${fmtN(fPrCum / 1000)}k`, `<span class="${fPrCum >= pPrCum ? 'pos' : 'neg'}">${fmt(fPrCum - pPrCum)}</span>`) +
    kpi('Продано из заказа', `${fmtN(fAll)} / ${fmtN(pAll)}`, pct(fAll, pAll)) +
    kpi('Нужный темп', daysLeft ? `${fmtN(Math.ceil(left / daysLeft))} шт/день` : '—', `осталось ${fmtN(left)} шт · ${daysLeft} дн.`);
  // графики
  const labels = PLAN.days.map(x => x.d.slice(8, 10) + '.' + x.d.slice(5, 7));
  let pc = 0, fc = 0;
  const cumP = PLAN.days.map(x => (pc += planTot(x.d))), cumF = PLAN.days.map(x => x.d <= cut ? (fc += factTot(fm, x.d)) : null);
  const qOpts = { ...chartOpts, plugins: { ...chartOpts.plugins, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${fmtN(c.raw)} шт` } } }, scales: { y: { beginAtZero: true }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } } };
  chart('planCumChart', { type: 'line', data: { labels, datasets: [
    { label: 'План', data: cumP, borderColor: '#e8c26b', backgroundColor: 'rgba(232,194,107,.12)', fill: true, pointRadius: 0, tension: .25 },
    { label: 'Факт', data: cumF, borderColor: '#4cc28a', backgroundColor: '#4cc28a', pointRadius: 2, tension: .25, spanGaps: false }] }, options: qOpts });
  chart('planDayChart', { type: 'bar', data: { labels, datasets: [
    { label: 'План', data: PLAN.days.map(x => planTot(x.d)), backgroundColor: 'rgba(232,194,107,.45)', borderRadius: 3 },
    { label: 'Факт', data: PLAN.days.map(x => fm[x.d] ? factTot(fm, x.d) : null), backgroundColor: 'rgba(76,194,138,.85)', borderRadius: 3 }] }, options: qOpts });
  // по моделям
  const bar = (a, b) => `<div class="pbar"><i class="${b && a / b < .9 ? 'low' : ''}" style="width:${Math.min(100, b ? a / b * 100 : 0)}%"></i></div>`;
  $('#planModels').innerHTML = `<thead><tr><th>Модель</th><th class="n">Заказано</th><th class="n">План на сегодня</th><th class="n">Факт</th><th>Выполнение</th><th class="n">%</th><th class="n">Остаток, шт</th><th class="n">Прибыль факт</th></tr></thead><tbody>` +
    PM.map(m => { const pp = pastDays.reduce((a, x) => a + planQ(x.d, m), 0), ff = Object.keys(fm).filter(d => d <= cut).reduce((a, d) => a + (fm[d][m] || 0), 0);
      const ord = PLAN.info[m]?.ordered ?? PLAN.days.reduce((a, x) => a + planQ(x.d, m), 0), fa = Object.values(fm).reduce((a, x) => a + (x[m] || 0), 0);
      return `<tr><td><b>${esc(m)}</b></td><td class="n">${fmtN(ord)}</td><td class="n">${fmtN(pp)}</td><td class="n">${fmtN(ff)}</td><td>${bar(ff, pp)}</td><td class="n ${pp && ff < pp ? 'neg' : 'pos'}">${pp ? pct(ff, pp) : '—'}</td><td class="n">${fmtN(ord - fa)}</td><td class="n">${fmt(ff * (PLAN.profit[m] || 0))}</td></tr>`; }).join('') +
    `<tr><td><b>Итого</b></td><td class="n"><b>${fmtN(pAll)}</b></td><td class="n"><b>${fmtN(pCum)}</b></td><td class="n"><b>${fmtN(fCum)}</b></td><td>${bar(fCum, pCum)}</td><td class="n"><b>${pct(fCum, pCum)}</b></td><td class="n"><b>${fmtN(pAll - fAll)}</b></td><td class="n"><b>${fmt(fPrCum)}</b></td></tr></tbody>`;
  // по неделям
  $('#planWeeks').innerHTML = `<thead><tr><th>Неделя</th><th class="n">План, шт</th><th class="n">Факт, шт</th><th>Выполнение</th><th class="n">%</th><th class="n">План прибыли</th><th class="n">Факт прибыли</th></tr></thead><tbody>` +
    PLAN.weeks.map(([n, a, b]) => { const ds = PLAN.days.filter(x => x.d >= a && x.d <= b), p = ds.reduce((s, x) => s + planTot(x.d), 0), f = ds.reduce((s, x) => s + factTot(fm, x.d), 0);
      const pp = ds.reduce((s, x) => s + planProfit(x.d), 0), fp = ds.reduce((s, x) => s + factProfit(fm, x.d), 0), cur = cut >= a && cut <= b, started = a <= cut;
      return `<tr class="${cur ? 'today' : ''}"><td>${n}${cur ? ' <span class="tag today">сейчас</span>' : ''}</td><td class="n">${fmtN(p)}</td><td class="n">${started ? fmtN(f) : '—'}</td><td>${started ? bar(f, p) : ''}</td><td class="n">${started ? pct(f, p) : '—'}</td><td class="n">${fmt(pp)}</td><td class="n">${started ? fmt(fp) : '—'}</td></tr>`; }).join('') + '</tbody>';
}


/* ================= План WB ================= */
const WB = window.WBPLAN || { start: '', end: '', models: [], stock: {} };
const WM = WB.models;
const okD = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const wbEnd = () => { const a = S.wbfact.find(x => x.id === '_end'), b = S.wbstock.find(x => x.id === '_end');
  return a && okD(a.date) ? String(a.date) : b && okD(b.end) ? String(b.end) : WB.end; };
let wbDays = [];
function wbCalcDays() { const out = []; const end = wbEnd(); if (!WB.start || !end) return (wbDays = out); let d = new Date(WB.start + 'T00:00:00'); const e = new Date(end + 'T00:00:00');
  while (d <= e) { out.push(new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10)); d.setDate(d.getDate() + 1); }
  const key = out.join(); if (key !== wbDays.join()) { wbDays = out; if (out.length) { wbDateEl.min = out[0]; wbDateEl.max = out[out.length - 1]; if (!wbDateEl.value || wbDateEl.value > wbDateEl.max) wbDateEl.value = wbYesterday(); } }
  return wbDays; }
const wbStock = m => { const r = S.wbstock.find(x => x.model === m && x.id !== '_end'); return r ? num(r.stock) : (WB.stock[m] || 0); };
function wbFactMap() { const f = {}; S.wbfact.forEach(r => { if (r.id === '_end') return; (f[r.date] ||= {})[r.model] = num(r.qty); }); return f; }
// План по модели на каждый день: остаток на начало дня / оставшиеся дни (с округлением вверх).
// Учитывается внесённый факт; по дням, где факт ещё не внесён (его вносят на следующий день), считается, что план выполнен.
function wbSchedule(m, fm, cut) {
  let rest = wbStock(m); const rows = [];
  wbDays.forEach((d, i) => {
    const n = wbDays.length - i, plan = rest > 0 ? Math.ceil(rest / n) : 0;
    const fact = fm[d]?.[m];
    const has = fact !== undefined && d <= cut;
    rows.push({ d, plan, fact: has ? fact : undefined, restStart: rest });
    rest -= has ? fact : plan;
  });
  return rows;
}
const wbCut = () => { const t = today(); return !wbDays.length ? t : t < wbDays[0] ? wbDays[0] : t > wbDays[wbDays.length - 1] ? wbDays[wbDays.length - 1] : t; };
const wbDateEl = $('#wbDate');
const wbYesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); const y = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  return !wbDays.length ? y : y < wbDays[0] ? wbDays[0] : y > wbDays[wbDays.length - 1] ? wbDays[wbDays.length - 1] : y; };
wbCalcDays();
wbDateEl.addEventListener('change', () => fillWbGrid());
function fillWbGrid() {
  wbCalcDays();
  const d = wbDateEl.value, fm = wbFactMap(), cut = d > wbCut() ? d : wbCut();
  const dayF = fm[d] || {};
  let pt = 0;
  $('#wbGrid').innerHTML = WM.map(m => { const row = wbSchedule(m, fm, cut).find(x => x.d === d); const p = row ? row.plan : 0; pt += p; const v = dayF[m];
    const cls = v === undefined ? '' : v >= p ? 'done' : 'below';
    return `<label class="plan-cell ${cls}"><span class="m">${esc(m)} <small>план ${fmtN(p)}</small></span><input type="number" min="0" step="1" inputmode="numeric" data-m="${esc(m)}" value="${v ?? ''}" placeholder="0"></label>`; }).join('');
  const ft = Object.values(dayF).reduce((a, b) => a + b, 0);
  $('#wbDayInfo').textContent = `${ruDate(d)}: план ${fmtN(pt)} шт` + (fm[d] ? ` · факт ${fmtN(ft)} шт (${pct(ft, pt)})` : ' · факт не внесён');
}
$('#wbGrid').addEventListener('input', () => { const t = $$('#wbGrid input').reduce((a, i) => a + num(i.value), 0); $('#wbDayInfo').textContent = `${ruDate(wbDateEl.value)}: вводится ${fmtN(t)} шт`; });
$('#wbClear').addEventListener('click', () => $$('#wbGrid input').forEach(i => i.value = ''));
$('#wbSave').addEventListener('click', () => {
  const d = wbDateEl.value; if (!d) return toast('Выберите дату');
  const old = wbFactMap()[d] || {};
  const rows = $$('#wbGrid input').filter(i => i.value !== '' || old[i.dataset.m] !== undefined)
    .map(i => ({ id: d + '_' + i.dataset.m, date: d, model: i.dataset.m, qty: Math.max(0, Math.round(num(i.value))), updated: nowIso(), by: whoAmI() }));
  if (!rows.length) return toast('Введите хотя бы одну модель');
  put('wbfact', rows); toast(`Сохранено: ${ruDate(d)}, ${fmtN(rows.reduce((a, r) => a + r.qty, 0))} шт. План на следующие дни пересчитан.`);
});
async function wbVoiceFill(text) {
  text = String(text || '').trim(); if (!text) return;
  const st = $('#wbVoiceStatus'); st.classList.remove('hidden'); st.textContent = 'Разбираю…';
  let r = null, how = 'сайт';
  try { const res = await fetch('/api/parse-plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, today: today(), models: WM }) });
    const j = await res.json(); if (j.ok && j.fields?.qty && Object.keys(j.fields.qty).length) { r = j.fields; how = 'ИИ'; } } catch { }
  if (!r) r = parsePlanLocal(text, WM);
  if (r.date && wbDays.includes(r.date) && r.date !== wbDateEl.value) { wbDateEl.value = r.date; fillWbGrid(); }
  let n = 0;
  Object.entries(r.qty || {}).forEach(([m, q]) => { const i = $(`#wbGrid input[data-m="${CSS.escape(m)}"]`); if (i && q !== null) { i.value = Math.round(num(q)); i.classList.add('filled'); setTimeout(() => i.classList.remove('filled'), 2500); n++; } });
  $('#wbGrid').dispatchEvent(new Event('input'));
  st.textContent = n ? `«${text}» → заполнено моделей: ${n} (${how}). Проверьте и нажмите «Сохранить день».` : `«${text}» — не нашёл моделей. Говорите так: «G210 двести, G180 сто».`;
}
$('#wbVoiceBtn').innerHTML = $('#voiceBtn').innerHTML;
$('#wbVoiceParse').addEventListener('click', () => wbVoiceFill($('#wbVoiceText').value));
$('#wbVoiceText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); wbVoiceFill($('#wbVoiceText').value); } });
attachVoice($('#wbVoiceBtn'), $('#wbVoiceText'), $('#wbVoiceStatus'), wbVoiceFill);
$('#wbEndSave').addEventListener('click', () => {
  const v = $('#wbEnd').value; if (!v) return toast('Выберите дату');
  if (v < WB.start) return toast('Дата не может быть раньше начала (' + ruDate(WB.start) + ')');
  put('wbfact', [{ id: '_end', date: v, model: '_end', qty: 0, updated: nowIso(), by: whoAmI() }]);
  toast('Последний день продаж: ' + ruDate(v) + '. План пересчитан');
});
$('#wbStockSave').addEventListener('click', () => {
  const rows = $$('#wbStockGrid input').map(i => ({ id: i.dataset.m, model: i.dataset.m, stock: Math.max(0, Math.round(num(i.value))), updated: nowIso() }));
  put('wbstock', rows); toast('Остатки сохранены, план пересчитан');
});

function renderWb() {
  wbCalcDays();
  const endEl = $('#wbEnd'); if (endEl && document.activeElement !== endEl) { endEl.value = wbEnd(); endEl.min = WB.start; }
  if (!wbDays.length) return;
  if (document.activeElement?.closest?.('#wbGrid') == null) fillWbGrid();
  const fm = wbFactMap(), cut = wbCut(), sch = {}; WM.forEach(m => sch[m] = wbSchedule(m, fm, cut));
  const stock = WM.reduce((a, m) => a + wbStock(m), 0);
  const sold = WM.reduce((a, m) => a + sch[m].reduce((s, x) => s + (x.fact || 0), 0), 0);
  const rest = stock - sold;
  const todayPlan = WM.reduce((a, m) => a + (sch[m].find(x => x.d === cut)?.plan || 0), 0);
  const todayFact = fm[cut] ? Object.values(fm[cut]).reduce((a, b) => a + b, 0) : null;
  const daysLeft = wbDays.filter(d => !fm[d]).length;
  const idealSoldByCut = WM.reduce((a, m) => a + Math.round(wbStock(m) * wbDays.filter(d => fm[d] && d <= cut).length / wbDays.length), 0);
  const cls = sold >= idealSoldByCut ? 'pos' : 'neg';
  const yd = wbYesterday(), ydPlan = WM.reduce((a, m) => a + (sch[m].find(x => x.d === yd)?.plan || 0), 0);
  const ydFact = fm[yd] ? Object.values(fm[yd]).reduce((a, b) => a + b, 0) : null;
  const missing = wbDays.filter(d => d < today() && !fm[d]);
  $('#wbKpis').innerHTML =
    kpi(`${ruDate(yd).slice(0, 5)}: план / факт`, `${fmtN(ydPlan)} / ${ydFact === null ? '—' : fmtN(ydFact)}`, ydFact === null ? '<span class="neg">факт ещё не внесён</span>' : `<span class="${ydFact >= ydPlan ? 'pos' : 'neg'}">${pct(ydFact, ydPlan)}</span>`) +
    kpi('План на сегодня', `${fmtN(todayPlan)} шт`, ruDate(cut) + (missing.length ? ` · без факта: ${missing.map(d => d.slice(8, 10) + '.' + d.slice(5, 7)).join(', ')}` : '')) +
    kpi('Продано всего', fmtN(sold), `<span class="${cls}">по графику ${fmtN(idealSoldByCut)} (${sold - idealSoldByCut >= 0 ? '+' : ''}${fmtN(sold - idealSoldByCut)})</span>`) +
    kpi('Осталось на WB', `${fmtN(rest)} шт`, `из ${fmtN(stock)} · распродано ${pct(sold, stock)}`, 'hl') +
    kpi('Нужный темп', daysLeft > 0 ? `${fmtN(Math.ceil(rest / daysLeft))} шт/день` : '—', `дней без факта: ${Math.max(daysLeft, 0)} (до ${ruDate(wbEnd())})`);
  // график остатка
  const labels = wbDays.map(d => d.slice(8, 10) + '.' + d.slice(5, 7));
  let r1 = stock; const ideal = wbDays.map((d, i) => Math.round(stock - stock * (i + 1) / wbDays.length));
  let r2 = stock; const fact = wbDays.map(d => { if (!fm[d] || d > cut) return null; r2 -= Object.values(fm[d]).reduce((a, b) => a + b, 0); return r2; });
  const qOpts = { ...chartOpts, plugins: { ...chartOpts.plugins, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${fmtN(c.raw)} шт` } } }, scales: { y: { beginAtZero: true }, x: { grid: { display: false } } } };
  chart('wbChart', { type: 'line', data: { labels, datasets: [
    { label: 'Остаток по исходному плану', data: ideal, borderColor: '#e8c26b', backgroundColor: 'rgba(232,194,107,.12)', fill: true, pointRadius: 0, tension: 0 },
    { label: 'Остаток по факту', data: fact, borderColor: '#4cc28a', backgroundColor: '#4cc28a', pointRadius: 3, tension: 0 }] }, options: qOpts });
  // по моделям
  $('#wbModels').innerHTML = `<thead><tr><th>Модель</th><th class="n">Было</th><th class="n">Продано</th><th class="n">Осталось</th><th class="n">План сегодня</th><th>Распродано</th></tr></thead><tbody>` +
    WM.map(m => { const st = wbStock(m), so = sch[m].reduce((s, x) => s + (x.fact || 0), 0), p = sch[m].find(x => x.d === cut)?.plan || 0;
      return `<tr><td><b>${esc(m)}</b></td><td class="n">${fmtN(st)}</td><td class="n">${fmtN(so)}</td><td class="n">${fmtN(st - so)}</td><td class="n">${fmtN(p)}</td><td><div class="pbar"><i style="width:${Math.min(100, st ? so / st * 100 : 0)}%"></i></div></td></tr>`; }).join('') +
    `<tr><td><b>Итого</b></td><td class="n"><b>${fmtN(stock)}</b></td><td class="n"><b>${fmtN(sold)}</b></td><td class="n"><b>${fmtN(rest)}</b></td><td class="n"><b>${fmtN(todayPlan)}</b></td><td><div class="pbar"><i style="width:${Math.min(100, stock ? sold / stock * 100 : 0)}%"></i></div></td></tr></tbody>`;
  // по дням
  $('#wbDays').innerHTML = `<thead><tr><th>Дата</th>${WM.map(m => `<th class="n">${esc(m)}</th>`).join('')}<th class="n">Итого</th></tr></thead><tbody>` +
    wbDays.map(d => { let tp = 0, tf = 0, anyF = false;
      const cells = WM.map(m => { const x = sch[m].find(y => y.d === d); tp += x.plan; if (x.fact !== undefined) { tf += x.fact; anyF = true; }
        const c = x.fact === undefined ? 'fut' : x.fact >= x.plan ? 'ok' : 'bad';
        return `<td class="n wb-cell ${c}">${x.fact === undefined ? '— / ' + fmtN(x.plan) : fmtN(x.fact) + ' / ' + fmtN(x.plan)}</td>`; }).join('');
      const c = !anyF ? 'fut' : tf >= tp ? 'ok' : 'bad';
      return `<tr class="${d === cut ? 'today' : ''}"><td>${ruDate(d)}${d === cut ? ' <span class="tag today">сегодня</span>' : ''}</td>${cells}<td class="n wb-cell ${c}"><b>${anyF ? fmtN(tf) : '—'} / ${fmtN(tp)}</b></td></tr>`; }).join('') + '</tbody>';
  // остатки (владелец)
  $('#wbStockNote').textContent = (WB.note ? 'По скрину: ' + WB.note + ' ' : '') + 'Если остатки изменились (например, вернулись возвраты) — поправьте и сохраните, план пересчитается.';
  if (document.activeElement?.closest?.('#wbStockGrid') == null)
    $('#wbStockGrid').innerHTML = WM.map(m => `<label class="plan-cell"><span class="m">${esc(m)} <small>шт</small></span><input type="number" min="0" step="1" data-m="${esc(m)}" value="${wbStock(m)}"></label>`).join('');
}


/* ================= Күнделікті заказ (из МойСклад, на казахском) ================= */
const KZ_MON = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'];
const KZ_WD = ['Жс', 'Дс', 'Сс', 'Ср', 'Бс', 'Жм', 'Сн'];
const kzDate = d => `${+d.slice(8, 10)} ${KZ_MON[+d.slice(5, 7) - 1]}`;
const osum = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
const dModels = o => { const e = Object.entries(o || {}).filter(([, q]) => q).sort((x, y) => y[1] - x[1]);
  return e.length ? `<div class="d-list">${e.map(([m, q]) => `<div><span>${esc(m)}</span><b>${fmtN(q)}</b></div>`).join('')}</div>` : '<div class="d-list"><div><span>—</span></div></div>'; };
async function loadDaily() {
  const btn = $('#dRef'); btn.disabled = true; btn.textContent = 'Жүктелуде…'; $('#dErr').classList.add('hidden');
  try {
    const r = await fetch('/api/shef', { cache: 'no-store' }); const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error === 'setup' ? 'Жүйе әлі бапталмаған (Netlify: MS_TOKEN).' : 'МойСклад-тан дерек алу мүмкін болмады. Кейінірек қайталаңыз.');
    lsSet('fnix_daily', j); renderDaily();
  } catch (e) { $('#dErr').textContent = e.message; $('#dErr').classList.remove('hidden'); }
  finally { btn.disabled = false; btn.textContent = 'Жаңарту'; }
}
let dailyAsked = false;
function renderDaily() {
  const j = lsGet('fnix_daily', null);
  if (!j || !j.ok || !j.stock) { if (!dailyAsked) { dailyAsked = true; loadDaily(); } return; }
  $('#dUpd').textContent = 'Жаңартылды: ' + new Date(j.updated).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const t = j.days.find(d => d.d === j.today) || { d: j.today, almaty: {}, astana: {} };
  $('#dTodayH').textContent = 'Бүгінгі сатылым · ' + kzDate(t.d);
  $('#dToday').innerHTML = [['Алматы', t.almaty], ['Астана', t.astana]].map(([c, o]) =>
    `<div class="kpi hl"><div class="l">${c}</div><div class="v">${fmtN(osum(o))} дана</div>${dModels(o)}</div>`).join('') +
    `<div class="kpi"><div class="l">Барлығы</div><div class="v">${fmtN(osum(t.almaty) + osum(t.astana))} дана</div></div>`;
  const st = j.stock, ms = [...new Set([...Object.keys(st.almaty), ...Object.keys(st.astana)])].sort((x, y) => ((st.almaty[y] || 0) + (st.astana[y] || 0)) - ((st.almaty[x] || 0) + (st.astana[x] || 0)));
  $('#dStock').innerHTML = `<thead><tr><th>Модель</th><th class="n">Алматы</th><th class="n">Астана</th><th class="n">Барлығы</th></tr></thead><tbody>` +
    ms.map(m => { const a = st.almaty[m] || 0, s = st.astana[m] || 0; return `<tr><td>${esc(m)}</td><td class="n">${a ? fmtN(a) : '—'}</td><td class="n">${s ? fmtN(s) : '—'}</td><td class="n"><b>${fmtN(a + s)}</b></td></tr>`; }).join('') +
    `<tr><td><b>Барлығы</b></td><td class="n"><b>${fmtN(osum(st.almaty))}</b></td><td class="n"><b>${fmtN(osum(st.astana))}</b></td><td class="n"><b>${fmtN(osum(st.almaty) + osum(st.astana))}</b></td></tr></tbody>`;
  const days = j.days.filter(d => d.d < j.today).reverse();
  $('#dDays').innerHTML = `<thead><tr><th>Күні</th><th class="n">Алматы</th><th class="n">Астана</th><th class="n">Барлығы</th></tr></thead><tbody>` +
    days.map((d, i) => { const a = osum(d.almaty), s = osum(d.astana);
      return `<tr class="d-day" data-i="${i}" style="cursor:pointer${a + s ? '' : ';opacity:.5'}"><td>${kzDate(d.d)} <small class="hint">${KZ_WD[new Date(d.d + 'T00:00:00Z').getUTCDay()]}</small></td><td class="n">${fmtN(a)}</td><td class="n">${fmtN(s)}</td><td class="n"><b>${fmtN(a + s)}</b></td></tr>` +
        `<tr class="d-det hidden" data-d="${i}"><td colspan="4"><div class="d-det-grid"><div><div class="d-city">Алматы · ${fmtN(a)}</div>${dModels(d.almaty)}</div><div><div class="d-city">Астана · ${fmtN(s)}</div>${dModels(d.astana)}</div></div></td></tr>`; }).join('') + '</tbody>';
}
$('#dRef').addEventListener('click', loadDaily);
$('#dDays').addEventListener('click', e => { const tr = e.target.closest('tr.d-day'); if (tr) $(`#dDays tr.d-det[data-d="${tr.dataset.i}"]`).classList.toggle('hidden'); });

/* ================= Навигация и рендер ================= */
let current = lsGet('fnix_tab', 'kaspi');
function showTab(t) {
  if (SHEF() && t !== 'daily') { if (current !== 'daily') t = 'daily'; else { $('#stopModal').classList.remove('hidden'); $('#stopOk').focus(); return; } }
  if (WBONLY() && t !== 'wb' && t !== 'daily') { if (current !== 'wb') t = 'wb'; else { $('#stopModal').classList.remove('hidden'); $('#stopOk').focus(); return; } }
  current = t; lsSet('fnix_tab', t);
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  $('#tabs button.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  render();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
function render() {
  fillDatalists();
  ({ daily: renderDaily, wb: renderWb, plan: renderPlan, kaspi: renderKaspi, cost: renderCost, dds: renderDds, pnl: renderPnl, opt: renderOpt, trucks: renderTrucks })[current]();
}

/* ================= Вход и роли ================= */
function applyRole() {
  document.body.classList.toggle('ro', RO());
  document.body.classList.toggle('wbonly', WBONLY());
  document.body.classList.toggle('shef', SHEF());
  $('#stopSub').textContent = 'Ваш доступ — только вкладка ' + (SHEF() ? '«Күнделікті заказ»' : '«План WB»') + '.';
  if (WBONLY() && current !== 'wb' && current !== 'daily') showTab('wb');
  const b = $('#roleBadge');
  b.textContent = whoAmI(); b.classList.toggle('hidden', !(remote || SHEF()) || !authed());
  $('#logoutBtn').classList.toggle('hidden', !(remote || SHEF()) || !authed());
}
$('#logoutBtn').addEventListener('click', () => {
  if (outbox.length && !confirm(`Не все изменения дошли до Google (${outbox.length}). Всё равно выйти?`)) return;
  ['fnix_pin', 'fnix_user', 'fnix_role', 'fnix_state', 'fnix_outbox'].forEach(k => { try { localStorage.removeItem(k); } catch { } });
  location.reload();
});
function showLogin(msg = '') { $('#login').classList.remove('hidden'); $('#loginErr').textContent = msg; $('#pinInput').focus(); }
$('#stopOk').addEventListener('click', () => $('#stopModal').classList.add('hidden'));
$('#stopModal').addEventListener('click', e => { if (e.target.id === 'stopModal') $('#stopModal').classList.add('hidden'); });
$('#loginUsers').innerHTML = (CFG.WB_USERS || []).map(n => `<button type="button" data-user="${esc(n)}">${esc(n)}</button>`).join('');
$('#loginUsers').addEventListener('click', async e => {
  const b = e.target.closest('[data-user]'); if (!b) return;
  pin = ''; user = b.dataset.user; $('#loginErr').textContent = 'Вход…';
  try { const ok = await loadRemote(); if (ok !== false) { lsSet('fnix_user', user); lsSet(LS.pin, ''); $('#login').classList.add('hidden'); applyRole(); showTab('wb'); toast('Здравствуйте, ' + user + '!'); } }
  catch { $('#loginErr').textContent = 'Нет связи с Google. Проверьте интернет.'; }
});
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault(); pin = $('#pinInput').value.trim(); if (!pin) return; user = '';
  if (await isShefPin(pin)) {
    pin = ''; user = 'Калихан'; role = 'shef';
    lsSet(LS.pin, ''); lsSet('fnix_user', user); lsSet('fnix_role', role);
    $('#login').classList.add('hidden'); applyRole(); showTab('daily'); toast('Сәлеметсіз бе, Калихан!'); return;
  }
  $('#loginErr').textContent = 'Проверяю…';
  try { const ok = await loadRemote(); if (ok !== false) { lsSet(LS.pin, pin); lsSet('fnix_user', ''); $('#login').classList.add('hidden'); applyRole(); toast('Вход: ' + whoAmI().toLowerCase()); } }
  catch { $('#loginErr').textContent = 'Нет связи с Google. Проверьте интернет.'; }
});

async function isShefPin(p) {
  const d = String(p).replace(/\D/g, '');
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('fnix-shef:' + d)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('') === SHEF_PIN_HASH; }
  catch { return false; }
}

/* ================= Старт ================= */
const cached = lsGet(LS.state, null);
if (cached) Object.keys(S).forEach(k => S[k] = normalize(k, cached[k]));
applyRole();
showTab(current);
if (SHEF()) { if (!authed()) showLogin(); }
else if (!remote) syncStatus();
else if (!authed()) showLogin();
else loadRemote().catch(() => syncStatus());
window.addEventListener('online', flush);

/* ================= Снег ================= */
(function snow() {
  const c = $('#snow'), x = c.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w, h, flakes = [];
  const resize = () => { w = c.width = innerWidth * devicePixelRatio; h = c.height = innerHeight * devicePixelRatio; };
  resize(); addEventListener('resize', resize);
  const N = reduce ? 40 : Math.min(160, Math.round(innerWidth / 9));
  for (let i = 0; i < N; i++) flakes.push({ x: Math.random() * w, y: Math.random() * h, r: (Math.random() * 2.2 + .6) * devicePixelRatio, s: Math.random() * .8 + .3, d: Math.random() * Math.PI * 2, o: Math.random() * .6 + .3 });
  function draw() {
    x.clearRect(0, 0, w, h);
    flakes.forEach(f => {
      x.beginPath(); x.arc(f.x, f.y, f.r, 0, 7); x.fillStyle = `rgba(255,255,255,${f.o})`; x.fill();
      if (!reduce) { f.y += f.s * devicePixelRatio; f.d += .01; f.x += Math.sin(f.d) * .4 * devicePixelRatio;
        if (f.y > h + 5) { f.y = -5; f.x = Math.random() * w; } if (f.x > w + 5) f.x = -5; if (f.x < -5) f.x = w + 5; }
    });
    if (!reduce) requestAnimationFrame(draw);
  }
  draw();
})();
})();
