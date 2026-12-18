-- Обновление 5: удалённая в «Задачах» задача приёма или «проверить до» больше не возвращается (пункт i20261124-47, 18.12.2026).
-- Было: удалила задачу → ссылка task_id обнулялась (on delete set null) → это UPDATE записи → триггер тут же создавал задачу заново.
-- И любая правка записи (название, клиника) возвращала задаче дату из Питомцев и снимала «сделано», даже если её перенесли в «Задачах».
-- Стало: задача создаётся и получает срок только при новой записи или смене даты; без смены даты — меняются только название и заметка.
-- Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужны 001–004.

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
  -- дата та же и период не открыли заново: задачу не создаём (удалила — значит, не нужна) и срок не трогаем
  if tg_op = 'UPDATE' and new.check_on is not distinct from old.check_on and old.end_on is null then
    if new.task_id is not null then
      update tasks set title = v_title, notes = v_notes, pet = p_kind(new.pet_id) where id = new.task_id;
    end if;
    return new;
  end if;
  new.task_id := p_put_task(new.task_id, new.user_id, p_kind(new.pet_id), v_title, v_notes, new.check_on, 7);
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
  new.task_id := p_put_task(new.task_id, new.user_id, p_kind(new.pet_id), v_title, nullif(new.clinic, ''), new.next_on, 7);
  return new;
end $$;
