-- Обновление 6: Питомцы без интернета (карточка «Работа без интернета», пункт i20261121-08, 22.12.2026).
-- Имеющиеся данные не меняет: новый пустой столбец updated_at (у заметок — created_at) и правила для отложенных записей.
-- Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужны 001–005 и «Задачи» 040_offline.sql (offline_ops, tm.at).
-- Запустили снова 001–005 — запустить и этот файл: он заменяет их функции.
--
-- 1) Повторная отправка новой записи ничего не делает: раньше BEFORE-триггеры успевали создать вторую задачу
--    ещё до «on conflict do nothing». Запись, которую тем временем удалили, повтор не возвращает (номер — в offline_ops).
-- 2) Номера задач, шагов и кругов, которые создаёт база, считаются из номера записи (p_derive) — устройство без связи
--    считает те же, и отметка дозы нового курса попадает в ту же задачу. Та же формула — docs/offline-pets.js.
-- 3) «Сегодня» и время правки у отложенной записи — когда её сделали, а не когда она дошла (p_now, p_today):
--    иначе курс, начатый без связи, начинался бы с дня отправки, и отметки легли бы не на те дни.
-- 4) Удалённая в «Задачах» задача приёма лекарства, «Записаться» или дня рождения не возвращается от правки названия
--    (как уже было у приёма и корма, 005).

-- ---------- время ----------
create or replace function p_now() returns timestamptz language sql stable as $$
  select least(coalesce(nullif(current_setting('tm.at', true), '')::timestamptz, now()), now())
$$;
create or replace function p_today() returns date language sql stable as $$
  select (public.p_now() at time zone 'Europe/Kiev')::date
$$;

do $$
declare t text;
begin
  alter table p_notes add column if not exists created_at timestamptz;
  alter table p_notes alter column created_at set default now();
  foreach t in array array['p_pets', 'p_weights', 'p_periods', 'p_visits', 'p_notes', 'p_meds', 'p_schemes', 'p_runs', 'p_steps', 'p_blocks'] loop
    execute format('alter table %I add column if not exists updated_at timestamptz', t);
  end loop;
end $$;

-- когда запись правил человек. Правки самой базы (ссылки на задачи, сроки шагов) не считаются: глубина больше 1.
create or replace function p_touch() returns trigger language plpgsql set search_path = public as $$
begin
  if pg_trigger_depth() > 1 or (to_jsonb(new) - 'updated_at') is not distinct from (to_jsonb(old) - 'updated_at') then
    new.updated_at := old.updated_at;
  else
    new.updated_at := greatest(old.updated_at,
      least(case when new.updated_at is distinct from old.updated_at then new.updated_at else now() end, now()));
  end if;
  return new;
end $$;

-- ---------- повторная и отложенная отправка ----------
create or replace function p_guard() returns trigger language plpgsql set search_path = public as $$
declare v_there boolean; v_at timestamptz;
begin
  -- записи самой базы и восстановление из копии (без входа) не трогаем
  if auth.uid() is null or pg_trigger_depth() > 1 then return new; end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended(new.id::text, 0));   -- та же запись летит дважды сразу
    execute format('select exists (select 1 from %I where id = $1)', tg_table_name) into v_there using new.id;
    if v_there or exists (select 1 from offline_ops where op_id = new.id) then return null; end if;
    v_at := (to_jsonb(new) ->> 'created_at')::timestamptz;
  elsif new.updated_at is distinct from old.updated_at then
    v_at := new.updated_at;
  end if;
  if v_at < now() then perform set_config('tm.at', v_at::text, true); end if;
  return new;
end $$;

-- номер удалённой записи — чтобы запоздавший повтор её не вернул
create or replace function p_gone() returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() = old.user_id then
    insert into offline_ops (op_id, user_id, applied) values (old.id, old.user_id, true) on conflict (op_id) do nothing;
  end if;
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['p_pets', 'p_weights', 'p_periods', 'p_visits', 'p_notes', 'p_meds', 'p_schemes', 'p_runs', 'p_blocks'] loop
    execute format('drop trigger if exists p_aa_guard on %I', t);     -- имя на aa: раньше остальных триггеров
    execute format('create trigger p_aa_guard before insert or update on %I for each row execute function p_guard()', t);
    execute format('drop trigger if exists p_zz_gone on %I', t);
    execute format('create trigger p_zz_gone after delete on %I for each row execute function p_gone()', t);
  end loop;
  foreach t in array array['p_pets', 'p_weights', 'p_periods', 'p_visits', 'p_notes', 'p_meds', 'p_schemes', 'p_runs', 'p_steps', 'p_blocks'] loop
    execute format('drop trigger if exists zz_touch on %I', t);       -- имя на zz: после остальных
    execute format('create trigger zz_touch before update on %I for each row execute function p_touch()', t);
  end loop;
