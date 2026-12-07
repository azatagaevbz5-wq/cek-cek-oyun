'use strict';
// Çek-çek (halat çekme): iki topar telefonda çalt basýar, halat ýeňýän tarapa süýşýär.
// Adalat: her basyş topardaky işjeň oýunçy sanyna bölünýär, şonuň üçin kiçi topar ejiz bolmaýar.

const TICK_MS = 80;
const COUNTDOWN_MS = 3000;
const ROUND_END_MS = 3800;
const K = 0.032; // bir toparyň ählisi 1 gezek bassa, halat şu ölçegde süýşýär
const DEADBAND = 0.025; // wagt gutaranda bu araçäkden kiçi tapawut = deň
const MAX_TPS = 12.5; // bir oýunçy üçin sekuntda iň köp basyş (hilegärlige garşy)
const BURST = 9;
const FORFEIT_GRACE_MS = 3500;

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));

class CekCek {
  constructor(ctx, settings, opts) {
    this.ctx = ctx;
    this.roundsTotal = settings.rounds;
    this.seconds = settings.seconds;
    this.need = Math.floor(this.roundsTotal / 2) + 1;
    this.practiceBot = Boolean(opts && opts.bot);
    this.botTeam = -1;
    this.wins = [0, 0];
    this.round = 1;
    this.drawSeq = 0;
    this.totalTaps = new Map(); // pid -> jemi basyş
    this.roundTaps = new Map(); // pid -> raund basyş
    this.tapTeam = new Map();   // pid -> topar
    this.buckets = new Map();
    this.n = [0, 0];
    this.emptySince = 0;
    this.pos = 0; // -1 = topar 0 (Gyzyl) ýeňdi, +1 = topar 1 (Gök) ýeňdi
    this.tension = 0; // 0..1 iki toparyň çekiş güýji
    this.teamTaps = [0, 0];
    this.botCarry = 0;
    this.phase = 'countdown';
    this.phaseEnds = 0;
    this.result = null;
    this.final = null;
    this.timer = null;
    this.beginCountdown(true);
  }

  refreshCounts() {
    const c = [0, 0];
    for (const p of this.ctx.players()) {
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
  }

  beginCountdown(silent) {
    this.refreshCounts();
    this.pos = 0;
    this.tension = 0;
    this.teamTaps = [0, 0];
    this.botCarry = 0;
    this.emptySince = 0;
    this.roundTaps = new Map();
    this.buckets = new Map();
    this.phase = 'countdown';
    this.phaseEnds = Date.now() + COUNTDOWN_MS;
    if (!silent) this.ctx.changed();
    this.startTimer();
  }

  startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  beginPlay() {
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
  }

  stepBot(now) {
    if (this.botTeam < 0) return;
    // Janly synag garşydaşy: sekuntda ortaça ~5.0 basyş (tolkunly ritm)
    const wave = 5.0 + 1.3 * Math.sin(now / 650) + 0.6 * Math.cos(now / 290);
    this.botCarry += (wave * TICK_MS) / 1000;
    const whole = Math.floor(this.botCarry);
    if (whole > 0) {
      this.botCarry -= whole;
      this.teamTaps[this.botTeam] += whole;
      const bid = '__bot__';
      this.tapTeam.set(bid, this.botTeam);
      this.roundTaps.set(bid, (this.roundTaps.get(bid) || 0) + whole);
      this.totalTaps.set(bid, (this.totalTaps.get(bid) || 0) + whole);
    }
  }

  tick() {
    const now = Date.now();
    const left = Math.max(0, this.phaseEnds - now);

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

      const n0 = Math.max(1, this.n[0]);
      const n1 = Math.max(1, this.n[1]);
      const r0 = this.teamTaps[0] / n0;
      const r1 = this.teamTaps[1] / n1;
      this.teamTaps = [0, 0];

      // Dartgynlylyk (0..1): iki tarap hem çalt basanda ýüp titräp uçgun çykýar
      const instTension = Math.min(1, (r0 + r1) / ((14 * TICK_MS) / 1000));
      this.tension = Math.round((this.tension * 0.65 + instTension * 0.35) * 100) / 100;

      this.pos += K * (r1 - r0);
      this.pos = Math.max(-1, Math.min(1, this.pos));
      const pRound = Math.round(this.pos * 1000) / 1000;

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
  }

  top(map, limit) {
    return [...map.entries()]
      .filter(([, taps]) => taps > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([pid, taps]) => {
        if (pid === '__bot__') {
          return { name: 'Robot garşydaş', team: this.tapTeam.get(pid) || 0, taps };
        }
        const p = this.ctx.player(pid);
        const tm = this.tapTeam.has(pid) ? this.tapTeam.get(pid) : p ? p.team : 0;
        return { name: p ? p.name : 'Oýunçy', team: tm, taps };
      });
  }

  endRound(winner, reason) {
    this.phase = 'roundEnd';
    this.phaseEnds = Date.now() + ROUND_END_MS;
    if (winner >= 0) this.wins[winner]++;
    else this.drawSeq++;
    this.result = {
      round: this.round,
      seq: this.drawSeq,
      winner,
      reason,
      pos: Math.round(this.pos * 1000) / 1000,
      top: this.top(this.roundTaps, 3),
    };
    if (winner >= 0) {
      if (this.wins[winner] >= this.need) {
        this.final = true;
      } else {
        this.round++;
      }
    }
    this.ctx.changed();
  }

  finish() {
    this.stopTimer();
    this.phase = 'final';
    const winner = this.wins[0] >= this.wins[1] ? 0 : 1;
    this.final = { winner, top: this.top(this.totalTaps, 5) };
    this.ctx.changed();
  }

  onAction(pid, type, data) {
    if (type !== 'tap' || this.phase !== 'play') return;
    const p = this.ctx.player(pid);
    if (!p || !p.connected || (p.team !== 0 && p.team !== 1)) return;
    const now = Date.now();
    let b = this.buckets.get(pid);
    if (!b) {
      b = { tokens: BURST, t: now };
      this.buckets.set(pid, b);
    }
    b.tokens = Math.min(BURST, b.tokens + ((now - b.t) / 1000) * MAX_TPS);
    b.t = now;
    const want = clampInt(data && data.n, 0, 4);
    const ok = Math.min(want, Math.floor(b.tokens));
    if (ok <= 0) return;
    b.tokens -= ok;
    this.teamTaps[p.team] += ok;
    this.tapTeam.set(pid, p.team);
    this.roundTaps.set(pid, (this.roundTaps.get(pid) || 0) + ok);
    this.totalTaps.set(pid, (this.totalTaps.get(pid) || 0) + ok);
  }

  publicState() {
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
      finalPending: this.final === true,
    };
  }

  destroy() {
    this.stopTimer();
  }
}

module.exports = {
  id: 'cekcek',
  name: 'Çek-çek',
  defaultSettings: { rounds: 3, seconds: 30 },
  normalizeSettings(raw) {
    const r = raw || {};
    const rounds = [1, 3, 5].includes(Number(r.rounds)) ? Number(r.rounds) : 3;
    const seconds = [20, 30, 45].includes(Number(r.seconds)) ? Number(r.seconds) : 30;
    return { rounds, seconds };
  },
  create(ctx, settings, opts) {
    return new CekCek(ctx, settings, opts);
  },
};
