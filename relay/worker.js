// Buzón mínimo para que dos iPhones emparejados se encuentren y abran una
// conexión WebRTC directa entre ellos. Solo guarda, unos segundos, los
// mensajes técnicos de conexión (oferta/respuesta WebRTC) de una "sala"
// identificada por un id aleatorio que solo conocen los dos teléfonos
// emparejados. Nunca ve ni guarda nada del diario, las fotos ni el perfil:
// eso viaja siempre directo entre los dos teléfonos por el canal WebRTC.

const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SLOTS = new Set(['offer', 'answer']);
const MAX_BODY = 200000;
const TTL_SECONDS = 180;

function withCors(res) {
  res.headers.set('Access-Control-Allow-Origin', '*');
  res.headers.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }));

    const url = new URL(request.url);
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
};
