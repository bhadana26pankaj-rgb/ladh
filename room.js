/* Ladh table controller: runs a game for a set of seats (you, friends, bots).
   No DOM and no networking here, so it can be tested in Node.
   - Host: owns the real game. Used for solo play and for hosting an online room.
   - Client: a friend's copy, which only ever sees its own hand. */
(function (root) {
  'use strict';
  const L = root.Ladh || (typeof require !== 'undefined' ? require('./engine.js') : null);

  const COLORS = ['#3f8f4f', '#3b7dd8', '#c0612b', '#7b4fb5', '#2f8a7a', '#b8406a'];
  const BOT_NAMES = ['Asha', 'Vikram', 'Meera', 'Kabir', 'Zoya', 'Arjun'];
  const SPEED_MS = { 1: 1100, 2: 600, 4: 250 };
  const AUTO_MS = 10000;
  const plainCard = c => ({ s: c.s, r: c.r });

  // How long the table takes to show a finished trick, so the next move waits for it.
  function timing(speed) {
    const f = speed === 4 ? 0.45 : speed === 2 ? 0.7 : 1;
    return { f, throwMs: 400 * f, spotMs: 850 * f, flyMs: 650 * f, bot: SPEED_MS[speed] || 1100 };
  }

  function cleanName(s, fallback) {
    s = String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
    return s || fallback;
  }

  // What one seat is allowed to see.
  function buildView(g, seat, seats, extra) {
    return Object.assign({
      me: seat,
      n: g.n,
      players: g.players.map((p, i) => ({
        name: p.name, count: p.hand.length, out: p.out, place: p.place,
        kind: seats[i].kind, connected: seats[i].connected !== false, mic: seats[i].mic || 'none', color: COLORS[i]
      })),
      hand: seat >= 0 ? g.players[seat].hand.map(plainCard) : [],
      legal: seat >= 0 ? L.legalMoves(g, seat).map(plainCard) : [],
      canAsk: seat >= 0 && g.current === seat && g.trick.length === 0 && !g.over && g.askedHand !== g.hand && g.askTried !== g.hand,
      current: g.current,
      handNo: g.hand,
      first: g.first,
      leadSuit: g.leadSuit,
      trick: g.trick.map(t => ({ p: t.p, card: plainCard(t.card), cut: !!t.cut })),
      discard: g.discard.map(plainCard),
      over: g.over,
      loser: g.loser,
      finished: g.finished.slice(),
      rules: Object.assign({}, g.rules)
    }, extra || {});
  }

  class Host {
    /* opts: { name, cap, code, online, rules:{freeChoice, immediateCut}, speed,
               send(connId, msg), onLobby(lobby), onEvent(ev, view), onError(text) } */
    constructor(opts) {
      this.o = opts;
      this.code = opts.code || '';
      this.cap = opts.cap || 4;
      this.rules = Object.assign({ freeChoice: false, immediateCut: true }, opts.rules || {});
      this.speed = opts.speed || 1;
      this.seats = [{ name: cleanName(opts.name, 'You'), kind: 'host', connected: true, mic: 'none' }];
      for (let i = 1; i < this.cap; i++) this.seats.push(null);
      this.g = null;
      this.timer = 0;
      this.games = 0;
      this.matchLen = [3, 4, 5].includes(opts.matchLen) ? opts.matchLen : 3;
      this.match = null;   // { length, games: [{ pts: [...], ladh }], done }
    }

    // Points per game: first player out gets the most (players - 1), the Ladh gets 0.
    record() {
      const g = this.g, pts = new Array(g.n).fill(0);
      g.finished.forEach((seat, k) => { pts[seat] = g.n - 1 - k; });
      if (g.loser >= 0) pts[g.loser] = 0;
      this.match.games.push({ pts, ladh: g.loser });
      if (this.match.games.length >= this.match.length) this.match.done = true;
    }

    matchView() {
      const m = this.match; if (!m) return null;
      const n = this.seats.length;
      const totals = new Array(n).fill(0), ladh = new Array(n).fill(0);
      m.games.forEach(gm => { gm.pts.forEach((p, i) => { totals[i] += p; }); if (gm.ladh >= 0) ladh[gm.ladh]++; });
      let winners = [];
      if (m.done) {
        const best = Math.max(...totals);
        const tied = totals.map((t, i) => i).filter(i => totals[i] === best);
        const fewest = Math.min(...tied.map(i => ladh[i]));
        winners = tied.filter(i => ladh[i] === fewest);
      }
      return { length: m.length, played: m.games.length, games: m.games.map(x => ({ pts: x.pts.slice(), ladh: x.ladh })), totals, ladh, done: m.done, winners };
    }

    setMatchLen(n) { if ([3, 4, 5].includes(n) && (!this.match || this.match.done)) { this.matchLen = n; this.broadcastLobby(); } }

    newMatch() { this.match = null; this.start(); }

    get started() { return !!this.g; }

    lobby(forSeat) {
      return {
        code: this.code, cap: this.cap, rules: this.rules, started: this.started, you: forSeat, matchLen: this.matchLen,
        seats: this.seats.map((s, i) => s ? { name: s.name, kind: s.kind, connected: s.connected !== false, mic: s.mic || 'none', peerId: s.peerId || '', color: COLORS[i] } : null)
      };
    }

    broadcastLobby() {
      this.o.onLobby && this.o.onLobby(this.lobby(0));
      this.seats.forEach((s, i) => { if (s && s.kind === 'human' && s.conn != null && s.connected) this.o.send(s.conn, { t: 'lobby', lobby: this.lobby(i) }); });
    }

    seatOf(conn) { return this.seats.findIndex(s => s && s.kind === 'human' && s.conn === conn); }

    // A friend asks to join. Returns their seat or -1.
    join(conn, name, peerId, token) {
      // Coming back (new tab, lost signal, reload): the saved token gives the same seat back.
      token = typeof token === 'string' ? token.slice(0, 40) : '';
      const back = token ? this.seats.findIndex(s => s && s.kind === 'human' && s.token === token) : -1;
      if (back >= 0) {
        const s = this.seats[back];
        if (s.conn != null && s.conn !== conn && s.connected) this.o.drop && this.o.drop(s.conn);
        Object.assign(s, { conn, peerId: String(peerId || '').slice(0, 64), connected: true, goneAt: 0 });
        clearTimeout(s.freeT);
        this.o.send(conn, { t: 'welcome', seat: back, token });
        this.broadcastLobby();
        if (this.started) this.pushView();
        return back;
      }
      if (this.started) { this.o.send(conn, { t: 'deny', reason: 'The game has already started.' }); return -1; }
      const i = this.seats.findIndex(s => s === null);
      if (i < 0) { this.o.send(conn, { t: 'deny', reason: 'This room is full.' }); return -1; }
      const tok = Math.random().toString(36).slice(2) + Date.now().toString(36);
      this.seats[i] = { name: cleanName(name, 'Player ' + (i + 1)), kind: 'human', conn, token: tok, peerId: String(peerId || '').slice(0, 64), connected: true, mic: 'none' };
      this.o.send(conn, { t: 'welcome', seat: i, token: tok });
      this.broadcastLobby();
      return i;
    }

    leave(conn) {
      const i = this.seatOf(conn);
      if (i < 0) return;
      const s = this.seats[i];
      s.connected = false; s.mic = 'none'; s.goneAt = Date.now(); s.conn = null;
      // Keep the seat for a while so they can come back; a waiting room frees it after 2 minutes.
      if (!this.started) s.freeT = setTimeout(() => { if (this.seats[i] === s && !s.connected && !this.started) { this.seats[i] = null; this.broadcastLobby(); } }, 120000);
      this.broadcastLobby();
      if (this.started) this.pushView();
    }

    fillBots() {
      let k = 0;
      this.seats.forEach((s, i) => {
        if (!s) {
          const used = this.seats.filter(Boolean).map(x => x.name);
          let name = BOT_NAMES.find(nm => !used.includes(nm + ' (bot)')) || 'Bot ' + (i + 1);
          this.seats[i] = { name: name + ' (bot)', kind: 'bot', connected: true };
          k++;
        }
      });
      if (k) this.broadcastLobby();
    }

    removeSeat(i) {
      if (this.started || i <= 0 || !this.seats[i]) return;
      const s = this.seats[i];
      if (s.kind === 'human') this.o.send(s.conn, { t: 'bye', reason: 'The host removed you from the room.' });
      this.seats[i] = null;
      this.broadcastLobby();
    }

    setRules(r) {
      if (this.started && !this.g.over) return;
      Object.assign(this.rules, r);
      this.broadcastLobby();
    }

    setSpeed(speed) { this.speed = speed; }

    setMic(seat, state) {
      if (!this.seats[seat]) return;
      this.seats[seat].mic = ['on', 'off', 'none'].includes(state) ? state : 'none';
      this.broadcastLobby();
    }

    start(seed) {
      this.fillBots();
      clearTimeout(this.timer);
      if (!this.match || this.match.done) this.match = { length: this.matchLen, games: [], done: false };
      this.pending = null; clearTimeout(this.askTimer);
      this.games++;
      this.seed = seed == null ? Math.floor(Math.random() * 1000000) : seed;
      this.g = L.newGame({
        players: this.cap, seed: this.seed, human: -1, names: this.seats.map(s => s.name),
        freeChoice: this.rules.freeChoice, immediateCut: this.rules.immediateCut
      });
      this.broadcastLobby();
      this.schedule();
      this.emit({ type: 'deal' });
    }

    // Bots, and friends who dropped out, play by themselves.
    // Bots play by themselves. A friend who dropped out keeps the normal 10 seconds for 2 minutes, then plays automatically.
    autoSeat(i) { const s = this.seats[i]; return !!s && (s.kind === 'bot' || (s.connected === false && Date.now() - (s.goneAt || 0) > 120000)); }
    away(i) { const s = this.seats[i]; return !!s && (s.kind === 'bot' || s.connected === false); }

    schedule(extraWait) {
      clearTimeout(this.timer);
      const g = this.g;
      if (!g || g.over) return;
      const i = g.current;
      const t = timing(this.speed);
      const game = this.games;
      // People get 10 seconds (after the table has finished moving); then a legal card is played for them.
      const human = !this.autoSeat(i);
      const wait = human ? (extraWait || 0) + AUTO_MS : (this.seats[i].kind === 'bot' ? t.bot : 750) + (extraWait || 0);
      this.deadline = human ? Date.now() + wait : 0;
      const hand = g.hand, played = g.trick.length;
      const fire = () => {
        if (this.games !== game || g.over || g.current !== i || g.hand !== hand || g.trick.length !== played || this.pending) return;
        // On this phone a menu or window is open over the table: hold the timer until it closes.
        if (human && this.o.isBusy && this.o.isBusy(i)) {
          this.deadline = Date.now() + AUTO_MS;
          this.timer = setTimeout(fire, 1000);
          return;
        }
        if (human && this.deadline > Date.now() + 50) { this.timer = setTimeout(fire, this.deadline - Date.now()); return; }
        if (!human && this.seats[i].kind === 'bot' && this.botAsk(i)) return;
        this.act(i, L.botMove(g, i));
      };
      this.timer = setTimeout(fire, wait);
    }

    // A card from a seat. Checked against the rules; illegal moves are ignored.
    act(seat, card) {
      const g = this.g;
      if (!g || g.over || seat !== g.current || !card || this.pending) return false;
      let ev;
      try { ev = L.play(g, seat, { s: card.s, r: card.r }); } catch (e) { return false; }
      if (g.over && this.match) this.record();
      const last = ev.type === 'trick' ? ev.result.cards[ev.result.cards.length - 1] : g.trick[g.trick.length - 1];
      const out = { type: ev.type === 'trick' ? 'trick' : 'play', p: seat, card: plainCard(last.card), cut: !!last.cut };
      if (ev.type === 'trick') {
        const r = ev.result;
        out.result = {
          cut: r.cut, collector: r.collector, winner: r.winner, leadSuit: r.leadSuit,
          cards: r.cards.map(t => ({ p: t.p, card: plainCard(t.card), cut: !!t.cut })),
          newlyOut: r.newlyOut.slice(), over: !!r.over, loser: r.over ? r.loser : -1
        };
      }
      const t = timing(this.speed);
      // A pick-up (cut) shows the 1.5 s stamp on every screen, so wait for it.
      const cutWait = ev.type === 'trick' && ev.result.cut && !ev.result.over ? 1500 - t.spotMs : 0;
      const clean = ev.type === 'trick' && !ev.result.cut;
      this.schedule(ev.type !== 'trick' ? t.throwMs : clean ? t.throwMs + 450 * t.f + 200 : t.throwMs + t.spotMs + t.flyMs + 200 + cutWait);
      this.emit(out);
      return true;
    }

    // A message from a friend's device.
    handle(conn, msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'hello') return this.join(conn, msg.name, msg.peerId, msg.token);
      const seat = this.seatOf(conn);
      if (seat < 0) return;
      if (msg.t === 'quit') { const st = this.seats[seat]; this.leave(conn); if (this.started) { st.goneAt = 1; this.schedule(); } else { clearTimeout(st.freeT); this.seats[seat] = null; this.broadcastLobby(); } return; }
      if (msg.t === 'sync') { if (this.g) this.pushView(); else this.o.send(conn, { t: 'lobby', lobby: this.lobby(seat) }); return; }
      if (msg.t === 'play' && msg.card && typeof msg.card === 'object') this.act(seat, { s: String(msg.card.s), r: Number(msg.card.r) });
      else if (msg.t === 'ask') this.ask(seat, Number(msg.target));
      else if (msg.t === 'answer') this.answer(seat, !!msg.give);
      else if (msg.t === 'take') this.confirm(seat, !!msg.take);
      else if (msg.t === 'react') this.react(seat, msg.e);
      else if (msg.t === 'mic') this.setMic(seat, msg.state);
    }

    // A player asks another for their whole hand. The other player chooses to give or say no.
    // Now and then a bot that starts a round asks someone for their whole hand.
    botAsk(i) {
      const g = this.g;
      if (!g || g.trick.length || g.hand < 2 || Math.random() >= 0.15) return false;
      const targets = g.players.map((p, j) => j).filter(j => L.canTake(g, i, j));
      if (!targets.length) return false;
      return this.ask(i, targets[Math.floor(Math.random() * targets.length)]);
    }

    // Asking for a whole hand: A asks B, B says yes or no, then A sees how many cards B has and decides.
    ask(from, to) {
      const g = this.g;
      if (!g || this.pending || g.askTried === g.hand || !L.canTake(g, from, to) || !this.seats[to]) return false;
      g.askTried = g.hand;
      this.pending = { from, to, stage: 'ask' };
      clearTimeout(this.timer); this.deadline = 0;
      clearTimeout(this.askTimer);
      if (this.away(to)) this.askTimer = setTimeout(() => this.answer(to, true), 900);
      else {
        if (to === 0) this.o.onAsk && this.o.onAsk(from);
        else this.o.send(this.seats[to].conn, { t: 'ask', from });
        this.askTimer = setTimeout(() => this.answer(to, false), 20000);
      }
      this.emit({ type: 'asking', from, to });
      return true;
    }

    answer(seat, give) {
      const p = this.pending, g = this.g;
      if (!p || p.stage !== 'ask' || p.to !== seat || !g) return;
      clearTimeout(this.askTimer);
      if (!give || !L.canTake(g, p.from, p.to)) { this.pending = null; this.schedule(); this.emit({ type: 'decline', from: p.from, to: p.to }); return; }
      p.stage = 'confirm';
      const count = g.players[p.to].hand.length;
      if (this.away(p.from)) {
        // A bot takes a small hand, and sometimes a bigger one.
        const mine = g.players[p.from].hand.length;
        const take = count <= Math.max(4, mine / 2) || Math.random() < 0.3;
        this.askTimer = setTimeout(() => this.confirm(p.from, take), 1100);
      } else {
        if (p.from === 0) this.o.onConfirm && this.o.onConfirm(p.to, count);
        else this.o.send(this.seats[p.from].conn, { t: 'confirm', to: p.to, count });
        this.askTimer = setTimeout(() => this.confirm(p.from, false), 20000);
      }
      this.emit({ type: 'agreed', from: p.from, to: p.to, count });
    }

    confirm(seat, take) {
      const p = this.pending, g = this.g;
      if (!p || p.stage !== 'confirm' || p.from !== seat || !g) return;
      this.pending = null; clearTimeout(this.askTimer);
      if (!take || !L.canTake(g, p.from, p.to)) { this.schedule(); this.emit({ type: 'notake', from: p.from, to: p.to }); return; }
      const r = L.takeHand(g, p.from, p.to);
      if (g.over && this.match) this.record();
      this.schedule(1400);
      this.emit({ type: 'take', from: p.from, to: p.to, count: r.count, over: !!r.over });
    }

    // Emoji reactions go straight to everyone; nothing in the game changes.
    react(seat, e) {
      e = Number(e);
      if (!(e >= 0 && e < 6) || !this.seats[seat]) return;
      const now = Date.now(); this.lastReact = this.lastReact || {};
      if (now - (this.lastReact[seat] || 0) < 700) return;
      this.lastReact[seat] = now;
      const ev = { type: 'react', p: seat, e };
      this.o.onEvent && this.o.onEvent(ev, null);
      this.seats.forEach((s, i) => { if (i > 0 && s && s.kind === 'human' && s.connected) this.o.send(s.conn, { t: 'ev', ev, view: null }); });
    }

    emit(ev) {
      const t = timing(this.speed);
      this.seats.forEach((s, i) => {
        const view = buildView(this.g, i, this.seats, { code: this.code, online: !!this.o.online, f: t.f, host: i === 0, match: this.matchView(), autoIn: this.deadline ? Math.max(0, this.deadline - Date.now()) : 0 });
        if (i === 0) this.o.onEvent && this.o.onEvent(ev, view);
        else if (s.kind === 'human' && s.connected) this.o.send(s.conn, { t: 'ev', ev, view });
      });
    }

    pushView() { if (this.g) this.emit({ type: 'sync' }); }

    // Everything needed to carry on after a reload (no connections, no timers).
    snapshot() {
      const g = this.g ? Object.assign({}, this.g, { rand: undefined, log: (this.g.log || []).slice(-30) }) : null;
      return {
        v: 1, at: Date.now(), code: this.code, cap: this.cap, rules: this.rules, speed: this.speed, matchLen: this.matchLen,
        match: this.match, games: this.games, seed: this.seed, g,
        seats: this.seats.map(s => s ? { name: s.name, kind: s.kind, token: s.token, mic: 'none', connected: s.kind !== 'human' } : null)
      };
    }
    restore(snap) {
      Object.assign(this, { code: snap.code, cap: snap.cap, rules: snap.rules, speed: snap.speed, matchLen: snap.matchLen, match: snap.match, games: (snap.games || 0) + 1, seed: snap.seed });
      this.seats = snap.seats.map(s => s ? Object.assign({}, s, s.kind === 'human' ? { connected: false, goneAt: Date.now(), conn: null } : {}) : null);
      this.seats[0].connected = true;
      if (snap.g) { this.g = snap.g; this.g.rand = L.rng((snap.seed || 1) + (snap.g.hand || 0) * 7919); }
      this.broadcastLobby();
      if (this.g) { this.schedule(); this.emit({ type: 'sync' }); }
    }

    close() {
      clearTimeout(this.timer);
      this.seats.forEach(s => { if (s && s.kind === 'human' && s.connected) this.o.send(s.conn, { t: 'bye', reason: 'The host closed the room.' }); });
    }
  }

  class Client {
    /* opts: { send(msg), onLobby(lobby), onEvent(ev, view), onClosed(reason), onWelcome(seat) } */
    constructor(opts) { this.o = opts; this.seat = -1; }
    hello(name, peerId, token) { this.o.send({ t: 'hello', name, peerId, token }); }
    sync() { this.o.send({ t: 'sync' }); }
    quit() { this.o.send({ t: 'quit' }); }
    play(card) { this.o.send({ t: 'play', card: { s: card.s, r: card.r } }); }
    ask(target) { this.o.send({ t: 'ask', target }); }
    answer(give) { this.o.send({ t: 'answer', give: !!give }); }
    confirm(take) { this.o.send({ t: 'take', take: !!take }); }
    react(e) { this.o.send({ t: 'react', e }); }
    mic(state) { this.o.send({ t: 'mic', state }); }
    handle(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'welcome') { this.seat = msg.seat; this.o.onWelcome && this.o.onWelcome(msg.seat, msg.token); }
      else if (msg.t === 'ask') this.o.onAsk && this.o.onAsk(Number(msg.from));
      else if (msg.t === 'confirm') this.o.onConfirm && this.o.onConfirm(Number(msg.to), Number(msg.count));
      else if (msg.t === 'lobby') this.o.onLobby && this.o.onLobby(msg.lobby);
      else if (msg.t === 'ev') this.o.onEvent && this.o.onEvent(msg.ev, msg.view);
      else if (msg.t === 'deny' || msg.t === 'bye') this.o.onClosed && this.o.onClosed(String(msg.reason || 'The room closed.'));
    }
  }

  const Room = { Host, Client, buildView, timing, COLORS, cleanName };
  if (typeof module !== 'undefined' && module.exports) module.exports = Room;
  else root.LadhRoom = Room;
})(typeof self !== 'undefined' ? self : this);
