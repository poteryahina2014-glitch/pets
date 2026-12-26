// Плавность «Питомцев» (образец — motion.js «Где что лежит»): выделение вкладки переезжает, экран въезжает,
// строки переезжают на новые места, окно открывается из картинки или значка, картинки и сообщения появляются мягко.
// app.js каждый раз рисует экран заново: before() запоминает, где что стояло, after() двигает новое со старого места.
// Нажатий движение не держит; ошибка здесь не мешает записи данных (safe внизу); анимация в системе выключена — движения нет.
window.MO = (() => {
  const EASE = "cubic-bezier(.22,.8,.3,1)";
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const moves = () => !calm.matches && !document.hidden;
  const near = r => r.width > 0 && r.bottom > -100 && r.top < innerHeight + 100;
  const TABS = ["today", "health", "weight", "food", "profile"];
  const go = (el, k, duration, o) => el.animate(k, { duration, easing: EASE, ...o });

  // ---------- выделение вкладки: плашка едет, пока едет — своего фона у кнопки нет ----------
  const BARS = [[".tabs", "button"], ["#main .seg.h", "button"], ["#main .chart .seg", "button"], ["#petSwitch", "button"]];
  const live = []; // едущая плашка каждого ряда
  const boxOf = b => ({ x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight });
  const pressed = ([bar, b]) => { const e = document.querySelector(`${bar} ${b}[aria-pressed="true"]`); return e && e.offsetWidth ? e : null; };
  function barsNow() {
    return BARS.map((b, n) => {
      if (live[n]) { // посреди движения — откуда она сейчас
        const s = live[n].s, a = s.getBoundingClientRect(), p = s.parentElement && s.parentElement.getBoundingClientRect(), q = s.parentElement;
        if (p) return { x: a.left - p.left - q.clientLeft + q.scrollLeft, y: a.top - p.top - q.clientTop + q.scrollTop, w: a.width, h: a.height };
      }
      const e = pressed(b); return e && boxOf(e);
    });
  }
  function slide(n, bar, b, o) {
    if (live[n]) live[n].end();
    const t = boxOf(b); if (!o || Math.abs(o.x - t.x) + Math.abs(o.y - t.y) < 2) return;
    const s = document.createElement("i"), css = getComputedStyle(b); s.className = "slider"; s.setAttribute("aria-hidden", "true");
    Object.assign(s.style, { width: t.w + "px", height: t.h + "px", transform: `translate(${t.x}px,${t.y}px)`, borderRadius: css.borderRadius, background: css.backgroundColor, border: css.border });
    b.style.background = "none"; b.style.borderColor = "transparent"; bar.prepend(s);
    const me = live[n] = { s, end() { s.remove(); b.style.background = b.style.borderColor = ""; if (live[n] === me) live[n] = null; } };
    setTimeout(me.end, 200);
    go(s, [{ transform: `translate(${o.x}px,${o.y}px)`, width: o.w + "px", height: o.h + "px" }, {}], 200);
  }
  // переключатель внутри окна или первой карточки: нажатую меняют прямо в щелчке
  let seg = null;
  document.addEventListener("click", e => {
    const bar = e.target.closest && e.target.closest(".modal .seg, .acard .seg"), b = bar && bar.querySelector('[aria-pressed="true"]');
    seg = b ? { bar, b, o: boxOf(b) } : null;
  }, true);
  document.addEventListener("click", () => {
    const s = seg; seg = null; if (!s || !s.bar.isConnected || !moves()) return;
    const b = s.bar.querySelector('[aria-pressed="true"]'); if (b && b !== s.b) slide(BARS.length, s.bar, b, s.o);
  });

  // ---------- кто есть кто на экране ----------
  const PARTS = ".sec,.alarm,.allgood,.card,.chart,.row,.vrow,.vx:not(.h),.ev,.step,.add,.btns,.tl,.vline,.two";
  const IDS = ["task", "done", "undo", "step", "scheme", "med", "weight", "period", "note", "visit", "go", "act", "newpet"];
  const DATA = IDS.map(k => `[data-${k}]`).join();
  const isSec = el => el.matches(".sec,.alarm");
  function idOf(el) {
    const b = el.matches(DATA) ? el : el.querySelector(DATA), k = b && IDS.find(k => b.dataset[k]);
    // отмеченное дело меняет data-done на data-undo, а строка та же
    return k ? (/^(done|undo)$/.test(k) ? "task" : k) + b.dataset[k] : el.className;
  }
  function keyed(main) {
    const m = new Map(), names = new Map();
    main.querySelectorAll(PARTS).forEach(el => {
      let k;
      if (isSec(el)) { const h = el.querySelector("h2,.sh .sn,.sh"); k = el.matches(".alarm") ? "s:alarm" : "s:" + (h ? h.firstChild.textContent.trim() : ""); names.set(el, k); }
      else {
        const s = el.parentElement.closest(".sec,.alarm"), n = s ? names.get(s) : "";
        k = (n === "s:alarm" ? "s:Сегодня" : n) + ":" + el.classList[0] + ":" + idOf(el); // просроченное, как отметят, едет в «Сегодня»
      }
      if (!m.has(k)) m.set(k, el);
    });
    return m;
  }
  const over = el => el.parentElement && el.parentElement.closest(PARTS);

  // ---------- до и после рисования ----------
  let last = null, from = null, movingT = 0;
  // картинка или значок строки, на которую нажали, — оттуда откроется окно
  document.addEventListener("click", e => {
    const r = e.target.closest && e.target.closest(".pp,.row,.ev,.card"), p = r && (r.matches(".pp") ? r : r.querySelector(".pic,.ic"));
    from = p ? { r: p.getBoundingClientRect(), t: Date.now() } : null;
  }, true);
  const fresh = () => from && Date.now() - from.t < 600 ? from : null;

  const tick = el => { const c = el.matches(".row,.step") && el.querySelector(".ck,.dot"); return c ? c.matches(".ck.on,.step.done .dot") : null; };

  function before(main) {
    if (!moves()) return null;
    const w = { bars: barsNow(), at: new Map(), cnt: [...document.querySelectorAll(".cnt")].map(c => c.textContent) };
    keyed(main).forEach((el, k) => {
      const r = el.getBoundingClientRect();
      if (near(r)) w.at.set(k, { r, el, cls: el.parentElement.className, on: tick(el) });
    });
    return w;
  }
  function after(main, w, ctx) {
    const was = last; last = ctx;
    if (!w || !was || !moves()) return;
    BARS.forEach((b, n) => { const e = pressed(b); if (e) slide(n, document.querySelector(b[0]), e, w.bars[n]); else if (live[n]) live[n].end(); });
    document.querySelectorAll(".tabs .cnt").forEach((c, n) => { if (c.textContent !== w.cnt[n]) go(c, [{ transform: "scale(1.35)" }, {}], 200); });
    if (ctx.typing) return; // набирают в поиске — экран не двигается
    if (was.pet !== ctx.pet || was.tab !== ctx.tab || was.sheet !== ctx.sheet) {
      const d = was.sheet !== ctx.sheet ? (ctx.sheet ? 1 : -1) : was.tab !== ctx.tab ? TABS.indexOf(ctx.tab) - TABS.indexOf(was.tab) : ctx.pet - was.pet;
      return enter([...main.children], d);
    }
    if (ctx.sheet) return; // «Срочно», сводка, «Потерялся» — на месте
    if (ctx.tab === "health" && was.htab !== ctx.htab) {
      const bs = [...main.querySelectorAll(".seg.h button")].map(b => b.dataset.htab);
      return enter([...main.children].filter(x => !x.matches(".seg.h")), bs.indexOf(ctx.htab) - bs.indexOf(was.htab));
    }
    if (was.range !== ctx.range) { const g = main.querySelector(".chart svg"); if (g) go(g, [{ opacity: 0 }, {}], 200); }
    const now = keyed(main), rects = new Map(), shift = new Map(), fades = new Set(); let moved = false;
    now.forEach((el, k) => rects.set(k, el.getBoundingClientRect()));
    const from0 = (k, r) => { const o = w.at.get(k); if (!o) return null; const d = [o.r.left - r.left, o.r.top - r.top]; return Math.hypot(...d) < 900 ? d : null; };
    const move = (el, x, y) => { if (Math.hypot(x, y) > 3) { moved = true; go(el, [{ transform: `translate(${x}px,${y}px)` }, { transform: "none" }], 240); } };
    now.forEach((el, k) => { // сверху вниз: раздел едет целиком, строка — относительно него
      const r = rects.get(k), up = over(el), [px, py] = shift.get(up) || [0, 0], o = w.at.get(k), d = near(r) && from0(k, r);
      shift.set(el, [px, py]);
      if (!near(r)) return;
      if (!d) { if (!isSec(el) && !fades.has(up)) go(el, [{ opacity: 0 }, {}], 180); if (!isSec(el)) fades.add(el); return; }
      if (Math.hypot(d[0] - px, d[1] - py) > 3) { move(el, d[0] - px, d[1] - py); shift.set(el, d); }
      const on = tick(el); if (o.on !== null && on !== null && o.on !== on) go(el.querySelector(".ck,.dot"), [{ transform: "scale(1.25)" }, {}], 180);
    });
    if (moved) { main.classList.add("moving"); clearTimeout(movingT); movingT = setTimeout(() => main.classList.remove("moving"), 250); }
    const gone = new Set(); let n = 0;
    w.at.forEach((o, k) => { // часть ушедшей карточки тает вместе с ней
      if (now.has(k) || isSec(o.el)) return; const up = over(o.el); gone.add(o.el); if (!gone.has(up) && n++ < 14) melt.push(o);
    });
    melt.splice(0).forEach(ghost);
  }
  const melt = [];
  // въезжает содержимое, а не сам экран: кнопки «Сохранить / Отправить» внизу телефона (.zag) стоят на месте
  function enter(els, d) {
    from = null;
    els.forEach(el => el.matches(".zag") || go(el, [{ transform: `translateX(${d < 0 ? -32 : 32}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], 200));
  }

  // ушедшая строка тает на своём месте, остальные съезжаются
  const plain = root => { root.querySelectorAll("*").forEach(x => [...x.attributes].forEach(a => { if (/^(id|name|for|data-)/.test(a.name)) x.removeAttribute(a.name); })); root.inert = true; root.setAttribute("aria-hidden", "true"); return root; };
  function ghost(o) {
    const g = document.createElement("div"); g.className = o.cls + " melt"; g.append(o.el); plain(g);
    Object.assign(g.style, { left: o.r.left + "px", top: o.r.top + "px", width: o.r.width + "px", height: o.r.height + "px" });
    document.body.append(g); bye(g, [{}, { opacity: 0, transform: "scale(.96)" }], 160);
  }
  function bye(el, k, duration) {
    setTimeout(() => el.remove(), duration); // не по концу анимации: в свёрнутом окне она стоит
    el.animate(k, { duration, easing: "ease-out", fill: "forwards" });
  }
  // ---------- окна ----------
  function opened(ov, m, again) {
    const f = fresh(); from = null; hurry();
    if (!moves()) return;
    if (again) return void go(m, [{ opacity: .3 }, {}], 160);
    go(ov, [{ backgroundColor: "rgba(0,0,0,0)" }, {}], 200);
    if (f) { // запись — из своей картинки
      const r = m.getBoundingClientRect(); m.style.transformOrigin = `${f.r.left + f.r.width / 2 - r.left}px ${f.r.top + f.r.height / 2 - r.top}px`;
      go(m, [{ opacity: 0, transform: "scale(.8)" }, { opacity: 1, transform: "none" }], 260);
    } else go(m, [{ opacity: 0, transform: "translateY(48px)" }, { opacity: 1, transform: "none" }], 260);
  }
  const hurry = () => document.querySelectorAll(".leaving").forEach(x => x.remove()); // открывают новое — прежнее уже не тает
  // уходит копия окна, само окно убрано сразу: под копией всё нажимается
  function closed(ov) {
    if (!ov || !moves()) return;
    const c = ov.cloneNode(true), a = ov.querySelectorAll("input,select,textarea"), y = ov.firstChild.scrollTop;
    c.querySelectorAll("input,select,textarea").forEach((x, n) => { if (x.type !== "file") x.value = a[n].value; x.checked = a[n].checked; x.autofocus = false; });
    plain(c).classList.add("leaving"); document.body.append(c); c.firstChild.scrollTop = y;
    bye(c, [{}, { backgroundColor: "rgba(0,0,0,0)" }], 190);
    go(c.firstChild, [{}, { opacity: 0, transform: "translateY(48px)" }], 190, { easing: "ease-in", fill: "forwards" });
  }
  // документ на весь экран: растёт из 📄; уходит сам просмотр, а не копия — картинку в нём уже нельзя загрузить снова
  function viewed(el) {
    const f = fresh(); from = null; hurry(); if (!moves()) return;
    if (f) el.style.transformOrigin = `${f.r.left + f.r.width / 2}px ${f.r.top + f.r.height / 2}px`;
    go(el, [{ opacity: 0, transform: f ? "scale(.8)" : "translateY(48px)" }, { opacity: 1, transform: "none" }], 260);
  }
  function unviewed(el) {
    if (!moves()) return el.remove();
    plain(el).classList.add("leaving"); bye(el, [{}, { opacity: 0, transform: "scale(.94)" }], 190);
  }
  // картинка появляется, когда загрузилась
  function pic(im) {
    if (!im || !moves()) return; const show = () => { if (moves()) go(im, [{ opacity: 0 }, {}], 220); };
    if (im.complete) show(); else im.addEventListener("load", show, { once: true });
  }

  // ---------- сообщение: на телефоне сверху, на компьютере снизу ----------
  const dy = () => innerWidth <= 760 ? -6 : 10;
  function toastIn(el, isNew) {
    if (el._bye) { el._bye.cancel(); el._bye = null; isNew = true; }
    if (isNew && moves()) go(el, [{ opacity: 0, transform: `translate(-50%,${dy()}px)` }, { opacity: 1, transform: "translate(-50%,0)" }], 180);
  }
  function toastOut(el) {
    if (!moves()) return el.remove();
    const a = el._bye = el.animate([{}, { opacity: 0, transform: `translate(-50%,${dy()}px)` }], { duration: 160, easing: "ease-out", fill: "forwards" });
    setTimeout(() => { if (el._bye === a) el.remove(); }, 160);
  }

  const safe = f => (...a) => { try { return f(...a); } catch (e) { console.error(e); return null; } };
  return { before: safe(before), after: safe(after), opened: safe(opened), closed: safe(closed), viewed: safe(viewed), unviewed: safe(unviewed), pic: safe(pic), toastIn: safe(toastIn), toastOut: safe(toastOut) };
})();
