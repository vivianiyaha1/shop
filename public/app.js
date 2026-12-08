/* KoboDesk app logic. Sections: 1 core+entries  2 reports, PDF, invoice  3 stock, account, PWA install, background sync */
"use strict";
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ngn=n=>"₦"+Math.round(n||0).toLocaleString("en-NG");
const ymd=d=>new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10);
const today=()=>ymd(new Date());
const ico=(n,c="")=>`<svg class="i ${c}"><use href="#i-${n}"/></svg>`;
const ls=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}};
const S={token:localStorage.kd_token||"",user:ls("kd_user",null),entries:ls("kd_entries",[]),queue:ls("kd_queue",[]),stock:ls("kd_stock",[]),type:"sale",mode:"register",syncing:false,promo:"",range:7,flt:"all",otp:0};
const isStaff=()=>!!S.user&&S.user.role==="staff";
const persist=()=>{localStorage.kd_entries=JSON.stringify(S.entries);localStorage.kd_queue=JSON.stringify(S.queue);localStorage.kd_user=JSON.stringify(S.user);localStorage.kd_stock=JSON.stringify(S.stock||[]);bgMirror()};
const toast=m=>{const t=$("#toast");t.textContent=m;t.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove("on"),3200)};
const uid=()=>(crypto.randomUUID?crypto.randomUUID():Date.now()+""+Math.random().toString(36).slice(2)).replace(/-/g,"").slice(0,32);
const sum=a=>a.reduce((n,x)=>n+x.amount,0);
const isSale=e=>e.type==="sale"||(e.type==="debt"&&e.paid);
const fmtDay=(s,long)=>new Date(s+"T00:00:00").toLocaleDateString("en-NG",long?{weekday:"short",day:"numeric",month:"short",year:"numeric"}:{day:"numeric",month:"short",year:"numeric"});
const timeOf=e=>new Date(e.ts).toLocaleTimeString("en-NG",{hour:"numeric",minute:"2-digit"});
const daysAgo=s=>Math.max(0,Math.floor((Date.now()-new Date(s+"T00:00:00"))/864e5));
function cleanPhone(v){let p=String(v||"").replace(/\D/g,"");if(!p)return"";if(p.startsWith("0"))p="234"+p.slice(1);return/^234[789]\d{9}$/.test(p)?p:null}
const showPhone=p=>p&&p.startsWith("234")?"0"+p.slice(3):p||"";

async function api(p,o={}){let r;try{r=await fetch("/api"+p,{method:o.method||"GET",headers:{"content-type":"application/json",...(S.token?{authorization:"Bearer "+S.token}:{})},body:o.body?JSON.stringify(o.body):undefined})}catch{throw Object.assign(new Error("No internet connection. Please try again."),{status:0})}
 const d=await r.json().catch(()=>null);
 if(!d||typeof d!=="object"){const e=new Error(r.status===404||r.status===405?"The KoboDesk server (/api) was not found on this website. The backend is not deployed here yet. See README.":"The server sent an unexpected reply ("+r.status+"). Please try again.");e.status=r.status;throw e}
 if((r.status===401||r.status===403)&&S.token&&!p.startsWith("/auth")){logout(true);toast(d.error||"Please log in again")}
 if(!r.ok){const e=new Error(d.error||"Request failed");e.status=r.status;throw e}return d}

/* ---------- entries ---------- */
const all=()=>{const m=new Map(S.entries.map(e=>[e.id,e]));S.queue.forEach(e=>m.set(e.id,e));return[...m.values()].filter(e=>!e.del).map(e=>/^\d{10,}$/.test(e.by||"")?{...e,by:"Owner"}:e).sort((a,b)=>b.ts-a.ts)};
const stockItem=e=>S.stock.find(i=>i.id===e.itemId);
const itemName=e=>e.itemId?(e.itemName||(stockItem(e)||{}).name||""):"";
function totals(date=today()){const a=all().filter(e=>e.date===date);let s=0,x=0,c=0,tr=0;
 a.forEach(e=>{if(e.type==="expense")x+=e.amount;else if(isSale(e)){s+=e.amount;e.method==="transfer"?tr+=e.amount:c+=e.amount}});
 const owing=all().filter(e=>e.type==="debt"&&!e.paid);return{a,s,e:x,c,tr,owing,owed:sum(owing)}}
function describe(e){const nm=itemName(e),it=nm?`${nm} × ${e.qty}`:"",pay=e.type==="debt"?(e.paid?"Paid":"On credit"):e.method==="transfer"?"Transfer/POS":"Cash";
 if(e.type==="expense")return{t:e.note||"Expense (no description)",d:"",sub:[pay,timeOf(e),e.by]};
 if(e.type==="sale")return{t:e.note||it||"Sale",d:e.note&&it?it:"",sub:[pay,timeOf(e),e.by]};
 return{t:e.party||"Customer",d:[it,e.note].filter(Boolean).join(" – "),sub:[pay,timeOf(e),e.by]}}
const canEdit=()=>!isStaff();

function render(){const logged=!!S.token&&S.user;$("#site").hidden=logged;$("#app").hidden=!logged;if(!logged){installUI();return}
 const T=totals(),u=S.user;$("#shop").textContent=u.shop;$("#av").textContent=(u.shop||"K").trim().charAt(0).toUpperCase();
 $("#date").textContent=new Date().toLocaleDateString("en-NG",{weekday:"long",day:"numeric",month:"short"});
 const np=T.s-T.e;$("#np").textContent=ngn(np);$("#np").classList.toggle("neg",np<0);
 $("#ts").textContent=ngn(T.s);$("#te").textContent=ngn(T.e);$("#tc").textContent=ngn(T.c);$("#tt").textContent=ngn(T.tr);$("#owe").textContent=ngn(T.owed)+" · "+T.owing.length;
 const left=Math.max(0,Math.ceil((Math.max(u.trialEnds,u.paidUntil||0)-Date.now())/864e5));$("#pass").textContent=u.active?left+"d left":"Activate";$("#pass").hidden=isStaff();
 $("#net").textContent=navigator.onLine?(S.queue.length?"SYNCING "+S.queue.length:"ONLINE"):"OFFLINE";$("#net").classList.toggle("off",!navigator.onLine);
 $("#debts").innerHTML=T.owing.length?T.owing.map(d=>{const x=describe(d);return`<div class="li db"><div><b>${esc(x.t)}</b>${x.d?`<span class="d">${esc(x.d)}</span>`:""}<small>${esc(fmtDay(d.date))}${d.phone?" · "+esc(showPhone(d.phone)):""}</small></div><div class="acts"><span class="amt d">${ngn(d.amount)}</span>${d.phone?`<button class="btn sm soft" data-remind="${d.id}" aria-label="Remind on WhatsApp">${ico("chat","s")}</button>`:""}<button class="btn sm ghost" data-rcpt="${d.id}" aria-label="Invoice">${ico("receipt","s")}</button><button class="btn sm primary" data-paid="${d.id}">Paid</button>${canEdit()?`<button class="btn sm ghost" data-del="${d.id}" aria-label="Delete">${ico("trash","s")}</button>`:""}</div></div>`}).join(""):'<div class="empty">No one owes you right now.</div>';
 const list=T.a.filter(e=>S.flt==="all"||e.type===S.flt);
 $$("#flt button").forEach(b=>b.classList.toggle("on",b.dataset.f===S.flt));
 const fl={all:"entries",sale:"sales",expense:"expenses",debt:"credit sales"}[S.flt];$("#flsum").textContent=list.length?`${list.length} ${fl} today, total ${ngn(sum(list))}`:"";
 $("#list").innerHTML=list.length?list.map(e=>{const x=describe(e),k=e.type==="expense"?"e":e.type==="debt"&&!e.paid?"d":"s";
  return`<div class="li ${e.type==="expense"?"ex":e.type==="debt"?"db":"sl"}"><div><b>${esc(x.t)}</b>${x.d?`<span class="d">${esc(x.d)}</span>`:""}<small>${e.type==="debt"?"Credit · ":""}${esc(x.sub.filter(Boolean).join(" · "))}</small></div><div class="acts"><span class="amt ${k}">${e.type==="expense"?"−":""}${ngn(e.amount)}</span>${e.type!=="expense"?`<button class="btn sm ghost" data-rcpt="${e.id}" aria-label="Invoice">${ico("receipt","s")}</button>`:""}${canEdit()?`<button class="btn sm ghost" data-edit="${e.id}" aria-label="Edit">${ico("edit","s")}</button><button class="btn sm ghost" data-del="${e.id}" aria-label="Delete">${ico("trash","s")}</button>`:""}</div></div>`}).join(""):`<div class="empty">${S.flt==="all"?"No entries yet today.":"Nothing in this list today."}</div>`;
 refreshItemRow();installUI()}

async function sync(){if(!S.token||!navigator.onLine||S.syncing)return;S.syncing=true;
 try{while(S.queue.length){const b=S.queue.slice(0,100);await api("/entries",{method:"POST",body:{entries:b}});const ids=new Set(b.map(x=>x.id));S.queue=S.queue.filter(x=>!ids.has(x.id));persist()}
  const d=await api("/entries");S.entries=d.entries;S.user=d.user;await syncStock()}catch(e){if(e.status===402&&S.user){S.user={...S.user,active:false};openBill()}}
 finally{S.syncing=false;persist();render()}}
