import { predict } from './sleep.mjs';
import * as storage from './storage.mjs';
import * as sync from './sync.mjs';
import { qrcode } from './vendor/qrcode-encode.mjs';

// Se actualiza a mano junto con "shell" en sw.js, para poder ver a simple
// vista (en Perfil) si un iPhone se quedó con una versión vieja.
const BUILD_VERSION = 'v18';

const root=document.querySelector('#root');
const modal=document.querySelector('#modal');
const content=document.querySelector('#modal-content');
const tabs=document.querySelector('#tabs');
const settings=document.querySelector('#settings');
const toast=document.querySelector('#toast');
let state={profile:null,items:[]};
let busy=false;
let section='';
let gallery='month';
let selected=dayKey(new Date());
let cal=new Date(selected+'T12:00');
let toastTimer;
let pendingImport=null;
let profileModalOpen=false;
let pairingRoomId=null;
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const fmt=(value,options)=>new Intl.DateTimeFormat('es-ES',options).format(new Date(value));
const clock=value=>fmt(value,{hour:'2-digit',minute:'2-digit'});
const datetime=value=>fmt(value,{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const niceDay=value=>fmt(value+'T12:00',{day:'numeric',month:'long',year:'numeric'});
const nowInput=(value=Date.now())=>dayKey(new Date(value))+'T'+clock(value);
const grams=value=>new Intl.NumberFormat('es-ES').format(value)+' g';
const cm=mm=>new Intl.NumberFormat('es-ES',{maximumFractionDigits:1}).format(mm/10)+' cm';
const typeName=type=>type==='night'?'Sueño nocturno':'Siesta';
const quickLabel={bottle:'🍼 Mema',poop:'💩 Popó',pee:'💧 Pipí'};
const button=(label,action,style='ghost',value)=>'<button type="button" class="'+style+'" data-action="'+action+'"'+(value===undefined?'':' data-value="'+esc(value)+'"')+'>'+label+'</button>';
const find=id=>state.items.find(i=>i.id===id && !i.deleted);
const list=kind=>state.items.filter(i=>i.kind===kind && !i.deleted);
const duration=ms=>{
  const minutes=Math.floor(ms/60000);
  if (minutes<1) return 'menos de 1 min';
  return minutes<60?minutes+' min':Math.floor(minutes/60)+' h '+(minutes%60?minutes%60+' min':'');
};
function dayKey(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
function notify(text) {
  toast.textContent=text;
  toast.hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>toast.hidden=true,3200);
}
async function change(data,message='Guardado en el diario') {
  state=storage.commit(state,data);
  await storage.save(state);
  sync.pushToConnected();
  sync.refreshReminders();
  render();
  notify(message);
}
function render() {
  if (!state) return;
  section=['fotos','calendario'].includes(location.hash.slice(1))?location.hash.slice(1):'sueno';
  settings.hidden=false;
  tabs.hidden=!state.profile;
  for (const link of tabs.querySelectorAll('a')) {
    if (link.hash==='#'+section) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  if (!state.profile) {
    root.innerHTML='<section class="card login"><h1>Creemos su perfil</h1><p>La fecha de nacimiento ayuda a estimar las primeras siestas.</p><div class="actions">'+button('Configurar perfil','profile','primary')+'</div></section>';
    return;
  }
  if (section==='fotos') renderPhotos();
  else if (section==='calendario') renderCalendar();
  else renderSleep();
}
function renderSleep() {
  const name=esc(state.profile.name);
  const recent=[...list('sleep'),...list('wake')].sort((a,b)=>(b.start??b.time)-(a.start??a.time)).slice(0,12);
  const todayKey=dayKey(new Date());
  const allQuick=list('quick').sort((a,b)=>b.time-a.time);
  const todayQuick=allQuick.filter(q=>dayKey(new Date(q.time))===todayKey);
  const quickCount=type=>todayQuick.filter(q=>q.type===type).length;
  const lastQuickByType=type=>allQuick.find(q=>q.type===type);
  const overlaps=overlappingSleep();
  root.innerHTML='<div class="intro"><p class="eyebrow">'+fmt(Date.now(),{weekday:'long',day:'numeric',month:'long'})+'</p><h1>El sueño de '+name+'</h1></div>'
   +(overlaps.length?'<section class="card warn"><h2>⚠️ Sueños solapados</h2><p>Dos registros se superponen en el tiempo, puede pasar al combinar el diario con otro iPhone. Revisa el historial reciente y corrige o elimina uno.</p></section>':'')
   +'<section class="card"><div class="spread"><h2>Registro rápido</h2>'+button('Ver historial','quick-history')+'</div><div class="actions quick-log">'+button(quickLabel.bottle,'log','ghost','bottle')+button(quickLabel.poop,'log','ghost','poop')+button(quickLabel.pee,'log','ghost','pee')+'</div>'
   +'<div class="chips"><span class="chip stat">🍼 '+quickCount('bottle')+'</span><span class="chip stat">💩 '+quickCount('poop')+'</span><span class="chip stat">💧 '+quickCount('pee')+'</span></div>'
   +(allQuick.length?['bottle','poop','pee'].map(type=>{
      const last=lastQuickByType(type);
      if (!last) return '<p class="empty">'+quickLabel[type]+': sin registros.</p>';
      const when=dayKey(new Date(last.time))===todayKey?clock(last.time):datetime(last.time);
      return '<p>'+quickLabel[type]+' · '+when+' '+button('Editar','quick-edit','ghost',last.id)+'</p>';
    }).join(''):'<p class="empty">Todavía no hay registros rápidos.</p>')+'</section>'
   +'<section class="hero card" id="forecast"></section>'
   +'<section class="card"><div class="spread"><h2>Registrar sueño</h2>'+button('Añadir manualmente','manual')+'</div><div class="actions" id="sleep-actions"></div></section>'
   +'<section class="card"><h2>Historial reciente</h2>'+ (recent.length?recent.map(i=>i.kind==='wake'
    ?'<div class="row"><div><h3>Despertó</h3><p>'+datetime(i.time)+'</p></div>'+button('Eliminar','delete','ghost',i.id)+'</div>'
    :'<div class="row"><div><h3>'+typeName(i.type)+'</h3><p>'+datetime(i.start)+' · '+(i.end?duration(i.end-i.start):'En curso')+'</p></div>'+button('Editar','manual','ghost',i.id)+'</div>').join('')
    :'<p class="empty">Todavía no hay registros de sueño.</p>')+'</section>';
  const active=list('sleep').find(s=>s.end===null);
  root.querySelector('#sleep-actions').innerHTML=active?button('Ya despertó','stop','primary',active.id):
    button('Iniciar siesta','start','primary','nap')+button('Iniciar noche','start','blue','night')+button('Despertó ahora','wake');
  updateForecast();
}
function updateForecast() {
  const forecast=root.querySelector('#forecast');
  if (!forecast || !state?.profile) return;
  const active=list('sleep').find(s=>s.end===null);
  const estimate=predict(state.profile,state.items);
  const heading=active?'Despertar estimado':estimate?.type==='night'?'Próximo sueño nocturno':'Próxima siesta';
  let caption='Registra un despertar para empezar.';
  let detail='';
  if (estimate?.target) {
    const remain=estimate.target-Date.now();
    const dateSuffix=dayKey(new Date(estimate.target))!==dayKey(new Date())?' · '+fmt(estimate.target,{day:'numeric',month:'short'}):'';
    caption='Ventana orientativa · '+clock(estimate.low)+'–'+clock(estimate.high)+dateSuffix;
    detail=remain>0?'En '+duration(remain):remain>=-60000?'Ahora':'Hace '+duration(-remain);
    if (estimate.samples) detail+=' · '+estimate.samples+' registros similares';
  } else if(active) {
    caption='Registra alguna noche completa para estimar la hora de despertar.';
  }
  const elapsed=active?'<p>'+typeName(active.type)+' en curso · '+duration(Date.now()-active.start)+'</p>':'';
  forecast.innerHTML='<p class="eyebrow">'+heading+'</p><div class="time">'+(estimate?.target?clock(estimate.target):'—:—')+'</div><p>'+caption+'</p>'+(detail?'<p>'+detail+'</p>':'')+elapsed;
}
function overlappingSleep() {
  const sleeps=list('sleep').filter(s=>s.end!==null);
  const pairs=[];
  for (let i=0;i<sleeps.length;i++) for (let j=i+1;j<sleeps.length;j++) {
    const a=sleeps[i],b=sleeps[j];
    if (a.start<b.end && b.start<a.end) pairs.push([a,b]);
  }
  return pairs;
}
const photoUrl=entry=>'data:image/jpeg;base64,'+entry.photo;
function renderPhotos() {
  const photos=list('month');
  const memories=list('memory').sort((a,b)=>b.date.localeCompare(a.date));
  const tile=(entry,title,sub,action,value)=>'<button type="button" class="tile" data-action="'+action+'" data-value="'+value+'">'+
    (entry?'<img loading="lazy" src="'+photoUrl(entry)+'" alt="">':'<span class="placeholder" aria-hidden="true">✦</span>')+'<strong>'+esc(title)+'</strong><small>'+esc(sub)+'</small></button>';
  root.innerHTML='<div class="intro"><h1>Álbum de '+esc(state.profile.name)+'</h1><p>Fotos del primer año y recuerdos de cualquier día.</p></div>'+
   '<div class="switch" aria-label="Tipo de fotos"><button data-action="gallery" data-value="month" aria-pressed="'+(gallery==='month')+'">Foto del mes</button><button data-action="gallery" data-value="memory" aria-pressed="'+(gallery==='memory')+'">Recuerdos</button></div>'+
   (gallery==='month'?'<section class="card"><div class="spread"><h2>Foto del mes</h2><p>'+photos.length+' de 12 fotos</p></div><div class="grid">'+
      Array.from({length:12},(_,i)=>{
        const month=i+1;
        const entry=photos.find(p=>p.month===month);
        return tile(entry,month===12?'Primer año':'Mes '+month,entry?niceDay(entry.date):'Añadir foto','month',month);
      }).join('')+'</div></section>':
    '<section class="card"><div class="spread"><h2>Recuerdos</h2>'+button('Nuevo recuerdo','memory','primary')+'</div>'+
    (memories.length?'<div class="grid">'+memories.map(i=>tile(i,i.title,niceDay(i.date),'memory',i.id)).join('')+'</div>':'<p class="empty">Añade una foto de cualquier momento que quieras recordar.</p>')+'</section>');
}
// Dibuja un gráfico simple de línea con todos los registros (no solo los
// últimos 5), para ver la tendencia de crecimiento de un vistazo.
function growthChart(records,value,formatValue) {
  if (records.length<2) return '';
  const points=records.map(r=>({t:new Date(r.date+'T12:00').getTime(),v:value(r)})).sort((a,b)=>a.t-b.t);
  const W=300,H=108,PX=6,PY=14;
  const x0=points[0].t,x1=points[points.length-1].t;
  const y0=Math.min(...points.map(p=>p.v)),y1=Math.max(...points.map(p=>p.v));
  const xAt=t=>x1===x0?W/2:PX+(t-x0)/(x1-x0)*(W-2*PX);
  const yAt=v=>y1===y0?H/2:H-PY-(v-y0)/(y1-y0)*(H-2*PY);
  const path=points.map((p,i)=>(i===0?'M':'L')+xAt(p.t).toFixed(1)+','+yAt(p.v).toFixed(1)).join(' ');
  const dots=points.map(p=>'<circle cx="'+xAt(p.t).toFixed(1)+'" cy="'+yAt(p.v).toFixed(1)+'" r="3"></circle>').join('');
  return '<div class="growth"><svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none"><path d="'+path+'"></path>'+dots+'</svg>'+
    '<div class="growth-labels"><span>'+fmt(points[0].t,{day:'numeric',month:'short',year:'numeric'})+' · '+formatValue(points[0].v)+'</span>'+
    '<span>'+fmt(points[points.length-1].t,{day:'numeric',month:'short',year:'numeric'})+' · '+formatValue(points[points.length-1].v)+'</span></div></div>';
}
function renderCalendar() {
  const y=cal.getFullYear();
  const m=cal.getMonth();
  const offset=(new Date(y,m,1).getDay()+6)%7;
  const length=new Date(y,m+1,0).getDate();
  const events=list('event').sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));
  const weights=list('weight').sort((a,b)=>b.date.localeCompare(a.date));
  const heights=list('height').sort((a,b)=>b.date.localeCompare(a.date));
  const quicks=list('quick');
  const today=dayKey(new Date());
  const current=events.filter(i=>i.date===selected);
  const currentQuick=quicks.filter(i=>dayKey(new Date(i.time))===selected).sort((a,b)=>b.time-a.time);
  const upcoming=events.filter(i=>i.date>=today && i.date!==selected).slice(0,6);
  const hasMarks=date=>events.some(e=>e.date===date)||weights.some(w=>w.date===date)||heights.some(h=>h.date===date)||quicks.some(q=>dayKey(new Date(q.time))===date);
  const weightRow=i=>'<div class="row"><div><h3>'+grams(i.grams)+'</h3><p>'+niceDay(i.date)+'</p>'+(i.note?'<p>'+esc(i.note)+'</p>':'')+'</div>'+button('Editar peso','weight','ghost',i.id)+'</div>';
  const heightRow=i=>'<div class="row"><div><h3>'+cm(i.mm)+'</h3><p>'+niceDay(i.date)+'</p>'+(i.note?'<p>'+esc(i.note)+'</p>':'')+'</div>'+button('Editar altura','height','ghost',i.id)+'</div>';
  const row=i=>'<div class="row"><div><h3>'+esc(i.title)+'</h3><p>'+niceDay(i.date)+(i.time?' · '+i.time:'')+'</p>'+(i.note?'<p>'+esc(i.note)+'</p>':'')+'</div>'+button('Editar','event','ghost',i.id)+'</div>';
  const quickRow=i=>'<div class="row"><div><h3>'+quickLabel[i.type]+'</h3><p>'+datetime(i.time)+'</p>'+(i.note?'<p>'+esc(i.note)+'</p>':'')+'</div>'+button('Editar','quick-edit','ghost',i.id)+'</div>';
  root.innerHTML='<div class="intro spread"><div><h1>Calendario</h1><p>Citas y planes en familia.</p></div>'+button('Nueva cita','event','primary')+'</div><section class="card"><div class="spread"><h2>'+fmt(cal,{month:'long',year:'numeric'})+'</h2><div>'+button('‹','step','ghost',-1)+' '+button('Hoy','today')+' '+button('›','step','ghost',1)+'</div></div><div class="calendar">'+
    ['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'].map(d=>'<small>'+d+'</small>').join('')+'<span></span>'.repeat(offset)+
    Array.from({length},(_,i)=>{
      const date=dayKey(new Date(y,m,i+1));
      return '<button type="button" data-action="day" data-value="'+date+'" aria-label="'+niceDay(date)+'" aria-pressed="'+(date===selected)+'" class="'+(hasMarks(date)?'has ':'')+(date===today?'today':'')+'">'+(i+1)+'</button>';
    }).join('')+'</div></section><section class="card"><h2>'+niceDay(selected)+'</h2>'+
    (current.length||currentQuick.length?current.map(row).join('')+
      (currentQuick.length?'<details class="quick-history"><summary>Registros rápidos ('+currentQuick.length+')</summary>'+currentQuick.map(quickRow).join('')+'</details>':'')
    :'<p class="empty">Sin citas ni registros para este día.</p>')+'</section>'+
    (upcoming.length?'<section class="card"><h2>Próximas citas</h2>'+upcoming.map(row).join('')+'</section>':'')+
    '<section class="card"><div class="spread"><h2>Historial de peso</h2>'+button('Registrar peso','weight','blue')+'</div>'+
    growthChart(weights,w=>w.grams,grams)+
    (weights.length?weights.slice(0,5).map(weightRow).join(''):'<p class="empty">Todavía no hay pesajes registrados.</p>')+
    (state.profile.birthWeight?'<div class="row"><div><h3>'+grams(state.profile.birthWeight)+'</h3><p>Peso al nacer · '+niceDay(state.profile.birth)+'</p></div></div>':'')+'</section>'+
    '<section class="card"><div class="spread"><h2>Historial de altura</h2>'+button('Registrar altura','height','blue')+'</div>'+
    growthChart(heights,h=>h.mm,cm)+
    (heights.length?heights.slice(0,5).map(heightRow).join(''):'<p class="empty">Todavía no hay mediciones de altura registradas.</p>')+'</section>';
}
function open(title,html,save,remove,extra='') {
  content.innerHTML='<div class="spread"><h2 id="modal-title">'+title+'</h2>'+button('Cerrar','close')+'</div>'+
    (save?'<form>'+html+'<p class="error" hidden></p><div class="actions"><button class="primary">Guardar</button>'+(remove?button('Eliminar','delete','danger',remove):'')+'</div></form>':html)+extra;
  modal.setAttribute('aria-labelledby','modal-title');
  if (!modal.open) modal.showModal();
  if (!save) return;
  content.querySelector('form').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    const data=new FormData(form);
    await run(async()=>{await change(await save(data));modal.close();},form);
  };
}
const field=(label,name,type,value='',extras='')=>'<label>'+label+'<input type="'+type+'" name="'+name+'" value="'+esc(value)+'" '+extras+'></label>';
const note=value=>'<label>Notas<textarea name="note" maxlength="500" rows="2">'+esc(value)+'</textarea></label>';
const preview=entry=>'<img class="preview" src="'+photoUrl(entry)+'" alt="'+esc(entry.title||'Foto del mes')+'">';
async function jpeg(file) {
  if (!file?.size) throw new Error('Selecciona una foto.');
  const url=URL.createObjectURL(file);
  try {
    const img=new Image();
    img.src=url;
    try {await img.decode();} catch {throw new Error('Usa un formato de imagen compatible con el navegador, como JPEG o PNG.');}
    const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.84).split(',')[1];
  } finally {URL.revokeObjectURL(url);}
}
function quickHistory() {
  const quicks=list('quick').slice().sort((a,b)=>b.time-a.time);
  if (!quicks.length) {
    open('Historial de registros rápidos','<p class="empty">Todavía no hay registros guardados.</p>');
    return;
  }
  const groups=[];
  for (const q of quicks) {
    const key=dayKey(new Date(q.time));
    let group=groups.find(g=>g.key===key);
    if (!group) {group={key,items:[]};groups.push(group);}
    group.items.push(q);
  }
  const html=groups.map(({key,items})=>{
    const counts=['bottle','poop','pee'].map(type=>{
      const n=items.filter(i=>i.type===type).length;
      return n?quickLabel[type]+' · '+n:'';
    }).filter(Boolean).join('   ');
    const rows=items.map(i=>'<div class="row"><div><h3>'+quickLabel[i.type]+'</h3><p>'+clock(i.time)+(i.note?' · '+esc(i.note):'')+'</p></div>'+button('Editar','quick-edit','ghost',i.id)+'</div>').join('');
    return '<div class="history-day"><h3>'+niceDay(key)+'</h3><p class="eyebrow">'+counts+'</p>'+rows+'</div>';
  }).join('');
  open('Historial de registros rápidos',html);
}
function photoForm(action,entry,month) {
  const title=action==='month'?(month===12?'Primer año':'Foto del mes '+month):(entry?'Editar recuerdo':'Nuevo recuerdo');
  const fileRequired=entry?'':'required';
  const fileLabel=entry?'Reemplazar foto (opcional)':'Foto';
  open(title,(entry?preview(entry):'')+(action==='memory'?field('Título','title','text',entry?.title||'','required maxlength="120" placeholder="Dijo su primera palabra"'):'')+
    field('Fecha de la foto','date','date',entry?.date||dayKey(new Date()),'required')+note(entry?.note)+
    '<label>'+fileLabel+'<input type="file" name="image" accept="image/*" '+fileRequired+'></label>',
    async data=>{
      const file=data.get('image');
      const photo=file?.size?await jpeg(file):undefined;
      return {action,id:action==='memory'?entry?.id:undefined,month,title:data.get('title'),date:data.get('date'),note:data.get('note'),photo};
    },entry?.id);
}
function syncSection() {
  const peers=sync.getPeersStatus();
  const conflicts=sync.getConflicts();
  const rows=peers.map(p=>'<div class="row"><div><h3>'+(p.connected?'🟢 Conectado':'⚪️ Sin conexión ahora')+'</h3><p>'+(p.lastSyncAt?'Última sincronización: '+datetime(p.lastSyncAt):'Todavía sin sincronizar')+'</p></div>'+button('Desvincular','unlink','danger',p.roomId)+'</div>').join('');
  return '<div class="actions backup"><h3>Compartir el diario</h3>'+
    (peers.length?rows:'<p class="empty">Todavía no está vinculado con otro iPhone.</p>')+
    '<div class="actions">'+button('Vincular con otro iPhone','pair')+(peers.length?button('Sincronizar ahora','sync-now'):'')+
    (conflicts.length?button('Resolver conflictos ('+conflicts.length+')','conflicts','danger'):'')+'</div></div>';
}
function remindersSection() {
  const on=sync.remindersEnabled();
  return '<div class="actions backup"><h3>Recordatorio de citas</h3>'+
    '<p class="eyebrow">'+(on?'Activado: avisa 24hs antes de cada cita':'Te avisa 24hs antes de cada cita, aunque JULIAPP esté cerrada')+'</p>'+
    button(on?'Desactivar':'Activar recordatorio','reminders-toggle',on?'ghost':'blue')+'</div>';
}
function describeRecord(r) {
  if (!r) return 'No existe';
  if (r.id==='profile') return 'Perfil: '+esc(r.name)+' · nace '+niceDay(r.birth);
  if (r.deleted) return 'Eliminado';
  switch(r.kind) {
    case 'sleep': return typeName(r.type)+' · '+datetime(r.start)+(r.end?' – '+clock(r.end):' (en curso)');
    case 'weight': return grams(r.grams)+' · '+niceDay(r.date);
    case 'height': return cm(r.mm)+' · '+niceDay(r.date);
    case 'event': return esc(r.title)+' · '+niceDay(r.date);
    case 'memory': return 'Recuerdo: '+esc(r.title);
    case 'month': return 'Foto del mes '+r.month;
    case 'quick': return quickLabel[r.type]+' · '+clock(r.time);
    default: return 'Registro';
  }
}
function showConflicts() {
  const items=sync.getConflicts();
  if (!items.length) {open('Conflictos','<p class="empty">No hay conflictos pendientes.</p>');return;}
  const html=items.map(c=>'<div class="row"><div><h3>Conflicto</h3>'+
    '<p>Aquí: '+describeRecord(c.local)+'</p><p>En el otro iPhone: '+describeRecord(c.remote)+'</p></div>'+
    '<div class="actions">'+button('Conservar este','resolve-conflict','ghost',c.roomId+'|'+c.id+'|local')+button('Usar el otro','resolve-conflict','ghost',c.roomId+'|'+c.id+'|remote')+'</div></div>').join('');
  open('Conflictos pendientes ('+items.length+')',html);
}
function showQr(qrText) {
  const code=qrcode(0,'M');
  code.addData(qrText);
  code.make();
  open('Tu código de vinculación',
    '<div class="qr-wrap">'+code.createSvgTag(6,8)+'</div>'+
    '<p>Pide a la otra persona que abra JULIAPP, toque el icono de ajustes y elija "Escanear su código".</p>'+
    '<p class="eyebrow">Esta ventana se cerrará sola al conectarse.</p>');
}
async function startScan() {
  open('Escanear código','<div class="qr-wrap"><video id="qr-video" playsinline autoplay muted></video></div><p class="eyebrow">Apunta la cámara al código del otro iPhone.</p>');
  const video=content.querySelector('#qr-video');
  let stream;
  try { stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}}); }
  catch { notify('No se pudo acceder a la cámara. Revisa los permisos de Safari para JULIAPP.'); return; }
  if (!modal.open) { stream.getTracks().forEach(t=>t.stop()); return; }
  video.srcObject=stream;
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  let stop=false;
  const cleanup=()=>{stop=true;stream.getTracks().forEach(t=>t.stop());};
  modal.addEventListener('close',cleanup,{once:true});
  const tick=()=>{
    if (stop) return;
    if (video.readyState===video.HAVE_ENOUGH_DATA && video.videoWidth) {
      canvas.width=video.videoWidth;canvas.height=video.videoHeight;
      ctx.drawImage(video,0,0,canvas.width,canvas.height);
      const imageData=ctx.getImageData(0,0,canvas.width,canvas.height);
      const found=window.jsQR(imageData.data,imageData.width,imageData.height);
      if (found?.data) {
        cleanup();
        run(async()=>{await sync.pairFromCode(found.data);modal.close();notify('Emparejado. Conectando…');});
        return;
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function exportBackup() {
  const payload=JSON.stringify({app:'juliapp',version:1,exportedAt:new Date().toISOString(),profile:state.profile,items:state.items});
  const blob=new Blob([payload],{type:'application/json'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download='juliapp-copia-'+dayKey(new Date())+'.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
  notify('Copia de seguridad descargada');
}
async function handleImportFile(e) {
  const file=e.target.files[0];
  e.target.value='';
  if (!file) return;
  try {
    const parsed=JSON.parse(await file.text());
    if (!storage.validBackup(parsed)) throw new Error('El archivo no es una copia de seguridad válida de JULIAPP.');
    const info=storage.summarize(parsed);
    pendingImport=parsed;
    open('Restaurar copia de seguridad',
      '<p>Este archivo contiene el perfil de <strong>'+esc(info.profile||'sin definir')+'</strong>, con '+
      info.sleep+' registros de sueño, '+info.wake+' despertares, '+info.weight+' pesajes, '+info.height+' mediciones de altura, '+
      info.event+' citas, '+info.memory+' recuerdos, '+info.month+' fotos del mes y '+info.quick+' registros rápidos (mema, popó, pipí).</p>'+
      '<p><strong>Esto reemplazará todo el diario guardado en este iPhone.</strong> Esta acción no se puede deshacer.</p>'+
      '<div class="actions">'+button('Reemplazar y restaurar','confirm-import','danger')+button('Cancelar','close')+'</div>');
  } catch (error) {
    notify(error.message||'No se pudo leer el archivo.');
  }
}
async function run(fn,form) {
  if (busy) return;
  busy=true;
  const controls=[...(form?.querySelectorAll('button')||[])];
  controls.forEach(b=>b.disabled=true);
  try {await fn();}
  catch(error) {
    const line=form?.querySelector('.error');
    if (line) {line.hidden=false;line.textContent=error.message;}
    else notify(error.message);
  } finally {
    busy=false;
    controls.forEach(b=>b.disabled=false);
  }
}
function dispatch(action,value) {
  switch(action) {
    case 'profile': {
      const p=state.profile||{};
      open('Perfil',field('Nombre','name','text',p.name||'','required maxlength="60"')+
        field('Fecha de nacimiento','birth','date',p.birth||'','required max="'+dayKey(new Date())+'"')+
        field('Hora de nacimiento (opcional)','birthTime','time',p.birthTime)+
        field('Peso al nacer en gramos (opcional)','birthWeight','number',p.birthWeight,'min="1" max="100000" step="1" inputmode="numeric" placeholder="3200"')+
        field('Hora habitual de dormir','bedtime','time',p.bedtime||'20:00','required'),data=>({action,...Object.fromEntries(data),birthWeight:data.get('birthWeight')?Number(data.get('birthWeight')):null}),
        undefined,
        '<div class="actions backup"><button type="button" class="ghost" data-action="export">Exportar copia de seguridad</button><button type="button" class="ghost" data-action="import">Restaurar copia de seguridad</button></div><input type="file" id="import-file" accept="application/json" hidden>'+
        syncSection()+
        remindersSection()+
        '<div class="actions backup"><h3>Actualizaciones</h3><p class="eyebrow">Versión instalada: '+BUILD_VERSION+'</p><button type="button" class="ghost" data-action="check-update">Buscar actualización ahora</button></div>');
      content.querySelector('#import-file').onchange=handleImportFile;
      profileModalOpen=true;
      break;
    }
    case 'pair': {
      open('Vincular con otro iPhone',
        '<p>Acercad los dos iPhones y conectaos a la misma red Wi‑Fi. Solo hace falta hacer esto una vez.</p>'+
        '<div class="actions">'+button('Mostrar mi código','pair-host','primary')+button('Escanear su código','pair-scan')+'</div>');
      break;
    }
    case 'pair-host': return run(async()=>{
      const {roomId,qrText}=await sync.startPairingAsHost();
      pairingRoomId=roomId;
      showQr(qrText);
    });
    case 'pair-scan': startScan();break;
    case 'sync-now': sync.syncNow();notify('Buscando al otro iPhone…');break;
    case 'unlink': {
      if (confirm('¿Desvincular este iPhone? Dejaréis de compartir el diario hasta que os volváis a emparejar.')) {
        return run(async()=>{await sync.unlink(value);dispatch('profile');});
      }
      break;
    }
    case 'conflicts': showConflicts();break;
    case 'resolve-conflict': {
      const [roomId,id,which]=value.split('|');
      return run(async()=>{await sync.resolveConflict(roomId,id,which);showConflicts();notify('Conflicto resuelto');});
    }
    case 'export': exportBackup();break;
    case 'import': content.querySelector('#import-file').click();break;
    case 'confirm-import': return run(async()=>{
      state={profile:pendingImport.profile??null,items:Array.isArray(pendingImport.items)?pendingImport.items:[]};
      await storage.save(state);
      sync.pushToConnected();
      pendingImport=null;
      modal.close();
      render();
      notify('Diario restaurado desde la copia de seguridad');
    });
    case 'reminders-toggle': return run(async()=>{
      if (sync.remindersEnabled()) {await sync.disableReminders();notify('Recordatorio de citas desactivado');}
      else {await sync.enableReminders();notify('Recordatorio de citas activado');}
      dispatch('profile');
    });
    case 'check-update': return run(async()=>{
      if (!('serviceWorker' in navigator)) { notify('Este iPhone no admite actualizaciones automáticas.'); return; }
      const regs=await navigator.serviceWorker.getRegistrations();
      for (const r of regs) await r.unregister();
      const keys=await caches.keys();
      for (const k of keys) await caches.delete(k);
      notify('Actualizando…');
      location.reload();
    });
    case 'manual': {
      const s=find(value)||{};
      open(value?'Editar sueño':'Añadir sueño',
        '<label>Tipo<select name="type"><option value="nap">Siesta</option><option value="night" '+(s.type==='night'?'selected':'')+'>Sueño nocturno</option></select></label>'+
        field('Se durmió','start','datetime-local',nowInput(s.start??Date.now()-1800000),'required')+
        field('Despertó','end','datetime-local',s.end===null?'':nowInput(s.end??Date.now()),s.end===null?'':'required'),
        data=>({action:'sleep',id:s.id,type:data.get('type'),start:new Date(data.get('start')).getTime(),end:data.get('end')?new Date(data.get('end')).getTime():null}),s.id);
      break;
    }
    case 'start': return run(()=>change({action,type:value}));
    case 'stop': return run(()=>change({action,id:value}));
    case 'wake': return run(()=>change({action}));
    case 'log': return run(()=>change({action:'quick',type:value},quickLabel[value]+' registrado a las '+clock(Date.now())));
    case 'quick-history': quickHistory();break;
    case 'quick-edit': {
      const q=find(value)||{};
      open(q.id?'Editar registro':'Nuevo registro',
        '<label>Tipo<select name="type"><option value="bottle" '+(q.type==='bottle'?'selected':'')+'>'+quickLabel.bottle+'</option>'+
        '<option value="poop" '+(q.type==='poop'?'selected':'')+'>'+quickLabel.poop+'</option>'+
        '<option value="pee" '+(q.type==='pee'?'selected':'')+'>'+quickLabel.pee+'</option></select></label>'+
        field('Hora','time','datetime-local',nowInput(q.time??Date.now()),'required')+note(q.note),
        data=>({action:'quick',id:q.id,type:data.get('type'),time:new Date(data.get('time')).getTime(),note:data.get('note')}),q.id);
      break;
    }
    case 'gallery': gallery=value;render();break;
    case 'month': photoForm('month',list('month').find(i=>i.month===Number(value)),Number(value));break;
    case 'memory': photoForm('memory',find(value));break;
    case 'step': {
      cal=new Date(cal.getFullYear(),cal.getMonth()+Number(value),1);
      selected=dayKey(cal);
      renderCalendar();
      break;
    }
    case 'today': selected=dayKey(new Date());cal=new Date(selected+'T12:00');renderCalendar();break;
    case 'day': selected=value;renderCalendar();break;
    case 'weight': {
      const w=find(value)||{};
      const today=dayKey(new Date());
      open(w.id?'Editar peso':'Registrar peso',
        field('Peso en gramos','grams','number',w.grams,'required min="1" max="100000" step="1" inputmode="numeric" placeholder="4500"')+
        field('Fecha','date','date',w.date||(selected<=today?selected:today),'required max="'+today+'"')+note(w.note),
        data=>({action,id:w.id,grams:Number(data.get('grams')),date:data.get('date'),note:data.get('note')}),w.id);
      break;
    }
    case 'height': {
      const h=find(value)||{};
      const today=dayKey(new Date());
      open(h.id?'Editar altura':'Registrar altura',
        field('Altura en centímetros','cm','number',h.mm?h.mm/10:'','required min="5" max="200" step="0.1" inputmode="decimal" placeholder="55"')+
        field('Fecha','date','date',h.date||(selected<=today?selected:today),'required max="'+today+'"')+note(h.note),
        data=>({action,id:h.id,mm:Math.round(Number(data.get('cm'))*10),date:data.get('date'),note:data.get('note')}),h.id);
      break;
    }
    case 'event': {
      const i=find(value)||{};
      open(i.id?'Editar cita':'Nueva cita',field('Título','title','text',i.title,'required maxlength="120"')+
        field('Fecha','date','date',i.date||selected,'required')+field('Hora (opcional)','time','time',i.time)+note(i.note),
        data=>({action,id:i.id,...Object.fromEntries(data)}),i.id);
      break;
    }
    case 'delete': {
      if (confirm('¿Eliminar este registro?')) return run(async()=>{await change({action,id:value});modal.close();});
      break;
    }
    case 'close': modal.close();break;
  }
}
document.addEventListener('click',e=>{
  const target=e.target.closest('[data-action]');
  if (target) dispatch(target.dataset.action,target.dataset.value);
});
settings.addEventListener('click',()=>dispatch('profile'));
window.addEventListener('hashchange',render);
modal.addEventListener('close',()=>{profileModalOpen=false;pairingRoomId=null;});
sync.on('applied',async()=>{state=await storage.load();render();});
sync.on('status',()=>{
  if (pairingRoomId && sync.getPeersStatus().some(p=>p.roomId===pairingRoomId&&p.connected)) {
    pairingRoomId=null;
    profileModalOpen=false; // el evento 'close' del <dialog> llega con demora; sin esto,
    modal.close();          // un segundo 'status' casi inmediato (al terminar de combinar)
    notify('Emparejado y sincronizado con el otro iPhone.'); // podía reabrir Perfil con dispatch('profile') de más abajo.
    return;
  }
  if (profileModalOpen) dispatch('profile');
});
sync.on('conflicts',()=>notify('El otro iPhone registró algo distinto en lo mismo: revísalo en Perfil.'));
sync.on('first-merged',()=>notify('Diarios combinados automáticamente con el otro iPhone.'));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')sync.resumeSync();});
function unavailable(){
  root.innerHTML='<section class="card"><h1>No se pudo abrir el diario</h1><p>Cierra y vuelve a abrir JULIAPP. Si el problema continúa, revisa que el iPhone tenga espacio de almacenamiento libre.</p></section>';
}
(async()=>{
  try {
    state=await storage.load();
    render();
  } catch {
    unavailable();
    return;
  }
  if ('serviceWorker' in navigator) {
    try {
      const reg=await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
      reg.update().catch(()=>{});
      let reloaded=false;
      navigator.serviceWorker.addEventListener('controllerchange',()=>{
        if (reloaded) return;
        reloaded=true;
        location.reload();
      });
    } catch {}
  }
  try {await sync.init();} catch {}
})();
setInterval(updateForecast,15000);
