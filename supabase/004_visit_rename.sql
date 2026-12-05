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
