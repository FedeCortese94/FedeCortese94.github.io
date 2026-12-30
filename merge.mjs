// Fusión a tres bandas (local, remoto, última versión en la que ambos
// coincidieron) para combinar el diario de dos iPhones emparejados.
// El perfil se trata como un registro más, con id fijo 'profile'. Un
// registro "borrado" sigue existiendo como papelera (deleted:true) para
// poder distinguir "nunca existió" de "se borró".

function toRecords(state) {
  const profileRecord = state.profile ? { id: 'profile', kind: 'profile', ...state.profile } : null;
  return profileRecord ? [profileRecord, ...state.items] : [...state.items];
}
function fromRecords(records) {
  const profileRecord = records.find(r => r.id === 'profile');
  const items = records.filter(r => r.id !== 'profile');
  if (!profileRecord) return { profile: null, items };
  const { id, kind, ...profile } = profileRecord;
  return { profile, items };
}
function sameContent(a, b) {
  if (!a || !b) return a === b;
  const { updatedAt: _a, ...restA } = a;
  const { updatedAt: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

// baselineRecords: lista plana (como toRecords) de la última fusión acordada
// con este mismo compañero. Vacía la primera vez que se sincroniza con él.
//
// hostWins: este iPhone es el que mostró el código QR (el diario central).
// Solo importa para un id que todavía no tiene "base" (nunca se puso de acuerdo
// antes sobre ese registro): ahí, en vez de marcarlo como conflicto, gana
// el lado central. Un conflicto real -el mismo registro, ya sincronizado
// antes, editado distinto en los dos desde entonces- se sigue marcando
// igual que siempre, para resolverlo a mano.
export function merge(localState, remoteState, baselineRecords = [], { hostWins = null } = {}) {
  const byId = new Map();
  for (const r of toRecords(localState)) byId.set(r.id, { local: r });
  for (const r of toRecords(remoteState)) {
    const entry = byId.get(r.id) || {};
    entry.remote = r;
    byId.set(r.id, entry);
  }
  for (const r of baselineRecords) {
    const entry = byId.get(r.id) || {};
    entry.base = r;
    byId.set(r.id, entry);
  }

  const merged = [];
  const conflicts = [];
  const newBaseline = [];

  for (const [id, { local, remote, base }] of byId) {
    if (!remote) { merged.push(local); newBaseline.push(local); continue; }
    if (!local) { merged.push(remote); newBaseline.push(remote); continue; }
    if (sameContent(local, remote)) {
      const winner = (local.updatedAt ?? 0) >= (remote.updatedAt ?? 0) ? local : remote;
      merged.push(winner); newBaseline.push(winner); continue;
    }
    const localChanged = !sameContent(local, base);
    const remoteChanged = !sameContent(remote, base);
    if (localChanged && !remoteChanged) { merged.push(local); newBaseline.push(local); continue; }
    if (remoteChanged && !localChanged) { merged.push(remote); newBaseline.push(remote); continue; }
    if (!base && hostWins !== null) {
      // Primera vez que este id aparece en los dos diarios: no es un
      // conflicto de edición, es que todavía no se habían conocido. Gana
      // el diario central (el que mostró el QR), sin marcar nada.
      const winner = hostWins ? local : remote;
      merged.push(winner); newBaseline.push(winner); continue;
    }
    // Los dos cambiaron de forma distinta desde la última vez que coincidieron: conflicto.
    conflicts.push({ id, kind: local.kind ?? remote.kind, local, remote });
    merged.push(local); // de momento se conserva la versión local, hasta que decidas
    if (base) newBaseline.push(base); // no avanzamos la base: se seguirá marcando como conflicto
  }

  return { ...fromRecords(merged), conflicts, baseline: newBaseline };
}
