// Цветовые темы (эскиз «Где что лежит\Эскизы\Цветовые темы 13.12.html»). ОБЩИЙ ФАЙЛ: один и тот же во всех приложениях,
// где он есть (как errlog.js) — правка копируется во все, иначе коммит не пройдёт.
// Набор тем один на все приложения; у каждого приложения своя «родная» тема — его style.css как есть
// (со светлой/тёмной по телефону) — и свой выбор, который хранится в аккаунте (user_metadata[key]),
// поэтому на телефоне и компьютере тема одна.
// Новая тема — одна строка в THEMES: название, цвет кружка, тёмная ли, 16 цветов в порядке VARS.
// Цвета темы называются как в «Где что лежит» (VARS). У приложения другие имена — alias: {'<его имя>': '<имя из VARS>'},
// например Корзинка {need:'warn', 'need-bg':'warn-bg', 'need-ink':'warn-ink'}.
// Приложение: Themes.init({key:'gde_theme', own:['Кофейная', '<фон кружка>'], alias:{…}}) — до входа (тема из памяти устройства, без мигания);
// Themes.fromUser(user) — после входа; Themes.picker() — кружки для ⚙; Themes.wire(root, sb, onFail) — щелчки по ним.
(function () {
  const VARS = 'bg surface surface-2 ink muted line accent accent-ink accent-soft warn warn-bg warn-ink ok ok-bg danger danger-bg'.split(' ');
  const THEMES = {
    sage:  ['Шалфей',          '#7d9a68', false, '#f4f1ea #ffffff #f0f2ea #33402f #626c5a #e1e3d6 #54704a #ffffff #e3ead9 #c0703a #f8e9da #7a3f12 #3f6b3a #dfe8d3 #b03a2e #f6e2dc'],
    blue:  ['Синяя',           '#2747a6', false, '#f2f5fb #ffffff #eef2fa #1c2c4a #5d6b85 #dfe5f2 #2f56c9 #ffffff #e1e8fa #d9822b #fde9d9 #7a3d00 #1f7a5a #dff2ee #c0392b #fbe5e3'],
    night: ['Фиолетовая ночь', '#4b3a8a', true,  '#221a3d #2f2552 #382d60 #ece8ff #b3a9d6 #463a73 #b28cff #1b1433 #40336e #ffc266 #4a3a1e #ffd98a #7ad9a3 #1f3d3a #ff8f8a #4a2232'],
  };
  let KEY = 'theme', OWN = ['Родная', '#888'], ALIAS = {}, cur = 'own', metaOwn = null;
  const LS = () => 'theme:' + KEY;
  const meta = () => document.querySelector('meta[name="theme-color"]');

  function apply(k) {
    if (k !== 'own' && !THEMES[k]) k = 'own';
    cur = k;
    const st = document.documentElement.style, m = meta();
    if (m && metaOwn === null) metaOwn = m.content;
    VARS.concat(Object.keys(ALIAS)).forEach(v => st.removeProperty('--' + v));
    st.removeProperty('--shadow'); st.removeProperty('color-scheme');
    if (k === 'own') { if (m) m.content = metaOwn; }
    else {
      const [, dot, dark, cs] = THEMES[k];
      const col = {}; cs.split(' ').forEach((c, i) => { col[VARS[i]] = c; st.setProperty('--' + VARS[i], c); });
      Object.entries(ALIAS).forEach(([a, v]) => st.setProperty('--' + a, col[v]));
      if (dark) { st.setProperty('--shadow', '0 1px 2px rgba(0,0,0,.3)'); st.setProperty('color-scheme', 'dark'); }
      if (m) m.content = dot;
    }
    document.documentElement.dataset.palette = k;
    document.querySelectorAll('.thm button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.th === k)));
    const n = document.querySelector('.thm-name'); if (n) n.textContent = name(k);
  }
  const name = k => (k === 'own' ? OWN[0] : THEMES[k][0]);
  const list = () => [['own', OWN[0], OWN[1]], ...Object.entries(THEMES).map(([k, t]) => [k, t[0], t[1]])];
  function remember(k) { try { localStorage.setItem(LS(), k); } catch (e) {} }

  window.Themes = {
    VARS, THEMES, list, apply, current: () => cur,
    init(o) {
      KEY = o.key; OWN = o.own; ALIAS = o.alias || {};
      let k = 'own'; try { k = localStorage.getItem(LS()) || 'own'; } catch (e) {}
      apply(k);
    },
    fromUser(user) {
      const k = user && user.user_metadata && user.user_metadata[KEY];
      if (k && k !== cur && (k === 'own' || THEMES[k])) { apply(k); remember(k); }
    },
    picker() {
      return `<div class="thm" role="group" aria-label="Тема">${list().map(([k, n, dot]) =>
        `<button type="button" data-th="${k}" title="${n}" aria-label="${n}" aria-pressed="${k === cur}" style="background:${dot}"></button>`).join('')}</div>
        <span class="thm-name">${name(cur)}</span>`;
    },
    // щелчок — тема сразу на экране и в памяти устройства, потом в аккаунте; не сохранилось в аккаунте — onFail()
    wire(root, sb, onFail) {
      root.querySelectorAll('.thm button').forEach(b => b.onclick = async () => {
        const k = b.dataset.th; if (k === cur) return;
        apply(k); remember(k);
        try { const { error } = await sb.auth.updateUser({ data: { [KEY]: k } }); if (error) throw error; }
        catch (e) { console.error(e); if (onFail) onFail(); }
      });
    },
  };
})();
