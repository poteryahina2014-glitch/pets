(function(){
"use strict";
/* «Питомцы»: всё про питомцев. Данные — таблицы p_* в общем Supabase; напоминания — задачи «Задач» (tasks.pet).
   Задачи по лекарствам, схемам, ветклинике и корму создают триггеры базы (001_pets.sql), приложение только отмечает их. */
const $=s=>document.querySelector(s);
const main=$("#main");
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ls={get(k,d){try{const v=localStorage.getItem("pets:"+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem("pets:"+k,JSON.stringify(v))}catch(e){}}};
const KINDS={cat:{icon:"🐱",name:"Кот",def:"Котик"},bird:{icon:"🦜",name:"Птица",def:"Попугай"}};
const UNITS=["табл.","г","мл","капли","шт.","пипетка"];
const PTYPES=["food","litter","other"];
// плавность — motion.js; не загрузилась — всё работает без неё
if(!window.MO){const no=()=>{},rm=el=>el.remove();window.MO={before:no,after:no,opened:no,closed:no,viewed:no,unviewed:rm,pic:no,toastIn:no,toastOut:rm}}

/* ---------- даты: строки 'YYYY-MM-DD' в местном времени ---------- */
const pad=n=>String(n).padStart(2,"0");
const iso=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parse=s=>{const [y,m,d]=s.split("-").map(Number);return new Date(y,m-1,d)};
const today=()=>iso(new Date());
const addDays=(s,n)=>{const d=parse(s);d.setDate(d.getDate()+n);return iso(d)};
const daysBetween=(a,b)=>Math.round((parse(b)-parse(a))/864e5);
const fmt=s=>s?`${s.slice(8,10)}.${s.slice(5,7)}.${s.slice(0,4)}`:"";
const fmtShort=s=>{if(!s)return"";const y=s.slice(0,4)===today().slice(0,4);return y?`${s.slice(8,10)}.${s.slice(5,7)}`:fmt(s)};
function plural(n,a,b,c){const m=Math.abs(n)%10,h=Math.abs(n)%100;return n+" "+(m===1&&h!==11?a:m>=2&&m<=4&&(h<12||h>14)?b:c)}
const num=v=>{const x=parseFloat(String(v??"").replace(",","."));return isFinite(x)?x:null};
const n2=x=>String(Math.round(x*1000)/1000).replace(".",",");
function age(b){
  if(!b)return"";const t=parse(today()),d=parse(b);
  let m=(t.getFullYear()-d.getFullYear())*12+t.getMonth()-d.getMonth();if(t.getDate()<d.getDate())m--;
  if(m<0)return"";const y=Math.floor(m/12),r=m%12;
  return [y?plural(y,"год","года","лет"):"",r?plural(r,"месяц","месяца","месяцев"):""].filter(Boolean).join(" ")||"меньше месяца";
}
function dueBadge(d,soonDays){
  if(!d)return"";const n=daysBetween(today(),d);
  if(n<0)return `<span class="badge b-late">просрочено ${plural(-n,"день","дня","дней")}</span>`;
  if(n===0)return `<span class="badge b-now">сегодня</span>`;
  if(n===1)return `<span class="badge ${soonDays?"b-soon":"b-date"}">завтра</span>`;
  return `<span class="badge ${n<=(soonDays||0)?"b-soon":"b-date"}">${n<=14?"через "+plural(n,"день","дня","дней"):fmtShort(d)}</span>`;
}

/* ---------- база ---------- */
// обёртка offline.js: без интернета отвечает из снимка на устройстве и копит правки (особенности Питомцев — offline-pets.js)
let said=0;   // «Сохранено здесь…» не перебивать обычным «Сохранено»
const sb=OFF.client(o=>supabase.createClient(CONFIG.url,CONFIG.key,o),Object.assign(OFF_PETS,{uid:()=>user?user.id:null,say:t=>{said=Date.now();toast(t,4000)},reload:()=>load()}));
const TABLES=["p_pets","p_weights","p_periods","p_visits","p_notes","p_meds","p_schemes","p_runs","p_steps","p_blocks","p_labs","p_docs"];
// таблицы и поле «Врач» из 007_health.sql: пока его не запустили, приложение работает как раньше — без анализов и документов
const NEW=["p_labs","p_docs"],ready=()=>ls.get("health","")==="1";
if(!window.Themes)window.Themes={fromUser(){},picker:()=>"",wire(){}}; // темы не догрузились — приложение работает без них
let S=null,user=null,tab=ls.get("tab","today"),petId=ls.get("pet",null),busy=0;
const ok=r=>{if(r.error)throw r.error;return r.data};
// база молча отдаёт не больше 1000 строк за запрос — берём порциями (как callAll в «Задачах»)
const PAGE=1000;
async function all(make){
  const out=[];
  for(let i=0;;i+=PAGE){const r=await make().range(i,i+PAGE-1);if(r.error)throw r.error;out.push(...r.data);if(r.data.length<PAGE)return out}
}
// Показать таблицы (с сервера или из снимка на устройстве; поверх — ещё не отправленное)
function show(t){
  const d={};TABLES.forEach(k=>d[k.slice(2)]=t[k]||[]);
  d.tasks=t.tasks;d.logs=t.task_log;d.sections=t.sections;
  S=d;render();
}
let shown=-1;   // OFF.made() у того, что на экране
async function fromDevice(){
  if(!await OFF.has("p_pets"))return false;
  for(;;){
    const m=OFF.made(),t=await OFF.overlay();
    if(m!==OFF.made())continue;   // пока читали, что-то нажали — перечитать
    if(user){shown=m;show(t)}
    return true;
  }
}
// одновременно — только одна загрузка; попросили ещё раз — повторим после неё. Ответ: true — показано свежее из базы
let running=null,again=false;
function load(){
  if(running){again=true;return running}
  running=(async()=>{let r;do{again=false;r=await loadOnce()}while(again&&user);return r})().finally(()=>{running=null;unsentMark()});
  return running;
}
async function loadOnce(){
  if(!user)return false;
  // сразу — то, что запомнено на устройстве, вместе с только что нажатым; потом — свежее из базы
  if(!S||shown!==OFF.made())await fromDevice().catch(e=>console.error(e));
  await OFF.sync();
  try{
    for(let n=0;n<4&&user&&!OFF.off;n++){
      const v=OFF.ver(),m=OFF.made(),t=await fetchAll();
      if(OFF.off||!user)break;
      OFF.put(t,v);
      const o=await OFF.overlay(t);
      if((v!==OFF.ver()||m!==OFF.made())&&n<3)continue;   // пока грузили, что-то нажали или отправили — это уже старое
      if(!user)break;
      shown=m;show(o);
      const w=ls.get("nameWait");if(w)syncName(w.kind,w.name);
      U().loadPics();   // картинки — тоже на устройство
      D().keep();       // и документы
      return true;
    }
  }catch(e){if(!OFF.off&&!e.offline){loadBad(e);return false}}
  if(user&&!S&&!await fromDevice().catch(()=>false))
    main.innerHTML=`<div class="empty"><b>Нет связи</b>Первый раз нужен интернет, потом откроется и без него.<br><button class="btn pri" data-act="retry">Повторить</button></div>`;
  return false;
}
async function fetchAll(){
  const from=addDays(today(),-90),db=OFF.plain;
  const [rows,tasks,sections]=await Promise.all([
    Promise.all(TABLES.map(t=>all(()=>db(t).select("*").order("id")).catch(e=>{if(NEW.includes(t)&&noTable(e))return null;throw e}))),
    all(()=>db("tasks").select("*").not("pet","is",null).order("id")),
    all(()=>db("sections").select("id,name,paused,space").order("id")),
  ]);
  // отметки — только задач питомцев (не всех задач), по 100 задач в запросе, чтобы адрес не был длинным
  const ids=tasks.map(t=>t.id),parts=[];
  for(let i=0;i<ids.length;i+=100)parts.push(ids.slice(i,i+100));
  const task_log=(await Promise.all(parts.map(p=>all(()=>db("task_log").select("*").in("task_id",p).gte("day",from).order("id"))))).flat();
  ls.set("health",NEW.every(t=>rows[TABLES.indexOf(t)])?"1":"0");
  // p_pics — только ещё не отправленные картинки, остальные — в use.js
  return {...Object.fromEntries(TABLES.map((t,i)=>[t,rows[i]||[]])),tasks,task_log,sections,p_pics:[]};
}
const noTable=e=>e.code==="42P01"||e.code==="PGRST205"||/does not exist|schema cache/i.test(String(e&&e.message||""));
function loadBad(e){
  console.error(e);
  const m=String(e&&e.message||""),noDb=noTable(e);
  if(S&&!noDb)return toast("Не удалось обновить: "+m);
  main.innerHTML=noDb
    ?`<div class="empty"><b>База ещё не готова</b>Нужно один раз запустить в Supabase → SQL Editor сначала <code>016_early.sql</code> из «Задач», потом <code>001_pets.sql</code> и <code>003_use.sql</code> отсюда.<br><small>${esc(m)}</small></div>`
    :`<div class="empty"><b>Не удалось загрузить</b><small>${esc(m)}</small><br><button class="btn pri" data-act="retry">Повторить</button></div>`;
}
// поля 009_care.sql (болезни, клиника, фото, вид приёма): пока его не запустили, новых экранов и полей не видно
const care=()=>{const p=S&&P();return !!p&&"clinic_phone" in p};
// записать и перечитать всё: многое за нас меняют триггеры базы
async function save(p,msg){
  busy++;
  try{await p;if(msg&&Date.now()-said>1500)toast(msg)}
  catch(e){if(e&&e.offline)toast(e.message,4000);else{console.error(e);toast("Не удалось сохранить"+(e&&e.message?": "+e.message:" — проверь интернет"))}}
  finally{busy--;await load()}
}
const wr=(q)=>q.then(ok);
// номер новой записи придумывает устройство: повторная отправка её не удвоит
const ins=(t,row)=>{const id=crypto.randomUUID();return wr(sb.from(t).insert({id,...row}).select().single()).then(r=>r||{...row,id})};
// то, что без интернета не сделать: сказать честно и ничего не начинать
function noNet(){if(OFF.off)toast("Нет связи — это можно только с интернетом",4000);return OFF.off}
const upd=(t,id,row)=>wr(sb.from(t).update(row).eq("id",id));
const rm=(t,id)=>wr(sb.from(t).delete().eq("id",id));

let channel=null,reloadT=null;
function listen(){
  if(channel)return;
  channel=sb.channel("pets");
  [...TABLES.filter(t=>ready()||!NEW.includes(t)),"tasks","task_log"].forEach(t=>channel.on("postgres_changes",{event:"*",schema:"public",table:t},()=>{
    clearTimeout(reloadT);reloadT=setTimeout(()=>{if(!busy)load()},600);
  }));
  channel.subscribe();
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&user)load()});

/* ---------- вход: тот же аккаунт, что в «Задачах» ---------- */
function renderLogin(msg="",err=false){
  $("#top").hidden=true;
  main.innerHTML=`<form class="acard" id="login">
    <h2>🐾 Питомцы</h2>
    <p class="meta" style="text-align:center;margin:0">Вход тот же, что в «Задачах».</p>
    <div class="fld"><label for="email">Почта</label><input id="email" type="email" autocomplete="email" required></div>
    <div class="fld"><label for="pass">Пароль</label><input id="pass" type="password" autocomplete="current-password" required></div>
    <button class="btn pri" type="submit">Войти</button>
    ${msg?`<p class="meta" style="margin:0;${err?"color:var(--danger)":""}">${esc(msg)}</p>`:""}
  </form>`;
  $("#login").addEventListener("submit",async e=>{
    e.preventDefault();
    const {error}=await sb.auth.signInWithPassword({email:$("#email").value.trim(),password:$("#pass").value});
    if(error)renderLogin(/invalid login/i.test(error.message)?"Неверная почта или пароль":/fetch|abort|network|load failed/i.test(error.message)?"Нет связи с интернетом":error.message,true);
  });
}
function setUser(u){
  const was=user&&user.id;user=u||null;
  if(!user){S=null;renderLogin();return}
  $("#top").hidden=false;Themes.fromUser(user);
  if(was!==user.id){S=null;setTimeout(()=>load().finally(()=>{if(user)listen()}),0)}
}
sb.auth.onAuthStateChange((ev,session)=>{
  if(ev==="SIGNED_OUT"){OFF.signedOut();D().close();X().close(true);D().wipe();return setUser(null)}
  // вход истёк, а связи нет: supabase отвечает «никого» — остаёмся с тем, кто вошёл на этом устройстве
  setUser(session?session.user:OFF.savedUser());
});

/* ---------- питомец и его задачи ---------- */
const pets=()=>[...S.pets].sort((a,b)=>(a.ord||0)-(b.ord||0)||a.created_at.localeCompare(b.created_at));
function P(){const ps=pets();return ps.find(p=>p.id===petId)||ps[0]||null}
const mine=rows=>{const p=P();return p?rows.filter(r=>r.pet_id===p.id):[]};
const paused=()=>new Set(S.sections.filter(s=>s.paused).map(s=>s.id));
const petSection=()=>{const s=S.sections.find(s=>/^питомц/i.test(s.name)&&(s.space||"personal")==="personal");return s?s.id:null};
// чья задача: лекарство, шаг схемы, ветклиника, корм, день рождения — или обычная (уход)
function owners(){
  const m=new Map();
  for(const x of S.meds)for(const id of x.task_ids||[])m.set(id,{type:"med",x});
  for(const x of S.steps)if(x.task_id)m.set(x.task_id,{type:"step",x});
  for(const x of S.visits){if(x.task_id)m.set(x.task_id,{type:"visit",x});if(x.prep_task)m.set(x.prep_task,{type:"prep",x})}
  for(const x of S.runs)if(x.prep_task)m.set(x.prep_task,{type:"preprun",x});
  for(const x of S.periods)if(x.task_id)m.set(x.task_id,{type:"period",x});
  for(const x of S.pets)if(x.bday_task)m.set(x.bday_task,{type:"bday",x});
  return m;
}
// шаг схемы и следующий приём: записалась — их задача становится событием на этот день (015_booking.sql)
const bookable=()=>new Set([...S.steps,...S.visits].map(x=>x.task_id).filter(Boolean));
const booked=t=>!!t&&t.kind==="event";
const WDN=["вс","пн","вт","ср","чт","пт","сб"];
const bookWhen=t=>`${WDN[new Date(t.due_date+"T12:00").getDay()]} ${t.due_date.slice(8)}.${t.due_date.slice(5,7)}${t.start_time?", "+t.start_time.slice(0,5):""}`;
const bookNotes=t=>{const m=/^Где: (.*)\n?/.exec(t.notes||"");return{where:m?m[1]:"",what:m?t.notes.slice(m[0].length):t.notes||""}};
function petTasks(all){
  const p=P();if(!p)return[];const off=paused(),bk=bookable();
  return S.tasks.filter(t=>(t.pet===p.kind||t.pet==="both")&&(t.kind!=="event"||bk.has(t.id))&&t.kind!=="occasion"&&!off.has(t.section_id)&&(all||(!t.done_on&&t.due_date)));
}
const isDaily=t=>t.repeat_unit==="day"&&(t.repeat_every||1)===1;
function repeatLabel(t){
  const n=t.repeat_every||1,u=t.repeat_unit;if(!u)return"";
  if(u==="cycle")return"по циклу";
  if(u==="day")return n===1?"каждый день":`раз в ${plural(n,"день","дня","дней")}`;
  if(u==="week"){const wd=(t.repeat_weekdays||[]).map(d=>["пн","вт","ср","чт","пт","сб","вс"][d-1]).join(", ");return (n===1?"каждую неделю":`раз в ${n} нед.`)+(wd?": "+wd:"")}
  if(u==="month")return n===1?"каждый месяц":`раз в ${n} мес.`;
  return n===1?"каждый год":`раз в ${plural(n,"год","года","лет")}`;
}
const logsOf=id=>S.logs.filter(l=>l.task_id===id);
const lastLog=id=>logsOf(id).sort((a,b)=>b.id-a.id)[0];
const lateCount=()=>petTasks().filter(t=>t.due_date<today()).length;

// Утром в «Задачах» ответили «не сделано» — срок прежний, а задача стоит на moved_to (Задачи, 046_srok_na_meste.sql)
const standDay=t=>{const l=logsOf(t.id),d=Math.max(0,...l.filter(x=>x.status==="done").map(x=>x.id));return l.filter(x=>x.status==="moved"&&x.moved_to&&x.day===t.due_date&&x.id>d).map(x=>x.moved_to).sort().pop()||t.due_date};
async function complete(t,day){
  const f=day?null:bookFor(t);if(f)return bookModal(f);   // «Записаться…» — сразу спросить, на какое число
  // просроченная доза лекарства, как и привычка, записывается своим днём, а не сегодняшним
  const own=t.kind==="habit"||owners().get(t.id)?.type==="med";
  await save(wr(sb.rpc("complete_task",{p_task:t.id,p_done_on:day||(t.due_date<today()&&own?standDay(t):today())})),"Отмечено ✓");
}
async function undo(t){await save(wr(sb.rpc("undo_last",{p_task:t.id})),"Отметка снята")}

/* ---------- отрисовка ---------- */
function render(){
  if(!user||!S)return;
  const mw=MO.before(main);
  draw();
  const f=document.activeElement;
  MO.after(main,mw,{tab,sheet:P()&&X().on()||"",pet:pets().findIndex(x=>x.id===petId),htab:hTab,range:wRange,typing:main.contains(f)&&f.matches("input,textarea,select")});
}
function draw(){
  const p=P();
  if(p&&p.id!==petId){petId=p.id;ls.set("pet",petId)}
  document.querySelectorAll(".tabs button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.tab===tab));
  $("#petIcon").textContent=p?KINDS[p.kind].icon:"🐾";
  $("#petName").textContent=p?p.name:"Питомцы";
  const ps=pets();
  $("#petSwitch").innerHTML=ps.length>1?ps.map(x=>`<button data-pet="${x.id}" aria-pressed="${x.id===p.id}" aria-label="${esc(x.name)}">${KINDS[x.kind].icon}</button>`).join(""):"";
  const n=p?lateCount():0;$("#cntLate").hidden=!n;$("#cntLate").textContent=n;
  $("#sos").hidden=!care();
  if(tab!=="today")dayStay.clear();
  if(!p)return renderFirst();
  if(!care())X().close(true);
  if(X().on())return X().show(main);
  ({today:renderToday,health:renderHealth,weight:renderWeight,food:renderFood,profile:renderProfile}[tab]||renderToday)();
}

function renderFirst(){
  const names=user.user_metadata?.pets||{};
  main.innerHTML=`<div class="acard"><h2>🐾 Первый питомец</h2>
    <p class="meta" style="margin:0;text-align:center">Создадим профиль. Остальное заполняется потом.</p>
    <div class="fld"><label>Кто</label><div class="seg" id="fk">${Object.entries(KINDS).map(([k,v])=>`<button data-k="${k}" aria-pressed="${k==="cat"}">${v.icon} ${v.name}</button>`).join("")}</div></div>
    <div class="fld"><label for="fn">Имя</label><input id="fn" value="${esc(names.cat||"")}"></div>
    <button class="btn pri" id="fgo">Создать</button></div>`;
  let k="cat";
  main.querySelectorAll("#fk button").forEach(b=>b.onclick=()=>{k=b.dataset.k;main.querySelectorAll("#fk button").forEach(x=>x.setAttribute("aria-pressed",x===b));$("#fn").value=names[k]||""});
  $("#fgo").onclick=()=>{const name=$("#fn").value.trim();if(!name)return $("#fn").focus();createPet(k,name)};
}
async function createPet(kind,name){
  const def=kind==="cat"?{w_min:4,w_norm:4.5,w_max:5,w_jump:300}:{};
  await save(ins("p_pets",{kind,name,...def}).then(r=>{petId=r.id;ls.set("pet",r.id);return syncName(kind,name)}),"Профиль создан");
}
// имя питомца — то же, что в «Задачах» (user_metadata.pets)
async function syncName(kind,name){
  const pets={...(user.user_metadata?.pets||{}),[kind]:name};
  if(user.user_metadata?.pets?.[kind]===name)return ls.set("nameWait",null);
  const {data}=await sb.auth.updateUser({data:{pets}});if(data&&data.user)user=data.user;
  ls.set("nameWait",data&&data.user?null:{kind,name});   // без связи — допишем при следующей загрузке
}

/* ===== Сегодня ===== */
function taskRow(t,own,opts={}){
  const o=own.get(t.id);
  const icon=o?{med:"💊",step:"💉",visit:"🏥",prep:"📞",preprun:"📞",period:"🥣",bday:"🎂"}[o.type]:isDaily(t)?"🧽":"🔔";
  const meta=(booked(t)?["📅 "+bookWhen(t),bookNotes(t).where]:[repeatLabel(t),t.remind_at?"🔔 "+t.remind_at.slice(0,5):""]).filter(Boolean).join(" · ");
  const done=opts.done;
  return `<div class="row${done?" done":""}"><button class="ck${done?" on":""}" data-${done?"undo":"done"}="${t.id}" aria-label="${done?"Снять отметку":"Сделано"}">✓</button>
    <span class="tx click" data-task="${t.id}" style="cursor:pointer"><span class="nm">${esc(t.title)}</span>${meta?`<span class="meta">${esc(meta)}</span>`:""}</span>
    ${done?"":dueBadge(t.due_date,t.remind_days||7)}</div>`;
}
// по часам, без времени — в конце; название и номер — чтобы при равном времени порядок не менялся от отметки
const byHour=(a,b)=>(a.remind_at||"99").localeCompare(b.remind_at||"99")||a.title.localeCompare(b.title)||String(a.id).localeCompare(String(b.id));
// отмеченное остаётся на своём месте, пока открыта вкладка (под палец не попадёт другая доза), потом уходит вниз
const dayStay=new Set();let dayOf="";
document.addEventListener("visibilitychange",()=>{if(document.hidden)dayStay.clear()});
function renderToday(){
  const own=owners(),t0=today(),all=petTasks();
  const late=all.filter(t=>t.due_date<t0).sort((a,b)=>a.due_date.localeCompare(b.due_date)||byHour(a,b));
  const now=all.filter(t=>t.due_date===t0);
  const soon=all.filter(t=>t.due_date>t0&&daysBetween(t0,t.due_date)<=30&&!isDaily(t)&&own.get(t.id)?.type!=="med").sort((a,b)=>a.due_date.localeCompare(b.due_date));
  const ids=new Set(petTasks(true).map(t=>t.id));
  const doneToday=[];const seen=new Set();
  for(const l of [...S.logs].sort((a,b)=>b.id-a.id))if(l.status==="done"&&l.done_on===t0&&ids.has(l.task_id)&&!seen.has(l.task_id)){seen.add(l.task_id);const t=S.tasks.find(x=>x.id===l.task_id);if(t&&!now.includes(t))doneToday.push(t)}
  const care=petTasks(true).filter(t=>t.repeat_unit&&!t.done_on&&!own.has(t.id)).sort((a,b)=>(a.due_date||"").localeCompare(b.due_date||""));
  if(dayOf!==petId+t0){dayOf=petId+t0;dayStay.clear()}
  now.forEach(t=>dayStay.add(t.id));
  const list=[...now,...doneToday.filter(t=>dayStay.has(t.id))].sort(byHour),below=doneToday.filter(t=>!dayStay.has(t.id)).sort(byHour);
  let h="",r="";
  if(late.length)h+=`<div class="alarm"><div class="ah">⚠ Пора! Не сделано вовремя: ${late.length}</div>${late.map(t=>taskRow(t,own)).join("")}</div>`;
  else if(!now.length)h+=`<div class="allgood">Всё сделано — ${esc(P().name)} доволен 🐾</div>`;
  h+=`<section class="sec"><div class="sh">Сегодня<span class="sp"><button class="btn sm" data-act="newtask">＋ Задача</button></span></div>
    ${now.length||doneToday.length?`<div class="list">${[...list,...below].map(t=>taskRow(t,own,{done:!now.includes(t)})).join("")}</div>`:`<div class="empty">На сегодня ничего нет.</div>`}</section>`;
  if(soon.length)r+=`<section class="sec"><h2>Скоро (30 дней)</h2><div class="list">${soon.map(t=>taskRow(t,own)).join("")}</div></section>`;
  r+=`<section class="sec"><h2>Уход: регулярные дела</h2>
    ${care.length?`<div class="list">${care.map(t=>`<button class="row" data-task="${t.id}"><span class="ic">${isDaily(t)?"🧽":"🔁"}</span><span class="tx"><span class="nm">${esc(t.title)}</span><span class="meta">${esc(repeatLabel(t))}${t.due_date?" · следующий раз "+fmtShort(t.due_date):""}</span></span></button>`).join("")}</div>`:""}</section>`;
  main.innerHTML=`<div class="c2"><div class="ca">${h}</div><div class="ca">${r}</div></div>`;
}

function taskModal(t){
  const own=owners().get(t?.id);
  if(own&&own.type!=="bday")return ownedModal(t,own);
  const e=t?{...t}:{title:"",due_date:today(),repeat_unit:"day",repeat_every:1,repeat_from:"due",remind_at:null,remind_days:null};
  const fancy=t&&(t.repeat_unit==="cycle"||(t.repeat_weekdays||[]).length);   // такой повтор настраивается только в «Задачах»
  let mode=!e.repeat_unit?"once":isDaily(e)?"daily":"repeat";
  openModal(`<h2>${t?"Задача":"Новая задача"}</h2>
    <div class="fld"><label for="tt">Что сделать</label><input id="tt" value="${esc(e.title)}" placeholder="Помыть миски"></div>
    ${fancy?`<div class="hint">Повтор: ${esc(repeatLabel(e))}</div>`:`
    <div class="seg" id="tm">${[["once","Один раз"],["daily","Каждый день"],["repeat","Повтор"]].map(([k,v])=>`<button data-m="${k}" aria-pressed="${k===mode}">${v}</button>`).join("")}</div>
    <div class="grid3" id="trep"><div class="fld"><label for="tn">Раз в</label><input id="tn" type="number" min="1" value="${e.repeat_every||1}"></div>
      <div class="fld"><label for="tu">&nbsp;</label><select id="tu">${[["day","дней"],["week","недель"],["month","месяцев"],["year","лет"]].map(([k,v])=>`<option value="${k}"${e.repeat_unit===k?" selected":""}>${v}</option>`).join("")}</select></div>
      <div class="fld"><label for="tf">Считать от</label><select id="tf"><option value="due">срока</option><option value="done"${e.repeat_from==="done"?" selected":""}>выполнения</option></select></div></div>`}
    <div class="grid3"><div class="fld"><label for="td">${mode==="once"?"Срок":"Следующий раз"}</label><input id="td" type="date" value="${e.due_date||""}"></div>
      <div class="fld"><label for="ta">Напомнить в</label><input id="ta" type="time" value="${(e.remind_at||"").slice(0,5)}"></div>
      <div class="fld"><label for="tr">И за, дней</label><input id="tr" type="number" min="0" max="60" placeholder="—" value="${e.remind_days||""}"></div></div>
    <div class="mact">${t?`<button class="btn danger left" id="tdel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="tsave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const sync=()=>{const r=m.querySelector("#trep");if(r)r.style.visibility=mode==="repeat"?"visible":"hidden";m.querySelector("label[for=td]").textContent=mode==="once"?"Срок":"Следующий раз"};
    m.querySelectorAll("#tm button").forEach(b=>b.onclick=()=>{mode=b.dataset.m;m.querySelectorAll("#tm button").forEach(x=>x.setAttribute("aria-pressed",x===b));sync()});sync();
    m.querySelector("#tt").focus();
    if(t)armDelete(m.querySelector("#tdel"),"Удалить совсем?",()=>{closeModal();save(rm("tasks",t.id),"Удалено")});
    m.querySelector("#tsave").onclick=()=>{
      const title=m.querySelector("#tt").value.trim();if(!title)return m.querySelector("#tt").focus();
      const row={title,due_date:m.querySelector("#td").value||(mode==="once"?null:today()),remind_at:m.querySelector("#ta").value||null,remind_days:Math.round(num(m.querySelector("#tr").value)||0)||null};
      if(t&&row.remind_at!==((t.remind_at||"").slice(0,5)||null))row.reminded_on=null;
      if(t&&row.due_date!==t.due_date)row.early_on=null;
      if(!fancy){
        if(mode==="once")Object.assign(row,{repeat_unit:null,repeat_every:null,kind:"task"});
        else if(mode==="daily")Object.assign(row,{repeat_unit:"day",repeat_every:1,repeat_from:"due",kind:"habit"});
        else Object.assign(row,{repeat_unit:m.querySelector("#tu").value,repeat_every:Math.max(1,Math.round(num(m.querySelector("#tn").value)||1)),repeat_from:m.querySelector("#tf").value,kind:"task"});
      }
      closeModal();
      if(t)save(upd("tasks",t.id,row),"Сохранено");
      else save(ins("tasks",{...row,pet:P().kind,section_id:petSection(),space:"personal"}),"Задача добавлена");
    };
  });
}
// задача из лекарства / схемы / приёма: тут только отметить, остальное — в своём разделе
function ownedModal(t,o){
  const vax=o.type==="step"||o.type==="preprun"?isVax(S.schemes.find(sc=>sc.id===(o.type==="step"?S.runs.find(r=>r.id===o.x.run_id):o.x)?.scheme_id)):false;
  const proc=vax?"Здоровье → Прививки":"Здоровье → Процедуры и лекарства";
  const where={med:"Здоровье → Процедуры и лекарства",step:proc,preprun:proc,visit:"Здоровье → Ветклиника",prep:"Здоровье → Ветклиника",period:"Что используем"}[o.type];
  const ll=lastLog(t.id);
  openModal(`<h2>${esc(t.title)}</h2>
    <dl class="kv"><dt>${booked(t)?"Запись":"Срок"}</dt><dd>${booked(t)?bookWhen(t):t.due_date?fmt(t.due_date):"—"}${t.done_on?" · сделано "+fmt(t.done_on):""}</dd>${t.repeat_unit?`<dt>Повтор</dt><dd>${esc(repeatLabel(t))}${t.repeat_until?" по "+fmt(t.repeat_until):""}</dd>`:""}</dl>
    <div class="hint">Из раздела «${where}»</div>
    <div class="fld"><label for="od">Сделано в день</label><input id="od" type="date" value="${today()}"></div>
    <div class="mact">${ll&&ll.status==="done"?`<button class="btn left" id="oundo">Снять последнюю отметку</button>`:booked(t)&&!t.done_on?`<button class="btn left" id="obook">📅 Запись</button>`:o.type==="step"&&!t.done_on?`<button class="btn left" id="omove">Перенести на…</button>`:""}<button class="btn" data-close>Закрыть</button>${t.done_on?"":`<button class="btn pri" id="odone">✓ Сделано</button>`}</div>`,m=>{
    const d=m.querySelector("#odone");if(d)d.onclick=()=>{const day=m.querySelector("#od").value||today(),f=bookFor(t);closeModal();f?bookModal(f):complete(t,day)};
    const bk=m.querySelector("#obook");if(bk)bk.onclick=()=>{closeModal();bookModal(o)};
    const u=m.querySelector("#oundo");if(u)u.onclick=()=>{closeModal();undo(t)};
    const mv=m.querySelector("#omove");if(mv)mv.onclick=()=>{closeModal();dateAsk("Перенести: "+esc(t.title),t.due_date||today(),day=>save(upd("tasks",t.id,{due_date:day}),"Перенесено — следующие шаги от новой даты"),"Новая дата")};
  });
}

/* ===== Здоровье ===== */
let hTab=ls.get("htab","vet");
// схемы прививок живут на «Прививках», остальные — на «Процедурах и лекарствах»
const isPre=s=>s.pre!=null;   // шаг «Записаться» — за pre дней до следующего
const isVax=sc=>!!sc&&/вакцин|привив/i.test(sc.name+" "+(sc.steps||[]).map(x=>x.t).join(" "));
// вкладка скрыта, пока не включена в ⚙; идёт курс лекарства — видна сама, чтобы он не потерялся
const procShown=()=>!!P().show_proc||mine(S.meds).some(x=>(x.stopped_on||x.end_on)>=today());
function renderHealth(){
  const tabs=[["vet","🏥","Ветклиника"],["vax","💉","Прививки"],...(ready()?[["blood","🩸","Анализ крови"],["urine","💧","Анализ мочи"]]:[]),["hist","📜","История"]];
  if(procShown())tabs.push(["pr","💊","Процедуры и лекарства"]);
  const cur=tabs.some(t=>t[0]===hTab)?hTab:"vet";
  // перечитали базу, пока искала или листала таблицу, — курсор и прокрутка остаются где были
  const f=document.activeElement,at=f&&f.id==="q"?[f.selectionStart,f.selectionEnd]:null,lab=$(".lab"),cols=e=>e.querySelectorAll("th").length,left=lab&&lab.dataset.k===cur?[lab.scrollLeft,cols(lab)]:null;
  main.innerHTML=`<div class="seg h">${tabs.map(([k,i,v])=>`<button data-htab="${k}" aria-pressed="${k===cur}"><em>${i} </em>${v}</button>`).join("")}</div>`
    +{vet:()=>H().vet(),vax:vaxHTML,blood:()=>LB().html("blood"),urine:()=>LB().html("urine"),hist:()=>H().hist(),pr:prHTML}[cur]();
  const q=$("#q");if(at&&q){q.focus();q.setSelectionRange(...at)}
  const t=$(".lab");if(t){t.dataset.k=cur;t.scrollLeft=left&&left[1]===cols(t)?left[0]:t.scrollWidth}   // видны свежие анализы, прежние — влево
}
function vaxHTML(){
  return H().vax()+`<section class="sec"><h2>Подготовка к прививке</h2>${schemesHTML(isVax)}</section>`;
}
function prHTML(){
  return `<section class="sec"><h2>💊 Лекарства</h2>${medsHTML()}</section><section class="sec"><h2>🔁 Схемы процедур</h2>${schemesHTML(sc=>!isVax(sc))}</section>`;
}

/* --- схемы процедур --- */
function runsOf(sc){return S.runs.filter(r=>r.scheme_id===sc.id).sort((a,b)=>b.start_on.localeCompare(a.start_on))}
const stepsOf=r=>S.steps.filter(s=>s.run_id===r.id).sort((a,b)=>a.idx-b.idx);
const runDone=r=>{const st=stepsOf(r);return st.length&&st.every(s=>s.done_on)};
function stepHTML(s,sc){
  const t=S.tasks.find(x=>x.id===s.task_id);
  const due=s.done_on?null:(t&&t.due_date)||s.due_on;
  const n=due?daysBetween(today(),due):null;
  const cls=s.done_on?"done":n!==null&&n<0?"late":n!==null&&n<=(sc?.remind_days??7)?"soon":"";
  const nx=isPre(s)&&nextStep(s);
  return `<div class="step ${cls}"><button class="dot" data-step="${s.id}" aria-label="${s.done_on?"Сделано":"Отметить"}">${s.done_on?"✓":isPre(s)?"📞":s.idx+1}</button>
    <span class="tx" data-step="${s.id}"><span class="nm">${esc(s.title)}</span><span class="meta">${s.done_on?"сделано "+fmt(s.done_on):nx?`за ${plural(s.pre,"день","дня","дней")} до: ${esc(nx.title)}${due?" · до "+fmt(due):""}`:(s.gap&&s.idx?`через ${plural(s.gap,"день","дня","дней")} после предыдущего · `:"")+(booked(t)?"по расчёту "+fmt(stepCalc(s)):due?"до "+fmt(due):"")}${!s.task_id&&!s.done_on?" · задачи нет":""}</span>${s.done_on||!forBook(s,t)?"":bookBtn(t)}</span>
    ${s.done_on?"":dueBadge(due,sc?.remind_days??7)}</div>`;
}
// куда записываются: прививка, анализы, осмотр — или перед шагом стоит «Записаться»; капли и таблетки — нет
const forBook=(s,t)=>!isPre(s)&&(booked(t)||/привив|вакцин|анализ|кровь|крови|моч[аи]|узи|осмотр|при[её]м/i.test(s.title)&&!/узнать|результат/i.test(s.title)||stepsOf({id:s.run_id}).some(x=>x.idx===s.idx-1&&isPre(x)));
const nextStep=s=>stepsOf({id:s.run_id}).find(x=>x.idx>s.idx&&!isPre(x));
// день шага по расчёту — как p_run_recalc: от предыдущего обычного шага
function stepCalc(s){
  const p=stepsOf({id:s.run_id}).filter(x=>x.idx<s.idx&&!isPre(x)).pop(),r=S.runs.find(x=>x.id===s.run_id);
  return addDays(p?p.done_on||p.due_on:r.start_on,s.gap||0);
}

/* --- запись на день: прививка, анализы, следующий приём --- */
const bookBtn=t=>t?`<button class="bk${booked(t)?" on":""}" data-book="${t.id}">📅 ${booked(t)?bookWhen(t):"Записалась"}</button>`:"";
// для задачи «Записаться…» — на что записываемся: следующий шаг круга или приём
function bookFor(t){
  const o=owners().get(t.id);let r=null;
  if(o&&o.type==="step"&&isPre(o.x)){const x=nextStep(o.x);r=x&&!x.done_on&&{type:"step",x}}
  else if(o&&o.type==="prep")r={type:"visit",x:o.x};
  const k=r&&S.tasks.find(z=>z.id===r.x.task_id);
  return k&&!k.done_on?r:null;
}
// задача «Записаться…» перед этим шагом или приёмом
function bookCall(o){
  if(o.type==="visit")return S.tasks.find(t=>t.id===o.x.prep_task)||null;
  const s=stepsOf({id:o.x.run_id}).filter(x=>x.idx<o.x.idx).pop();
  return s&&isPre(s)&&S.tasks.find(t=>t.id===s.task_id)||null;
}
function bookModal(o){
  const t=S.tasks.find(x=>x.id===o.x.task_id);if(!t)return;
  const on=booked(t),n=on?bookNotes(t):{where:X().clinicOnly(P().clinic||mine(S.visits).sort((a,b)=>b.day.localeCompare(a.day))[0]?.clinic||""),what:""};
  const name=o.type==="step"?o.x.title:o.x.next_why||o.x.reason||"приём",min=on&&t.due_date<today()?t.due_date:today();
  openModal(`<h2>Запись: ${esc(name)}</h2>
    <div class="grid2"><div class="fld"><label for="bd">Дата</label><input id="bd" type="date" min="${min}" value="${on?t.due_date:""}"></div>
      <div class="fld"><label for="bt">Время</label><input id="bt" type="time" value="${on?(t.start_time||"").slice(0,5):""}"></div></div>
    <div class="fld"><label for="bc">Клиника</label><input id="bc" value="${esc(n.where)}"></div>
    <div class="fld"><label for="bn">Что взять, что спросить</label><textarea id="bn">${esc(n.what)}</textarea></div>
    <div class="mact">${on?`<button class="btn danger left" id="bdel" aria-label="Отменить запись" title="Отменить запись">🗑 Запись</button>`:""}<button class="btn" data-close>Закрыть</button><button class="btn pri" id="bsave">Сохранить</button></div>`,m=>{
    const v=id=>m.querySelector(id).value.trim();
    m.querySelector("#bsave").onclick=()=>{
      const d=v("#bd"),at=v("#bt");
      if(!d){toast("Укажи дату записи");m.querySelector("#bd").focus();return}
      if(d<min)return toast("Эта дата уже прошла");
      closeModal();save(book(o,t,d,at,v("#bc"),v("#bn")),"Записана — событие в «Задачах»");
    };
    if(on)armDelete(m.querySelector("#bdel"),"Отменить запись?",()=>{closeModal();save(unbook(o,t),"Запись отменена")});
  });
}
// пуш в день записи: за два часа, без времени — в 9:00
const bookBell=at=>{if(!at)return"09:00";const [h,m]=at.split(":").map(Number);return h>=9?`${String(h-2).padStart(2,"0")}:${String(m).padStart(2,"0")}`:"07:00"};
async function book(o,t,day,at,where,what){
  const call=bookCall(o);
  if(call&&!call.done_on)await wr(sb.rpc("complete_task",{p_task:call.id,p_done_on:today()}));
  if(o.type==="visit"&&o.x.next_on!==day)await upd("p_visits",o.x.id,{next_on:day,...(call?{}:{prep_days:0})});   // уже записана — «Записаться» не создавать
  await upd("tasks",t.id,{kind:"event",title:o.type==="step"?`${o.x.title}: ${P().name}`:t.title,due_date:day,start_time:at||null,
    remind_at:bookBell(at),reminded_on:null,notes:[where&&"Где: "+where,what].filter(Boolean).join("\n")||null});
}
async function unbook(o,t){
  const step=o.type==="step",call=bookCall(o),l=call&&call.done_on&&lastLog(call.id);
  await upd("tasks",t.id,{kind:"task",start_time:null,remind_at:null,reminded_on:null,due_date:step?stepCalc(o.x):t.due_date,
    ...(step?{title:o.x.title,notes:S.runs.find(r=>r.id===o.x.run_id)?.name||null}:{notes:o.x.clinic||null})});
  if(l&&l.status==="done")await wr(sb.rpc("undo_last",{p_task:call.id}));   // снова напомнить записаться
}
function schemesHTML(which){
  const scs=mine(S.schemes).filter(which).sort((a,b)=>(a.ord||0)-(b.ord||0)||a.created_at.localeCompare(b.created_at));
  let h=``;
  h+=`<div class="cards">`;
  for(const sc of scs){
    const rs=runsOf(sc),cur=rs.find(r=>!runDone(r))||null,past=rs.filter(r=>r!==cur);
    h+=`<div class="card"><div class="ch"><span class="tx"><h3>${esc(sc.name)}</h3><span class="meta">${(sc.steps||[]).length} шаг. ${sc.repeat_months?"· круг каждые "+sc.repeat_months+" мес.":""} · напомнить за ${sc.remind_days} дн.</span></span>
      <button class="icon" data-scheme="${sc.id}" aria-label="Изменить схему">✎</button></div>
      ${cur?`<div class="steps">${stepsOf(cur).map(s=>stepHTML(s,sc)).join("")}</div>
        <div class="btns"><button class="btn sm ghost" data-runmove="${cur.id}">Сдвинуть начало (${fmtShort(cur.start_on)})</button><button class="btn sm ghost danger" data-rundel="${cur.id}">Убрать этот круг</button></div>`
      :`<button class="add" data-runnew="${sc.id}">▶ Начать${past.length?" новый круг":""}</button>`}
      ${past.length?`<details class="past"><summary>История: ${plural(past.length,"круг","круга","кругов")}</summary>${past.map(r=>`<div class="meta" style="margin-bottom:6px"><b>${fmt(r.start_on)}</b>: ${stepsOf(r).map(s=>esc(s.title)+" — "+(s.done_on?fmtShort(s.done_on):"не сделано")).join("; ")}</div>`).join("")}</details>`:""}
    </div>`;
  }
  h+=`</div><button class="add" data-act="${which===isVax?"newvaxscheme":"newscheme"}">＋ Новая схема</button>`;
  return h;
}
function schemeModal(sc,vax){
  const e=sc?{...sc,steps:(sc.steps||[]).map(s=>({...s}))}:vax?{name:"Вакцинация",steps:[{t:"От блох",gap:0},{t:"От глистов",gap:""},{t:"Записаться на прививку",gap:0,pre:7},{t:"Прививка",gap:""}],repeat_months:12,remind_days:7}:{name:"",steps:[{t:"",gap:0}],repeat_months:"",remind_days:7};
  openModal(`<h2>${sc?"Схема":"Новая схема"}</h2>
    <div class="fld"><label for="sn">Название</label><input id="sn" value="${esc(e.name)}"></div>
    <div class="fld"><span class="lb">Шаги</span><div id="srows" style="display:flex;flex-direction:column;gap:6px"></div>
      <div class="two2"><button class="add" id="sadd">＋ Шаг</button><button class="add" id="scall">📞 Записаться</button></div></div>
    <div class="grid2"><div class="fld"><label for="sm">Новый круг через, мес.</label><input id="sm" type="number" min="0" max="60" placeholder="не повторять" value="${e.repeat_months||""}"></div>
      <div class="fld"><label for="sr">Напомнить за, дней</label><input id="sr" type="number" min="0" max="60" value="${e.remind_days??7}"></div></div>
    <div class="mact">${sc?`<button class="btn danger left" id="sdel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="ssave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const rows=m.querySelector("#srows");
    const first=()=>e.steps.findIndex(s=>!isPre(s));
    const draw=()=>{rows.innerHTML=e.steps.map((s,i)=>isPre(s)?`<div class="srow pre-row"><span class="n">📞</span><input data-i="${i}" data-f="t" value="${esc(s.t)}" placeholder="Записаться на…">
      <input data-i="${i}" data-f="pre" type="number" min="0" max="180" aria-label="За сколько дней до следующего шага" value="${s.pre}"><button class="icon" data-x="${i}" aria-label="Убрать шаг">✕</button><span class="u">за столько дней до следующего шага</span></div>`:`<div class="srow"><span class="n">${i+1}</span><input data-i="${i}" data-f="t" value="${esc(s.t)}" placeholder="Что сделать">
      ${i!==first()?`<input data-i="${i}" data-f="gap" type="number" min="0" placeholder="дней" value="${s.gap??""}">`:`<span class="meta">первый</span>`}<button class="icon" data-x="${i}" aria-label="Убрать шаг">✕</button></div>`).join("");
      rows.querySelectorAll("input").forEach(inp=>inp.oninput=()=>{e.steps[+inp.dataset.i][inp.dataset.f]=inp.value});
      rows.querySelectorAll("[data-x]").forEach(b=>b.onclick=()=>{e.steps.splice(+b.dataset.x,1);draw()});};
    draw();
    // «Записаться» встаёт перед последним шагом: обычно записываются на него
    m.querySelector("#scall").onclick=()=>{
      const at=Math.max(0,e.steps.length-1),t=(e.steps[at]?.t||"").trim();
      e.steps.splice(at,0,{t:t?"Записаться: "+t.toLowerCase():"Записаться",gap:0,pre:7});draw();rows.querySelector(`[data-i="${at}"]`).focus()};
    m.querySelector("#sadd").onclick=()=>{e.steps.push({t:"",gap:""});draw();rows.querySelector(".srow:last-child input").focus()};
    if(sc)armDelete(m.querySelector("#sdel"),"Удалить схему и её круги?",()=>{closeModal();save(Promise.all(S.runs.filter(r=>r.scheme_id===sc.id).map(r=>rm("p_runs",r.id))).then(()=>rm("p_schemes",sc.id)),"Схема удалена")});
    m.querySelector("#ssave").onclick=()=>{
      const name=m.querySelector("#sn").value.trim();if(!name)return m.querySelector("#sn").focus();
      const steps=e.steps.filter(s=>String(s.t).trim()).map(s=>isPre(s)?{t:String(s.t).trim(),gap:0,pre:prepDays(s.pre)}:{t:String(s.t).trim(),gap:Math.round(num(s.gap)??-1)});
      const one=steps.find(s=>!isPre(s));if(one)one.gap=0;   // первый обычный шаг — день начала
      if(!steps.length)return toast("Нужен хотя бы один шаг");
      if(isPre(steps[steps.length-1]))return toast("После «"+steps[steps.length-1].t+"» нужен шаг, на который записываешься",5000);
      if(steps.some(s=>s.gap<0))return toast("Укажи у каждого шага, через сколько дней");
      const row={name,steps,repeat_months:Math.round(num(m.querySelector("#sm").value)||0)||null,remind_days:Math.max(0,Math.round(num(m.querySelector("#sr").value)??7)),prep_days:0};
      closeModal();
      save(sc?upd("p_schemes",sc.id,row):ins("p_schemes",{...row,pet_id:P().id}),"Схема сохранена");
    };
  });
}
const prepDays=v=>Math.min(180,Math.max(0,Math.round(num(v)||0)));
function dateAsk(title,def,fn,label="Дата"){
  openModal(`<h2>${title}</h2><div class="fld"><label for="dq">${label}</label><input id="dq" type="date" value="${def}"></div>
    <div class="mact"><button class="btn" data-close>Отмена</button><button class="btn pri" id="dok">OK</button></div>`,m=>{
    m.querySelector("#dok").onclick=()=>{const v=m.querySelector("#dq").value;if(!v)return;closeModal();fn(v)};
  });
}
function stepClick(id){
  const s=S.steps.find(x=>x.id===id);if(!s)return;
  const t=S.tasks.find(x=>x.id===s.task_id);
  if(s.done_on){
    openModal(`<h2>${esc(s.title)}</h2><p class="meta" style="margin:0">Сделано ${fmt(s.done_on)}.</p>
      <div class="mact"><button class="btn left" id="su">Снять отметку</button><button class="btn" data-close>Закрыть</button></div>`,m=>{
      m.querySelector("#su").onclick=()=>{closeModal();
        const ll=t&&lastLog(t.id);
        if(t&&ll&&ll.status==="done")undo(t);else if(t)save(upd("tasks",t.id,{done_on:null}),"Отметка снята");else save(upd("p_steps",s.id,{done_on:null}),"Отметка снята")};
    });
    return;
  }
  if(!t)return dateAsk("✓ "+esc(s.title),today(),day=>save(upd("p_steps",s.id,{done_on:day}),"Отмечено ✓"),"Когда сделано");
  const f=isPre(s)&&bookFor(t);if(f)return bookModal(f);
  // несделанный шаг: отметить или перенести (её просьба 18.12.2026: анализ перенесли с 7-го на 14-е, а найти, где менять дату, было негде)
  openModal(`<h2>${esc(s.title)}</h2>
    <dl class="kv"><dt>${booked(t)?"Запись":"Срок"}</dt><dd>${booked(t)?bookWhen(t):s.due_on?fmt(s.due_on):"—"}</dd></dl>
    <div class="fld"><label for="sd">Сделано в день</label><input id="sd" type="date" value="${today()}"></div>
    <div class="mact"><button class="btn left" id="smove">${booked(t)?"📅 Запись":"Перенести на…"}</button><button class="btn" data-close>Закрыть</button><button class="btn pri" id="sok">✓ Сделано</button></div>`,m=>{
    m.querySelector("#sok").onclick=()=>{const day=m.querySelector("#sd").value||today();closeModal();complete(t,day)};
    m.querySelector("#smove").onclick=()=>{closeModal();if(booked(t))return bookModal({type:"step",x:s});dateAsk("Перенести: "+esc(s.title),s.due_on||today(),day=>save(upd("tasks",t.id,{due_date:day}),"Перенесено — следующие шаги от новой даты"),"Новая дата")};
  });
}