end $$;
-- задачи питомцев (уход) — тоже
drop trigger if exists p_aa_guard on tasks;
create trigger p_aa_guard before insert on tasks for each row when (new.pet is not null) execute function p_guard();
drop trigger if exists p_zz_gone on tasks;
create trigger p_zz_gone after delete on tasks for each row when (old.pet is not null) execute function p_gone();

-- отметка, отправленная позже, хранит время, когда её сделали
create or replace function p_log_at() returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and nullif(current_setting('tm.at', true), '') is not null then new.created_at := p_now(); end if;
  return new;
end $$;
drop trigger if exists p_log_at on task_log;
create trigger p_log_at before insert on task_log for each row execute function p_log_at();

-- ---------- номера, одинаковые в базе и на устройстве ----------
-- последние 8 знаков номера записи + место (что за задача) и дата. Места: 1 приём, 2 «Записаться» приёма, 3 корм,
-- 11… приёмы лекарства, 20 шаг, 30 «Записаться» круга, 40 следующий круг, 100… шаги круга.
create or replace function p_derive(p_rec uuid, p_slot int, p_on date default null, p_n int default 0) returns uuid language sql immutable as $$
  select (left(p_rec::text, 28) || lpad(to_hex((('x' || right(p_rec::text, 8))::bit(32)::bigint
    + p_slot::bigint * 1000000 + coalesce(p_on - date '2000-01-01', 0) + p_n::bigint * 200000000) % 4294967296), 8, '0'))::uuid
$$;
-- номер для новой задачи: занят — следующий
create or replace function p_tid(p_rec uuid, p_slot int, p_on date default null) returns uuid language plpgsql stable set search_path = public as $$
declare v uuid;
begin
  for i in 0..9 loop
    v := p_derive(p_rec, p_slot, p_on, i);
    if not exists (select 1 from tasks where id = v) then return v; end if;
  end loop;
  return gen_random_uuid();
end $$;

-- ---------- задачи (были в 001, 002, 004, 005; изменено: номера, «сегодня», не возвращать удалённое) ----------
create or replace function p_put_task(p_id uuid, p_user uuid, p_pet text, p_title text, p_notes text, p_due date, p_remind int)
returns uuid language plpgsql set search_path = public as $$
declare tid uuid := p_id;
begin
  if tid is not null and exists (select 1 from tasks where id = tid) then
    update tasks set title = p_title, notes = p_notes, pet = p_pet,
      remind_days = nullif(p_remind, 0),
      done_on = case when due_date is distinct from p_due then null else done_on end,
      due_date = p_due
    where id = tid;
  else
    insert into tasks (id, user_id, title, notes, due_date, pet, section_id, remind_days, created_at)
    values (coalesce(tid, gen_random_uuid()), p_user, p_title, p_notes, p_due, p_pet, p_section(p_user), nullif(p_remind, 0), p_now())
    returning id into tid;
  end if;
  return tid;
end $$;

create or replace function p_next_bday(b date) returns date language sql stable set search_path = public as $$
  select case when d >= p_today() then d else (d + interval '1 year')::date end
  from (select (b + make_interval(years => extract(year from age(p_today(), b))::int))::date as d) x
