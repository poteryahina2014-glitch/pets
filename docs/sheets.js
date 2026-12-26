/* Три экрана поверх вкладок: «Срочно» (sos), «Сводка для врача» (sum), «Потерялся» (lost). Всё собирается из записей, своих таблиц нет
   (поля профиля и вид приёма — 009_care.sql). Подключается до app.js; app.js вызывает makeSheets(c). */
window.makeSheets=function(c){
"use strict";
const {esc,fmt,today,addDays,daysBetween,plural,n2,mine,P,toast,save,upd,render,wOf}=c;
const VISIT={visit:"Приём",labs:"Анализы",uzi:"УЗИ",vax:"Прививка",narrow:"Узкий врач"};
const TITLE={sos:"🚨 Срочно",sum:"📋 Сводка для врача",lost:"🔎 Потерялся"};
const touch=()=>matchMedia("(pointer:coarse)").matches;
const cap=s=>s?s[0].toUpperCase()+s.slice(1):"";
const byNew=(a,b)=>b.day.localeCompare(a.day)||String(b.created_at).localeCompare(String(a.created_at));
const my=d=>d.slice(5,7)+"."+d.slice(0,4);

/* ---------- расчёт ---------- */
// лечащий врач — только из вида «Приём»: УЗИ, анализы, прививки и узкие врачи не считаются (решение Юли 23.12.2026)
const doctor=(visits,now)=>visits.filter(v=>v.kind==="visit"&&v.doctor&&v.day<=now).sort(byNew)[0]||null;
// клиника без приписки «, д-р Петренко»: врач — в своём поле, а в новый приём чужой врач попадать не должен
const NOTE=/(?:\s*[,;·(–—-]\s*(?:д-р|др\.|доктор|врач|лікар)|\s+д-р)(?=[\s.:])[^,;)]*\)?/gi;
const clinicOnly=s=>{const t=String(s||"").trim();return t.replace(NOTE,"").trim()||t};
// та же ли клиника: «Ветклиника «Айболит», д-р П.» = «Айболит»; не записана или только «ветклиника» — спорить не с чем, та же
const words=s=>clinicOnly(s).toLowerCase().replace(/ё/g,"е").split(/[^\p{L}\p{N}]+/u).filter(w=>w&&!/^(вет)?(клиника|клініка)$|^ветеринарн/.test(w));
function sameClinic(a,b){const x=words(a),y=words(b);return !x.length||!y.length||x.join("")===y.join("")||x.every(w=>y.includes(w))||y.every(w=>x.includes(w))}
// «Срочно»: телефоны — клиники из профиля, поэтому лечащий — врач последнего «Приёма» в ней; был приём новее в другой — он отдельно, с её названием
function vets(visits,now,clinic){
  const last=doctor(visits,now),dr=last&&sameClinic(last.clinic,clinic)?last:doctor(visits.filter(v=>sameClinic(v.clinic,clinic)),now);
  return{dr,other:last!==dr?last:null};
}
// телефоны из любого текста: 9 цифр и больше подряд, со скобками, пробелами и дефисами
const PHONE=/\+?\(?\d(?:[ ()\-]*\d){8,12}/g;
const phones=s=>String(s||"").match(PHONE)||[];
const tel=s=>{const d=s.replace(/\D/g,"");return "tel:"+(s.trim()[0]==="+"?"+"+d:d.length===10&&d[0]==="0"?"+38"+d:d)};
const link=(s,cls)=>touch()?`<a class="tl ${cls||""}" href="${tel(s)}">${esc(s)}</a>`:`<span class="tl ${cls||""}">${esc(s)}</span>`;
function withPhones(s){let h="",i=0;for(const m of String(s||"").matchAll(PHONE)){h+=esc(s.slice(i,m.index))+link(m[0]);i=m.index+m[0].length}return h+esc(String(s||"").slice(i))}
// номера с подписями: «ночью (000) 111-22-33» → номер и «ночью»
const phoneList=s=>String(s||"").split(/[\n,;]+/).flatMap(x=>{const p=phones(x),t=x.replace(PHONE," ").replace(/\s+/g," ").replace(/^[\s:–—-]+|[\s:–—-]+$/g,"");return p.map(n=>({n,t}))});
// «иммунодефицит, лейкоз (из карточки)» → болезни по одной и пояснение отдельно
function listOf(s){
  const m=/^([\s\S]*?)\s*(?:\(([^()]*)\))?\s*$/.exec(String(s||""));
  return{items:m[1].split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),note:m[2]||""};
}
const pills=(n,u)=>u==="табл."?(n===1?"1 таблетка":Number.isInteger(n)?plural(n,"таблетка","таблетки","таблеток"):n2(n)+" таблетки"):n2(n)+" "+u;
const end=x=>x.stopped_on||x.end_on;
const dose=x=>`${pills(+x.amount,x.unit||"")} ${plural((x.times||[]).length||1,"раз","раза","раз")} ${(x.every_days||1)===1?"в день":"в "+plural(x.every_days,"день","дня","дней")}`;
// идёт сейчас: курс уже начался и не закончен; корм — без «по» или «по» впереди
function takes(meds,periods,now){
  return[...meds.filter(x=>x.start_on<=now&&(!end(x)||end(x)>=now)).sort((a,b)=>a.start_on.localeCompare(b.start_on)).map(x=>({n:x.name,d:dose(x),why:x.reason||"",a:x.start_on,b:end(x)})),
    ...periods.filter(x=>x.type==="food"&&(!x.start_on||x.start_on<=now)&&(!x.end_on||x.end_on>=now)).map(x=>({food:true,n:x.name,d:x.reason||"корм",a:x.start_on,b:x.end_on}))];
}
const when=x=>x.a&&x.b?fmt(x.a)+"–"+fmt(x.b):x.a?"с "+fmt(x.a):x.b?"до "+fmt(x.b):"";
// вес за год: не больше n точек, первая и последняя — всегда
function weights(list,now,n=4){
  const l=list.filter(w=>w.day<=now),y=l.filter(w=>w.day>=addDays(now,-365)),s=y.length?y:l.slice(-1);
  if(s.length<=n)return s;
  // самый малый и самый большой — обязательно: иначе скачок не виден
  const kg=s.map(w=>+w.kg),at=new Set([0,s.length-1,kg.indexOf(Math.min(...kg)),kg.indexOf(Math.max(...kg))]);
  for(let i=1;i<n-1&&at.size<n;i++)at.add(Math.round(i*(s.length-1)/(n-1)));
  return[...at].sort((a,b)=>a-b).map(i=>s[i]);
}
// последние бланки крови и мочи (моча — если сдана рядом, в пределах месяца): что вне нормы своего бланка
function badLabs(labs,now){
  const last=k=>labs.filter(l=>l.kind===k&&(l.rows||[]).length&&l.day<=now).sort(byNew)[0],bl=last("blood"),ur=last("urine");
  const l=[bl,ur].filter(Boolean).sort((a,b)=>b.day.localeCompare(a.day)),use=l.filter(x=>daysBetween(x.day,l[0].day)<=31);
  return{day:l.length?l[0].day:null,days:[...new Set(use.map(x=>x.day))],
    rows:use.sort((a,b)=>a===bl?-1:b===bl?1:0).flatMap(x=>x.rows.filter(c.LB().isOut).map(r=>({n:r.n+(x.kind==="urine"&&!/моч/i.test(r.n)?" в моче":""),v:c.LB().ru(r.v),norm:c.LB().norm(r)})))};
}
// креатинин по всем бланкам крови — только в одной единице измерения, иначе числа не сравнить
function creat(labs){
  const l=labs.filter(x=>x.kind==="blood").sort((a,b)=>-byNew(a,b)).flatMap(x=>(x.rows||[]).filter(r=>/^креатинин/i.test(r.n)&&typeof r.v==="number").map(r=>({day:x.day,v:r.v,u:r.u||""})));
  return l.filter(x=>x.u===l[l.length-1].u);
}
// чем болел: лечения и кастрация из «Истории»; служебные слова («назначение», «анализы») — не болезнь
const DULL=/^(анализ|узкий врач$|назначен|рекоменд|при[её]м|осмотр|контроль|узи|групп)|повторн|по анализ/i;
function ills(visits,now){
  return c.H().events(visits,now).filter(e=>e.k==="tr"||e.k==="pl"&&/кастрац|стерилиз/i.test(e.t)).reverse().map(e=>{
    const real=[...new Set(e.v.filter(v=>!["labs","uzi","vax"].includes(v.kind)).map(v=>v.reason||"").filter(s=>s&&!DULL.test(s)))];
    return{t:real.join("; ")||"анализы и лечение",w:my(e.a)===my(e.b)?my(e.a):my(e.a)+"–"+my(e.b)};
  });
}
function ageOf(p){const[y,...m]=(p.birthday?c.age(p.birthday):"").split(/ (?=\d)/);return{y:y||"",m:m.join(" ")}}