/* --- лекарства --- */
function course(e){
  const ok=e.start_on&&e.end_on&&e.end_on>=e.start_on;
  const days=ok?daysBetween(e.start_on,e.end_on)+1:0;
  const every=Math.max(1,Math.round(num(e.every_days)||1));
  const doseDays=ok?Math.floor((days-1)/every)+1:0;
  const per=(e.times||[]).length||1,amt=num(e.amount)||0;
  return {days,doseDays,doses:doseDays*per,total:doseDays*per*amt};
}
function medDays(x){const out=[];const until=x.stopped_on&&x.stopped_on<x.end_on?x.stopped_on:x.end_on;for(let d=x.start_on;d<=until;d=addDays(d,x.every_days))out.push(d);return out}
function medHTML(x,active){
  const c=course(x),ids=x.task_ids||[];
  const given=S.logs.filter(l=>ids.includes(l.task_id)&&l.status==="done").length+(x.given_before||0);   // отметки + «уже дала раньше»
  const until=x.stopped_on&&x.stopped_on<x.end_on?x.stopped_on:x.end_on;
  const pct=c.doses?Math.min(100,Math.round(given/c.doses*100)):0;
  return `<div class="card"><div class="ch"><span class="ic" style="font-size:22px">💊</span><span class="tx"><h3>${esc(x.name)}</h3>
    <span class="meta">${n2(x.amount)} ${esc(x.unit)} × ${(x.times||[]).length} р. в день (${(x.times||[]).join(", ")})${x.every_days>1?" · раз в "+plural(x.every_days,"день","дня","дней"):""}</span>
    <span class="meta">${fmt(x.start_on)} — ${fmt(until)}${x.stopped_on?" (закончили раньше)":""}${x.reason?" · "+esc(x.reason):""}</span></span>
    <button class="icon" data-med="${x.id}" aria-label="Изменить">✎</button></div>
    <div class="calc"><div><b>${c.days}</b><span>${plural(c.days,"день","дня","дней").replace(/^\d+ /,"")} курса</span></div><div><b>${c.doses}</b><span>приёмов</span></div><div><b>${n2(c.total)}</b><span>${esc(x.unit)} всего</span></div></div>
    ${active?`<div class="bar" title="дано ${given} из ${c.doses}"><i style="width:${pct}%"></i></div><span class="meta">Дано ${given} из ${c.doses}</span>`:""}
    ${active?`<div class="btns"><button class="btn sm ghost" data-medstop="${x.id}">⏹ Закончить сегодня</button></div>`:""}</div>`;
}
function medsHTML(){
  const ms=mine(S.meds).sort((a,b)=>b.start_on.localeCompare(a.start_on)),t0=today();
  const live=x=>(x.stopped_on||x.end_on)>=t0;
  const act=ms.filter(live),past=ms.filter(x=>!live(x));
  let h=`<button class="add" data-act="newmed">＋ Лекарство</button>`;
  h+=act.length?`<div class="cards">${act.map(x=>medHTML(x,true)).join("")}</div>`:`<div class="empty">Сейчас ничего не даём 🎉</div>`;
  if(past.length)h+=`<section class="sec"><h2>История курсов</h2><div class="cards">${past.map(x=>medHTML(x,false)).join("")}</div></section>`;
  return h;
}
function medModal(x){
  const e=x?{...x,times:[...(x.times||[])]}:{name:"",unit:"табл.",amount:1,times:["09:00"],every_days:1,start_on:today(),end_on:addDays(today(),6),reason:"",note:""};
  const before=care()&&(!x||"given_before" in x);   // поле из 011_given_before.sql
  const defTimes=["09:00","21:00","15:00","12:00","18:00","06:00"];
  openModal(`<h2>${x?"Лекарство":"Новое лекарство"}</h2>
    <div class="fld"><label for="mn">Название и дозировка</label><input id="mn" value="${esc(e.name)}" placeholder="Синулокс 50 мг"></div>
    <div class="grid3"><div class="fld"><label for="ma">Сколько за раз</label><input id="ma" inputmode="decimal" value="${n2(e.amount)}"></div>
      <div class="fld"><label for="mu">В чём</label><input id="mu" list="units" value="${esc(e.unit)}"><datalist id="units">${UNITS.map(u=>`<option value="${u}">`).join("")}</datalist></div>
      <div class="fld"><label for="mt">Раз в день</label><input id="mt" type="number" min="1" max="6" value="${e.times.length}"></div></div>
    <div class="fld"><span class="lb">Во сколько (напоминание)</span><div class="times" id="mtimes"></div></div>
    <div class="grid2"><div class="fld"><label for="ms">Давать с</label><input id="ms" type="date" value="${e.start_on}"></div>
      <div class="fld"><label for="mdn">На сколько дней</label><input id="mdn" type="number" min="1" max="730" value="${daysBetween(e.start_on,e.end_on)+1}"></div>
      <div class="fld"><label for="me">По включительно</label><input id="me" type="date" value="${e.end_on}"></div>
      <div class="fld"><label for="mev">Раз в, дней</label><input id="mev" type="number" min="1" max="60" value="${e.every_days}"></div></div>
    <div class="calc" id="mcalc"></div>
    ${before?`<div class="grid2">`:""}<div class="fld"><label for="mr">Зачем / кто назначил</label><input id="mr" value="${esc(e.reason||"")}"></div>
    ${before?`<div class="fld"><label for="mb">Уже дала раньше, раз</label><input id="mb" type="number" min="0" max="5000" inputmode="numeric" value="${e.given_before||0}"></div></div>`:""}
    <div class="fld"><label for="mo">Заметка</label><textarea id="mo">${esc(e.note||"")}</textarea></div>
    <div class="mact">${x?`<button class="btn danger left" id="mdel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="msave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const v=id=>m.querySelector(id).value;
    const drawTimes=()=>{
      const n=Math.min(6,Math.max(1,Math.round(num(v("#mt"))||1)));
      while(e.times.length<n)e.times.push(defTimes.find(t=>!e.times.includes(t))||"09:00");
      e.times.length=n;
      m.querySelector("#mtimes").innerHTML=e.times.map((t,i)=>`<input type="time" data-i="${i}" value="${t}">`).join("");
      m.querySelectorAll("#mtimes input").forEach(inp=>inp.oninput=()=>{e.times[+inp.dataset.i]=inp.value});
    };
    const calc=()=>{
      const c=course({start_on:v("#ms"),end_on:v("#me"),every_days:v("#mev"),times:e.times,amount:v("#ma")});
      m.querySelector("#mcalc").innerHTML=`<div><b>${c.days}</b><span>дней курса</span></div><div><b>${c.doses}</b><span>приёмов</span></div><div><b>${n2(c.total)}</b><span>${esc(v("#mu")||"")} всего</span></div>`;
    };
    m.querySelector("#mt").oninput=()=>{drawTimes();calc()};
    const days=()=>Math.round(num(v("#mdn"))||0);
    const toEnd=()=>{if(v("#ms")&&days()>0)m.querySelector("#me").value=addDays(v("#ms"),days()-1);calc()};
    m.querySelector("#ms").oninput=m.querySelector("#mdn").oninput=toEnd;
    m.querySelector("#me").oninput=()=>{const n=v("#ms")&&v("#me")?daysBetween(v("#ms"),v("#me"))+1:0;if(n>0)m.querySelector("#mdn").value=n;calc()};
    ["#ma","#mu","#mev"].forEach(id=>m.querySelector(id).oninput=calc);
    // щелчок по числу выделяет его целиком: иначе «0,3» дописывалось к «1»
    ["#ma","#mt","#mdn","#mev",...(before?["#mb"]:[])].forEach(id=>m.querySelector(id).addEventListener("focus",ev=>setTimeout(()=>ev.target.select(),0)));
    drawTimes();calc();
    if(x)armDelete(m.querySelector("#mdel"),"Удалить курс и его историю?",()=>{closeModal();save(rm("p_meds",x.id),"Удалено")});
    m.querySelector("#msave").onclick=()=>{
      const row={name:v("#mn").trim(),unit:v("#mu").trim()||"табл.",amount:num(v("#ma")),times:[...new Set(e.times.filter(Boolean))].sort(),
        every_days:Math.max(1,Math.round(num(v("#mev"))||1)),start_on:v("#ms"),end_on:v("#me"),reason:v("#mr").trim()||null,note:v("#mo").trim()||null};
      if(!row.name)return m.querySelector("#mn").focus();
      if(!(row.amount>0))return toast("Сколько давать за раз?");
      if(!row.start_on||!row.end_on||row.end_on<row.start_on)return toast("Проверь даты: «по» не раньше «с»");
      if(before){
        const n=Math.max(0,Math.round(num(v("#mb"))||0));
        if(n>course(row).doses)return toast("Дала раньше больше, чем приёмов во всём курсе: проверь число или даты",5000);
        if(n!==(e.given_before||0))row.given_before=n;
      }
      if(x&&x.stopped_on&&row.end_on>x.stopped_on)row.stopped_on=null;
      closeModal();
      save(x?upd("p_meds",x.id,row):ins("p_meds",{...row,pet_id:P().id}),"Сохранено — приёмы на «Сегодня» и в «Задачах»");
    };
  });
}