async function syncStock(){try{S.stock=(await api("/stock")).items;persist();refreshItemRow()}catch{}}
function add(e){S.queue.push({id:uid(),date:today(),ts:Date.now(),paid:false,method:"cash",party:"",phone:"",note:"",...e});persist();render();sync()}
function push(e){S.queue.push(e);persist();render();sync()}

/* ---------- entry form ---------- */
function setType(t){S.type=t;$$("#seg button").forEach(b=>b.classList.toggle("on",b.dataset.t===t));const f=$("#ef");
 $("#drow").hidden=t!=="debt";$("#methodsel").hidden=t==="debt";f.party.required=t==="debt";f.note.required=t==="expense";
 f.note.placeholder={sale:"Description (optional)",expense:"Description, e.g. Generator fuel",debt:"Description or item bought (optional)"}[t];
 $("#addbtn").textContent={sale:"Add sale",expense:"Add expense",debt:"Record credit sale"}[t];refreshItemRow()}
function stockLeft(i){let q=i.qty;S.queue.forEach(e=>{if(e.itemId===i.id&&e.qty&&!S.entries.some(x=>x.id===e.id))q-=e.qty});return Math.round(q*100)/100}
function refreshItemRow(){const r=$("#irow");if(!r)return;r.hidden=!(S.type!=="expense"&&S.stock.length);const s=$("#itemsel"),c=s.value;
 s.innerHTML=`<option value="">${S.type==="debt"?"Item bought on credit (optional)":"Item sold (optional)"}</option>`+S.stock.map(i=>`<option value="${esc(i.id)}">${esc(i.name)} (${Math.max(0,stockLeft(i))} left)</option>`).join("");s.value=c}
$("#ef").addEventListener("input",ev=>{const n=ev.target.id||ev.target.name;if(n!=="itemsel"&&n!=="qty")return;const f=$("#ef"),it=S.stock.find(i=>i.id===$("#itemsel").value);
 if(n==="itemsel"&&it&&!(+f.qty.value>0))f.qty.value=1;const q=+f.qty.value;if(it&&q>0)f.amount.value=Math.round(it.price*q)});
$("#ef").onsubmit=ev=>{ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));const amount=Math.round(+f.amount);if(!(amount>0))return toast("Enter a valid amount");
 if(S.type==="expense"&&!(f.note||"").trim())return toast("Add a description for this expense");
 if(S.type==="debt"&&!(f.party||"").trim())return toast("Enter the customer's name");
 const phone=cleanPhone(f.phone);if(phone===null)return toast("Enter a valid Nigerian WhatsApp number, e.g. 0803 123 4567");
 const it=S.type!=="expense"&&f.item?S.stock.find(i=>i.id===f.item):null,qty=it?(+f.qty||1):0;
 const over=it&&qty>stockLeft(it);if(over)toast(`Only ${Math.max(0,stockLeft(it))} ${it.name} left in stock. Entry saved anyway.`);
 add({type:S.type,amount,method:S.type==="debt"?"cash":(f.method||"cash"),note:(f.note||"").trim(),party:(f.party||"").trim(),phone:S.type==="debt"?phone:"",itemId:it?it.id:"",itemName:it?it.name:"",qty});
 ev.target.reset();if(!over)toast("Saved");ev.target.amount.focus()};

/* ---------- edit entry ---------- */
function openEdit(id){const e=all().find(x=>x.id===id);if(!e)return;const f=$("#editf");f.id.value=e.id;f.amount.value=e.amount;f.note.value=e.note||"";f.party.value=e.party||"";f.phone.value=showPhone(e.phone);
 $("#editparty").hidden=e.type!=="debt";f.note.required=e.type==="expense";$("#editerr").textContent="";$("#editd").showModal()}
$("#editf").onsubmit=ev=>{ev.preventDefault();const f=ev.target,e=all().find(x=>x.id===f.id.value);if(!e)return;const amount=Math.round(+f.amount.value),ph=cleanPhone(f.phone.value);
 if(!(amount>0))return $("#editerr").textContent="Enter a valid amount";if(ph===null)return $("#editerr").textContent="Enter a valid Nigerian phone number";
 push({...e,amount,note:f.note.value.trim(),party:e.type==="debt"?f.party.value.trim():e.party,phone:e.type==="debt"?ph:e.phone});$("#editd").close();toast("Updated")};

/* ---------- auth ---------- */
function setMode(m){S.mode=m;$$("#auth .tabs button").forEach(b=>b.classList.toggle("on",b.dataset.m===m));const reg=m==="register";
 $("#shopin").hidden=!reg;$("#shopin").required=reg;$("#addrin").hidden=!reg;$("#refin").hidden=!reg;$("#forgot").hidden=m!=="login";
 $("#pwin").autocomplete=reg?"new-password":"current-password";$("#asub").textContent=reg?"Start 14-day free trial":"Log in";
 $("#at").textContent=reg?"Create your shop account":"Welcome back";$("#aerr").textContent=""}
function logout(silent){localStorage.removeItem("kd_token");S.token="";S.user=null;S.entries=[];S.queue=[];S.stock=[];persist();$$("dialog[open]").forEach(d=>d.close());render();if(!silent)toast("Logged out")}
function openBill(){const u=S.user||{};if(u.role==="staff"){toast("Ask the shop owner to renew the pass");return}$("#bst").textContent=u.active?"Your access is active. Renew any time; time is added to your current balance.":"Your free trial has ended. Choose a pass to keep recording.";if(!$("#bill").open)$("#bill").showModal()}
$("#af").onsubmit=async ev=>{ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target)),b=$("#asub");b.disabled=true;$("#aerr").textContent="";
 try{const d=await api("/auth/"+S.mode,{method:"POST",body:f});
  if(d.user&&d.user.staff){sessionStorage.setItem("at",d.token);location.href="/admin";return}   // team usernames belong in the back office
  S.token=d.token;localStorage.kd_token=d.token;S.user=d.user;S.entries=[];S.queue=[];S.stock=[];persist();$("#auth").close();ev.target.reset();render();sync();
  toast(S.mode==="register"?"Welcome! Your 14-day trial has started":"Welcome back, "+(S.user.name||S.user.shop));setTimeout(maybeInstallPopup,2500)}
 catch(e){$("#aerr").textContent=e.message}finally{b.disabled=false}};

/* ---------- global click handling ---------- */
let downT=null;document.addEventListener("mousedown",e=>downT=e.target);
document.addEventListener("click",async ev=>{const tg=ev.target;
 if(tg.tagName==="DIALOG"&&tg.open&&downT===tg){tg.close();return}
 const t=tg.closest("button,a");if(!t)return;const a=t.dataset;
 try{
 if(t.hasAttribute("data-close")){t.closest("dialog").close()}
 else if(a.act==="auth"){setMode(a.m||"login");$("#auth").showModal()}
 else if(a.m&&t.closest("#auth"))setMode(a.m);
 else if(a.act==="logout"){logout()}
 else if(a.act==="billing")openBill();
 else if(a.act==="close")openReport("all","today");
 else if(a.nav){navTo(a.nav)}
 else if(a.v==="insights")openInsights();
 else if(t.closest("#seg"))setType(a.t);
 else if(t.closest("#flt")){S.flt=a.f;render()}
 else if(a.paid){const e=all().find(x=>x.id===a.paid);if(e){push({...e,paid:true,ts:Date.now()});toast("Marked as paid")}}
 else if(a.del){const e=all().find(x=>x.id===a.del);if(e&&confirm("Delete this entry?")){push({...e,del:true,ts:Date.now()});toast("Deleted")}}
 else if(a.edit)openEdit(a.edit);
 else if(a.rcpt)openInvoice(a.rcpt);
 else if(a.remind){const e=all().find(x=>x.id===a.remind),nm=itemName(e),m=`Good day ${e.party||""}, a gentle reminder of your outstanding balance of ${ngn(e.amount)}${nm?" for "+nm+(e.qty?" × "+e.qty:""):""} at ${S.user.shop}. Kindly settle at your earliest convenience. Thank you!`;open(`https://wa.me/${e.phone}?text=${encodeURIComponent(m)}`,"_blank","noopener")}
 else if(a.plan){t.disabled=true;try{const d=await api("/billing/init",{method:"POST",body:{plan:a.plan,code:S.promo||""}});location.href=d.url}catch(e){toast(e.message);t.disabled=false}}
 else if(a.share)doShare(a.share);
 else if(a.range){S.range=+a.range;renderInsights()}
 else if(t.hasAttribute("data-stockrep")){$("#stockd").close();openReport("stock","today")}
 else if(t.id==="invpdf"||t.id==="invshare"||t.id==="invwa")invoiceAction(t.id);
 else if(t.id==="forgot"){ev.preventDefault();$("#auth").close();openOtp()}
 else if(t.id==="promoBtn")applyPromo();
 else if(a.sa==="add"){const n=+prompt("Quantity to add");if(n){await api("/stock/restock",{method:"POST",body:{id:a.id,add:n}});await syncStock();renderStock()}}
 else if(a.sa==="price"){const i=S.stock.find(x=>x.id===a.id),v=i&&prompt("Selling price (₦)",i.price);if(v!==null&&v!==false&&v!==""&&+v>=0){await api("/stock",{method:"POST",body:{items:[{...i,price:+v,keepQty:true}]}});await syncStock();renderStock()}}
 else if(a.sa==="del"){if(confirm("Remove this item?")){await api("/stock/remove",{method:"POST",body:{id:a.id}});await syncStock();renderStock()}}
 else if(a.ua==="copyref"){await navigator.clipboard.writeText(location.origin+"/?ref="+S.user.refCode);toast("Link copied")}
 else if(a.ua==="shareref")open("https://wa.me/?text="+encodeURIComponent("Run your shop the easy way with KoboDesk. Use my code "+S.user.refCode+" for 7 extra free days: "+location.origin+"/?ref="+S.user.refCode),"_blank","noopener");
 else if(a.ua==="remtest"){await api("/me/reminder-test",{method:"POST"});toast("Test reminder sent")}
 else if(a.ua==="rmstaff"){if(confirm("Remove this staff member?")){await api("/staff/remove",{method:"POST",body:{key:a.p}});openAccount()}}
 else if(a.ua==="install")openInstall();
 else if(t.hasAttribute("data-install"))openInstall();
 else if(t.id==="instgo")installNow();
 else if(t.id==="instno"){dismissInstall();$("#instd").close()}
 }catch(e){toast(e.message)}});
