/* Документы (фото и PDF) под приёмами и анализами: список — p_docs, файлы — закрытое хранилище pets-docs (папка = номер владельца).
   Все документы хранятся и на устройстве (IndexedDB pets-docs) — открываются без интернета; добавить и удалить — только со связью.
   Подключается до app.js; app.js вызывает makeDocs(c) и передаёт общие функции. */
window.makeDocs=function(c){
"use strict";
const {esc,fmt,today,plural,mine,P,openModal,closeModal,armDelete,toast,save,ins,upd,rm,noNet,sb}=c;
const BUCKET="pets-docs",MAX=10*1024*1024;
const files=()=>sb.storage.from(BUCKET);
const order=(a,b)=>(a.ord||0)-(b.ord||0)||String(a.created_at).localeCompare(String(b.created_at));
const ofVisits=ids=>mine(c.S().docs).filter(d=>(d.visit_ids||[]).some(id=>ids.includes(id))).sort(order);
const ofLab=x=>(x.doc_ids||[]).map(id=>c.S().docs.find(d=>d.id===id)).filter(Boolean);
// где ещё лежит документ: приёмы и анализы, которые есть сейчас
const places=(d,but=[])=>c.S().visits.filter(v=>(d.visit_ids||[]).includes(v.id)&&!but.includes(v.id)).length+c.S().labs.filter(l=>(l.doc_ids||[]).includes(d.id)&&!but.includes(l.id)).length;
// приём или анализ удалили, а документ остался — его видно отдельной кнопкой, он не теряется
const orphans=()=>mine(c.S().docs).filter(d=>!places(d)).sort(order);
const button=(ids)=>{
  const n=ofVisits(ids).length;
  return n?`<button class="pp" data-doc="${ids.join()}">📄 ${n>1?plural(n,"документ","документа","документов"):"Документ"}</button>`:`<button class="pp no" data-docadd="${ids[0]}">＋ документ</button>`;
};

/* ---------- на устройстве ---------- */
let store=null;
const box=(mode,fn)=>(store||(store=new Promise((ok,no)=>{const r=indexedDB.open("pets-docs",1);r.onupgradeneeded=()=>r.result.createObjectStore("files");r.onsuccess=()=>ok(r.result);r.onerror=()=>{store=null;no(r.error)}})))
  .then(db=>new Promise((ok,no)=>{const x=db.transaction("files",mode),q=fn(x.objectStore("files"));x.oncomplete=()=>ok(q&&q.result);x.onabort=x.onerror=()=>no(x.error)})).catch(()=>undefined);
async function blob(d){
  const have=await box("readonly",s=>s.get(d.id));
  if(have)return have;
  if(OFF.off)return null;
  const r=await files().download(d.path);
  if(r.error)throw r.error;
  await box("readwrite",s=>s.put(r.data,d.id));
  return r.data;
}
// после загрузки со связью: докачать новые, убрать лишние. Экономия трафика в телефоне включена — только по нажатию
let busy=false;
async function keep(){
  if(busy||OFF.off)return;
  busy=true;
  try{
    const list=c.S().docs,ids=new Set(list.map(d=>d.id)),have=new Set(await box("readonly",s=>s.getAllKeys())||[]);
    for(const id of have)if(!ids.has(id))await box("readwrite",s=>s.delete(id));
    if(navigator.connection&&navigator.connection.saveData)return;
    for(const d of list)if(!have.has(d.id)){if(OFF.off||!c.S())return;await blob(d)}
  }catch(e){if(!OFF.off&&navigator.onLine!==false)console.error(e)}finally{busy=false}
}
const wipe=()=>box("readwrite",s=>s.clear());   // вышла из аккаунта — личных документов на устройстве не остаётся

/* ---------- просмотр на весь экран ---------- */
let el=null,url=null,turn=0,back=false;
function close(next){
  turn++;if(url)URL.revokeObjectURL(url);url=null;
  if(el){if(next)el.remove();else MO.unviewed(el);el=null;document.removeEventListener("keydown",keys)}
}
// кнопка «назад» на телефоне закрывает документ, а не программу: для просмотра заводится свой шаг истории
function shut(){close();if(back){back=false;history.back()}}
addEventListener("popstate",()=>{if(back){back=false;close()}});
let go=()=>{};
function keys(e){if(e.key==="Escape")shut();else if(e.key==="ArrowLeft")go(-1);else if(e.key==="ArrowRight")go(1)}
// from — откуда открыли: {visit, ids} (ids — все приёмы строки: на «Прививках» их в один день бывает несколько), {lab} или {} (документы без приёма)
function view(list,i,from){
  if(!list.length)return;
  const had=!!el;close(true);
  const d=list[i],my=turn;
  el=document.createElement("div");el.className="dv";el.setAttribute("role","dialog");el.setAttribute("aria-modal","true");
  el.innerHTML=`<div class="t"><button data-x aria-label="Закрыть">✕</button><span>${esc(d.title)}</span>
    <button data-e aria-label="Название, удалить">✎</button>${from.visit||from.lab?`<button data-a aria-label="Добавить документ">＋</button>`:""}
    <button data-n="-1" aria-label="Назад"${i?"":" disabled"}>‹</button><small>${i+1} / ${list.length}</small><button data-n="1" aria-label="Дальше"${i<list.length-1?"":" disabled"}>›</button></div><div class="im"><p>Открываю…</p></div>`;
  document.body.append(el);if(!had)MO.viewed(el);
  if(!back){back=true;history.pushState({dv:1},"")}
  go=n=>{if(list[i+n])view(list,i+n,from)};
  document.addEventListener("keydown",keys);
  el.querySelector("[data-x]").onclick=shut;
  el.querySelector("[data-e]").onclick=()=>{shut();edit(d,from,()=>{const l=list.map(o=>c.S().docs.find(n=>n.id===o.id)).filter(Boolean);view(l,Math.max(0,l.findIndex(o=>o.id===d.id)),from)})};
  const a=el.querySelector("[data-a]");if(a)a.onclick=()=>{shut();add(from)};
  el.querySelectorAll("[data-n]").forEach(b=>b.onclick=()=>go(+b.dataset.n));
  const im=el.querySelector(".im");
  blob(d).then(b=>{
    if(my!==turn)return;
    if(!b){im.innerHTML="<p>Нет связи: этот документ ещё не сохранён на устройстве</p>";return}
    url=URL.createObjectURL(b);
    if(d.mime==="application/pdf"){im.innerHTML=`<p><a class="btn pri" target="_blank" rel="noopener" href="${url}">Открыть PDF</a></p>`;return}
    im.innerHTML=`<img src="${url}" alt="${esc(d.title)}">`;MO.pic(im.firstChild);
    im.onclick=()=>im.classList.toggle("z");
  }).catch(e=>{console.error(e);if(my===turn)im.innerHTML="<p>Не удалось открыть — попробуй ещё раз</p>"});
}

/* ---------- добавить, переименовать, удалить ---------- */
// фото — до 2000 px по длинной стороне: текст читается, а весит меньше мегабайта; PDF — как есть
function shrink(file){
  return new Promise((res,rej)=>{
    const u=URL.createObjectURL(file),im=new Image();
    im.onerror=()=>{URL.revokeObjectURL(u);rej(new Error("«"+file.name+"» — не фото и не PDF"))};
    im.onload=()=>{
      const k=Math.min(1,2000/Math.max(im.width,im.height)),cv=document.createElement("canvas");
      cv.width=Math.max(1,Math.round(im.width*k));cv.height=Math.max(1,Math.round(im.height*k));
      const g=cv.getContext("2d");g.fillStyle="#fff";g.fillRect(0,0,cv.width,cv.height);g.drawImage(im,0,0,cv.width,cv.height);
      URL.revokeObjectURL(u);
      cv.toBlob(b=>b?res(b):rej(new Error("не удалось уменьшить фото")),"image/jpeg",.8);
    };
    im.src=u;
  });
}
// файл — в хранилище, потом строка в список. Строка идёт через общую очередь: связь пропала между ними — допишется позже
async function put(b,row){
  const id=crypto.randomUUID(),pdf=b.type==="application/pdf",path=`${c.uid()}/${id}.${pdf?"pdf":"jpg"}`;
  if(b.size>MAX)throw new Error("файл больше 10 МБ");
  const r=await files().upload(path,b,{contentType:pdf?"application/pdf":"image/jpeg"});
  if(r.error)throw r.error;
  await box("readwrite",s=>s.put(b,id));
  await ins("p_docs",{id,pet_id:P().id,path,mime:pdf?"application/pdf":"image/jpeg",bytes:b.size,visit_ids:[],ord:0,...row});
  return id;
}
function add(from){
  if(noNet())return;
  const f=document.createElement("input");
  f.type="file";f.accept="image/*,application/pdf";f.multiple=true;f.id="docfile";f.hidden=true;
  document.body.append(f);
  f.addEventListener("cancel",()=>f.remove());
  f.onchange=()=>{const list=[...f.files];f.remove();if(list.length)ask(list,from)};
  f.click();
}
function ask(list,from){
  const day=(from.visit||from.lab).day;
  openModal(`<h2>${list.length>1?"Новые документы: "+list.length:"Новый документ"}</h2>
    <div class="fld"><label for="dt">Название</label><input id="dt" value="${from.lab?"Анализ":"Документ"} ${fmt(day)}"></div>
    <div class="mact"><button class="btn" data-close>Отмена</button><button class="btn pri" id="dsave">Сохранить</button></div>`,m=>{
    m.dataset.dirty="1";
    m.querySelector("#dsave").onclick=()=>{
      if(noNet())return;
      const title=m.querySelector("#dt").value.trim()||"Документ "+fmt(day),lab=from.lab;
      // документ анализа виден и под приёмом того же дня
      const visit_ids=lab?mine(c.S().visits).filter(v=>v.day===day).map(v=>v.id):[from.visit.id];
      const ord=Math.max(0,...ofVisits(visit_ids).map(d=>(d.ord||0)+1));
      closeModal();toast("Сохраняю…",60000);
      save((async()=>{
        const ids=[];
        try{
          for(let i=0;i<list.length;i++){
            const x=list[i],b=x.type==="application/pdf"?x:await shrink(x);
            ids.push(await put(b,{title:list.length>1?`${title}, ${i+1}`:title,visit_ids,ord:ord+i}));
          }
        }finally{
          // часть файлов могла успеть — их не теряем
          const now=lab&&c.S().labs.find(l=>l.id===lab.id);
          if(now&&ids.length)await upd("p_labs",now.id,{doc_ids:[...(now.doc_ids||[]),...ids]});
        }
      })(),"Сохранено");
    };
  });
}
// again — снова открыть тот же документ: после «Отмена» и «Сохранить» возвращаемся к нему
function edit(d,from,again){
  const x=from.visit||from.lab,here=from.lab?[x.id]:from.ids||(x?[x.id]:[]),shared=places(d,here)>0;
  openModal(`<h2>Документ</h2>
    <div class="fld"><label for="dt">Название</label><input id="dt" value="${esc(d.title)}"></div>
    <div class="mact"><button class="btn danger left" id="ddel">${shared&&x?"Убрать отсюда":"Удалить"}</button><button class="btn" data-close>Отмена</button><button class="btn pri" id="dsave">Сохранить</button></div>`,m=>{
    m.onCancel=again;
    m.querySelector("#dsave").onclick=()=>{const title=m.querySelector("#dt").value.trim();if(!title)return m.querySelector("#dt").focus();closeModal();save(upd("p_docs",d.id,{title}),"Сохранено").then(()=>{if(!document.querySelector("#modalRoot .modal,.dv:not(.leaving)"))again()})};
    armDelete(m.querySelector("#ddel"),shared&&x?"Точно убрать?":"Удалить документ?",()=>{
      if(shared&&x){closeModal();return save(from.lab?upd("p_labs",x.id,{doc_ids:(x.doc_ids||[]).filter(i=>i!==d.id)}):upd("p_docs",d.id,{visit_ids:(d.visit_ids||[]).filter(i=>!here.includes(i))}),"Убрано")}
      if(noNet())return;
      closeModal();
      save((async()=>{await rm("p_docs",d.id);await erase([d]);if(from.lab)await upd("p_labs",x.id,{doc_ids:(x.doc_ids||[]).filter(i=>i!==d.id)})})(),"Удалено");
    });
  });
}
async function erase(list){
  if(!list.length)return;
  const r=await files().remove(list.map(d=>d.path));
  if(r.error)console.error(r.error);   // строки уже нет — файл никому не виден
  for(const d of list)await box("readwrite",s=>s.delete(d.id));
}
return{ofVisits,ofLab,orphans,button,view,add,put,shrink,keep,wipe,erase,close:shut};
};
