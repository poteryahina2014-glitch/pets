// Темы Питомцев: «Ветпаспорт» светлая (style.css) и тёмная (здесь) + общие из themes.js. Загружается до страницы — без мигания.
// themes.js — общий файл приложений, его не меняем: тёмная добавляется к набору отсюда.
// Пока тему не выбрали — светлая, за телефоном не меняется (решение Юли 25.12.2026).
(() => {
  const T = Themes.THEMES, rest = { ...T }, root = document.documentElement;
  Object.keys(T).forEach(k => delete T[k]);
  // порядок цветов — Themes.VARS
  T.dark = ['Тёмная', '#132753', true, '#0e1420 #182133 #212c42 #e8edf7 #a0adc4 #33405a #f0cd76 #1d1806 #3a3a35 #f0b44a #3a2b10 #ffd68a #6fcfa4 #16342b #ff8078 #431d20'];
  Object.assign(T, rest);
  // полоска телефона над приложением — цвета обложки
  const bar = () => { const m = document.querySelector('meta[name="theme-color"]'), c = getComputedStyle(root).getPropertyValue('--band').trim(); if (m && c) m.content = c; };
  new MutationObserver(bar).observe(root, { attributes: true, attributeFilter: ['data-palette'] });
  Themes.init({ key: 'pets_theme', own: ['Светлая', '#1d3a78'] });
})();
