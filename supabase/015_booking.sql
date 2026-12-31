-- Обновление 15: «Записаться» — шаг схемы, и запись на день (решение Юли 31.12.2026).
-- Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужен 014; запустили снова 001, 006, 013 или 014 — запустить и этот файл.
-- Копия расчёта — docs/offline-pets.js (recalc, syncRun, init, visit).
--
-- 1) p_steps.pre и поле pre у шага схемы: «Записаться…» — за pre дней до следующего шага. Пусто — обычный шаг.
-- 2) Записалась — задача шага или следующего приёма становится событием (tasks.kind = 'event') на день записи:
--    расчёт её больше не двигает, следующие шаги считаются от неё.

alter table p_steps add column if not exists pre int;

create or replace function p_run_recalc(p_run uuid) returns void language plpgsql set search_path = public as $$
declare
  r p_runs; s p_steps; t tasks; sc p_schemes;
  base date; due date; all_done boolean := true; last_done date; total int := 0;
  nid uuid; prev p_steps; nxt p_steps;
begin
  select * into r from p_runs where id = p_run;
  if not found then return; end if;
  base := r.start_on;
  for s in select * from p_steps where run_id = p_run and pre is null order by idx loop
    due := base + s.gap;
    if s.task_id is not null then
      select * into t from tasks where id = s.task_id;
      if found then
        s.done_on := t.done_on;
        if t.done_on is not null and t.due_date is not null then due := t.due_date; end if;
        if t.done_on is null and t.due_date is distinct from due then
          if t.due_date is not null and (s.hand or t.kind = 'event' or (s.due_on is not null and t.due_date is distinct from s.due_on)) then
            due := t.due_date; s.hand := true;   -- срок перенесли вручную (или утренняя проверка) — оставляем, следующие шаги от него
          else
            update tasks set due_date = due where id = t.id;
          end if;
        elsif t.done_on is null then s.hand := t.kind = 'event';   -- стоит там же, где по расчёту
        end if;
      end if;
    end if;
    update p_steps set due_on = due, done_on = s.done_on, hand = s.hand where id = s.id
      and (due_on is distinct from due or done_on is distinct from s.done_on or hand <> s.hand);
    if s.done_on is null then all_done := false; else last_done := s.done_on; end if;
    base := coalesce(s.done_on, due);
  end loop;
  if last_done is null then all_done := false; end if;

  -- «Записаться»: за pre дней до следующего шага, но не раньше предыдущего. Сам срока никому не сдвигает и круг не держит
  for s in select * from p_steps where run_id = p_run and pre is not null order by idx loop
    select * into prev from p_steps where run_id = p_run and pre is null and idx < s.idx order by idx desc limit 1;
    select * into nxt from p_steps where run_id = p_run and pre is null and idx > s.idx order by idx limit 1;
    due := coalesce(greatest(coalesce(prev.done_on, prev.due_on), nxt.due_on - s.pre), r.start_on);
    if s.task_id is not null then
      select * into t from tasks where id = s.task_id;
      if found then
        s.done_on := t.done_on;
        if t.done_on is null and nxt.done_on is not null then   -- само дело сделано — записываться уже незачем
          update tasks set done_on = nxt.done_on where id = t.id;
          s.done_on := nxt.done_on;
        end if;
        if s.done_on is not null then due := coalesce(t.due_date, due);
        elsif t.due_date is distinct from due then
          if t.due_date is not null and (s.hand or (s.due_on is not null and t.due_date is distinct from s.due_on)) then
            due := t.due_date; s.hand := true;
          else
            update tasks set due_date = due where id = t.id;
          end if;
        else s.hand := false;
        end if;
      end if;
    elsif s.done_on is null then s.done_on := nxt.done_on;
    end if;
    update p_steps set due_on = due, done_on = s.done_on, hand = s.hand where id = s.id
      and (due_on is distinct from due or done_on is distinct from s.done_on or hand <> s.hand);
  end loop;

  select * into sc from p_schemes where id = r.scheme_id;
  if all_done and sc.repeat_months is not null then
    if not exists (select 1 from p_runs where prev_run = r.id) then
      -- длина нового круга — по схеме: в законченном могло не быть шага, добавленного позже
      select coalesce(sum(greatest(coalesce((x.st->>'gap')::int, 0), 0)), 0) into total
        from jsonb_array_elements(sc.steps) with ordinality x(st, n) where x.n > 1;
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