function navTo(n){if(n==="reports")openReport();else if(n==="stock")openStock();else if(n==="account")openAccount();else{$$("dialog[open]").forEach(d=>d.close());scrollTo({top:0,behavior:"smooth"})}}
const setNav=n=>$$(".bnav button").forEach(b=>b.classList.toggle("on",b.dataset.nav===n));
document.addEventListener("close",ev=>{if(ev.target.tagName==="DIALOG"&&!$$("dialog[open]").length)setNav("home")},true);
$$("dialog").forEach(d=>{if(!d.querySelector("[data-close]")){const b=document.createElement("button");b.className="x";b.setAttribute("data-close","");b.setAttribute("aria-label","Close");b.innerHTML=ico("x");b.style.cssText="position:absolute;top:12px;right:12px";d.prepend(b)}});
addEventListener("online",()=>{render();sync()});addEventListener("offline",render);

/* ====================================================================== 2. REPORTS, PDF, INVOICE */
const TONE={good:"#0b7a55",bad:"#d92b4b",warn:"#c76b00"};
const RS={type:"all",per:"today",from:"",to:""};let curReport=null;
function rangeOf(per,from,to){const d=n=>ymd(new Date(Date.now()-n*864e5));let a,b;
 if(per==="today")a=b=d(0);else if(per==="yesterday")a=b=d(1);else if(per==="week"){a=d(6);b=d(0)}else if(per==="month30"){a=d(29);b=d(0)}
 else if(per==="thismonth"){const t=new Date();a=ymd(new Date(t.getFullYear(),t.getMonth(),1));b=d(0)}else if(per==="all"){a="0000-00-00";b="9999-99-99"}
 else{a=from||d(0);b=to||a;if(b<a)[a,b]=[b,a]}
 return{from:a,to:b,label:per==="all"?"All time":a===b?fmtDay(a,true):fmtDay(a)+" to "+fmtDay(b)}}
function mk(cells,o){const r=cells.map(v=>String(v??""));Object.assign(r,o);return r}
function txSection(title,E,one,empty){const o=one?0:1,short=s=>new Date(s+"T00:00:00").toLocaleDateString("en-GB",{day:"2-digit",month:"short"});
 const cols=[...(one?[]:[{h:"Date",w:.1}]),{h:"Time",w:.09},{h:"Type",w:.1},{h:"Description",w:.26},{h:"Customer / item",w:.2},{h:"Pay",w:.1},{h:"By",w:.08},{h:"Amount",w:.12,r:1}];
 const rows=E.map(e=>{const nm=itemName(e),it=nm?`${nm} x${e.qty}`:"",who=[e.party,it].filter(Boolean).join(", "),type=e.type==="expense"?"Expense":e.type==="debt"?(e.paid?"Credit (paid)":"Credit"):"Sale",
  pay=e.type==="debt"&&!e.paid?"Owing":e.method==="transfer"?"Transfer":"Cash",amt=(e.type==="expense"?"-":"")+ngn(e.amount),time=timeOf(e);
  return mk([...(one?[]:[short(e.date)]),time,type,e.note||"-",who||"-",pay,e.by||"-",amt],{k:e.type==="expense"?"e":e.type==="debt"&&!e.paid?"d":"s",
   main:e.note||it||(e.type==="debt"?e.party||"Credit":type),meta:[one?"":short(e.date),time,type,e.note&&it?it:"",e.type==="debt"||e.note?e.party:"",pay,e.by].filter(Boolean).join(" · "),amt,
   txt:`${time} ${type}: ${[e.note,e.party&&"for "+e.party,it].filter(Boolean).join(", ")||"no description"} - ${pay} - ${amt}${e.by?" ("+e.by+")":""}`})});
 return{title,cols,rows,empty,tone:r=>TONE[{e:"bad",d:"warn"}[r.k]]}}
function creditSection(list,title){const rows=list.map(e=>{const nm=itemName(e),it=[nm?`${nm} x${e.qty}`:"",e.note].filter(Boolean).join(" - "),age=daysAgo(e.date)+"d";
 return mk([fmtDay(e.date),e.party||"Customer",showPhone(e.phone)||"-",it||"-",age,ngn(e.amount)],{k:"d",main:e.party||"Customer",meta:[fmtDay(e.date),it,age+" old"].filter(Boolean).join(" · "),amt:ngn(e.amount),txt:`${e.party||"Customer"}: ${ngn(e.amount)}${it?" ("+it+")":""} since ${fmtDay(e.date)}`})});
 return{title,cols:[{h:"Date",w:.15},{h:"Customer",w:.2},{h:"Phone",w:.15},{h:"Item / description",w:.3},{h:"Age",w:.07,r:1},{h:"Amount",w:.13,r:1}],rows,empty:"No one owes you",tone:()=>TONE.warn}}
function groupSection(title,map,cols,empty){const rows=[...map.entries()].sort((a,b)=>b[1].amt-a[1].amt).slice(0,12).map(([k,v])=>mk([k,...v.cells],{main:k,meta:v.meta,amt:ngn(v.amt),k:"s",txt:`${k}: ${v.meta}, ${ngn(v.amt)}`}));return{title,cols,rows,empty}}