$$;
create or replace function p_pet_bday() returns trigger language plpgsql set search_path = public as $$
begin
  if new.birthday is null then
    new.bday_task := null;   -- саму задачу уберёт p_pet_unlinked
    return new;
  end if;
  if new.bday_task is not null and exists (select 1 from tasks where id = new.bday_task) then
    update tasks set title = '🎂 День рождения: ' || new.name, pet = new.kind,
      due_date = case when tg_op = 'INSERT' or new.birthday is distinct from old.birthday
                      then p_next_bday(new.birthday) else due_date end
    where id = new.bday_task;
  elsif tg_op = 'UPDATE' and new.birthday is not distinct from old.birthday then
    return new;   -- событие удалили в «Задачах» — от смены имени не возвращаем
  else
    insert into tasks (user_id, title, kind, due_date, repeat_every, repeat_unit, repeat_from, pet, section_id)
    values (new.user_id, '🎂 День рождения: ' || new.name, 'event', p_next_bday(new.birthday), 1, 'year', 'due', new.kind, p_section(new.user_id))
    returning id into new.bday_task;
  end if;
  return new;
end $$;

create or replace function p_period_task() returns trigger language plpgsql set search_path = public as $$
declare what text; v_title text; v_notes text;
begin
  if new.check_on is null or new.end_on is not null then
    new.task_id := null;   -- саму задачу уберёт p_unlinked (after), иначе ссылка мешает
    return new;
  end if;
  what := case new.type when 'food' then 'Корм' when 'litter' then 'Наполнитель' else '' end;
  v_title := trim(what || ' «' || new.name || '»: ' || case when new.type = 'food' then 'спросить врача, продолжать ли' else 'проверить' end);
  v_notes := nullif(concat_ws(E'\n', new.reason, new.note), '');
  if tg_op = 'UPDATE' and new.check_on is not distinct from old.check_on and old.end_on is null then
    if new.task_id is not null then
      update tasks set title = v_title, notes = v_notes, pet = p_kind(new.pet_id) where id = new.task_id;
    end if;
    return new;
  end if;
  new.task_id := p_put_task(coalesce(new.task_id, p_tid(new.id, 3, new.check_on)), new.user_id, p_kind(new.pet_id), v_title, v_notes, new.check_on, 7);
  return new;
end $$;

create or replace function p_visit_task() returns trigger language plpgsql set search_path = public as $$
declare v_title text;
begin
  if new.next_on is null then
    new.task_id := null;   -- саму задачу уберёт p_unlinked (after), иначе ссылка мешает
    return new;
  end if;
  v_title := 'Ветклиника: ' || coalesce(nullif(new.next_why, ''), nullif(new.reason, ''), 'приём');
  if tg_op = 'UPDATE' and new.next_on is not distinct from old.next_on then
    if new.task_id is not null then
      update tasks set title = v_title, notes = nullif(new.clinic, ''), pet = p_kind(new.pet_id) where id = new.task_id;
    end if;
    return new;
  end if;
  new.task_id := p_put_task(coalesce(new.task_id, p_tid(new.id, 1, new.next_on)), new.user_id, p_kind(new.pet_id), v_title, nullif(new.clinic, ''), new.next_on, 7);
  return new;
end $$;

create or replace function p_visit_prep() returns trigger language plpgsql set search_path = public as $$
declare v_on date; v_title text; t tasks; v_same boolean := false;
begin
  if tg_op = 'UPDATE' then
    v_same := new.next_on is not distinct from old.next_on and new.prep_days is not distinct from old.prep_days;
    if v_same and new.next_why is not distinct from old.next_why and new.reason is not distinct from old.reason
       and new.clinic is not distinct from old.clinic then
      return new;
    end if;
  end if;
  v_on := new.next_on - nullif(new.prep_days, 0);
  if v_on is null or v_on < p_today() then
    new.prep_task := null; new.prep_on := null;   -- несделанную задачу уберёт p_prep_gone (after)
    return new;
  end if;
  v_title := 'Записаться: ' || coalesce(nullif(new.next_why, ''), nullif(new.reason, ''), 'приём') || ' (к ' || to_char(new.next_on, 'DD.MM') || ')';
  select * into t from tasks where id = new.prep_task;
  if found then
    if t.done_on is null then
      update tasks set title = v_title, notes = nullif(new.clinic, ''),
        due_date = case when t.due_date is not distinct from old.prep_on then v_on else t.due_date end
      where id = t.id;
    end if;
  elsif v_same then
    return new;   -- «Записаться» удалили в «Задачах» — от переименования не возвращаем
  else
    new.prep_task := p_put_task(p_tid(new.id, 2, v_on), new.user_id, p_kind(new.pet_id), v_title, nullif(new.clinic, ''), v_on, 0);
  end if;
  new.prep_on := v_on;
  return new;