/* ---------- «Срочно» ---------- */
const box=(t,h,cls)=>`<section class="bx ${cls||""}"><h3>${t}</h3>${h}</section>`;
function sos(){
  const p=P(),t0=today(),S=c.S(),{dr,other}=vets(mine(S.visits),t0,p.clinic),ph=phoneList(p.clinic_phone),ch=listOf(p.chronic),al=listOf(p.allergy),tk=takes(mine(S.meds),mine(S.periods),t0),w=wOf().filter(x=>x.day<=t0).pop(),a=ageOf(p);
  const list=x=>`<b class="bg">${x.items.map(i=>esc(cap(i))).join("<br>")}</b>${x.note?`<div class="meta">${esc(x.note)}</div>`:""}`;
  const call=p.clinic||ph.length?`<section class="call"><div class="cn">📞 ${esc(p.clinic||"Клиника")}</div>${ph.map(x=>(x.t?`<span class="nt">${esc(x.t)}</span>`:"")+link(x.n,"num")).join("")}${p.clinic_info?`<small>${withPhones(p.clinic_info)}</small>`:""}</section>`
    :`<button class="call" data-act="editpet"><span class="cn">📞 Записать клинику</span></button>`;
  const small=[w&&box("Вес",`<b class="bg">${n2(+w.kg)} кг</b><div class="meta">${fmt(w.day)}</div>`),a.y&&box("Возраст",`<b class="bg">${a.y}</b><div class="meta">${a.m}</div>`),p.blood&&box("Кровь",`<b class="bg">${esc(p.blood)}</b><div class="meta">группа</div>`)].filter(Boolean);
  return `<div class="g3s"><div class="st">${call}${dr?box("Лечащий врач",`<b class="bg">${esc(dr.doctor)}</b><div class="meta">последний приём ${fmt(dr.day)}${dr.clinic?", "+esc(dr.clinic):""}</div>`,"dr"):""}${other?box("Последний приём — в другой клинике",`<b class="bg">${esc(other.doctor)}</b><div class="meta">${esc(other.clinic)}, ${fmt(other.day)}</div>`,"dr oth"):""}</div>
    <div class="st mid">${ch.items.length?box("Хронические болезни",list(ch),"red"):""}${al.items.length?box("Аллергия",`<b>${esc(al.items.join(", "))}</b>${al.note?`<div class="meta">${esc(al.note)}</div>`:""}`):""}</div>
    <div class="st">${tk.length?box("Сейчас принимает",tk.map(x=>`<div class="tk"><b>${esc(x.n)}</b><div class="meta">${esc([x.d,when(x)].filter(Boolean).join(", "))}</div></div>`).join("")):""}${small.length?`<div class="sm3">${small.join("")}</div>`:""}</div></div>`;
}