function buildReport(type,rg){const own=!isStaff(),one=rg.from===rg.to,A=all(),E=A.filter(e=>e.date>=rg.from&&e.date<=rg.to).sort((a,b)=>a.ts-b.ts);
 const sales=E.filter(isSale),exps=E.filter(e=>e.type==="expense"),cr=E.filter(e=>e.type==="debt"),owing=A.filter(e=>e.type==="debt"&&!e.paid).sort((a,b)=>a.ts-b.ts);
 const cash=sum(sales.filter(e=>e.method!=="transfer")),trf=sum(sales.filter(e=>e.method==="transfer")),SA=sum(sales),EX=sum(exps),R={range:rg.label,summary:[],sections:[]};
 const low=S.stock.filter(i=>stockLeft(i)<=i.low);
 if(type==="sales"){R.title="Sales report";const q=sales.reduce((n,e)=>n+(e.qty||0),0),items=new Map(),staff=new Map();
  sales.forEach(e=>{const nm=itemName(e);if(nm){const v=items.get(nm)||{amt:0,q:0};v.amt+=e.amount;v.q+=e.qty;items.set(nm,v)}if(e.by){const v=staff.get(e.by)||{amt:0,n:0};v.amt+=e.amount;v.n++;staff.set(e.by,v)}});
  R.summary=[["Total sales",ngn(SA),"good"],["Transactions",String(sales.length)],["Cash",ngn(cash)],["Transfer / POS",ngn(trf)],["Average sale",ngn(sales.length?SA/sales.length:0)],["Items sold",String(Math.round(q*100)/100)]];
  R.sections=[txSection("Sales",sales,one,"No sales in this period")];
  items.size&&R.sections.push(groupSection("Top selling items",new Map([...items].map(([k,v])=>[k,{amt:v.amt,cells:[String(Math.round(v.q*100)/100),ngn(v.amt)],meta:v.q+" sold"}])),[{h:"Item",w:.5},{h:"Qty sold",w:.2,r:1},{h:"Revenue",w:.3,r:1}]));
  staff.size&&R.sections.push(groupSection("Sales by staff",new Map([...staff].map(([k,v])=>[k,{amt:v.amt,cells:[String(v.n),ngn(v.amt)],meta:v.n+" sales"}])),[{h:"Staff",w:.5},{h:"Sales",w:.2,r:1},{h:"Total",w:.3,r:1}]))}
 else if(type==="expenses"){R.title="Expense report";R.summary=[["Total expenses",ngn(EX),"bad"],["Entries",String(exps.length)],["Paid in cash",ngn(sum(exps.filter(e=>e.method!=="transfer")))],["Paid by transfer",ngn(sum(exps.filter(e=>e.method==="transfer")))],["Largest expense",ngn(Math.max(0,...exps.map(e=>e.amount)))],["Net profit",ngn(SA-EX),SA-EX<0?"bad":"good"]];
  R.sections=[txSection("Expense list with descriptions",exps,one,"No expenses in this period")]}
 else if(type==="credit"){R.title="Credit report";const names=new Set(owing.map(e=>(e.party||"Customer").toLowerCase()));
  R.summary=[["Total owed to you",ngn(sum(owing)),"warn"],["Customers owing",String(names.size)],["Unpaid entries",String(owing.length)],["Oldest debt",owing.length?daysAgo(owing[0].date)+" days":"None"],["Credit given in period",ngn(sum(cr))],["Collected in period",ngn(sum(cr.filter(e=>e.paid)))]];
  R.sections=[creditSection(owing,"Outstanding credit (all time)"),txSection("Credit in this period",cr,one,"No credit sales in this period")]}
 else if(type==="stock"){R.title="Stock report";const sold=new Map();E.forEach(e=>{if(e.itemId&&e.type!=="expense")sold.set(e.itemId,(sold.get(e.itemId)||0)+e.qty)});
  const units=S.stock.reduce((n,i)=>n+Math.max(0,stockLeft(i)),0),vc=S.stock.reduce((n,i)=>n+Math.max(0,stockLeft(i))*(i.cost||0),0),vr=S.stock.reduce((n,i)=>n+Math.max(0,stockLeft(i))*(i.price||0),0);
  R.summary=[["Items",String(S.stock.length)],["Units in stock",String(Math.round(units*100)/100)],...(own?[["Value at cost",ngn(vc)]]:[]),["Value at selling price",ngn(vr)],["Low or out of stock",String(low.length),low.length?"bad":"good"]];
  R.range="Stock now, sales for "+rg.label;
  const cols=own?[{h:"Item",w:.26},{h:"In stock",w:.1,r:1},{h:"Sold",w:.1,r:1},{h:"Price",w:.14,r:1},{h:"Cost",w:.14,r:1},{h:"Stock value",w:.14,r:1},{h:"Status",w:.12}]:[{h:"Item",w:.34},{h:"In stock",w:.14,r:1},{h:"Sold",w:.14,r:1},{h:"Price",w:.2,r:1},{h:"Status",w:.18}];
  const rows=S.stock.slice().sort((a,b)=>stockLeft(a)-stockLeft(b)).map(i=>{const q=Math.max(0,stockLeft(i)),st=q<=0?"Out":q<=i.low?"Low":"OK",s=Math.round((sold.get(i.id)||0)*100)/100;
   return mk(own?[i.name,q,s,ngn(i.price),ngn(i.cost||0),ngn(q*(i.cost||0)),st]:[i.name,q,s,ngn(i.price),st],{txt:`${i.name}: ${q} left, ${s} sold, ${ngn(i.price)} each${st!=="OK"?" ("+st+")":""}`})});
  R.sections=[{title:"Stock levels",layout:"table",cols,rows,empty:"No stock items yet. Add them from the Stock screen."}]}
 else{R.title=one?"Daily report":"All report";
  R.summary=[["Sales",ngn(SA),"good"],["Expenses",ngn(EX),"bad"],["Net profit",ngn(SA-EX),SA-EX<0?"bad":"good"],["Cash",ngn(cash)],["Transfer / POS",ngn(trf)],["Credit given",ngn(sum(cr)),"warn"],["Credit outstanding",ngn(sum(owing)),"warn"],["Transactions",String(E.length)]];
  R.sections=[txSection("All transactions",E,one,"No transactions in this period"),creditSection(owing,"Outstanding credit (all time)")];
  if(low.length)R.sections.push({title:"Low stock alerts",cols:[{h:"Item",w:.5},{h:"In stock",w:.25,r:1},{h:"Alert at",w:.25,r:1}],rows:low.map(i=>mk([i.name,Math.max(0,stockLeft(i)),i.low],{k:"e",main:i.name,meta:"Alert at "+i.low,amt:String(Math.max(0,stockLeft(i)))+" left",txt:`${i.name}: ${Math.max(0,stockLeft(i))} left`}))})}
 return R}

function reportHtml(R){const MAX=200,tbl=s=>`<div class="tw"><table><thead><tr>${s.cols.map(c=>`<th class="${c.r?"r":""}">${esc(c.h)}</th>`).join("")}</tr></thead><tbody>${s.rows.map(r=>`<tr>${r.map((v,i)=>`<td class="${s.cols[i].r?"r":""}">${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
 const row=r=>`<div class="li ${{e:"ex",s:"sl",d:"db"}[r.k]||""}"><div><b>${esc(r.main)}</b><small>${esc(r.meta)}</small></div><span class="amt ${{e:"e",d:"d",s:"s"}[r.k]||""}">${esc(r.amt)}</span></div>`;
 return`<div class="rhead"><b>${esc(R.title)}</b><small>${esc(R.range)} · ${esc(S.user.shop)}</small></div><div class="rsum">${R.summary.map(s=>`<div class="rs ${s[2]||""}"><span>${esc(s[0])}</span><b>${esc(s[1])}</b></div>`).join("")}</div>`+
 R.sections.map(s=>`<h4>${esc(s.title)} <span class="pill2">${s.rows.length}</span></h4>`+(s.rows.length?(s.layout==="table"?tbl(s):s.rows.slice(0,MAX).map(row).join("")+(s.rows.length>MAX?`<div class="empty">Showing ${MAX} of ${s.rows.length}. The PDF and CSV include everything.</div>`:"")):`<div class="empty">${esc(s.empty||"Nothing to show")}</div>`)).join("")}
function reportText(R,o={}){const b=s=>o.plain?s:"*"+s+"*";let head=`${b(S.user.shop+" - "+R.title)}\n${R.range}\n\n`+R.summary.map(s=>`${s[0]}: ${s[1]}`).join("\n"),sig=o.plain?"Sent from KoboDesk":"_Sent from KoboDesk_";
 if(o.short)return head+"\n\n"+sig;const lines=[];R.sections.forEach(s=>{lines.push("",`${b(s.title)} (${s.rows.length})`);s.rows.length?s.rows.forEach(r=>lines.push("- "+r.txt)):lines.push("None")});
 let t=head+"\n"+lines.join("\n");if(o.cap&&t.length>o.cap){t=t.slice(0,o.cap);t=t.slice(0,t.lastIndexOf("\n"))+"\n... more lines not shown. Download the PDF for the full report."}return t+"\n\n"+sig}
function reportCsv(R){const q=v=>'"'+String(v??"").replace(/"/g,'""')+'"',L=[[S.user.shop],[R.title],[R.range],[],...R.summary.map(s=>[s[0],s[1]])];
 R.sections.forEach(s=>{L.push([],["# "+s.title],s.cols.map(c=>c.h));s.rows.forEach(r=>L.push([...r]))});return new Blob(["\uFEFF"+L.map(r=>r.map(q).join(",")).join("\r\n")],{type:"text/csv"})}

/* --- tiny PDF writer: Helvetica, WinAnsi, rectangles, lines, wrapping, multi-page --- */
const HW={"r":[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,761,556,761,222,556,333,1000,556,556,333,1000,667,333,1000,761,611,761,761,222,222,333,333,350,556,1000,333,1000,500,333,944,761,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500],"b":[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,761,556,761,278,556,500,1000,556,556,333,1000,667,333,1000,761,611,761,761,278,278,500,500,350,556,1000,333,1000,556,333,944,761,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556]};
function ptxt(s){return[...String(s==null?"":s).replace(/₦/g,"NGN ").replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[–—−]/g,"-").replace(/…/g,"...").replace(/[•✓]/g,"-")].map(ch=>{const c=ch.charCodeAt(0);return c<32?" ":(c<=126||(c>=160&&c<=255))?ch:"?"}).join("")}
const pdfEsc=s=>[...s].map(ch=>{const c=ch.charCodeAt(0);return ch==="\\"||ch==="("||ch===")"?"\\"+ch:c>126?"\\"+c.toString(8).padStart(3,"0"):ch}).join("");
function PDF(){const pages=[],W=595,H=842;let cur;const f=n=>(+n).toFixed(2),col=h=>[1,3,5].map(i=>(parseInt(h.slice(i,i+2),16)/255).toFixed(3)).join(" ");
 const width=(s,sz,b)=>[...ptxt(s)].reduce((w,ch)=>w+(HW[b?"b":"r"][ch.charCodeAt(0)-32]||556),0)/1000*sz;
 const d={W,H,width,page(){cur=[];pages.push(cur);return d},
  text(x,y,s,o={}){const sz=o.size||10,t=ptxt(s),w=o.align==="right"?width(t,sz,o.bold):o.align==="center"?width(t,sz,o.bold)/2:0;cur.push(`BT /${o.bold?"F2":"F1"} ${sz} Tf ${col(o.color||"#10241d")} rg ${f(x-w)} ${f(H-y)} Td (${pdfEsc(t)}) Tj ET`)},
  rect(x,y,w,h,c){cur.push(`${col(c)} rg ${f(x)} ${f(H-y-h)} ${f(w)} ${f(h)} re f`)},
  line(x1,y1,x2,y2,c,w=.5){cur.push(`${col(c)} RG ${w} w ${f(x1)} ${f(H-y1)} m ${f(x2)} ${f(H-y2)} l S`)},
  wrap(s,max,sz,b){const out=[];String(s).split("\n").forEach(par=>{let line="";par.split(/\s+/).filter(Boolean).forEach(wd=>{while(width(wd,sz,b)>max){let k=wd.length;while(k>1&&width(wd.slice(0,k),sz,b)>max)k--;if(line){out.push(line);line=""}out.push(wd.slice(0,k));wd=wd.slice(k)}const t=line?line+" "+wd:wd;if(width(t,sz,b)>max){out.push(line);line=wd}else line=t});out.push(line)});return out.length?out:[""]},
  each(fn){pages.forEach((p,i)=>{cur=p;fn(i+1,pages.length)})},
  blob(){const o=[];o[1]="<</Type/Catalog/Pages 2 0 R>>";o[2]=`<</Type/Pages/Kids[${pages.map((_,i)=>`${5+2*i} 0 R`).join(" ")}]/Count ${pages.length}>>`;
   o[3]="<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>";o[4]="<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>";
   pages.forEach((p,i)=>{const c=p.join("\n");o[5+2*i]=`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents ${6+2*i} 0 R>>`;o[6+2*i]=`<</Length ${c.length}>>\nstream\n${c}\nendstream`});
   let out="%PDF-1.4\n";const off=[];for(let i=1;i<o.length;i++){off[i]=out.length;out+=`${i} 0 obj\n${o[i]}\nendobj\n`}
   const x=out.length;out+=`xref\n0 ${o.length}\n0000000000 65535 f \n`+off.slice(1).map(v=>String(v).padStart(10,"0")+" 00000 n \n").join("")+`trailer\n<</Size ${o.length}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
   return new Blob([out],{type:"application/pdf"})}};
 return d.page()}