create or replace function p_run_sync(p_run uuid, p_old p_schemes, p_new p_schemes) returns void language plpgsql set search_path = public as $$
declare
  r p_runs; a p_steps[]; bt text[] := '{}'; bg int[] := '{}'; bp int[] := '{}'; st jsonb; s p_steps; t tasks;
  na int; nb int; i int; j int; ma int[]; mb int[]; v_last int := 0; pos numeric := 0;
  ord uuid[]; keys numeric[] := '{}'; ids uuid[] := '{}'; v uuid; v_kind text;
begin
  select * into r from p_runs where id = p_run;
  if not found then return; end if;
  select array_agg(x order by x.idx) into a from p_steps x where x.run_id = p_run;
  na := coalesce(array_length(a, 1), 0);
  for st in select * from jsonb_array_elements(p_new.steps) loop
    bt := bt || coalesce(st->>'t', 'Шаг');
    bg := bg || greatest(coalesce((st->>'gap')::int, 0), 0);
    bp := array_append(bp, case when st->>'pre' is not null then greatest((st->>'pre')::int, 0) end);
  end loop;
  nb := coalesce(array_length(bt, 1), 0);
  if na = 0 or nb = 0 or not exists (select 1 from p_steps where run_id = p_run and done_on is null) then return; end if;
  v_kind := p_kind(r.pet_id);

  -- кто есть кто: сначала по названию, затем по месту (шаг переименовали)
  ma := array_fill(0, array[na]); mb := array_fill(0, array[nb]);
  for i in 1..nb loop
    for j in 1..na loop
      if ma[j] = 0 and a[j].title = bt[i] and (a[j].pre is null) = (bp[i] is null) then ma[j] := i; mb[i] := j; exit; end if;
    end loop;
  end loop;
  for i in 1..least(na, nb) loop
    if ma[i] = 0 and mb[i] = 0 and (a[i].pre is null) = (bp[i] is null) then ma[i] := i; mb[i] := i; end if;
  end loop;

  for j in 1..na loop
    s := a[j];
    if s.done_on is not null and ma[j] > v_last then v_last := ma[j]; end if;
  end loop;

  for j in 1..na loop
    s := a[j];
    if ma[j] > 0 then pos := ma[j]; end if;
    if ma[j] = 0 and s.done_on is null then
      delete from p_steps where id = s.id;
    else
      ids := ids || s.id;
      keys := keys || (case when ma[j] > 0 then pos else pos + 0.5 end);
      if ma[j] > 0 then
        if s.done_on is null and s.title <> bt[ma[j]] then
          update tasks set title = bt[ma[j]] where id = s.task_id and title = s.title;
          update p_steps set title = bt[ma[j]] where id = s.id;
        end if;
        update p_steps set gap = bg[ma[j]], pre = bp[ma[j]], hand = false where id = s.id and (gap <> bg[ma[j]] or pre is distinct from bp[ma[j]]);
      end if;
    end if;
  end loop;

  for i in 1..nb loop
    if mb[i] = 0 and i > v_last then
      v := null;
      for k in 0..9 loop
        v := p_derive(r.id, 99 + i, null, k);
        exit when not exists (select 1 from p_steps where id = v);
        v := null;
      end loop;
      v := coalesce(v, gen_random_uuid());
      insert into p_steps (id, user_id, run_id, idx, title, gap, pre) values (v, r.user_id, r.id, 1000 + i, bt[i], bg[i], bp[i]);
      update p_steps set task_id = p_put_task(p_tid(v, 20), r.user_id, v_kind, bt[i], r.name, r.start_on, coalesce(p_new.remind_days, 7)) where id = v;
      ids := ids || v; keys := keys || i::numeric;
    end if;
  end loop;

  -- порядок: место в схеме, при равенстве — прежний
  select array_agg(x.id order by x.k, x.n) into ord from unnest(ids, keys) with ordinality x(id, k, n);
  update p_steps set idx = array_position(ord, id) - 1 where run_id = p_run and idx <> array_position(ord, id) - 1;

  if p_new.name <> p_old.name then
    update tasks set notes = p_new.name where done_on is null and notes = p_old.name
      and (id = r.prep_task or id in (select task_id from p_steps where run_id = p_run));
    update p_runs set name = p_new.name where id = p_run and name = p_old.name;
  end if;
  if p_new.remind_days is distinct from p_old.remind_days then
    update tasks set remind_days = nullif(coalesce(p_new.remind_days, 7), 0) where done_on is null
      and id in (select task_id from p_steps where run_id = p_run);
  end if;

  -- сроки заново; перенесённые вручную (hand) p_run_recalc оставит на месте
  update p_steps set due_on = null where run_id = p_run and done_on is null;
  perform p_run_recalc(p_run);
  perform p_run_prep(p_run, false);
  select * into r from p_runs where id = p_run;
  select * into s from p_steps where run_id = p_run order by idx desc limit 1;
  if r.prep_task is not null and s.done_on is null then
    update tasks set title = 'Записаться: ' || r.name || ' (' || lower(s.title) || ' ' || to_char(s.due_on, 'DD.MM') || ')'
      where id = r.prep_task and done_on is null and title like 'Записаться: %';
  end if;
