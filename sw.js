const shell='juliapp-shell-v18';
const assets=['/','/app.js','/style.css','/sleep.mjs','/storage.mjs','/merge.mjs','/sync.mjs','/vendor/qrcode-encode.mjs','/vendor/jsQR.js','/icon.png','/manifest.webmanifest'];
// {cache:'reload'} obliga a pedir cada archivo a la red de verdad. Sin esto,
// un iPhone que ya había abierto la app en los últimos minutos podía recibir
// de su caché HTTP normal una copia vieja de app.js/sync.mjs al instalar esta
// nueva versión, aunque la versión del propio sw.js sí se actualizara.
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(shell).then(cache=>
    Promise.all(assets.map(url=>fetch(url,{cache:'reload'}).then(resp=>cache.put(url,resp))))
  ).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('juliapp-shell-')&&key!==shell).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==location.origin)return;
  if(event.request.mode==='navigate'||assets.includes(url.pathname)){
    event.respondWith(caches.open(shell).then(async cache=>
      (await cache.match(event.request.mode==='navigate'?'/':url.pathname))||fetch(event.request,{cache:'reload'})));
  }
});
// El aviso de "tu cita es mañana" llega sin texto (el servidor de recordatorios
// nunca sabe de qué cita se trata, solo cuándo avisar), así que el mensaje es
// siempre el mismo genérico; al tocarlo se abre el Calendario.
self.addEventListener('push',event=>{
  event.waitUntil(self.registration.showNotification('JULIAPP',{
    body:'Tenés una cita mañana. Abrí la app para ver cuál.',
    icon:'/icon.png',
    tag:'juliapp-cita',
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const client of list) if('focus' in client){client.navigate('/#calendario');return client.focus();}
    return self.clients.openWindow('/#calendario');
  }));
});
