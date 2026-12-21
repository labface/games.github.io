// node --test test.mjs : the relay's rules, with an in-memory store
import test from 'node:test';
import assert from 'node:assert/strict';
import { onConnect, onDisconnect, onMessage, LIMITS } from './src/core.mjs';

function setup() {
  const conns = new Map(), hosts = new Map(), sent = [], cut = [];let total = 0;
  const store = {
    async isClosed() { return false },
    async members(room) { return [...conns.values()].filter(c => c.room === room).map(c => ({ cid: c.cid, pid: c.pid })) },
    async ipCount(ip) { return [...conns.values()].filter(c => c.ip === ip).length },
    async addTotal(d, max) { if (d > 0 && total >= max) return false; total += d; return true },
    async addConn(c) { conns.set(c.cid, c) }, async conn(cid) { return conns.get(cid) || null }, async delConn(c) { conns.delete(c.cid) },
    async host(r) { return hosts.get(r) || null },
    async setHost(r, cid, only) { if (!cid) { hosts.delete(r); return true } if (only && hosts.has(r)) return false; hosts.set(r, cid); return true },
  };
  const io = { async post(cid, b) { sent.push([cid, JSON.parse(b).t]); return 'ok' }, async cut(cid) { cut.push(cid) } };
  const cfg = { origins: ['https://labface.github.io'] };
  const join = (cid, id, ip = '1.1.1.' + cid, room = 'ABCD', origin = 'https://labface.github.io') => onConnect(store, { cid, room, id, ip, origin }, cfg);
  const say = (cid, m, now) => onMessage(store, io, cid, JSON.stringify(m), now);
  return { store, io, sent, cut, join, say };
}

test('connect checks', async () => {
  const s = setup();
  assert.equal((await s.join('1', 'aaa', 'x', 'ABCD', 'https://evil.example')).why, 'origin');
  assert.equal((await s.join('1', 'aaa', 'x', 'ABIO')).why, 'format');
  assert.equal((await s.join('1', 'AAA!')).why, 'format');
  assert.ok((await s.join('1', 'aaa')).ok);
  assert.equal((await s.join('2', 'aaa')).why, 'id taken');
  for (let i = 2; i <= LIMITS.perRoom; i++) assert.ok((await s.join(String(i), 'p' + i)).ok);
  assert.equal((await s.join('99', 'late')).why, 'room full');
  for (let i = 0; i < LIMITS.perIp; i++) assert.ok((await s.join('ip' + i, 'q' + i, '9.9.9.9', 'WXYZ')).ok);
  assert.equal((await s.join('ipx', 'qx', '9.9.9.9', 'WXYZ')).why, 'ip');
});

test('routing: host to all, guest to host only, to one', async () => {
  const s = setup();
  await s.join('h', 'host'); await s.join('g1', 'gone'); await s.join('g2', 'gtwo');
  assert.equal(await s.say('h', { t: 'lobby', from: 'host' }), 'ok: 2');
  s.sent.length = 0;
  assert.equal(await s.say('g1', { t: 'st', from: 'gone' }), 'ok: 1');
  assert.deepEqual(s.sent, [['h', 'st']]);
  assert.equal(await s.say('g1', { t: 'sig', from: 'gone', to: 'gtwo' }), 'ok: 1');
  assert.equal(await s.say('g1', { t: 'snap', from: 'gone' }), 'drop: not host');
  assert.equal(await s.say('g1', { t: 'st', from: 'host' }), 'drop: from');
  assert.equal(await s.say('g1', { t: 'nope', from: 'gone' }), 'drop: type');
  assert.equal(await s.say('g1', { t: 'ka', from: 'gone' }), 'ok: ka');
  assert.equal(await s.io.post && await onMessage(s.store, s.io, 'g1', 'x'.repeat(LIMITS.maxBytes + 1)), 'drop: size');
  await onDisconnect(s.store, 'h');
  assert.equal(await s.say('g2', { t: 'lobby', from: 'gtwo' }), 'ok: 1');   // a room with no host can be claimed again
});

test('rate limit drops, then cuts', async () => {
  const s = setup(); await s.join('r', 'rate'); await s.join('o', 'other');
  const out = []; for (let i = 0; i < LIMITS.burst + LIMITS.strikes + 5; i++) out.push(await s.say('r', { t: 'ping', from: 'rate' }, 1000));
  assert.ok(out.includes('drop: rate')); assert.ok(out.includes('cut: rate')); assert.equal(s.cut[0], 'r');
});
