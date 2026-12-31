// Питомцы без интернета: база (supabase/006_offline.sql) и расчёт на устройстве (docs/offline-pets.js).
// 1) Повторная и поздняя отправка: вторая задача не создаётся, удалённая не возвращается, доза не считается дважды, время — когда отметили.
// 2) Сверка: случайные правки проходят и через настоящий SQL, и через offline-pets.js — задачи, шаги, отметки должны совпасть.
// Настоящей базы не касается: Postgres в памяти, SQL — по журналу «1. Общее\База\Запущено.txt» + 006.
// Запуск: node tools/test_offline_sql.mjs [сколько прогонов, 60] [зерно]      Ответ: 0 — всё прошло, 1 — ошибка. BEZ6=1 — без 006 (должно быть красным).
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildSchema, readJournal } from '../../1. Общее/База/local.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mine = 'Питомцы\\supabase\\006_offline.sql', U = '00000000-0000-0000-0000-0000000000aa';
const med12 = 'Питомцы\\supabase\\012_med_task.sql'; // лекарства — обычные задачи; BEZ12=1 — без него (должно быть красным)
const files = [...readJournal().filter(f => f !== med12), ...(process.env.BEZ12 ? [] : [med12])];
const live13 = 'Питомцы\\supabase\\013_scheme_live.sql'; // правка схемы меняет идущий круг; BEZ13=1 — без него (должно быть красным)
if (!process.env.BEZ13 && !files.includes(live13)) files.push(live13);
if (process.env.BEZ13 && files.includes(live13)) files.splice(files.indexOf(live13), 1);
const hand14 = 'Питомцы\\supabase\\014_step_hand.sql'; // перенос вручную помнится
if (!files.includes(hand14)) files.push(hand14);
const book15 = 'Питомцы\\supabase\\015_booking.sql'; // «Записаться» и запись-событие
if (!files.includes(book15)) files.push(book15);
const db = await buildSchema(files.flatMap(f => f === mine ? (process.env.BEZ6 ? [] : [mine, mine]) : process.env.BEZ6 && f.endsWith('007_health.sql') ? [] : [f])); // дважды: повторный запуск не ломает
await db.exec(`insert into auth.users(id, email) values ('${U}', 'a@a'); select set_config('request.jwt.claims', '{"sub":"${U}"}', false); set role authenticated;`);
const q = async (s, p) => (await db.query(s, p)).rows;
const one = async (s, p) => (await q(s, p))[0];
let bad = 0, n = 0;
const t = (name, ok, got) => { n++; if (!ok) bad++; console.log((ok ? 'ok   ' : 'ПЛОХО ') + name + (ok || got === undefined ? '' : ' — получилось: ' + JSON.stringify(got))); };
const OFF = vm.runInNewContext(fs.readFileSync(path.join(HERE, '..', 'docs', 'offline-pets.js'), 'utf8') + ';OFF_PETS', { CONFIG: {}, crypto, console });

const pad = x => String(x).padStart(2, '0');
const isoD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const D = k => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() + k); return isoD(d); };
const AGO = (days, min = 0) => Date.now() - days * 864e5 + min * 6e4;

// как отправляет offline.js: новая строка — «on conflict do nothing», правка — со своим временем, отметка — с номером
const val = v => (v && typeof v === 'object' && !Array.isArray(v) || Array.isArray(v) && typeof v[0] === 'object' ? JSON.stringify(v) : v);
async function send(op) {
  if (op.kind === 'insert') for (const r of op.rows) {
    const row = { created_at: new Date(op.at).toISOString(), ...r }, k = Object.keys(row);
    await q(`insert into ${op.table}(${k}) values (${k.map((_, i) => '$' + (i + 1))}) on conflict (id) do nothing`, k.map(x => val(row[x])));
  } else if (op.kind === 'update') {
    const row = { ...op.set, updated_at: new Date(op.at).toISOString() }, k = Object.keys(row);
    for (const r of op.rows) await q(`update ${op.table} set ${k.map((x, i) => x + ' = $' + (i + 2))} where id = $1`, [r.id, ...k.map(x => val(row[x]))]);
  } else if (op.kind === 'delete') await q(`delete from ${op.table} where id = any($1)`, [op.rows.map(r => r.id)]);
  else return (await one(`select offline_op($1, $2, $3, $4, $5, $6, $7, $8) r`, [op.id, op.name, op.task, op.day, op.due, new Date(op.at).toISOString(), op.ref || null, null])).r;
}
const ID = () => crypto.randomUUID();
const ins = (table, row, at) => ({ kind: 'insert', table, rows: [{ id: ID(), ...row }], at });
const upd = (table, id, set, at) => ({ kind: 'update', table, set, rows: [{ id }], at });
const del = (table, id, at) => ({ kind: 'delete', table, rows: [{ id }], at });
const mark = (name, task, day, due, at, ref) => ({ kind: 'rpc', name, id: ID(), task, day, due, at, ref });
const tasksOf = async like => q(`select id, title, due_date::text due, done_on::text done from tasks where title like $1 order by title`, [like]);

