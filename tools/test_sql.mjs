// Автотест базы Питомцев: сроки и задачи, которые считают триггеры (лекарства, схемы, день рождения, «Записаться»).
// Запуск: node tools/test_sql.mjs (из папки проекта; PGlite — в tools/node_modules, `npm i` в tools).
// Настоящую базу не трогает: Postgres в памяти, вся общая база из журнала «1. Общее\База\Запущено.txt».
import fs from 'fs';
import { buildSchema, readJournal } from '../../1. Общее/База/local.mjs';

// вся общая база по журналу «Запущено.txt» + 006; BEZ5=1 / BEZ6=1 — без этих файлов (проверки должны краснеть / остаться зелёными)
const six = 'Питомцы\\supabase\\006_offline.sql', U = '00000000-0000-0000-0000-0000000000aa';
const med12 = 'Питомцы\\supabase\\012_med_task.sql'; // запускается ниже: сначала — курсы, заведённые до него
const hand14 = 'Питомцы\\supabase\\014_step_hand.sql'; // запускается ниже, после 013; BEZ14=1 — без него (должно быть красным)
const live13 = 'Питомцы\\supabase\\013_scheme_live.sql'; // запускается ниже: сначала — круг, начатый до него; BEZ13=1 — без него (должно быть красным)
const db = await buildSchema(readJournal().filter(f => f !== med12 && f !== live13 && f !== hand14 && !(process.env.BEZ5 && f.endsWith('005_no_resurrect.sql')) && !(process.env.BEZ6 && (f === six || f.endsWith('007_health.sql')))));
await db.exec(`insert into auth.users(id, email) values ('${U}', 'a@a'); select set_config('request.jwt.claims', '{"sub":"${U}"}', false); set role authenticated;
insert into sections(name, space, position) values ('Питомцы', 'personal', 1);`);

const q = async (s, p) => (await db.query(s, p)).rows;
const one = async (s, p) => (await q(s, p))[0];
let bad = 0, n = 0;
const t = (name, ok, got) => { n++; if (!ok) bad++; console.log((ok ? 'ok   ' : 'ПЛОХО ') + name + (ok || got === undefined ? '' : ' — получилось: ' + JSON.stringify(got))); };
const pad = x => String(x).padStart(2, '0');
const isoD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = (await one(`select current_date::text d`)).d;
const D = k => { const [y, m, d] = today.split('-').map(Number); return isoD(new Date(y, m - 1, d + k)); };

const pet = (await one(`insert into p_pets(kind, name) values ('cat', 'Тимофей') returning id`)).id;
const med = async (o) => (await one(`insert into p_meds(pet_id, name, unit, amount, times, every_days, start_on, end_on, stopped_on)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id, task_ids`, [pet, o.name || 'Синулокс 50 мг', o.unit || 'табл.', o.amount ?? 1,
  o.times || ['09:00'], o.every || 1, o.start, o.end, o.stopped || null]));
const medTasks = async id => q(`select t.title, t.due_date::text due, t.repeat_until::text until, t.repeat_every every, t.remind_at::text at,
  t.done_on::text done, t.pet, t.section_id is not null sec from p_meds m, unnest(m.task_ids) with ordinality u(tid, i) join tasks t on t.id = u.tid
  where m.id = $1 order by u.i`, [id]);

