/* «Здоровье»: дневник приёмов с поиском, прививки, лента «История». Всё считается из приёмов (p_visits), своих записей у ленты нет.
   Подключается до app.js; app.js вызывает makeHealth(c). */
window.makeHealth=function(c){
"use strict";
const {esc,fmt,today,addMonths,daysBetween,plural,dueBadge,mine}=c;
const byDay=(a,b)=>a.day.localeCompare(b.day)||String(a.created_at).localeCompare(String(b.created_at));
let q="";

/* ---------- расчёт ---------- */
// полные месяцы и дни между датами; late — больше 12 месяцев (ровно год — ещё нет)
function gap(a,b){
  const [y,m]=a.split("-").map(Number),[Y,M]=b.split("-").map(Number);
  let n=(Y-y)*12+M-m;if(addMonths(a,n)>b)n--;
  const k=daysBetween(addMonths(a,n),b);
  return{n,k,t:[n?n+" мес":"",k?k+" дн":""].filter(Boolean).join(" ")||"0 дн",late:n>12||n===12&&k>0};
}
const soft=s=>/рекоменд|назнач|подготов|узнать/i.test(s||"");
const isVax=x=>!!(x.vax_complex||x.vax_rabies)||/привив|вакцин/i.test(x.reason||"")&&!soft(x.reason);
// одна строка на дату: комплексную и от бешенства делают за один приём (решение Юли)
function vaxDays(visits){
  const days=new Map();
  for(const x of visits.filter(isVax).sort(byDay)){
    const d=days.get(x.day)||{day:x.day,ids:[],a:[],b:[],clinic:[]};days.set(x.day,d);
    d.ids.push(x.id);if(x.vax_complex)d.a.push(x.vax_complex);if(x.vax_rabies)d.b.push(x.vax_rabies);if(x.clinic&&!d.clinic.includes(x.clinic))d.clinic.push(x.clinic);
  }
  const l=[...days.values()];
  l.forEach((x,i)=>x.gap=i?gap(l[i-1].day,x.day):null);
  return l.reverse();
}
// лента: прививки, кастрация и одиночный анализ — плановое; остальные приёмы с перерывом до 40 дней — одно лечение;
// от 3 месяцев между событиями — «без приёмов» (не «здоров»: этого записи не говорят)
function events(visits,now){
  const ev=[],unknown=/не помним/i;let cur=null;
  for(const x of [...visits].filter(x=>x.day<=now).sort(byDay)){
    if(isVax(x)||/кастрац|стерилиз/i.test(x.reason||"")&&!soft(x.reason)){ev.push({k:"pl",a:x.day,b:x.day,t:x.reason||"Прививка",v:[x]});continue}
    if(cur&&daysBetween(cur.b,x.day)<=40){cur.b=x.day;cur.v.push(x)}else{cur={k:"tr",a:x.day,b:x.day,v:[x]};ev.push(cur)}
  }
  for(const e of ev)if(e.k==="tr"){
    const f=e.v[0].reason||"Приём";
    e.t=unknown.test(f)?"Анализы и назначения":f;
    e.s=[...new Set(e.v.slice(1).map(x=>x.reason||"").filter(s=>s&&!unknown.test(s)&&s!==f))].join(" · ");
    if(e.v.length===1&&/^анализ/i.test(f))e.k="pl";
  }
  ev.sort((a,b)=>a.a.localeCompare(b.a));
  const out=[];let end=null;
  const quiet=(to)=>{if(!end||end>=to)return;const g=gap(end,to);if(g.n>=3)out.push({k:"q",a:to,t:plural(g.n,"месяц","месяца","месяцев")+" без приёмов"})};
  for(const e of ev){quiet(e.a);out.push(e);if(!end||e.b>end)end=e.b}
  quiet(now);
  return out.reverse();
}
const flat=s=>String(s??"").toLowerCase().replace(/ё/g,"е");
const textOf=x=>[fmt(x.day),x.clinic,x.doctor,x.reason||"приём",x.done,x.vax_complex,x.vax_rabies,x.prescribed,x.next_on&&fmt(x.next_on),x.next_why,x.note].filter(Boolean);
// несколько слов — приём, где есть каждое, пусть и в разных полях («нобивак» в прививке, врач — в своей строке)
const words=s=>flat(s).trim().split(/\s+/).filter(Boolean);
const find=(visits,s)=>{const w=words(s);return w.length?visits.filter(x=>{const t=flat(textOf(x).join("\n"));return w.every(k=>t.includes(k))}):visits};
// подсветить найденное: ищем в исходном тексте, а экранируем куски — «&» и «<» не ломают
function hl(s){
  s=String(s??"");const ws=[flat(q).trim(),...words(q)].filter(Boolean).sort((a,b)=>b.length-a.length),low=flat(s);
  if(!ws.length||low.length!==s.length)return esc(s);
  let h="",i=0;
  for(;;){
    let j=-1,n=0;for(const w of ws){const k=low.indexOf(w,i);if(k>=0&&(j<0||k<j)){j=k;n=w.length}}
    if(j<0)return h+esc(s.slice(i));
    h+=esc(s.slice(i,j))+"<mark>"+esc(s.slice(j,j+n))+"</mark>";i=j+n;
  }
}
// по годам, новые сверху
function years(list,dayOf,row){
  let h="",y="";
  for(const x of list){const yy=dayOf(x).slice(0,4);if(yy!==y){h+=`${y?"</div></section>":""}<section class="sec"><h2>${yy}</h2><div class="list">`;y=yy}h+=row(x)}
  return h?h+"</div></section>":"";
}

/* ---------- ветклиника ---------- */
function rows(){
  const all=mine(c.S().visits),vs=find(all,q).sort((a,b)=>-byDay(a,b)),D=c.D();
  if(!vs.length)return{n:0,h:`<div class="empty">${all.length?"<b>Не нашлось</b>":"Дневник пуст"}</div>`};
  return{n:vs.length,h:years(vs,x=>x.day,x=>{
    const n=x.next_on?daysBetween(today(),x.next_on):null;
    return `<div class="vrow" data-visit="${x.id}" role="button" tabindex="0"><span><span class="d">${hl(fmt(x.day))}</span>${x.clinic?`<span class="meta">${hl(x.clinic)}</span>`:""}${x.doctor?`<span class="meta">${hl(x.doctor)}</span>`:""}</span><span class="nm">${hl(x.reason||"приём")}</span>
      <span class="vt">${x.done?`<span><i>Сделали</i>${hl(x.done)}</span>`:""}${x.vax_complex||x.vax_rabies?`<span><i>Прививка</i>${[x.vax_complex&&hl(x.vax_complex),x.vax_rabies&&"от бешенства: "+hl(x.vax_rabies)].filter(Boolean).join("; ")}</span>`:""}${x.prescribed?`<span><i>Назначили</i>${hl(x.prescribed)}</span>`:""}${x.next_on?`<span><i>Следующий</i>${hl(fmt(x.next_on))}${x.next_why?" — "+hl(x.next_why):""}${n>=0&&n<=14?" "+dueBadge(x.next_on,14):""}</span>`:""}${c.book(x)}${x.note?`<span class="meta">${hl(x.note)}</span>`:""}${c.ready()?`<span class="docs">${D.button([x.id])}</span>`:""}</span></div>`})};
}
const count=n=>q.trim()?"нашлось "+n:"";
function vet(){
  const r=rows(),lost=c.D().orphans().length;
  return `<div class="find"><button class="add" data-act="newvisit">＋ Приём</button><input id="q" type="search" autocomplete="off" aria-label="Поиск по приёмам" placeholder="🔍 Диагноз, лекарство, врач" value="${esc(q)}"><span class="n" id="qn" role="status">${count(r.n)}</span></div>
    <div id="rows">${r.h}</div>${lost?`<div class="btns"><button class="pp" data-lostdocs="1">📄 Документы без приёма: ${lost}</button></div>`:""}`;
}
document.addEventListener("input",e=>{
  if(e.target.id!=="q")return;
  q=e.target.value;const r=rows();   // меняются только строки: поле поиска остаётся на месте, курсор не прыгает
  document.querySelector("#rows").innerHTML=r.h;document.querySelector("#qn").textContent=count(r.n);
});

/* ---------- прививки ---------- */
function vax(){
  const vs=vaxDays(mine(c.S().visits)),last=vs.find(x=>x.day<=today()),D=c.D();
  let h=`<button class="add" data-act="newvax">＋ Прививка</button>`;
  if(!vs.length)return h+`<div class="empty">Прививок пока нет</div>`;
  if(last){const g=gap(last.day,today());h+=`<div class="vline ${g.late?"late":""}"><span>С последней прошло</span><b>${g.t}</b><span class="meta">12 месяцев — ${fmt(addMonths(last.day,12))}</span></div>`}
  return h+`<div class="list"><div class="vx h"><span>Дата</span><span>Прошло с прошлой</span><span>Комплексная</span><span>Бешенство</span><span>Клиника</span><span></span></div>${vs.map(x=>{
    const n=D.ofVisits(x.ids).length;
    return `<div class="vx ${x.gap&&x.gap.late?"w":""}" data-visit="${x.ids[0]}" role="button" tabindex="0"><b>${fmt(x.day)}</b><span class="gap"${x.gap?" data-g":""}>${x.gap?x.gap.t:"первая"}</span><span data-l="Комплексная">${esc(x.a.join("; ")||"—")}</span><span data-l="Бешенство">${esc(x.b.join("; ")||"—")}</span><span class="meta">${esc(x.clinic.join("; "))}</span>${!c.ready()?"<span></span>"
      :n?`<button class="pp" data-doc="${x.ids.join()}" aria-label="Документы: ${n}">📄</button>`:`<button class="pp no" data-docadd="${x.ids[0]}" aria-label="Добавить документ" title="Добавить документ">＋</button>`}</div>`}).join("")}</div>`;
}

/* ---------- история ---------- */
function hist(){
  const ev=events(mine(c.S().visits),today());
  if(!ev.some(e=>e.k!=="q"))return `<div class="empty">Приёмов пока нет</div>`;
  return years(ev,e=>e.a,e=>e.k==="q"?`<div class="ev q"><span class="ic">✓</span><span>${e.t}</span></div>`
    :`<button class="ev ${e.k}" data-go="${e.v[0].id}"><span class="ic">${/кастрац|стерилиз/i.test(e.t)?"✂️":e.k==="tr"?"🩺":isVax(e.v[0])?"💉":"🧪"}</span><span class="tx"><span class="nm">${esc(e.t)}</span><span class="meta">${fmt(e.a)}${e.b!==e.a?" — "+fmt(e.b):""}${e.v.length>1?" · записей: "+e.v.length:""}</span>${e.s?`<span class="meta">${esc(e.s)}</span>`:""}</span></button>`);
}
return{vet,vax,hist,gap,vaxDays,events,find,clear:()=>{q=""}};
};