/* --- ветклиника: список, прививки, история — health.js --- */
const hasVax=r=>!!(r.vax_complex||r.vax_rabies);
// первый несделанный шаг-прививка в идущем круге схемы прививок, начатом не позже дня приёма
function vaxStepFor(day){
  for(const sc of mine(S.schemes).filter(isVax)){
    const cur=runsOf(sc).find(r=>!runDone(r));
    if(!cur||day<cur.start_on)continue;
    const s=stepsOf(cur).find(s=>!s.done_on&&!isPre(s)&&/привив|вакцин/i.test(s.title));
    if(s)return s;
  }
  return null;
}
// врачи из прошлых приёмов, недавние первыми: подсказка по первым буквам
const doctors=()=>[...new Set(mine(S.visits).sort((a,b)=>b.day.localeCompare(a.day)).map(v=>(v.doctor||"").trim()).filter(Boolean))];
const doctorField=v=>ready()?`<div class="fld"><label for="vdr">Врач</label><input id="vdr" list="docs-names" autocomplete="off" value="${esc(v||"")}"><datalist id="docs-names">${doctors().map(n=>`<option value="${esc(n)}">`).join("")}</datalist></div>`:"";
function saveVisit(x,row){
  // прививку записали впервые — шаг «Прививка» идущего круга схемы отмечается тем же днём
  const st=hasVax(row)&&!(x&&hasVax(x))?vaxStepFor(row.day):null,t=st&&S.tasks.find(k=>k.id===st.task_id);
  closeModal();save((async()=>{await (x?upd("p_visits",x.id,row):ins("p_visits",{...row,pet_id:P().id}));
    if(st)await (t?wr(sb.rpc("complete_task",{p_task:t.id,p_done_on:row.day})):upd("p_steps",st.id,{done_on:row.day}))})(),
    (row.next_on?"Сохранено — следующий приём на «Сегодня» и в «Задачах»":"Сохранено")+(st?" · шаг «"+st.title+"» отмечен":""));
}
// новая прививка — короткое окно, вакцины — с прошлого раза; записанная открывается обычным окном приёма
function vaxModal(){
  const vs=mine(S.visits).sort((a,b)=>b.day.localeCompare(a.day)),was=k=>vs.find(v=>v[k])?.[k]||"";
  openModal(`<h2>Прививка</h2>
    <div class="grid2"><div class="fld"><label for="vd">Дата</label><input id="vd" type="date" value="${today()}"></div>
      <div class="fld"><label for="vc">Клиника</label><input id="vc" value="${esc(X().clinicOnly(vs[0]?.clinic))}"></div></div>
    ${doctorField("")}
    <div class="fld"><label for="vxc">Комплексная</label><input id="vxc" value="${esc(was("vax_complex"))}"></div>
    <div class="fld"><label for="vxr">От бешенства</label><input id="vxr" value="${esc(was("vax_rabies"))}"></div>
    <div class="fld"><label for="vo">Заметка</label><input id="vo"></div>
    <div class="mact"><button class="btn" data-close>Отмена</button><button class="btn pri" id="vsave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const v=id=>m.querySelector(id).value.trim()||null;
    m.querySelector("#vsave").onclick=()=>{
      const a=v("#vxc"),b=v("#vxr");
      if(!a&&!b){toast("Впиши вакцину: комплексную или от бешенства",4000);m.querySelector("#vxc").focus();return}
      const row={day:v("#vd")||today(),clinic:v("#vc"),reason:a&&b?"Прививки: комплексная и бешенство":a?"Прививка: комплексная":"Прививка: бешенство",vax_complex:a,vax_rabies:b,note:v("#vo"),prep_days:30};
      if(ready())row.doctor=v("#vdr");
      if(care())row.kind="vax";
      saveVisit(null,row);
    };
  });
}
function visitModal(x,pre){
  const last=mine(S.visits).sort((a,b)=>b.day.localeCompare(a.day))[0];
  const e=x||{day:today(),clinic:X().clinicOnly(last?.clinic),reason:"",done:"",prescribed:"",next_on:"",next_why:"",note:"",prep_days:30,...pre};
  openModal(`<h2>${x?"Приём":"Новый приём"}</h2>
    <div class="grid2"><div class="fld"><label for="vd">Дата</label><input id="vd" type="date" value="${e.day}"></div>
      <div class="fld"><label for="vc">Клиника</label><input id="vc" value="${esc(e.clinic||"")}"></div></div>
    ${care()?`<div class="fld"><span class="lb" id="vkl">Что это было</span><div class="chips" id="vk" role="group" aria-labelledby="vkl">${Object.entries(X().VISIT).map(([k,t])=>`<button type="button" data-k="${k}" aria-pressed="${k===e.kind}">${t}</button>`).join("")}</div></div>`:""}
    ${doctorField(e.doctor)}
    <div class="fld"><label for="vr">Зачем пришли</label><input id="vr" value="${esc(e.reason||"")}" placeholder="Прививка, анализ крови…"></div>
    <div class="fld"><label for="vdn">Что сделали по факту</label><textarea id="vdn">${esc(e.done||"")}</textarea></div>
    <div class="fld"><label for="vp">Что назначили</label><textarea id="vp">${esc(e.prescribed||"")}</textarea></div>
    <div class="grid2"><div class="fld"><label for="vxc">Прививка комплексная</label><input id="vxc" value="${esc(e.vax_complex||"")}"></div>
      <div class="fld"><label for="vxr">Прививка от бешенства</label><input id="vxr" value="${esc(e.vax_rabies||"")}"></div></div>
    <div class="grid2"><div class="fld"><label for="vn">Следующий приём</label><input id="vn" type="date" value="${e.next_on||""}"></div>
      <div class="fld"><label for="vpd">Записаться за, дней</label><input id="vpd" type="number" min="0" max="180" placeholder="—" value="${e.prep_days||""}"></div></div>
    <div class="btns">${[["w2","через 2 недели"],["1","через месяц"],["6","через полгода"]].map(([k,t])=>`<button type="button" class="btn sm" data-next="${k}">${t}</button>`).join("")}</div>
    <div class="fld"><label for="vw">Зачем следующий</label><input id="vw" value="${esc(e.next_why||"")}"></div>
    <div class="fld"><label for="vo">Заметка</label><textarea id="vo">${esc(e.note||"")}</textarea></div>
    <div class="mact">${x?`<button class="btn danger left" id="vdel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="vsave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const v=id=>m.querySelector(id).value.trim()||null;
    let kind=e.kind||null;
    m.querySelectorAll("#vk button").forEach(b=>b.onclick=()=>{kind=kind===b.dataset.k?null:b.dataset.k;m.dataset.dirty="1";m.querySelectorAll("#vk button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.k===kind))});
    m.querySelectorAll("[data-next]").forEach(b=>b.onclick=()=>{const d=m.querySelector("#vd").value||today(),k=b.dataset.next;
      m.querySelector("#vn").value=k==="w2"?addDays(d,14):addMonths(d,+k);m.dataset.dirty="1"});
    if(x)armDelete(m.querySelector("#vdel"),"Удалить запись?",()=>{closeModal();save(rm("p_visits",x.id),"Удалено")});
    m.querySelector("#vsave").onclick=()=>{
      if(v("#vn")&&v("#vn")<(v("#vd")||today())&&v("#vn")!==(x&&x.next_on)){toast("Следующий приём — раньше самого приёма, проверь дату",5000);m.querySelector("#vn").focus();return}
      const row={day:v("#vd")||today(),clinic:v("#vc"),reason:v("#vr"),done:v("#vdn"),prescribed:v("#vp"),next_on:v("#vn"),next_why:v("#vw"),note:v("#vo"),vax_complex:v("#vxc"),vax_rabies:v("#vxr"),prep_days:prepDays(m.querySelector("#vpd").value)};
      // «Зачем пришли» пусто, а вид выбран — причиной становится вид («УЗИ»); вид потом сменили — такая причина меняется следом
      if(care()&&kind&&(!row.reason||x&&x.kind&&x.kind!==kind&&row.reason===X().VISIT[x.kind]))row.reason=X().VISIT[kind];
      if(!["reason","done","prescribed","next_on","next_why","note","vax_complex","vax_rabies"].some(k=>row[k])){toast("Приём пустой: впиши хотя бы, зачем пришли",4000);m.querySelector("#vr").focus();return}
      if(ready())row.doctor=v("#vdr");
      if(care()){
        row.kind=kind||(hasVax(row)?"vax":null);
        // от вида зависит, кто лечащий врач: у нового приёма с врачом спросить
        if(!x&&row.doctor&&!row.kind){toast("Выбери, что это было: приём, анализы, УЗИ…",4000);m.querySelector("#vk button").focus();return}
      }
      saveVisit(x,row);
    };
  });
}

/* ===== Вес ===== */
const ADULT=12;   // с скольких месяцев вес считается взрослым
function addMonths(s,n){const d=parse(s),t=new Date(d.getFullYear(),d.getMonth()+n,1);t.setDate(Math.min(d.getDate(),new Date(t.getFullYear(),t.getMonth()+1,0).getDate()));return iso(t)}
const wOf=()=>mine(S.weights).sort((a,b)=>a.day.localeCompare(b.day)||a.created_at.localeCompare(b.created_at));
function wFlags(p,list){
  // вне зелёной зоны или скачок больше порога (г) от прошлого взвешивания.
  // Пока растёт — не предупреждаем: до года (ADULT месяцев от дня рождения), без дня рождения — пока ни разу не дорос до нижней границы.
  const adult=p.birthday?addMonths(p.birthday,ADULT):null;
  let grown=!p.w_min;
  return list.map((w,i)=>{const kg=+w.kg,prev=i?+list[i-1].kg:null;
    let g=grown;if(kg>=+p.w_min)grown=true;
    if(adult)g=w.day>=adult;
    const out=g&&((p.w_min&&kg<+p.w_min)||(p.w_max&&kg>+p.w_max));
    const d=prev===null?null:Math.round((kg-prev)*1000);
    // скачок — только между взвешиваниями не дальше 45 дней (за полгода +400 г — не тревога)
    const near=prev!==null&&daysBetween(list[i-1].day,w.day)<=45;
    return {w,kg,d,out,grow:!g,jump:g&&near&&p.w_jump&&Math.abs(d)>p.w_jump}});
}
// ширина графика — по ширине страницы (1 единица = 1 пиксель, подписи не мельчают); ось X — по датам
const MON=["янв","фев","мар","апр","май","июн","июл","авг","сен","окт","ноя","дек"];
function chartWidth(){const cs=getComputedStyle(main);return Math.max(280,main.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)-18)}
function chartSVG(p,fl){
  const from=addDays(today(),-365);let pts=wRange==="all"?fl:fl.filter(x=>x.w.day>=from);
  if(pts.length<2)pts=fl.slice(-12);if(pts.length<1)return"";
  const W=chartWidth(),H=W>700?300:230,L=44,R=14,T=12,B=30;
  const vals=pts.map(x=>x.kg).concat([+p.w_min||null,+p.w_max||null].filter(Boolean));
  let lo=Math.floor((Math.min(...vals)-.1)*4)/4,hi=Math.ceil((Math.max(...vals)+.1)*4)/4;
  // по X — время: месяц без взвешиваний занимает своё место
  let d0=pts[0].w.day,d1=pts[pts.length-1].w.day;
  if(wRange!=="all"&&daysBetween(from,d0)>0)d0=from;
  if(d0===d1){d0=addDays(d0,-15);d1=addDays(d1,15)}
  const span=daysBetween(d0,d1);
  const X=d=>L+daysBetween(d0,d)/span*(W-L-R),Y=v=>T+(hi-v)*(H-T-B)/(hi-lo);
  let s=`<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="График веса">`;
  // сетка и подписи веса: шаг 0,25 или 0,5 кг
  const ys=(hi-lo)>1.6?.5:.25;
  for(let v=Math.ceil(lo/ys)*ys;v<=hi+1e-9;v+=ys)s+=`<line class="grid" x1="${L}" x2="${W-R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L-8}" y="${Y(v)+4}" text-anchor="end">${n2(Math.round(v*100)/100)}</text>`;
  if(p.w_min&&p.w_max)s+=`<rect class="band" x="${L}" y="${Y(Math.min(+p.w_max,hi))}" width="${W-L-R}" height="${Y(Math.max(+p.w_min,lo))-Y(Math.min(+p.w_max,hi))}"/>`;
  if(p.w_norm)s+=`<line class="norm" x1="${L}" x2="${W-R}" y1="${Y(+p.w_norm)}" y2="${Y(+p.w_norm)}"/>`;
  // подписи месяцев: шаг 1/2/3/6/12 мес., чтобы между ними было ≥ 64 px
  const months=span/30.44,fit=Math.max(1,Math.floor((W-L-R)/64));
  const mstep=[1,2,3,6,12,24].find(k=>months/k<=fit)||24;
  let m=parse(d0);m=new Date(m.getFullYear(),m.getMonth()+1,1);
  while(m.getMonth()%mstep)m.setMonth(m.getMonth()+1);
  let prevY=null;
  for(;iso(m)<=d1;m.setMonth(m.getMonth()+mstep)){
    const x=X(iso(m)),y=m.getFullYear();
    const lab=mstep>=12?String(y):(m.getMonth()===0||prevY===null?MON[m.getMonth()]+" "+String(y).slice(2):MON[m.getMonth()]);prevY=y;
    s+=`<line class="grid${m.getMonth()===0?" yr":""}" x1="${x}" x2="${x}" y1="${T}" y2="${H-B}"/><text x="${x}" y="${H-9}" text-anchor="middle">${lab}</text>`;
  }
  s+=`<polyline class="ln" points="${pts.map(x=>X(x.w.day).toFixed(1)+","+Y(x.kg).toFixed(1)).join(" ")}"/>`;
  const r=W/pts.length<14?3.5:5;
  pts.forEach(x=>s+=`<circle class="pt${x.out||x.jump?" bad":x.grow?" grow":""}" cx="${X(x.w.day).toFixed(1)}" cy="${Y(x.kg).toFixed(1)}" r="${r}"><title>${fmt(x.w.day)}: ${n2(x.kg)} кг</title></circle>`);
  return s+"</svg>";
}
let resizeT=null;
addEventListener("resize",()=>{clearTimeout(resizeT);resizeT=setTimeout(()=>{if(S&&tab==="weight"&&!$("#modalRoot").innerHTML)render()},150)});
let wRange=ls.get("wrange","year");
function renderWeight(){
  const p=P(),fl=wFlags(p,wOf()),last=fl[fl.length-1];
  let h=`<div class="card"><div class="ch"><span class="tx">${last?`<span class="big">${n2(last.kg)} кг</span><span class="meta">${fmt(last.w.day)}${last.d!==null?` · ${last.d>0?"+":""}${last.d} г с прошлого раза`:""}</span>`:`<span class="nm">Взвешиваний пока нет</span>`}</span>
    <button class="btn pri" data-act="newweight">＋ Взвесить</button></div>
    ${last&&(last.out||last.jump)?`<div class="d-bad">⚠ ${last.out?"Вес вне обычной зоны ("+n2(+p.w_min)+"–"+n2(+p.w_max)+" кг)":"Вес резко изменился"} — стоит показать врачу.</div>`:""}</div>`;
  if(fl.length)h+=`<div class="chart"><div class="seg" style="margin:0 4px 8px">${[["year","За год"],["all","За всё время"]].map(([k,v])=>`<button data-wrange="${k}" aria-pressed="${k===wRange}">${v}</button>`).join("")}</div>${chartSVG(p,fl)}</div>`;
  if(fl.length)h+=`<section class="sec"><h2>Все взвешивания</h2><div class="list wl">${[...fl].reverse().map(x=>`<button class="row" data-weight="${x.w.id}"><span class="tx"><span class="nm">${n2(x.kg)} кг</span><span class="meta">${fmt(x.w.day)}${x.w.note?" · "+esc(x.w.note):""}</span></span>
    ${x.d!==null?`<span class="${x.jump?"d-bad":x.d>0?"d-up":"meta"}">${x.d>0?"+":""}${x.d} г</span>`:""}${x.out?`<span class="badge b-late">вне зоны</span>`:""}${x.grow?`<span class="badge b-date">растёт</span>`:""}</button>`).join("")}</div></section>`;
  main.innerHTML=h;
}
function weightDoubt(row,w){
  const out=[];
  if(row.day>today())out.push("Дата в будущем: "+fmt(row.day));
  const me={...row,id:"new",created_at:"9"},list=wOf().filter(x=>!w||x.id!==w.id).concat(me).sort((a,b)=>a.day.localeCompare(b.day)||a.created_at.localeCompare(b.created_at));
  const fl=wFlags(P(),list),i=fl.findIndex(x=>x.w===me),f=fl[i],prev=fl[i-1];
  if(prev&&(f.jump||Math.abs(f.d)>prev.kg*300&&!f.grow))out.push(`${f.d>0?"+":"−"}${Math.abs(f.d)} г с ${fmt(prev.w.day)} (было ${n2(prev.kg)} кг)`);
  return out.join(" · ");
}
function weightModal(w){
  const e=w||{day:today(),kg:"",note:""};
  openModal(`<h2>${w?"Взвешивание":"Взвесить"}</h2>
    <div class="grid2"><div class="fld"><label for="wd">Дата</label><input id="wd" type="date" value="${e.day}"></div>
      <div class="fld"><label for="wk">Вес, кг</label><input id="wk" inputmode="decimal" value="${e.kg?n2(+e.kg):""}" placeholder="4,5 или 4520"></div></div>
    <div class="fld"><label for="wn">Заметка</label><input id="wn" value="${esc(e.note||"")}"></div>
    <div class="d-bad small" id="ww">&nbsp;</div>
    <div class="mact">${w?`<button class="btn danger left" id="wdel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="wsave">Сохранить</button></div>`,m=>{
    m.querySelector("#wk").focus();
    if(w)armDelete(m.querySelector("#wdel"),"Удалить?",()=>{closeModal();save(rm("p_weights",w.id),"Удалено")});
    const sv=m.querySelector("#wsave");let asked="",askedAt=0;
    ["#wd","#wk"].forEach(id=>m.querySelector(id).addEventListener("input",()=>{if(!asked)return;asked="";m.querySelector("#ww").textContent="\u00a0";sv.textContent="Сохранить"}));
    const go=()=>{
      let kg=num(m.querySelector("#wk").value);if(!kg){asked="нет веса";m.querySelector("#ww").textContent="Напиши вес";return m.querySelector("#wk").focus()}
      if(kg>100)kg=kg/1000;   // ввели в граммах
      const row={day:m.querySelector("#wd").value||today(),kg,note:m.querySelector("#wn").value.trim()||null};
      // странный вес или дата в будущем — спросить до записи, второе нажатие записывает
      const why=weightDoubt(row,w);
      if(why&&asked!==why){asked=why;askedAt=Date.now();m.querySelector("#ww").textContent=why;sv.textContent="Всё равно записать";return}
      if(why&&Date.now()-askedAt<800)return;
      closeModal();
      if(w)return save(upd("p_weights",w.id,row),"Сохранено");
      // задачу «Взвесить …» в «Задачах» отмечаем сами
      const t=petTasks().find(t=>/взвес/i.test(t.title)&&daysBetween(row.day,t.due_date)<=5);
      save(ins("p_weights",{...row,pet_id:P().id}).then(()=>t&&sb.rpc("complete_task",{p_task:t.id,p_done_on:row.day}).then(ok)),t?"Записано, «"+t.title+"» отмечено ✓":"Записано");
    };
    m.querySelector("#wsave").onclick=go;
    m.querySelector("#wk").addEventListener("keydown",ev=>{if(ev.key==="Enter")go()});
  });
}

/* ===== Что используем — use.js ===== */
let use=null;
const U=()=>use||(use=makeUse({esc,fmt,today,addDays,daysBetween,plural,dueBadge,mine,P,openModal,closeModal,armDelete,toast,save,ins,upd,rm,wr,sb,$,S:()=>S,picsReady:()=>{if(S&&P()&&X().on()==="lost")render()}}));
function renderFood(){U().render(main)}
/* ===== Документы — files.js, анализы — labs.js, приёмы, прививки, история — health.js ===== */
let docs=null,labs=null,health=null;
const D=()=>docs||(docs=makeDocs({esc,fmt,today,plural,mine,P,openModal,closeModal,armDelete,toast,save,ins,upd,rm,noNet,sb,S:()=>S,uid:()=>user.id}));
const LB=()=>labs||(labs=makeLabs({esc,fmt,today,mine,P,openModal,closeModal,armDelete,toast,save,ins,upd,rm,S:()=>S,D}));
const H=()=>health||(health=makeHealth({esc,fmt,today,addMonths,daysBetween,plural,dueBadge,mine,S:()=>S,D,ready,book:x=>{const t=x.next_on&&S.tasks.find(k=>k.id===x.task_id);return t&&!t.done_on&&(booked(t)||t.due_date>=today())?bookBtn(t):""}}));

const X=()=>sheets||(sheets=makeSheets({esc,fmt,today,addDays,daysBetween,plural,n2,age,mine,P,KINDS,ls,toast,save,upd,render,wOf,S:()=>S,LB,H,photo:()=>{U().loadPics();return U().picOf(P())},setPhoto}));
let sheets=null;
// новое фото питомца: картинка в p_pics, прежняя убирается
async function setPhoto(p,file){
  let d;try{d=await U().shrink(file,1200,290000)}catch(e){return toast("Не удалось прочитать картинку")}
  return save(U().addPic(p.id,d).then(async id=>{await upd("p_pets",p.id,{pic_id:id});if(p.pic_id)await rm("p_pics",p.pic_id)}),"Фото сохранено");
}

/* ===== Профиль и заметки ===== */
function renderProfile(){
  U().loadPics();   // фото — и без связи: с устройства
  const p=P(),ns=mine(S.notes).sort((a,b)=>(b.pinned-a.pinned)||b.updated_at.localeCompare(a.updated_at));
  const fields=[["Вид",KINDS[p.kind].name],["День рождения",p.birthday?fmt(p.birthday)+" · "+age(p.birthday):""],["Пол",p.sex],["Порода",p.breed],["Окрас",p.color],["Группа крови",p.blood],["Хронические болезни",p.chronic],["Аллергия",p.allergy],["Клиника",[p.clinic,p.clinic_phone].filter(Boolean).join("\n")],["Особые приметы",p.marks],["Чип",p.chip],
    ["Вес",p.w_min||p.w_max?`зона ${n2(+p.w_min||0)}–${n2(+p.w_max||0)} кг, обычный ${n2(+p.w_norm||0)} кг`:""]].filter(f=>f[1]);
  let h=`<div class="pcard"><div class="card"><div class="ch"><span class="ava">${U().picHTML(p,KINDS[p.kind].icon)}</span>
    <span class="tx"><h3 style="font-size:20px">${esc(p.name)}</h3>${p.birthday?`<span class="meta">${age(p.birthday)}</span>`:""}</span>
    <button class="icon" data-act="editpet" aria-label="Изменить профиль">✎</button></div></div>
    ${care()?`<div class="two"><button class="btn" data-sheet="sum">📋 Сводка для врача</button><button class="btn" data-sheet="lost">🔎 Потерялся</button></div>`:""}
    <div class="card"><dl class="kv">${fields.map(([k,v])=>`<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    ${p.notes?`<div style="white-space:pre-wrap">${esc(p.notes)}</div>`:""}</div></div>`;
  let r=`<section class="sec"><div class="sh">📝 Заметки<span class="sp"><button class="btn sm" data-act="newnote">＋ Заметка</button></span></div>
    ${ns.length?`<div class="list">${ns.map(x=>`<button class="row" data-note="${x.id}"><span class="tx"><span class="nm">${x.pinned?"📌 ":""}${esc(x.title)}</span>${x.body?`<span class="meta" style="white-space:pre-wrap">${esc(x.body.length>220?x.body.slice(0,220)+"…":x.body)}</span>`:""}</span></button>`).join("")}</div>`
    :`<div class="empty">Пока пусто</div>`}</section>`;
  const free=Object.keys(KINDS).filter(k=>!S.pets.some(x=>x.kind===k));
  if(free.length)r+=`<section class="sec"><h2>Другие питомцы</h2><div class="btns">${free.map(k=>`<button class="add" data-newpet="${k}">＋ ${KINDS[k].icon} ${KINDS[k].name}</button>`).join("")}</div></section>`;
  main.innerHTML=`<div class="c2"><div class="ca">${h}</div><div class="ca">${r}</div></div>`;
}
function petModal(p){
  const more=care(),nb=`<div class="fld"><label for="an">Имя</label><input id="an" value="${esc(p.name)}"></div>
      <div class="fld"><label for="ab">День рождения</label><input id="ab" type="date" value="${p.birthday||""}"></div>`;
  let pic=U().picOf(p),picNew=null,picOff=false;
  openModal(`<h2>${KINDS[p.kind].icon} Профиль</h2>
    ${more?`<div class="picrow"><div class="picbox ava"><button type="button" class="pic big-pic" id="appic" aria-label="Выбрать фото"></button><button type="button" class="btn sm ghost" id="appx">✕ Убрать</button><input type="file" id="apfile" accept="image/*" hidden></div><div class="picf">${nb}</div></div>`:`<div class="grid2">${nb}</div>`}
    <div class="grid3"><div class="fld"><label for="as">Пол</label><input id="as" value="${esc(p.sex||"")}"></div>
      <div class="fld"><label for="abr">Порода</label><input id="abr" value="${esc(p.breed||"")}"></div>
      <div class="fld"><label for="ac">Окрас</label><input id="ac" value="${esc(p.color||"")}"></div></div>
    ${more?`<div class="grid2"><div class="fld"><label for="ach">Чип / клеймо</label><input id="ach" value="${esc(p.chip||"")}"></div>
      <div class="fld"><label for="abl">Группа крови</label><input id="abl" value="${esc(p.blood||"")}"></div></div>
    <div class="fld"><label for="achr">Хронические болезни</label><input id="achr" value="${esc(p.chronic||"")}"></div>
    <div class="fld"><label for="aal">Аллергия</label><input id="aal" value="${esc(p.allergy||"")}"></div>
    <div class="fld"><label for="amk">Особые приметы</label><textarea id="amk" rows="2" placeholder="глаза, пятна, ошейник">${esc(p.marks||"")}</textarea></div>
    <div class="grid2"><div class="fld"><label for="acl">Клиника</label><input id="acl" value="${esc(p.clinic||"")}"></div>
      <div class="fld"><label for="acp">Телефоны клиники</label><textarea id="acp" rows="2">${esc(p.clinic_phone||"")}</textarea></div></div>
    <div class="fld"><label for="aci">Адрес и часы работы</label><textarea id="aci">${esc(p.clinic_info||"")}</textarea></div>`
    :`<div class="fld"><label for="ach">Чип / клеймо</label><input id="ach" value="${esc(p.chip||"")}"></div>`}
    <div class="grid2"><div class="fld"><label for="wmin">Вес не ниже, кг</label><input id="wmin" inputmode="decimal" value="${p.w_min?n2(+p.w_min):""}"></div>
      <div class="fld"><label for="wmax">Вес не выше, кг</label><input id="wmax" inputmode="decimal" value="${p.w_max?n2(+p.w_max):""}"></div>
      <div class="fld"><label for="wnorm">Обычный вес, кг</label><input id="wnorm" inputmode="decimal" value="${p.w_norm?n2(+p.w_norm):""}"></div>
      <div class="fld"><label for="wj">Скачок больше, г</label><input id="wj" type="number" min="0" value="${p.w_jump||""}"></div></div>
    <div class="fld"><label for="ao">О питомце</label><textarea id="ao">${esc(p.notes||"")}</textarea></div>
    <div class="mact"><button class="btn danger left" id="adel">Удалить</button><button class="btn" data-close>Отмена</button><button class="btn pri" id="asave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed");
    const v=id=>m.querySelector(id).value.trim()||null;
    if(more){
      const f=m.querySelector("#apfile"),drawPic=()=>{m.querySelector("#appic").innerHTML=pic?`<img src="${esc(pic)}" alt="">`:KINDS[p.kind].icon;m.querySelector("#appx").style.visibility=pic||p.pic_id&&!picOff?"visible":"hidden"};drawPic();
      m.querySelector("#appic").onclick=()=>f.click();
      f.onchange=async()=>{if(!f.files[0])return;try{pic=picNew=await U().shrink(f.files[0],1200,290000);picOff=false;m.dataset.dirty="1";drawPic()}catch(e){toast("Не удалось прочитать картинку")}f.value=""};
      m.querySelector("#appx").onclick=()=>{pic="";picNew=null;picOff=true;m.dataset.dirty="1";drawPic()};
    }
    armDelete(m.querySelector("#adel"),"Удалить профиль и ВСЮ историю?",()=>{const ds=mine(S.docs);closeModal();save(rm("p_pets",p.id).then(()=>D().erase(ds)),"Профиль удалён")});
    m.querySelector("#asave").onclick=()=>{
      const row={name:v("#an")||p.name,birthday:v("#ab"),sex:v("#as"),breed:v("#abr"),color:v("#ac"),chip:v("#ach"),notes:v("#ao"),
        w_min:num(v("#wmin")),w_max:num(v("#wmax")),w_norm:num(v("#wnorm")),w_jump:Math.round(num(v("#wj"))||0)||null};
      if(more)Object.assign(row,{blood:v("#abl"),chronic:v("#achr"),allergy:v("#aal"),marks:v("#amk"),clinic:v("#acl"),clinic_phone:v("#acp"),clinic_info:v("#aci")});
      closeModal();save((async()=>{
        if(picNew)row.pic_id=await U().addPic(p.id,picNew);else if(picOff)row.pic_id=null;
        await upd("p_pets",p.id,row);
        if(p.pic_id&&"pic_id" in row)await rm("p_pics",p.pic_id);
        await syncName(p.kind,row.name);
      })(),"Сохранено");
    };
  });
}
function noteModal(x){
  const e=x||{title:"",body:"",pinned:false};
  openModal(`<h2>${x?"Заметка":"Новая заметка"}</h2>
    <div class="fld"><label for="nt">Заголовок</label><input id="nt" value="${esc(e.title)}"></div>
    <div class="fld"><label for="nb">Текст</label><textarea id="nb" style="min-height:160px">${esc(e.body||"")}</textarea></div>
    <label class="meta" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="np"${e.pinned?" checked":""}> 📌 Закрепить сверху</label>
    <div class="mact">${x?`<button class="btn danger left" id="ndel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="nsave">Сохранить</button></div>`,m=>{
    m.querySelector("#nt").focus();
    if(x)armDelete(m.querySelector("#ndel"),"Удалить?",()=>{closeModal();save(rm("p_notes",x.id),"Удалено")});
    m.querySelector("#nsave").onclick=()=>{
      const row={title:m.querySelector("#nt").value.trim(),body:m.querySelector("#nb").value.trim()||null,pinned:m.querySelector("#np").checked,updated_at:new Date().toISOString()};
      if(!row.title)return m.querySelector("#nt").focus();
      closeModal();save(x?upd("p_notes",x.id,row):ins("p_notes",{...row,pet_id:P().id}),"Сохранено");
    };
  });
}

