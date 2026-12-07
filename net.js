(function () {
  'use strict';
  // Serverless 7/24 Realtime Transport + Host Room Engine (GitHub Pages üçin, kartsiz & serwersiz işleýär).
  // Eger lokal Node/Socket.IO serweri bar bolsa (window.io), şony ulanýar; ýogsa MQTT-over-WSS ulanýar.

  var BROKERS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://test.mosquitto.org:8081'
  ];

  var TOPIC_PREFIX = 'oyunsalony/v2/';
  var ALPHABET = 'ABCDEFGHJKLMNPRSTUWYZ';
  var MAX_PLAYERS = 30;
  var TEAMS = [
    { id: 0, name: 'Gyzyl', color: '#D96B43' },
    { id: 1, name: 'Gök', color: '#4F8FB8' }
  ];

  var TICK_MS = 80;
  var COUNTDOWN_MS = 3000;
  var ROUND_END_MS = 3800;
  var K = 0.032;
  var DEADBAND = 0.025;
  var MAX_TPS = 12.5;
  var BURST = 9;
  var FORFEIT_GRACE_MS = 3500;

  function randId(len) {
    var s = '', chars = 'abcdef0123456789';
    for (var i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  function newCode() {
    var c = '';
    for (var i = 0; i < 4; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    return c;
  }

  function cleanName(raw) {
    return String(raw || '')
      .replace(/[\u0000-\u001F\u007F<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 16);
  }

  function clampInt(v, lo, hi) {
    return Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));
  }

  /* ---------- Brauzer içi Çek-çek Oýun Hereketlendirijisi (Host üçin) ---------- */
  function CekCekEngine(ctx, settings, opts) {
    this.ctx = ctx;
    this.roundsTotal = settings.rounds;
    this.seconds = settings.seconds;
    this.need = Math.floor(this.roundsTotal / 2) + 1;
    this.practiceBot = Boolean(opts && opts.bot);
    this.botTeam = -1;
    this.wins = [0, 0];
    this.round = 1;
    this.drawSeq = 0;
    this.totalTaps = {};
    this.roundTaps = {};
    this.tapTeam = {};
    this.buckets = {};
    this.n = [0, 0];
    this.emptySince = 0;
    this.pos = 0;
    this.tension = 0;
    this.teamTaps = [0, 0];
    this.botCarry = 0;
    this.phase = 'countdown';
    this.phaseEnds = 0;
    this.result = null;
    this.final = null;
    this.timer = null;
    this.beginCountdown(true);
  }

  CekCekEngine.prototype.refreshCounts = function () {
    var c = [0, 0];
    var list = this.ctx.players();
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.connected && (p.team === 0 || p.team === 1)) c[p.team]++;
    }
    if (c[0] > 0 && c[1] > 0) {
      this.botTeam = -1;
    } else if (this.practiceBot && (c[0] > 0 || c[1] > 0)) {
      this.botTeam = c[0] === 0 ? 0 : 1;
      c[this.botTeam] = 1;
    } else {
      this.botTeam = -1;
    }
    this.n = c;
  };

  CekCekEngine.prototype.beginCountdown = function (silent) {
    this.refreshCounts();
    this.pos = 0;
    this.tension = 0;
    this.teamTaps = [0, 0];
    this.botCarry = 0;
    this.emptySince = 0;
    this.roundTaps = {};
    this.buckets = {};
    this.phase = 'countdown';
    this.phaseEnds = Date.now() + COUNTDOWN_MS;
    if (!silent) this.ctx.changed();
    this.startTimer();
  };

  CekCekEngine.prototype.startTimer = function () {
    this.stopTimer();
    var self = this;
    this.timer = setInterval(function () { self.tick(); }, TICK_MS);
  };

  CekCekEngine.prototype.stopTimer = function () {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  };

  CekCekEngine.prototype.beginPlay = function () {
    this.refreshCounts();
    if (this.n[0] === 0 && this.n[1] === 0) return;
    if (this.n[0] === 0 || this.n[1] === 0) {
      this.endRound(this.n[0] === 0 ? 1 : 0, 'forfeit');
      return;
    }
    this.phase = 'play';
    this.emptySince = 0;
    this.phaseEnds = Date.now() + this.seconds * 1000;
    this.ctx.changed();
  };

  CekCekEngine.prototype.stepBot = function (now) {
    if (this.botTeam < 0) return;
    var wave = 5.0 + 1.3 * Math.sin(now / 650) + 0.6 * Math.cos(now / 290);
    this.botCarry += (wave * TICK_MS) / 1000;
    var whole = Math.floor(this.botCarry);
    if (whole > 0) {
      this.botCarry -= whole;
      this.teamTaps[this.botTeam] += whole;
      var bid = '__bot__';
      this.tapTeam[bid] = this.botTeam;
      this.roundTaps[bid] = (this.roundTaps[bid] || 0) + whole;
      this.totalTaps[bid] = (this.totalTaps[bid] || 0) + whole;
    }
  };

  CekCekEngine.prototype.tick = function () {
    var now = Date.now();
    var left = Math.max(0, this.phaseEnds - now);

    if (this.phase === 'countdown') {
      this.refreshCounts();
      if (left <= 0) this.beginPlay();
      else this.ctx.tick({ ph: 'countdown', l: left, n: this.n });
      return;
    }

    if (this.phase === 'play') {
      this.refreshCounts();
      if (this.n[0] === 0 || this.n[1] === 0) {
        if (!this.emptySince) this.emptySince = now;
        else if (now - this.emptySince >= FORFEIT_GRACE_MS && (this.n[0] > 0 || this.n[1] > 0)) {
          return this.endRound(this.n[0] === 0 ? 1 : 0, 'forfeit');
        }
      } else {
        this.emptySince = 0;
      }

      this.stepBot(now);

      var n0 = Math.max(1, this.n[0]);
      var n1 = Math.max(1, this.n[1]);
      var r0 = this.teamTaps[0] / n0;
      var r1 = this.teamTaps[1] / n1;
      this.teamTaps = [0, 0];

      var instTension = Math.min(1, (r0 + r1) / ((14 * TICK_MS) / 1000));
      this.tension = Math.round((this.tension * 0.65 + instTension * 0.35) * 100) / 100;

      this.pos += K * (r1 - r0);
      this.pos = Math.max(-1, Math.min(1, this.pos));
      var pRound = Math.round(this.pos * 1000) / 1000;

      if (this.pos <= -1) {
        this.ctx.tick({ ph: 'play', l: left, p: -1, t: 1, n: this.n });
        return this.endRound(0, 'rope');
      }
      if (this.pos >= 1) {
        this.ctx.tick({ ph: 'play', l: left, p: 1, t: 1, n: this.n });
        return this.endRound(1, 'rope');
      }
      if (left <= 0) {
        this.ctx.tick({ ph: 'play', l: 0, p: pRound, t: this.tension, n: this.n });
        if (this.pos < -DEADBAND) return this.endRound(0, 'time');
        if (this.pos > DEADBAND) return this.endRound(1, 'time');
        return this.endRound(-1, 'draw');
      }
      this.ctx.tick({ ph: 'play', l: left, p: pRound, t: this.tension, n: this.n });
      return;
    }

    if (this.phase === 'roundEnd') {
      if (left <= 0) {
        if (this.final) this.finish();
        else this.beginCountdown(false);
      }
    }
  };

  CekCekEngine.prototype.top = function (map, limit) {
    var entries = Object.keys(map).map(function (k) { return [k, map[k]]; });
    var self = this;
    return entries
      .filter(function (e) { return e[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1]; })
      .slice(0, limit)
      .map(function (e) {
        var pid = e[0], taps = e[1];
        if (pid === '__bot__') {
          return { name: 'Robot garşydaş', team: self.tapTeam[pid] || 0, taps: taps };
        }
        var p = self.ctx.player(pid);
        var tm = self.tapTeam[pid] !== undefined ? self.tapTeam[pid] : (p ? p.team : 0);
        return { name: p ? p.name : 'Oýunçy', team: tm, taps: taps };
      });
  };

  CekCekEngine.prototype.endRound = function (winner, reason) {
    this.phase = 'roundEnd';
    this.phaseEnds = Date.now() + ROUND_END_MS;
    if (winner >= 0) this.wins[winner]++;
    else this.drawSeq++;
    this.result = {
      round: this.round,
      seq: this.drawSeq,
      winner: winner,
      reason: reason,
      pos: Math.round(this.pos * 1000) / 1000,
      top: this.top(this.roundTaps, 3)
    };
    if (winner >= 0) {
      if (this.wins[winner] >= this.need) this.final = true;
      else this.round++;
    }
    this.ctx.changed();
  };

  CekCekEngine.prototype.finish = function () {
    this.stopTimer();
    this.phase = 'final';
    var winner = this.wins[0] >= this.wins[1] ? 0 : 1;
    this.final = { winner: winner, top: this.top(this.totalTaps, 5) };
    this.ctx.changed();
  };

  CekCekEngine.prototype.onTap = function (pid, n) {
    if (this.phase !== 'play') return;
    var p = this.ctx.player(pid);
    if (!p || !p.connected || (p.team !== 0 && p.team !== 1)) return;
    var now = Date.now();
    var b = this.buckets[pid];
    if (!b) {
      b = { tokens: BURST, t: now };
      this.buckets[pid] = b;
    }
    b.tokens = Math.min(BURST, b.tokens + ((now - b.t) / 1000) * MAX_TPS);
    b.t = now;
    var want = clampInt(n, 0, 4);
    var ok = Math.min(want, Math.floor(b.tokens));
    if (ok <= 0) return;
    b.tokens -= ok;
    this.teamTaps[p.team] += ok;
    this.tapTeam[pid] = p.team;
    this.roundTaps[pid] = (this.roundTaps[pid] || 0) + ok;
    this.totalTaps[pid] = (this.totalTaps[pid] || 0) + ok;
  };

  CekCekEngine.prototype.publicState = function () {
    return {
      id: 'cekcek',
      phase: this.phase,
      round: this.round,
      roundsTotal: this.roundsTotal,
      need: this.need,
      wins: this.wins,
      seconds: this.seconds,
      n: this.n,
      botTeam: this.botTeam,
      pos: Math.round(this.pos * 1000) / 1000,
      tension: this.tension,
      left: Math.max(0, this.phaseEnds - Date.now()),
      result: this.result,
      final: this.phase === 'final' ? this.final : null,
      finalPending: this.final === true
    };
  };

  CekCekEngine.prototype.destroy = function () {
    this.stopTimer();
  };

  /* ---------- Host Otag Dolandyryjysy ---------- */
  function HostRoom(code, hostPid, hostName, callbacks, savedData) {
    this.code = code;
    this.hostId = hostPid;
    this.cb = callbacks; // { publishState, publishTick, sendDirect }
    this.players = {};
    this.order = [];
    this.phase = 'lobby';
    this.settings = { rounds: 3, seconds: 30 };
    this.game = null;

    if (savedData && savedData.players && savedData.players.length) {
      this.settings = savedData.settings || { rounds: 3, seconds: 30 };
      for (var i = 0; i < savedData.players.length; i++) {
        var sp = savedData.players[i];
        this.players[sp.id] = {
          id: sp.id,
          name: sp.name,
          team: sp.team,
          connected: sp.id === hostPid,
          cid: null,
          lastSeen: Date.now()
        };
        this.order.push(sp.id);
      }
    }
    if (!this.players[hostPid]) {
      this.players[hostPid] = {
        id: hostPid,
        name: cleanName(hostName) || 'Host',
        team: 0,
        connected: true,
        cid: 'host',
        lastSeen: Date.now()
      };
      this.order.push(hostPid);
    } else {
      this.players[hostPid].connected = true;
      this.players[hostPid].lastSeen = Date.now();
    }

    var self = this;
    this.hbTimer = setInterval(function () { self.checkHeartbeats(); }, 6000);
  }

  HostRoom.prototype.list = function () {
    var self = this;
    return this.order.map(function (id) { return self.players[id]; }).filter(Boolean);
  };

  HostRoom.prototype.smallerTeam = function () {
    var c = [0, 0], all = [0, 0];
    this.list().forEach(function (p) {
      all[p.team]++;
      if (p.connected) c[p.team]++;
    });
    if (c[0] !== c[1]) return c[0] < c[1] ? 0 : 1;
    return all[0] <= all[1] ? 0 : 1;
  };

  HostRoom.prototype.uniqueName = function (base) {
    var names = {};
    this.list().forEach(function (p) { names[p.name.toLowerCase()] = true; });
    if (!names[base.toLowerCase()]) return base;
    for (var i = 2; i < 100; i++) {
      var cand = base.slice(0, 13) + ' ' + i;
      if (!names[cand.toLowerCase()]) return cand;
    }
    return base;
  };

  HostRoom.prototype.snapshot = function () {
    return {
      ts: Date.now(),
      code: this.code,
      hostId: this.hostId,
      phase: this.phase,
      gameId: 'cekcek',
      settings: this.settings,
      teams: TEAMS,
      players: this.list().map(function (p) {
        return { id: p.id, name: p.name, team: p.team, connected: p.connected };
      }),
      game: this.game ? this.game.publicState() : null
    };
  };

  HostRoom.prototype.persist = function () {
    try {
      localStorage.setItem('oyun.hostRoom', JSON.stringify({
        ts: Date.now(),
        code: this.code,
        hostId: this.hostId,
        settings: this.settings,
        players: this.list().map(function (p) {
          return { id: p.id, name: p.name, team: p.team };
        })
      }));
    } catch (e) {}
  };

  HostRoom.prototype.broadcast = function () {
    this.persist();
    this.cb.publishState(this.snapshot());
  };

  HostRoom.prototype.ctx = function () {
    var self = this;
    return {
      players: function () { return self.list(); },
      player: function (id) { return self.players[id]; },
      changed: function () { self.broadcast(); },
      tick: function (d) { self.cb.publishTick(d); }
    };
  };

  HostRoom.prototype.joinGuest = function (cid, rawName, pid) {
    var p = pid && this.players[pid];
    if (p) {
      if (p.cid && p.cid !== cid && p.cid !== 'host') {
        this.cb.sendDirect(p.cid, { ev: 'room:replaced' });
      }
      p.cid = cid;
      p.connected = true;
      p.lastSeen = Date.now();
      var cl = cleanName(rawName);
      if (cl && cl.toLowerCase() !== p.name.toLowerCase()) p.name = this.uniqueName(cl);
    } else {
      if (this.order.length >= MAX_PLAYERS) return { error: 'Otag doly (iň köp 30 oýunçy)' };
      var name = cleanName(rawName);
      if (!name) return { error: 'Adyňyzy ýazyň' };
      var id = randId(24);
      p = {
        id: id,
        name: this.uniqueName(name),
        team: this.smallerTeam(),
        connected: true,
        cid: cid,
        lastSeen: Date.now()
      };
      this.players[id] = p;
      this.order.push(id);
    }
    this.broadcast();
    return { ok: true, code: this.code, pid: p.id };
  };

  HostRoom.prototype.heartbeat = function (pid, cid) {
    var p = this.players[pid];
    if (!p) return;
    p.lastSeen = Date.now();
    if (cid) p.cid = cid;
    if (!p.connected) {
      p.connected = true;
      this.broadcast();
    }
  };

  HostRoom.prototype.checkHeartbeats = function () {
    var now = Date.now();
    var changed = false;
    var list = this.list();
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.id === this.hostId) {
        p.connected = true;
        p.lastSeen = now;
        continue;
      }
      if (p.connected && now - p.lastSeen > 22000) {
        p.connected = false;
        changed = true;
      } else if (!p.connected && this.phase === 'lobby' && now - p.lastSeen > 15 * 60 * 1000) {
        delete this.players[p.id];
        this.order = this.order.filter(function (x) { return x !== p.id; });
        changed = true;
      }
    }
    if (changed) this.broadcast();
  };

  HostRoom.prototype.removePlayer = function (pid) {
    if (!this.players[pid] || pid === this.hostId) return;
    delete this.players[pid];
    this.order = this.order.filter(function (x) { return x !== pid; });
    this.broadcast();
  };

  HostRoom.prototype.setTeam = function (pid, team) {
    var p = this.players[pid];
    if (!p || this.phase !== 'lobby' || (team !== 0 && team !== 1)) return;
    p.team = team;
    this.broadcast();
  };

  HostRoom.prototype.shuffle = function () {
    if (this.phase !== 'lobby') return;
    var online = this.list().filter(function (p) { return p.connected; });
    var offline = this.list().filter(function (p) { return !p.connected; });
    for (var i = online.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = online[i]; online[i] = online[j]; online[j] = tmp;
    }
    var first = Math.floor(Math.random() * 2);
    online.forEach(function (p, idx) { p.team = (idx + first) % 2; });
    offline.forEach(function (p, idx) { p.team = (online.length + idx + first) % 2; });
    this.broadcast();
  };

  HostRoom.prototype.setSettings = function (raw) {
    if (this.phase !== 'lobby' || !raw) return;
    var r = [1, 3, 5].indexOf(Number(raw.rounds)) !== -1 ? Number(raw.rounds) : this.settings.rounds;
    var s = [20, 30, 45].indexOf(Number(raw.seconds)) !== -1 ? Number(raw.seconds) : this.settings.seconds;
    this.settings = { rounds: r, seconds: s };
    this.broadcast();
  };

  HostRoom.prototype.startGame = function () {
    if (this.phase !== 'lobby') return { error: 'Oýun eýýäm gidýär' };
    var c = [0, 0];
    this.list().forEach(function (p) { if (p.connected) c[p.team]++; });
    var total = c[0] + c[1];
    if (total < 1) return { error: 'Otagda oýunçy ýok' };
    var useBot = false;
    if (c[0] === 0 || c[1] === 0) {
      if (total === 1) useBot = true;
      else this.shuffle();
    }
    this.phase = 'playing';
    this.game = new CekCekEngine(this.ctx(), this.settings, { bot: useBot });
    this.broadcast();
    return {};
  };

  HostRoom.prototype.rematch = function () {
    if (this.phase !== 'playing' || !this.game || this.game.phase !== 'final') return;
    var c = [0, 0];
    this.list().forEach(function (p) { if (p.connected) c[p.team]++; });
    var useBot = (c[0] === 0 || c[1] === 0) && c[0] + c[1] >= 1;
    this.game.destroy();
    this.game = new CekCekEngine(this.ctx(), this.settings, { bot: useBot });
    this.broadcast();
  };

  HostRoom.prototype.toLobby = function () {
    if (this.phase !== 'playing') return;
    if (this.game) this.game.destroy();
    this.game = null;
    this.phase = 'lobby';
    this.broadcast();
  };

  HostRoom.prototype.destroy = function () {
    if (this.game) this.game.destroy();
    clearInterval(this.hbTimer);
    try { localStorage.removeItem('oyun.hostRoom'); } catch (e) {}
  };

  /* ---------- Serverless MQTT-over-WSS Transport ---------- */
  function createMqttTransport() {
    var handlers = {};
    var client = null;
    var cid = 'oyun_' + randId(12);
    var brokerIdx = 0;
    var params = new URLSearchParams(location.search);
    if (params.get('b') && BROKERS[Number(params.get('b'))]) {
      brokerIdx = Number(params.get('b'));
    }

    var hostRoom = null;
    var currentCode = null;
    var myPid = null;
    var hbInterval = null;
    var subbedCode = null;
    var pendingJoinCb = null;
    var pendingJoinTimer = null;
    var peekWaiters = {}; // code -> [cb]
    var latestRetained = {}; // code -> state

    var api = {
      connected: false,
      serverless: true,
      getBrokerIndex: function () { return brokerIdx; },
      on: function (ev, fn) {
        (handlers[ev] = handlers[ev] || []).push(fn);
      },
      connect: function () {
        if (client && !client.connected) try { client.reconnect(); } catch (e) {}
      },
      emit: function (ev, data, cb) {
        handleEmit(ev, data || {}, typeof cb === 'function' ? cb : function () {});
      }
    };

    function fire(ev, payload) {
      var arr = handlers[ev] || [];
      for (var i = 0; i < arr.length; i++) arr[i](payload);
    }

    function topic(code, sub) {
      return TOPIC_PREFIX + code + '/' + sub;
    }

    function pub(t, obj, opts) {
      if (!client) return;
      var msg = obj === null ? '' : JSON.stringify(obj);
      client.publish(t, msg, opts || { qos: 0 });
    }

    function subRoom(code, asHost, done) {
      if (!client) { if (done) done(); return; }
      unsubRoom();
      subbedCode = code;
      if (asHost) {
        client.subscribe([topic(code, 'cmd'), topic(code, 'tap')], { qos: 1 }, function () {
          if (done) done();
        });
      } else {
        client.subscribe([topic(code, 'state'), topic(code, 'tick'), topic(code, 'direct/' + cid)], { qos: 1 }, function () {
          if (done) done();
        });
      }
    }

    function unsubRoom() {
      if (!client || !subbedCode) return;
      var c = subbedCode;
      subbedCode = null;
      try {
        client.unsubscribe([
          topic(c, 'cmd'),
          topic(c, 'tap'),
          topic(c, 'state'),
          topic(c, 'tick'),
          topic(c, 'direct/' + cid)
        ]);
      } catch (e) {}
    }

    function startGuestHeartbeat() {
      stopGuestHeartbeat();
      hbInterval = setInterval(function () {
        if (currentCode && myPid && !hostRoom && api.connected) {
          pub(topic(currentCode, 'cmd'), { t: 'hb', pid: myPid, cid: cid }, { qos: 0 });
        }
      }, 7000);
    }

    function stopGuestHeartbeat() {
      if (hbInterval) clearInterval(hbInterval);
      hbInterval = null;
    }

    function startHostEngine(code, pid, name, restored, onReady) {
      if (hostRoom) hostRoom.destroy();
      currentCode = code;
      myPid = pid;
      subRoom(code, true, function () {
        hostRoom = new HostRoom(code, pid, name, {
          publishState: function (snap) {
            pub(topic(code, 'state'), snap, { qos: 1, retain: true });
            fire('room:state', snap);
          },
          publishTick: function (d) {
            pub(topic(code, 'tick'), d, { qos: 0 });
            fire('game:tick', d);
          },
          sendDirect: function (targetCid, msg) {
            pub(topic(code, 'direct/' + targetCid), msg, { qos: 1 });
          }
        }, restored);
        hostRoom.broadcast();
        if (onReady) onReady();
      });
    }

    function isFreshState(s) {
      return Boolean(s && !s.closed && s.code && s.ts && (Date.now() - s.ts < 2 * 60 * 60 * 1000));
    }

    function onMessage(t, buf) {
      var str = buf ? buf.toString() : '';
      var msg = null;
      if (str) {
        try { msg = JSON.parse(str); } catch (e) { return; }
      }

      // Peek ýa-da Guest üçin state
      var mState = t.match(/^oyunsalony\/v2\/([A-Z0-9]{4})\/state$/);
      if (mState) {
        var c = mState[1];
        latestRetained[c] = msg;
        if (peekWaiters[c]) {
          var waiters = peekWaiters[c];
          delete peekWaiters[c];
          var ok = isFreshState(msg);
          waiters.forEach(function (fn) {
            fn(ok ? { exists: true, code: c, online: (msg.players || []).length, phase: msg.phase } : { exists: false });
          });
          if (subbedCode !== c) try { client.unsubscribe(topic(c, 'state')); } catch (e) {}
        }
        if (!hostRoom && currentCode === c) {
          if (!msg || msg.closed) {
            stopGuestHeartbeat();
            unsubRoom();
            currentCode = null;
            myPid = null;
            fire('room:kicked');
          } else if (isFreshState(msg)) {
            fire('room:state', msg);
          }
        }
        return;
      }

      if (!currentCode) return;

      if (!hostRoom) {
        if (t === topic(currentCode, 'tick') && msg) {
          fire('game:tick', msg);
        } else if (t === topic(currentCode, 'direct/' + cid) && msg) {
          if (msg.ev === 'join:ack') {
            clearTimeout(pendingJoinTimer);
            var jcb = pendingJoinCb;
            pendingJoinCb = null;
            if (msg.res && msg.res.ok) {
              myPid = msg.res.pid;
              startGuestHeartbeat();
            }
            if (jcb) jcb(msg.res);
          } else if (msg.ev === 'room:kicked') {
            stopGuestHeartbeat();
            unsubRoom();
            currentCode = null;
            myPid = null;
            fire('room:kicked');
          } else if (msg.ev === 'room:replaced') {
            stopGuestHeartbeat();
            unsubRoom();
            currentCode = null;
            myPid = null;
            fire('room:replaced');
          }
        }
        return;
      }

      // Host gelen buýruklary işleýär
      if (t === topic(currentCode, 'tap') && msg) {
        if (hostRoom.game) hostRoom.game.onTap(msg.p, msg.n);
        return;
      }

      if (t === topic(currentCode, 'cmd') && msg) {
        if (msg.t === 'join' && msg.cid) {
          var res = hostRoom.joinGuest(msg.cid, msg.name, msg.pid);
          pub(topic(currentCode, 'direct/' + msg.cid), { ev: 'join:ack', res: res }, { qos: 1 });
        } else if (msg.t === 'hb') {
          hostRoom.heartbeat(msg.pid, msg.cid);
        } else if (msg.t === 'team') {
          hostRoom.setTeam(msg.pid, msg.team);
        } else if (msg.t === 'leave') {
          hostRoom.removePlayer(msg.pid);
        }
      }
    }

    function handleEmit(ev, data, cb) {
      if (ev === 'room:peek') {
        var pCode = String(data.code || '').toUpperCase().trim();
        if (pCode.length !== 4) return cb({ exists: false });
        // Eger şu brauzeriň özi şol otagyň hosty bolsa:
        var savedHost = readSavedHost(pCode);
        if (savedHost) return cb({ exists: true, code: pCode, online: 1, phase: 'lobby' });
        if (!client || !api.connected) return cb({ exists: true, code: pCode });

        peekWaiters[pCode] = peekWaiters[pCode] || [];
        peekWaiters[pCode].push(cb);
        client.subscribe(topic(pCode, 'state'), { qos: 1 });
        setTimeout(function () {
          if (peekWaiters[pCode]) {
            var arr = peekWaiters[pCode];
            delete peekWaiters[pCode];
            if (subbedCode !== pCode) try { client.unsubscribe(topic(pCode, 'state')); } catch (e) {}
            var st = latestRetained[pCode];
            var ok = isFreshState(st);
            arr.forEach(function (fn) { fn(ok ? { exists: true, code: pCode } : { exists: false }); });
          }
        }, 1800);
        return;
      }

      if (ev === 'room:create') {
        var nm = cleanName(data.name);
        if (!nm) return cb({ error: 'Adyňyzy ýazyň' });
        stopGuestHeartbeat();
        var code = newCode();
        var pid = randId(24);
        startHostEngine(code, pid, nm, null, function () {
          cb({ ok: true, code: code, pid: pid });
        });
        return;
      }

      if (ev === 'room:join') {
        var jCode = String(data.code || '').toUpperCase().trim();
        if (jCode.length !== 4) return cb({ error: '4 harply otag kodyny ýazyň' });

        // Eger sahypany täzelän adam otagyň ÖZ HOSTY bolsa, otagy dikeldýäris!
        var sh = readSavedHost(jCode);
        if (sh && data.pid && sh.hostId === data.pid) {
          startHostEngine(jCode, sh.hostId, data.name || 'Host', sh, function () {
            cb({ ok: true, code: jCode, pid: sh.hostId });
          });
          return;
        }

        if (hostRoom) {
          hostRoom.destroy();
          hostRoom = null;
        }
        currentCode = jCode;

        clearTimeout(pendingJoinTimer);
        pendingJoinCb = cb;
        var joinPayload = { t: 'join', cid: cid, name: data.name, pid: data.pid };

        subRoom(jCode, false, function () {
          if (pendingJoinCb !== cb) return;
          pub(topic(jCode, 'cmd'), joinPayload, { qos: 1 });
        });

        // 1.5 sekuntda jogap gelmese ýene 1 gezek iberýäris
        var retryTimer = setTimeout(function () {
          if (pendingJoinCb === cb) pub(topic(jCode, 'cmd'), joinPayload, { qos: 1 });
        }, 1500);

        pendingJoinTimer = setTimeout(function () {
          clearTimeout(retryTimer);
          if (pendingJoinCb === cb) {
            pendingJoinCb = null;
            unsubRoom();
            currentCode = null;
            cb({ error: 'Otag tapylmady ýa-da otag eýesi çykdy', notFound: true });
          }
        }, 4500);
        return;
      }

      if (ev === 'room:leave') {
        stopGuestHeartbeat();
        if (hostRoom && currentCode) {
          pub(topic(currentCode, 'state'), { closed: true, ts: Date.now() }, { qos: 1, retain: true });
          pub(topic(currentCode, 'state'), null, { qos: 1, retain: true });
          hostRoom.destroy();
          hostRoom = null;
        } else if (currentCode && myPid) {
          pub(topic(currentCode, 'cmd'), { t: 'leave', pid: myPid }, { qos: 1 });
        }
        unsubRoom();
        currentCode = null;
        myPid = null;
        return;
      }

      if (ev === 'lobby:team') {
        if (hostRoom) hostRoom.setTeam(myPid, data.team);
        else if (currentCode && myPid) pub(topic(currentCode, 'cmd'), { t: 'team', pid: myPid, team: data.team }, { qos: 1 });
        return;
      }

      if (ev === 'game:tap') {
        if (hostRoom && hostRoom.game) hostRoom.game.onTap(myPid, data.n);
        else if (currentCode && myPid) pub(topic(currentCode, 'tap'), { p: myPid, n: data.n }, { qos: 0 });
        return;
      }

      // Diňe Host hereketleri
      if (!hostRoom) return;
      if (ev === 'host:move') hostRoom.setTeam(data.pid, data.team);
      else if (ev === 'host:shuffle') hostRoom.shuffle();
      else if (ev === 'host:settings') hostRoom.setSettings(data);
      else if (ev === 'host:kick') {
        var target = hostRoom.players[data.pid];
        if (target && target.cid) pub(topic(currentCode, 'direct/' + target.cid), { ev: 'room:kicked' }, { qos: 1 });
        hostRoom.removePlayer(data.pid);
      } else if (ev === 'host:start') cb(hostRoom.startGame());
      else if (ev === 'host:rematch') hostRoom.rematch();
      else if (ev === 'host:lobby') hostRoom.toLobby();
    }

    function readSavedHost(code) {
      try {
        var raw = JSON.parse(localStorage.getItem('oyun.hostRoom') || 'null');
        if (raw && raw.code === code && Date.now() - raw.ts < 2 * 60 * 60 * 1000) return raw;
      } catch (e) {}
      return null;
    }

    function connectBroker(idx) {
      brokerIdx = idx % BROKERS.length;
      var url = BROKERS[brokerIdx];
      var opened = false;
      var c = window.mqtt.connect(url, {
        clientId: cid,
        clean: true,
        connectTimeout: 5500,
        reconnectPeriod: 2500,
        keepalive: 25
      });
      client = c;

      var failTimer = setTimeout(function () {
        if (!opened && client === c) {
          try { c.end(true); } catch (e) {}
          connectBroker(brokerIdx + 1);
        }
      }, 6000);

      c.on('connect', function () {
        if (client !== c) return;
        opened = true;
        clearTimeout(failTimer);
        api.connected = true;
        if (currentCode) {
          subRoom(currentCode, Boolean(hostRoom));
          if (hostRoom) hostRoom.broadcast();
        }
        fire('connect');
      });

      c.on('reconnect', function () {
        api.connected = false;
        fire('disconnect');
      });

      c.on('close', function () {
        if (client !== c) return;
        if (api.connected) {
          api.connected = false;
          fire('disconnect');
        }
      });

      c.on('message', function (t, payload) {
        if (client !== c) return;
        onMessage(t, payload);
      });
    }

    window.addEventListener('beforeunload', function () {
      if (!hostRoom && currentCode && myPid && api.connected) {
        pub(topic(currentCode, 'cmd'), { t: 'leave', pid: myPid }, { qos: 0 });
      }
    });

    connectBroker(brokerIdx);
    return api;
  }

  window.createOyunTransport = function () {
    if (typeof window.io === 'function') {
      return window.io({ transports: ['websocket', 'polling'] });
    }
    return createMqttTransport();
  };
})();
