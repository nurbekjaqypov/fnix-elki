/**
 * МойСклад → эта Google Таблица.
 * Вкладки «Астана елки Каспи» и «Елки Каспи»: остаток на дату начала и продажи (списания) по дням.
 *
 * Установка (один раз):
 *  1. В таблице: Расширения → Apps Script → удалить всё → вставить этот код → Сохранить.
 *  2. Сверху выбрать функцию «обновить» → Выполнить → разрешить доступ.
 *  3. Готово. Дальше обновлять из таблицы: меню «МойСклад» → «Обновить».
 *     Чтобы обновлялось само каждый час: меню «МойСклад» → «Обновлять каждый час».
 */
var MS_TOKEN = 'ВСТАВЬТЕ_ТОКЕН_МОЙСКЛАД';
var FROM = '2026-12-05';                 // с какой даты считать продажи
var SHEETS = [
  { tab: 'Астана елки Каспи', kind: 'astana' },
  { tab: 'Елки Каспи', kind: 'kaspi' }
];
var API = 'https://api.moysklad.ru/api/remap/1.2';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('МойСклад')
    .addItem('Обновить', 'обновить')
    .addItem('Обновлять каждый час', 'включитьАвтообновление')
    .addToUi();
}

function включитьАвтообновление() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'обновить') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('обновить').timeBased().everyHours(1).create();
  SpreadsheetApp.getActive().toast('Таблица будет обновляться каждый час');
}