// ---------- перевод уже заведённых лекарств из привычек в обычные задачи (012) ----------
{
  const live = await med({ name: 'Идёт', times: ['09:00', '21:00'], start: D(0), end: D(6) }), old = await med({ name: 'Кончился', start: D(0), end: D(1) });
  await q(`select complete_task($1, $2)`, [live.task_ids[0], D(0)]);
  for (const k of [0, 1]) await q(`select complete_task($1, $2)`, [old.task_ids[0], D(k)]);
  await q(`insert into tasks(title, kind, pet, due_date, repeat_unit, repeat_every) values ('💊 Своя привычка', 'habit', 'cat', $1, 'day', 1)`, [D(0)]);
  const ids = [...live.task_ids, ...old.task_ids];
  const see = async () => JSON.stringify([await q(`select to_jsonb(t) - 'kind' j from tasks t order by id`), await q(`select to_jsonb(l) j from task_log l order by id`)]);
  const kinds = async () => (await q(`select kind from tasks where id = any($1)`, [ids])).map(x => x.kind).join();
  const was = await see(), k0 = await kinds();
  const sql = fs.readFileSync(new URL('../supabase/012_med_task.sql', import.meta.url), 'utf8');
  await db.exec('reset role'); if (!process.env.BEZ12) { await db.exec(sql); await db.exec(sql); } await db.exec('set role authenticated');
  t('До перевода лекарства — привычки, после — обычные задачи (и у законченного курса)', k0 === 'habit,habit,habit' && await kinds() === 'task,task,task', [k0, await kinds()]);
  t('Сроки, время, конец курса, время правки и отметки не изменились', await see() === was);
  t('Своя привычка с похожим названием осталась привычкой', (await one(`select kind from tasks where title = '💊 Своя привычка'`)).kind === 'habit');
  await q(`update p_meds set end_on = $2 where id = $1`, [old.id, D(4)]);
  const x = await one(`select kind, due_date::text due, done_on::text done from tasks where id = $1`, [old.task_ids[0]]);
  t('Законченный курс продлили → снова идёт обычной задачей', x.kind === 'task' && x.due === D(2) && x.done === null, x);
  await q(`update tasks set title = 'правка' where title = '💊 Своя привычка'`);
  t('Время правки у задач снова ставится', !!(await one(`select updated_at u from tasks where title = 'правка'`)).u);
  await q(`delete from p_meds where id = any($1)`, [[live.id, old.id]]); await q(`delete from tasks where title = 'правка'`);
}

// ---------- лекарства ----------
let m = await med({ amount: 0.5, times: ['09:00', '21:00'], start: D(0), end: D(6) });
let a = await medTasks(m.id);
t('Лекарство 2 раза в день → 2 задачи', a.length === 2, a.length);
t('Новое лекарство — обычные задачи, не привычки', (await q(`select kind from tasks where id = any($1)`, [m.task_ids])).every(x => x.kind === 'task'));
t('Название с дозой и временем', a[0]?.title === '💊 Синулокс 50 мг — 0,5 табл. (09:00)' && a[1]?.title === '💊 Синулокс 50 мг — 0,5 табл. (21:00)', a.map(x => x.title));
t('Первый приём сегодня, последний — в день «по» включительно', a.every(x => x.due === D(0) && x.until === D(6) && x.every === 1), a);
t('Напоминание во время приёма', a[0]?.at === '09:00:00' && a[1]?.at === '21:00:00', a.map(x => x.at));
t('Задачи кота, в разделе «Питомцы»', a.every(x => x.pet === 'cat' && x.sec), a);

for (const [amt, want] of [[10, '10'], [1, '1'], [1.25, '1,25'], [0.333, '0,333'], [100, '100'], [2.5, '2,5']]) {
  const x = await med({ name: 'Капли', unit: 'капли', amount: amt, start: D(0), end: D(1) });
  const ti = (await medTasks(x.id))[0]?.title;
  t(`Доза ${amt} в названии — «${want}»`, ti === `💊 Капли — ${want} капли`, ti);
}

m = await med({ every: 3, start: D(-5), end: D(20) });
a = await medTasks(m.id);
t('Начали 5 дней назад, раз в 3 дня → следующий приём завтра (день 7 курса)', a[0]?.due === D(1) && a[0]?.every === 3, a[0]);
m = await med({ every: 2, start: D(-4), end: D(20) });
t('Начали 4 дня назад, раз в 2 дня → приём сегодня', (await medTasks(m.id))[0]?.due === D(0));
m = await med({ every: 1, start: D(-10), end: D(5) });
t('Начали 10 дней назад, каждый день → сегодня, прошлые не просрочены', (await medTasks(m.id))[0]?.due === D(0));
m = await med({ start: D(3), end: D(9) });
t('Курс с будущей даты → первый приём в день начала', (await medTasks(m.id))[0]?.due === D(3));
m = await med({ start: D(-10), end: D(-1) });
t('Курс уже закончился → задач нет', (m.task_ids || []).length === 0, m.task_ids);
m = await med({ every: 3, start: D(-2), end: D(0) });
t('Следующий приём после конца курса → задач нет', (m.task_ids || []).length === 0, m.task_ids);
m = await med({ start: D(0), end: D(10), stopped: D(2) });
t('Закончили раньше → последний приём в день остановки', (await medTasks(m.id))[0]?.until === D(2));