function pdfFooter(d,M,CW){d.each((n,t)=>{d.line(M,d.H-36,M+CW,d.H-36,"#e3e9e7");d.text(M,d.H-22,"Generated with KoboDesk on "+new Date().toLocaleString("en-NG"),{size:7.5,color:"#8a9a96"});d.text(M+CW,d.H-22,`Page ${n} of ${t}`,{size:7.5,color:"#8a9a96",align:"right"})})}
function pdfLetterhead(d,M,CW,right){const u=S.user;d.rect(0,0,d.W,96,"#062f23");d.text(M,40,u.shop,{size:20,bold:1,color:"#ffffff"});
 let y=56;[u.address,u.shopPhone&&"Tel: "+u.shopPhone].filter(Boolean).forEach(l=>d.wrap(l,300,9).forEach(x=>{d.text(M,y,x,{size:9,color:"#a9ecc9"});y+=11}));
 if(right)right.forEach((r,i)=>d.text(M+CW,i?40+i*14+8:42,r[0],{size:r[1],bold:r[2],color:r[3],align:"right"}));return 96}
function reportPdf(R){const d=PDF(),M=36,CW=523,H=d.H;let y=pdfLetterhead(d,M,CW,[[R.title,17,1,"#f2b01e"],[R.range,9,0,"#ffffff"]])+18;
 const per=4,gap=8,bw=(CW-gap*(per-1))/per;R.summary.forEach((s,i)=>{const r=Math.floor(i/per),c=i%per,x=M+c*(bw+gap),yy=y+r*52;d.rect(x,yy,bw,44,"#f2f5f4");d.text(x+9,yy+16,s[0],{size:8,color:"#66787a"});d.text(x+9,yy+34,s[1],{size:11.5,bold:1,color:TONE[s[2]]||"#10241d"})});
 y+=Math.ceil(R.summary.length/per)*52+8;
 R.sections.forEach(s=>{if(y>H-120){d.page();y=44}d.text(M,y+10,`${s.title} (${s.rows.length})`,{size:11,bold:1,color:"#08583f"});y+=20;
  if(!s.rows.length){d.text(M,y+10,s.empty||"Nothing to show",{size:9,color:"#66787a"});y+=30;return}
  const tw=s.cols.reduce((a,c)=>a+c.w,0),ws=s.cols.map(c=>c.w/tw*CW),last=s.cols.length-1;
  const head=()=>{d.rect(M,y,CW,18,"#e3f4ec");let x=M;s.cols.forEach((c,i)=>{d.text(c.r?x+ws[i]-5:x+5,y+12.5,c.h,{size:8,bold:1,color:"#08583f",align:c.r?"right":"left"});x+=ws[i]});y+=18};head();
  s.rows.slice(0,3000).forEach((r,ri)=>{const cells=r.map((v,i)=>d.wrap(v,ws[i]-10,8,i===last&&s.cols[i].r)),n=Math.max(1,...cells.map(c=>c.length)),h=n*10.5+7;
   if(y+h>H-52){d.page();y=44;head()}if(ri%2)d.rect(M,y,CW,h,"#f8faf9");let x=M;
   cells.forEach((ls,i)=>{ls.forEach((ln,k)=>d.text(s.cols[i].r?x+ws[i]-5:x+5,y+11+k*10.5,ln,{size:8,align:s.cols[i].r?"right":"left",bold:i===last&&s.cols[i].r,color:(i===last&&s.tone&&s.tone(r))||"#10241d"}));x+=ws[i]});
   d.line(M,y+h,M+CW,y+h,"#e3e9e7",.4);y+=h});y+=16});
 pdfFooter(d,M,CW);return d.blob()}

/* --- invoice --- */
function invoiceData(e){const u=S.user,nm=itemName(e),owing=e.type==="debt"&&!e.paid,q=nm&&e.qty?e.qty:1;
 return{no:"INV-"+e.id.slice(0,8).toUpperCase(),date:fmtDay(e.date,true),customer:e.party||"",phone:showPhone(e.phone),owing,total:e.amount,
  pay:owing?"On credit":e.method==="transfer"?"Transfer / POS":"Cash",by:e.by||"",line:{d:nm||e.note||(e.type==="debt"?"Goods sold on credit":"Goods sold"),n:nm&&e.note?e.note:"",q,p:e.amount/q,t:e.amount},shop:u.shop,address:u.address||"",sphone:u.shopPhone||""}}
function invoicePdf(v){const d=PDF(),M=40,CW=515;let y=pdfLetterhead(d,M,CW,[["INVOICE",24,1,"#f2b01e"],[v.no,10,1,"#ffffff"],[v.date,9,0,"#a9ecc9"]])+26;
 d.text(M,y,"Billed to",{size:8.5,color:"#66787a"});d.text(M,y+16,v.customer||"Walk-in customer",{size:13,bold:1});if(v.phone)d.text(M,y+30,v.phone,{size:9.5,color:"#2b3f37"});
 const sc=v.owing?"#c76b00":"#0b7a55",lab=v.owing?"BALANCE DUE":"PAID",lw=d.width(lab,10,1)+26;d.rect(M+CW-lw,y-6,lw,24,v.owing?"#fff1d6":"#e3f4ec");d.text(M+CW-lw/2,y+10,lab,{size:10,bold:1,color:sc,align:"center"});
 y+=58;const ws=[.5,.12,.19,.19].map(w=>w*CW);d.rect(M,y,CW,24,"#062f23");[["Description",0],["Qty",1],["Unit price",2],["Amount",3]].forEach(([h,i])=>{const x=M+ws.slice(0,i).reduce((a,b)=>a+b,0);d.text(i?x+ws[i]-8:x+10,y+16,h,{size:9,bold:1,color:"#ffffff",align:i?"right":"left"})});y+=24;
 const L=v.line,ls=d.wrap(L.d,ws[0]-20,10.5,1),ns=L.n?d.wrap(L.n,ws[0]-20,9):[],h=ls.length*13+ns.length*11+16;
 ls.forEach((t,k)=>d.text(M+10,y+17+k*13,t,{size:10.5,bold:1}));ns.forEach((t,k)=>d.text(M+10,y+17+ls.length*13+k*11,t,{size:9,color:"#66787a"}));
 const nx=M+ws[0]+ws[1],ux=nx+ws[2];d.text(M+ws[0]+ws[1]-8,y+17,String(L.q),{size:10.5,align:"right"});d.text(ux-8,y+17,ngn(L.p),{size:10.5,align:"right"});d.text(M+CW-8,y+17,ngn(L.t),{size:10.5,bold:1,align:"right"});
 d.line(M,y+h,M+CW,y+h,"#e3e9e7",.8);y+=h+18;
 const bx=M+CW-230;[["Subtotal",ngn(v.total)],["Amount paid",v.owing?ngn(0):ngn(v.total)]].forEach(([a,b],i)=>{d.text(bx,y+i*18,a,{size:10,color:"#66787a"});d.text(M+CW-8,y+i*18,b,{size:10,align:"right"})});
 y+=26;d.rect(bx-10,y,240,32,v.owing?"#fff1d6":"#e3f4ec");d.text(bx,y+21,v.owing?"Balance due":"Total",{size:11,bold:1});d.text(M+CW-8,y+21,ngn(v.owing?v.total:v.total),{size:14,bold:1,color:sc,align:"right"});
 const ny=y+4;d.text(M,ny+10,"Payment method",{size:8.5,color:"#66787a"});d.text(M,ny+25,v.pay,{size:10.5,bold:1});if(v.by){d.text(M,ny+44,"Served by",{size:8.5,color:"#66787a"});d.text(M,ny+58,v.by,{size:10.5,bold:1})}
 y+=84;d.line(M,y,M+CW,y,"#e3e9e7");d.text(M+CW/2,y+24,"Thank you for your patronage!",{size:12,bold:1,color:"#08583f",align:"center"});
 const c=[v.shop,v.address,v.sphone&&"Tel: "+v.sphone].filter(Boolean).join("  |  ");d.wrap(c,CW,8.5).forEach((t,k)=>d.text(M+CW/2,y+42+k*11,t,{size:8.5,color:"#66787a",align:"center"}));
 pdfFooter(d,M,CW);return d.blob()}
