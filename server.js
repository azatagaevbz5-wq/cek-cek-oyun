'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { createRoom, getRoom, sweepAll } = require('./lib/rooms');

const PORT = Number(process.env.PORT) || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  transports: ['websocket', 'polling'],
  pingInterval: 10000,
  pingTimeout: 15000,
  maxHttpBufferSize: 2048,
  perMessageDeflate: false,
});

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(
  express.static(path.join(__dirname, 'public'), {
    maxAge: '1h',
    setHeaders(res, file) {
      if (file.endsWith('.html') || file.endsWith('.js') || file.endsWith('.css')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);
// otag salgysy: /o/ABCD
app.get('/o/:code', (req, res) => res.sendFile('index.html', { root: path.join(__dirname, 'public') }));
app.get('/healthz', (req, res) => res.send('ok'));

function ack(cb, payload) {
  if (typeof cb === 'function') cb(payload);
}

io.on('connection', (socket) => {
  const ctx = () => {
    const d = socket.data || {};
    const room = d.code && getRoom(d.code);
    return room && room.players.has(d.pid) ? { room, pid: d.pid } : null;
  };
  const hostCtx = () => {
    const c = ctx();
    return c && c.room.isHost(c.pid) ? c : null;
  };
  const leaveCurrent = () => {
    const c = ctx();
    if (!c) return;
    socket.leave(c.room.code);
    socket.data = {};
    c.room.remove(c.pid);
  };

  socket.on('room:peek', (data, cb) => {
    const room = getRoom(data && data.code);
    if (!room) return ack(cb, { exists: false });
    const online = room.list().filter((p) => p.connected).length;
    ack(cb, { exists: true, code: room.code, online, phase: room.phase });
  });

  socket.on('room:create', (data, cb) => {
    leaveCurrent();
    const room = createRoom(io);
    const res = room.join(socket, data && data.name);
    if (res.error) {
      room.destroy();
      return ack(cb, res);
    }
    ack(cb, { ok: true, code: room.code, pid: res.pid });
  });

  socket.on('room:join', (data, cb) => {
    const room = getRoom(data && data.code);
    if (!room) return ack(cb, { error: 'Otag tapylmady ýa-da ýapyldy', notFound: true });
    const prev = ctx();
    if (prev && prev.room.code !== room.code) leaveCurrent();
    const res = room.join(socket, data && data.name, data && data.pid);
    if (res.error) return ack(cb, res);
    ack(cb, { ok: true, code: room.code, pid: res.pid });
  });

  socket.on('room:leave', () => {
    leaveCurrent();
  });

  socket.on('lobby:team', (d) => {
    const c = ctx();
    if (c) c.room.setTeam(c.pid, d && d.team);
  });

  socket.on('host:move', (d) => {
    const c = hostCtx();
    if (c && d) c.room.setTeam(d.pid, d.team);
  });
  socket.on('host:shuffle', () => {
    const c = hostCtx();
    if (c) c.room.shuffle();
  });
  socket.on('host:settings', (d) => {
    const c = hostCtx();
    if (c) c.room.setSettings(d);
  });
  socket.on('host:kick', (d) => {
    const c = hostCtx();
    if (!c || !d || d.pid === c.pid) return;
    const p = c.room.player(d.pid);
    if (!p) return;
    const s = io.sockets.sockets.get(p.socketId);
    if (s) {
      s.emit('room:kicked');
      s.leave(c.room.code);
      s.data = {};
    }
    c.room.remove(d.pid);
  });
  socket.on('host:start', (d, cb) => {
    const c = hostCtx();
    if (!c) return ack(cb, { error: 'Diňe otag eýesi başlap biler' });
    const res = c.room.startGame(d);
    ack(cb, res);
  });
  socket.on('host:rematch', () => {
    const c = hostCtx();
    if (c) c.room.rematch();
  });
  socket.on('host:lobby', () => {
    const c = hostCtx();
    if (c) c.room.toLobby();
  });

  socket.on('game:tap', (d) => {
    const c = ctx();
    if (c) c.room.action(c.pid, 'tap', d);
  });

  socket.on('disconnect', () => {
    const d = socket.data || {};
    const room = d.code && getRoom(d.code);
    if (room) room.disconnect(d.pid, socket.id);
  });
});

setInterval(sweepAll, 10000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Oýun Salony http://localhost:${PORT} ýolunda işleýär`);
});

module.exports = { server, io };