m = await med({ times: ['09:00', '21:00'], start: D(0), end: D(6) });
const [tid0, tid1] = (await one(`select task_ids from p_meds where id = $1`, [m.id])).task_ids;
await q(`update tasks set done_on = $2 where id = $1`, [tid0, D(6)]);
await q(`update p_meds set end_on = $2 where id = $1`, [m.id, D(12)]);
a = await medTasks(m.id);
t('Курс продлили → закрытая задача снова идёт со следующего дня', a[0]?.done === null && a[0]?.due === D(7) && a[0]?.until === D(12), a[0]);
await q(`update p_meds set times = '{09:00}' where id = $1`, [m.id]);
a = await medTasks(m.id);
t('Убрали один приём в день → лишняя задача ушла', a.length === 1 && (await q(`select 1 from tasks where id = $1`, [tid1])).length === 0, a.length);
const left = (await one(`select task_ids from p_meds where id = $1`, [m.id])).task_ids;
await q(`delete from p_meds where id = $1`, [m.id]);
t('Удалили курс → его задач нет', (await q(`select 1 from tasks where id = any($1)`, [left])).length === 0);

// ---------- схемы процедур: сроки через Новый год и конец месяца ----------
const scheme = async (steps, months, prepDays = 0) => (await one(`insert into p_schemes(pet_id, name, steps, repeat_months, prep_days) values ($1, 'Вакцинация', $2, $3, $4) returning id`,
  [pet, JSON.stringify(steps.map(([title, gap]) => ({ t: title, gap }))), months, prepDays])).id;
const steps = async r => q(`select s.title, s.due_on::text due, s.done_on::text done, s.task_id, t.due_date::text tdue from p_steps s
  left join tasks t on t.id = s.task_id where s.run_id = $1 order by s.idx`, [r]);
