// OverTake relay: the rules, apart from AWS. handler.mjs runs them on API Gateway + DynamoDB;
// dev/server.mjs runs them on a local WebSocket server with an in-memory store.
//
// The game (OverTake.html, netLink) opens  <relay>?room=ABCD&id=abc123  and sends JSON messages
// {t, from, to?, ...}. The relay passes each one on within the room:
//   to set      -> that one player only
//   from host   -> every other player
//   from guest  -> the host only (guests ignore everyone but the host)
// With peer-to-peer, most race traffic goes browser to browser and the relay only carries
// 'sig' (WebRTC set-up) messages, 'ka' keep-alives and the traffic of players who can't connect directly.

export const LIMITS = {
  perRoom: 8,            // the game's NET.MAX
  perIp: 4,              // open connections from one address
  total: 400,            // open connections in all (50 full rooms)
  maxBytes: 16384,       // largest real message is ~13.7 KB (a full snapshot)
  rate: 40,              // messages a second per connection (the host sends ~20, a guest ~30)
  burst: 60,
  strikes: 200,          // messages dropped for rate before the connection is cut
};

export const ROOM_RE = /^[A-HJ-NP-Z]{4}$/;   // netCode(): 4 of A-Z without I and O
export const ID_RE = /^[a-z0-9]{1,12}$/;      // NET.id: Math.random().toString(36).slice(2,10)
const TYPES = new Set(['hello', 'bye', 'lobby', 'start', 'snap', 'ev', 'st', 'act', 'ping', 'full', 'sig', 'ka']);
const HOST_ONLY = new Set(['lobby', 'start', 'snap', 'ev', 'full']);

export function originAllowed(origin, allowList) {
  if (!origin) return false;
  return allowList.some(a => a.endsWith('*') ? origin.startsWith(a.slice(0, -1)) : origin === a);
}

// $connect. Returns {ok:true} or {ok:false, status, why}.
export async function onConnect(store, { cid, room, id, ip, origin }, cfg) {
  if (await store.isClosed()) return { ok: false, status: 503, why: 'closed' };
  if (!originAllowed(origin, cfg.origins)) return { ok: false, status: 403, why: 'origin' };
  if (!ROOM_RE.test(room || '') || !ID_RE.test(id || '')) return { ok: false, status: 400, why: 'format' };
  const members = await store.members(room);
  if (members.length >= LIMITS.perRoom) return { ok: false, status: 403, why: 'room full' };
  if (members.some(m => m.pid === id)) return { ok: false, status: 409, why: 'id taken' };
  if (await store.ipCount(ip) >= LIMITS.perIp) return { ok: false, status: 429, why: 'ip' };
  if (!(await store.addTotal(1, LIMITS.total))) return { ok: false, status: 503, why: 'busy' };
  await store.addConn({ cid, room, pid: id, ip });
  return { ok: true };
}

export async function onDisconnect(store, cid) {
  const c = await store.conn(cid);
  if (!c) return;
  await store.delConn(c);
  await store.addTotal(-1);
  if ((await store.host(c.room)) === cid) await store.setHost(c.room, null);
}

const buckets = new Map();   // cid -> {tok, at, strikes}; per warm Lambda, so approximate
function allow(cid, now) {
  let b = buckets.get(cid);
  if (!b) { b = { tok: LIMITS.burst, at: now, strikes: 0 }; buckets.set(cid, b); if (buckets.size > 5000) buckets.clear(); }
  b.tok = Math.min(LIMITS.burst, b.tok + (now - b.at) / 1000 * LIMITS.rate); b.at = now;
  if (b.tok >= 1) { b.tok -= 1; return 'ok' }
  return ++b.strikes > LIMITS.strikes ? 'cut' : 'drop';
}

// $default. io = {post(cid, body) -> 'ok'|'gone', cut(cid)}
export async function onMessage(store, io, cid, body, now = Date.now()) {
  const r = allow(cid, now);
  if (r === 'cut') { await io.cut(cid); return 'cut: rate' }
  if (r === 'drop') return 'drop: rate';
  if (typeof body !== 'string' || body.length > LIMITS.maxBytes) return 'drop: size';
  let m; try { m = JSON.parse(body) } catch { return 'drop: json' }
  if (!m || typeof m !== 'object' || Array.isArray(m) || !TYPES.has(m.t)) return 'drop: type';
  const me = await store.conn(cid);
  if (!me) { await io.cut(cid); return 'cut: unknown' }
  if (m.from !== me.pid) return 'drop: from';
  if (m.t === 'ka') return 'ok: ka';
  if (m.to !== undefined && (typeof m.to !== 'string' || !ID_RE.test(m.to))) return 'drop: to';
  if (m.t === 'sig' && !m.to) return 'drop: sig';

  let hostCid = await store.host(me.room);
  if (HOST_ONLY.has(m.t)) {
    if (!hostCid && m.t === 'lobby') { if (await store.setHost(me.room, cid, true)) hostCid = cid; else hostCid = await store.host(me.room) }
    if (hostCid !== cid) return 'drop: not host';
  }
  const members = (await store.members(me.room)).filter(x => x.cid !== cid);
  let to;
  if (m.to) to = members.filter(x => x.pid === m.to);
  else if (hostCid === cid || !hostCid) to = members;
  else to = members.filter(x => x.cid === hostCid);
  for (const x of to) if ((await io.post(x.cid, body)) === 'gone') await onDisconnect(store, x.cid);
  return 'ok: ' + to.length;
}
