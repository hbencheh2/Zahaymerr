// Web server: rooms, live updates (server-sent events) and moves. No dependencies.
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomBytes, randomInt } = require('crypto');
const { Game, GameError } = require('./game');

const PORT = process.env.PORT || 3000;
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));
const MAX_ROOMS = 500;
const ROOM_TTL = 3 * 60 * 60 * 1000;
const rooms = new Map();

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
function newCode() {
  let c;
  do c = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  while (rooms.has(c));
  return c;
}

// Host is whoever has been here longest and is still connected.
function hostOf(room) {
  const online = room.game.players.find((p) => room.streams.get(p.id)?.size);
  return (online || room.game.players[0])?.id;
}

function broadcast(room) {
  room.touched = Date.now();
  const host = hostOf(room);
  for (const [pid, set] of room.streams) {
    if (!set.size || !room.game.player(pid)) continue;
    const v = room.game.view(pid);
    v.code = room.code;
    v.host = host;
    v.players.forEach((p) => { p.online = !!room.streams.get(p.id)?.size; });
    const msg = `data: ${JSON.stringify(v)}\n\n`;
    for (const res of set) res.write(msg);
  }
}

function seat(room, name) {
  const id = randomBytes(6).toString('hex');
  const token = randomBytes(18).toString('hex');
  room.game.addPlayer(id, name);
  room.tokens.set(token, id);
  room.streams.set(id, new Set());
  broadcast(room);
  return { code: room.code, token };
}

function unseat(room, id) {
  room.game.removePlayer(id);
  for (const [t, p] of room.tokens) if (p === id) room.tokens.delete(t);
  for (const res of room.streams.get(id) || []) {
    res.write('event: bye\ndata: {}\n\n');
    res.end();
  }
  room.streams.delete(id);
  if (!room.game.players.length) rooms.delete(room.code);
  else broadcast(room);
}

function find(code, token) {
  const room = rooms.get(String(code || '').toUpperCase());
  const pid = room && room.tokens.get(token);
  return pid ? { room, pid } : null;
}

const api = {
  create(b) {
    if (rooms.size >= MAX_ROOMS) throw new GameError('Too many games right now. Try again later.');
    const room = { code: newCode(), game: new Game(), tokens: new Map(), streams: new Map(), touched: Date.now() };
    const out = seat(room, b.name); // throws on a bad name, before the room is kept
    rooms.set(room.code, room);
    return out;
  },
  join(b) {
    const room = rooms.get(String(b.code || '').trim().toUpperCase());
    if (!room) throw new GameError('No room with that code');
    return seat(room, b.name);
  },
  ping(b) {
    const f = find(b.code, b.token);
    if (!f) return null;
    f.room.touched = Date.now();
    return {};
  },
  act(b) {
    const f = find(b.code, b.token);
    if (!f) return null;
    const { room, pid } = f;
    const a = b.action || {};
    const g = room.game;
    if (a.type === 'leave') { unseat(room, pid); return {}; }
    if (['deal', 'force', 'skip', 'kick'].includes(a.type)) {
      if (hostOf(room) !== pid) throw new GameError('Only the host can do that');
      if (a.type === 'deal') g.deal();
      if (a.type === 'force') {
        if (g.phase !== 'peek') throw new GameError('The round has already started');
        g.beginPlay();
      }
      if (a.type === 'skip') g.skip();
      if (a.type === 'kick') {
        if (a.id === pid) throw new GameError('Use Leave instead');
        unseat(room, a.id);
        return {};
      }
    } else {
      g.act(pid, a);
    }
    broadcast(room);
    return {};
  },
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'Bad request' }); }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' });
    return res.end(PAGE);
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const f = find(url.searchParams.get('code'), url.searchParams.get('token'));
    if (!f) return json(res, 404, { error: 'gone' });
    const set = f.room.streams.get(f.pid);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1500\n\n');
    set.add(res);
    const beat = setInterval(() => res.write(': hi\n\n'), 20000);
    res.on('close', () => {
      clearInterval(beat);
      set.delete(res);
      broadcast(f.room);
    });
    return broadcast(f.room);
  }

  const name = url.pathname.slice(1);
  if (req.method === 'POST' && Object.hasOwn(api, name)) {
    let raw = '';
    req.on('data', (d) => {
      raw += d;
      if (raw.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        const out = api[name](body && typeof body === 'object' ? body : {});
        return out ? json(res, 200, out) : json(res, 404, { error: 'gone' });
      } catch (e) {
        if (e instanceof GameError) return json(res, 400, { error: e.message });
        if (e instanceof SyntaxError) return json(res, 400, { error: 'Bad request' });
        console.error(e);
        return json(res, 500, { error: 'Something went wrong' });
      }
    });
    return;
  }
  json(res, 404, { error: 'Not found' });
});

setInterval(() => {
  for (const [code, r] of rooms) if (Date.now() - r.touched > ROOM_TTL) rooms.delete(code);
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`Game running at http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list) if (n.family === 'IPv4' && !n.internal) console.log(`Same Wi-Fi: http://${n.address}:${PORT}`);
  }
});
