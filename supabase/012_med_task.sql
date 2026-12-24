-- Обновление 12: лекарства — обычные повторяющиеся задачи, а не привычки (решение Юли 24.12.2026, пункт i20261224-31).
-- Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужен 006_offline.sql; запустили снова 001 или 006 — запустить и этот файл.
-- 1) p_med_tasks — как в 006, отличие одно: новая задача создаётся с kind = 'task'. Та же правка — docs/offline-pets.js (med).
-- 2) Уже созданные задачи лекарств (и законченных курсов: их можно продлить) переводятся туда же. Находим их по ссылке
--    из курса (p_meds.task_ids), не по названию. Срок, время, конец курса и отметки не меняются.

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
      values (tid, new.user_id, v_title, 'task', v_first, new.every_days, 'day', 'due', v_until,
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

-- Перевод — не правка человека: время правки (updated_at) остаётся прежним, иначе он перебил бы правки, ждущие связи на телефоне
alter table tasks disable trigger task_zz_touch;
update tasks t set kind = 'task'
where t.kind = 'habit' and exists (select 1 from p_meds m where t.id = any(m.task_ids));
alter table tasks enable trigger task_zz_touch;
