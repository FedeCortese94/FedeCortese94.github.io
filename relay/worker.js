// Buzón para que dos iPhones emparejados se encuentren y abran una conexión
// WebRTC directa entre ellos (sincronización instantánea cuando los dos
// tienen la app abierta a la vez). Además guarda, por si el otro iPhone
// está cerrado, un casillero de "mensajes en espera" con una copia cifrada
// del diario, para que la recoja en cuanto vuelva a abrir la app. La llave
// de ese cifrado nace en el propio código de emparejamiento y nunca pasa
// por aquí: este servidor guarda bytes que no puede leer, nunca el diario
// en claro ni las fotos.

const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SLOTS = new Set(['offer', 'answer']);
const MAX_BODY = 200000;
const TTL_SECONDS = 180;
const TURN_TTL_SECONDS = 3600;

// Casillero de mensajes en espera (copia cifrada del diario, una por cada
// lado del emparejamiento). Se renueva solo con cada guardado; 60 días de
// sobra para que el otro iPhone vuelva a abrir la app tarde o temprano.
const MAIL_SLOTS = new Set(['offerer', 'answerer']);
const MAIL_TTL_SECONDS = 60 * 60 * 24 * 60;
const MAX_MAIL_BODY = 24_000_000;

// Recordatorio de citas (24hs antes), por notificación push. Solo guarda lo
// mínimo para poder avisar a tiempo: el "cuándo" de cada cita (un id al azar
// y una fecha/hora), nunca el título, la nota ni nada más del diario. El
// propio aviso que llega al iPhone no lleva texto: la persona abre JULIAPP
// para ver de qué cita se trata.
const PUSH_PREFIX = 'push:';
const PUSH_TTL_SECONDS = 60 * 60 * 24 * 60; // se renueva solo cada vez que la app vuelve a avisar
const MAX_REMINDERS = 200;

function withCors(res) {
  res.headers.set('Access-Control-Allow-Origin', '*');
  res.headers.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

// Credencial TURN de muy corta duración: solo sirve para que dos iPhones
// ya emparejados abran el canal directo cuando su red no lo permite solos.
// La llave real (TURN_KEY_ID/TURN_KEY_API_TOKEN) nunca sale de aquí.
let turnCookie;
async function turnCredentials(env) {
  const headers = {
    Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
    'Content-Type': 'application/json',
  };
  if (turnCookie) headers['Cookie'] = turnCookie;
  const resp = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
    { method: 'POST', headers, body: JSON.stringify({ ttl: TURN_TTL_SECONDS }) }
  );
  const setCookie = resp.headers.get('Set-Cookie');
  if (setCookie) turnCookie = setCookie.split(';')[0];
  if (!resp.ok) return withCors(new Response('turn unavailable', { status: 502 }));
  const data = await resp.json();
  return withCors(Response.json(data));
}

function b64url(bytes) {
  let str = btoa(String.fromCharCode(...bytes));
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

let vapidKeyPromise;
function getVapidKey(env) {
  return vapidKeyPromise ??= crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(env.VAPID_PRIVATE_KEY_PKCS8_B64), c => c.charCodeAt(0)),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

// Firma el permiso VAPID que prueba ante el servicio de notificaciones
// (Apple/Google/Mozilla, según el iPhone) que este aviso sale de nuestra
// propia llave, sin depender de ninguna librería externa.
async function vapidAuthHeader(env, audience) {
  const key = await getVapidKey(env);
  const header = b64url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64url(new TextEncoder().encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'https://fedecortese94.github.io/',
  })));
  const signingInput = header + '.' + payload;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput));
  return 'vapid t=' + signingInput + '.' + b64url(new Uint8Array(sig)) + ', k=' + env.VAPID_PUBLIC_KEY;
}

async function handleSubscribe(request, env) {
  let body;
  try { body = await request.json(); } catch { return withCors(new Response('bad json', { status: 400 })); }
  const sub = body?.subscription;
  if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint.startsWith('https://') ||
      !sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') {
    return withCors(new Response('bad subscription', { status: 400 }));
  }
  const reminders = Array.isArray(body.reminders)
    ? body.reminders.filter(r => r && typeof r.id === 'string' && Number.isFinite(r.remindAt)).slice(0, MAX_REMINDERS).map(r => ({ id: r.id, remindAt: r.remindAt }))
    : [];
  const key = PUSH_PREFIX + await sha256Hex(sub.endpoint);
  await env.SIGNAL.put(key, JSON.stringify({ subscription: sub, reminders }), { expirationTtl: PUSH_TTL_SECONDS });
  return withCors(new Response('ok'));
}