/* ---------- справка и настройки ---------- */
const HELP=[
  ["Как это связано с «Задачами»","Все напоминания живут в «Задачах»: там же пуши на телефон и утренняя проверка. Задачи с пометкой питомца видны в обоих приложениях — это одна и та же задача, отметили в одном месте — отмечено и в другом. Новые задачи отсюда попадают в раздел «Питомцы»."],
  ["Уведомления","Пуши на телефон включаются в «Задачах» (⚙ → «Уведомления»): все напоминания отсюда приходят оттуда. Новая задача отсюда появляется и в «Задачах» — в разделе «Питомцы», со значком питомца; отметили здесь — отмечено и там. Повтор, который здесь не настроить, меняется в «Задачах». Задачи, созданные из лекарств, схем, приёмов или корма, меняются там, откуда созданы."],
  ["Загрузка из файла","⚙ → «Загрузить из файла»: файл готовит Claude — вес, приёмы у врача, корм, заметки для выбранного питомца. Что уже есть, не задваивается. В файле могут быть и анализы с документами: их много, поэтому загрузка идёт минуту-две, окно не закрывай; прервалось — загрузи тот же файл ещё раз, продолжит с того же места. Загруженные раньше приёмы обновляются, только если ты их не меняла. «Скачать копию» — сохранить записи в файл (сами документы туда не входят)."],
  ["Срочно","Красная кнопка 🚨 вверху на любой вкладке: клиника с телефонами (на телефоне нажми на номер — позвонит), лечащий врач, хронические болезни, аллергия, что принимает сейчас, вес, возраст и группа крови. Открывается и без интернета. Клинику, болезни и группу крови меняешь в «Профиле» (✎), остальное берётся из записей. Лечащий врач — врач последнего приёма в этой клинике, где отмечено «Приём»: УЗИ, анализы, прививки и узкие врачи не считаются. Если последний «Приём» был в другой клинике, он показан отдельно, с её названием."],
  ["Сводка для врача","Профиль → «Сводка для врача»: один лист из записей — болезни, лекарства, вес, прививки, чем болел, последние анализы вне нормы бланка, креатинин по датам, последнее УЗИ. «Сохранить файлом» — PDF на один лист А4, «Отправить» (на телефоне) — сразу в сообщение, «Напечатать» — на компьютере. Чтобы УЗИ попало сюда, у приёма должно быть отмечено «УЗИ». Это только записи, без выводов."],
  ["Потерялся","Профиль → «Потерялся»: готовая картинка для чатов и соцсетей. Меняешь поля — картинка меняется сразу (на телефоне поля открывает «✎ Изменить»). Окрас и приметы запоминаются в профиле, «Где» и «Когда» — только на этом устройстве, на две недели. Фото — то же, что в профиле: новое его заменит. На компьютере картинку можно скопировать или сохранить, на телефоне — отправить."],
  ["Профиль","Имя, вид, порода, день рождения, фото, болезни, клиника и заметки (что любит и не любит, важное про здоровье). Хронические болезни — через запятую, пояснение — в скобках в конце; телефоны клиники — каждый с новой строки, рядом можно подписать, чей это номер. День рождения попадает в «Задачи» ежегодным событием; имя — то же, что у значка питомца в «Задачах»."],
  ["Сегодня","Красная плашка — то, что пора было сделать, а не сделано. Ниже — дела на сегодня по часам (без времени — в конце; отмеченное уходит вниз, когда откроешь вкладку снова), «Скоро» на 30 дней вперёд (жёлтым — когда уже пора готовиться) и регулярный уход. Щелчок по названию — изменить."],
  ["Снять отметку","Отметила по ошибке: сегодняшнее — нажми ✓ ещё раз у зачёркнутой строки; задачу из лекарства, приёма или схемы — щёлкни по названию → «Снять последнюю отметку»; сделанный шаг схемы — щёлкни по нему → «Снять отметку»."],
  ["Напомнить записаться","У приёма — поле «Записаться за, дней»: в «Задачах» появится «Записаться: …»; пусто — не нужно, а если до срока уже меньше, задача не создаётся. В схеме — шаг «📞 Записаться» (✎ у схемы): за сколько дней до следующего шага напомнить. Срок самой прививки он не сдвигает. Поставишь ему ✓ здесь — сразу спросит, на какое число записалась; в «Задачах» — просто отметится."],
  ["Записалась","«📅 Записалась» — у шага схемы и у следующего приёма в «Ветклинике»: дата, время, клиника, что взять. Запись видна прямо там, а в «Задачах» прививка или анализ становятся событием на этот день. Следующие шаги схемы считаются от дня записи. На телефон придёт напоминание за два часа (без времени — в 9:00). Изменить или отменить — нажми на запись. Отменила — шаг вернётся на день по расчёту, «Записаться» напомнит снова."],
  ["Ветклиника","Дневник приёмов по годам: зачем пришли, что сделали по факту, что назначили. «Что это было» — вид записи; лечащий врач в «Срочно» берётся только из вида «Приём». «Зачем пришли» пусто — причиной станет выбранный вид. Щелчок по строке — открыть. Поиск находит слово в любом поле приёма: диагноз, лекарство, врач, клиника, дата. «Следующий приём» сразу становится задачей; «через полгода» и другие кнопки считают от даты приёма. В скобках после лекарства — от чего его обычно применяют, это не диагноз."],
  ["Документы","Под приёмом — «📄 Документ» (или сколько их): откроется на весь экран, ‹ › — листать, нажатие на лист — крупнее, ✎ — название или удалить, ＋ — добавить ещё. «＋ документ» — под приёмом, где документа нет: фото или PDF до 10 МБ, фото само уменьшится. Один лист бывает у нескольких приёмов: «Убрать отсюда» убирает его только у этого. Удалила приём — его документы остаются, кнопка «Документы без приёма» под списком. Документы закрыты: открываются только под твоим входом."],
  ["Прививки","Все прививки по датам: комплексная и от бешенства за один день — одна строка. «Прошло с прошлой» — сколько времени между датами; больше 12 месяцев — строка жёлтая. Сверху — сколько прошло с последней. «＋ Прививка» подставляет вакцины с прошлого раза: сделали другую — впиши её, сделали одну — вторую сотри. Это те же приёмы ветклиники: прививка записана в приёме, поэтому ничего не задваивается. Ниже — схема подготовки: цепочка шагов, например: от блох → через 5 дней от глистов → через 10 дней прививка (интервалы — как скажет врач). «Начать» — каждому шагу появляется задача. Отметила шаг позже или раньше (по кружку или названию) — сроки следующих сдвигаются сами. Шаг перенесли (например, клиника перенесла анализ) — щёлкни по шагу → «Перенести на…»: задача в «Задачах» переедет и останется на этой дате, следующие шаги посчитаются от неё. Сдвинула начало — заново посчитаются все несделанные, и перенесённые тоже. После последнего шага новый круг ставится сам через заданное число месяцев. Изменила схему — идущий круг сразу меняется вместе с ней: новый шаг появляется и в «Задачах», убранный несделанный уходит. Сделанные шаги и сроки, перенесённые вручную, остаются; новый шаг раньше уже сделанных появится в следующем круге. Записала прививку в приёме — шаг «Прививка» идущего круга отмечается сам, тем же днём."],
  ["Анализ крови и мочи","Каждый столбец — один бланк, норма — та, что напечатана в нём. Красное — вне нормы своего бланка. Стрелка — больше или меньше, чем в прошлый раз: зелёная — ближе к норме, красная — дальше от неё; серая — в норме, или норма в бланке другая (другая клиника), и сравнивать нечестно. Это только цифры, не диагноз. Нажми на дату — откроется бланк; ✎ под датой — изменить. «＋ Анализ»: показатели и норма подставляются из прошлого бланка той же клиники, лишние оставь пустыми. Анализ без показателей попадает в список «Без результатов»; пустой сохраняется вторым нажатием. Результаты словами («+++», «1–5») тоже краснеют, если норма бланка их не допускает; непонятное слово остаётся без цвета."],
  ["История","Жизнь по годам, собирается сама из приёмов. Зелёная полоса — плановое: прививки, кастрация, одиночный анализ. Красная — лечение: приёмы с перерывом до 40 дней считаются одним. Зелёная строка — три месяца и больше без приёмов; это значит только, что записей нет. Нажми на строку — откроется первый её приём в «Ветклинике»."],
  ["Лекарство начали давать раньше","Карандаш у курса → «Уже дала раньше, раз»: сколько приёмов было до того, как курс записан в приложении. Число прибавляется к «Дано … из …». «Давать с» — настоящий первый день курса."],
  ["Процедуры и лекарства","Вкладка скрыта, пока не нужна: включается в ⚙ галочкой, данные не теряются. Идёт курс лекарства — она видна сама. Лекарство: с какого числа и на сколько дней (или по какое число включительно), сколько за раз, сколько раз в день и раз в сколько дней. Приложение само считает дни, приёмы и сколько всего нужно. Каждый приём — задача с напоминанием в своё время; после последнего дня она закончится сама. «Закончить сегодня» — если врач отменил раньше. «Дано» считается по отметкам за последние 90 дней. Там же — другие схемы процедур, они работают как схема прививки."],
  ["Вес","Записываешь вес (можно в граммах: 4520). Зелёная полоса на графике — обычная зона, пунктир — обычный вес; зона и порог скачка меняются в профиле. Красная точка — вне зоны или скачок больше порога меньше чем за полтора месяца. Первый год (от дня рождения) — рост: серые точки без предупреждений. Резкий скачок или дату в будущем приложение переспросит до записи. Если в «Задачах» есть задача «Взвесить…», она отметится сама."],
  ["Что используем","Корм, наполнитель и свои блоки («＋ Создать блок», ✎ — переименовать или удалить пустой). У записи — картинка, бренд, даты «с … по …» («по» пусто — значит сейчас), когда куплено, заметка. Перенести в другой блок — поле «Блок». Новый корм или наполнитель закрывает прежний днём раньше; в своих блоках несколько средств живут рядом. «Проверить до» — у корма, назначенного на срок: за неделю придёт задача спросить врача. Корм закончили или сменили раньше — несделанная задача сама уйдёт из «Задач», об этом предупредит строка в окне."],
  ["Без интернета","Приложение открывается и без связи — с тем, что загрузилось в последний раз. Записывать вес, корм, лекарства, приёмы, заметки, начинать курс или круг схемы и отмечать дозы и процедуры можно как обычно: всё хранится на устройстве, внизу видно «Нет связи · отправлю позже: N». Нажать на пометку — проверить связь сразу.<br><br>Связь вернулась — уйдёт само, по одному разу; если приложение закрыто — придёт уведомление «Есть неотправленные записи о питомцах», открой его (разрешить: ⚙ → «Напоминать о неотправленном»); день отметки — когда ты её поставила, а не когда она дошла.<br><br>Исправила одно и то же на двух устройствах — останется более новое. Пуши от новых записей придут, когда они отправятся.<br><br>Документы сохраняются на устройстве и открываются без связи (если в телефоне включена экономия трафика — только те, что уже открывала).<br><br>Только с интернетом: добавить или удалить документ, загрузить из файла, удалить профиль, выйти."],
  ["Ошибки","Если что-то сломалось, программа сама записывает это на устройство: «Ошибки: N» внизу этой справки. Там время и место сбоя, отказы базы и когда не было связи. «Скопировать» — и прислать Claude. Данных питомца, почты и паролей в журнале нет. Хранится 30 последних ошибок за 30 дней, у каждого устройства свои; одинаковые складываются в одну строку «×2». Программа не открылась совсем — внизу пустого экрана появится полоска «Программа не запустилась» с той же кнопкой."],
  ["Темы","⚙ → «Тема»: своя светлая и тёмная и три общие с другими приложениями — Шалфей, Синяя, Фиолетовая ночь. Выбор хранится в аккаунте: на телефоне и компьютере тема одна."],
  ["Версия","Номер версии — внизу этой справки (дата и время выкладки). Если приложение давно открыто, а на сайте вышла новая версия, вверху появится «Есть новая версия» — нажми «Обновить»."],
];
function openHelp(){openModal(`<h2>Справка</h2><div class="help">${HELP.map(([t,x])=>`<details><summary>${t}</summary><p>${x}</p></details>`).join("")}</div>
  <div class="mact"><span class="left ver">${verText()}</span>${window.ERRLOG?ERRLOG.button():""}<button class="btn" data-close>Закрыть</button></div>`,m=>m.classList.add("fixed"))}
