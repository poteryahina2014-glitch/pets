-- Обновление 9: «Срочно», «Сводка для врача», «Потерялся» и вид приёма
-- (карточка «Питомцы — поиск и история кота», пункты i20261223-19, -20, -21).
-- Имеющиеся данные не меняет: только новые пустые поля. Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно. Нужен 003_use.sql.
--
-- p_pets: chronic — хронические болезни (через запятую; пояснение — в скобках в конце), allergy, blood — группа крови,
--   clinic — клиника на случай «Срочно», clinic_phone — телефоны (по одному в строке), clinic_info — адрес, часы, второй филиал,
--   look — «окрас и вид» и marks — особые приметы для картинки «Потерялся», pic_id — фото (p_pics).
-- p_visits.kind — что это было: visit приём, labs анализы, uzi УЗИ, vax прививка, narrow узкий врач; пусто — не указано.
--   Лечащий врач — врач последнего приёма вида visit (решение Юли 23.12.2026), считает приложение.

alter table p_pets add column if not exists chronic text;
alter table p_pets add column if not exists allergy text;
alter table p_pets add column if not exists blood text;
alter table p_pets add column if not exists clinic text;
alter table p_pets add column if not exists clinic_phone text;
alter table p_pets add column if not exists clinic_info text;
alter table p_pets add column if not exists look text;
alter table p_pets add column if not exists marks text;
alter table p_pets add column if not exists pic_id uuid references p_pics on delete set null;

alter table p_visits add column if not exists kind text;
alter table p_visits drop constraint if exists p_visits_kind_check;
alter table p_visits add constraint p_visits_kind_check check (kind in ('visit', 'labs', 'uzi', 'vax', 'narrow'));

notify pgrst, 'reload schema';