await q(`insert into sections(name, space) values ('Питомцы', 'personal')`);
const pet = ID();
await send({ kind: 'insert', table: 'p_pets', rows: [{ id: pet, kind: 'cat', name: 'Тимофей', birthday: '2022-06-18' }], at: AGO(3) });

// ---------- повторная отправка ----------
let o, a;
o = ins('p_visits', { pet_id: pet, day: D(0), reason: 'Осмотр', next_on: D(60), prep_days: 30 }, AGO(0, -60));
await send(o); await send(o);
t('Приём отправлен дважды → по одной задаче: приём и «Записаться»', (await tasksOf('Ветклиника: Осмотр')).length === 1 && (await tasksOf('Записаться: Осмотр%')).length === 1, await tasksOf('%Осмотр%'));
const visitId = o.rows[0].id;
await q(`delete from tasks where title like '%Осмотр%'`);
await send(o);
t('Задачи приёма удалили в «Задачах», приём отправлен снова → не вернулись', (await tasksOf('%Осмотр%')).length === 0, await tasksOf('%Осмотр%'));
await send(upd('p_visits', visitId, { reason: 'Осмотр глаз' }, AGO(0, -30)));
t('…и от отложенного переименования тоже', (await tasksOf('%Осмотр%')).length === 0, await tasksOf('%Осмотр%'));
await q(`delete from p_visits where id = $1`, [visitId]);
await send(o);
t('Приём удалили на другом устройстве, поздний повтор → не вернулся', !(await one(`select 1 from p_visits where id = $1`, [visitId])) && (await tasksOf('%Осмотр%')).length === 0);

o = ins('p_periods', { pet_id: pet, type: 'food', name: 'Корм-А', start_on: D(0), check_on: D(30) }, AGO(0, -60));
await send(o); await send(o);
t('Корм отправлен дважды → одна задача «спросить врача»', (await tasksOf('Корм «Корм-А»%')).length === 1);
o = ins('p_schemes', { pet_id: pet, name: 'Прививка', steps: [{ t: 'Шаг-1', gap: 0 }, { t: 'Шаг-2', gap: 7 }], repeat_months: 12, prep_days: 5 }, AGO(0, -60));
await send(o); await send(o);
const run = ins('p_runs', { pet_id: pet, scheme_id: o.rows[0].id, name: 'Прививка', start_on: D(3) }, AGO(0, -59));
await send(run); await send(run);
t('Круг схемы отправлен дважды → по одной задаче на шаг', (await tasksOf('Шаг-%')).length === 2 && (await one(`select count(*)::int n from p_steps where run_id = $1`, [run.rows[0].id])).n === 2);
o = ins('tasks', { title: 'Уход-1', pet: 'cat', due_date: D(0) }, AGO(0, -60));
await send(o); await q(`delete from tasks where title = 'Уход-1'`); await send(o);
t('Задачу ухода удалили, поздний повтор → не вернулась', (await tasksOf('Уход-1')).length === 0);
o = ins('p_weights', { pet_id: pet, day: D(0), kg: 4.5 }, AGO(0, -60));
await send(o); await send(o);
t('Взвешивание отправлено дважды → одно', (await one(`select count(*)::int n from p_weights`)).n === 1);
o = ins('p_notes', { pet_id: pet, title: 'Заметка', updated_at: new Date(AGO(0, -60)).toISOString() }, AGO(0, -60));
await send(o); await send(o);
t('Заметка отправлена дважды → одна', (await one(`select count(*)::int n from p_notes`)).n === 1);

