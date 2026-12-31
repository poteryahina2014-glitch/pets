// Работа без интернета: что особенного у Питомцев. Общий механизм — offline.js (общий файл, здесь не менять).
// uid, say и reload добавляет app.js.
//
// Задачи по приёмам, корму, лекарствам и схемам создаёт база (триггеры supabase/001–006, 012–015). Без связи то же самое считается здесь,
// с теми же номерами задач (derive = p_derive из 006): отметка дозы, поставленная без связи, потом попадает в ту же задачу.
// Меняешь триггер — поменяй и тут. Совпадают ли — проверяет tools/test_offline_sql.mjs (настоящий SQL против этого файла).
const OFF_PETS = (() => {
  // ---------- даты: строки 'ГГГГ-ММ-ДД' ----------
  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const between = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const addMonths = (s, n) => { const d = parse(s), t = new Date(d.getFullYear(), d.getMonth() + n, 1); t.setDate(Math.min(d.getDate(), new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate())); return iso(t); };
  const isodow = s => (parse(s).getDay() + 6) % 7 + 1;
  const weekStart = s => addDays(s, 1 - isodow(s));
  const ddmm = s => s.slice(8) + '.' + s.slice(5, 7);

  // Следующий срок — копия monthDay / nextDue / nextCycle / nextOf из «Задач» (next_of в базе)
  const monthDay = (d, m) => { const [y, mo] = d.split('-').map(Number); return d.slice(0, 8) + pad(Math.min(m, new Date(y, mo, 0).getDate())); };
  function nextDue(from, every, unit, weekdays, mday) {
    every = every || 1;
    if (unit === 'week' && weekdays && weekdays.length) {
      const w0 = weekStart(from);
      let d = addDays(from, 1);
      for (let i = 0; i < 400; i++) {
        if (weekdays.includes(isodow(d)) && (between(w0, weekStart(d)) / 7) % every === 0) return d;
        d = addDays(d, 1);
      }
    }
    if (unit === 'day') return addDays(from, every);
    if (unit === 'week') return addDays(from, 7 * every);
    const r = addMonths(from, unit === 'month' ? every : 12 * every);
    return mday ? monthDay(r, mday) : r;
  }
  function nextCycle(from, on, off, anchor) {
    const len = on + off;
    let d = addDays(from, 1);
    for (let i = 0; i < len && ((between(anchor, d) % len) + len) % len >= on; i++) d = addDays(d, 1);
    return d;
  }
  const nextOf = (t, d) => (t.repeat_unit === 'cycle' ? nextCycle(d, t.repeat_every || 1, t.repeat_off || 1, t.repeat_anchor || d)
    : nextDue(d, t.repeat_every, t.repeat_unit, t.repeat_weekdays, t.repeat_monthday || (t.due_date ? +t.due_date.slice(8) : null)));

  // ---------- номера: p_derive и p_tid из 006 ----------
  const derive = (rec, slot, on = null, n = 0) => rec.slice(0, 28)
    + ((parseInt(rec.slice(28), 16) + slot * 1e6 + (on ? between('2000-01-01', on) : 0) + n * 2e8) % 4294967296).toString(16).padStart(8, '0');
  function tid(t, rec, slot, on) {
    for (let n = 0; n < 10; n++) { const id = derive(rec, slot, on, n); if (!t.tasks.some(x => x.id === id)) return id; }
    return crypto.randomUUID();
  }

  // ---------- задачи ----------
  const nul = v => (v === undefined || v === '' ? null : v);
  const find = (rows, id) => (id ? rows.find(x => x.id === id) : undefined);
  const kind = (t, pet) => (find(t.p_pets, pet) || {}).kind || null;
  const section = t => { const s = (t.sections || []).find(s => /^питомц/i.test(s.name) && (s.space || 'personal') === 'personal'); return s ? s.id : null; };
  // триггеры tasks: task_monthday и task_until
  function taskRules(was, x) {
    if (['month', 'year'].includes(x.repeat_unit) && x.due_date) {
      if (!x.repeat_monthday || x.due_date !== monthDay(x.due_date, x.repeat_monthday)) x.repeat_monthday = +x.due_date.slice(8);
    } else x.repeat_monthday = null;
    if (was && x.repeat_unit && x.repeat_until && !x.done_on && x.due_date && x.due_date > x.repeat_until) {
      const last = was.due_date || x.repeat_until;
      x.done_on = last < x.repeat_until ? last : x.repeat_until;
      x.due_date = last;
    }
    return x;
  }
  const setTask = (x, set) => { const was = { ...x }; Object.assign(x, set); return taskRules(was, x); };
  function newTask(t, c, row) {
    const x = taskRules(null, { kind: 'task', position: 0, repeat_from: 'due', space: 'personal', notes: null, done_on: null, repeat_unit: null, repeat_every: null, repeat_until: null,
      remind_at: null, remind_days: null, section_id: section(t), created_at: c.at, updated_at: null, ...row });
    t.tasks.push(x);
    return x.id;
  }
  function putTask(t, c, id, pet, title, notes, due, remind) { // p_put_task
    const x = find(t.tasks, id);
    if (!x) return newTask(t, c, { id, title, notes, due_date: due, pet, remind_days: remind || null });
    setTask(x, { title, notes, pet, remind_days: remind || null, done_on: x.due_date !== due ? null : x.done_on, due_date: due });
    return id;
  }
  // задачи удалены: «Следом» и отметки уходят с ними, ссылки на них пустеют
  function killTasks(t, ids) {
    const gone = new Set(ids.filter(Boolean));
    if (!gone.size) return;
    for (let n = -1; n !== gone.size;) { n = gone.size; for (const x of t.tasks) if (gone.has(x.wake_after)) gone.add(x.id); }
    t.tasks = t.tasks.filter(x => !gone.has(x.id));
    t.task_log = t.task_log.filter(l => !gone.has(l.task_id));
    for (const [k, col] of [['p_visits', 'task_id'], ['p_visits', 'prep_task'], ['p_periods', 'task_id'], ['p_steps', 'task_id'], ['p_runs', 'prep_task'], ['p_pets', 'bday_task']])
      for (const r of t[k]) if (gone.has(r[col])) r[col] = null;
  }
  const dropTask = (t, id) => { const x = find(t.tasks, id); if (x && !x.done_on) killTasks(t, [id]); }; // p_drop_task: только несделанную

  // ---------- приём, корм, лекарство ----------
  function visit(t, c, was, r) { // p_visit_prep, p_visit_task, p_prep_gone, p_unlinked
    const same = k => was && nul(was[k]) === nul(r[k]), why = nul(r.next_why) || nul(r.reason) || 'приём';
    const day = same('next_on') && same('prep_days'), next = nul(r.next_on);
    if (!(day && same('next_why') && same('reason') && same('clinic'))) {
      const on = next && r.prep_days ? addDays(next, -r.prep_days) : null;
      if (!on || on < c.day) r.prep_task = r.prep_on = null;
      else {
        const title = `Записаться: ${why} (к ${ddmm(next)})`, x = find(t.tasks, r.prep_task);
        if (x) {
          if (!x.done_on) setTask(x, { title, notes: nul(r.clinic), due_date: x.due_date === nul(was && was.prep_on) ? on : x.due_date });
          r.prep_on = on;
        } else if (!day) { r.prep_task = putTask(t, c, tid(t, r.id, 2, on), kind(t, r.pet_id), title, nul(r.clinic), on, 0); r.prep_on = on; }
      }
    }
    const title = 'Ветклиника: ' + why, x = find(t.tasks, r.task_id);
    if (!next) r.task_id = null;
    else if (x && x.kind === 'event' && !x.done_on) setTask(x, { pet: kind(t, r.pet_id), due_date: same('next_on') ? x.due_date : next }); // уже записана (015)
    else if (x && x.kind === 'event' && same('next_on')) { /* тот приём прошёл */ }
    else if (same('next_on')) { if (x) setTask(x, { title, notes: nul(r.clinic), pet: kind(t, r.pet_id) }); } else {
      if (x && x.kind === 'event') setTask(x, { kind: 'task', start_time: null, end_time: null, remind_at: null });
      r.task_id = putTask(t, c, r.task_id || tid(t, r.id, 1, next), kind(t, r.pet_id), title, nul(r.clinic), next, 7);
    }
    if (was) for (const k of ['prep_task', 'task_id']) if (was[k] && was[k] !== r[k]) dropTask(t, was[k]);
  }
  function period(t, c, was, r) { // p_period_task
    if (!r.check_on || r.end_on) r.task_id = null;
    else {
      const what = { food: 'Корм', litter: 'Наполнитель' }[r.type] || '';
      const title = `${what} «${r.name}»: ${r.type === 'food' ? 'спросить врача, продолжать ли' : 'проверить'}`.trim();
      const notes = [r.reason, r.note].filter(x => x != null).join('\n') || null, x = find(t.tasks, r.task_id);
      if (was && was.check_on === r.check_on && !was.end_on) { if (x) setTask(x, { title, notes, pet: kind(t, r.pet_id) }); } else r.task_id = putTask(t, c, r.task_id || tid(t, r.id, 3, r.check_on), kind(t, r.pet_id), title, notes, r.check_on, 7);
    }
    if (was && was.task_id && was.task_id !== r.task_id) dropTask(t, was.task_id);
  }
  const firstDose = (r, day) => (r.start_on >= day ? r.start_on : addDays(r.start_on, Math.ceil(between(r.start_on, day) / r.every_days) * r.every_days));
  function med(t, c, was, r) { // p_med_tasks
    const times = r.times || [], old = (was && was.task_ids) || [], ids = [], first = firstDose(r, c.day);
    const until = r.stopped_on && r.stopped_on < r.end_on ? r.stopped_on : r.end_on, amt = String(Math.round(r.amount * 1000) / 1000).replace('.', ',');
    const same = was && ['start_on', 'end_on', 'every_days', 'stopped_on'].every(k => nul(was[k]) === nul(r[k])) && String(was.times) === String(times);
    times.forEach((time, i) => {
      const title = `💊 ${r.name} — ${amt} ${r.unit}${times.length > 1 ? ` (${time})` : ''}`, at = time.length === 5 ? time + ':00' : time;
      let id = old[i] || null;
      const x = find(t.tasks, id);
      if (x) {
        const before = { ...x };
        setTask(x, { title, pet: kind(t, r.pet_id), remind_at: at, repeat_every: r.every_days, repeat_until: until,
          due_date: !x.done_on && (was.start_on !== r.start_on || was.every_days !== r.every_days) ? first : x.due_date });
        if (before.done_on && until > before.done_on) setTask(x, { done_on: null, due_date: addDays(before.done_on, r.every_days) });
      } else if (!(id && same)) {
        id = first <= until ? newTask(t, c, { id: tid(t, r.id, 11 + i, first), title, kind: 'task', due_date: first, repeat_every: r.every_days, repeat_unit: 'day', repeat_until: until,
          remind_at: at, pet: kind(t, r.pet_id) }) : null;
      }
      if (id) ids.push(id);
    });
    killTasks(t, old.filter(id => !ids.includes(id)));
    r.task_ids = ids;
  }

  // ---------- схемы ----------
  const stepsOf = (t, r) => t.p_steps.filter(s => s.run_id === r.id).sort((a, b) => a.idx - b.idx);
  const preOf = s => (s.pre == null ? null : Math.max(+s.pre || 0, 0)); // «Записаться» — за сколько дней; null — обычный шаг
  function recalc(t, c, r) { // p_run_recalc
    let base = r.start_on, all = true, last = null, moved = false;
    const all0 = stepsOf(t, r), st = all0.filter(s => s.pre == null);
    st.forEach(s => {
      let due = addDays(base, s.gap || 0), done = nul(s.done_on), hand = !!s.hand; // hand — перенесён вручную (014)
      const x = find(t.tasks, s.task_id);
      if (x) {
        done = nul(x.done_on);
        if (done && x.due_date) due = x.due_date;
        if (!done && x.due_date === due) hand = x.kind === 'event';
        else if (!done) { if (x.due_date && (hand || x.kind === 'event' || (s.due_on && x.due_date !== s.due_on))) { due = x.due_date; hand = true; } else setTask(x, { due_date: due }); }
      }
      if (s.due_on !== due || nul(s.done_on) !== done || !!s.hand !== hand) moved = true;
      s.due_on = due; s.done_on = done; s.hand = hand;
      if (done) last = done; else all = false;
      base = done || due;
    });
    if (!last) all = false;
    for (const s of all0) if (s.pre != null) { // «Записаться» (015): за pre дней до следующего шага, не раньше предыдущего
      const p = st.filter(k => k.idx < s.idx).pop(), n = st.find(k => k.idx > s.idx), x = find(t.tasks, s.task_id);
      let due = [p && (p.done_on || p.due_on), n && addDays(n.due_on, -s.pre)].filter(Boolean).sort().pop() || r.start_on, done = nul(s.done_on), hand = !!s.hand;
      if (x) {
        if (!x.done_on && n && n.done_on) setTask(x, { done_on: n.done_on });
        done = nul(x.done_on);
        if (done) due = x.due_date || due;
        else if (x.due_date === due) hand = false;
        else if (x.due_date && (hand || (s.due_on && x.due_date !== s.due_on))) { due = x.due_date; hand = true; } else setTask(x, { due_date: due });
      } else if (!done) done = nul(n && n.done_on);
      if (s.due_on !== due || nul(s.done_on) !== done || !!s.hand !== hand) moved = true;
      s.due_on = due; s.done_on = done; s.hand = hand;
    }
    if (moved) prep(t, c, r, false);
    const sc = find(t.p_schemes, r.scheme_id);
    if (all && sc && sc.repeat_months) {
      if (!t.p_runs.some(n => n.prev_run === r.id)) {
        const total = (sc.steps || []).slice(1).reduce((a, s) => a + Math.max(+s.gap || 0, 0), 0); // длина круга — по схеме
        let id = derive(r.id, 40);
        if (find(t.p_runs, id)) id = crypto.randomUUID();
        const n = { id, pet_id: r.pet_id, scheme_id: r.scheme_id, name: r.name, start_on: addDays(addMonths(last, sc.repeat_months), -total), prev_run: r.id, prep_task: null, prep_on: null, created_at: c.at };
        t.p_runs.push(n);
        init(t, c, n);
      }
    } else if (!all) dropRuns(t, t.p_runs.filter(n => n.prev_run === r.id && !t.p_steps.some(s => s.run_id === n.id && s.done_on)).map(n => n.id));
  }
  function init(t, c, r) { // p_run_init, p_run_prep_new
    const sc = find(t.p_schemes, r.scheme_id), days = sc && sc.remind_days != null ? sc.remind_days : 7;
    for (const [i, s] of ((sc && sc.steps) || []).entries()) {
      const id = derive(r.id, 100 + i), title = s.t ?? 'Шаг';
      t.p_steps.push({ id, run_id: r.id, idx: i, title, gap: Math.max(+s.gap || 0, 0), pre: preOf(s), due_on: null, done_on: null, hand: false,
        task_id: putTask(t, c, tid(t, id, 20, null), kind(t, r.pet_id), title, r.name, r.start_on, days) });
    }
    recalc(t, c, r);
    prep(t, c, r, true);
  }
  function syncRun(t, c, r, was, sc) { // p_run_sync (013): идущий круг — под исправленную схему
    const a = stepsOf(t, r), b = (sc.steps || []).map(s => ({ t: s.t ?? 'Шаг', gap: Math.max(+s.gap || 0, 0), pre: preOf(s) })), like = (s, x) => (s.pre == null) === (x.pre == null);
    if (!a.length || !b.length || a.every(s => s.done_on)) return;
    const ma = a.map(() => -1), mb = b.map(() => -1); // кто есть кто: по названию, затем по месту (переименовали)
    b.forEach((x, i) => { const j = a.findIndex((s, k) => ma[k] < 0 && s.title === x.t && like(s, x)); if (j >= 0) { ma[j] = i; mb[i] = j; } });
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (ma[i] < 0 && mb[i] < 0 && like(a[i], b[i])) { ma[i] = i; mb[i] = i; }
    let pos = -1;
    const lastDone = Math.max(-1, ...a.map((s, j) => (s.done_on ? ma[j] : -1)));
    const list = [];
    a.forEach((s, j) => {
      const i = ma[j];
      if (i >= 0) pos = i;
      if (i < 0 && !s.done_on) { t.p_steps = t.p_steps.filter(x => x !== s); dropTask(t, s.task_id); return; }
      list.push([i >= 0 ? pos : pos + 0.5, s]);
      if (i < 0) return;
      if (!s.done_on && s.title !== b[i].t) {
        const x = find(t.tasks, s.task_id);
        if (x && x.title === s.title) setTask(x, { title: b[i].t });
        s.title = b[i].t;
      }
      if (s.gap !== b[i].gap || nul(s.pre) !== b[i].pre) { s.gap = b[i].gap; s.pre = b[i].pre; s.hand = false; }
    });
    b.forEach((x, i) => {
      if (mb[i] >= 0 || i < lastDone) return; // новый шаг раньше сделанных — только в следующий круг
      let id = null;
      for (let n = 0; n < 10 && !id; n++) { const v = derive(r.id, 100 + i, null, n); if (!find(t.p_steps, v)) id = v; }
      id = id || crypto.randomUUID();
      const s = { id, run_id: r.id, idx: 1000 + i, title: x.t, gap: x.gap, pre: x.pre, due_on: null, done_on: null, hand: false,
        task_id: putTask(t, c, tid(t, id, 20, null), kind(t, r.pet_id), x.t, r.name, r.start_on, sc.remind_days ?? 7) };
      t.p_steps.push(s);
      list.push([i, s]);
    });
    list.sort((x, y) => x[0] - y[0]).forEach(([, s], i) => { s.idx = i; });
    const open = () => stepsOf(t, r).map(s => find(t.tasks, s.task_id)).filter(x => x && !x.done_on);
    if (sc.name !== was.name) {
      for (const x of [...open(), find(t.tasks, r.prep_task)]) if (x && !x.done_on && x.notes === was.name) setTask(x, { notes: sc.name });
      if (r.name === was.name) r.name = sc.name;
    }
    if (nul(sc.remind_days) !== nul(was.remind_days)) for (const x of open()) setTask(x, { remind_days: (sc.remind_days ?? 7) || null });
    for (const s of a) if (!s.done_on) s.due_on = null; // перенесённые (hand) recalc оставит на месте
    recalc(t, c, r);
    prep(t, c, r, false);
    const st = stepsOf(t, r), last = st[st.length - 1], x = find(t.tasks, r.prep_task);
    if (x && !x.done_on && !last.done_on && /^Записаться: /.test(x.title)) setTask(x, { title: `Записаться: ${r.name} (${last.title.toLowerCase()} ${ddmm(last.due_on)})` });
  }
  function prep(t, c, r, fresh) { // p_run_prep
    const st = stepsOf(t, r), last = st[st.length - 1], sc = find(t.p_schemes, r.scheme_id);
    if (!last) return;
    if (last.done_on) { const id = r.prep_task; if (id) { r.prep_task = r.prep_on = null; dropTask(t, id); } return; }
    const on = sc && sc.prep_days ? addDays(last.due_on, -sc.prep_days) : null;
    if (!on || on < c.day) return;
    const title = `Записаться: ${r.name} (${last.title.toLowerCase()} ${ddmm(last.due_on)})`, x = find(t.tasks, r.prep_task);
    if (x) {
      if (x.done_on || r.prep_on === on) return;
      setTask(x, { title, due_date: x.due_date === nul(r.prep_on) ? on : x.due_date });
      r.prep_on = on;
    } else if (fresh && !st.some(s => s.done_on)) { r.prep_task = putTask(t, c, tid(t, r.id, 30, on), kind(t, r.pet_id), title, r.name, on, 0); r.prep_on = on; }
  }
  function dropRuns(t, ids) {
    for (const id of ids) {
      const r = find(t.p_runs, id);
      if (!r) continue;
      const st = stepsOf(t, r);
      t.p_runs = t.p_runs.filter(x => x !== r);
      t.p_steps = t.p_steps.filter(s => s.run_id !== id);
      for (const x of t.p_runs) if (x.prev_run === id) x.prev_run = null;
      for (const s of st) dropTask(t, s.task_id);
      dropTask(t, r.prep_task);
    }
  }
  const stepRun = (t, task) => { const s = t.p_steps.find(s => s.task_id === task); return s && find(t.p_runs, s.run_id); };

  const ctx = op => ({ day: iso(new Date(op.at)), at: new Date(op.at).toISOString() });
  const now = c => ({ ...c, day: iso(new Date()) }); // правку задачи и шага база считает своим «сегодня»: p_guard на них не стоит
  const has = (op, ...cols) => op.kind !== 'update' || cols.some(k => k in op.set);
  const write = ['insert', 'update', 'delete'];
  const TABLES = ['p_weights', 'p_periods', 'p_visits', 'p_notes', 'p_meds', 'p_schemes', 'p_runs', 'p_steps', 'p_blocks', 'p_labs', 'p_docs'];
  return {
    store: 'pets-offline', url: CONFIG.url, key: CONFIG.key,         // хранилище своё: все приложения на одном адресе
    tables: ['p_pets', ...TABLES, 'p_pics', 'tasks', 'task_log', 'sections'],  // на них накладывается очередь (sections только читаем, p_pics — только неотправленные картинки)
    queue: { ...Object.fromEntries(TABLES.map(k => [k, write])), p_pets: ['insert', 'update'], p_pics: ['insert', 'delete'], tasks: write }, // удалить питомца со всей историей — только со связью
    byId: ['p_pets', ...TABLES, 'p_pics', 'tasks'],
    links: ['pet_id', 'block_id', 'pic_id', 'scheme_id', 'run_id'],
    marks: { complete_task: 'complete', undo_last: 'undo' },
    defaults: {
      p_pets: { ord: 0, show_proc: false, chronic: null, allergy: null, blood: null, clinic: null, clinic_phone: null, clinic_info: null, look: null, marks: null, pic_id: null }, p_periods: { type: 'food' }, p_visits: { prep_days: 30 }, p_notes: { pinned: false },
      p_meds: { unit: 'табл.', amount: 1, every_days: 1, given_before: 0 }, p_schemes: { steps: [], remind_days: 7, prep_days: 30, ord: 0 }, p_blocks: { icon: '📦', ord: 0 },
      p_labs: { kind: 'blood', rows: [], doc_ids: [] }, p_docs: { mime: 'image/jpeg', visit_ids: [], ord: 0 },
      tasks: { kind: 'task', position: 0, repeat_from: 'due', space: 'personal' },
    },
    derive,

    // Задачи, шаги и круги, рождённые записью, имеют общее с ней начало номера (derive): отметка такой задачи ждёт, пока база примет запись.
    also(op) {
      if (op.kind === 'insert') return op.rows.map(r => '#' + r.id.slice(0, 28));
      if (op.kind === 'rpc') return ['#' + op.task.slice(0, 28)];
      return op.table === 'tasks' ? (op.rows || []).map(r => '#' + r.id.slice(0, 28)) : [];
    },

    // Триггеры базы на новую (was = null) или изменённую строку. t — все таблицы, op — операция (её время — «сегодня»).
    touch(table, was, row, t, op) {
      if (!t || !op || !['tasks', 'task_log', 'p_pets', ...TABLES.filter(k => k !== 'p_labs' && k !== 'p_docs')].every(k => t[k])) return row;
      const c = ctx(op);
      if (was && op.kind === 'update') { // эта же правка уже учтена (снимок перечитали, пока она уходила) — второй раз не накладывать
        if (was.updated_at && Date.parse(was.updated_at) === op.at) return was;
        row.updated_at = c.at;
      }
      if (was) t[table][t[table].indexOf(was)] = row;
      if (table === 'tasks') {
        taskRules(was, row);
        const r = was && has(op, 'done_on', 'due_date') && stepRun(t, row.id);
        if (r) recalc(t, now(c), r);
      } else if (table === 'p_visits') visit(t, c, was, row);
      else if (table === 'p_periods') period(t, c, was, row);
      else if (table === 'p_meds') { if (has(op, 'name', 'unit', 'amount', 'times', 'every_days', 'start_on', 'end_on', 'stopped_on', 'pet_id')) med(t, c, was, row); } else if (table === 'p_runs') {
        if (!was) init(t, c, row);
        else if (has(op, 'start_on')) { for (const s of stepsOf(t, row)) s.hand = false; recalc(t, c, row); prep(t, c, row, true); }
      } else if (table === 'p_schemes') {
        if (was && has(op, 'name', 'steps', 'remind_days', 'prep_days')) for (const r of t.p_runs.filter(r => r.scheme_id === row.id)) if (t.p_runs.includes(r)) syncRun(t, c, r, was, row);
      } else if (table === 'p_steps' && was && has(op, 'done_on', 'gap')) { const r = find(t.p_runs, row.run_id); if (r) recalc(t, now(c), r); }
      return row;
    },
    // Удаление: что уходит вместе с записью
    drop(t, table, ids) {
      const gone = t[table].filter(r => ids.includes(r.id));
      if (table === 'tasks') return killTasks(t, ids);
      if (table === 'p_runs') return dropRuns(t, ids);
      t[table] = t[table].filter(r => !ids.includes(r.id));
      if (table === 'p_meds') for (const r of gone) killTasks(t, r.task_ids || []);
      if (table === 'p_visits' || table === 'p_periods') for (const r of gone) { dropTask(t, r.task_id); dropTask(t, r.prep_task); }
      if (table === 'p_schemes') for (const r of t.p_runs) if (ids.includes(r.scheme_id)) r.scheme_id = null;
    },

    // отметка: чья, за какой день, какой срок был на экране; у «Снять» — какую именно отметку (как в «Задачах», offline-tasks.js)
    mark(fn, args, t, name) {
      const task = args.p_task, row = t.tasks.find(x => x.id === task), op = { task, day: args.p_done_on || null, due: row ? row.due_date ?? null : null };
      if (name === 'undo') {
        const l = t.task_log.filter(x => x.task_id === task).sort((a, b) => b.id - a.id)[0];
        if (l) { if (l._op) op.ref = l._op; else op.log = l.id; }
      }
      return op;
    },
    call: o => ['offline_op', { p_op: o.id, p_kind: o.name, p_task: o.task, p_day: o.day, p_due: o.due, p_at: new Date(o.at).toISOString(), p_ref: o.ref || null, p_log: o.log || null }],
    // complete_task и undo_last
    rpc(t, op, logId) {
      const x = find(t.tasks, op.task), c = ctx(op);
      if (!x) return;
      const set = s => { setTask(x, s); const r = stepRun(t, x.id); if (r) recalc(t, c, r); };
      if (op.name === 'undo') {
        const l = t.task_log.filter(l => l.task_id === op.task).sort((a, b) => b.id - a.id)[0];
        if (!l || (op.ref && l._op !== op.ref) || (op.log && l.id !== op.log)) return;
        t.task_log = t.task_log.filter(k => k !== l);
        return set({ due_date: nul(l.prev_due), done_on: null });
      }
      if (x.done_on || t.task_log.some(l => l._op === op.id)) return;
      if (op.due && x.due_date !== op.due && t.task_log.some(l => l.task_id === op.task && l.day === op.due && l.status === 'done')) return;
      // перенос утром срок не двигает: считаем от дня, на котором задача стоит (stand_day, Задачи 046)
      const L = t.task_log.filter(l => l.task_id === op.task), dn = Math.max(0, ...L.filter(l => l.status === 'done').map(l => l.id));
      const late = L.filter(l => l.status === 'moved' && l.moved_to && l.day === x.due_date && l.id > dn);
      t.task_log = t.task_log.filter(l => !(late.includes(l) && l.moved_to > op.day));
      const stand = late.map(l => l.moved_to).filter(d => d <= op.day).sort().pop() || x.due_date || op.day;
      t.task_log.push({ id: logId, task_id: op.task, day: x.due_date || op.day, status: 'done', done_on: op.day, prev_due: nul(x.due_date), part: null, created_at: c.at, _op: op.id });
      if (x.kind === 'occasion' || x.wake_after) set({ due_date: null, plan_date: null });
      else if (!x.repeat_unit) set({ done_on: op.day });
      else {
        const due = stand, days = x.repeat_unit === 'week' && (x.repeat_weekdays || []).length;
        set({ due_date: nextOf(x, x.repeat_from === 'done' ? (days && due > op.day ? due : op.day) : due) });
      }
    },
  };
})();