// ⚙ → «Напоминать о неотправленном»: разрешение спрашивает только кнопка; браузер так не умеет — строки нет
function tellState(){const p=Notification.permission;
  return p==="granted"?'<span class="meta">✓ Включено</span>':p==="denied"?'<span class="meta">Уведомления запрещены на этом устройстве</span>':'<button class="btn" id="tellOn">🔔 Разрешить</button>'}
function tellRow(){return "Notification" in window&&"SyncManager" in window&&"serviceWorker" in navigator
  ?`<div class="fld"><span class="lb">Напоминать о неотправленном</span><div id="tell" style="min-height:44px;display:flex;align-items:center">${tellState()}</div></div>`:""}
function tellWire(m){const b=m.querySelector("#tellOn");if(b)b.onclick=async()=>{await Notification.requestPermission();m.querySelector("#tell").innerHTML=tellState();tellWire(m)}}
function openGear(){openModal(`<h2>Настройки</h2>
  <p class="meta" style="margin:0">${esc(user.email||"")}</p>
  <div class="btns"><button class="btn" id="imp">📁 Загрузить из файла</button><button class="btn" id="exp">💾 Скачать копию</button></div>
  <input type="file" id="impf" accept=".json,application/json" hidden>
  ${P()?`<label class="optl"><input type="checkbox" id="shp"${P().show_proc?" checked":""}> Процедуры и лекарства</label>`:""}
  ${tellRow()}
  <div class="fld"><span class="lb">Тема</span><div class="thmrow">${Themes.picker()}</div></div>
  <div class="mact"><button class="btn left danger" id="out">Выйти</button><button class="btn" data-close>Закрыть</button></div>`,m=>{
  m.querySelector("#out").onclick=async()=>{
    if(noNet())return;
    const n=await OFF.count();
    if(n&&!confirm(`Не отправлено изменений: ${n}. Они останутся на этом устройстве до следующего входа. Выйти?`))return;
    closeModal();sb.auth.signOut();
  };
  tellWire(m);
  Themes.wire(m,sb,()=>toast("Не удалось сохранить тему в аккаунте: нет связи. На этом устройстве она останется"));
  m.querySelector("#exp").onclick=exportFile;
  const shp=m.querySelector("#shp");if(shp)shp.onchange=()=>save(upd("p_pets",P().id,{show_proc:shp.checked}),shp.checked?"Вкладка в «Здоровье» включена":procShown()?"Вкладка скроется, когда закончится курс":"Вкладка скрыта");
  const f=m.querySelector("#impf");
  m.querySelector("#imp").onclick=()=>{if(noNet())return;if(!P())return toast("Сначала создай профиль");f.click()};
  f.onchange=async()=>{const file=f.files[0];if(!file)return;
    try{const d=JSON.parse(await file.text());closeModal();await importData(d)}catch(e){toast("Не удалось прочитать файл: "+e.message)}};
})}
/* загрузка из файла: {weights:[{day,kg,note}], visits:[{day,clinic,reason,done,prescribed,note,vax_complex,vax_rabies,was}], periods:[{type,block,name,brand,…}], notes:[{title,body}],
   labs:[{kind,day,clinic,note,rows}], docs:[{title,file:"data:…",visits:[дни],labs:[{kind,day}]}]}
   Уже загруженный приём обновляется, только если поле сейчас такое же, как в was (Юля его не меняла); прививки и врач — только в пустые поля. */
