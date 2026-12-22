-- Обновление 7: анализы, документы под приёмами, «Врач» в приёме
-- (карточка «Питомцы — поиск и история кота», пункты i20261222-23, -25, i20261205-05).
-- Имеющиеся данные не меняет. Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужен 006_offline.sql.
--
-- 1) p_visits.doctor — врач отдельно от клиники.
-- 2) p_labs — бланк анализа (кровь или моча). Показатели и норма — своего бланка: rows = [{g, n, u, lo, hi, v}]
--    (раздел, название, единица, норма от, до, значение). Пустой rows — анализ был, а бланка на руках нет.
-- 3) p_docs — список документов; сами файлы — в закрытом хранилище pets-docs, папка = номер владельца.
--    Один документ бывает у нескольких приёмов (visit_ids) и анализов (doc_ids у p_labs).

alter table p_visits add column if not exists doctor text;

create table if not exists p_docs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  pet_id uuid not null references p_pets on delete cascade,
  title text not null,
  path text not null,
  mime text not null default 'image/jpeg',
  bytes int,
  visit_ids uuid[] not null default '{}',
  ord int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  constraint p_docs_own_path check (path like user_id::text || '/%')
);
create table if not exists p_labs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  pet_id uuid not null references p_pets on delete cascade,
  kind text not null default 'blood' check (kind in ('blood', 'urine')),
  day date not null,
  clinic text,
  note text,
  rows jsonb not null default '[]' check (jsonb_typeof(rows) = 'array'),
  doc_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['p_docs', 'p_labs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own on %I', t);
    execute format('create policy own on %I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and exists (select 1 from p_pets p where p.id = pet_id and p.user_id = auth.uid()))', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('revoke all on %I from anon', t);
    -- работа без интернета: повтор не удваивает, удалённое не возвращается, время правки — своё (006)
    execute format('drop trigger if exists p_aa_guard on %I', t);
    execute format('create trigger p_aa_guard before insert or update on %I for each row execute function p_guard()', t);
    execute format('drop trigger if exists p_zz_gone on %I', t);
    execute format('create trigger p_zz_gone after delete on %I for each row execute function p_gone()', t);
    execute format('drop trigger if exists zz_touch on %I', t);
    execute format('create trigger zz_touch before update on %I for each row execute function p_touch()', t);
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table %I', t);
    end if;
  end loop;
end $$;

-- ---------- закрытое хранилище файлов ----------
-- public = false: по прямой ссылке файл не открыть, только со входом владельца. На тестовой базе хранилища нет — пропускаем.
do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('pets-docs', 'pets-docs', false, 10485760, array['image/jpeg', 'application/pdf'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  drop policy if exists pets_docs_read on storage.objects;
  create policy pets_docs_read on storage.objects for select to authenticated
    using (bucket_id = 'pets-docs' and (storage.foldername(name))[1] = auth.uid()::text);
  drop policy if exists pets_docs_add on storage.objects;
  create policy pets_docs_add on storage.objects for insert to authenticated
    with check (bucket_id = 'pets-docs' and (storage.foldername(name))[1] = auth.uid()::text);
  drop policy if exists pets_docs_del on storage.objects;
  create policy pets_docs_del on storage.objects for delete to authenticated
    using (bucket_id = 'pets-docs' and (storage.foldername(name))[1] = auth.uid()::text);
end $$;