let invId=null;
function openInvoice(id){const e=all().find(x=>x.id===id);if(!e)return;invId=id;const v=invoiceData(e),miss=!S.user.address||!S.user.shopPhone;
 $("#invb").innerHTML=(miss?`<div class="notice" style="margin-bottom:10px"><span>${ico("alert","s")} Your invoice looks better with your shop address and phone number. ${isStaff()?"Ask the owner to add them.":""}</span>${isStaff()?"":'<button class="btn sm ghost" data-nav="account">Add</button>'}</div>`:"")+
 `<div class="inv"><div class="ih"><div><b>${esc(v.shop)}</b>${v.address?`<small>${esc(v.address)}</small>`:""}${v.sphone?`<small>Tel: ${esc(v.sphone)}</small>`:""}</div><div class="r"><b>INVOICE</b><small>${esc(v.no)}</small><small>${esc(v.date)}</small></div></div>
 <div class="ib"><div class="bill"><div><small>Billed to</small><b>${esc(v.customer||"Walk-in customer")}</b>${v.phone?`<small>${esc(v.phone)}</small>`:""}</div><div style="text-align:right"><small>Payment</small><b>${esc(v.pay)}</b></div></div>
 <table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead><tbody><tr><td><b>${esc(v.line.d)}</b>${v.line.n?`<br><small style="color:var(--mut)">${esc(v.line.n)}</small>`:""}</td><td class="r">${v.line.q}</td><td class="r">${ngn(v.line.p)}</td><td class="r">${ngn(v.line.t)}</td></tr></tbody></table>
 <div class="tot"><span>Amount paid</span><span>${ngn(v.owing?0:v.total)}</span></div><div class="tot g"><span>${v.owing?"Balance due":"Total paid"}</span><span style="color:${v.owing?"var(--warn)":"var(--brand)"}">${ngn(v.total)}</span></div>
 ${v.by?`<small style="color:var(--mut)">Served by ${esc(v.by)}</small>`:""}</div></div>`;
 if(!$("#invd").open)$("#invd").showModal()}
async function invoiceAction(id){const e=all().find(x=>x.id===invId);if(!e)return;const v=invoiceData(e),name=`invoice-${v.no}.pdf`,blob=invoicePdf(v);
 if(id==="invpdf"){download(blob,name);toast("Invoice downloaded")}
 else if(id==="invshare")await shareFile(blob,name,`${v.shop} invoice ${v.no}`,`Invoice ${v.no} from ${v.shop}: ${ngn(v.total)} (${v.owing?"balance due":"paid"}).`);
 else{const m=`Hello ${v.customer||""}, thank you for shopping at ${v.shop}.\nInvoice ${v.no} (${v.date})\n${v.line.d}${v.line.q>1?" × "+v.line.q:""}: ${ngn(v.total)}\nStatus: ${v.owing?"Balance due "+ngn(v.total):"Paid"}\n${[v.address,v.sphone&&"Tel: "+v.sphone].filter(Boolean).join("\n")}`;open(`https://wa.me/${e.phone||""}?text=${encodeURIComponent(m)}`,"_blank","noopener")}}

/* --- save / share helpers --- */
function download(b,name){const a=document.createElement("a");a.href=URL.createObjectURL(b);a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},4000)}
async function shareFile(blob,name,title,text){const f=new File([blob],name,{type:blob.type});
 try{if(navigator.canShare&&navigator.canShare({files:[f]}))await navigator.share({files:[f],title,text});else if(navigator.share)await navigator.share({title,text});
  else{await navigator.clipboard.writeText(text);toast("Sharing is not supported on this device. Text copied instead.")}}catch(e){if(e.name!=="AbortError")toast("Could not share. Try downloading instead.")}}

/* --- report dialog --- */
function openReport(type,per){if(type)RS.type=type;if(per)RS.per=per;if(!RS.from)RS.from=RS.to=today();syncReportUI();renderReport();setNav("reports");if(!$("#rd").open)$("#rd").showModal()}
function syncReportUI(){$("#rtype").value=RS.type;$("#rper").value=RS.per;$("#rfrom").value=RS.from;$("#rto").value=RS.to;$("#rcus").hidden=RS.per!=="custom"}
function renderReport(){curReport=buildReport(RS.type,rangeOf(RS.per,RS.from,RS.to));$("#rt").textContent=curReport.title;$("#rbody").innerHTML=reportHtml(curReport)}
["#rtype","#rper","#rfrom","#rto"].forEach(s=>$(s).addEventListener("change",()=>{RS.type=$("#rtype").value;RS.per=$("#rper").value;RS.from=$("#rfrom").value||today();RS.to=$("#rto").value||RS.from;$("#rcus").hidden=RS.per!=="custom";renderReport()}));
async function doShare(kind){const R=curReport;if(!R)return;const slug=(R.title+"-"+(RS.per==="custom"?RS.from+"_"+RS.to:RS.per==="today"?today():RS.per)).toLowerCase().replace(/[^a-z0-9]+/g,"-"),subj=`${S.user.shop} - ${R.title} (${R.range})`;
 if(kind==="wa")open("https://wa.me/?text="+encodeURIComponent(reportText(R,{cap:3500})),"_blank","noopener");
 else if(kind==="mail")location.href="mailto:?subject="+encodeURIComponent(subj)+"&body="+encodeURIComponent(reportText(R,{cap:1800,plain:true}));
 else if(kind==="sms")location.href="sms:?&body="+encodeURIComponent(reportText(R,{short:true,plain:true}));
 else if(kind==="copy"){try{await navigator.clipboard.writeText(reportText(R,{plain:true}));toast("Report copied")}catch{toast("Copy failed")}}
 else if(kind==="pdf"){download(reportPdf(R),slug+".pdf");toast("PDF downloaded")}
 else if(kind==="csv"){download(reportCsv(R),slug+".csv");toast("CSV downloaded")}
 else if(kind==="native")await shareFile(reportPdf(R),slug+".pdf",subj,reportText(R,{short:true,plain:true}))}

/* ====================================================================== 3. STOCK, INSIGHTS, ACCOUNT, INSTALL, BACKGROUND */
async function openStock(){renderStock();setNav("stock");if(!$("#stockd").open)$("#stockd").showModal();await syncStock();renderStock()}
function renderStock(){const own=!isStaff();
 $("#stockb").innerHTML=(S.stock.length?S.stock.map(i=>{const q=stockLeft(i),low=q<=i.low;return`<div class="li ${low?"ex":"sl"}"><div><b>${esc(i.name)}</b><small>${ngn(i.price)} each${own&&i.cost?" · cost "+ngn(i.cost):""}${low?" · running low":""}</small></div><div class="acts"><span class="amt ${low?"e":"s"}">${Math.max(0,q)}</span>${own?`<button class="btn sm ghost" data-sa="add" data-id="${esc(i.id)}" aria-label="Restock">${ico("plus","s")}</button><button class="btn sm ghost" data-sa="price" data-id="${esc(i.id)}" aria-label="Edit price">${ico("edit","s")}</button><button class="btn sm ghost" data-sa="del" data-id="${esc(i.id)}" aria-label="Remove">${ico("trash","s")}</button>`:""}</div></div>`}).join(""):'<div class="empty">No stock items yet.</div>')
 +(own?`<h4>Add a stock item</h4><form class="f" id="stf"><input name="name" placeholder="Item name" required><div class="two"><input name="qty" type="number" step="any" placeholder="Quantity" required><input name="low" type="number" step="any" placeholder="Low-stock alert at" value="5"></div><div class="two"><input name="cost" type="number" step="any" placeholder="Cost price (₦)"><input name="price" type="number" step="any" placeholder="Selling price (₦)" required></div><button class="btn primary">Add item</button></form>`:"")}