const sc = await scheme([['От блох', 0], ['От глистов', 7], ['Прививка', 10]], 12, 30);
const run = (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Вакцинация', '2026-12-28') returning id`, [pet, sc])).id;
let s = await steps(run);
t('Схема через Новый год: 28.12 → 04.01 → 14.01', s.map(x => x.due).join(' ') === '2026-12-28 2027-01-04 2027-01-14', s.map(x => x.due));
t('Сроки задач совпадают со сроками шагов', s.every(x => x.tdue === x.due), s.map(x => x.tdue));
await q(`update tasks set done_on = '2026-12-30' where id = $1`, [s[0].task_id]);
s = await steps(run);
t('Первый шаг сделан на 2 дня позже → следующие сдвинулись', s.map(x => x.due).join(' ') === '2026-12-28 2027-01-06 2027-01-16', s.map(x => x.due));
await q(`update tasks set due_date = '2027-01-10' where id = $1`, [s[1].task_id]);
s = await steps(run);
t('Шаг перенесли в «Задачах» на 10.01 → он там и остался, следующий от него', s[1].due === '2027-01-10' && s[2].due === '2027-01-20', s.map(x => x.due));
await q(`update tasks set done_on = '2027-01-10' where id = $1`, [s[1].task_id]);
await q(`update tasks set done_on = '2027-01-20' where id = $1`, [s[2].task_id]);
let nx = await one(`select id, start_on::text st from p_runs where prev_run = $1`, [run]);
let ns = nx ? await steps(nx.id) : [];
t('Круг закончен 20.01.2027 → новый: прививка ровно через 12 месяцев, 20.01.2028', ns[2]?.due === '2028-01-20' && nx.st === '2028-01-03', [nx?.st, ns.map(x => x.due)]);
await q(`update tasks set done_on = null where id = $1`, [s[2].task_id]);
t('Отметку последнего шага сняли → новый круг убран', (await q(`select 1 from p_runs where prev_run = $1`, [run])).length === 0);
t('…и его задачи тоже', ns.length > 0 && (await q(`select 1 from tasks where id = any($1)`, [ns.map(x => x.task_id)])).length === 0);

const sc2 = await scheme([['Капли от блох', 0]], 1);
const r2 = (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Блохи', '2027-01-31') returning id`, [pet, sc2])).id;
await q(`update tasks set done_on = '2027-01-31' where id = $1`, [(await steps(r2))[0].task_id]);
nx = await one(`select start_on::text st from p_runs where prev_run = $1`, [r2]);
t('Раз в месяц, сделано 31.01 → следующий 28.02 (в феврале нет 31-го)', nx?.st === '2027-02-28', nx);
const sc3 = await scheme([['Капли от блох', 0]], 1);
const r3 = (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Блохи', '2028-01-30') returning id`, [pet, sc3])).id;
await q(`update tasks set done_on = '2028-01-30' where id = $1`, [(await steps(r3))[0].task_id]);
nx = await one(`select start_on::text st from p_runs where prev_run = $1`, [r3]);
t('Високосный год: сделано 30.01.2028 → следующий 29.02.2028', nx?.st === '2028-02-29', nx);

// ---------- день рождения: ближайший, не прошлый; 29 февраля ----------
const bday = async b => { await q(`update p_pets set birthday = $2 where id = $1`, [pet, b]);
  return (await one(`select t.due_date::text d, t.repeat_unit u from p_pets p join tasks t on t.id = p.bday_task where p.id = $1`, [pet])); };
const nextB = (mm, dd) => { const y = +today.slice(0, 4); for (const yy of [y, y + 1, y + 2]) { const leap = (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
  const d = `${yy}-${mm}-${mm === '02' && dd === '29' && !leap ? '28' : dd}`; if (d >= today) return d; } };
let b = await bday('2022-06-18');
t('День рождения 18.06.2022 → задача на ближайшее 18.06, раз в год', b?.d === nextB('06', '18') && b?.u === 'year', b);
b = await bday('2024-02-29');
t('Родился 29.02 → в невисокосный год 28.02, не раньше сегодня', b?.d === nextB('02', '29') && b.d >= today, b);
b = await bday(today.replace(/^\d{4}/, y => String(+y - 3)));
t('День рождения сегодня → сегодня, а не через год', b?.d === today, b);

// ---------- ветклиника: «Записаться» за N дней ----------
const prep = async () => q(`select title, due_date::text d from tasks where title like 'Записаться: повторный%' order by due_date`);
t('Схемы без «Записаться за» → задач «Записаться» нет', (await q(`select 1 from tasks where title like 'Записаться: Блохи%'`)).length === 0);
await q(`insert into p_visits(pet_id, day, reason, next_on, next_why, prep_days) values ($1, $2, 'Анализ', $3, 'повторный анализ', 30)`, [pet, D(0), D(100)]);
a = await prep();
t('Следующий приём через 100 дней → «Записаться» за 30 дней', a.length === 1 && a[0].d === D(70), a);
t('Задача на сам приём', (await q(`select 1 from tasks where title = 'Ветклиника: повторный анализ' and due_date = $1`, [D(100)])).length === 1);
// переименовала приём («Зачем пришли», без «Зачем следующий») и клинику → обе задачи с новым названием и клиникой
const vr = (await one(`insert into p_visits(pet_id, day, clinic, reason, next_on, prep_days) values ($1, $2, 'Айболит', 'Осмотр', $3, 30) returning id`, [pet, D(0), D(90)])).id;
await q(`update p_visits set reason = 'Осмотр глаз', clinic = 'Котофей' where id = $1`, [vr]);
a = await q(`select t.title, t.notes from p_visits v join tasks t on t.id in (v.task_id, v.prep_task) where v.id = $1 order by t.title`, [vr]);
t('Новое «Зачем пришли» и клиника → в обеих задачах', a.length === 2 && a[0].title === 'Ветклиника: Осмотр глаз' && a[1].title.startsWith('Записаться: Осмотр глаз (к ') && a.every(x => x.notes === 'Котофей'), a);
// «Записаться» перенесла вручную → переименование срок не возвращает
await q(`update tasks set due_date = $2 where id = (select prep_task from p_visits where id = $1)`, [vr, D(65)]);
await q(`update p_visits set reason = 'Осмотр ушей' where id = $1`, [vr]);
a = await one(`select t.title, t.due_date::text d from p_visits v join tasks t on t.id = v.prep_task where v.id = $1`, [vr]);
t('Переименовала — перенесённое «Записаться» осталось на своём дне', a.d === D(65) && a.title.startsWith('Записаться: Осмотр ушей'), a);
await q(`delete from p_visits where id = $1`, [vr]);

// ---------- удалённая в «Задачах» задача не возвращается (005) ----------
const vd = (await one(`insert into p_visits(pet_id, day, reason, next_on, next_why) values ($1, $2, 'Осмотр', $3, 'контроль') returning id`, [pet, D(0), D(40)])).id;
await q(`delete from tasks where id = (select task_id from p_visits where id = $1)`, [vd]);
t('Удалила задачу приёма → не вернулась', (await q(`select 1 from tasks where title = 'Ветклиника: контроль'`)).length === 0);
await q(`update p_visits set note = 'заметка' where id = $1`, [vd]);
t('Правка записи без смены даты → задачи всё ещё нет', (await q(`select 1 from tasks where title = 'Ветклиника: контроль'`)).length === 0);
await q(`update p_visits set next_on = $2 where id = $1`, [vd, D(45)]);
t('Новая дата приёма → задача снова есть', (await q(`select 1 from tasks where title = 'Ветклиника: контроль' and due_date = $1`, [D(45)])).length === 1);
// перенесла задачу в «Задачах» и отметила → правка записи не возвращает старую дату и не снимает «сделано»
await q(`update tasks set due_date = $2, done_on = $3 where id = (select task_id from p_visits where id = $1)`, [vd, D(50), D(0)]);
await q(`update p_visits set next_why = 'контроль глаз' where id = $1`, [vd]);
a = await one(`select t.title, t.due_date::text d, t.done_on::text done from p_visits v join tasks t on t.id = v.task_id where v.id = $1`, [vd]);
t('Переименовала приём → перенесённая и сделанная задача осталась как была', a?.d === D(50) && a.done === D(0) && a.title === 'Ветклиника: контроль глаз', a);
await q(`delete from p_visits where id = $1`, [vd]);
const pf = (await one(`insert into p_periods(pet_id, type, name, start_on, check_on) values ($1, 'food', 'Тест-корм', $2, $3) returning id`, [pet, D(0), D(30)])).id;
await q(`delete from tasks where id = (select task_id from p_periods where id = $1)`, [pf]);
t('Удалила задачу корма → не вернулась', (await q(`select 1 from tasks where title like 'Корм «Тест-корм»%'`)).length === 0);
await q(`update p_periods set check_on = $2 where id = $1`, [pf, D(35)]);
t('Новая дата «проверить до» → задача снова есть', (await q(`select 1 from tasks where title like 'Корм «Тест-корм»%' and due_date = $1`, [D(35)])).length === 1);
await q(`delete from p_periods where id = $1`, [pf]);

// ---------- «Сдвинуть начало» круга: задачи шагов переезжают (случай Юли 18.12: анализ 07.12 → 14.12) ----------
const scM = (await one(`insert into p_schemes(pet_id, name, steps) values ($1, 'Сдвиг', $2) returning id`, [pet, JSON.stringify([{ t: 'Сдвиг: анализ', gap: 0 }, { t: 'Сдвиг: результаты', gap: 5 }])])).id;
const rM = (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Сдвиг', $3) returning id`, [pet, scM, D(3)])).id;
await q(`update p_runs set start_on = $2 where id = $1`, [rM, D(10)]);
a = await q(`select t.title, t.due_date::text d from p_steps s join tasks t on t.id = s.task_id where s.run_id = $1 order by s.idx`, [rM]);
t('Сдвинула начало круга → задачи шагов на новых датах', a.length === 2 && a[0].d === D(10) && a[1].d === D(15), a);

// ---------- правка схемы меняет идущий круг (013) ----------
{
  const js = l => JSON.stringify(l.map(([t, gap]) => ({ t, gap })));
  const edit = (id, l, more = '') => q(`update p_schemes set steps = $2${more} where id = $1`, [id, js(l)]);
  const start = async (l, months = 11, prep = 0) => { const sc = await scheme(l, months, prep);
    return [sc, (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Вакцинация', $3) returning id`, [pet, sc, D(1)])).id]; };
  const view = async r => (await steps(r)).map(x => `${x.title}${x.done ? '✓' : ''} ${x.due}`).join(' | ');
  const done = async (r, i, day) => q(`update tasks set done_on = $2 where id = $1`, [(await steps(r))[i].task_id, day]);
  const base = [['Анализ', 0], ['Результаты', 5], ['Блохи', 3], ['Прививка', 10]];
  const more = [['Анализ', 0], ['Результаты', 5], ['Блохи', 3], ['Глисты', 4], ['Прививка', 10]];
  // круг начат и схема исправлена ДО обновления — как у Юли
  const [s1, r1] = await start(base);
  await done(r1, 0, D(1)); await done(r1, 1, D(6)); await done(r1, 2, D(9));
  await edit(s1, more);
  if (!process.env.BEZ13) { await db.exec('reset role');
    const sql = fs.readFileSync(new URL('../supabase/013_scheme_live.sql', import.meta.url), 'utf8');
    await db.exec(sql); await db.exec(sql);
    if (!process.env.BEZ14) { const h = fs.readFileSync(new URL('../supabase/014_step_hand.sql', import.meta.url), 'utf8'); await db.exec(h); await db.exec(h); }
    await db.exec('set role authenticated'); }
  let v = await steps(r1);
  t('Схему исправили раньше → обновление само добавило шаг, сделанные целы, прививка сдвинулась', await view(r1) === `Анализ✓ ${D(1)} | Результаты✓ ${D(6)} | Блохи✓ ${D(9)} | Глисты ${D(13)} | Прививка ${D(23)}`, await view(r1));
  t('…у нового шага есть задача с тем же сроком, лишних нет', v.length === 5 && v.every(x => x.task_id && x.tdue === x.due), v);
  await edit(s1, more);
  t('Сохранили схему без изменений → круг прежний', JSON.stringify(await steps(r1)) === JSON.stringify(v), await view(r1));
  await q(`update tasks set due_date = $2 where id = $1`, [v[4].task_id, D(30)]);
  await edit(s1, more.map(x => x[0] === 'Глисты' ? ['Таблетка от глистов', 4] : x));
  t('Прививку перенесли вручную, другой шаг переименовали → перенос цел, название новое и в задаче', await view(r1) === `Анализ✓ ${D(1)} | Результаты✓ ${D(6)} | Блохи✓ ${D(9)} | Таблетка от глистов ${D(13)} | Прививка ${D(30)}`
    && (await one(`select title from tasks where id = $1`, [v[3].task_id])).title === 'Таблетка от глистов', await view(r1));
  await edit(s1, base);
  t('Несделанный шаг убрали → его нет и в «Задачах»', (await steps(r1)).length === 4 && (await q(`select 1 from tasks where id = $1`, [v[3].task_id])).length === 0, await view(r1));
  await edit(s1, [['Осмотр', 0], ...base]);
  t('Новый шаг раньше сделанных → в этот круг не попал', (await steps(r1)).length === 4, await view(r1));
  await edit(s1, [['Результаты', 0], ...base.slice(2)]);
  t('Сделанный шаг убрали из схемы → в круге он остался', (await steps(r1)).length === 4 && (await steps(r1))[0].done === D(1), await view(r1));
  await done(r1, 3, D(30));
  const next = await one(`select id from p_runs where prev_run = $1`, [r1]);
  t('Круг закончен → новый по исправленной схеме, прививка через 11 месяцев', next && (await steps(next.id)).length === 3
    && (await steps(next.id))[2].due === (await one(`select ($1::date + interval '11 months')::date::text d`, [D(30)])).d, next && await view(next.id));
  const was = await view(r1);
  await edit(s1, more);
  t('Законченный круг правка схемы не трогает', await view(r1) === was, await view(r1));
}

// ---------- перенесённый вручную шаг остаётся на месте (014) ----------
{
  const make = async () => { const sc = await scheme([['А', 0], ['Б', 5], ['В', 5], ['Г', 5]], null);
    return [sc, (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'x', $3) returning id`, [pet, sc, D(1)])).id]; };
  const [sc, r] = await make(), due = async () => (await steps(r)).map(x => x.due + (x.tdue === x.due ? '' : ' задача ' + x.tdue)).join(' '), ids = (await steps(r)).map(x => x.task_id);
  await q(`update tasks set due_date = $2 where id = $1`, [ids[2], D(40)]);
  t('Перенесли шаг → следующий посчитан от него', await due() === [1, 6, 40, 45].map(D).join(' '), await due());
  await q(`update tasks set done_on = $2 where id = $1`, [ids[0], D(3)]);
  t('Отметили более ранний шаг → перенесённый на месте, обычный сдвинулся', await due() === [1, 8, 40, 45].map(D).join(' '), await due());
  await q(`update tasks set done_on = null where id = $1`, [ids[0]]);
  t('Сняли отметку → перенесённый на месте', await due() === [1, 6, 40, 45].map(D).join(' '), await due());
  await q(`update p_schemes set steps = $2 where id = $1`, [sc, JSON.stringify([['А', 0], ['Б', 5], ['В', 7], ['Г', 5]].map(([t, gap]) => ({ t, gap })))]);
  t('Поправили интервал самого шага → он снова по расчёту', await due() === [1, 6, 13, 18].map(D).join(' '), await due());
  await q(`update tasks set due_date = $2 where id = $1`, [ids[2], D(40)]);
  await q(`update p_runs set start_on = $2 where id = $1`, [r, D(2)]);
  t('Сдвинули начало круга → все несделанные по расчёту', await due() === [2, 7, 14, 19].map(D).join(' '), await due());
}

// ---------- «Записаться» и запись на день (015) ----------
{
  await db.exec('reset role');
  const sql = fs.readFileSync(new URL('../supabase/015_booking.sql', import.meta.url), 'utf8');
  await db.exec(sql); await db.exec(sql);
  await db.exec('set role authenticated');
  const st = [['Глисты', 0], ['Записаться', 0, 7], ['Прививка', 10], ['Осмотр', 5]].map(([t, gap, pre]) => ({ t, gap, ...(pre == null ? {} : { pre }) }));
  const sc = await scheme([['x', 0]], 12);
  await q(`update p_schemes set steps = $2, prep_days = 0 where id = $1`, [sc, JSON.stringify(st)]);
  const r = (await one(`insert into p_runs(pet_id, scheme_id, name, start_on) values ($1, $2, 'Курс', $3) returning id`, [pet, sc, D(1)])).id;
  const view = async () => (await steps(r)).map(x => x.due + (x.done ? '✓' : '') + (x.tdue === x.due ? '' : ' задача ' + x.tdue)).join(' '), ids = (await steps(r)).map(x => x.task_id);
  const want = (...l) => l.map(x => D(parseInt(x)) + (/✓/.test(x) ? '✓' : '')).join(' ');
  t('«Записаться» — за 7 дней до прививки, срок прививки не сдвигает', await view() === want('1', '4', '11', '16'), await view());
  await q(`update tasks set done_on = $2 where id = $1`, [ids[1], D(9)]);
  t('Записалась позже → прививка на месте', await view() === want('1', '4✓', '11', '16'), await view());
  await q(`update tasks set kind = 'event', due_date = $2, start_time = '10:30' where id = $1`, [ids[2], D(11)]);
  await q(`update tasks set done_on = $2 where id = $1`, [ids[0], D(5)]);
  t('Записана на день по расчёту, отметили предыдущий позже → запись на месте', await view() === want('1✓', '4✓', '11', '16'), await view());
  await q(`update tasks set due_date = $2 where id = $1`, [ids[2], D(13)]);
  await q(`update p_runs set start_on = $2 where id = $1`, [r, D(2)]);
  t('Запись перенесли, начало круга сдвинули → запись на месте, следующий шаг от неё', (await steps(r))[2].due === D(13) && (await steps(r))[3].due === D(18), await view());
  await q(`update tasks set kind = 'task', start_time = null, due_date = $2 where id = $1`, [ids[2], D(15)]);
  await q(`update tasks set done_on = $2 where id = $1`, [ids[0], D(4)]);
  t('Запись отменили → шаг снова по расчёту', (await steps(r))[2].due === D(14), await view());
  await q(`update tasks set done_on = null where id = $1`, [ids[1]]);
  await q(`update tasks set done_on = $2 where id = any($1)`, [[ids[2], ids[3]], D(14)]);
  t('Прививку сделали, «Записаться» не отмечали → закрылось само, следующий круг есть', (await steps(r))[1].done === D(14) && (await one(`select count(*)::int n from p_runs where prev_run = $1`, [r])).n === 1, await view());
  const v = await one(`insert into p_visits(pet_id, day, reason, clinic, next_on, next_why, prep_days) values ($1, $2, 'Кровь', 'К1', $3, 'повтор', 0) returning id, task_id`, [pet, D(0), D(20)]);
  await q(`update tasks set kind = 'event', start_time = '09:30', notes = 'Где: К1' where id = $1`, [v.task_id]);
  await q(`update p_visits set clinic = 'К2', next_on = $2 where id = $1`, [v.id, D(22)]);
  const e = await one(`select kind, notes, start_time::text at, due_date::text due from tasks where id = $1`, [v.task_id]);
  t('Приём поправили → запись цела, день новый', e.kind === 'event' && e.notes === 'Где: К1' && e.at === '09:30:00' && e.due === D(22), e);
}

console.log(`\nПроверок ${n}, ${bad ? 'ПЛОХО ' + bad : 'все прошли'}.`);
process.exit(bad ? 1 : 0);
