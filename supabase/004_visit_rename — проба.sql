-- ПРОБА 004_visit_rename.sql: делает всё по-настоящему, показывает итог красной «ошибкой» и всё отменяет — база не меняется.
-- Красный текст «ПРОБА окончена…» — это не поломка, а итог: прислать его Claude.
-- Вставить целиком в Supabase → SQL Editor → Run.
begin;
create temp table proba_n on commit drop as select (select count(*) from tasks) as tasks, (select count(*) from p_visits) as visits;

-- ===== тот же текст, что в 004_visit_rename.sql =====
-- Обновление 4: переименовала приём («Зачем пришли») или клинику — задача «Записаться: …» тоже меняется.
-- Раньше она менялась только от даты, «Записаться за» и «Зачем следующий».
-- Сначала «004_visit_rename — проба.sql». Потом вставить целиком в Supabase → SQL Editor → Run. Можно запускать повторно.
-- Нужны 001–003.

create or replace function p_visit_prep() returns trigger language plpgsql set search_path = public as $$
declare v_on date; v_title text; t tasks;
begin
  if tg_op = 'UPDATE' and new.next_on is not distinct from old.next_on and new.prep_days is not distinct from old.prep_days
     and new.next_why is not distinct from old.next_why and new.reason is not distinct from old.reason
     and new.clinic is not distinct from old.clinic then
    return new;
  end if;
  v_on := new.next_on - nullif(new.prep_days, 0);
  if v_on is null or v_on < current_date then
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
  else
    new.prep_task := p_put_task(null, new.user_id, p_kind(new.pet_id), v_title, nullif(new.clinic, ''), v_on, 0);
  end if;
  new.prep_on := v_on;
  return new;
end $$;

-- ===== проверки =====
do $$
declare pet uuid; u uuid; v uuid; r text := ''; a text; b text;
begin
  select p.id, p.user_id into pet, u from p_pets p where p.kind = 'cat' order by p.created_at limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  insert into p_visits (user_id, pet_id, day, clinic, reason, next_on, prep_days) values (u, pet, current_date, 'ПРОБА клиника', 'ПРОБА осмотр', current_date + 90, 30) returning id into v;
  update p_visits set reason = 'ПРОБА осмотр глаз', clinic = 'ПРОБА другая' where id = v;
  select t.title || ' / ' || t.notes into a from p_visits x join tasks t on t.id = x.task_id where x.id = v;
  select t.title || ' / ' || t.notes into b from p_visits x join tasks t on t.id = x.prep_task where x.id = v;
  r := r || case when a like 'Ветклиника: ПРОБА осмотр глаз / ПРОБА другая' and b like 'Записаться: ПРОБА осмотр глаз (к %) / ПРОБА другая' then ' новое название в задачах ок;' else format(' ОШИБКА: %s | %s;', a, b) end;
  delete from p_visits where id = v;
  r := r || case when not exists (select 1 from tasks where title like '%ПРОБА%') then ' удаление ок;' else ' ОШИБКА удаление;' end;
  r := r || case when (select tasks from proba_n) = (select count(*) from tasks) and (select visits from proba_n) = (select count(*) from p_visits) then ' задачи и приёмы целы ок' else ' ОШИБКА задачи/приёмы' end;
  raise exception 'ПРОБА окончена, всё отменено.%', r;
end $$;
