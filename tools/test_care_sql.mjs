// Автотест supabase/009_care.sql: поля профиля (болезни, клиника, фото) и вид приёма.
// Запуск: node tools/test_care_sql.mjs. Настоящую базу не трогает: Postgres в памяти.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildSchema, readJournal } from '../../1. Общее/База/local.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), mine = 'Питомцы\\supabase\\009_care.sql';
const sql = fs.readFileSync(path.join(HERE, '..', 'supabase', '009_care.sql'), 'utf8');
const A = '00000000-0000-0000-0000-0000000000aa', B = '00000000-0000-0000-0000-0000000000bb';
const db = await buildSchema(readJournal().filter(f => f !== mine));
const q = async (s, p) => (await db.query(s, p)).rows;
let bad = 0, n = 0;
const t = (name, ok, got) => { n++; if (!ok) bad++; console.log((ok ? 'ok   ' : 'ПЛОХО ') + name + (ok || got === undefined ? '' : ' — получилось: ' + JSON.stringify(got))); };
const fails = async (s, p) => { try { await db.query(s, p); return false; } catch (e) { return /row-level security|violates|permission denied/.test(e.message); } };
const as = who => db.exec(`reset role; select set_config('request.jwt.claims', '{"sub":"${who}"}', false); set role authenticated;`);

await db.exec(`insert into auth.users(id, email) values ('${A}', 'a@a'), ('${B}', 'b@b');`);
await as(A);
const pet = (await q(`insert into p_pets(kind, name) values ('cat', 'Кот') returning id`))[0].id;
const v = (await q(`insert into p_visits(pet_id, day, reason) values ($1, '2026-01-10', 'Осмотр') returning id`, [pet]))[0].id;
await db.exec('reset role');
await db.exec(sql);
await as(A);
await q(`update p_pets set chronic = 'болезнь-1', clinic_phone = '000' where id = $1`, [pet]);
await q(`update p_visits set kind = 'visit' where id = $1`, [v]);
await db.exec('reset role'); await db.exec(sql); await as(A);
let r = await q(`select chronic c, clinic_phone p, blood b, name n from p_pets`);
t('Повторный запуск не трогает записанное', r.length === 1 && r[0].c === 'болезнь-1' && r[0].p === '000' && r[0].b === null && r[0].n === 'Кот', r);
t('Вид приёма записан', (await q(`select kind k from p_visits`))[0].k === 'visit');
for (const k of ['labs', 'uzi', 'vax', 'narrow', null]) await q(`update p_visits set kind = $1 where id = $2`, [k, v]);
t('Все виды и «без вида» берёт', (await q(`select kind k from p_visits`))[0].k === null);
t('Другой вид не берёт', await fails(`update p_visits set kind = 'x' where id = $1`, [v]));
const pic = (await q(`insert into p_pics(pet_id, data) values ($1, 'data:image/jpeg;base64,x') returning id`, [pet]))[0].id;
await q(`update p_pets set pic_id = $1 where id = $2`, [pic, pet]);
await q(`delete from p_pics where id = $1`, [pic]);
r = await q(`select pic_id p from p_pets`);
t('Фото удалили — профиль цел, просто без фото', r.length === 1 && r[0].p === null, r);
await as(B);
t('Другой вошедший профиля не видит', (await q(`select 1 from p_pets`)).length === 0);
await q(`update p_pets set allergy = 'x'`);
await as(A);
t('И не меняет', (await q(`select allergy a from p_pets`))[0].a === null);
console.log(bad ? `\nПЛОХО: ${bad} из ${n}` : `\nВсё прошло: ${n}`);
process.exit(bad ? 1 : 0);