const CARE=["chronic","allergy","blood","clinic","clinic_phone","clinic_info","look","marks"];
async function importData(d){
  if(!await load()){noNet();return}   // сверяем со свежим: на экране могло быть старое (правила с телефона)
  if(!ready()&&((d.labs||[]).length||(d.docs||[]).length||(d.visits||[]).some(x=>x.doctor)))return toast("Не удалось загрузить: база ещё не обновлена для анализов и документов",7000);
  const p=P(),key=(...a)=>a.map(x=>String(x??"").trim().toLowerCase()).join("|"),same=(a,b)=>String(a??"").replace(/\r/g,"").trim()===String(b??"").replace(/\r/g,"").trim();
  const have={w:new Set(mine(S.weights).map(x=>key(x.day,(+x.kg).toFixed(3)))),
    p:new Set(mine(S.periods).map(x=>key(x.type,x.name,x.start_on))),n:new Set(mine(S.notes).map(x=>key(x.title)))};
  const isDay=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||"");
  const W=(d.weights||[]).filter(x=>isDay(x.day)&&num(x.kg)>0).map(x=>({pet_id:p.id,day:x.day,kg:num(x.kg)>100?num(x.kg)/1000:num(x.kg),note:x.note||null})).filter(x=>!have.w.has(key(x.day,x.kg.toFixed(3))));
  const fv=(d.visits||[]).filter(x=>isDay(x.day)),V=[],VU=[];let kept=0;
  for(const x of fv){
    // тот же приём: день и причина; причину могли переписать — тогда единственный приём этого дня
    const onDay=mine(S.visits).filter(v=>v.day===x.day);
    const e=onDay.find(v=>key(v.reason)===key(x.reason))||(onDay.length===1&&fv.filter(y=>y.day===x.day).length===1?onDay[0]:null);
    if(!e){
      // следующий приём ставим, только если он ещё впереди (иначе получится старая задача)
      V.push({pet_id:p.id,day:x.day,clinic:x.clinic||null,reason:x.reason||null,done:x.done||null,prescribed:x.prescribed||null,note:x.note||null,vax_complex:x.vax_complex||null,vax_rabies:x.vax_rabies||null,...(ready()?{doctor:x.doctor||null}:{}),...(care()?{kind:X().VISIT[x.kind]?x.kind:null}:{}),
        next_on:isDay(x.next_on)&&x.next_on>=today()?x.next_on:null,next_why:x.next_why||null,prep_days:x.prep_days??30});
      continue;
    }
    const patch={};let touched=false;
    for(const f of ["clinic","reason","done","prescribed","note"])if(x.was&&f in x.was&&!same(e[f],x[f])){if(same(e[f],x.was[f]))patch[f]=x[f]||null;else touched=true}
    for(const f of ["vax_complex","vax_rabies","doctor"])if(x[f]&&!e[f])patch[f]=x[f];
    if(care()&&X().VISIT[x.kind]&&!e.kind)patch.kind=x.kind;
    if(touched)kept++;
    if(Object.keys(patch).length)VU.push([e.id,patch]);
  }
  const PR=(d.periods||[]).filter(x=>x.name&&PTYPES.includes(x.type||"food")).map(x=>({row:{pet_id:p.id,type:x.type||"food",name:x.name,brand:x.brand||null,bought_on:isDay(x.bought_on)?x.bought_on:null,reason:x.reason||null,start_on:isDay(x.start_on)?x.start_on:null,end_on:isDay(x.end_on)?x.end_on:null,
    check_on:isDay(x.check_on)&&x.check_on>=today()?x.check_on:null,note:x.note||null},block:x.block})).filter(x=>!have.p.has(key(x.row.type,x.row.name,x.row.start_on)));
  const N=(d.notes||[]).filter(x=>x.title).map(x=>({pet_id:p.id,title:x.title,body:x.body||null,pinned:!!x.pinned})).filter(x=>!have.n.has(key(x.title)));
  const bday=!p.birthday&&isDay(d.pet?.birthday)?d.pet.birthday:null;
  // профиль — только пустые поля
  const PF=Object.fromEntries(["sex","breed","color","chip","notes",...(care()?CARE:[])].filter(k=>!p[k]&&typeof d.pet?.[k]==="string"&&d.pet[k].trim()).map(k=>[k,d.pet[k].trim()])),pf=Object.keys(PF).length;
  // анализ без показателей («бланка нет») не добавляем, если за этот день уже есть любой
  const hasLab=x=>mine(S.labs).some(l=>l.kind===x.kind&&l.day===x.day&&(!(x.rows||[]).length||(l.rows||[]).length&&key(l.clinic)===key(x.clinic))),L=(d.labs||[]).filter(x=>["blood","urine"].includes(x.kind)&&isDay(x.day)&&!hasLab(x))
    .map(x=>({pet_id:p.id,kind:x.kind,day:x.day,clinic:x.clinic||null,note:x.note||null,doc_ids:[],rows:(x.rows||[]).filter(r=>r.n).map(r=>({g:String(r.g||""),n:String(r.n),u:String(r.u||""),lo:num(r.lo),hi:num(r.hi),v:typeof r.v==="number"?r.v:String(r.v??"")}))}));
  const haveD=new Set(mine(S.docs).map(x=>key(x.title))),DC=(d.docs||[]).filter(x=>x.title&&/^data:(image\/jpeg|application\/pdf);base64,/.test(x.file||"")&&!haveD.has(key(x.title)));
  const total=W.length+V.length+PR.length+N.length+L.length+DC.length+(bday?1:0)+pf;
  const left=kept?`, не тронуто (менялись у тебя): ${kept}`:"";
  if(!total&&!VU.length)return toast("Новых записей в файле нет — всё уже загружено"+left,6000);
  if(!confirm(`Загрузить для «${p.name}»: взвешиваний ${W.length}, приёмов ${V.length}, корм и средства ${PR.length}, заметок ${N.length}${L.length?", анализов "+L.length:""}${DC.length?", документов "+DC.length:""}${bday?", день рождения "+fmt(bday):""}${pf?", полей профиля "+pf:""}${VU.length?"; обновить приёмов "+VU.length:""}${left}?`))return;
  const put=(t,rows)=>rows.length?wr(sb.from(t).insert(rows)):null;
  await save((async()=>{
    const ids=new Map();
    for(const b of new Set(PR.filter(x=>x.row.type==="other"&&x.block).map(x=>x.block)))ids.set(b,await U().blockId(b));
    // ряды с одинаковым набором полей — иначе база ругается
    const rows=PR.map(x=>({...x.row,block_id:ids.get(x.block)||null}));
    await Promise.all([put("p_weights",W),put("p_visits",V),put("p_periods",rows),put("p_notes",N),put("p_labs",L),bday||pf?upd("p_pets",p.id,{...PF,...(bday?{birthday:bday}:{})}):null,...VU.map(([id,r])=>upd("p_visits",id,r))]);
    if(DC.length)await loadDocs(DC,d.docs);
    toast(`Загружено: ${total}, обновлено приёмов: ${VU.length}${left}`,6000);
  })());
}
// документы из файла — по одному, после приёмов и анализов: к ним и прикладываются. Прервалось — загруженные останутся, повтор продолжит
async function loadDocs(list,all){
  if(!await load())throw new Error("нет связи — документы не загружены, загрузи файл ещё раз");
  let n=0;
  for(const x of list){
    toast(`Документы: ${++n} из ${list.length}…`,120000);
    const bin=atob(x.file.slice(x.file.indexOf(",")+1)),a=new Uint8Array(bin.length);for(let i=0;i<a.length;i++)a[i]=bin.charCodeAt(i);
    const labs=mine(S.labs).filter(l=>(x.labs||[]).some(k=>k.kind===l.kind&&k.day===l.day));
    try{
      const id=await D().put(new Blob([a],{type:x.file.slice(5,x.file.indexOf(";"))}),{title:x.title,ord:all.indexOf(x),visit_ids:mine(S.visits).filter(v=>(x.visits||[]).includes(v.day)).map(v=>v.id)});
      for(const l of labs){l.doc_ids=[...(l.doc_ids||[]),id];await upd("p_labs",l.id,{doc_ids:l.doc_ids})}
    }catch(e){throw new Error(`${e.message||"сбой"}. Документов загружено ${n-1} из ${list.length} — загрузи тот же файл ещё раз`)}
  }
}
function exportFile(){
  const p=P();if(!p)return;
  const pick=(rows,f)=>mine(rows).map(x=>Object.fromEntries(f.map(k=>[k,x[k]])));
  const d={pet:{name:p.name,kind:p.kind,birthday:p.birthday,sex:p.sex,breed:p.breed,color:p.color,chip:p.chip,notes:p.notes,...Object.fromEntries(CARE.map(k=>[k,p[k]]))},
    weights:pick(S.weights,["day","kg","note"]),visits:pick(S.visits,["day","clinic","kind","doctor","reason","done","prescribed","next_on","next_why","prep_days","vax_complex","vax_rabies","note"]),
    periods:mine(S.periods).map(x=>({...Object.fromEntries(["type","name","brand","reason","start_on","end_on","check_on","bought_on","note"].map(k=>[k,x[k]])),block:U().blockOf(x)?.name||null})),notes:pick(S.notes,["title","body","pinned"]),
    meds:pick(S.meds,["name","unit","amount","times","every_days","start_on","end_on","stopped_on","given_before","reason","note"]),
    schemes:pick(S.schemes,["name","steps","repeat_months","remind_days","prep_days"]),
    labs:mine(S.labs).map(x=>({kind:x.kind,day:x.day,clinic:x.clinic,note:x.note,rows:x.rows})),
    docs:mine(S.docs).map(x=>({title:x.title,visits:S.visits.filter(v=>x.visit_ids.includes(v.id)).map(v=>v.day),labs:S.labs.filter(l=>l.doc_ids.includes(x.id)).map(l=>({kind:l.kind,day:l.day}))}))};
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([JSON.stringify(d,null,1)],{type:"application/json"}));
  a.download=`питомцы-${p.name}-${today()}.json`;
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}

