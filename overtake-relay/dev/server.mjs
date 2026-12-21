// A local stand-in for the AWS relay: the same rules (../src/core.mjs) on a plain WebSocket server,
// with an in-memory store. Also serves the game, so both tabs share an origin.
//   cd relay/dev && npm install && node server.mjs        then open http://localhost:8787/?relay=ws://localhost:8787
// Add &p2p=0 to the page address to force everything through the relay.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { onConnect, onDisconnect, onMessage } from '../src/core.mjs';

const PORT = +process.env.PORT || 8787;
// the game: beside the relay folder on Matt's Mac, or in games/overtake/ in the site repo
const GAME = ['../../OverTake.html', '../../games/overtake/index.html'].map(f => new URL(f, import.meta.url)).find(existsSync);
const conns = new Map(), hosts = new Map(), socks = new Map();
let total = 0, n = 0;
const stats = {};
const store = {
  async isClosed() { return false },
  async members(room) { return [...conns.values()].filter(c => c.room === room).map(c => ({ cid: c.cid, pid: c.pid })) },
  async ipCount(ip) { return [...conns.values()].filter(c => c.ip === ip).length },
  async addTotal(d, max) { if (d > 0 && total >= max) return false; total += d; return true },
  async addConn(c) { conns.set(c.cid, c) },
  async conn(cid) { return conns.get(cid) || null },
  async delConn(c) { conns.delete(c.cid) },
  async host(room) { return hosts.get(room) || null },
  async setHost(room, cid, onlyIfNone) { if (!cid) { hosts.delete(room); return true } if (onlyIfNone && hosts.has(room)) return false; hosts.set(room, cid); return true },
};
const io = {
  async post(cid, body) { const s = socks.get(cid); if (!s || s.readyState !== 1) return 'gone'; s.send(body); return 'ok' },
  async cut(cid) { socks.get(cid)?.close() },
};

const http = createServer((req, res) => {
  if (req.url.startsWith('/stats')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(stats)); return }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(readFileSync(GAME));
});
const wss = new WebSocketServer({ server: http });
wss.on('connection', async (ws, req) => {
  const u = new URL(req.url, 'http://x'), cid = 'c' + (++n);
  const r = await onConnect(store, { cid, room: u.searchParams.get('room'), id: u.searchParams.get('id'), ip: req.socket.remoteAddress, origin: req.headers.origin },
    { origins: (process.env.ORIGINS || 'http://localhost:*').split(',') });
  if (!r.ok) { console.log('reject', r.why); ws.close(1008, r.why); return }
  socks.set(cid, ws);
  ws.on('message', async d => {
    const body = d.toString();
    let t = '?'; try { t = JSON.parse(body).t } catch { }
    const s = stats[t] ||= { n: 0, bytes: 0 }; s.n++; s.bytes += body.length;
    const out = await onMessage(store, io, cid, body);
    if (!out.startsWith('ok')) console.log(cid, t, out);
  });
  ws.on('close', async () => { socks.delete(cid); await onDisconnect(store, cid) });
});
http.listen(PORT, () => console.log(`relay + game on http://localhost:${PORT}/?relay=ws://localhost:${PORT}`));
