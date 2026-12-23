/* «Анализ крови» и «Анализ мочи»: таблица p_labs, строка — один бланк, норма у каждого бланка своя. Только цифры, без выводов.
   Подключается до app.js; app.js вызывает makeLabs(c). Расчёт (table, dist) — отдельно от экрана, его проверяют автотесты. */
window.makeLabs=function(c){
"use strict";
const {esc,fmt,today,mine,P,openModal,closeModal,armDelete,toast,save,ins,upd,rm}=c;
const GROUPS={blood:["Биохимия","Общий анализ"],urine:["Анализ мочи"]};
let only="all";

/* ---------- расчёт ---------- */
// число — только если в поле ровно число: «1–2» или «отр.» остаются текстом
const strict=s=>/^-?\d+([.,]\d+)?$/.test(String(s??"").trim())?parseFloat(String(s).trim().replace(",",".")):null;
const has=v=>v!==null&&v!==undefined&&v!=="";
const ru=v=>String(v).replace(".",",");
const norm=r=>has(r.lo)&&has(r.hi)?ru(r.lo)+"–"+ru(r.hi):has(r.hi)?"до "+ru(r.hi):has(r.lo)?"от "+ru(r.lo):"—";
// насколько вне нормы своего бланка, в долях её ширины: 0 — в норме, null — нормы нет
function dist(v,r){
  if(!has(r.lo)&&!has(r.hi))return null;
  const w=(has(r.lo)&&has(r.hi)?r.hi-r.lo:0)||Math.abs(has(r.hi)?r.hi:r.lo)||1;
  return has(r.hi)&&v>r.hi?(v-r.hi)/w:has(r.lo)&&v<r.lo?(r.lo-v)/w:0;
}
// результат словами: true — вне нормы, false — в норме, null — сказать нельзя (нормы нет или слово непонятное: «В работе»)
function textOut(s,r){
  if(!has(r.lo)&&!has(r.hi))return null;
  s=String(s).trim().replace(/,/g,".");
  const above=n=>has(r.hi)&&n>r.hi,below=n=>has(r.lo)&&n<r.lo;let m;
  if(/^(\++|\d\s*\+)$/.test(s))return has(r.hi)&&+r.hi===0?true:null;                       // «+++» при норме 0
  if(m=/^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)$/.exec(s))return below(+m[1])||above(+m[2]);   // «1–5»: хоть один край за нормой
  if(m=/^([<>≤≥])\s*(\d+(?:\.\d+)?)$/.exec(s)){                                             // «>500»: весь промежуток за нормой
    const n=+m[2];
    if(/[>≥]/.test(m[1]))return above(n)||m[1]===">"&&has(r.hi)&&n===+r.hi?true:null;
    return below(n)||m[1]==="<"&&has(r.lo)&&n===+r.lo?true:null;
  }
  return /^(не обнаруж|отсутств|отр|нет$|норм|normal|neg)/i.test(s)?false:null;
}
// показатель вне нормы своего бланка: число или понятное слово; «в работе» и без нормы — нет
const isOut=r=>has(r.v)&&(typeof r.v==="number"?!!dist(r.v,r):textOut(r.v,r)===true);
const keyOf=r=>[r.g,r.n,r.u].map(x=>String(x||"").trim().toLowerCase()).join("|");   // другая единица — другая строка: числа не сравнить
function table(labs){
  const cols=labs.filter(l=>(l.rows||[]).length).sort((a,b)=>a.day.localeCompare(b.day)||String(a.created_at).localeCompare(String(b.created_at)));
  const main=cols.length?cols[cols.length-1].clinic||"":"",list=new Map();
  // порядок строк — как в самом полном бланке, чего там нет — ниже
  for(const l of [...cols].sort((a,b)=>b.rows.length-a.rows.length))for(const r of l.rows)if(!list.has(keyOf(r)))list.set(keyOf(r),{g:r.g||"",n:r.n,u:r.u||""});
  const rows=[...list].map(([k,x])=>{
    const src=cols.map(l=>l.rows.find(r=>keyOf(r)===k)||null);
    const mi=src.reduce((m,r,i)=>r&&(cols[i].clinic||"")===main&&norm(r)!=="—"?i:m,-1),base=mi<0?"—":norm(src[mi]);
    let prev=null,was=false;
    const cells=src.map((r,i)=>{
      if(!r||!has(r.v))return null;
      const other=(cols[i].clinic||"")!==main||norm(r)!==base?norm(r).replace("—",""):"";
      if(typeof r.v!=="number"){const out=textOut(r.v,r)===true;if(out)was=true;return{t:String(r.v),out,dir:"",cls:"",other}}
      const d=dist(r.v,r);let dir="",cls="";
      if(prev&&prev.v!==r.v){
        dir=r.v>prev.v?"up":"down";
        // цвет — только при той же норме, что в прошлый раз: у другой клиники она своя, и сравнение соврало бы
        if(d!==null&&prev.d!==null&&prev.n===norm(r))cls=d<prev.d?"near":d>prev.d?"far":"";
      }
      prev={v:r.v,d,n:norm(r)};if(d)was=true;
      return{t:ru(r.v),out:!!d,dir,cls,other};
    });
    return{...x,norm:base,cells,was};
  });
  const names=[...new Set(rows.map(r=>r.g))],rank=g=>{const i=[...GROUPS.blood,...GROUPS.urine].indexOf(g);return i<0?99:i};
  return{cols,main,groups:names.sort((a,b)=>rank(a)-rank(b)).map(g=>({g,rows:rows.filter(r=>r.g===g)}))};
}

