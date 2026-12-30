-- Обновление 14: шаг схемы, перенесённый вручную, остаётся на месте (решение Юли 30.12.2026, пункт i20261230-16).
-- Раньше перенос терялся при следующем пересчёте: отметили более ранний шаг — срок считался заново.
-- Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужен 013; запустили снова 001, 006 или 013 — запустить и этот файл.
-- Копия расчёта — docs/offline-pets.js (recalc, syncRun). p_steps.hand — «перенесён вручную»;
-- снимается, если правили интервал этого шага, сдвинули начало круга или срок совпал с расчётным.

alter table p_steps add column if not exists hand boolean not null default false;

create or replace function p_run_recalc(p_run uuid) returns void language plpgsql set search_path = public as $$
declare
  r p_runs; s p_steps; t tasks; sc p_schemes;
  base date; due date; all_done boolean := true; last_done date; total int := 0;
  nid uuid;
begin
  select * into r from p_runs where id = p_run;
  if not found then return; end if;
  base := r.start_on;
  for s in select * from p_steps where run_id = p_run order by idx loop
    due := base + s.gap;
    if s.task_id is not null then
      select * into t from tasks where id = s.task_id;
      if found then
        s.done_on := t.done_on;
        if t.done_on is not null and t.due_date is not null then due := t.due_date; end if;
        if t.done_on is null and t.due_date is distinct from due then
          if t.due_date is not null and (s.hand or (s.due_on is not null and t.due_date is distinct from s.due_on)) then
            due := t.due_date; s.hand := true;   -- срок перенесли вручную (или утренняя проверка) — оставляем, следующие шаги от него
          else
            update tasks set due_date = due where id = t.id;
          end if;
        elsif t.done_on is null then s.hand := false;   -- стоит там же, где по расчёту
        end if;
      end if;
    end if;
    update p_steps set due_on = due, done_on = s.done_on, hand = s.hand where id = s.id
      and (due_on is distinct from due or done_on is distinct from s.done_on or hand <> s.hand);
    if s.done_on is null then all_done := false; else last_done := s.done_on; end if;
    base := coalesce(s.done_on, due);
  end loop;
  if last_done is null then all_done := false; end if;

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

-- подогнать незаконченный круг под схему
create or replace function p_run_sync(p_run uuid, p_old p_schemes, p_new p_schemes) returns void language plpgsql set search_path = public as $$
declare
  r p_runs; a p_steps[]; bt text[] := '{}'; bg int[] := '{}'; st jsonb; s p_steps; t tasks;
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
  end loop;
  nb := coalesce(array_length(bt, 1), 0);
  if na = 0 or nb = 0 or not exists (select 1 from p_steps where run_id = p_run and done_on is null) then return; end if;
  v_kind := p_kind(r.pet_id);

  -- кто есть кто: сначала по названию, затем по месту (шаг переименовали)
  ma := array_fill(0, array[na]); mb := array_fill(0, array[nb]);
  for i in 1..nb loop
    for j in 1..na loop
      if ma[j] = 0 and a[j].title = bt[i] then ma[j] := i; mb[i] := j; exit; end if;
    end loop;
  end loop;
  for i in 1..least(na, nb) loop
    if ma[i] = 0 and mb[i] = 0 then ma[i] := i; mb[i] := i; end if;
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
        update p_steps set gap = bg[ma[j]], hand = false where id = s.id and gap <> bg[ma[j]];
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
      insert into p_steps (id, user_id, run_id, idx, title, gap) values (v, r.user_id, r.id, 1000 + i, bt[i], bg[i]);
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

-- «Сдвинуть начало» — все несделанные шаги считаются заново
create or replace function p_run_moved() returns trigger language plpgsql set search_path = public as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  update p_steps set hand = false where run_id = new.id and hand;
  perform p_run_recalc(new.id);
  return null;
end $$;

-- перенесённые до этого обновления: срок стоит не там, где его поставил бы расчёт
update p_steps s set hand = true
from (select id, lag(coalesce(done_on, due_on)) over (partition by run_id order by idx) prev from p_steps) x
where x.id = s.id and s.done_on is null and not s.hand and s.due_on <> x.prev + s.gap;