/* ---------- «Сводка для врача» ---------- */
function paper(){
  const p=P(),t0=today(),S=c.S(),vs=mine(S.visits),ch=listOf(p.chronic),al=listOf(p.allergy),tk=takes(mine(S.meds),mine(S.periods),t0),ws=weights(wOf(),t0),lb=badLabs(mine(S.labs),t0),cr=creat(mine(S.labs).filter(l=>l.day<=t0)),il=ills(vs,t0);
  const us=vs.filter(v=>v.kind==="uzi"&&(v.done||v.reason)&&v.day<=t0).sort(byNew)[0],vx=c.H().vaxDays(vs).filter(x=>x.day<=t0),last=vx[0],rest=[["a","комплексная"],["b","от бешенства"]].filter(([k])=>last&&!last[k].length).map(([k])=>vx.find(x=>x[k].length)).filter(Boolean);
  const h=(t,x)=>x?`<h4>${t}</h4><div>${x}</div>`:"";
  const line=x=>{const n=listOf(x);return n.items.length?`<b>${esc(cap(n.items.join(", ")))}</b>${n.note?` (${esc(n.note)})`:""}`:""};
  const year=(d,i,l)=>i===l.length-1||!i||l[i-1].day.slice(0,4)!==d.slice(0,4)?fmt(d):fmt(d).slice(0,5);
  const vaxText=x=>`${fmt(x.day)} — ${esc([...new Set([...x.a,...x.b])].join(", ")||"вакцина не записана")}`;
  const left=h("Хронические болезни",line(p.chronic))+h("Аллергия",line(p.allergy))
    +h("Сейчас принимает",tk.map(x=>esc(x.food?`Корм ${x.n}${x.d&&x.d!=="корм"?` (${x.d})`:""}${when(x)?" "+when(x):""}`:[x.n,x.d,when(x),x.why].filter(Boolean).join(", "))).join("<br>"))
    +h("Вес",ws.map((w,i)=>{const s=`${n2(+w.kg)}${!i||i===ws.length-1?" кг":""} (${year(w.day,i,ws)})`;return i===ws.length-1?`<b>${s}</b>`:s}).join(" → "))
    +h("Прививки",last?[last,...new Set(rest)].map(vaxText).join("<br>"):"")
    +h("Чем болел",il.map(x=>`${x.w} — ${esc(x.t)}`).join("<br>"));
  const right=(lb.day?`<h4>Анализы ${lb.days.map(fmt).join(" и ")}, вне нормы</h4>${lb.rows.length?`<table>${lb.rows.map(r=>`<tr><td>${esc(r.n)}</td><td class="r">${esc(r.v)}</td><td>${esc(r.norm)}</td></tr>`).join("")}</table>`:"<div>нет</div>"}`:"")
    +h("Креатинин по датам",cr.length>1?cr.map((x,i)=>{const s=`${n2(x.v)} (${my(x.day)})`;return i===cr.length-1?`<b>${s}</b>`:s}).join(" → "):"")
    +(us?h("УЗИ "+fmt(us.day),esc(us.done||us.reason)):"");
  const head=[p.sex||c.KINDS[p.kind].name.toLowerCase(),p.breed,p.color,p.birthday&&fmt(p.birthday)+", "+c.age(p.birthday),p.blood&&"группа крови "+p.blood,p.chip&&!/^нет$/i.test(p.chip)&&"чип "+p.chip].filter(Boolean).map(esc).join(" · ");
  return `<div class="ph1"><b>${esc(p.name)}</b><span>${fmt(t0)}</span></div><div class="ph2">${head}</div><div class="pg"><div>${left}</div><div>${right}</div></div>`;
}
// лист А4 для печати и файла: всегда две колонки, шрифт устройства; не помещается — уменьшается целиком
const A4={w:794,h:1123,pad:38};
function sheet(){
  const el=document.createElement("div");el.className="paper a4";el.innerHTML=paper();
  document.body.append(el);
  const k=Math.min(1,(A4.h-A4.pad*2)/el.offsetHeight);
  return{el,k,h:el.offsetHeight};
}
function print(){
  const s=sheet();s.el.classList.add("pr");s.el.style.zoom=s.k;
  const done=()=>{s.el.remove();document.body.classList.remove("printing");removeEventListener("afterprint",done)};
  document.body.classList.add("printing");addEventListener("afterprint",done);window.print();
}
const loadImg=u=>new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=()=>no(new Error("картинка не открылась"));i.src=u});
const toBlob=(cv,type,q)=>new Promise((ok,no)=>cv.toBlob(b=>b?ok(b):no(new Error("картинка не получилась")),type,q));
// лист → картинка: разметка с теми же стилями .paper рисуется браузером через SVG
async function sheetCanvas(){
  const s=sheet();
  try{
    const css=[...document.styleSheets].flatMap(x=>{try{return[...x.cssRules]}catch(e){return[]}}).filter(r=>r.selectorText&&r.selectorText.includes(".paper")).map(r=>r.cssText).join("\n");
    s.el.style.cssText="position:static;left:0;box-sizing:border-box";
    const x=new XMLSerializer().serializeToString(s.el),z=2.5,cv=document.createElement("canvas");
    const im=await loadImg("data:image/svg+xml;charset=utf-8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${(A4.w-A4.pad*2)*z}" height="${(s.h+4)*z}" viewBox="0 0 ${A4.w-A4.pad*2} ${s.h+4}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>*{box-sizing:border-box}${css.replace(/&/g,"&amp;").replace(/</g,"&lt;")}</style>${x}</div></foreignObject></svg>`));
    cv.width=A4.w*z;cv.height=A4.h*z;
    const g=cv.getContext("2d");g.fillStyle="#fff";g.fillRect(0,0,cv.width,cv.height);
    g.drawImage(im,A4.pad*z,A4.pad*z,(A4.w-A4.pad*2)*z*s.k,(s.h+4)*z*s.k);
    return cv;
  }finally{s.el.remove()}
}
// PDF из одной страницы А4 с картинкой: открывается и печатается везде
async function pdf(cv){
  const jpg=new Uint8Array(await (await toBlob(cv,"image/jpeg",.92)).arrayBuffer()),enc=new TextEncoder(),parts=[],at=[];let n=0;
  const add=x=>{const b=typeof x==="string"?enc.encode(x):x;parts.push(b);n+=b.length};
  const obj=x=>{at.push(n);add(at.length+" 0 obj\n");[].concat(x).forEach(add);add("\nendobj\n")};
  const draw="q 595.28 0 0 841.89 0 0 cm /I Do Q";
  add("%PDF-1.4\n");
  obj("<< /Type /Catalog /Pages 2 0 R >>");obj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R >>");
  obj([`<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`,jpg,"\nendstream"]);
  obj(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  const x=n;
  add(`xref\n0 ${at.length+1}\n0000000000 65535 f \n${at.map(o=>String(o).padStart(10,"0")+" 00000 n \n").join("")}trailer\n<< /Size ${at.length+1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`);
  return new Blob(parts,{type:"application/pdf"});
}
const sumFile=async()=>new File([await pdf(await sheetCanvas())],`${P().name} — сводка для врача ${fmt(today())}.pdf`,{type:"application/pdf"});

/* ---------- «Потерялся» ---------- */
// где и когда — на этом устройстве, на две недели: к следующему разу старое не всплывёт
let lost=null;
function lostData(){
  const p=P();
  if(lost&&lost.id===p.id)return lost;
  const was=c.ls.get("lost",null),old=was&&was.id===p.id&&was.day>=addDays(today(),-14)?was:{};
  return lost={id:p.id,name:p.name,look:p.look||cap(p.color||""),marks:p.marks||"",where:old.where||"",when:old.when||"",foot:old.foot||"Видели его? Ответьте на это сообщение"};
}
const her=p=>/кошк|самк|девоч/i.test(p.sex||"");
const about=(p,now)=>{const w=wOf().filter(x=>x.day<=now).pop();return[w&&"около "+n2(Math.round(w.kg*10)/10)+" кг",ageOf(p).y].filter(Boolean).join(", ")};
const lines=()=>{const d=lostData(),p=P();return{head:(her(p)?"ПОТЕРЯЛАСЬ ":"ПОТЕРЯЛСЯ ")+(p.kind==="bird"?"ПОПУГАЙ":her(p)?"КОШКА":"КОТ"),name:d.name,look:[d.look,about(p,today())].filter(Boolean).join(", "),marks:d.marks,at:[d.where,d.when].filter(Boolean).join(", "),foot:d.foot}};
async function draw(cv){
  const L=lines(),my=cv.n=(cv.n||0)+1,src=c.photo(),im=src?await loadImg(src).catch(()=>null):null;
  if(my!==cv.n)return;   // пока фото открывалось, начали рисовать заново
  const W=1080,H=1350,B=14,g=cv.getContext("2d"),F='"Segoe UI",Roboto,system-ui,sans-serif';
  const wrap=(t,font)=>{g.font=font;const out=[];for(const par of String(t).split("\n")){let s="";
    for(let w of par.split(/\s+/).filter(Boolean)){while(g.measureText(w).width>W-110){let i=w.length;while(i>1&&g.measureText(w.slice(0,i)).width>W-110)i--;if(s){out.push(s);s=""}out.push(w.slice(0,i));w=w.slice(i)}
      const q=s?s+" "+w:w;if(g.measureText(q).width>W-110&&s){out.push(s);s=w}else s=q}
    if(s)out.push(s)}return out};
  // длинный текст — мельче, чтобы фото осталось большим
  let rows,sum;
  for(let k=1;;k-=.06){
    const f=(px,b)=>({font:`${b?700:400} ${Math.round(px*k)}px ${F}`,h:px*k*1.28});
    rows=[[L.name,f(82,1),16],[L.look,f(45),6],[L.marks,f(45),6],[L.at&&"Где и когда: "+L.at,f(45),6],[L.foot,f(47,1),22]].filter(r=>r[0]).flatMap(([t,s,gap])=>wrap(t,s.font).map((x,i)=>({t:x,...s,gap:i?0:gap})));
    sum=rows.reduce((a,r)=>a+r.h+r.gap,0);if(sum<=620||k<.5)break;
  }
  cv.width=W;cv.height=H;
  g.fillStyle="#fff";g.fillRect(0,0,W,H);g.fillStyle="#d0302a";g.fillRect(0,0,W,140);
  g.fillStyle="#fff";g.textAlign="center";g.textBaseline="middle";g.font=`800 78px ${F}`;g.fillText(L.head,W/2,74,W-60);
  const top=140,h=Math.max(300,H-B-24-sum-top);
  g.save();g.beginPath();g.rect(0,top,W,h);g.clip();g.fillStyle="#e5ebe8";g.fillRect(0,top,W,h);
  if(im){
    const put=k=>g.drawImage(im,W/2-im.width*k/2,top+h/2-im.height*k/2,im.width*k,im.height*k);
    // фото целиком, по бокам — оно же размытое: голову и хвост не отрезает
    g.filter="blur(30px)";put(Math.max(W/im.width,h/im.height)*1.1);g.filter="none";put(Math.min(W/im.width,h/im.height));
  }else{g.fillStyle="#000";g.font=`${Math.min(360,h*.6)}px ${F}`;if(P().kind!=="bird")g.filter="grayscale(1) brightness(.35)";g.fillText(P().kind==="bird"?"🦜":"🐈‍⬛",W/2,top+h/2+16);g.filter="none"}
  g.restore();
  g.fillStyle="#1c2a25";g.textBaseline="alphabetic";let y=top+h;
  for(const r of rows){g.font=r.font;y+=r.gap+r.h;g.fillText(r.t,W/2,y-r.h*.24)}
  g.strokeStyle="#d0302a";g.lineWidth=B*2;g.strokeRect(0,0,W,H);
  cv.setAttribute("aria-label",[L.head,L.name,L.look,L.marks,L.at&&"Где и когда: "+L.at,L.foot].filter(Boolean).join(". "));
  cv.dataset.photo=im?"1":"0";
}
function lostHTML(){
  const d=lostData(),f=(k,t)=>`<div class="fld"><label for="l-${k}">${t}</label>${k==="marks"?`<textarea id="l-${k}" data-lost="${k}" rows="2">${esc(d[k])}</textarea>`:`<input id="l-${k}" data-lost="${k}" autocomplete="off" value="${esc(d[k])}">`}</div>`;
  return `<div class="lostg"><canvas id="lostcv" role="img" width="1080" height="1350"></canvas><div class="lostf"><div class="grid2">${f("name","Имя")}${f("look","Окрас и вид")}</div>${f("marks","Особые приметы")}<div class="grid2">${f("where","Где")}${f("when","Когда")}</div>${f("foot","Внизу картинки")}
    <button class="btn" id="lostph">🖼 Выбрать фото</button><input type="file" id="lostfile" accept="image/*" hidden></div></div>`;
}
// окрас и приметы — в профиль, остальное — на устройстве
function keepLost(){
  if(!lost)return;const p=c.S()&&c.S().pets.find(x=>x.id===lost.id);if(!p)return;
  c.ls.set("lost",{id:lost.id,day:today(),where:lost.where,when:lost.when,foot:lost.foot});
  const row={};
  if(lost.touched?.look&&(lost.look.trim()||null)!==(p.look||null))row.look=lost.look.trim()||null;
  if(lost.touched?.marks&&(lost.marks.trim()||null)!==(p.marks||null))row.marks=lost.marks.trim()||null;
  lost.touched=null;
  if(Object.keys(row).length)save(upd("p_pets",p.id,row));
}
const lostFile=async()=>{const cv=document.createElement("canvas");await draw(cv);return new File([await toBlob(cv,"image/jpeg",.92)],`${lostData().name} — потерялся.jpg`,{type:"image/jpeg"})};

/* ---------- сохранить, отправить, скопировать ---------- */
function download(f){const a=document.createElement("a");a.href=URL.createObjectURL(f);a.download=f.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),20000)}
async function share(f){
  if(!navigator.canShare||!navigator.canShare({files:[f]})){download(f);return toast("Сохранено файлом")}
  try{await navigator.share({files:[f]})}catch(e){if(e.name!=="AbortError"){download(f);toast("Сохранено файлом")}}
}
let busy=false;
async function work(fn){
  if(busy)return;busy=true;
  try{await fn()}catch(e){console.error(e);toast("Не удалось: "+(e.message||"попробуй ещё раз"))}finally{busy=false}
}
const ACT={
  print,
  sumsave:()=>work(async()=>{download(await sumFile());toast("Сохранено файлом")}),
  sumsend:()=>work(async()=>share(await sumFile())),
  lostsave:()=>work(async()=>{download(await lostFile());toast("Картинка сохранена")}),
  lostsend:()=>work(async()=>share(await lostFile())),
  // картинку отдаём обещанием: браузер разрешает копировать только сразу после нажатия
  lostcopy:()=>work(async()=>{
    await navigator.clipboard.write([new ClipboardItem({"image/png":(async()=>{const cv=document.createElement("canvas");await draw(cv);return toBlob(cv,"image/png")})()})]);
    toast("Картинка скопирована")}),
  lostedit:()=>{const f=document.querySelector(".lostf"),o=f.classList.toggle("on");document.querySelector("[data-sheet=lostedit]").textContent=o?"✓ Готово":"✎ Изменить";if(o)f.scrollIntoView({block:"start"});else scrollTo(0,0)},
};
// на компьютере — печать и копирование, на телефоне — отправить; лишнее прячет style.css (.pc, .mb)
const BTN={sos:"",sum:`<button class="btn pc" data-sheet="print">Напечатать</button><button class="btn mb" data-sheet="sumsend">Отправить</button><button class="btn pri" data-sheet="sumsave">Сохранить файлом</button>`,
  lost:`<button class="btn pc" data-sheet="lostcopy">Скопировать картинку</button><button class="btn pri pc" data-sheet="lostsave">Сохранить картинку</button><button class="btn mb" data-sheet="lostedit">✎ Изменить</button><button class="btn pri mb" data-sheet="lostsend">Отправить картинку</button>`};

