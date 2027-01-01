import * as storage from './storage.mjs';
import { merge } from './merge.mjs';

// Dirección del buzón de señalización (Cloudflare Worker). Solo transporta
// el apretón de manos técnico de WebRTC; el diario viaja siempre directo
// entre los dos iPhones por el canal que se abre después.
const RELAY = 'https://juliapp-signal.cortese-federico-a2013.workers.dev';

// STUN ayuda a los dos iPhones a encontrarse directamente. Cuando eso no
// basta (routers que bloquean la conexión directa en un sentido, algo
// habitual con redes domésticas reales), TURN sirve de intermediario de
// resguardo: solo pasa bytes cifrados que no puede leer, nunca el diario
// en claro, y solo se usa cuando la conexión directa no es fiable. Las
// credenciales TURN se piden al buzón (que guarda la llave real) y
// caducan solas al cabo de una hora.
const FALLBACK_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
let iceServersCache = null;
let iceServersCacheAt = 0;
async function getIceServers() {
  const now = Date.now();
  if (iceServersCache && now - iceServersCacheAt < 30 * 60 * 1000) return iceServersCache;
  try {
    const resp = await fetch(RELAY + '/turn');
    if (!resp.ok) throw new Error('turn http ' + resp.status);
    const data = await resp.json();
    if (!data || !Array.isArray(data.iceServers)) throw new Error('turn payload');
    iceServersCache = data.iceServers;
    iceServersCacheAt = now;
    return iceServersCache;
  } catch {
    return FALLBACK_ICE_SERVERS;
  }
}
const RETRY_MS = 8000;
const POLL_MS = 2500;
const CHUNK_SIZE = 32000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let deviceId;
let peers = {}; // roomId -> { roomId, role, name, lastSyncAt, baseline, conflicts }
const runtime = {}; // roomId -> { pc, channel, connected, timer, lastOfferSessionId, lastAnswered }
const listeners = {};
export function on(event, handler) { (listeners[event] ??= []).push(handler); }
function emit(event, payload) { for (const h of listeners[event] || []) h(payload); }

// Recordatorio de citas, 24hs antes, por notificación push. El buzón solo
// recibe el "cuándo" de cada cita (un id y una fecha/hora) para poder avisar
// a tiempo; nunca el título, la nota ni el resto del diario. El aviso que
// llega al iPhone no trae texto (por eso mismo): hay que abrir JULIAPP para
// ver de qué cita se trata.
const VAPID_PUBLIC_KEY = 'BLBZ7xxnZsRZhUfnElD5n4MA-H34iB04ygDDJAtrliV45nv_tDJVcFfgAFvebRwSea40VvBii2SseBVyCH3tZtA';
const REMINDERS_KEY = 'remindersEnabled';
let remindersEnabledCache = false;

export function remindersEnabled() { return remindersEnabledCache; }
export function remindersSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
}
function urlBase64ToUint8Array(base64) {
  const padded = base64 + '='.repeat((4 - base64.length % 4) % 4);
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

export async function enableReminders() {
  if (!remindersSupported()) throw new Error('Este iPhone no admite recordatorios. Revisa que JULIAPP esté agregada a la pantalla de inicio.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('No diste permiso para avisos. Podés activarlo luego en Ajustes del iPhone, en Notificaciones.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) });
  remindersEnabledCache = true;
  await storage.putRaw(REMINDERS_KEY, true);
  await refreshReminders();
}

export async function disableReminders() {
  remindersEnabledCache = false;
  await storage.putRaw(REMINDERS_KEY, false);
  if (!remindersSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      try { await fetch(RELAY + '/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }); } catch {}
      await sub.unsubscribe();
    }
  } catch {}
}

function eventMoment(item) {
  const dt = new Date(item.date + 'T' + (item.time || '09:00') + ':00');
  return Number.isNaN(dt.getTime()) ? null : dt.getTime();
}

// Recalcula, a partir de las citas guardadas ahora mismo, a quién avisarle y
// cuándo, y se lo manda al buzón. Se llama después de guardar o de combinar
// con el otro iPhone, así cualquier cita nueva, editada o borrada (la haya
// creado este iPhone o el otro) queda reflejada.
export async function refreshReminders() {
  if (!remindersEnabledCache || !remindersSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    const state = await storage.load();
    const now = Date.now();
    const reminders = state.items
      .filter(i => i.kind === 'event' && !i.deleted)
      .map(i => ({ id: i.id, at: eventMoment(i) }))
      .filter(r => r.at !== null && r.at > now)
      .map(r => ({ id: r.id, remindAt: r.at - 24 * 3600 * 1000 }));
    await fetch(RELAY + '/push/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON(), reminders }),
    });
  } catch {}
}