async function handleUnsubscribe(request, env) {
  let body;
  try { body = await request.json(); } catch { return withCors(new Response('bad json', { status: 400 })); }
  if (typeof body?.endpoint !== 'string') return withCors(new Response('bad endpoint', { status: 400 }));
  await env.SIGNAL.delete(PUSH_PREFIX + await sha256Hex(body.endpoint));
  return withCors(new Response('ok'));
}

// Sin cuerpo: el aviso no lleva ningún dato del diario, solo despierta al
// iPhone para que muestre un recordatorio genérico.
async function sendPush(env, subscription) {
  const auth = await vapidAuthHeader(env, new URL(subscription.endpoint).origin);
  return fetch(subscription.endpoint, { method: 'POST', headers: { Authorization: auth, TTL: '86400', 'Content-Length': '0' } });
}

async function runReminders(env) {
  const now = Date.now();
  let cursor;
  for (;;) {
    const page = await env.SIGNAL.list({ prefix: PUSH_PREFIX, cursor });
    for (const entry of page.keys) {
      const raw = await env.SIGNAL.get(entry.name);
      if (!raw) continue;
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      const reminders = data.reminders || [];
      const due = reminders.some(r => r.remindAt <= now);
      if (!due) continue;
      let resp;
      try { resp = await sendPush(env, data.subscription); } catch { continue; }
      if (resp.status === 404 || resp.status === 410) { await env.SIGNAL.delete(entry.name); continue; }
      const future = reminders.filter(r => r.remindAt > now);
      await env.SIGNAL.put(entry.name, JSON.stringify({ subscription: data.subscription, reminders: future }), { expirationTtl: PUSH_TTL_SECONDS });
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }));

    const url = new URL(request.url);
    if (url.pathname === '/turn' && request.method === 'GET') {
      try { return await turnCredentials(env); }
      catch (e) { return withCors(new Response('turn error: ' + e.message, { status: 500 })); }
    }
    if (url.pathname === '/push/subscribe' && request.method === 'POST') {
      try { return await handleSubscribe(request, env); }
      catch (e) { return withCors(new Response('push error: ' + e.message, { status: 500 })); }
    }
    if (url.pathname === '/push/unsubscribe' && request.method === 'POST') {
      try { return await handleUnsubscribe(request, env); }
      catch (e) { return withCors(new Response('push error: ' + e.message, { status: 500 })); }
    }

    const mailMatch = url.pathname.match(/^\/m\/([^/]+)\/([^/]+)$/);
    if (mailMatch) {
      const [, room, slot] = mailMatch;
      if (!ROOM_RE.test(room) || !MAIL_SLOTS.has(slot)) {
        return withCors(new Response('bad room or slot', { status: 400 }));
      }
      const key = 'mail:' + room + ':' + slot;
      if (request.method === 'POST') {
        const body = await request.text();
        if (!body || body.length > MAX_MAIL_BODY) return withCors(new Response('invalid body', { status: 413 }));
        await env.SIGNAL.put(key, body, { expirationTtl: MAIL_TTL_SECONDS });
        return withCors(new Response('ok'));
      }
      if (request.method === 'GET') {
        const value = await env.SIGNAL.get(key);
        if (value === null) return withCors(new Response('', { status: 404 }));
        return withCors(new Response(value, { headers: { 'Content-Type': 'application/json' } }));
      }
      return withCors(new Response('method not allowed', { status: 405 }));
    }

    const match = url.pathname.match(/^\/r\/([^/]+)\/([^/]+)$/);
    if (!match) return withCors(new Response('not found', { status: 404 }));
    const [, room, slot] = match;
    if (!ROOM_RE.test(room) || !SLOTS.has(slot)) {
      return withCors(new Response('bad room or slot', { status: 400 }));
    }
    const key = room + ':' + slot;

    if (request.method === 'POST') {
      const body = await request.text();
      if (!body || body.length > MAX_BODY) {
        return withCors(new Response('invalid body', { status: 413 }));
      }
      await env.SIGNAL.put(key, body, { expirationTtl: TTL_SECONDS });
      return withCors(new Response('ok'));
    }

    if (request.method === 'GET') {
      const value = await env.SIGNAL.get(key);
      if (value === null) return withCors(new Response('', { status: 404 }));
      return withCors(new Response(value, { headers: { 'Content-Type': 'application/json' } }));
    }

    return withCors(new Response('method not allowed', { status: 405 }));
  },

  // Corre cada 15 minutos (ver wrangler.toml) y avisa a quien tenga una cita
  // vencida dentro de su lista de recordatorios.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env));
  },
};