/* ---------- открыть и закрыть: кнопка «назад» на телефоне закрывает экран, а не программу ---------- */
let on=null,step=false,from=0;
function clear(){if(on==="lost"){keepLost();lost=null}on=null;document.body.classList.remove("scr")}
function open(k){
  if(on===k)return;
  if(on)clear();else from=scrollY;
  on=k;document.body.classList.add("scr");
  if(!step){step=true;history.pushState({sheet:1},"")}
  render();scrollTo(0,0);
}
// quiet — экран закрывает переход на вкладку: она отрисуется сама
function close(quiet){
  if(!on)return;clear();
  if(step){step=false;history.back()}
  if(!quiet){render();scrollTo(0,from)}
}
addEventListener("popstate",()=>{if(step){step=false;if(on){clear();render();scrollTo(0,from)}}});
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&on&&!document.querySelector("#modalRoot .modal,.dv:not(.leaving)"))close()});
function show(main){
  // «Потерялся» перерисовываем только картинкой: набранное в полях и курсор остаются на месте
  if(on==="lost"&&lost&&lost.id===P().id&&main.querySelector("#lostcv"))return draw(main.querySelector("#lostcv"));
  if(on==="lost"&&lost&&lost.id!==P().id){keepLost();lost=null}
  main.innerHTML=`<div class="zag"><button class="icon" data-sheet="back" aria-label="Назад">‹</button><h1>${TITLE[on]}</h1>${BTN[on]?`<div class="xb">${BTN[on]}</div>`:""}</div>${on==="sos"?sos():on==="sum"?`<div class="paper">${paper()}</div>`:lostHTML()}`;
  if(on!=="lost")return;
  draw(main.querySelector("#lostcv"));
  const f=main.querySelector("#lostfile");
  main.querySelector("#lostph").onclick=()=>f.click();
  f.onchange=async()=>{const x=f.files[0];f.value="";if(x)c.setPhoto(P(),x)};
}
document.addEventListener("input",e=>{const k=e.target.dataset&&e.target.dataset.lost;if(!k||!lost)return;lost[k]=e.target.value;(lost.touched||(lost.touched={}))[k]=1;draw(document.querySelector("#lostcv"))});
document.addEventListener("change",e=>{if(e.target.dataset&&e.target.dataset.lost)keepLost()});
document.addEventListener("click",e=>{const b=e.target.closest("[data-sheet]");if(!b)return;const k=b.dataset.sheet;if(k==="back")close();else if(TITLE[k])open(k);else ACT[k]()});
return{VISIT,phoneList,on:()=>on,show,open,close,doctor,vets,clinicOnly,sameClinic,takes,phones,tel,listOf,dose,weights,badLabs,creat,ills,sumFile,lostFile,lines};
};