end $$;

create or replace function p_med_tasks() returns trigger language plpgsql set search_path = public as $$
declare
  n int; i int; tid uuid; ids uuid[] := '{}'; v_title text; v_first date; v_until date; v_amt text;
  t tasks; v_same boolean := false;
begin
  if tg_op = 'DELETE' then
    delete from tasks where id = any(coalesce(old.task_ids, '{}'));
    return old;
  end if;
  if tg_op = 'UPDATE' then
    v_same := new.start_on = old.start_on and new.end_on = old.end_on and new.every_days = old.every_days
      and new.times = old.times and new.stopped_on is not distinct from old.stopped_on;
  end if;
  n := coalesce(array_length(new.times, 1), 0);
  v_until := least(new.end_on, coalesce(new.stopped_on, new.end_on));
  -- первый срок: ближайший день приёма, не раньше сегодня (прошлые дни в утреннюю проверку не попадают)
  v_first := new.start_on;
  if v_first < p_today() then
    v_first := new.start_on + ((p_today() - new.start_on + new.every_days - 1) / new.every_days) * new.every_days;
  end if;
  v_amt := replace(rtrim(rtrim(new.amount::text, '0'), '.'), '.', ',');
  for i in 1..n loop
    v_title := '💊 ' || new.name || ' — ' || v_amt || ' ' || new.unit
      || case when n > 1 then ' (' || new.times[i] || ')' else '' end;
    tid := case when tg_op = 'UPDATE' then old.task_ids[i] end;
    select * into t from tasks where id = tid;
    if found then
      update tasks set title = v_title, pet = p_kind(new.pet_id), remind_at = new.times[i]::time,
        repeat_every = new.every_days, repeat_until = v_until,
        due_date = case when t.done_on is null and (old.start_on <> new.start_on or old.every_days <> new.every_days)
                        then v_first else t.due_date end,
        reminded_on = case when t.remind_at is distinct from new.times[i]::time then null else t.reminded_on end
      where id = tid;
      -- курс продлили — закрытая задача снова идёт
      if t.done_on is not null and v_until > t.done_on then
        update tasks set done_on = null,
          due_date = t.done_on + new.every_days
        where id = tid;
      end if;
    elsif tid is not null and v_same then
      null;   -- задачу удалили в «Задачах», расписание то же — не возвращаем (номер остаётся: места приёмов не сдвигаются)
    elsif v_first <= v_until then
      tid := p_tid(new.id, 10 + i, v_first);
      insert into tasks (id, user_id, title, kind, due_date, repeat_every, repeat_unit, repeat_from, repeat_until,
                         remind_at, pet, section_id, created_at)
      values (tid, new.user_id, v_title, 'habit', v_first, new.every_days, 'day', 'due', v_until,
              new.times[i]::time, p_kind(new.pet_id), p_section(new.user_id), p_now());
    else
      tid := null;
    end if;
    if tid is not null then ids := ids || tid; end if;
  end loop;
  -- времён стало меньше — лишние задачи убрать (сделанные отметки остаются в истории курса только у оставшихся)
  if tg_op = 'UPDATE' then
    delete from tasks where id = any(coalesce(old.task_ids, '{}')) and not (id = any(ids));
  end if;
  new.task_ids := ids;
  return new;
end $$;

-- ---------- схемы ----------
create or replace function p_run_recalc(p_run uuid) returns void language plpgsql set search_path = public as $$
declare
  r p_runs; s p_steps; t tasks; sc p_schemes;
  base date; due date; all_done boolean := true; last_done date; total int := 0; first boolean := true;
  nid uuid;
