-- Обновление 11: «Уже дала раньше» у курса лекарства (просьба Юли 23.12.2026).
-- Имеющиеся данные не меняет: новое поле, у всех курсов 0. Запуск — 1. Общее\База\baza.mjs. Можно запускать повторно.
-- given_before — сколько приёмов дали до того, как курс завели в приложении. Задач и отметок не создаёт, только прибавляется к «Дано N из M».
alter table p_meds add column if not exists given_before int not null default 0;
alter table p_meds drop constraint if exists p_meds_given_before_check;
alter table p_meds add constraint p_meds_given_before_check check (given_before between 0 and 5000);

notify pgrst, 'reload schema';