// ---------- курс, начатый без связи два дня назад ----------
const med = ins('p_meds', { pet_id: pet, name: 'Синулокс', unit: 'табл.', amount: 0.5, times: ['09:00', '21:00'], every_days: 1, start_on: D(-2), end_on: D(4) }, AGO(2));
const dose = OFF.derive(med.rows[0].id, 11, D(-2)), at1 = AGO(2, 5), at2 = AGO(1);
await send(med); await send(med);
a = await tasksOf('💊 Синулокс%');
t('Курс отправлен через 2 дня и дважды → 2 задачи, первый приём — в день начала, номер — как на устройстве', a.length === 2 && a.every(x => x.due === D(-2)) && a[0].id === dose, a);
const m1 = mark('complete', dose, D(-2), D(-2), at1), m2 = mark('complete', dose, D(-1), D(-1), at2);
const r1 = [await send(m1), await send(m1), await send(m2), await send(m2)];
a = await q(`select day::text, done_on::text, created_at c from task_log where task_id = $1 order by id`, [dose]);
t('Две дозы, каждая отправлена дважды → записаны две, на свои дни', r1.join() === 'ok,repeat,ok,repeat' && a.length === 2 && a[0].day === D(-2) && a[1].day === D(-1), [r1, a]);
t('…и со временем, когда отметила', a.length === 2 && Math.abs(a[0].c - at1) < 1000 && Math.abs(a[1].c - at2) < 1000, a);
t('Следующая доза — сегодня', (await tasksOf('💊 Синулокс%(09:00)'))[0]?.due === D(0));
t('Ту же дозу отметили и на другом устройстве → второй раз не считается', await send(mark('complete', dose, D(-1), D(-1), at2)) === 'already' && (await one(`select count(*)::int n from task_log where task_id = $1`, [dose])).n === 2);
t('Снять отметку дважды → снята одна', await (async () => { const u = mark('undo', dose, D(0), null, AGO(0, -5), m2.id); return [await send(u), await send(u)].join(); })() === 'ok,repeat' && (await tasksOf('💊 Синулокс%(09:00)'))[0]?.due === D(-1));
await q(`delete from tasks where id = $1`, [dose]);
await send(upd('p_meds', med.rows[0].id, { name: 'Синулокс 50' }, AGO(0, -4)));
a = await tasksOf('💊 Синулокс%');
t('Приём удалили в «Задачах», переименование курса → не вернулся, второй приём не перепутался', a.length === 1 && a[0].title === '💊 Синулокс 50 — 0,5 табл. (21:00)', a);
await q(`delete from tasks where title like '🎂%'`);
await send(upd('p_pets', pet, { name: 'Тимоха' }, AGO(0, -3)));
t('Событие «День рождения» удалили → от смены имени не вернулось', (await tasksOf('🎂%')).length === 0);

// ---------- лекарство — обычная задача (012): «не сделано» и поздние отметки ----------
{
  const c = ins('p_meds', { pet_id: pet, name: 'Доза', unit: 'мл', amount: 1, times: ['09:00'], every_days: 1, start_on: D(-2), end_on: D(0) }, AGO(2)), id = OFF.derive(c.rows[0].id, 11, D(-2));
  await send(c);
  const st = async () => { const x = await one(`select kind, due_date::text due, done_on::text done from tasks where id = $1`, [id]);
    return [x.kind, x.due, x.done, (await q(`select day::text, status from task_log where task_id = $1 order by id`, [id])).map(l => l.day + ' ' + l.status).join()].join('|'); };
  await send(mark('miss', id, D(-1), D(-2), AGO(1)));
  t('Не дала, утром «не сделано» → срок прежний (046), привычки нет', await st() === `task|${D(-2)}||${D(-2)} moved`, await st());
  await send(mark('complete', id, D(-2), D(-2), AGO(2, 9)));
  t('Поздняя отметка «дала» с телефона заменяет «не сделано» → доза одна, следующая на месте', await st() === `task|${D(-1)}||${D(-2)} done`, await st());
  await send(mark('complete', id, D(-1), D(-1), AGO(1, 9)));
  const lastDose = mark('complete', id, D(0), D(0), AGO(0, -2));
  await send(lastDose); await send(lastDose);
  t('Последний день, отправлено дважды → три дозы, курс закрыт', await st() === `task|${D(0)}|${D(0)}|${[-2, -1, 0].map(k => D(k) + ' done').join()}`, await st());
  await send(upd('p_meds', c.rows[0].id, { end_on: D(3) }, AGO(0, -1)));
  t('Продлили → следующая доза завтра, отметки целы', await st() === `task|${D(1)}||${[-2, -1, 0].map(k => D(k) + ' done').join()}`, await st());
}