/* ---------- окна ---------- */
function openModal(html,init){
  const root=$("#modalRoot"),had=!!root.firstChild;
  root.innerHTML=`<div class="ov"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  const ov=root.firstChild,m=ov.firstChild;
  // набрала что-то — щелчок мимо окна его не закрывает (терялся текст), Esc спрашивает
  m.addEventListener("input",()=>m.dataset.dirty="1");
  ov.addEventListener("click",e=>{if(e.target.closest("[data-close]")||(e.target===ov&&!m.dataset.dirty))cancelModal(m)});
  document.addEventListener("keydown",escClose);
  init&&init(m);fitModal(m);MO.opened(ov,m,had);return m;
}
/* Окно .fixed — высота по содержимому, замеренная при открытии (а не 760 px с пустым местом внизу).
   Дальше от нажатий не меняется: поле «по расписанию» держит место через visibility, лишнее прокручивается внутри. */
function fitModal(m){
  if(!m.classList.contains("fixed"))return;
  m.style.height="auto";
  m.style.height=Math.min(m.scrollHeight+2,innerHeight-12)+"px";
}
let checkLock=0;
function escClose(e){
  if(e.key!=="Escape")return;
  const m=$("#modalRoot .modal");
  if(m&&m.dataset.dirty&&!confirm("Закрыть без сохранения?"))return;
  cancelModal(m);
}
// закрыли, не сохраняя: окно может вернуть туда, откуда его открыли (m.onCancel)
function cancelModal(m){closeModal();if(m&&m.onCancel)m.onCancel()}
// окно закрылось от первого нажатия — второе из быстрой пары не должно попасть в строку под ним (открывало чужой приём)
let closedAt=0;
document.addEventListener("click",e=>{if(e.detail>1&&Date.now()-closedAt<600){e.stopPropagation();e.preventDefault()}},true);
function closeModal(){if($("#modalRoot").firstChild)closedAt=Date.now();MO.closed($("#modalRoot").firstChild);$("#modalRoot").innerHTML="";document.removeEventListener("keydown",escClose)}
// второе нажатие — не раньше 0,8 с: двойной щелчок по «Удалить» удалял сразу
function armDelete(btn,text,fn){btn.onclick=()=>{if(btn.dataset.armed){if(Date.now()-btn.dataset.armed>800)fn();return}btn.dataset.armed=Date.now();btn.textContent=text;btn.classList.add("armed")}}
let tt=null;
function toast(msg,ms){let el=$(".toast");const isNew=!el;if(!el){el=document.createElement("div");el.className="toast";el.setAttribute("role","status");document.body.appendChild(el)}el.textContent=msg;clearTimeout(tt);MO.toastIn(el,isNew);tt=setTimeout(()=>MO.toastOut(el),ms||(/^Не удалось/.test(msg)?7000:2600))}

/* ---------- щелчки ---------- */
const byId=(list,id)=>list.find(x=>x.id===id);
document.addEventListener("click",e=>{
  const b=e.target.closest("button,[data-task],[data-step],[data-visit],[data-lab]");if(!b)return;
  const d=b.dataset;
  if(d.act==="retry"){if(!b.disabled){b.disabled=true;b.textContent="Пробую…";setTimeout(load,600)}return}
  if(!S)return;
  if(d.tab){X().close(true);tab=d.tab;ls.set("tab",tab);render();scrollTo(0,0);return}
  if(d.pet){petId=d.pet;ls.set("pet",petId);render();return}
  if(d.wrange){wRange=d.wrange;ls.set("wrange",wRange);render();return}
  if(d.htab){hTab=d.htab;ls.set("htab",hTab);render();return}
  if(b.id==="help")return openHelp();
  if(b.id==="gear")return openGear();
  // ✓ / снять: после отметки строка уезжает, и второй быстрый щелчок попадал в соседнюю задачу — 0,8 с ✓ не нажимается
  if(d.done||d.undo){if(Date.now()<checkLock)return;checkLock=Date.now()+800}
  if(d.done){const t=byId(S.tasks,d.done);if(t)complete(t);return}
  if(d.undo){const t=byId(S.tasks,d.undo);if(t)undo(t);return}
  if(d.task){const t=byId(S.tasks,d.task);if(t)taskModal(t);return}
  if(d.book){const t=byId(S.tasks,d.book),o=t&&owners().get(t.id);if(o)bookModal(o);return}
  if(d.step)return stepClick(d.step);
  if(d.scheme)return schemeModal(byId(S.schemes,d.scheme));
  if(d.runnew){const sc=byId(S.schemes,d.runnew);return dateAsk("Начать: "+esc(sc.name),today(),day=>save(ins("p_runs",{pet_id:P().id,scheme_id:sc.id,name:sc.name,start_on:day}),"Круг начат — шаги в «Задачах»"),"Дата первого шага")}
  if(d.runmove){const r=byId(S.runs,d.runmove);return dateAsk("Начало круга",r.start_on,day=>save(upd("p_runs",r.id,{start_on:day}),"Сроки пересчитаны"),"Дата первого шага")}
  if(d.rundel){const r=byId(S.runs,d.rundel);if(confirm("Убрать этот круг? Несделанные задачи удалятся."))save(rm("p_runs",r.id),"Убрано");return}
  if(d.med)return medModal(byId(S.meds,d.med));
  if(d.medstop){const x=byId(S.meds,d.medstop);if(confirm("Закончить курс «"+x.name+"» сегодня?"))save(upd("p_meds",x.id,{stopped_on:today()<x.start_on?x.start_on:today()}),"Курс закончен");return}
  if(d.doc){const ids=d.doc.split(","),v=byId(S.visits,ids[0]);if(v)D().view(D().ofVisits(ids),0,{visit:v,ids});return}
  if(d.docadd){const v=byId(S.visits,d.docadd);if(v)D().add({visit:v});return}
  if(d.lostdocs)return D().view(D().orphans(),0,{});
  if(d.labdoc){const x=byId(S.labs,d.labdoc);if(x)D().view(D().ofLab(x),0,{lab:x});return}
  if(d.lab){const x=byId(S.labs,d.lab);if(x)LB().modal(x);return}
  if(d.newlab)return LB().modal(null,d.newlab);
  if(d.only){LB().setOnly(d.only);render();return}
  if(d.go){hTab="vet";ls.set("htab",hTab);H().clear();render();const r=main.querySelector(`[data-visit="${d.go}"]`);if(r){r.scrollIntoView({block:"center"});r.focus({preventScroll:true});r.classList.add("hit")}return}
  if(d.visit)return visitModal(byId(S.visits,d.visit));
  if(d.weight)return weightModal(byId(S.weights,d.weight));
  if(d.period){const x=byId(S.periods,d.period);return U().periodModal(x,x.type)}
  if(d.newperiod)return U().periodModal(null,d.newperiod,d.blk);
  if(d.block)return U().blockModal(byId(S.blocks,d.block));
  if(d.note)return noteModal(byId(S.notes,d.note));
  if(d.newpet){const k=d.newpet,name=prompt("Как зовут?",user.user_metadata?.pets?.[k]||"");if(name&&name.trim())createPet(k,name.trim());return}
  switch(d.act){
    case"newtask":return taskModal(null);
    case"newscheme":return schemeModal(null);
    case"newvaxscheme":return schemeModal(null,true);
    case"newvax":return vaxModal();
    case"newblock":return U().blockModal(null);
    case"newmed":return medModal(null);
    case"newvisit":return visitModal(null);
    case"newweight":return weightModal(null);
    case"newnote":return noteModal(null);
    case"editpet":return petModal(P());
  }
});
// строки-кнопки (внутри них свои кнопки) — и с клавиатуры
document.addEventListener("keydown",e=>{if((e.key==="Enter"||e.key===" ")&&e.target.matches('[role="button"][tabindex]')){e.preventDefault();e.target.click()}});
// у кнопок-значков при наведении — подсказка с названием
document.addEventListener("mouseover",e=>{const b=e.target.closest("[aria-label]");if(b&&!b.title)b.title=b.getAttribute("aria-label")});

if(OFF.savedUser())setUser(OFF.savedUser());   // не ждать, пока supabase полминуты пробует обновить вход без связи
navigator.storage?.persist?.().catch(()=>{});   // просьба браузеру не чистить данные приложения
if("serviceWorker" in navigator&&(location.protocol==="https:"||location.hostname==="127.0.0.1"))navigator.serviceWorker.register("sw.js").catch(e=>console.error(e));
// Закрыли раньше, чем всё ушло: браузер разбудит sw.js, когда есть связь, и придёт уведомление (sw.js, tellUnsent).
// Не умеет браузер (не Chrome) — остаётся пометка «Нет связи · отправлю позже».
function askSync(){navigator.serviceWorker?.ready.then(r=>r.sync?.register("unsent")).catch(()=>{})}
addEventListener("offline",askSync);
// связь есть, а пометка всё равно висит — база отказала в записи: открыть приложение не поможет, не напоминать
document.addEventListener("visibilitychange",async()=>{if(document.hidden&&(OFF.off||(await OFF.count().catch(()=>0)&&!document.getElementById("net-chip"))))askSync()});
// после загрузки: нет связи — попросить; всё ушло — напоминание убрать
async function unsentMark(){
  if(OFF.off)return askSync();
  if(await OFF.count().catch(()=>1))return;
  navigator.serviceWorker?.ready.then(r=>r.getNotifications({tag:"unsent"})).then(l=>l.forEach(n=>n.close())).catch(()=>{});
}
// для автотестов заглушки (test-mock.html?test): расчёты лекарств, дат и веса
if(window.DB)window.PETS_T={S:()=>S,load,sb,course,medDays,addDays,addMonths,daysBetween,plural,n2,num,wFlags,H:H(),LB:LB(),D:D(),X:X(),importData};
})();

// Версия на экране и сверка с сайтом (ревизия 22.11.2026). Номер — в version.js: каждая выкладка ставит новый
// (крючок перед коммитом не пустит изменение docs/ без него). На сайте новее — полоска «Есть новая версия».
const verText=()=>"Версия "+(window.APP_VERSION||"?");
async function checkVersion(){
  if(!window.APP_VERSION||document.getElementById("updBar"))return;
  try{
    const m=(await (await fetch("version.js",{cache:"no-cache"})).text()).match(/APP_VERSION\s*=\s*"([^"]+)"/);
    if(!m||m[1]===window.APP_VERSION)return;
    const b=document.createElement("div");b.id="updBar";b.className="upd-bar";
    b.innerHTML='Есть новая версия <button type="button">Обновить</button>';
    b.querySelector("button").onclick=()=>location.reload();
    document.body.appendChild(b);
  }catch(e){}
}
checkVersion();
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")checkVersion()});
