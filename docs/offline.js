// Работа без интернета (22.12.2026). ОБЩИЙ файл приложений (Задачи, Корзинка, Где что лежит, Питомцы): правишь — положи одинаковый во все.
// Общий механизм — здесь, особенности приложения — в cfg (offline-<приложение>.js). Грузится перед app.js.
//
// Как устроено. app.js работает с базой через обёртку OFF.client(...) — те же from()/rpc()/auth.
// • Снимок: после каждой удачной загрузки данные лежат в IndexedDB; без связи запросы отвечают из него.
// • Очередь: каждая запись в свои таблицы (cfg.queue) СНАЧАЛА ложится в IndexedDB, потом отправляется и убирается,
//   только когда база ответила. Связь пропала посередине — запись осталась и уйдёт позже.
// • Повтор не удваивает: номер новой строки придумывает устройство; отметки идут с номером (offline_op, 040_offline.sql).
// • Спор: отложенная правка сравнивает поле с тем, что было на экране (base). Поле никто не трогал — пишем;
//   трогали — побеждает более новая правка (updated_at). Не спрашиваем (решение Юли).
// • Остальные таблицы без связи не пишутся: честная ошибка «Нет связи».
//
// cfg. Нужно всем: store (своё у каждого приложения — адрес сайта общий), url, key, uid(), say(текст), reload(),
//   tables (на что накладывается очередь), queue {таблица: [insert, update, delete]}, byId (правки построчно, со сравнением),
//   defaults {таблица: {…}} — значения базы для новой строки, touch(таблица, было, стало, t, op) — триггеры (t — все таблицы: триггер может менять и другие), drop(t, таблица, ids) — удаление.
//   По желанию: links — столбцы-ссылки на другие строки (ждать, пока та строка не отправлена);
//   also(op) — номера строк, которые появятся от этой операции в других таблицах: отметка на них ждёт, пока операция не принята;
//   merge {таблица: {столбец: (base, моё, чужое) => общее}} — списки внутри строки, чтобы при споре не терялось добавленное.
//   Только если есть отметки функциями базы: marks {функция: имя}, mark(fn, args, t) — поля операции (task — строка),
//   call(op) — [функция, аргументы] с номером операции, rpc(t, op, logId) — посчитать на месте, wake(set, calls) — «разбудить следующие».
const OFF = (() => {
  const READ_MS = 20000, WRITE_MS = 12000, PROBE_MS = 5000, EVERY_MS = 20000, NOW_MS = 15000;
  const LOCAL_LOG = 8e15; // номера строк истории, придуманные здесь: больше любых настоящих
  let cfg = {}, real = null;
  let off = false, started = false, live = false, // live — на экране свежее из базы: только тогда правку можно слать без сравнения
     snap = null, ver = 0, made = 0, syncing = null, told = false;
  const fresh = new Set();   // сделаны при связи: первую отправку ждёт тот, кто сохранял
  const tried = new Set();   // уже отправляли (ответа могло не быть)
  const stuck = new Map();   // база отказала: номер → почему; пробуем снова при следующем запуске
  const results = new Map(); // ответы базы для ждущих
  const noKids = new Set();  // отметка оказалась лишней — «Следом» за ней не будить

  const uid = () => cfg.uid();
  const copy = x => (x == null ? x : structuredClone(x));
  const errOff = (message = 'Нет связи — это сохранится только с интернетом') => ({ data: null, error: { message, offline: true, details: '', code: '' }, status: 0 });
  const isNet = r => !!r.error && (r.error.offline || [401, 408, 429, 502, 503, 504].includes(r.status)
    || /TM_OFFLINE|failed to fetch|networkerror|load failed|network request|abort/i.test(r.error.message || ''));

  // ---------- хранилище на устройстве ----------
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open(cfg.store, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('q', { keyPath: 'seq', autoIncrement: true }); r.result.createObjectStore('snap'); };
    r.onsuccess = () => { r.result.onclose = () => { dbp = null; }; ok(r.result); };
    r.onerror = () => no(r.error);
  }).catch(e => { dbp = null; throw e; }));
  async function idb(store, mode, fn) {
    const db = await open();
    return new Promise((ok, no) => {
      const tx = db.transaction(store, mode, { durability: store === 'q' ? 'strict' : 'default' }); // очередь — сразу на диск: свет могут выключить
      const rq = fn(tx.objectStore(store));
      tx.oncomplete = () => ok(rq && rq.result);
      tx.onabort = tx.onerror = () => no(tx.error);
    });
  }
  // не читается хранилище — очереди нет; о несохранённом честно скажет write()
  const pend = async () => { try { return (await idb('q', 'readonly', s => s.getAll())).filter(o => o.uid === uid()); } catch (e) { return []; } };

  // ---------- снимок ----------
  async function base() {
    if (snap && snap.uid === uid()) return snap.tables;
    try { snap = await idb('snap', 'readonly', s => s.get(uid())); } catch (e) { snap = null; }
    if (!snap) snap = { uid: uid(), at: 0, tables: {} };
    return snap.tables;
  }
  let saveT = 0;
  const saveSnap = () => { clearTimeout(saveT); saveT = 0; const s = snap; return s && s.at ? idb('snap', 'readwrite', o => o.put(s, s.uid)).catch(() => { }) : null; };
  // v — OFF.ver() перед загрузкой: пока грузили, что-то отправили — такой снимок уже старый, не берём
  function put(tables, v) {
    if (off) return;
    live = true;
    if (v !== ver) return;
    const t = {};
    for (const k in tables) if (tables[k]) t[k] = copy(tables[k]); else if (snap && snap.uid === uid() && snap.tables[k]) t[k] = snap.tables[k];
    snap = { uid: uid(), at: Date.now(), tables: t };
    saveSnap();
  }
  // Таблицы с наложенной очередью: src — что загрузили сейчас (остальное — из снимка)
  async function laid(src = {}, ops) {
    ops = ops || await pend();
    const b = await base(), t = {};
    for (const k of cfg.tables) t[k] = (src[k] || b[k] || []).map(r => ({ ...r }));
    for (const o of ops) apply(t, o);
    return t;
  }

  // Изменение с другого устройства (realtime) — и в снимок, иначе без связи покажется старое
  async function got(table, id, row) {
    const t = await base(), rows = t[table];
    if (!rows || !snap.at) return;
    const i = rows.findIndex(r => r.id === id);
    if (!row) { if (i >= 0) cfg.drop(t, table, [id]); } else if (i >= 0) rows[i] = { ...rows[i], ...row }; else rows.push({ ...row });
    clearTimeout(saveT); saveT = setTimeout(saveSnap, 300);
  }

  // ---------- запрос, посчитанный на месте ----------
  const nul = v => (v === undefined ? null : v);
  const TEST = {
    eq: (r, [c, v]) => nul(r[c]) === v, neq: (r, [c, v]) => nul(r[c]) !== v, in: (r, [c, v]) => v.includes(r[c]), is: (r, [c, v]) => nul(r[c]) === v,
    gte: (r, [c, v]) => r[c] != null && r[c] >= v, lte: (r, [c, v]) => r[c] != null && r[c] <= v,
    gt: (r, [c, v]) => r[c] != null && r[c] > v, lt: (r, [c, v]) => r[c] != null && r[c] < v,
  }; // or() не разбираем: снимок и так содержит только то, что загрузили этим же условием
  const match = (rows, calls) => rows.filter(r => calls.every(([m, a]) => !TEST[m] || TEST[m](r, a)));
  function pick(rows, calls) {
    let out = match(rows, calls);
    const ord = calls.filter(c => c[0] === 'order').map(c => c[1]);
    if (ord.length) out = [...out].sort((a, b) => {
      for (const [c, o] of ord) {
        const x = nul(a[c]), y = nul(b[c]);
        if (x === y) continue;
        if (x === null) return 1;
        if (y === null) return -1;
        return (x < y ? -1 : 1) * (o && o.ascending === false ? -1 : 1);
      }
      return 0;
    });
    const rg = calls.find(c => c[0] === 'range'), lim = calls.find(c => c[0] === 'limit');
    if (rg) out = out.slice(rg[1][0], rg[1][1] + 1);
    if (lim) out = out.slice(0, lim[1][0]);
    out = copy(out);
    return { data: calls.some(c => c[0] === 'single' || c[0] === 'maybeSingle') ? out[0] || null : out, error: null };
  }

  // ---------- изменения на месте (то же, что сделает база) ----------
  function apply(t, op) {
    if (op.kind === 'rpc') { if (cfg.tables.every(k => t[k])) cfg.rpc(t, op, LOCAL_LOG + (op.seq || 0)); return; }
    const rows = t[op.table] || (t[op.table] = []);
    if (op.kind === 'insert') {
      const keys = rows[0] ? Object.keys(rows[0]) : [];
      for (const r of op.rows) if (!rows.some(x => x.id === r.id))
        rows.push(cfg.touch(op.table, null, { ...Object.fromEntries(keys.map(k => [k, null])), ...cfg.defaults[op.table], created_at: new Date(op.at).toISOString(), ...copy(r) }, t, op));
    } else if (op.kind === 'update') {
      if (!op.rows) { match(rows, op.calls).forEach(r => Object.assign(r, copy(op.set))); return; }
      for (const { id } of op.rows) {
        const i = rows.findIndex(x => x.id === id);
        if (i >= 0) rows[i] = cfg.touch(op.table, rows[i], { ...rows[i], ...copy(op.set) }, t, op);
      }
    } else if (op.kind === 'delete') cfg.drop(t, op.table, op.rows.map(r => r.id));
  }

  // ---------- связь ----------
  const wait = (p, ms) => { let h; return Promise.race([Promise.resolve(p).then(x => x, e => errOff(String(e && e.message || e))), new Promise(ok => { h = setTimeout(() => ok(errOff('TM_OFFLINE')), ms); })]).finally(() => clearTimeout(h)); };
  function run(table, calls, ms) {
    let b = real.from(table);
    for (const [m, a] of calls) b = b[m](...a);
    return wait(b, ms);
  }
  // fetch для supabase-js: не висеть без ответа; без подтверждённого входа в базу не ходить —
  // иначе (вход истёк, связи нет) база отвечает «пусто», и пустота затёрла бы снимок, а правки ушли бы в никуда.
  async function net(input, init = {}) {
    const url = String((input && input.url) || input), rest = /\/rest\/v1\//.test(url);
    if (!rest && !/\/auth\/v1\//.test(url)) return window.fetch(input, init);
    if (rest && new Headers(init.headers).get('Authorization') === 'Bearer ' + cfg.key) throw new TypeError('TM_OFFLINE: вход не подтверждён');
    const c = new AbortController(), h = setTimeout(() => c.abort(), READ_MS);
    if (init.signal) init.signal.addEventListener('abort', () => c.abort());
    try {
      const r = await window.fetch(input, { ...init, signal: c.signal });
      if ([502, 503, 504].includes(r.status)) throw new TypeError('TM_OFFLINE: ' + r.status);
      return r;
    } finally { clearTimeout(h); }
  }
  async function probe() {
    try {
      const r = await wait(window.fetch(cfg.url + '/auth/v1/health', { headers: { apikey: cfg.key }, cache: 'no-store' }), PROBE_MS);
      if (r.error || r.status >= 500) return false;
      const s = await wait(real.auth.getSession(), WRITE_MS); // заодно обновит истёкший вход
      return !!(s.data && s.data.session);
    } catch (e) { return false; }
  }
  function setOff(v) { if (off && !v) told = false; if (v) live = false; off = v; draw(); }
  // Проверить связь (если её не было) и отправить накопленное. Перед каждой загрузкой.
  function sync() {
    return syncing || (syncing = (async () => {
      if (off || !started) { const ok = await probe(); started = true; setOff(!ok); }
      if (!off && uid()) await flush();
    })().finally(() => { syncing = null; }));
  }
  async function wake() { // связь могла вернуться
    if (!uid() || document.hidden) return;
    if (off || (await pend()).some(o => !stuck.has(o.id))) { await sync(); if (!off) cfg.reload(); }
  }

  // ---------- отправка ----------
  let chain = Promise.resolve();
  const lock = fn => (navigator.locks ? navigator.locks.request(cfg.store, fn) : (chain = chain.then(fn, fn)));
  const refs = r => (cfg.links || []).map(k => r && r[k]).filter(Boolean);
  const touches = o => [...(o.kind === 'rpc' ? [o.task] : [...(o.rows || []).flatMap(r => [r.id, ...refs(r)]), ...refs(o.set)]), ...(cfg.also ? cfg.also(o) : [])];
  const isNow = o => live && fresh.has(o.id) && !tried.has(o.id) && Date.now() - o.at < NOW_MS;
  const flush = () => lock(async () => {
    let sent = 0;
    while (!off) {
      const all = await pend(), hold = new Set(all.filter(o => stuck.has(o.id)).flatMap(touches));
      const list = all.filter(o => !stuck.has(o.id) && !touches(o).some(id => hold.has(id)));
      if (!list.length) break;
      // правки разных строк подряд (перестановка списка) — вместе, остальное — строго по очереди
      const part = [list[0]], ids = new Set(touches(list[0]));
      if (list[0].kind === 'update' && list[0].rows) for (const o of list.slice(1, 8)) {
        if (o.kind !== 'update' || !o.rows || o.wake || touches(o).some(id => ids.has(id))) break;
        touches(o).forEach(id => ids.add(id)); part.push(o);
      }
      const answers = await Promise.all(part.map(async o => { const now = isNow(o), late = tried.has(o.id) || !fresh.has(o.id); tried.add(o.id); return [o, now, late, await send(o, now)]; }));
      for (const [o, now, late, r] of answers) {
        if (isNet(r)) { setOff(true); continue; }
        if (r.error && !now) { stuck.set(o.id, r.error.message); console.error('Не отправлено: ' + (r.error.code || '') + ' ' + o.kind); continue; }
        if (!r.error) { ver++; if (!r.skipped) { apply(await base(), o); clearTimeout(saveT); saveT = setTimeout(saveSnap, 300); } if (late) sent++; }
        if (fresh.has(o.id)) results.set(o.id, r);
        await idb('q', 'readwrite', s => s.delete(o.seq));
        if (r.skipped) await dropKids(o, all);
      }
    }
    await draw();
    if (sent) cfg.say(`Связь есть — отправлено: ${sent}`);
  });
  // отметку уже сделали на другом устройстве — «Следом», разбуженные этой отметкой здесь, не отправлять
  async function dropKids(op, all) {
    noKids.add(op.task);
    for (const o of all) if (o.seq > op.seq) {
      if (o.kind === 'rpc' && o.task === op.task) break;
      if (o.wake === op.task) await idb('q', 'readwrite', s => s.delete(o.seq));
    }
  }
  async function send(o, now) {
    if (o.kind === 'rpc') {
      const r = await wait(real.rpc(...cfg.call(o)), WRITE_MS);
      if (r.error && (r.error.code === 'PGRST202' || r.error.code === '42883')) return wait(real.rpc(o.fn, o.args), WRITE_MS); // функции с номером операции в базе ещё нет
      return r.error ? r : { data: null, error: null, skipped: r.data === 'already' || r.data === 'gone' };
    }
    if (now || !o.rows) return run(o.table, o.calls, WRITE_MS);
    if (o.kind === 'insert') {
      const add = row => fk(x => run(o.table, [['upsert', [x, { onConflict: 'id', ignoreDuplicates: true }]]], WRITE_MS), row);
      for (const r of o.rows) { const a = await add({ created_at: new Date(o.at).toISOString(), ...r }); if (a.error) return a; }
      return { data: null, error: null };
    }
    const cur = new Map();
    for (let i = 0; i < o.rows.length; i += 100) {
      const g = await run(o.table, [['select', ['*']], ['in', ['id', o.rows.slice(i, i + 100).map(r => r.id)]]], READ_MS);
      if (g.error) return g;
      g.data.forEach(r => cur.set(r.id, r));
    }
    const newer = r => Date.parse(r.updated_at || r.created_at || 0) > o.at;
    if (o.kind === 'delete') { // правили позже, чем удалили здесь, — строка остаётся
      const ids = [...cur.values()].filter(r => !newer(r)).map(r => r.id);
      for (let i = 0; i < ids.length; i += 100) { // частями: номера едут в адресе запроса
        const d = await run(o.table, [['delete', []], ['in', ['id', ids.slice(i, i + 100)]]], WRITE_MS);
        if (d.error) return d;
      }
      return { data: null, error: null };
    }
    for (const row of o.rows) {
      const c = cur.get(row.id), upd = {};
      if (!c) continue; // строку удалили на другом устройстве
      const merge = (cfg.merge && cfg.merge[o.table]) || {};
      for (const k in o.set) if (!same(c[k], o.set[k])) {
        const was = row.base && row.base[k], mine = o.set[k];
        if (row.base && same(was, mine)) continue; // здесь это поле не меняли (окно правки шлёт все поля) — чужую правку не трогать
        if (row.base && same(c[k], was)) upd[k] = mine;
        else {
          const all = merge[k] && row.base ? merge[k](was, mine, c[k], !newer(c)) : undefined; // undefined — слить нельзя
          if (all !== undefined) { if (!same(c[k], all)) upd[k] = all; } else if (!newer(c)) upd[k] = mine;
        }
      }
      if (!Object.keys(upd).length) continue;
      if ('updated_at' in c) upd.updated_at = new Date(o.at).toISOString();
      const a = await fk(x => run(o.table, [['update', [x]], ['eq', ['id', row.id]]], WRITE_MS), upd);
      if (a.error) return a;
    }
    return { data: null, error: null };
  }
  // раздел (группу, главную задачу…) тем временем удалили — сохранить без него, а не потерять
  async function fk(fn, row) {
    for (let i = 0; ; i++) {
      const r = await fn(row), col = r.error && r.error.code === '23503' && ((r.error.details || '').match(/\((\w+)\)=/) || [])[1];
      if (!col || !row[col] || col === 'user_id' || i > 3) return r;
      row = { ...row, [col]: null };
    }
  }
  const norm = v => (v == null ? null : typeof v === 'string' ? (/^\d\d:\d\d$/.test(v) ? v + ':00' : v)
    : Array.isArray(v) ? v.map(norm) : typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, norm(v[k])])) : v);
  const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

  // ---------- записи от приложения ----------
  // На устройство — строго в том порядке, в каком нажимали: правка сначала читает снимок, а новая строка — нет, и могла бы обогнать.
  let line = Promise.resolve();
  function write(make, answer) {
    made++;
    const at = Date.now(), who = uid();
    const put = line.then(async () => {
      const op = await make();
      if (!op) return { skip: true };
      Object.assign(op, { id: crypto.randomUUID(), uid: who, at });
      try { op.seq = await idb('q', 'readwrite', s => s.add(op)); return { op }; } catch (e) { return { op, lost: true }; }
    });
    line = put.catch(() => { });
    return put.then(x => (x.skip ? { data: null, error: null } : post(x.op, x.lost, answer)));
  }
  async function post(op, lost, answer) {
    if (lost) { // хранилище недоступно — как раньше, сразу в базу
      if (off) return errOff('Нет связи, а на устройстве сохранить не получилось');
      const r = await send(op, true);
      if (isNet(r)) { setOff(true); return errOff(); }
      return r;
    }
    if (off) draw(); else { fresh.add(op.id); await flush(); }
    const r = results.get(op.id);
    results.delete(op.id);
    if (r) return r;
    if (off && !told) { told = true; cfg.say('Сохранено здесь — отправлю, когда появится связь'); }
    return answer ? answer(op) : { data: null, error: null };
  }
  const WRITES = ['insert', 'update', 'delete', 'upsert'];
  async function exec(table, calls) {
    const w = calls.find(c => WRITES.includes(c[0]));
    if (!w) {
      if (!off) {
        const r = await run(table, calls, READ_MS);
        if (!isNet(r)) {
          if (r.error || !cfg.tables.includes(table) || calls.some(c => c[0] === 'range' || c[0] === 'single')) return r;
          const ops = await pend();
          return ops.length ? pick((await laid({ [table]: r.data }, ops))[table], calls) : r;
        }
        setOff(true);
      }
      const b = await base();
      if (!b[table]) return errOff('Нет связи');
      return pick(cfg.tables.includes(table) ? (await laid())[table] : b[table], calls);
    }
    const [kind, [data]] = [w[0], w[1]];
    if (!(cfg.queue[table] || []).includes(kind)) return direct(() => run(table, calls, WRITE_MS));
    if (kind === 'insert') {
      const rows = (Array.isArray(data) ? data : [data]).map(r => ({ id: crypto.randomUUID(), ...r }));
      const out = calls.map(c => (c === w ? ['insert', [Array.isArray(data) ? rows : rows[0]]] : c));
      return write(() => ({ kind, table, rows, calls: out }), async () => (calls.some(c => c[0] === 'select')
        ? pick((await laid())[table].filter(r => rows.some(x => x.id === r.id)), calls) : { data: null, error: null }));
    }
    const set = kind === 'update' ? copy(data) : null;
    if (!cfg.byId.includes(table)) return write(() => ({ kind, table, set, calls }));
    return write(async () => {
      const wake = (set && cfg.wake && cfg.wake(set, calls)) || null;
      if (wake && noKids.has(wake)) return null;
      const seen = match((await laid())[table], calls), rows = seen.map(r => ({ id: r.id, base: set && Object.fromEntries(Object.keys(set).map(k => [k, nul(r[k])])) }));
      // строка, которой нет в снимке (задача сделана давно), — по номеру, без сравнения
      for (const [m, a] of calls) if ((m === 'eq' || m === 'in') && a[0] === 'id') for (const id of [].concat(a[1])) if (calls.length === 2 && !rows.some(r => r.id === id)) rows.push({ id, base: null });
      return { kind, table, set, rows, calls, wake };
    });
  }
  async function direct(fn) {
    if (off) await sync();
    if (off) return errOff();
    const r = await fn();
    if (!isNet(r)) return r;
    setOff(true);
    return errOff();
  }
  function rpc(fn, args) {
    const name = (cfg.marks || {})[fn];
    if (!name) return direct(() => wait(real.rpc(fn, args), WRITE_MS));
    return write(async () => {
      const op = { kind: 'rpc', name, fn, args, ...cfg.mark(fn, args, await laid(), name) };
      noKids.delete(op.task);
      return op;
    });
  }
  // начало цепочки запроса: запоминаем вызовы, выполняем, когда ждут ответ
  // plain — мимо очереди и снимка: только со связью (загрузка всего, большой импорт)
  const plain = table => from(table, calls => direct(() => run(table, calls, READ_MS)));
  function from(table, go = calls => exec(table, calls)) {
    const calls = [];
    const p = new Proxy({}, { get(_, k) {
      if (k === 'then') return (a, b) => go(calls).then(a, b);
      if (typeof k !== 'string') return undefined;
      return (...args) => { calls.push([k, args]); return p; };
    } });
    return p;
  }
  function client(make, options) {
    cfg = options;
    real = make({ global: { fetch: net } });
    const auth = new Proxy(real.auth, { get(o, k) {
      if (k === 'updateUser') return u => direct(() => wait(o.updateUser(u), WRITE_MS)).then(r => (r.data ? r : { ...r, data: {} }));
      if (k === 'getUser') return () => (off ? Promise.resolve({ data: { user: null } }) : wait(o.getUser(), READ_MS).then(r => (r.data ? r : { data: { user: null } })));
      const v = o[k];
      return typeof v === 'function' ? v.bind(o) : v;
    } });
    addEventListener('online', wake);
    addEventListener('offline', () => setOff(true));
    addEventListener('pagehide', () => { if (saveT) saveSnap(); });
    setInterval(() => { if (off) wake(); }, EVERY_MS);
    return new Proxy(real, { get(o, k) {
      if (k === 'from') return from;
      if (k === 'rpc') return rpc;
      if (k === 'auth') return auth;
      const v = o[k];
      return typeof v === 'function' ? v.bind(o) : v;
    } });
  }

  // ---------- вход и пометка ----------
  // Кто вошёл — из памяти браузера, даже если вход истёк: без связи его не обновить, но выкидывать на экран входа нельзя.
  function savedUser() {
    try { const u = JSON.parse(localStorage.getItem(`sb-${(cfg.url ? new URL(cfg.url).hostname : 'mock').split('.')[0]}-auth-token`)).user; return u && u.id ? u : null; } catch (e) { return null; }
  }
  async function signedOut() { const id = snap && snap.uid; snap = null; if (id) await idb('snap', 'readwrite', s => s.delete(id)).catch(() => { }); } // неотправленное остаётся до следующего входа
  async function draw() {
    const n = uid() ? (await pend()).length : 0, no = uid() ? stuck.size : 0;
    let el = document.getElementById('net-chip');
    const text = off && uid() ? 'Нет связи' + (n ? ` · отправлю позже: ${n}` : '') : no ? `Не отправлено: ${no}` : '';
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('button');
      el.id = 'net-chip'; el.type = 'button';
      el.onclick = async () => { stuck.clear(); el.textContent = 'Проверяю связь…'; await sync(); await draw(); if (off) cfg.say('Можно записывать — отправлю, когда появится связь'); else cfg.reload(); };
      document.body.append(el);
    }
    el.textContent = text;
  }
  // снаружи — вместе с тем, что нажали только что и ещё пишется на устройство
  return { client, sync, put, got, plain, overlay: async src => { await line; return laid(src); }, savedUser, signedOut, wake,
    count: async () => { await line; return (await pend()).length; }, made: () => made, has: async table => { const b = await base(); return table ? !!b[table] : !!Object.keys(b).length; }, ver: () => ver, get off() { return off; } };
})();
