(function () {
  'use strict';

  var app = document.getElementById('app');
  var toastEl = document.getElementById('toast');
  var fxCanvas = document.getElementById('fx');
  var fxCtx = fxCanvas.getContext('2d');
  var socket = window.createOyunTransport ? window.createOyunTransport() : io({ transports: ['websocket', 'polling'] });

  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var st = {
    S: null,
    pid: null,
    code: null,
    connected: false,
    err: '',
    screen: null,
    tapsPending: 0,
    myRoundTaps: 0,
    activeRoundKey: '',
    selectedPid: null,
    name: '',
    sound: true,
    lastCdShown: 0,
    celebratedKey: ''
  };

  /* Fizika (60fps ýüp we baýdak hereketi) */
  var phys = {
    targetPos: 0,
    pos: 0,
    vel: 0,
    tension: 0,
    targetTension: 0,
    flagAngle: 0,
    flagVel: 0,
    localKick: 0,
    lastTs: 0,
    particles: []
  };

  var basePath = location.pathname.replace(/\/o\/[A-Za-z0-9]{4}\/?$/, '/').replace(/\/index\.html$/, '/');
  if (basePath.slice(-1) !== '/') basePath += '/';

  var qCode = '';
  try { qCode = new URLSearchParams(location.search).get('o') || ''; } catch (e) {}
  var pCode = (location.pathname.match(/\/o\/([A-Za-z0-9]{4})/) || [])[1] || '';
  var urlCode = (qCode || pCode || '').toUpperCase() || null;
  if (urlCode && urlCode.length !== 4) urlCode = null;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  st.name = lsGet('oyun.name') || '';
  st.sound = lsGet('oyun.sound') !== '0';

  var saved = null;
  try { saved = JSON.parse(lsGet('oyun.session') || 'null'); } catch (e) {}
  if (saved && urlCode && saved.code !== urlCode) saved = null;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var ICONS = {
    share: '<path d="M12 4v11M8 8l4-4 4 4M5 14v5h14v-5"/>',
    copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    crown: '<path d="M4 18h16M5 8l4 4 3-6 3 6 4-4-1.5 10h-11z"/>',
    shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
    volOn: '<path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>',
    volOff: '<path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M22 9l-6 6M16 9l6 6"/>'
  };
  function icon(n) { return '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[n] + '</svg>'; }

  /* ---------- Ýeňil fiziki ses (Web Audio, faýlsyz) ---------- */
  var audioCtx = null;
  function ensureAudio() {
    if (!st.sound) return null;
    if (!audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) try { audioCtx = new AC(); } catch (e) {}
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      try { audioCtx.resume(); } catch (e) {}
    }
    return audioCtx;
  }

  function sfxTap(myTeam) {
    var ac = ensureAudio();
    if (!ac) return;
    var now = ac.currentTime;
    var osc = ac.createOscillator();
    var gain = ac.createGain();
    osc.type = 'triangle';
    var base = myTeam === 0 ? 155 : 175;
    osc.frequency.setValueAtTime(base + Math.random() * 22, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.055);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  function sfxTick(high) {
    var ac = ensureAudio();
    if (!ac) return;
    var now = ac.currentTime;
    var osc = ac.createOscillator();
    var gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(high ? 660 : 440, now);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  function sfxWin(didWin) {
    var ac = ensureAudio();
    if (!ac) return;
    var notes = didWin ? [392, 493.88, 587.33] : [330, 293.66];
    notes.forEach(function (freq, idx) {
      var now = ac.currentTime + idx * 0.075;
      var osc = ac.createOscillator();
      var gain = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.3);
    });
  }

  /* ---------- Bildiriş (Toast) ---------- */
  var toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2400);
  }

  function team(i) { return st.S.teams[i]; }
  function me() {
    if (!st.S) return null;
    for (var i = 0; i < st.S.players.length; i++) {
      if (st.S.players[i].id === st.pid) return st.S.players[i];
    }
    return null;
  }
  function isHost() { return Boolean(st.S && st.S.hostId === st.pid); }

  function roomQuery(code) {
    var b = socket.serverless && socket.getBrokerIndex ? socket.getBrokerIndex() : 0;
    return basePath + '?o=' + code + (b > 0 ? '&b=' + b : '');
  }

  function setSession(code, pid) {
    st.code = code;
    st.pid = pid;
    saved = { code: code, pid: pid };
    lsSet('oyun.session', JSON.stringify(saved));
    toastEl.classList.remove('show');
    try { history.replaceState(null, '', roomQuery(code)); } catch (e) {}
    if (st.S) render();
  }

  function clearSession(goHome) {
    st.S = null;
    st.pid = null;
    st.code = null;
    st.selectedPid = null;
    saved = null;
    lsDel('oyun.session');
    if (goHome) {
      urlCode = null;
      try { history.replaceState(null, '', basePath); } catch (e) {}
    }
    render();
  }

  /* ---------- Canvas FX (Uçgunlar we ýeňiş konfetti) ---------- */
  function resizeFx() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    fxCanvas.width = Math.floor(window.innerWidth * dpr);
    fxCanvas.height = Math.floor(window.innerHeight * dpr);
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resizeFx);
  resizeFx();

  function spawnConfetti(winnerTeam) {
    if (reducedMotion) return;
    var palette = winnerTeam === 0
      ? ['#D96B43', '#E5A93C', '#F2EFE9']
      : ['#4F8FB8', '#E5A93C', '#F2EFE9'];
    var cx = winnerTeam === 0 ? window.innerWidth * 0.22 : window.innerWidth * 0.78;
    var cy = window.innerHeight * 0.34;
    for (var i = 0; i < 38; i++) {
      var ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.3;
      var spd = 160 + Math.random() * 320;
      phys.particles.push({
        x: cx + (Math.random() - 0.5) * 40,
        y: cy + (Math.random() - 0.5) * 20,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 60,
        w: 5 + Math.random() * 5,
        h: 3 + Math.random() * 4,
        rot: Math.random() * 6.28,
        vr: (Math.random() - 0.5) * 10,
        life: 0,
        max: 0.9 + Math.random() * 0.6,
        color: palette[i % palette.length]
      });
    }
  }

  function spawnKnotSpark() {
    if (reducedMotion || phys.particles.length > 70) return;
    var knotEl = document.getElementById('knotRig');
    if (!knotEl) return;
    var rect = knotEl.getBoundingClientRect();
    if (!rect.width && !rect.left) return;
    phys.particles.push({
      x: rect.left,
      y: rect.top,
      vx: (Math.random() - 0.5) * 130,
      vy: -40 - Math.random() * 90,
      w: 3,
      h: 3,
      rot: 0,
      vr: 0,
      life: 0,
      max: 0.32 + Math.random() * 0.18,
      color: '#E5A93C'
    });
  }

  /* ---------- 60fps Animasiýa we Ýüp Fizikasy ---------- */
  function frame(ts) {
    var dt = phys.lastTs ? Math.min(0.05, (ts - phys.lastTs) / 1000) : 0.016;
    phys.lastTs = ts;

    var g = st.S && st.S.game;
    if (g) {
      // Ýüpüň pruşin (spring-damper) hereketi: tebigy agram we inersiýa
      var goal = phys.targetPos + phys.localKick;
      phys.localKick *= Math.pow(0.02, dt);

      if (reducedMotion) {
        phys.pos = goal;
        phys.vel = 0;
        phys.flagAngle = 0;
      } else {
        var stiffness = 150;
        var damping = 18;
        var acc = (goal - phys.pos) * stiffness - phys.vel * damping;
        phys.vel += acc * dt;
        phys.pos += phys.vel * dt;
        phys.pos = Math.max(-1.04, Math.min(1.04, phys.pos));

        // Baýdagyň inersiýa bilen yrgyldamasy (Follow-through)
        var targetAngle = Math.max(-28, Math.min(28, -phys.vel * 16));
        var fAcc = (targetAngle - phys.flagAngle) * 120 - phys.flagVel * 12;
        phys.flagVel += fAcc * dt;
        phys.flagAngle += phys.flagVel * dt;
      }

      phys.tension += (phys.targetTension - phys.tension) * Math.min(1, dt * 10);

      var ropeWrap = document.getElementById('ropeWrap');
      var knotRig = document.getElementById('knotRig');
      var pennant = document.getElementById('pennant');
      var arenaGlow = document.getElementById('arenaGlow');
      var goalA = document.getElementById('goalA');
      var goalB = document.getElementById('goalB');

      if (knotRig && ropeWrap) {
        var jitterY = (!reducedMotion && g.phase === 'play' && phys.tension > 0.25)
          ? Math.sin(ts * 0.055) * phys.tension * 2.2
          : 0;
        var pct = 50 + phys.pos * 44;
        knotRig.style.left = pct + '%';
        knotRig.style.transform = 'translateY(' + jitterY.toFixed(2) + 'px)';
        ropeWrap.style.transform = 'translate(' + (phys.pos * 18).toFixed(2) + '%,' + jitterY.toFixed(2) + 'px)';
        if (pennant) pennant.style.transform = 'rotate(' + phys.flagAngle.toFixed(1) + 'deg)';

        if (arenaGlow) {
          var g0 = Math.max(0.06, Math.min(0.36, 0.10 + Math.max(0, -phys.pos) * 0.26));
          var g1 = Math.max(0.06, Math.min(0.36, 0.10 + Math.max(0, phys.pos) * 0.26));
          arenaGlow.style.setProperty('--g0', g0.toFixed(2));
          arenaGlow.style.setProperty('--g1', g1.toFixed(2));
        }
        if (goalA) goalA.classList.toggle('hot', phys.pos < -0.62);
        if (goalB) goalB.classList.toggle('hot', phys.pos > 0.62);

        if (g.phase === 'play' && phys.tension > 0.55 && Math.random() < phys.tension * 0.35) {
          spawnKnotSpark();
        }
      }
    }

    // Bölejikleri (konfetti / uçgun) çyzmak
    if (phys.particles.length) {
      fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (var i = phys.particles.length - 1; i >= 0; i--) {
        var pt = phys.particles[i];
        pt.life += dt;
        if (pt.life >= pt.max) {
          phys.particles.splice(i, 1);
          continue;
        }
        pt.vy += 520 * dt;
        pt.vx *= Math.pow(0.45, dt);
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.rot += pt.vr * dt;
        var alpha = 1 - pt.life / pt.max;
        fxCtx.save();
        fxCtx.globalAlpha = alpha;
        fxCtx.translate(pt.x, pt.y);
        fxCtx.rotate(pt.rot);
        fxCtx.fillStyle = pt.color;
        fxCtx.fillRect(-pt.w / 2, -pt.h / 2, pt.w, pt.h);
        fxCtx.restore();
      }
    } else {
      fxCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  /* ---------- Birikme we otag barlagy ---------- */
  function verifyUrlRoom() {
    if (!urlCode || st.S || socket.serverless) return;
    socket.emit('room:peek', { code: urlCode }, function (res) {
      if (!res || !res.exists) {
        var dead = urlCode;
        urlCode = null;
        saved = null;
        lsDel('oyun.session');
        try { history.replaceState(null, '', basePath); } catch (e) {}
        render();
        toast(dead + ' otagy ýapyldy — täze otag açyp bilersiňiz');
      }
    });
  }

  function resume() {
    if (!saved) {
      verifyUrlRoom();
      return;
    }
    socket.emit('room:join', { code: saved.code, pid: saved.pid, name: st.name }, function (res) {
      if (res && res.ok) {
        setSession(res.code, res.pid);
      } else {
        saved = null;
        lsDel('oyun.session');
        if (res && res.notFound && urlCode) {
          urlCode = null;
          try { history.replaceState(null, '', basePath); } catch (e) {}
          toast('Öňki otag ýapyldy');
        } else if (res && res.error) {
          st.err = res.error;
        }
        render();
      }
    });
  }

  socket.on('connect', function () {
    st.connected = true;
    updateStatus();
    resume();
  });
  socket.on('disconnect', function () {
    st.connected = false;
    updateStatus();
  });
  socket.on('room:state', function (s) {
    st.S = s;
    if (s.game) {
      phys.targetPos = s.game.pos;
      phys.targetTension = s.game.tension || 0;
      var rk = s.game.round + ':' + (s.game.result ? s.game.result.seq : 0);
      if (s.game.phase === 'countdown' && st.activeRoundKey !== rk) {
        st.activeRoundKey = rk;
        st.myRoundTaps = 0;
        st.lastCdShown = 0;
        phys.pos = 0;
        phys.vel = 0;
      }
      if ((s.game.phase === 'roundEnd' || s.game.phase === 'final') && s.game.result) {
        var ck = s.game.phase + ':' + s.game.round + ':' + s.game.result.seq;
        if (st.celebratedKey !== ck) {
          st.celebratedKey = ck;
          var mine = me();
          var w = s.game.phase === 'final' && s.game.final ? s.game.final.winner : s.game.result.winner;
          if (w >= 0) {
            spawnConfetti(w);
            sfxWin(!mine || mine.team === w);
          }
        }
      }
    }
    render();
  });
  socket.on('room:kicked', function () { clearSession(true); toast('Siz otagdan çykaryldyňyz'); });
  socket.on('room:replaced', function () { clearSession(true); toast('Başga penjirede açyldy'); });
  socket.on('game:tick', function (d) { applyTick(d); });

  function updateStatus() {
    var el = document.getElementById('status');
    if (!el) return;
    el.className = 'status' + (st.connected ? '' : ' off');
    el.innerHTML = '<i></i>' + (st.connected ? 'Birikdi' : 'Birikýär...');
  }

  function soundBtnHtml() {
    return '<button class="icon-btn' + (st.sound ? ' on' : '') + '" data-act="sound" aria-label="Ses">' +
      icon(st.sound ? 'volOn' : 'volOff') + '</button>';
  }

  /* ---------- Ekran Render ---------- */
  function render() {
    if (st.S) {
      var root = document.documentElement.style;
      root.setProperty('--t0', st.S.teams[0].color);
      root.setProperty('--t1', st.S.teams[1].color);
    }
    if (!st.S) return renderHome();
    if (st.S.phase === 'lobby') return renderLobby();
    return renderGame();
  }

  /* ----- 1. Baş sahypa ----- */
  function renderHome() {
    var key = 'home:' + (urlCode || '') + ':' + (st.sound ? 1 : 0);
    if (st.screen !== key) {
      st.screen = key;
      app.innerHTML =
        '<div class="wrap home screen-enter">' +
          '<div class="bar">' +
            '<span class="brand"><span class="brand-knot"></span>Çek-çek</span>' +
            '<div class="bar-right">' + soundBtnHtml() + '<span id="status" class="status"></span></div>' +
          '</div>' +
          '<div class="hero-box">' +
            '<div class="hero-rope" aria-hidden="true"><div class="hero-rope-line"></div><div class="hero-knot"></div></div>' +
            '<h1>' + (urlCode ? 'Otag ' + esc(urlCode) + ' saňa garaşýar' : 'Topar bolup ýüpi öz tarapyňa çek') + '</h1>' +
            '<p class="sub">' +
              (urlCode
                ? 'Adyňy ýazyp göni oýna goşul. Hasap açmak gerek däl.'
                : 'Otag aç, salgyny Link toparyňa ugrat. Hemmeler girip iki topara bölünýär.') +
            '</p>' +
          '</div>' +
          '<div class="form-stack">' +
            '<input id="name" class="field" maxlength="16" autocomplete="off" placeholder="Adyňyzy ýazyň" value="' + esc(st.name) + '">' +
            (urlCode
              ? '<button class="btn primary block" data-act="join">Otaga goşul</button>' +
                '<button class="link-sub" data-act="clearUrl">Başga täze otag aç</button>'
              : '<button class="btn primary block" data-act="create">Täze otag aç</button>' +
                '<div class="or">ýa-da kod bilen</div>' +
                '<div class="row">' +
                  '<input id="code" class="field code-input" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="ABCD">' +
                  '<button class="btn" data-act="join" style="flex:0 0 116px">Goşul</button>' +
                '</div>') +
            '<div class="err" id="err">' + esc(st.err) + '</div>' +
          '</div>' +
        '</div>';

      var n = document.getElementById('name');
      if (n) n.addEventListener('keydown', function (e) { if (e.key === 'Enter') act(urlCode ? 'join' : 'create'); });
      var c = document.getElementById('code');
      if (c) c.addEventListener('keydown', function (e) { if (e.key === 'Enter') act('join'); });
    } else {
      var errEl = document.getElementById('err');
      if (errEl) errEl.textContent = st.err;
    }
    updateStatus();
  }

  function readName() {
    var el = document.getElementById('name');
    var n = (el ? el.value : st.name || '').trim();
    if (!n) {
      showErr('Ilki adyňyzy ýazyň');
      if (el) el.focus();
      return null;
    }
    st.name = n;
    lsSet('oyun.name', n);
    return n;
  }

  function showErr(m) {
    st.err = m;
    var e = document.getElementById('err');
    if (e) {
      e.textContent = m;
      e.classList.remove('shake');
      void e.offsetWidth;
      e.classList.add('shake');
    }
  }

  /* ----- 2. Garaşyş otagy (Durnukly DOM, düwmeler ýitmeýär!) ----- */
  function renderTeamColumn(t) {
    var S = st.S, host = isHost(), mine = me();
    var members = S.players.filter(function (p) { return p.team === t; });
    var canSwitch = mine && mine.team !== t;
    var items = members.length
      ? members.map(function (p) {
          var canManage = host && p.id !== st.pid;
          var open = canManage && st.selectedPid === p.id;
          var cls = 'pl' + (p.id === st.pid ? ' me' : '') + (p.connected ? '' : ' off') + (canManage ? ' host-tap' : '');
          return '<li class="' + cls + '"' + (canManage ? ' data-act="pickPlayer" data-pid="' + p.id + '"' : '') + '>' +
            '<div class="pl-main">' +
              '<span class="nm">' + esc(p.name) + '</span>' +
              (p.id === S.hostId ? '<span class="crown" title="Otag eýesi">' + icon('crown') + '</span>' : '') +
              (p.connected ? '' : '<span class="tag">offline</span>') +
            '</div>' +
            (open
              ? '<div class="pl-menu">' +
                  '<button data-act="move" data-pid="' + p.id + '" data-team="' + (1 - t) + '">Topar çalyş</button>' +
                  '<button class="danger" data-act="kick" data-pid="' + p.id + '">Çykar</button>' +
                '</div>'
              : '') +
          '</li>';
        }).join('')
      : '<li class="team-empty">Heniz oýunçy ýok</li>';

    return '<div class="team" style="--c:' + team(t).color + '">' +
      '<div class="team-head"><b>' + esc(team(t).name) + '</b><span class="count-pill">' + members.length + '</span></div>' +
      '<ul class="team-list">' + items + '</ul>' +
      (canSwitch ? '<button class="switch-btn" data-act="team" data-team="' + t + '">Şu topara geç</button>' : '') +
    '</div>';
  }

  function segHtml(key, vals, cur, suffix) {
    return '<div class="seg">' + vals.map(function (v) {
      return '<button class="' + (v === cur ? 'on' : '') + '" data-act="set" data-key="' + key + '" data-val="' + v + '">' + v + (suffix || '') + '</button>';
    }).join('') + '</div>';
  }

  function renderLobby() {
    var S = st.S, host = isHost(), set = S.settings;
    var onlineCount = 0;
    S.players.forEach(function (p) { if (p.connected) onlineCount++; });
    var solo = onlineCount <= 1;

    if (st.screen !== 'lobby') {
      st.screen = 'lobby';
      app.innerHTML =
        '<div class="wrap screen-enter">' +
          '<div class="bar">' +
            '<span class="brand"><span class="brand-knot"></span>Çek-çek</span>' +
            '<div class="bar-right"><span id="soundSlot"></span><span id="status" class="status"></span><button class="ghost" data-act="leave">Çyk</button></div>' +
          '</div>' +
          '<div class="invite-bar">' +
            '<div class="invite-left"><span class="invite-caption">Dostlaryňy çagyr · Kod</span><span class="invite-code" id="lobbyCode"></span></div>' +
            '<div class="invite-actions">' +
              '<button class="btn primary sm" data-act="share">' + icon('share') + 'Paýlaş</button>' +
              '<button class="btn sm" data-act="copy">' + icon('copy') + 'Göçür</button>' +
            '</div>' +
          '</div>' +
          '<div class="teams" id="lobbyTeams"></div>' +
          '<div class="lobby-controls" id="lobbyControls"></div>' +
          '<div class="sticky-cta" id="lobbyCta"></div>' +
        '</div>';
    }

    var soundSlot = document.getElementById('soundSlot');
    if (soundSlot) soundSlot.innerHTML = soundBtnHtml();

    var codeEl = document.getElementById('lobbyCode');
    if (codeEl && codeEl.textContent !== S.code) codeEl.textContent = S.code;

    var teamsEl = document.getElementById('lobbyTeams');
    var teamsHtml = renderTeamColumn(0) + renderTeamColumn(1);
    if (teamsEl && teamsEl._last !== teamsHtml) {
      teamsEl._last = teamsHtml;
      teamsEl.innerHTML = teamsHtml;
    }

    var ctrlEl = document.getElementById('lobbyControls');
    if (ctrlEl) {
      var ctrlMode = host ? 'host' : 'guest';
      if (ctrlEl._mode !== ctrlMode) {
        ctrlEl._mode = ctrlMode;
        ctrlEl.innerHTML = host
          ? '<div class="host-strip">' +
              '<div class="set-line"><span class="set-label">Raund</span>' + segHtml('rounds', [1, 3, 5], set.rounds, '') + '</div>' +
              '<div class="set-line"><span class="set-label">Wagt</span>' + segHtml('seconds', [20, 30, 45], set.seconds, ' s') + '</div>' +
            '</div>'
          : '<div class="guest-summary" id="guestSum"></div>';
      }
      if (host) {
        var btns = ctrlEl.querySelectorAll('button[data-act="set"]');
        for (var bi = 0; bi < btns.length; bi++) {
          var b = btns[bi];
          b.classList.toggle('on', Number(b.dataset.val) === set[b.dataset.key]);
        }
      } else {
        var gs = document.getElementById('guestSum');
        if (gs) gs.textContent = set.rounds + ' raund · ' + set.seconds + ' sekunt · Otag eýesi oýny başlaýar';
      }
    }

    var ctaEl = document.getElementById('lobbyCta');
    if (ctaEl) {
      var ctaMode = host ? 'host' : 'guest';
      if (ctaEl._mode !== ctaMode) {
        ctaEl._mode = ctaMode;
        ctaEl.innerHTML = host
          ? '<div class="cta-row">' +
              '<button class="btn shuffle-btn" id="shufBtn" data-act="shuffle">' + icon('shuffle') + 'Garyş</button>' +
              '<button class="btn primary start-btn" id="startBtn" data-act="start"></button>' +
            '</div>' +
            '<div class="hint" id="soloHint"></div>'
          : '<div class="hint" id="guestHint"></div>';
      }
      if (host) {
        var shufBtn = document.getElementById('shufBtn');
        var startBtn = document.getElementById('startBtn');
        var soloHint = document.getElementById('soloHint');
        if (shufBtn) shufBtn.style.display = onlineCount >= 2 ? '' : 'none';
        if (startBtn) startBtn.textContent = solo ? 'Synag oýny (Robot bilen)' : 'Oýuna başla (' + onlineCount + ' oýunçy)';
        if (soloHint) {
          soloHint.style.display = solo ? '' : 'none';
          soloHint.textContent = 'Dostlaryň salgy bilen girende hakyky topar oýny başlaýar';
        }
      } else {
        var gh = document.getElementById('guestHint');
        if (gh) gh.textContent = 'Otag eýesiniň başlatmagyna garaşylýar (' + onlineCount + ' oýunçy taýyn)';
      }
    }

    updateStatus();
  }

  /* ----- 3. Oýun meýdançasy ----- */
  function dotsHtml(g, t) {
    var h = '';
    for (var i = 0; i < g.need; i++) h += '<i class="' + (i < g.wins[t] ? 'on' : '') + '"></i>';
    return '<div class="dots">' + h + '</div>';
  }

  function reasonText(r) {
    if (r.winner < 0) return 'Güýçler deň boldy — raund gaýtalanýar!';
    if (r.reason === 'rope') return 'Ýüp pelle çyzygyndan geçirildi!';
    if (r.reason === 'forfeit') return 'Garşydaş toparda işjeň oýunçy galmady';
    return 'Wagt gutardy — öňdäki topar aldy';
  }

  function topListHtml(arr) {
    if (!arr || !arr.length) return '';
    return '<ol class="list">' + arr.map(function (r, idx) {
      return '<li style="--c:' + team(r.team).color + ';--i:' + idx + '"><i></i><span>' + esc(r.name) + '</span><b>' + r.taps + ' basyş</b></li>';
    }).join('') + '</ol>';
  }

  function overlayHtml(g, secs) {
    if (g.phase === 'countdown') {
      var n = Math.max(1, secs);
      return '<div class="stage-overlay">' +
        '<div class="cd-card">' +
          '<span class="cd-round">Raund ' + g.round + ' / ' + g.roundsTotal + '</span>' +
          '<div class="cd-num" id="cd">' + n + '</div>' +
          '<p class="cd-hint">Çalt-çalt basmaga taýyn bol!</p>' +
        '</div>' +
      '</div>';
    }
    if (g.phase === 'roundEnd' && g.result) {
      var r = g.result;
      var title = r.winner >= 0
        ? '<h2 class="win-team" style="--c:' + team(r.winner).color + '">' + esc(team(r.winner).name) + ' topar raundy aldy!</h2>'
        : '<h2>Deňme-deň!</h2>';
      return '<div class="stage-overlay">' +
        '<div class="sheet delayed">' +
          title +
          '<p class="reason">' + reasonText(r) + '</p>' +
          '<div class="score-pill">' + g.wins[0] + ' : ' + g.wins[1] + '</div>' +
          (r.top.length ? '<div class="mvp-title">Iň çalt barmaklar</div>' + topListHtml(r.top) : '') +
        '</div>' +
      '</div>';
    }
    if (g.phase === 'final' && g.final) {
      var w = g.final.winner;
      var host = isHost();
      return '<div class="stage-overlay">' +
        '<div class="sheet delayed">' +
          '<div class="mvp-title">Oýun tamamlandy</div>' +
          '<h2 class="win-team" style="--c:' + team(w).color + '">' + esc(team(w).name) + ' topar ýeňdi!</h2>' +
          '<div class="score-pill">' + g.wins[0] + ' : ' + g.wins[1] + '</div>' +
          (g.final.top.length ? '<div class="mvp-title">Oýnuň iň çalt oýunçylary</div>' + topListHtml(g.final.top) : '') +
          (host
            ? '<div class="row" style="width:100%;margin-top:6px">' +
                '<button class="btn primary" data-act="rematch">Ýene oýna</button>' +
                '<button class="btn" data-act="lobby">Otaga dolan</button>' +
              '</div>'
            : '<p class="reason">Otag eýesiniň kararyna garaşylýar...</p>') +
        '</div>' +
      '</div>';
    }
    return '';
  }

  function renderGame() {
    var S = st.S, g = S.game;
    if (!g) return;
    var mine = me();
    var myTeam = mine ? mine.team : 0;
    var secs = Math.ceil(g.left / 1000);
    var tapOn = g.phase === 'play';

    if (st.screen !== 'game') {
      st.screen = 'game';
      app.innerHTML =
        '<div class="wrap game screen-enter">' +
          '<div class="bar">' +
            '<span class="brand"><span class="brand-knot"></span>Çek-çek</span>' +
            '<div class="bar-right">' +
              '<span id="soundSlot"></span>' +
              '<span id="hostStopSlot"></span>' +
            '</div>' +
          '</div>' +
          '<div class="hud">' +
            '<div class="sc" style="--c:var(--t0)">' +
              '<div class="sc-top"><b>' + esc(team(0).name) + '</b><span id="dots0"></span></div>' +
              '<small id="cnt0"></small>' +
            '</div>' +
            '<div class="mid">' +
              '<div class="timer" id="timer">' + (g.phase === 'play' ? secs : g.seconds) + '</div>' +
              '<div class="round-lbl" id="roundLbl"></div>' +
            '</div>' +
            '<div class="sc r" style="--c:var(--t1)">' +
              '<div class="sc-top"><b>' + esc(team(1).name) + '</b><span id="dots1"></span></div>' +
              '<small id="cnt1"></small>' +
            '</div>' +
          '</div>' +
          '<div class="arena">' +
            '<div class="arena-glow" id="arenaGlow"></div>' +
            '<div class="arena-top">' +
              '<span class="goal-tag" style="--c:var(--t0)"><i></i>' + esc(team(0).name) + ' tarap</span>' +
              '<span class="goal-tag" style="--c:var(--t1)">' + esc(team(1).name) + ' tarap<i></i></span>' +
            '</div>' +
            '<div class="rope-stage">' +
              '<div class="goal-zone a" id="goalA"></div>' +
              '<div class="goal-zone b" id="goalB"></div>' +
              '<div class="center-mark"></div>' +
              '<div class="rope-wrap" id="ropeWrap"><div class="rope-body"></div></div>' +
              '<div class="knot-rig" id="knotRig">' +
                '<div class="pennant" id="pennant">' +
                  '<svg viewBox="0 0 24 32"><path d="M2 0h20v24l-10 8L2 24z" fill="#E5A93C"/></svg>' +
                '</div>' +
                '<div class="knot-ball"></div>' +
              '</div>' +
            '</div>' +
            '<div class="arena-foot">' +
              '<span class="my-badge" id="myBadge"></span>' +
              '<span class="my-taps" id="myTaps"></span>' +
            '</div>' +
          '</div>' +
          '<button class="tap-pad" id="tap"></button>' +
          '<div id="overlaySlot"></div>' +
        '</div>';
      bindTapPad();
    }

    var soundSlot = document.getElementById('soundSlot');
    if (soundSlot) soundSlot.innerHTML = soundBtnHtml();

    var stopSlot = document.getElementById('hostStopSlot');
    if (stopSlot) {
      var stopHtml = isHost() && g.phase !== 'final' ? '<button class="ghost" data-act="lobby">Otaga dolan</button>' : '';
      if (stopSlot._last !== stopHtml) { stopSlot._last = stopHtml; stopSlot.innerHTML = stopHtml; }
    }

    var d0 = document.getElementById('dots0');
    var d1 = document.getElementById('dots1');
    if (d0) d0.innerHTML = dotsHtml(g, 0);
    if (d1) d1.innerHTML = dotsHtml(g, 1);

    updateTeamCounts(g.n, g.botTeam);

    var rLbl = document.getElementById('roundLbl');
    if (rLbl) rLbl.textContent = 'Raund ' + g.round + '/' + g.roundsTotal;

    var timerEl = document.getElementById('timer');
    if (timerEl) {
      var shownSec = g.phase === 'play' ? secs : g.seconds;
      timerEl.textContent = shownSec;
      timerEl.classList.toggle('urgent', g.phase === 'play' && shownSec <= 5 && shownSec > 0);
    }

    var badgeEl = document.getElementById('myBadge');
    if (badgeEl) {
      badgeEl.style.setProperty('--c', team(myTeam).color);
      badgeEl.innerHTML = '<i></i>Seniň toparyň: ' + esc(team(myTeam).name);
    }
    var tapsEl = document.getElementById('myTaps');
    if (tapsEl) tapsEl.textContent = st.myRoundTaps + ' basyş';

    var tapBtn = document.getElementById('tap');
    if (tapBtn) {
      tapBtn.style.setProperty('--c', team(myTeam).color);
      tapBtn.className = 'tap-pad' + (tapOn ? '' : ' off');
      var wantTapHtml = tapOn
        ? '<span class="tap-title">BAS!</span><span class="tap-sub">Iki başam barmak bilen çalt-çalt bas</span>'
        : '<span class="tap-title">' + (g.phase === 'countdown' ? 'Taýyn bol...' : 'Raund tamamlandy') + '</span>';
      if (tapBtn._last !== wantTapHtml) {
        tapBtn._last = wantTapHtml;
        tapBtn.innerHTML = wantTapHtml;
      }
    }

    var ovKey = g.phase + ':' + g.round + ':' + (g.result ? g.result.seq + ':' + g.result.winner : '') + ':' + (isHost() ? 1 : 0);
    var ovSlot = document.getElementById('overlaySlot');
    if (ovSlot && ovSlot._key !== ovKey) {
      ovSlot._key = ovKey;
      ovSlot.innerHTML = overlayHtml(g, secs);
      if (g.phase === 'countdown') {
        var cVal = Math.max(1, secs);
        if (st.lastCdShown !== cVal) { st.lastCdShown = cVal; sfxTick(false); }
      } else if (g.phase === 'play') {
        sfxTick(true);
      }
    }
  }

  function updateTeamCounts(n, botTeam) {
    var c0 = document.getElementById('cnt0');
    var c1 = document.getElementById('cnt1');
    if (c0) c0.textContent = botTeam === 0 ? 'Robot' : n[0] + ' oýunçy';
    if (c1) c1.textContent = botTeam === 1 ? 'Robot' : n[1] + ' oýunçy';
  }

  function applyTick(d) {
    var g = st.S && st.S.game;
    if (!g) return;
    if (d.n) updateTeamCounts(d.n, g.botTeam);

    if (d.ph === 'countdown') {
      var n = Math.max(1, Math.ceil(d.l / 1000));
      var cd = document.getElementById('cd');
      if (cd && st.lastCdShown !== n) {
        st.lastCdShown = n;
        cd.textContent = n;
        cd.style.animation = 'none';
        void cd.offsetWidth;
        cd.style.animation = '';
        sfxTick(false);
      }
    } else if (d.ph === 'play') {
      var secs = Math.ceil(d.l / 1000);
      var t = document.getElementById('timer');
      if (t) {
        if (t.textContent !== String(secs)) t.textContent = secs;
        t.classList.toggle('urgent', secs <= 5 && secs > 0);
      }
      phys.targetPos = d.p;
      if (typeof d.t === 'number') phys.targetTension = d.t;
    }
  }

  /* ---------- Basyş (Multi-touch, 2 başam barmak goldawy) ---------- */
  function bindTapPad() {
    var el = document.getElementById('tap');
    if (!el) return;
    var activePointers = 0;

    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      var g = st.S && st.S.game;
      if (!g || g.phase !== 'play') return;

      activePointers++;
      el.classList.add('pressed');

      if (st.tapsPending < 14) {
        st.tapsPending++;
        st.myRoundTaps++;
        var tapsEl = document.getElementById('myTaps');
        if (tapsEl) tapsEl.textContent = st.myRoundTaps + ' basyş';

        var mine = me();
        var myTeam = mine ? mine.team : 0;
        // Öz ekranyňda dessine kiçijik fiziki çekiş duýgusy
        phys.localKick += (myTeam === 0 ? -0.012 : 0.012);
        phys.localKick = Math.max(-0.04, Math.min(0.04, phys.localKick));

        sfxTap(myTeam);
        if (navigator.vibrate) try { navigator.vibrate(7); } catch (err) {}

        if (!reducedMotion) {
          var rect = el.getBoundingClientRect();
          var rx = (e.clientX || rect.left + rect.width / 2) - rect.left;
          var ry = (e.clientY || rect.top + rect.height / 2) - rect.top;

          var rip = document.createElement('span');
          rip.className = 'ripple';
          rip.style.left = rx + 'px';
          rip.style.top = ry + 'px';
          el.appendChild(rip);
          setTimeout(function () { if (rip.parentNode) rip.parentNode.removeChild(rip); }, 500);

          if (st.myRoundTaps % 2 === 1) {
            var p1 = document.createElement('span');
            p1.className = 'plus-one';
            p1.textContent = '+1';
            p1.style.left = rx + 'px';
            p1.style.top = (ry - 10) + 'px';
            el.appendChild(p1);
            setTimeout(function () { if (p1.parentNode) p1.parentNode.removeChild(p1); }, 540);
          }
        }
      }
    });

    function release() {
      activePointers = Math.max(0, activePointers - 1);
      if (activePointers === 0) el.classList.remove('pressed');
    }
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('pointerleave', release);
  }

  setInterval(function () {
    var g = st.S && st.S.game;
    if (!g || g.phase !== 'play') {
      st.tapsPending = 0;
      return;
    }
    while (st.tapsPending > 0) {
      var n = Math.min(4, st.tapsPending);
      st.tapsPending -= n;
      socket.emit('game:tap', { n: n });
    }
  }, 80);

  /* ---------- Hereketler ---------- */
  function shareUrl() { return location.origin + roomQuery(st.S.code); }
  function copyText(txt) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(txt).then(function () { toast('Salgy göçürildi!'); }, fallbackCopy);
    }
    fallbackCopy();
    function fallbackCopy() {
      var ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      toast(ok ? 'Salgy göçürildi!' : txt);
    }
  }

  function act(name, el) {
    var d = el ? el.dataset : {};
    ensureAudio();
    switch (name) {
      case 'sound':
        st.sound = !st.sound;
        lsSet('oyun.sound', st.sound ? '1' : '0');
        toast(st.sound ? 'Ses açyldy' : 'Ses ýapyldy');
        render();
        break;
      case 'clearUrl':
        urlCode = null;
        st.err = '';
        try { history.replaceState(null, '', basePath); } catch (e) {}
        render();
        break;
      case 'create': {
        var n = readName();
        if (!n) return;
        socket.emit('room:create', { name: n }, function (res) {
          if (res && res.ok) { st.err = ''; setSession(res.code, res.pid); }
          else showErr((res && res.error) || 'Ýalňyşlyk ýüze çykdy');
        });
        break;
      }
      case 'join': {
        var nm = readName();
        if (!nm) return;
        var codeEl = document.getElementById('code');
        var code = urlCode || (codeEl ? codeEl.value.trim().toUpperCase() : '');
        if (code.length !== 4) return showErr('4 harply otag kodyny ýazyň');
        socket.emit('room:join', {
          code: code,
          name: nm,
          pid: saved && saved.code === code ? saved.pid : undefined
        }, function (res) {
          if (res && res.ok) {
            st.err = '';
            setSession(res.code, res.pid);
          } else if (res && res.notFound && urlCode) {
            urlCode = null;
            try { history.replaceState(null, '', basePath); } catch (e) {}
            st.err = '';
            render();
            toast('Ol otag ýapyldy — täze otag açyp bilersiňiz');
          } else {
            showErr((res && res.error) || 'Ýalňyşlyk ýüze çykdy');
          }
        });
        break;
      }
      case 'leave':
        socket.emit('room:leave');
        clearSession(true);
        break;
      case 'share': {
        var url = shareUrl();
        if (navigator.share) {
          navigator.share({ title: 'Çek-çek', text: 'Gel, Çek-çek oýnaýarys! Otag: ' + st.S.code, url: url }).catch(function () {});
        } else {
          copyText(url);
        }
        break;
      }
      case 'copy':
        copyText(shareUrl());
        break;
      case 'team':
        st.selectedPid = null;
        socket.emit('lobby:team', { team: Number(d.team) });
        break;
      case 'pickPlayer':
        st.selectedPid = st.selectedPid === d.pid ? null : d.pid;
        renderLobby();
        break;
      case 'move':
        st.selectedPid = null;
        socket.emit('host:move', { pid: d.pid, team: Number(d.team) });
        break;
      case 'kick':
        st.selectedPid = null;
        socket.emit('host:kick', { pid: d.pid });
        toast('Oýunçy otagdan çykaryldy');
        break;
      case 'shuffle':
        st.selectedPid = null;
        socket.emit('host:shuffle');
        break;
      case 'set': {
        var o = {};
        o[d.key] = Number(d.val);
        socket.emit('host:settings', o);
        break;
      }
      case 'start':
        socket.emit('host:start', {}, function (res) {
          if (res && res.error) toast(res.error);
        });
        break;
      case 'rematch':
        socket.emit('host:rematch');
        break;
      case 'lobby':
        socket.emit('host:lobby');
        break;
    }
  }

  app.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el || el.disabled) return;
    e.stopPropagation();
    act(el.dataset.act, el);
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && !socket.connected) {
      socket.connect();
    }
  });

  // Render mugt serwerini oýun wagtynda oýa saklamak üçin
  setInterval(function () {
    if (st.S && !socket.serverless) fetch('./healthz').catch(function () {});
  }, 4 * 60 * 1000);

  render();
})();