// Mensajes en espera: si al guardar algo el otro iPhone tiene la app
// cerrada, WebRTC no tiene forma de conectar (hacen falta los dos a la vez).
// Por eso, además del canal directo, cada guardado deja también una copia
// cifrada en un casillero del buzón, y la app revisa ese casillero en
// cuanto se abre o vuelve a primer plano, antes de intentar nada más. La
// llave sale del propio código de emparejamiento (mailKey) y nunca pasa
// por el buzón: el buzón guarda bytes que no puede leer.
const roomKeys = new Map();
function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  return btoa(binary);
}
function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
async function getRoomKey(peer) {
  if (!peer.mailKey) return null;
  if (roomKeys.has(peer.roomId)) return roomKeys.get(peer.roomId);
  const raw = urlBase64ToUint8Array(peer.mailKey);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  roomKeys.set(peer.roomId, key);
  return key;
}
async function encryptForRoom(peer, obj) {
  const key = await getRoomKey(peer);
  if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.stringify({ iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(ct)) });
}
async function decryptForRoom(peer, payload) {
  const key = await getRoomKey(peer);
  if (!key) return null;
  const { iv, ct } = JSON.parse(payload);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(iv) }, key, base64ToBytes(ct));
  return JSON.parse(new TextDecoder().decode(plain));
}
const mySlot = peer => peer.role === 'offerer' ? 'offerer' : 'answerer';
const peerSlot = peer => peer.role === 'offerer' ? 'answerer' : 'offerer';

