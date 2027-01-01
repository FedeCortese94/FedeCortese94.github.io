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
  for (const roomId of Object.keys(peers)) startLoop(roomId);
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
  peers[roomId] = { roomId, role: 'offerer', name: '', lastSyncAt: null, baseline: [], conflicts: [] };
  await savePeers();
  startLoop(roomId);
  return { roomId, qrText: 'JULIAPP-SYNC-1:' + roomId };
}

export async function pairFromCode(text) {
  const match = /^JULIAPP-SYNC-1:([A-Za-z0-9_-]{16,64})$/.exec(String(text || '').trim());
  if (!match) throw new Error('Ese código no es de JULIAPP. Pide que te muestren el suyo de nuevo.');
  const roomId = match[1];
  if (peers[roomId]) return; // ya emparejado
  peers[roomId] = { roomId, role: 'answerer', name: '', lastSyncAt: null, baseline: [], conflicts: [] };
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
  }
}

export function syncNow() {
  for (const roomId of Object.keys(peers)) {
    const rt = runtime[roomId];
    if (rt?.connected && rt.channel) { sendFullState(roomId, rt.channel); requestState(roomId); }
    else attemptConnect(roomId);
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
}