function ms_(path) {
  var r = UrlFetchApp.fetch(API + path, {
    headers: { Authorization: 'Bearer ' + MS_TOKEN, 'Accept-Encoding': 'gzip' },
    muteHttpExceptions: true
  });
  var j = {}; try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (r.getResponseCode() >= 300) throw new Error((j.errors || []).map(function (e) { return e.error; }).join('; ') || ('HTTP ' + r.getResponseCode()));
  return j;
}
function all_(path) {
  var out = [], off = 0;
  while (true) {
    var j = ms_(path + (path.indexOf('?') >= 0 ? '&' : '?') + 'limit=100&offset=' + off);
    out = out.concat(j.rows || []); off += 100;
    if (!j.meta || off >= (j.meta.size || 0) || off > 5000) break;
  }
  return out;
}
function low_(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е'); }
function pickStore_(stores, kind) {
  var el = function (s) { return /ел(ка|ки|к)/.test(low_(s.name)); };
  var kas = function (s) { return /каспи|kaspi/.test(low_(s.name)); };
  var ast = function (s) { return /астан/.test(low_(s.name)); };
  if (kind === 'astana') return stores.filter(function (s) { return el(s) && ast(s) && kas(s); })[0] || stores.filter(function (s) { return el(s) && ast(s); })[0];
  return stores.filter(function (s) { return el(s) && kas(s) && !ast(s); })[0];
}
function dm_(d) { return d.slice(8, 10) + '.' + d.slice(5, 7); }

function обновить() {
  var ss = SpreadsheetApp.getActive();
  var stores = all_('/entity/store');
  SHEETS.forEach(function (cfg) {
    var sh = ss.getSheetByName(cfg.tab) || ss.insertSheet(cfg.tab);
    sh.clear();
    var store = pickStore_(stores, cfg.kind);
    if (!store) { sh.getRange(1, 1).setValue('Склад не найден. Склады в МойСклад: ' + stores.map(function (s) { return s.name; }).join(' | ')); return; }
    var href = store.meta.href, enc = encodeURIComponent;
    var stock0 = all_('/report/stock/all?filter=' + enc('store=' + href + ';stockMode=nonEmpty;moment=' + FROM + ' 00:00:00'));
    var stockNow = all_('/report/stock/all?filter=' + enc('store=' + href + ';stockMode=nonEmpty'));
    var flt = enc('store=' + href + ';moment>=' + FROM + ' 00:00:00');
    var losses = all_('/entity/loss?filter=' + flt + '&expand=positions.assortment');
    var demands = all_('/entity/demand?filter=' + flt + '&expand=positions.assortment');

    var items = {};
    var it = function (name, code) { if (!items[name]) items[name] = { code: code || '', s0: 0, now: 0, days: {}, dem: 0 }; if (!items[name].code && code) items[name].code = code; return items[name]; };
    stock0.forEach(function (r) { if (r.stock) it(r.name, r.code || r.article).s0 = r.stock; });
    stockNow.forEach(function (r) { if (r.stock) it(r.name, r.code || r.article).now = r.stock; });
    var dayset = {};
    losses.forEach(function (d) {
      var day = String(d.moment).slice(0, 10); dayset[day] = 1;
      ((d.positions || {}).rows || []).forEach(function (p) { var a = p.assortment || {}; var x = it(a.name || '?', a.code || a.article); x.days[day] = (x.days[day] || 0) + (p.quantity || 0); });
    });
    demands.forEach(function (d) { ((d.positions || {}).rows || []).forEach(function (p) { var a = p.assortment || {}; it(a.name || '?', a.code || a.article).dem += p.quantity || 0; }); });

    var today = Utilities.formatDate(new Date(), 'Asia/Almaty', 'yyyy-MM-dd');
    var dl = [], d = new Date(FROM + 'T00:00:00Z');
    while (d.toISOString().slice(0, 10) <= today) { dl.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
    Object.keys(dayset).forEach(function (x) { if (/^\d{4}-\d{2}-\d{2}$/.test(x) && dl.indexOf(x) < 0) dl.push(x); }); dl.sort();

    var names = Object.keys(items).filter(function (n) { var x = items[n]; return x.s0 || x.now || Object.keys(x.days).length || x.dem; }).sort(function (a, b) { return a.localeCompare(b, 'ru'); });
    var showDem = names.some(function (n) { return items[n].dem; });
    var head = ['Товар', 'Код', 'Остаток на ' + dm_(FROM)].concat(dl.map(function (x) { return 'Продано ' + dm_(x); }), ['Итого продано', 'Остаток расчётный', 'Остаток сейчас (МойСклад)']);
    if (showDem) head.push('Отгрузки (для сверки)');
    var W = head.length, rows = [], n0 = 3;  // данные с 3-й строки
    names.forEach(function (n, i) {
      var x = items[n], r = n0 + i;
      var row = [n, x.code, x.s0].concat(dl.map(function (dd) { return x.days[dd] || 0; }));
      var c1 = colA1_(4), c2 = colA1_(3 + dl.length), cs = colA1_(3);
      row.push('=SUM(' + c1 + r + ':' + c2 + r + ')');
      row.push('=' + cs + r + '-' + colA1_(4 + dl.length) + r);
      row.push(x.now); if (showDem) row.push(x.dem);
      rows.push(row);
    });
    var last = n0 + names.length - 1, tot = ['ИТОГО', ''];
    for (var c = 3; c <= W; c++) tot.push(names.length ? '=SUM(' + colA1_(c) + n0 + ':' + colA1_(c) + last + ')' : 0);
    rows.push(tot);

    sh.getRange(1, 1, 1, 3).setValues([['Склад: ' + store.name, 'Обновлено: ' + Utilities.formatDate(new Date(), 'Asia/Almaty', 'dd.MM.yyyy HH:mm'), 'Продажи = списания МойСклад']]);
    sh.getRange(2, 1, 1, W).setValues([head]).setFontWeight('bold').setBackground('#d9ead3').setWrap(true);
    sh.getRange(n0, 1, rows.length, W).setValues(rows);
    sh.getRange(n0 + rows.length - 1, 1, 1, W).setFontWeight('bold').setBackground('#f3f3f3');
    sh.setFrozenRows(2); sh.setFrozenColumns(1); sh.setColumnWidth(1, 280);
  });
  ss.toast('Данные из МойСклад обновлены');
}
function colA1_(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