function openInsights(){renderInsights();if(!$("#insd").open)$("#insd").showModal()}
function renderInsights(){const n=S.range,days=[];for(let i=n-1;i>=0;i--)days.push(ymd(new Date(Date.now()-i*864e5)));
 const by={},staff={};days.forEach(d=>by[d]={s:0,e:0});
 all().forEach(x=>{const b=by[x.date];if(!b)return;if(x.type==="expense")b.e+=x.amount;else if(isSale(x)){b.s+=x.amount;if(x.by)staff[x.by]=(staff[x.by]||0)+x.amount}});
 const sales=days.reduce((a,d)=>a+by[d].s,0),exp=days.reduce((a,d)=>a+by[d].e,0),max=Math.max(1,...days.map(d=>by[d].s)),best=days.reduce((a,d)=>by[d].s>by[a].s?d:a,days[0]);
 const owing={};all().filter(x=>x.type==="debt"&&!x.paid).forEach(x=>{const k=x.party||"Customer";owing[k]=(owing[k]||0)+x.amount});
 const top=Object.entries(owing).sort((a,b)=>b[1]-a[1]).slice(0,5),worth=S.stock.reduce((a,i)=>a+Math.max(0,i.qty)*(i.cost||0),0);
 $("#insb").innerHTML=`<div class="two"><button class="btn sm ${n===7?"primary":"ghost"}" data-range="7">Last 7 days</button><button class="btn sm ${n===30?"primary":"ghost"}" data-range="30">Last 30 days</button></div>
 <div class="rsum" style="margin-top:12px"><div class="rs"><span>Sales</span><b>${ngn(sales)}</b></div><div class="rs"><span>Expenses</span><b>${ngn(exp)}</b></div><div class="rs good"><span>Net profit</span><b>${ngn(sales-exp)}</b></div><div class="rs"><span>Daily average</span><b>${ngn(sales/n)}</b></div></div>
 <h4>Daily sales <span class="hint">best day ${esc(fmtDay(best))}</span></h4><div class="chart">${days.map(d=>`<div><div class="bar" style="height:${Math.round(by[d].s/max*90)+2}px"></div>${n===7?d.slice(8):""}</div>`).join("")}</div>
 <h4>Top debtors</h4>${top.length?top.map(t=>`<div class="li"><b>${esc(t[0])}</b><span class="amt d">${ngn(t[1])}</span></div>`).join(""):'<div class="empty">No debtors</div>'}
 ${Object.keys(staff).length?`<h4>Sales by staff</h4>`+Object.entries(staff).sort((a,b)=>b[1]-a[1]).map(t=>`<div class="li"><b>${esc(t[0])}</b><span class="amt s">${ngn(t[1])}</span></div>`).join(""):""}
 ${S.stock.length&&!isStaff()?`<h4>Stock</h4><div class="li"><span>Stock value (at cost)</span><b>${ngn(worth)}</b></div>`:""}`}

/* ---------- account, shop profile, staff ---------- */
async function openAccount(){setNav("account");$("#accb").innerHTML='<div class="empty">Loading…</div>';if(!$("#accd").open)$("#accd").showModal();let me=null,st=[];
 try{me=await api("/me");S.user=me.user;persist();render()}catch{}
 if(!isStaff()){try{st=(await api("/staff")).staff}catch{}}
 renderAccount(me,st)}
function renderAccount(me,st){const u=S.user,own=!isStaff(),left=Math.max(0,Math.ceil((Math.max(u.trialEnds,u.paidUntil||0)-Date.now())/864e5));
 let h=`<div class="li"><div><b>${esc(own?u.shop:u.name||"Staff")}</b><small>${own?"Owner · "+esc(showPhone(u.phone)):esc(u.position||"Staff")+" at "+esc(u.shop)}</small></div><span class="pill2">${u.active?left+" days left":"Expired"}</span></div>`;
 if(own)h+=`<h4>Shop details for invoices</h4><form class="f" id="shopf"><label class="fl">Shop name<input name="shop" value="${esc(u.shop)}" required maxlength="60"></label><label class="fl">Shop address<input name="address" value="${esc(u.address||"")}" maxlength="160" placeholder="e.g. 12 Balogun Market, Lagos Island"></label><label class="fl">Shop phone number<input name="shopPhone" type="tel" value="${esc(u.shopPhone||"")}" maxlength="20" placeholder="e.g. 0803 123 4567"></label><button class="btn primary">Save shop details</button></form>`;
 else h+=`<div class="li" style="margin-top:8px"><div><b>Shop</b><small>${esc(u.address||"No address set")}${u.shopPhone?" · "+esc(u.shopPhone):""}</small></div></div><p class="hint" style="margin-top:8px">You are signed in as staff. You can record sales, expenses and credit sales and print invoices.</p>`;
 if(own)h+=`<h4>Refer and earn</h4><p class="hint" style="margin-bottom:8px">Friends get 7 extra trial days. You get 7 free days when they pay.</p><div class="li"><div><b>${esc(u.refCode||"...")}</b><small>${(me&&me.ref.count)||0} friends rewarded</small></div><div class="acts"><button class="btn sm ghost" data-ua="copyref">Copy link</button><button class="btn sm soft" data-ua="shareref">WhatsApp</button></div></div>
 <h4>Daily reminder</h4><label class="li" style="cursor:pointer"><span>6:30 PM reminder to close my shop</span><input type="checkbox" id="remtog" style="width:auto;min-height:0" ${u.remind?"checked":""}></label><label class="li" style="cursor:pointer"><span>Push notifications on this device</span><input type="checkbox" id="pushtog" style="width:auto;min-height:0"></label><button class="btn sm ghost" data-ua="remtest">Send me a test reminder</button>
 <h4>Staff <span class="pill2">${st.length} of 5</span></h4><p class="hint" style="margin-bottom:8px">No passwords. Staff sign in at <b>${esc(location.host)}/admin</b> using your shop's phone number <b>${esc(showPhone(u.phone))}</b> and their name.</p>
 ${st.length?st.map(s=>`<div class="li"><div><b>${esc(s.name)}</b><small>${esc(s.position)}</small></div><button class="btn sm danger" data-ua="rmstaff" data-p="${esc(s.key)}">Remove</button></div>`).join(""):'<div class="empty">No staff yet.</div>'}
 <form class="f" id="sff" style="margin-top:8px"><div class="two"><input name="name" placeholder="Staff name" required maxlength="40"><input name="position" list="poslist" placeholder="Position" required maxlength="30"></div><datalist id="poslist"><option>Manager</option><option>Supervisor</option><option>Cashier</option><option>Sales attendant</option><option>Store keeper</option><option>Accountant</option></datalist><button class="btn primary">Add staff</button></form>`;
 if(canInstall())h+=`<button class="btn soft block" style="margin-top:14px" data-ua="install">${ico("install","s")}Install KoboDesk app</button>`;
 h+=`<button class="btn ghost block" style="margin-top:10px" data-act="logout">${ico("logout","s")}Log out</button>`;$("#accb").innerHTML=h;syncPushToggle()}
document.addEventListener("submit",async ev=>{const f=ev.target;if(!["stf","sff","shopf"].includes(f.id))return;ev.preventDefault();const d=Object.fromEntries(new FormData(f));try{
 if(f.id==="stf"){await api("/stock",{method:"POST",body:{items:[{id:uid(),name:d.name,qty:+d.qty,cost:+d.cost||0,price:+d.price,low:d.low===""?5:+d.low}]}});await syncStock();renderStock();toast("Item added")}
 else if(f.id==="sff"){await api("/staff",{method:"POST",body:d});toast(d.name+" added as "+d.position);openAccount()}
 else{const r=await api("/me/settings",{method:"POST",body:d});S.user=r.user;persist();render();toast("Shop details saved")}}catch(e){toast(e.message)}});
document.addEventListener("change",async ev=>{if(ev.target.id!=="remtog")return;const on=ev.target.checked;try{const d=await api("/me/settings",{method:"POST",body:{remind:on}});S.user=d.user;persist();toast(on?"Daily reminder on":"Daily reminder off")}catch(e){toast(e.message);ev.target.checked=!on}});

/* ---------- password reset by SMS, promo codes ---------- */
function openOtp(){$("#of").reset();$("#ostep2").style.display="none";$("#osub").textContent="Send code";$("#oerr").textContent="";S.otp=0;$("#otp").showModal()}
$("#of").onsubmit=async ev=>{ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target)),b=$("#osub");b.disabled=true;$("#oerr").textContent="";
 try{if(!S.otp){await api("/auth/otp/request",{method:"POST",body:{phone:f.phone}});S.otp=1;$("#ostep2").style.display="grid";b.textContent="Reset password";toast("Code sent by SMS")}
 else{const d=await api("/auth/otp/reset",{method:"POST",body:f});S.token=d.token;localStorage.kd_token=d.token;S.user=d.user;S.entries=[];S.queue=[];S.stock=[];persist();$("#otp").close();render();sync();toast("Password updated")}}
 catch(e){$("#oerr").textContent=e.message}finally{b.disabled=false}};
async function applyPromo(){const code=$("#promo").value.trim(),m=$("#promoMsg");if(!code)return;
 try{const d=await api("/promo/apply",{method:"POST",body:{code}});m.style.color="var(--brand)";
  if(d.type==="days"){S.user=d.user;S.promo="";persist();render();m.textContent=d.value+" free days added to your account!";sync()}
  else{S.promo=code;m.textContent=d.value+"% off will be applied to your next payment"}}
 catch(e){S.promo="";m.style.color="var(--danger)";m.textContent=e.message}}

/* ---------- install popup (Android/desktop prompt + iPhone instructions) ---------- */
let deferredPrompt=null,installedNow=false;
const standalone=()=>matchMedia("(display-mode: standalone)").matches||matchMedia("(display-mode: window-controls-overlay)").matches||navigator.standalone===true;
const isIOS=()=>/iphone|ipad|ipod/i.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
const canInstall=()=>!standalone()&&(!!deferredPrompt||isIOS());
const installUI=()=>$$("[data-install]").forEach(b=>b.hidden=!canInstall());
const installDismissed=()=>Date.now()-(+localStorage.kd_inst_no||0)<3*864e5;
const dismissInstall=()=>{localStorage.kd_inst_no=Date.now()};
function openInstall(){if(!canInstall()){toast(standalone()?"KoboDesk is already installed":"Open your browser menu and choose Install app or Add to Home Screen");return}
 $("#ioshelp").hidden=!(isIOS()&&!deferredPrompt);$("#instgo").hidden=!deferredPrompt;if(!$("#instd").open)$("#instd").showModal()}
