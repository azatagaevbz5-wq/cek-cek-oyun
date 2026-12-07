'use strict';
const crypto = require('crypto');
const games = require('../games');

const ALPHABET = 'ABCDEFGHJKLMNPRSTUWYZ';
const MAX_PLAYERS = 30;
const TEAMS = [
  { id: 0, name: 'Gyzyl', color: '#D96B43' },
  { id: 1, name: 'Gök', color: '#4F8FB8' },
];

const rooms = new Map();

function newCode() {
  for (let i = 0; i < 200; i++) {
    let c = '';
    for (let j = 0; j < 4; j++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  throw new Error('code');
}

function cleanName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
}

class Room {
  constructor(io, code) {
    this.io = io;
    this.code = code;
    this.players = new Map();
    this.hostId = null;
    this.phase = 'lobby'; // lobby | playing
    this.gameId = 'cekcek';
    this.settings = { cekcek: { ...games.cekcek.defaultSettings } };
    this.game = null;
    this.hostTimer = null;
    this.lastActive = Date.now();
  }

  emit(ev, data) {
    this.io.to(this.code).emit(ev, data);
  }

  touch() {
    this.lastActive = Date.now();
  }

  player(id) {
    return this.players.get(id);
  }

  list() {
    return [...this.players.values()];
  }

  ctx() {
    return {
      players: () => this.list(),
      player: (id) => this.player(id),
      changed: () => this.broadcast(),
      tick: (d) => this.emit('game:tick', d),
    };
  }

  snapshot() {
    return {
      code: this.code,
      hostId: this.hostId,
      phase: this.phase,
      gameId: this.gameId,
      settings: this.settings[this.gameId],
      teams: TEAMS,
      players: this.list().map((p) => ({ id: p.id, name: p.name, team: p.team, connected: p.connected })),
      game: this.game ? this.game.publicState() : null,
    };
  }

  broadcast() {
    this.touch();
    this.emit('room:state', this.snapshot());
  }

  smallerTeam() {
    const c = [0, 0];
    for (const p of this.players.values()) if (p.connected) c[p.team]++;
    if (c[0] !== c[1]) return c[0] < c[1] ? 0 : 1;
    const all = [0, 0];
    for (const p of this.players.values()) all[p.team]++;
    return all[0] <= all[1] ? 0 : 1;
  }

  uniqueName(base) {
    const names = new Set(this.list().map((p) => p.name.toLowerCase()));
    if (!names.has(base.toLowerCase())) return base;
    for (let i = 2; i < 100; i++) {
      const cand = `${base.slice(0, 13)} ${i}`;
      if (!names.has(cand.toLowerCase())) return cand;
    }
    return base;
  }

  join(socket, rawName, pid) {
    let p = pid ? this.players.get(pid) : null;
    if (p) {
      if (p.socketId && p.socketId !== socket.id) {
        const old = this.io.sockets.sockets.get(p.socketId);
        if (old) {
          old.data = {};
          old.emit('room:replaced');
          old.leave(this.code);
        }
      }
      p.socketId = socket.id;
      p.connected = true;
      p.lastSeen = Date.now();
      const cleaned = cleanName(rawName);
      if (cleaned && cleaned.toLowerCase() !== p.name.toLowerCase()) {
        p.name = this.uniqueName(cleaned);
      }
      if (this.hostId === p.id && this.hostTimer) {
        clearTimeout(this.hostTimer);
        this.hostTimer = null;
      }
      if (!this.hostId || !(this.players.get(this.hostId) || {}).connected) {
        this.hostId = p.id;
      }
    } else {
      if (this.players.size >= MAX_PLAYERS) return { error: `Otag doly (iň köp ${MAX_PLAYERS} oýunçy)` };
      const name = cleanName(rawName);
      if (!name) return { error: 'Adyňyzy ýazyň' };
      p = {
        id: crypto.randomBytes(12).toString('hex'),
        name: this.uniqueName(name),
        team: this.smallerTeam(),
        connected: true,
        socketId: socket.id,
        lastSeen: Date.now(),
      };
      this.players.set(p.id, p);
      if (!this.hostId || !(this.players.get(this.hostId) || {}).connected) {
        this.hostId = p.id;
      }
    }
    socket.join(this.code);
    socket.data = { code: this.code, pid: p.id };
    this.broadcast();
    return { pid: p.id };
  }

  disconnect(pid, socketId) {
    const p = this.players.get(pid);
    if (!p || p.socketId !== socketId) return;
    p.connected = false;
    p.lastSeen = Date.now();
    if (this.hostId === pid) {
      clearTimeout(this.hostTimer);
      this.hostTimer = setTimeout(() => this.reassignHost(), 12000);
    }
    this.broadcast();
  }

  reassignHost() {
    this.hostTimer = null;
    const host = this.players.get(this.hostId);
    if (host && host.connected) return;
    const next = this.list().find((p) => p.connected);
    if (next) {
      this.hostId = next.id;
      this.broadcast();
    }
  }

  remove(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    this.players.delete(pid);
    if (this.hostId === pid) {
      const next = this.list().find((q) => q.connected) || this.list()[0];
      this.hostId = next ? next.id : null;
    }
    if (this.players.size === 0) this.destroy();
    else this.broadcast();
  }

  isHost(pid) {
    return this.hostId === pid;
  }

  setTeam(pid, team) {
    const p = this.players.get(pid);
    if (!p || this.phase !== 'lobby' || (team !== 0 && team !== 1)) return;
    p.team = team;
    this.broadcast();
  }

  shuffle() {
    if (this.phase !== 'lobby') return;
    const online = this.list().filter((p) => p.connected);
    const offline = this.list().filter((p) => !p.connected);
    for (let i = online.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [online[i], online[j]] = [online[j], online[i]];
    }
    const first = crypto.randomInt(2);
    online.forEach((p, i) => (p.team = (i + first) % 2));
    offline.forEach((p, i) => (p.team = (online.length + i + first) % 2));
    this.broadcast();
  }

  setSettings(raw) {
    if (this.phase !== 'lobby') return;
    this.settings[this.gameId] = games[this.gameId].normalizeSettings({ ...this.settings[this.gameId], ...raw });
    this.broadcast();
  }

  startGame(opts) {
    if (this.phase !== 'lobby') return { error: 'Oýun eýýäm gidýär' };
    const c = [0, 0];
    for (const p of this.players.values()) if (p.connected) c[p.team]++;
    const total = c[0] + c[1];
    if (total < 1) return { error: 'Otagda oýunçy ýok' };

    let useBot = false;
    if (c[0] === 0 || c[1] === 0) {
      if (total === 1 || (opts && opts.bot)) {
        useBot = true;
      } else {
        // 2+ adam bar we ählisi bir toparda bolsa, awtomatiki deňleýäris
        this.shuffle();
      }
    }
    this.phase = 'playing';
    this.game = games[this.gameId].create(this.ctx(), this.settings[this.gameId], { bot: useBot });
    this.broadcast();
    return {};
  }

  rematch() {
    if (this.phase !== 'playing' || !this.game || this.game.phase !== 'final') return;
    const c = [0, 0];
    for (const p of this.players.values()) if (p.connected) c[p.team]++;
    const useBot = (c[0] === 0 || c[1] === 0) && c[0] + c[1] >= 1;
    this.game.destroy();
    this.game = games[this.gameId].create(this.ctx(), this.settings[this.gameId], { bot: useBot });
    this.broadcast();
  }

  toLobby() {
    if (this.phase !== 'playing') return;
    if (this.game) this.game.destroy();
    this.game = null;
    this.phase = 'lobby';
    this.broadcast();
  }

  action(pid, type, data) {
    if (this.game && this.phase === 'playing') this.game.onAction(pid, type, data);
  }

  sweep(now) {
    if (this.phase === 'lobby') {
      for (const p of this.list()) {
        if (!p.connected && now - p.lastSeen > 15 * 60 * 1000) this.remove(p.id);
      }
    }
  }

  destroy() {
    if (this.game) this.game.destroy();
    clearTimeout(this.hostTimer);
    rooms.delete(this.code);
  }
}

function createRoom(io) {
  const room = new Room(io, newCode());
  rooms.set(room.code, room);
  return room;
}

function getRoom(code) {
  return rooms.get(String(code || '').toUpperCase().trim());
}

function sweepAll() {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    room.sweep(now);
    if (!rooms.has(room.code)) continue;
    const anyone = room.list().some((p) => p.connected);
    if ((!anyone && now - room.lastActive > 30 * 60 * 1000) || now - room.lastActive > 4 * 60 * 60 * 1000) room.destroy();
  }
}

module.exports = { createRoom, getRoom, sweepAll, rooms, TEAMS };