begin
  select * into r from p_runs where id = p_run;
  if not found then return; end if;
  base := r.start_on;
  for s in select * from p_steps where run_id = p_run order by idx loop
    due := base + s.gap;
    if not first then total := total + s.gap; end if;
    first := false;
    if s.task_id is not null then
      select * into t from tasks where id = s.task_id;
      if found then
        s.done_on := t.done_on;
        if t.done_on is not null and t.due_date is not null then due := t.due_date; end if;
        if t.done_on is null and t.due_date is distinct from due then
          if s.due_on is not null and t.due_date is not null and t.due_date is distinct from s.due_on then
            due := t.due_date;   -- срок перенесли вручную (или утренняя проверка) — оставляем, следующие шаги от него
          else
            update tasks set due_date = due where id = t.id;
          end if;
        end if;
      end if;
    end if;
    update p_steps set due_on = due, done_on = s.done_on where id = s.id
      and (due_on is distinct from due or done_on is distinct from s.done_on);
    if s.done_on is null then all_done := false; else last_done := s.done_on; end if;
    base := coalesce(s.done_on, due);
  end loop;
  if last_done is null then all_done := false; end if;

  select * into sc from p_schemes where id = r.scheme_id;
  if all_done and sc.repeat_months is not null then
    if not exists (select 1 from p_runs where prev_run = r.id) then
      nid := p_derive(r.id, 40);
      if exists (select 1 from p_runs where id = nid) then nid := gen_random_uuid(); end if;
      insert into p_runs (id, user_id, pet_id, scheme_id, name, start_on, prev_run, created_at)
      values (nid, r.user_id, r.pet_id, r.scheme_id, r.name,
              (last_done + make_interval(months => sc.repeat_months))::date - total, r.id, p_now());
    end if;
  elsif not all_done then
    -- отметку отменили — несделанный следующий круг убрать
    delete from p_runs n where n.prev_run = r.id
      and not exists (select 1 from p_steps x where x.run_id = n.id and x.done_on is not null);
  end if;
end $$;

create or replace function p_run_init() returns trigger language plpgsql set search_path = public as $$
declare sc p_schemes; st jsonb; i int := 0; v_kind text := p_kind(new.pet_id); s p_steps; rem int;
begin
  select * into sc from p_schemes where id = new.scheme_id;
  rem := coalesce(sc.remind_days, 7);
  if not exists (select 1 from p_steps where run_id = new.id) and sc.id is not null then
    for st in select * from jsonb_array_elements(sc.steps) loop
      insert into p_steps (id, user_id, run_id, idx, title, gap)
      values (p_derive(new.id, 100 + i), new.user_id, new.id, i, coalesce(st->>'t', 'Шаг'), greatest(coalesce((st->>'gap')::int, 0), 0));
      i := i + 1;
    end loop;
  end if;
  for s in select * from p_steps where run_id = new.id and task_id is null order by idx loop
    update p_steps set task_id = p_put_task(p_tid(s.id, 20), new.user_id, v_kind, s.title, new.name, new.start_on, rem) where id = s.id;
  end loop;
  perform p_run_recalc(new.id);
  return null;
end $$;

create or replace function p_run_prep(p_run uuid, p_new boolean) returns void language plpgsql set search_path = public as $$
declare r p_runs; sc p_schemes; last p_steps; t tasks; v_on date; v_title text;
begin
  select * into r from p_runs where id = p_run;
  if not found then return; end if;
  select * into sc from p_schemes where id = r.scheme_id;
  select * into last from p_steps where run_id = p_run order by idx desc limit 1;
  if not found then return; end if;
  -- круг закончен — несделанное «Записаться» не нужно
  if last.done_on is not null then
    if r.prep_task is not null then
      update p_runs set prep_task = null, prep_on = null where id = p_run;
    end if;
    return;
  end if;
  v_on := last.due_on - nullif(sc.prep_days, 0);
  if v_on is null or v_on < p_today() then return; end if;
  v_title := 'Записаться: ' || r.name || ' (' || lower(last.title) || ' ' || to_char(last.due_on, 'DD.MM') || ')';
  select * into t from tasks where id = r.prep_task;
  if found then
    if t.done_on is null and r.prep_on is distinct from v_on then
      update tasks set title = v_title,
        due_date = case when t.due_date is not distinct from r.prep_on then v_on else t.due_date end
      where id = t.id;
      update p_runs set prep_on = v_on where id = p_run;
    end if;
  elsif p_new and not exists (select 1 from p_steps where run_id = p_run and done_on is not null) then
    update p_runs set prep_task = p_put_task(p_tid(r.id, 30, v_on), r.user_id, p_kind(r.pet_id), v_title, r.name, v_on, 0), prep_on = v_on where id = p_run;
  end if;
end $$;
