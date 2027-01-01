const DB_NAME = 'juliapp';
const STORE = 'local';
const KEY = 'diary';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
let dbPromise;
const db = () => dbPromise ??= openDb();

export async function load() {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE).objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve(req.result || { profile: null, items: [] });
    req.onerror = () => reject(req.error);
  });
}
export async function save(state) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(state, KEY);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}
export async function getRaw(key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function putRaw(key, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

const fail = message => { throw new Error(message); };
const check = (valid, message) => { if (!valid) fail(message); };
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const isTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const isInstant = value => Number.isInteger(value) && value > 0 && value <= Date.now() + 60000;
const todayMax = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
function weight(value) {
  check(Number.isFinite(value) && value >= 1 && value <= 100000 && Number.isInteger(value),
    'Indica el peso en gramos enteros, entre 1 y 100 000.');
  return value;
}
function heightMm(value) {
  check(Number.isFinite(value) && value >= 50 && value <= 2000 && Number.isInteger(value),
    'Indica la altura en milímetros enteros, entre 50 y 2000.');
  return value;
}
function checkPhoto(photo) {
  check(typeof photo === 'string' && photo.length > 8, 'Selecciona una imagen válida.');
  let bytes;
  try { bytes = atob(photo.slice(0, 8)); } catch { fail('Selecciona una imagen válida.'); }
  check(bytes.length >= 3 && bytes.charCodeAt(0) === 255 && bytes.charCodeAt(1) === 216 && bytes.charCodeAt(2) === 255,
    'Selecciona una imagen válida.');
}
function checkOverlap(items, id, start, end) {
  check(isInstant(start) && (end === null || (isInstant(end) && end > start)), 'Revisa las horas de sueño.');
  const overlap = items.some(s => s.kind === 'sleep' && !s.deleted && s.id !== id && s.start < (end ?? Infinity) && start < (s.end ?? Infinity));
  if (overlap) fail('Ya hay un sueño registrado en ese horario.');
}
const without = (state, id) => state.items.filter(i => i.id !== id);
const findItem = (state, id) => state.items.find(i => i.id === id && !i.deleted);
const stamp = item => ({ ...item, updatedAt: Date.now() });

export function commit(state, input) {
  switch (input.action) {
    case 'profile': {
      const name = clean(input.name, 60);
      check(name && isDate(input.birth) && input.birth <= todayMax(), 'Indica un nombre y una fecha de nacimiento válidos.');
      check(isTime(input.bedtime), 'Revisa la hora habitual.');
      const birthTime = input.birthTime || '';
      check(!birthTime || isTime(birthTime), 'Revisa la hora de nacimiento.');
      const birthWeight = input.birthWeight === '' || input.birthWeight == null ? null : weight(Number(input.birthWeight));
      return { ...state, profile: { name, birth: input.birth, bedtime: input.bedtime, birthTime, birthWeight, updatedAt: Date.now() } };
    }
    case 'start': {
      check(['nap', 'night'].includes(input.type), 'Tipo de sueño inválido.');
      check(!state.items.some(s => s.kind === 'sleep' && !s.deleted && s.end === null), 'Ya hay un sueño en curso. Registra primero el despertar.');
      const id = crypto.randomUUID();
      const start = Date.now();
      checkOverlap(state.items, id, start, null);
      return { ...state, items: [...state.items, stamp({ id, kind: 'sleep', type: input.type, start, end: null })] };
    }
    case 'stop': {
      const current = findItem(state, input.id);
      check(current?.kind === 'sleep' && current.end === null, 'Ese sueño no está en curso.');
      const end = Math.max(Date.now(), current.start + 1);
      return { ...state, items: [...without(state, input.id), stamp({ ...current, end })] };
    }
    case 'wake': {
      const id = crypto.randomUUID();
      return { ...state, items: [...state.items, stamp({ id, kind: 'wake', time: Date.now() })] };
    }
    case 'sleep': {
      const id = input.id || crypto.randomUUID();
      if (input.id) check(findItem(state, id)?.kind === 'sleep', 'Sueño no encontrado.');
      check(['nap', 'night'].includes(input.type), 'Tipo de sueño inválido.');
      const items = without(state, id);
      checkOverlap(items, id, input.start, input.end ?? null);
      items.push(stamp({ id, kind: 'sleep', type: input.type, start: input.start, end: input.end ?? null }));
      return { ...state, items };
    }
    case 'weight': {
      const id = input.id || crypto.randomUUID();
      if (input.id) check(findItem(state, id)?.kind === 'weight', 'Pesaje no encontrado.');
      check(isDate(input.date) && input.date <= todayMax(), 'Revisa la fecha del pesaje.');
      const items = without(state, id);
      items.push(stamp({ id, kind: 'weight', date: input.date, grams: weight(Number(input.grams)), note: clean(input.note, 500) }));
      return { ...state, items };
    }
    case 'height': {
      const id = input.id || crypto.randomUUID();
      if (input.id) check(findItem(state, id)?.kind === 'height', 'Medición no encontrada.');
      check(isDate(input.date) && input.date <= todayMax(), 'Revisa la fecha de la medición.');
      const items = without(state, id);
      items.push(stamp({ id, kind: 'height', date: input.date, mm: heightMm(Number(input.mm)), note: clean(input.note, 500) }));
      return { ...state, items };
    }
    case 'event': {
      const id = input.id || crypto.randomUUID();
      if (input.id) check(findItem(state, id)?.kind === 'event', 'Cita no encontrada.');
      const title = clean(input.title, 120);
      check(title && isDate(input.date) && (!input.time || isTime(input.time)), 'Revisa el título, la fecha y la hora.');
      const items = without(state, id);
      items.push(stamp({ id, kind: 'event', title, date: input.date, time: input.time || '', note: clean(input.note, 500) }));
      return { ...state, items };
    }
    case 'memory': {
      const id = input.id || crypto.randomUUID();
      const previous = input.id ? findItem(state, id) : null;
      if (input.id) check(previous?.kind === 'memory', 'Recuerdo no encontrado.');
      const title = clean(input.title, 120);
      check(title, 'Escribe un título para el recuerdo.');
      check(isDate(input.date), 'Revisa la fecha de la foto.');
      const photo = input.photo || previous?.photo;
      checkPhoto(photo);
      const items = without(state, id);
      items.push(stamp({ id, kind: 'memory', title, date: input.date, note: clean(input.note, 500), photo }));
      return { ...state, items };
    }
    case 'month': {
      check(Number.isInteger(input.month) && input.month >= 1 && input.month <= 12, 'Selecciona un mes válido.');
      const id = 'month-' + input.month;
      const previous = findItem(state, id);
      check(isDate(input.date), 'Revisa la fecha de la foto.');
      const photo = input.photo || previous?.photo;
      checkPhoto(photo);
      const items = without(state, id);
      items.push(stamp({ id, kind: 'month', month: input.month, date: input.date, note: clean(input.note, 500), photo }));
      return { ...state, items };
    }
    case 'quick': {
      check(['bottle', 'poop', 'pee'].includes(input.type), 'Tipo de registro inválido.');
      const id = input.id || crypto.randomUUID();
      if (input.id) check(findItem(state, id)?.kind === 'quick', 'Registro no encontrado.');
      const time = input.time ?? Date.now();
      check(isInstant(time), 'Revisa la hora del registro.');
      const items = without(state, id);
      items.push(stamp({ id, kind: 'quick', type: input.type, time, note: clean(input.note, 500) }));
      return { ...state, items };
    }
    case 'delete': {
      const current = findItem(state, input.id);
      if (!current) return state;
      return { ...state, items: [...without(state, input.id), stamp({ ...current, deleted: true, deletedAt: Date.now() })] };
    }
    default: fail('Acción desconocida.');
  }
}

export function summarize(state) {
  const count = kind => state.items.filter(i => i.kind === kind && !i.deleted).length;
  return {
    profile: state.profile?.name || null,
    sleep: count('sleep'), wake: count('wake'), weight: count('weight'), height: count('height'),
    event: count('event'), memory: count('memory'), month: count('month'), quick: count('quick'),
  };
}
// Aplica la versión elegida por la persona al resolver un conflicto de
// sincronización (record puede ser un item con su id, o el perfil con id 'profile').
export function applyResolution(state, record) {
  if (record.id === 'profile') {
    const { id, kind, ...profile } = record;
    return { ...state, profile: { ...profile, updatedAt: Date.now() } };
  }
  return { ...state, items: [...state.items.filter(i => i.id !== record.id), { ...record, updatedAt: Date.now() }] };
}
export function validBackup(value) {
  return value && typeof value === 'object' && Array.isArray(value.items) &&
    (value.profile === null || typeof value.profile === 'object');
}