function maybeInstallPopup(){if(canInstall()&&!installDismissed()&&!sessionStorage.kd_inst_shown&&!$$("dialog[open]").length){sessionStorage.kd_inst_shown=1;openInstall()}}
async function installNow(){if(!deferredPrompt)return;deferredPrompt.prompt();const r=await deferredPrompt.userChoice.catch(()=>({}));deferredPrompt=null;installedNow=r.outcome==="accepted";installUI();$("#instd").close()}
addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;installUI();setTimeout(maybeInstallPopup,2500)});
addEventListener("appinstalled",()=>{installedNow=true;deferredPrompt=null;installUI();if($("#instd").open)$("#instd").close();toast("KoboDesk installed. Open it from your home screen.")});
$("#instd").addEventListener("close",()=>{if(!installedNow)dismissInstall()});

/* ---------- shortcuts, share target, protocol + file handlers ---------- */
function openForm(type,pre){pre=pre||{};if(!S.token||!S.user){setMode("login");$("#auth").showModal();return false}
 setType(type);const f=$("#ef");if(pre.amount)f.amount.value=pre.amount;if(pre.note)f.note.value=pre.note;(pre.focus==="note"?f.note:f.amount).focus();return true}
function parseAmount(t){const m=String(t||"").match(/(?:₦|NGN|N)\s?(\d[\d,]*(?:\.\d+)?)/i);return m?Math.round(parseFloat(m[1].replace(/,/g,""))):0}
function handleLaunch(){const p=new URLSearchParams(location.search);let act=p.get("action"),pre={};
 if(p.get("protocol")){try{const u=new URL(decodeURIComponent(p.get("protocol")));act=u.hostname||u.pathname.replace(/^\/+/,"");
  const a=Math.round(+u.searchParams.get("amount"));if(a>0)pre.amount=a;if(u.searchParams.get("note"))pre.note=u.searchParams.get("note").slice(0,120)}catch{}}
 if(p.has("text")||p.has("title")||p.has("url")){act="sale";const t=[p.get("title"),p.get("text"),p.get("url")].filter(Boolean).join(" ");pre.note=t.slice(0,120);const a=parseAmount(t);if(a>0)pre.amount=a;toast("Shared text added. Check the amount and save.")}
 if(!act)return;const ok=S.token&&S.user;
 if(act==="sale"||act==="expense"||act==="debt")openForm(act,pre);
 else if(act==="note")openForm("expense",{focus:"note"});
 else if(act==="close"||act==="reports"){if(ok)openReport(act==="close"?"all":undefined,act==="close"?"today":undefined);else{setMode("login");$("#auth").showModal()}}
 else if(act==="insights"&&ok)openInsights();
 else if(act==="stock"&&ok)openStock();
 else if(act==="import"&&!ok){setMode("login");$("#auth").showModal()}
 history.replaceState({},"","/")}
function csvRows(t){const r=[];let row=[],c="",q=false;for(let i=0;i<t.length;i++){const ch=t[i];
 if(q){if(ch==='"'){if(t[i+1]==='"'){c+='"';i++}else q=false}else c+=ch}
 else if(ch==='"')q=true;else if(ch===","){row.push(c);c=""}
 else if(ch==="\n"||ch==="\r"){if(ch==="\r"&&t[i+1]==="\n")i++;row.push(c);c="";if(row.some(x=>x.trim()))r.push(row);row=[]}else c+=ch}
 row.push(c);if(row.some(x=>x.trim()))r.push(row);return r}
function importCsv(text){const R=csvRows(text.replace(/^\uFEFF/,""));if(R.length<2)return toast("The CSV file is empty");
 const H=R[0].map(h=>h.trim().toLowerCase()),ix=k=>H.indexOf(k);if(ix("amount")<0)return toast("CSV needs a header row with at least: type, amount");
 let n=0;for(const r of R.slice(1,501)){const g=k=>ix(k)<0?"":(r[ix(k)]||"").trim();
  const amount=Math.round(+g("amount").replace(/[₦,\s]/g,"")),type=(g("type")||"sale").toLowerCase();if(!(amount>0&&amount<1e9)||!["sale","expense","debt"].includes(type))continue;
  let ph=g("phone").replace(/\D/g,"");if(ph.startsWith("0"))ph="234"+ph.slice(1);if(!/^234[789]\d{9}$/.test(ph))ph="";
  const d=g("date");S.queue.push({id:uid(),date:/^\d{4}-\d{2}-\d{2}$/.test(d)?d:today(),ts:Date.now()+n,paid:false,method:g("method").toLowerCase()==="transfer"?"transfer":"cash",party:g("party").slice(0,60),phone:ph,note:(g("note")||g("description")).slice(0,200),type,amount});n++}
 persist();render();sync();toast(n?n+" entries imported":"No valid rows found")}
if("launchQueue"in window)launchQueue.setConsumer(async lp=>{if(!lp.files||!lp.files.length)return;
 if(!S.token||!S.user){toast("Log in first, then open the file again");setMode("login");$("#auth").showModal();return}
 for(const h of lp.files){try{importCsv(await(await h.getFile()).text())}catch{toast("Could not read that file")}}});

/* ---------- mirror login + queue + summary into IndexedDB so the service worker can sync while the app is closed ---------- */
function idb(){return new Promise((res,rej)=>{const r=indexedDB.open("kd-bg",1);r.onupgradeneeded=()=>r.result.createObjectStore("kv");r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})}
async function bgMirror(){try{const db=await idb(),tx=db.transaction("kv","readwrite"),s=tx.objectStore("kv");
 if(!S.token){s.clear()}else{const T=totals();s.put({token:S.token,queue:S.queue},"auth");s.put({date:today(),net:T.s-T.e,sales:T.s,exp:T.e,owed:T.owed,debtors:T.owing.length,count:T.a.length,shop:S.user?S.user.shop:"",ts:Date.now()},"summary")}
 tx.oncomplete=()=>db.close();
 if("serviceWorker"in navigator){const r=await navigator.serviceWorker.ready;if(S.token&&S.queue.length&&r.sync)r.sync.register("kd-sync")}}catch{}}
async function registerBg(){try{const r=await navigator.serviceWorker.ready;
 if("periodicSync"in r){const st=await navigator.permissions.query({name:"periodic-background-sync"});if(st.state==="granted")await r.periodicSync.register("kd-daily",{minInterval:6*36e5})}}catch{}}
if("serviceWorker"in navigator)navigator.serviceWorker.addEventListener("message",e=>{if(e.data&&e.data.type==="kd-synced"&&S.token)sync()});

/* ---------- push notifications ---------- */
const b64=s=>{const p="=".repeat((4-s.length%4)%4),r=atob((s+p).replace(/-/g,"+").replace(/_/g,"/"));return Uint8Array.from([...r].map(c=>c.charCodeAt(0)))};
const pushOk=()=>"serviceWorker"in navigator&&"PushManager"in window&&"Notification"in window;
async function pushOn(){if(!pushOk())throw new Error("Push notifications are not supported on this device");
 const d=await api("/push/key");if(!d.key)throw new Error("Push is not set up on the server yet");
 if(await Notification.requestPermission()!=="granted")throw new Error("Notifications are blocked in your browser settings");
 const reg=await navigator.serviceWorker.ready;let sub=await reg.pushManager.getSubscription();
 if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64(d.key)});
 await api("/push/subscribe",{method:"POST",body:{subscription:sub.toJSON()}})}
async function pushOff(){const reg=await navigator.serviceWorker.ready,sub=await reg.pushManager.getSubscription();
 if(sub){try{await api("/push/unsubscribe",{method:"POST",body:{endpoint:sub.endpoint}})}catch{}await sub.unsubscribe()}}
async function syncPushToggle(){const t=$("#pushtog");if(!t)return;if(!pushOk()){t.closest("label").style.display="none";return}
 try{const reg=await navigator.serviceWorker.ready;t.checked=!!(await reg.pushManager.getSubscription())&&Notification.permission==="granted"}catch{}}
document.addEventListener("change",async ev=>{if(ev.target.id!=="pushtog")return;const on=ev.target.checked;
 try{on?await pushOn():await pushOff();toast(on?"Push notifications on":"Push notifications off")}catch(e){toast(e.message);ev.target.checked=!on}});

/* ---------- start ---------- */
(async()=>{if("serviceWorker"in navigator)navigator.serviceWorker.register("/sw.js").catch(()=>{});
 setType("sale");setMode("register");
 const q=new URLSearchParams(location.search).get("ref");if(q&&!S.token){$("#refin").value=q.toUpperCase();$("#auth").showModal();history.replaceState({},"","/")}
 const ref=new URLSearchParams(location.search).get("reference");
 if(ref&&S.token){history.replaceState({},"","/");try{const d=await api("/billing/verify?reference="+encodeURIComponent(ref));S.user=d.user;persist();toast(d.verified?"Payment received. Thank you!":"Payment not confirmed yet")}catch(e){toast(e.message)}}
 render();sync();handleLaunch();registerBg();bgMirror();setInterval(()=>{render();sync()},60000);setTimeout(maybeInstallPopup,3500)})();