end $$;

create or replace function p_run_init() returns trigger language plpgsql set search_path = public as $$
declare sc p_schemes; st jsonb; i int := 0; v_kind text := p_kind(new.pet_id); s p_steps; rem int;
begin
  select * into sc from p_schemes where id = new.scheme_id;
  rem := coalesce(sc.remind_days, 7);
  if not exists (select 1 from p_steps where run_id = new.id) and sc.id is not null then
    for st in select * from jsonb_array_elements(sc.steps) loop
      insert into p_steps (id, user_id, run_id, idx, title, gap, pre)
      values (p_derive(new.id, 100 + i), new.user_id, new.id, i, coalesce(st->>'t', 'Шаг'), greatest(coalesce((st->>'gap')::int, 0), 0), case when st->>'pre' is not null then greatest((st->>'pre')::int, 0) end);
      i := i + 1;
    end loop;
  end if;
  for s in select * from p_steps where run_id = new.id and task_id is null order by idx loop
    update p_steps set task_id = p_put_task(p_tid(s.id, 20), new.user_id, v_kind, s.title, new.name, new.start_on, rem) where id = s.id;
  end loop;
  perform p_run_recalc(new.id);
  return null;
end $$;

-- запись на следующий приём правка приёма не стирает
create or replace function p_visit_task() returns trigger language plpgsql set search_path = public as $$
declare v_title text; t tasks;
begin
  if new.next_on is null then
    new.task_id := null;   -- саму задачу уберёт p_unlinked (after), иначе ссылка мешает
    return new;
  end if;
  v_title := 'Ветклиника: ' || coalesce(nullif(new.next_why, ''), nullif(new.reason, ''), 'приём');
  -- уже записана (событие с временем и заметкой): правка приёма меняет только день
  select * into t from tasks where id = new.task_id and kind = 'event';
  if found then
    if t.done_on is null then
      update tasks set pet = p_kind(new.pet_id), due_date = case when tg_op = 'UPDATE' and new.next_on is not distinct from old.next_on then due_date else new.next_on end where id = t.id;
      return new;
    elsif tg_op = 'UPDATE' and new.next_on is not distinct from old.next_on then return new;
    end if;
    update tasks set kind = 'task', start_time = null, end_time = null, remind_at = null where id = t.id;   -- тот приём прошёл, это следующий
  end if;
  if tg_op = 'UPDATE' and new.next_on is not distinct from old.next_on then
    if new.task_id is not null then
      update tasks set title = v_title, notes = nullif(new.clinic, ''), pet = p_kind(new.pet_id) where id = new.task_id;
    end if;
    return new;
  end if;
  new.task_id := p_put_task(coalesce(new.task_id, p_tid(new.id, 1, new.next_on)), new.user_id, p_kind(new.pet_id), v_title, nullif(new.clinic, ''), new.next_on, 7);
  return new;
end $$;