async function mailboxPush(roomId) {
  const peer = peers[roomId];
  if (!peer || !peer.mailKey) return;
  try {
    const state = await storage.load();
    const body = await encryptForRoom(peer, { profile: state.profile, items: state.items, updatedAt: Date.now() });
    if (!body) return;
    await fetch(RELAY + '/m/' + roomId + '/' + mySlot(peer), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  } catch { /* sin red ahora mismo; se reintenta en el próximo guardado */ }
}

async function mailboxPull(roomId) {
  const peer = peers[roomId];
  if (!peer || !peer.mailKey) return;
  try {
    const res = await fetch(RELAY + '/m/' + roomId + '/' + peerSlot(peer));
    if (!res.ok) return;
    const body = await res.text();
    if (!body) return;
    const remote = await decryptForRoom(peer, body);
    if (!remote || !Number.isFinite(remote.updatedAt)) return;
    if (peer.mailboxSeenAt && remote.updatedAt <= peer.mailboxSeenAt) return; // ya lo habíamos aplicado
    const localState = await storage.load();
    peer.mailboxSeenAt = remote.updatedAt;
    await applyMerge(roomId, localState, remote);
  } catch { /* sin red ahora mismo; se reintenta cuando vuelva a haber */ }
}

async function relay(method, roomId, slot, body) {
  const url = RELAY + '/r/' + roomId + '/' + slot;
  const res = await fetch(url, body === undefined
    ? { method }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('relay-error');
  return method === 'GET' ? res.json() : null;
}

async function savePeers() { await storage.putRaw('peers', peers); }

export async function init() {
  deviceId = await storage.getRaw('deviceId');
  if (!deviceId) { deviceId = crypto.randomUUID(); await storage.putRaw('deviceId', deviceId); }
  peers = (await storage.getRaw('peers')) || {};
  remindersEnabledCache = !!(await storage.getRaw(REMINDERS_KEY));
  if (remindersEnabledCache) refreshReminders().catch(() => {});
  // Antes de intentar nada más, revisa si el otro iPhone dejó cambios
  // mientras esta app estaba cerrada, y los aplica.
  for (const roomId of Object.keys(peers)) { await mailboxPull(roomId); startLoop(roomId); }
}

export function getPeersStatus() {
  return Object.values(peers).map(p => ({
    roomId: p.roomId, name: p.name || '', lastSyncAt: p.lastSyncAt || null,
    connected: !!runtime[p.roomId]?.connected,
    conflicts: (p.conflicts || []).length,
  }));
}

export async function startPairingAsHost() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const roomId = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  // Llave del casillero de mensajes en espera (ver "mailboxPush/mailboxPull"
  // más abajo): nace acá y viaja solo dentro del código QR, nunca al buzón,
  // así el buzón guarda bytes que no puede leer ni aunque quisiera.
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const mailKey = btoa(String.fromCharCode(...keyBytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  peers[roomId] = { roomId, role: 'offerer', name: '', lastSyncAt: null, baseline: [], conflicts: [], mailKey };
  await savePeers();
  startLoop(roomId);
  return { roomId, qrText: 'JULIAPP-SYNC-1:' + roomId + ':' + mailKey };
}

export async function pairFromCode(text) {
  const match = /^JULIAPP-SYNC-1:([A-Za-z0-9_-]{16,64}):([A-Za-z0-9_-]{32,64})$/.exec(String(text || '').trim());
  if (!match) throw new Error('Ese código no es de JULIAPP. Pide que te muestren el suyo de nuevo.');
  const [, roomId, mailKey] = match;
  if (peers[roomId]) return; // ya emparejado
  peers[roomId] = { roomId, role: 'answerer', name: '', lastSyncAt: null, baseline: [], conflicts: [], mailKey };
  await savePeers();
  startLoop(roomId);
}

export async function unlink(roomId) {
  stopLoop(roomId);
  delete peers[roomId];
  await savePeers();
  emit('status');
}

export function getConflicts() {
  const all = [];
  for (const p of Object.values(peers)) for (const c of p.conflicts || []) all.push({ roomId: p.roomId, ...c });
  return all;
}

export async function resolveConflict(roomId, conflictId, which) {
  const peer = peers[roomId];
  if (!peer) return;
  const conflict = (peer.conflicts || []).find(c => c.id === conflictId);
  if (!conflict) return;
  const chosen = which === 'remote' ? conflict.remote : conflict.local;
  let state = await storage.load();
  state = storage.applyResolution(state, chosen);
  await storage.save(state);
  peer.conflicts = peer.conflicts.filter(c => c.id !== conflictId);
  peer.baseline = [...peer.baseline.filter(b => b.id !== conflictId), chosen];
  await savePeers();
  emit('applied');
  emit('status');
  pushToConnected();
  refreshReminders().catch(() => {});
}

function requestState(roomId) {
  const rt = runtime[roomId];
  if (rt?.connected && rt.channel?.readyState === 'open') {
    try { rt.channel.send(JSON.stringify({ t: 'request-state' })); } catch {}
  }
}

// Empuja el estado actual a todos los iPhones ya conectados y de paso les
// pide el suyo, para que cada guardado deje los dos diarios iguales (no solo
// que el otro reciba esto, sino que nosotros recibamos también lo que el
// otro tenga); a los que no están conectados, intenta conectar.
export function pushToConnected() {
  for (const roomId of Object.keys(peers)) {
    const rt = runtime[roomId];
    if (rt?.connected && rt.channel) { sendFullState(roomId, rt.channel); requestState(roomId); }
    mailboxPush(roomId);
  }
}

export function syncNow() {
  for (const roomId of Object.keys(peers)) {
    const rt = runtime[roomId];
    if (rt?.connected && rt.channel) { sendFullState(roomId, rt.channel); requestState(roomId); }
    else attemptConnect(roomId);
    mailboxPull(roomId);
    mailboxPush(roomId);
  }
}

// Se llama cada vez que la app vuelve a primer plano. En iPhone, al pasar
// la app a segundo plano (bloquear pantalla, cambiar de app) la conexión
// WebRTC puede morir sin avisar y los temporizadores se congelan; sin esto,
// al reabrir JULIAPP podíamos quedarnos creyendo por error que seguíamos
// conectados, esperando hasta 8 segundos (el próximo tic del temporizador)
// para darnos cuenta y reintentar.
export function resumeSync() {
  for (const roomId of Object.keys(peers)) checkConnection(roomId);
  syncNow();
}

// Si el canal se cayó sin avisar (el teléfono se alejó, cambió de red, se
// bloqueó la pantalla...), lo notamos aquí y dejamos que el bucle de
// reintento vuelva a conectar, en vez de quedarnos creyendo por error que
// seguimos sincronizados.
function markDisconnected(roomId) {
  const rt = runtime[roomId];
  if (rt && rt.connected) { rt.connected = false; emit('status'); }
}

function startLoop(roomId) {
  stopLoop(roomId);
  const rt = { pc: null, channel: null, connected: false, lastOfferSessionId: null, lastSeenOfferId: null };
  runtime[roomId] = rt;
  rt.timer = setInterval(() => checkConnection(roomId), RETRY_MS);
  attemptConnect(roomId);
}

// Se ejecuta cada pocos segundos para cada iPhone vinculado.
function checkConnection(roomId) {
  const rt = runtime[roomId];
  const peer = peers[roomId];
  if (!rt || !peer) return;
  const badChannel = rt.connected && rt.channel && rt.channel.readyState !== 'open';
  const badPc = rt.connected && rt.pc && ['disconnected', 'failed', 'closed'].includes(rt.pc.connectionState);
  if (badChannel || badPc) markDisconnected(roomId);
  if (!rt.connected) { attemptConnect(roomId); return; }
  // El que escaneó el código (role "answerer") sigue comprobando si llegó
  // una oferta nueva incluso creyéndose ya conectado: si el otro teléfono
  // notó antes que nosotros que la conexión se había caído y ya reinició
  // la suya, si no hiciéramos esto nos quedaríamos esperando para siempre
  // sin enterarnos de que hay una conexión nueva esperando respuesta.
  if (peer.role === 'answerer') checkForFreshOffer(roomId);
}

async function checkForFreshOffer(roomId) {
  const rt = runtime[roomId];
  if (!rt || rt.connecting) return;
  rt.connecting = true;
  try { await connectAsAnswerer(roomId); } catch { /* se reintenta en el próximo ciclo */ }
  finally { if (runtime[roomId]) runtime[roomId].connecting = false; }
}
function stopLoop(roomId) {
  const rt = runtime[roomId];
  if (!rt) return;
  clearInterval(rt.timer);
  try { rt.channel?.close(); } catch {}
  try { rt.pc?.close(); } catch {}
  delete runtime[roomId];
}

async function waitIceComplete(pc) {
  if (pc.iceGatheringState === 'complete') return;
  await Promise.race([
    new Promise(resolve => {
      pc.addEventListener('icegatheringstatechange', function handler() {
        if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', handler); resolve(); }
      });
    }),
    sleep(5000),
  ]);
}

async function attemptConnect(roomId) {
  const peer = peers[roomId];
  const rt = runtime[roomId];
  if (!peer || !rt || rt.connecting || rt.connected) return;
  rt.connecting = true;
  try {
    if (peer.role === 'offerer') await connectAsOfferer(roomId);
    else await connectAsAnswerer(roomId);
  } catch { /* se reintenta en el próximo ciclo */ }
  finally { if (runtime[roomId]) runtime[roomId].connecting = false; }
}

async function connectAsOfferer(roomId) {
  const rt = runtime[roomId];
  try { rt.pc?.close(); } catch {}
  const pc = new RTCPeerConnection({ iceServers: await getIceServers() });
  const channel = pc.createDataChannel('sync');
  wireChannel(roomId, pc, channel);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitIceComplete(pc);
  const sessionId = crypto.randomUUID();
  rt.pc = pc;
  await relay('POST', roomId, 'offer', { sessionId, sdp: pc.localDescription.sdp });
  for (let i = 0; i < 6 && runtime[roomId] && !rt.connected; i++) {
    await sleep(POLL_MS);
    const answer = await relay('GET', roomId, 'answer');
    if (answer && answer.sessionId === sessionId && !pc.currentRemoteDescription) {
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      break;
    }
  }
}

async function connectAsAnswerer(roomId) {
  const rt = runtime[roomId];
  const offer = await relay('GET', roomId, 'offer');
  if (!offer || offer.sessionId === rt.lastSeenOfferId) return;
  rt.lastSeenOfferId = offer.sessionId;
  try { rt.pc?.close(); } catch {}
  const pc = new RTCPeerConnection({ iceServers: await getIceServers() });
  pc.addEventListener('datachannel', e => wireChannel(roomId, pc, e.channel));
  await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  await waitIceComplete(pc);
  rt.pc = pc;
  await relay('POST', roomId, 'answer', { sessionId: offer.sessionId, sdp: pc.localDescription.sdp });
}

function wireChannel(roomId, pc, channel) {
  const rt = runtime[roomId];
  if (!rt) { try { pc.close(); } catch {} return; }
  rt.channel = channel;
  let incoming = null;
  channel.addEventListener('open', async () => {
    rt.connected = true;
    emit('status');
    await sendFullState(roomId, channel);
  });
  channel.addEventListener('close', () => { if (runtime[roomId]) { runtime[roomId].connected = false; emit('status'); } });
  channel.addEventListener('error', () => { try { pc.close(); } catch {} });
  channel.addEventListener('message', async e => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.t === 'request-state') { sendFullState(roomId, channel); return; }
    if (msg.t !== 'state') return;
    // "x" identifica cada envío completo. Sin esto, si un envío se cortaba a
    // mitad de camino (se cae la conexión con fotos grandes de por medio) y
    // después se reintentaba con la misma cantidad de partes, nos quedábamos
    // mezclando pedazos del intento viejo con el nuevo y nunca se terminaba
    // de armar: parecía "conectado" para siempre pero sin sincronizar.
    if (!incoming || incoming.xferId !== msg.x) incoming = { xferId: msg.x, parts: new Array(msg.total), received: 0 };
    if (incoming.parts[msg.i] === undefined) incoming.received++;
    incoming.parts[msg.i] = msg.part;
    if (incoming.received === msg.total) {
      const remoteState = JSON.parse(incoming.parts.join(''));
      incoming = null;
      try { await handleRemoteState(roomId, remoteState); }
      catch (err) { console.error('JULIAPP: no se pudo aplicar lo recibido', err); }
    }
  });
}

async function sendFullState(roomId, channel) {
  const state = await storage.load();
  const payload = JSON.stringify({ profile: state.profile, items: state.items });
  const total = Math.max(1, Math.ceil(payload.length / CHUNK_SIZE));
  const xferId = crypto.randomUUID();
  for (let i = 0; i < total; i++) {
    if (channel.readyState !== 'open') { markDisconnected(roomId); return; }
    while (channel.bufferedAmount > 1_000_000) await sleep(30);
    try {
      channel.send(JSON.stringify({ t: 'state', x: xferId, i, total, part: payload.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) }));
    } catch {
      markDisconnected(roomId);
      return;
    }
  }
}

async function handleRemoteState(roomId, remoteState) {
  const peer = peers[roomId];
  if (!peer) return;
  const localState = await storage.load();
  const firstEver = !peer.baseline || peer.baseline.length === 0;
  await applyMerge(roomId, localState, remoteState);
  if (firstEver) emit('first-merged');
}

async function applyMerge(roomId, localState, remoteState) {
  const peer = peers[roomId];
  const result = merge(localState, remoteState, peer.baseline || [], { hostWins: peer.role === 'offerer' });
  await storage.save({ profile: result.profile, items: result.items });
  peer.baseline = result.baseline;
  peer.lastSyncAt = Date.now();
  peer.conflicts = result.conflicts;
  await savePeers();
  emit('applied');
  emit('status');
  if (result.conflicts.length) emit('conflicts');
  refreshReminders().catch(() => {});
}
