// Адрес веб-приложения Google Apps Script (Развернуть → Веб-приложение → URL).
// Пока пусто, сайт работает в локальном режиме и хранит данные только в этом браузере.
window.CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbxcViureBiW6OZHWny20G7Wpl1E_-ry1CwNu5V4mUHcalkxykajc1oGyoQ2TQGCJ31K/exec',
  KASPI_COMMISSION: 0.12,        // комиссия Kaspi
  TAX_RATE: 0.03,
  WB_USERS: ['Даурен', 'Амир', 'Асылбек'],   // входят по имени без пароля, доступ только к «План WB»                // налог по упрощённой декларации — % с выручки (дохода)
  TREE_CATEGORY: 'Новогодние елки'
};