/* ---------- экран ---------- */
function html(kind){
  const all=mine(c.S().labs).filter(l=>l.kind===kind),t=table(all),D=c.D();
  const seg=t.cols.length?`<div class="seg"><button data-only="all" aria-pressed="${only==="all"}">Все</button><button data-only="out" aria-pressed="${only==="out"}">Были вне нормы</button></div>
    <div class="leg"><span><i>1,2</i> вне нормы бланка</span><span><b class="ar near">↓</b>ближе к норме</span><span><b class="ar far">↑</b>дальше</span><span><b class="ar">↑</b>в норме или другая норма</span></div>`:"";
  let h=`<div class="bar2"><button class="add" data-newlab="${kind}">＋ Анализ</button>${seg}</div>`;
  if(!t.cols.length)h+=`<div class="empty"><b>Результатов пока нет</b></div>`;
  else{
    const body=t.groups.map(g=>{
      const rows=g.rows.filter(r=>only==="all"||r.was);
      return rows.length?`<tr class="g"><td>${esc(g.g||"Показатели")}</td><td class="nc"></td><td colspan="${t.cols.length}"></td></tr>`+rows.map(r=>`<tr><td>${esc(r.n)}<span class="mn">${r.norm==="—"?"":esc(r.norm)} ${esc(r.u)}</span> <span class="un">${esc(r.u)}</span></td><td class="nc nn">${esc(r.norm)}</td>${r.cells.map(x=>!x?`<td class="nn">—</td>`
        :`<td class="${x.out?"out":""}${x.other?" fs":""}"><span class="v"><b>${esc(x.t)}</b><span class="ar ${x.cls}">${{up:"↑",down:"↓"}[x.dir]||""}</span></span>${x.other?`<small>${esc(x.other)}</small>`:""}</td>`).join("")}</tr>`).join(""):"";
    }).join("");
    h+=body?`<div class="lab" tabindex="0"><table><thead><tr><th>Показатель</th><th class="nc">Норма<small>${esc(t.main)}</small></th>${t.cols.map(l=>`<th><button class="dl" ${D.ofLab(l).length?`data-labdoc="${l.id}"`:`data-lab="${l.id}"`}>${fmt(l.day).slice(0,6)+l.day.slice(2,4)}</button><button class="le" data-lab="${l.id}" aria-label="Изменить анализ">${esc(l.clinic||"")}<i> ✎</i></button></th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`
      :`<div class="empty"><b>Вне нормы ничего не было</b></div>`;
  }
  const line=l=>`<div class="miss" data-lab="${l.id}" role="button" tabindex="0"><b>${fmt(l.day)}</b><span>${esc([l.note,l.clinic].filter(Boolean).join(" · ")||"—")}${D.ofLab(l).length?` <button class="pp" data-labdoc="${l.id}">📄</button>`:""}</span></div>`;
  const none=all.filter(l=>!(l.rows||[]).length).sort((a,b)=>b.day.localeCompare(a.day)),got=none.filter(l=>D.ofLab(l).length),miss=none.filter(l=>!got.includes(l));
  const sec=(name,list)=>list.length?`<section class="sec"><h2>${name}</h2><div class="list">${list.map(line).join("")}</div></section>`:"";
  return h+sec("Бланк есть, показатели не внесены",got)+sec("Без результатов",miss);
}

/* ---------- запись ---------- */
const place=x=>String(x||"").trim().toLowerCase();
// показатели — из прошлых бланков этой клиники (сначала самый полный, последний прошлый мог быть коротким), нет её — из последнего чужого;
// норма — из самого свежего бланка той же клиники: у другой она своя
function sample(kind,clinic){
  const ls=table(mine(c.S().labs).filter(l=>l.kind===kind)).cols.reverse(),same=ls.filter(l=>place(l.clinic)===place(clinic)),out=new Map();
  for(const l of (same.length?[...same].sort((a,b)=>b.rows.length-a.rows.length):ls.slice(0,1)))for(const r of l.rows)if(!out.has(keyOf(r))){
    const f=same.map(x=>x.rows.find(y=>keyOf(y)===keyOf(r))).find(Boolean);
    out.set(keyOf(r),{g:r.g,n:r.n,u:r.u,lo:f?f.lo:null,hi:f?f.hi:null,v:""});
  }
  return[...out.values()];
}
// вписала знакомый показатель («альбумин») — та же строка, что раньше: название, единица и норма этой клиники, если их не набрали
function known(kind,clinic,o){
  const ls=mine(c.S().labs).filter(l=>l.kind===kind).sort((a,b)=>b.day.localeCompare(a.day)),hit=l=>(l.rows||[]).find(r=>place(r.g)===place(o.g)&&place(r.n)===place(o.n)&&(!o.u||place(r.u)===place(o.u)));
  const any=ls.map(hit).find(Boolean);if(!any)return o;
  const r=ls.filter(l=>place(l.clinic)===place(clinic)).map(hit).find(r=>r&&place(r.u)===place(any.u)),bare=!has(o.lo)&&!has(o.hi);
  return{...o,n:any.n,u:o.u||any.u,lo:bare&&r?r.lo:o.lo,hi:bare&&r?r.hi:o.hi};
}
function modal(x,kind){
  kind=x?x.kind:kind;
  const last=mine(c.S().labs).filter(l=>l.kind===kind).sort((a,b)=>b.day.localeCompare(a.day))[0],D=c.D();
  const e=x||{day:today(),clinic:last?.clinic||"",note:""},docs=x?D.ofLab(x):[];
  const row=r=>`<div class="lr"><input data-k="n" aria-label="Показатель" placeholder="Показатель" value="${esc(r.n||"")}"><input data-k="v" aria-label="Значение" placeholder="Значение" value="${has(r.v)?esc(ru(r.v)):""}">
    <input data-k="lo" inputmode="decimal" aria-label="Норма от" placeholder="от" value="${has(r.lo)?ru(r.lo):""}"><input data-k="hi" inputmode="decimal" aria-label="Норма до" placeholder="до" value="${has(r.hi)?ru(r.hi):""}"><input data-k="u" aria-label="Единица" placeholder="единица" value="${esc(r.u||"")}"></div>`;
  const body=rows=>[...new Set([...GROUPS[kind],...rows.map(r=>r.g||"")])].map(g=>`<div class="lg" data-g="${esc(g)}"><span class="lb">${esc(g||"Показатели")}</span><div class="lrs">${rows.filter(r=>(r.g||"")===g).map(row).join("")}</div><button type="button" class="add" data-addrow>＋ Показатель</button></div>`).join("");
  openModal(`<h2>${kind==="urine"?"Анализ мочи":"Анализ крови"}</h2>
    <div class="grid2"><div class="fld"><label for="ld">Дата</label><input id="ld" type="date" value="${e.day}"></div>
      <div class="fld"><label for="lc">Клиника</label><input id="lc" value="${esc(e.clinic||"")}"></div></div>
    <div class="fld"><label for="lo">Заметка</label><input id="lo" value="${esc(e.note||"")}"></div>
    ${x?`<div class="btns">${docs.length?`<button type="button" class="pp" id="ldoc">📄 Документы: ${docs.length}</button>`:""}<button type="button" class="pp no" id="ladd">＋ документ</button></div>`:""}
    <div class="lrows"><div class="lr h"><span>Показатель</span><span>Значение</span><span>Норма от</span><span>до</span><span>Единица</span></div><div id="lrs">${body(x&&(x.rows||[]).length?x.rows:sample(kind,e.clinic))}</div></div>
    <div class="mact">${x?`<button class="btn danger left" id="ldel">Удалить</button>`:""}<button class="btn" data-close>Отмена</button><button class="btn pri" id="lsave">Сохранить</button></div>`,m=>{
    m.classList.add("fixed","wide");
    const $m=s=>m.querySelector(s);
    if(x)armDelete($m("#ldel"),"Удалить анализ?",()=>{closeModal();save(rm("p_labs",x.id),"Удалено")});
    // уйти к документам, не потеряв набранное, нельзя — сначала сохранить
    const leave=fn=>()=>{if(m.dataset.dirty)return toast("Сначала сохрани анализ");closeModal();fn()};
    if($m("#ldoc"))$m("#ldoc").onclick=leave(()=>D.view(docs,0,{lab:x}));
    if($m("#ladd"))$m("#ladd").onclick=leave(()=>D.add({lab:x}));
    m.addEventListener("click",ev=>{const b=ev.target.closest("[data-addrow]");if(!b)return;const box=b.parentNode.querySelector(".lrs");box.insertAdjacentHTML("beforeend",row({}));box.lastElementChild.querySelector("input").focus()});
    // сменили клинику, а показателей ещё не набирали — подставить её прошлый бланк
    $m("#lc").addEventListener("change",()=>{
      if(x&&(x.rows||[]).length||m.dataset.rows)return;
      $m("#lrs").innerHTML=body(sample(kind,$m("#lc").value));
    });
    $m("#lrs").addEventListener("input",()=>m.dataset.rows="1");
    // норму и единицу знакомого показателя видно сразу, до сохранения
    $m("#lrs").addEventListener("change",ev=>{
      if(ev.target.dataset.k!=="n"||!ev.target.value.trim())return;
      const r=ev.target.closest(".lr"),el=k=>r.querySelector(`[data-k="${k}"]`),o=known(kind,$m("#lc").value,{g:r.closest(".lg").dataset.g,n:el("n").value.trim(),u:el("u").value.trim(),lo:strict(el("lo").value),hi:strict(el("hi").value)});
      el("n").value=o.n;el("u").value=o.u;for(const k of ["lo","hi"])if(!el(k).value.trim()&&has(o[k]))el(k).value=ru(o[k]);
    });
    m.addEventListener("input",()=>{const b=$m("#lsave");if(b.dataset.armed){delete b.dataset.armed;b.textContent="Сохранить"}});
    $m("#lsave").onclick=()=>{
      const rows=[],seen=new Set(),stop=(el,t)=>{toast(t,4000);el.focus()};
      for(const g of m.querySelectorAll(".lg"))for(const r of g.querySelectorAll(".lr")){
        const el=k=>r.querySelector(`[data-k="${k}"]`),v=k=>el(k).value.trim();
        if(!v("v"))continue;   // пустое значение — показателя в бланке нет
        if(!v("n"))return stop(el("n"),"Нет названия показателя");
        for(const k of ["lo","hi"])if(v(k)&&strict(v(k))===null)return stop(el(k),"Норма — числом: "+v("n"));
        const o={g:g.dataset.g,n:v("n"),u:v("u"),lo:strict(v("lo")),hi:strict(v("hi")),v:strict(v("v"))??v("v")};
        if(has(o.lo)&&has(o.hi)&&o.lo>o.hi)return stop(el("lo"),"Норма «от» больше «до»: "+o.n);
        if(seen.has(keyOf(o)))return stop(el("n"),"Показатель повторяется: "+o.n);
        seen.add(keyOf(o));rows.push(o);
      }
      const note=$m("#lo").value.trim(),b=$m("#lsave");
      // пустой анализ — только вторым нажатием; уже записанный пустым второй раз не спрашиваем
      if(!rows.length&&!note&&!(x&&!(x.rows||[]).length&&!x.note)&&!(b.dataset.armed&&Date.now()-b.dataset.armed>800)){
        if(!b.dataset.armed){b.dataset.armed=Date.now();b.textContent="Сохранить без результатов"}
        return;
      }
      const rec={day:$m("#ld").value||today(),clinic:$m("#lc").value.trim()||null,note:note||null,rows};
      closeModal();save(x?upd("p_labs",x.id,rec):ins("p_labs",{...rec,kind,pet_id:P().id,doc_ids:[]}),"Сохранено");
    };
  });
}
return{html,modal,table,dist,textOut,isOut,norm,ru,strict,keyOf,sample,known,setOnly:v=>{only=v}};
};