// ---------- время правки ----------
const up = async (tb, id) => (await one(`select updated_at u from ${tb} where id = $1`, [id])).u;
const rid = run.rows[0].id;
t('Правки самой базы не выглядят правкой человека', (await up('p_runs', rid)) === null, await up('p_runs', rid));
await send(upd('p_runs', rid, { start_on: D(5) }, AGO(0, -50)));
t('Отложенная правка — со своим временем', Math.abs(await up('p_runs', rid) - AGO(0, -50)) < 2000, await up('p_runs', rid));
await q(`update p_runs set updated_at = '2999-01-01', name = 'x' where id = $1`, [rid]);
t('Время из будущего обрезается', (await up('p_runs', rid)).getTime() <= Date.now() + 1000);
await q(`update p_weights set kg = 4.6`);
t('Обычная правка — сейчас', Date.now() - (await one(`select updated_at u from p_weights`)).u < 60000);
await db.exec('reset role');
await db.exec(`select set_config('request.jwt.claims', '', false); delete from auth.users where id = '${U}'`);
t('Удаление всего аккаунта не ломается', (await one(`select count(*)::int n from p_pets`)).n === 0);

// ---------- сверка базы и устройства на случайных правках ----------
let seed = +(process.argv[3] || 7);
const rnd = k => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * k); };
const pick = l => l[rnd(l.length)];
const RUNS = +(process.argv[2] || 60);
const text = v => (v instanceof Date ? isoD(v) : v);
let diff = 0, ops = 0, made = 0, lone = 0;
for (let k = 0; k < RUNS && diff < 3; k++) {
  const user = ID(), pid = ID();
  await db.exec(`reset role; insert into auth.users(id, email) values ('${user}', '${k}'); select set_config('request.jwt.claims', '{"sub":"${user}"}', false); set role authenticated;`);
  await q(`insert into sections(name, space) values ('Питомцы', 'personal')`);
  const T = Object.fromEntries(OFF.tables.map(x => [x, []]));
  T.sections = await q(`select id, name, space from sections`);
  const seen = [], log = [];
  const local = op => { // то же, что apply() в offline.js
    if (op.kind === 'insert') { for (const r of op.rows) if (!T[op.table].some(x => x.id === r.id)) T[op.table].push(OFF.touch(op.table, null, { ...OFF.defaults[op.table], created_at: '', ...structuredClone(r) }, T, op)); }
    else if (op.kind === 'update') for (const { id } of op.rows) { const i = T[op.table].findIndex(x => x.id === id); if (i >= 0) { const w = T[op.table][i]; T[op.table][i] = OFF.touch(op.table, w, { ...w, ...structuredClone(op.set) }, T, op); } }
    else if (op.kind === 'delete') OFF.drop(T, op.table, op.rows.map(r => r.id));
    else OFF.rpc(T, op, 8e15 + ops);
  };
  // каждая вторая проба — операция на устройстве дважды: offline.js после отправки накладывает её ещё раз на снимок
  const twice = k % 2 === 1;
  // отметка рождённой задачи должна ждать свою запись (also)
  const born = (op, was) => { if (op.kind === 'insert') for (const x of T.tasks) if (!was.has(x.id)) { made++; if (!OFF.also({ kind: 'rpc', task: x.id }).some(i => OFF.also(op).includes(i))) lone++; } };
  const go = async op => { ops++; log.push(JSON.stringify(op).slice(0, 300)); const was = new Set(T.tasks.map(x => x.id)); local(op); born(op, was); if (twice) local(op); await send(op); if (op.kind !== 'update' && op.kind !== 'delete' && rnd(3) === 0) await send(op); };
  await go({ kind: 'insert', table: 'p_pets', rows: [{ id: pid, kind: 'cat', name: 'Кот' }], at: AGO(6) });
  let day = -5;
  const compare = async () => {
    const pairs = {
      tasks: ['id title notes due_date done_on pet kind remind_days repeat_every repeat_unit repeat_until remind_at start_time section_id repeat_monthday'],
      p_steps: ['id run_id idx title gap due_on done_on task_id hand pre'], p_runs: ['id scheme_id start_on prev_run prep_task prep_on'],
      p_visits: ['id next_on task_id prep_task prep_on'], p_periods: ['id check_on end_on task_id'], p_meds: ['id task_ids'], task_log: ['task_id day status done_on prev_due'],
    };
    for (const [tb, [cols]] of Object.entries(pairs)) {
      const c = cols.split(' ');
      const norm = rows => rows.map(r => c.map(x => { const v = text(r[x]); return v === undefined || v === '' ? null : v; })).map(r => JSON.stringify(r)).sort();
      const A = norm(await q(`select ${c.map(x => (/_on$|_date$|_until$|prev_due|^day$/.test(x) ? x + '::text' : x))} from ${tb} where ${tb === 'tasks' ? `not coalesce(bday, false) and title not like '🎂%'` : 'true'}`)), B = norm(T[tb]);
      if (A.join('\n') !== B.join('\n')) return `${tb}\n   база:       ${A.filter(x => !B.includes(x)).slice(0, 3).join('\n               ')}\n   устройство: ${B.filter(x => !A.includes(x)).slice(0, 3).join('\n               ')}`;
    }
  };
  for (let i = 0; i < 28; i++) {
    if (rnd(5) === 0 && day < 0) day++;
    const at = AGO(-day, i - 30), live = T.tasks.filter(x => !x.done_on && x.due_date), kind = rnd(21);
    const one1 = tb => pick(T[tb]);
    let op, x;
    if (kind === 0) op = ins('p_visits', { pet_id: pid, day: D(day), reason: pick(['Анализ', null]), clinic: pick(['Айболит', null]), next_on: pick([null, D(day + rnd(80))]), next_why: pick([null, 'контроль']), prep_days: pick([30, 0, 5]) }, at);
    else if (kind === 1 && (x = one1('p_visits'))) op = upd('p_visits', x.id, pick([{ next_on: D(day + rnd(80)) }, { next_on: null }, { reason: 'Р' + i }, { prep_days: pick([0, 10, 30]) }, { clinic: 'К' + i, next_why: 'П' + i }, { note: 'з' }]), at);
    else if (kind === 2) op = ins('p_periods', { pet_id: pid, type: pick(['food', 'litter']), name: 'Корм' + i, reason: pick([null, 'врач']), start_on: D(day), check_on: pick([null, D(day + rnd(40))]) }, at);
    else if (kind === 3 && (x = one1('p_periods'))) op = upd('p_periods', x.id, pick([{ check_on: D(day + rnd(40)) }, { end_on: D(day) }, { end_on: null }, { name: 'Другой' + i }, { check_on: null }]), at);
    else if (kind === 4) op = ins('p_meds', { pet_id: pid, name: 'Лек' + i, unit: 'мл', amount: pick([0.5, 1, 1.25, 10]), times: pick([['09:00'], ['09:00', '21:00'], ['08:00', '14:00', '20:00']]), every_days: pick([1, 1, 2, 3]), start_on: D(day - rnd(4)), end_on: D(day + rnd(8)) }, at);
    else if (kind === 5 && (x = one1('p_meds'))) op = upd('p_meds', x.id, pick([{ stopped_on: x.start_on > D(day) ? x.start_on : D(day) }, { end_on: D(day + 9), stopped_on: null }, { times: ['10:00'] }, { times: ['07:00', '19:00'] }, { amount: 3 }, { every_days: 2 }, { name: 'Нов' + i }, { note: 'з' }]), at);
    else if (kind === 6) op = ins('p_schemes', { pet_id: pid, name: 'Схема' + i, steps: pick([[{ t: 'От блох', gap: 0 }, { t: 'От глистов', gap: 7 }, { t: 'Прививка', gap: 10 }], [{ t: 'Капли', gap: 0 }], [{ t: 'Записаться-0', gap: 0, pre: 4 }, { t: 'Кровь', gap: 0 }, { t: 'Глисты', gap: 6 }, { t: 'Записаться', gap: 0, pre: pick([2, 30]) }, { t: 'Укол', gap: 10 }]]), repeat_months: pick([null, 1, 12]), prep_days: pick([0, 5, 30]), remind_days: pick([7, 0, 3]) }, at);
    else if (kind >= 19) { // запись: событие на день и отмена
      x = pick(live.filter(l => T.p_steps.some(s => s.task_id === l.id && s.pre == null) || T.p_visits.some(v => v.task_id === l.id)));
      if (x) op = upd('tasks', x.id, x.kind === 'event' && rnd(2) ? { kind: 'task', start_time: null, remind_at: null, notes: null, due_date: D(day + rnd(20)) }
        : { kind: 'event', title: x.title, due_date: D(day + rnd(20)), start_time: '10:30:00', remind_at: '08:30:00', notes: 'Где: Айболит' }, at);
    }
    else if (kind >= 17 && (x = pick(T.p_schemes.filter(s => T.p_runs.some(r => r.scheme_id === s.id))) || one1('p_schemes'))) { // правка схемы: добавить, убрать, переименовать, переставить шаг, другой интервал
      const st = structuredClone(x.steps), at1 = rnd(st.length + 1), at2 = rnd(st.length);
      const how = rnd(7);
      if (how < 2) st.splice(at1, 0, { t: pick(['Новый' + i, 'Капли']), gap: rnd(9) });
      else if (how === 2 && st.length > 1) st.splice(at2, 1);
      else if (how === 3) st[at2].t = 'Имя' + i;
      else if (how === 4) st[at2].gap = rnd(15);
      else if (how === 6) st.splice(at2, 0, { t: 'Записаться' + i, gap: 0, pre: rnd(9) });
      else st.push(st.shift());
      op = upd('p_schemes', x.id, { steps: st, ...pick([{}, {}, { name: 'Схема-' + i }, { remind_days: pick([0, 3, 7]) }, { prep_days: pick([0, 5, 30]) }]) }, at);
    }
    else if (kind === 7 && (x = one1('p_schemes'))) op = ins('p_runs', { pet_id: pid, scheme_id: x.id, name: x.name, start_on: D(day + rnd(12) - 3) }, at);
    else if (kind === 8 && (x = one1('p_runs'))) op = upd('p_runs', x.id, { start_on: D(day + rnd(20)) }, at);
    else if (kind === 9 && (x = pick(live))) op = upd('tasks', x.id, { due_date: D(day + rnd(20)) }, at);
    else if (kind === 10 && rnd(2) && (x = pick(live))) op = del('tasks', x.id, at);
    else if (kind === 11 && rnd(3) === 0) { const tb = pick(['p_visits', 'p_periods', 'p_meds', 'p_runs', 'p_schemes']); if ((x = one1(tb))) op = del(tb, x.id, at); }
    else if (kind === 12 && seen.length) { const m = seen[seen.length - 1]; op = mark('undo', m.task, D(day), null, at, m.id); if (seen.filter(s => s.task === m.task).length && T.task_log.filter(l => l.task_id === m.task).sort((p, r) => r.id - p.id)[0]?._op === m.id) seen.pop(); else op = null; }
    else if (kind === 13 && (x = T.p_steps.find(s => !s.task_id && !s.done_on))) op = upd('p_steps', x.id, { done_on: D(day) }, at);
    else if (kind === 14) op = ins('tasks', { title: 'Уход' + i, pet: 'cat', due_date: D(day), ...pick([{ repeat_unit: 'day', repeat_every: 1, kind: 'habit' }, { repeat_unit: 'month', repeat_every: 1 }, { repeat_unit: 'week', repeat_every: 2, repeat_from: 'done' }, {}]) }, at);
    else if ((x = pick(T.p_steps.map(s => live.find(l => l.id === s.task_id)).filter(Boolean).concat(live)))) { op = mark('complete', x.id, D(day), x.due_date, at); seen.push(op); }
    if (!op) continue;
    if (T.tasks.some(y => y.section_id === undefined)) for (const y of T.tasks) y.section_id ??= null;
    try { await go(op); } catch (e) { diff++; console.log(`ПЛОХО сбой, прогон ${k}: ${e.message}\n   ${log.slice(-3).join('\n   ')}\n${e.stack.split('\n').slice(0, 4).join('\n')}`); break; }
    const d = await compare();
    if (d) { diff++; console.log(`ПЛОХО расходится, прогон ${k}, шаг ${i}: ${d}\n   последние правки:\n   ${log.slice(-4).join('\n   ')}`); break; }
  }
}
t(`Сверка: ${RUNS} прогонов, ${ops} правок — база и устройство считают одинаково`, diff === 0, diff);
t(`Отметка ждёт свою запись: ${made} задач, рождённых записями`, made > 0 && lone === 0, [made, lone]);
console.log(`\nПроверок ${n}, ${bad ? 'ПЛОХО ' + bad : 'все прошли'}.`);
process.exit(bad ? 1 : 0);
