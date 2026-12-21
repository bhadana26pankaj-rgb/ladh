/* Ladh web game: screens, table drawing, sounds, online rooms and voice. */
{
const L = window.Ladh, R = window.LadhRoom;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RED = { H: 1, D: 1 };
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PREFIX = 'ladh-game-room-';

let store = {};
try { store = JSON.parse(localStorage.getItem('ladh') || '{}'); } catch (e) { store = {}; }
function save() { try { localStorage.setItem('ladh', JSON.stringify(store)); } catch (e) {} }

const ui = {
  mode: null,        // 'solo' | 'host' | 'client'
  host: null, client: null,
  lobby: null, view: null,
  shown: [], banner: null, badges: {},
  queue: [], animating: false, sent: false,
  solo: { n: store.n || 4, free: !!store.free, speed: store.speed || 1 },
  cap: store.cap || 4,
  len: [3, 4, 5].includes(store.len) ? store.len : 3,
  sound: store.sound !== false
};

/* ---------------- Sound ---------------- */
let ac = null;
function actx() {
  try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); } catch (e) { ac = null; }
  return ac;
}
function tone(f, t0, dur, type, vol) {
  if (!ui.sound) return; const a = actx(); if (!a) return;
  const o = a.createOscillator(), v = a.createGain(), t = a.currentTime + t0;
  o.type = type || 'sine'; o.frequency.value = f;
  v.gain.setValueAtTime(0.0001, t); v.gain.exponentialRampToValueAtTime(vol || 0.14, t + 0.01); v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(v).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
}
function swish(t0, dur) {
  if (!ui.sound) return; const a = actx(); if (!a) return;
  const len = Math.floor(a.sampleRate * dur), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const s = a.createBufferSource(), f = a.createBiquadFilter(), v = a.createGain();
  s.buffer = buf; f.type = 'bandpass'; f.frequency.value = 2200; v.gain.value = 0.22;
  s.connect(f).connect(v).connect(a.destination); s.start(a.currentTime + t0);
}
const sfx = {
  throw: () => swish(0, 0.11),
  cut: () => { swish(0, 0.11); tone(330, 0.05, 0.18, 'square', 0.06); tone(220, 0.2, 0.25, 'square', 0.06); },
  clean: () => { tone(784, 0, 0.25); tone(1046, 0.1, 0.35); },
  collect: () => { for (let i = 0; i < 6; i++) swish(i * 0.05, 0.05); },
  turn: () => { tone(880, 0, 0.12, 'triangle', 0.08); if (navigator.vibrate) try { navigator.vibrate(25); } catch (e) {} },
  thud: () => { tone(90, 0, 0.22, 'sine', 0.3); tone(60, 0.02, 0.3, 'sine', 0.25); swish(0, 0.06); },
  out: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.08, 0.25, 'triangle', 0.1)),
  over: () => [392, 330, 262, 196].forEach((f, i) => tone(f, i * 0.16, 0.35, 'triangle', 0.12))
};

/* ---------------- Cards ---------------- */
function cardHTML(c, cls, asButton) {
  const r = L.rankLabel(c.r), s = L.SUIT_SYM[c.s], face = c.r > 10;
  const name = r + ' of ' + L.SUIT_NAME[c.s];
  const inner = '<b>' + r + '<small>' + s + '</small></b><span>' + (face ? '<em>' + r + '</em>' : s) + '</span>';
  const k = 'card' + (RED[c.s] ? ' r' : '') + (face ? ' face' : '') + (c.r === 14 ? ' ace' : '') + (cls ? ' ' + cls : '');
  return asButton
    ? '<button class="' + k + '" data-card="' + c.s + c.r + '" aria-label="' + name + '">' + inner + '</button>'
    : '<div class="' + k + '" role="img" aria-label="' + name + '">' + inner + '</div>';
}
$('fan').innerHTML = [{ s: 'S', r: 14 }, { s: 'H', r: 13 }, { s: 'D', r: 12 }].map((c, i) =>
  cardHTML(c).replace('class="card', 'style="transform:rotate(' + (i * 16 - 16) + 'deg)" class="card')).join('');

/* ---------------- Screens ---------------- */
function show(id) { ['sHome', 'sLobby', 'sGame'].forEach(s => { $(s).hidden = s !== id; }); }
let toastT = 0;
function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }
function myName() { const v = $('name').value.trim(); return v || 'Player'; }
$('name').value = store.name || '';
$('name').addEventListener('input', () => { store.name = $('name').value.trim(); save(); });
const hashCode = (location.hash.match(/^#room-([A-Za-z0-9]{4,6})$/) || [])[1];
if (hashCode) $('joinCode').value = hashCode.toUpperCase();

function homeError(text) { $('homeErr').textContent = text; $('homeErr').hidden = !text; }

function seg(id, attr, value, onPick) {
  const box = $(id);
  const paint = v => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[attr] === String(v)));
  paint(value);
  box.onclick = e => { const b = e.target.closest('button'); if (!b) return; paint(b.dataset[attr]); onPick(b.dataset[attr]); };
}

/* ---------------- Solo ---------------- */
$('bSolo').addEventListener('click', () => {
  seg('segSolo', 'n', ui.solo.n, v => { ui.solo.n = +v; });
  seg('segSpeed', 'speed', ui.solo.speed, v => { ui.solo.speed = +v; });
  seg('segLenSolo', 'len', ui.len, v => { ui.len = +v; });
  $('dSolo').showModal();
});
$('soloCancel').addEventListener('click', () => $('dSolo').close());
$('soloGo').addEventListener('click', () => {
  $('dSolo').close();
  Object.assign(store, { n: ui.solo.n, free: ui.solo.free, speed: ui.solo.speed, len: ui.len }); save();
  startSolo();
});
// The auto play timer waits while a window or the menu is open on the host's own turn.
function localBusy(seat) { return seat === 0 && (!!document.querySelector('dialog[open]') || !$('menu').hidden); }
function startSolo(snap) {
  leaveAll();
  if (!snap) forgetGame();
  actx();
  ui.mode = 'solo';
  ui.host = new R.Host({
    name: myName(), cap: ui.solo.n, speed: ui.solo.speed, matchLen: ui.len, rules: { freeChoice: false, immediateCut: true },
    send: () => {}, onLobby: () => {}, onEvent: onEvent, onAsk: from => askPrompt(from), onConfirm: takePrompt, isBusy: localBusy
  });
  resetTable();
  show('sGame');
  if (snap) { try { ui.host.restore(snap); return; } catch (e) { forgetGame(); } }
  if (!store.seenHelp) { store.seenHelp = true; save(); $('dHow').showModal(); }
  ui.host.start();
}

/* ---------------- Online (PeerJS) ---------------- */
let peer = null, conns = {}, hostConn = null;
let framed = false; try { framed = window.self !== window.top; } catch (e) { framed = true; }
const onlineOK = !framed && typeof window.Peer === 'function' && typeof window.RTCPeerConnection === 'function';
if (!onlineOK) {
  $('onlineNote').hidden = false;
  $('onlineNote').textContent = 'Playing with friends needs the game opened as its own website. Here you can practise with bots.';
}

function newCode() { let s = ''; for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return s; }

function peerError(err) {
  const t = err && err.type;
  if (t === 'peer-unavailable') return 'No room with that code. Check the code and try again.';
  if (t === 'browser-incompatible') return 'This browser can\u2019t connect to other players.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return 'Couldn\u2019t reach the game server. Check your internet and try again.';
  return 'Something went wrong connecting to the room.';
}

$('bCreate').addEventListener('click', () => {
  homeError('');
  if (!onlineOK) { homeError('Playing with friends needs the game opened as its own website.'); return; }
  seg('segCap', 'cap', ui.cap, v => { ui.cap = +v; });
  seg('segLen', 'len', ui.len, v => { ui.len = +v; });
  $('dCreate').showModal();
});
$('createCancel').addEventListener('click', () => $('dCreate').close());
$('createGo').addEventListener('click', () => { $('dCreate').close(); store.cap = ui.cap; store.len = ui.len; save(); forgetGame(); createRoom(0); });

// snap: a saved room to reopen after a reload, with the same code so friends reconnect.
function createRoom(tries, snap) {
  leaveAll();
  actx();
  const code = snap ? snap.code : newCode();
  if (snap) netNote('Reopening room ' + code + '\u2026');
  $('bCreate').disabled = true; $('bCreate').textContent = 'Creating room…';
  peer = new Peer(PREFIX + code.toLowerCase());
  peer.on('open', () => {
    $('bCreate').disabled = false; $('bCreate').textContent = 'Create a room';
    ui.mode = 'host';
    ui.host = new R.Host({
      name: myName(), cap: ui.cap, code, online: true, speed: 1, matchLen: ui.len, rules: { freeChoice: false, immediateCut: true },
      send: (id, msg) => { const c = conns[id]; if (c && c.open) try { c.send(msg); } catch (e) {} },
      drop: id => { const c = conns[id]; if (c) try { c.close(); } catch (e) {} },
      onLobby: lobby => { ui.lobby = lobby; renderLobby(); voice.sync(); saveGame(); },
      onEvent: onEvent, onAsk: from => askPrompt(from), onConfirm: takePrompt, isBusy: localBusy
    });
    netNote('');
    history.replaceState(null, '', '#room-' + code);
    if (snap) {
      resetTable();
      try { ui.host.restore(snap); } catch (e) { forgetGame(); }
      if (!ui.host.started) show('sLobby'); else show('sGame');
    } else { ui.host.broadcastLobby(); show('sLobby'); }
    micOnByDefault();
  });
  peer.on('connection', conn => {
    const id = conn.connectionId;
    conns[id] = conn;
    conn.on('data', msg => ui.host && ui.host.handle(id, msg));
    conn.on('close', () => { delete conns[id]; ui.host && ui.host.leave(id); });
    conn.on('error', () => {});
  });
  peer.on('call', call => voice.answer(call));
  peer.on('error', err => {
    // After a reload the old copy of the room can take a few seconds to clear from the server.
    if (err.type === 'unavailable-id' && snap && tries < 30) { const p = peer; peer = null; try { p.destroy(); } catch (e) {} setTimeout(() => createRoom(tries + 1, snap), 2000); return; }
    if (err.type === 'unavailable-id' && tries < 3) return createRoom(tries + 1);
    if (ui.mode === 'host' && ui.host) return;
    $('bCreate').disabled = false; $('bCreate').textContent = 'Create a room';
    if (ui.mode !== 'host') { homeError(peerError(err)); show('sHome'); }
  });
  peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
}

$('bJoin').addEventListener('click', joinRoom);
$('joinCode').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
function joinRoom() {
  homeError('');
  const code = $('joinCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 4) { homeError('Type the 4-letter room code first.'); return; }
  if (!onlineOK) { homeError('Playing with friends needs the game opened as its own website.'); return; }
  const seat = loadJSON(SEAT_KEY);
  connectRoom(code, seat && seat.code === code ? seat.token : '');
}
// Join a room. With a saved token the host gives back the same seat (after a reload or a lost signal).
function connectRoom(code, token) {
  leaveAll();
  actx();
  $('bJoin').disabled = true; $('bJoin').textContent = '\u2026';
  if (token) netNote('Rejoining room ' + code + '\u2026');
  peer = new Peer();
  const done = () => { $('bJoin').disabled = false; $('bJoin').textContent = 'Join'; };
  peer.on('open', id => {
    if (ui.mode === 'client' && ui.client) { if (ui.rejoining) tryRejoin(); return; }
    ui.mode = 'client'; ui.code = code; ui.token = token || '';
    ui.client = new R.Client({
      send: msg => { if (hostConn && hostConn.open) try { hostConn.send(msg); } catch (e) {} },
      onWelcome: (seat, tok) => {
        done(); ui.rejoining = 0; rejoinSince = 0; clearTimeout(ui.rejoinT); netNote('');
        if (tok) { ui.token = tok; saveJSON(SEAT_KEY, { code, token: tok, at: Date.now() }); }
        if (!ui.lobby || !ui.lobby.started) show('sLobby');
        history.replaceState(null, '', '#room-' + code);
        micOnByDefault();
      },
      onLobby: lobby => {
        ui.lobby = lobby;
        const s0 = loadJSON(SEAT_KEY); if (s0 && s0.code === code) { s0.at = Date.now(); saveJSON(SEAT_KEY, s0); }
        if (!lobby.started) { show('sLobby'); renderLobby(); } else if (ui.view) renderGame();
        voice.sync();
      },
      onEvent: onEvent, onAsk: from => askPrompt(from), onConfirm: takePrompt,
      onClosed: reason => { done(); ui.mode = null; forgetGame(); backHome(reason); }
    });
    openHostConn();
  });
  peer.on('call', call => voice.answer(call));
  peer.on('disconnected', () => { if (peer && !peer.destroyed) try { peer.reconnect(); } catch (e) {} });
  peer.on('error', err => {
    if (ui.mode === 'client' && ui.client && (ui.rejoining || ui.lobby)) { if (!ui.rejoining) lostHost(); return; }
    // Coming back to a room whose host is still reconnecting: keep trying for 3 minutes.
    if (token && err && err.type !== 'browser-incompatible') {
      rejoinSince = rejoinSince || Date.now();
      if (Date.now() - rejoinSince < 180000) { netNote('Rejoining room ' + code + '\u2026'); retryT = setTimeout(() => connectRoom(code, token), 3000); return; }
    }
    rejoinSince = 0;
    done(); netNote('');
    if (err && err.type === 'peer-unavailable') saveJSON(SEAT_KEY, null);
    backHome(peerError(err));
  });
}
function openHostConn() {
  if (!peer || peer.destroyed || !ui.client) return;
  const c = peer.connect(PREFIX + ui.code.toLowerCase(), { reliable: true });
  hostConn = c;
  c.on('open', () => { if (hostConn === c && ui.client) ui.client.hello(myName(), peer.id, ui.token); });
  c.on('data', msg => { if (hostConn === c && ui.client) ui.client.handle(msg); });
  c.on('close', () => { if (hostConn === c && ui.mode === 'client') lostHost(); });
  c.on('error', () => {});
}
// Lost the host (tab in the background, phone locked, weak signal): keep trying for 3 minutes.
function lostHost() {
  if (ui.mode !== 'client') return;
  if (!ui.rejoining) { ui.rejoining = Date.now(); netNote('Reconnecting\u2026'); }
  tryRejoin();
}
let rejoinSince = 0, retryT = 0;
function tryRejoin() {
  if (ui.mode !== 'client' || !ui.rejoining) return;
  if (!peer || peer.destroyed) { rejoinSince = ui.rejoining; connectRoom(ui.code, ui.token); return; }
  if (Date.now() - ui.rejoining > 180000) { ui.rejoining = 0; netNote(''); backHome('Lost the connection to the room. Join again with the code.'); return; }
  if (peer && peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch (e) {} }
  else if (peer && !peer.destroyed && (!hostConn || !hostConn.open)) openHostConn();
  clearTimeout(ui.rejoinT);
  ui.rejoinT = setTimeout(tryRejoin, document.hidden ? 8000 : 3000);
}
function micOnByDefault() {
  if (ui.micAsked || voice.stream) return;
  ui.micAsked = true;
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) voice.start();
}

function leaveAll() {
  clearTimeout(retryT);
  voice.stop();
  if (ui.host) { try { ui.host.close(); } catch (e) {} clearTimeout(ui.host.timer); }
  ui.host = null; ui.client = null; ui.mode = null; ui.lobby = null; ui.view = null; ui.micAsked = false;
  ui.rejoining = 0; clearTimeout(ui.rejoinT); netNote('');
  ui.queue = []; ui.animating = false;
  hostConn = null;
  if (peer) { const p = peer; peer = null; setTimeout(() => { try { p.destroy(); } catch (e) {} }, 300); }
  conns = {};
}
function backHome(reason) {
  leaveAll();
  history.replaceState(null, '', location.pathname + location.search);
  $('over').hidden = true;
  show('sHome');
  homeError(reason || '');
}

/* ---------------- Lobby ---------------- */
function initial(n) { return esc((n || '?').trim().charAt(0).toUpperCase()); }
function micIcon(state, muted) { return muted ? '<span class="mic muted" title="Muted by you">🔈</span>' : state === 'on' ? '<span class="mic">🎤</span>' : state === 'off' ? '<span class="mic off">🔇</span>' : ''; }

function renderLobby() {
  const lb = ui.lobby; if (!lb) return;
  const isHost = ui.mode === 'host';
  $('lCode').textContent = lb.code;
  $('lSeats').innerHTML = lb.seats.map((s, i) => {
    if (!s) return '<div class="srow empty"><span class="av" style="background:#cdb38a">' + (i + 1) + '</span>Waiting for a player…</div>';
    const you = i === lb.you ? ' (you)' : '';
    const role = s.kind === 'host' ? 'Host' : s.kind === 'bot' ? 'Bot' : s.connected ? 'Joined' : 'Left';
    const kick = isHost && i > 0 && !lb.started ? '<button class="btn small" data-kick="' + i + '" aria-label="Remove ' + esc(s.name) + '">✕</button>' : '';
    return '<div class="srow"><span class="av" style="background:' + s.color + '">' + initial(s.name) + micIcon(s.mic, voice.mutedSeat(i)) + '</span><span class="nm">' + esc(s.name) + you + '</span><small>' + role + '</small>' + kick + '</div>';
  }).join('');
  $('hostBox').hidden = !isHost;
  $('waitNote').hidden = isHost;
  if (isHost) $('bBots').disabled = !lb.seats.some(s => !s);
  paintVoiceButtons();
}
$('lSeats').addEventListener('click', e => { const b = e.target.closest('[data-kick]'); if (b && ui.host) ui.host.removeSeat(+b.dataset.kick); });
$('bBots').addEventListener('click', () => ui.host && ui.host.fillBots());
$('bStart').addEventListener('click', () => { if (!ui.host) return; resetTable(); show('sGame'); ui.host.start(); });
$('bLeaveLobby').addEventListener('click', () => backHome(''));
$('bShare').addEventListener('click', async () => {
  const link = location.origin + location.pathname + '#room-' + ui.lobby.code;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); }
  catch (e) { toast('Room code: ' + ui.lobby.code); }
});

/* ---------------- Voice chat (peer to peer) ---------------- */
const voice = {
  stream: null, on: false, calls: {}, audios: {}, muted: new Set(), levels: {}, loop: 0, deaf: false,
  silenced(id) { return this.deaf || this.muted.has(id); },
  setHear(on) { this.deaf = !on; for (const id in this.audios) this.audios[id].muted = this.silenced(id); paintVoiceButtons(); repaintSeats(); },
  peers() {
    // Everyone else in the room who is a real person, with their seat.
    const lb = ui.lobby; if (!lb || !peer) return [];
    return lb.seats.map((s, i) => ({ s, i })).filter(x => x.s && x.i !== lb.you && x.s.kind !== 'bot' && x.s.connected)
      .map(x => ({ seat: x.i, id: x.s.kind === 'host' ? PREFIX + lb.code.toLowerCase() : x.s.peerId })).filter(x => x.id);
  },
  seatOfPeer(id) { const p = this.peers().find(x => x.id === id); return p ? p.seat : -1; },
  mutedSeat(seat) { const p = this.peers().find(x => x.seat === seat); return !!(p && this.muted.has(p.id)); },
  async start() {
    if (this.stream) { this.setOn(!this.on); return; }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { toast('Microphone blocked. Allow it in your browser to talk.'); return; }
    this.watch('me', this.stream);
    this.called = new Set();
    this.setOn(true);
    this.sync();
  },
  setOn(on) {
    this.on = on;
    this.stream && this.stream.getAudioTracks().forEach(t => { t.enabled = on; });
    const state = this.stream ? (on ? 'on' : 'off') : 'none';
    if (ui.mode === 'host' && ui.host) ui.host.setMic(0, state);
    if (ui.mode === 'client' && ui.client) ui.client.mic(state);
    paintVoiceButtons();
  },
  // Call everyone we haven't called yet (when our mic is on).
  sync() {
    if (!this.stream || !peer) return;
    this.called = this.called || new Set();
    for (const p of this.peers()) {
      if (this.called.has(p.id)) continue;
      this.called.add(p.id);
      try { this.hook(peer.call(p.id, this.stream)); } catch (e) {}
    }
  },
  answer(call) {
    try { call.answer(this.stream || undefined); } catch (e) { return; }
    this.hook(call);
  },
  hook(call) {
    if (!call) return;
    call.on('stream', s => this.play(call.peer, s));
    call.on('close', () => { if (this.calls[call.peer] === call) this.drop(call.peer); });
    call.on('error', () => {});
    this.calls[call.peer] = call;
  },
  play(id, stream) {
    let a = this.audios[id];
    if (!a) { a = document.createElement('audio'); a.autoplay = true; a.playsInline = true; document.body.appendChild(a); this.audios[id] = a; }
    a.srcObject = stream; a.muted = this.silenced(id);
    a.play().catch(() => toast('Tap anywhere to hear the others'));
    this.watch(id, stream);
  },
  drop(id) { const a = this.audios[id]; if (a) { a.srcObject = null; a.remove(); } delete this.audios[id]; delete this.calls[id]; delete this.levels[id]; },
  toggleMute(id) { this.muted.has(id) ? this.muted.delete(id) : this.muted.add(id); const a = this.audios[id]; if (a) a.muted = this.silenced(id); renderVoiceList(); repaintSeats(); },
  watch(id, stream) {
    const a = actx(); if (!a) return;
    try {
      const src = a.createMediaStreamSource(stream), an = a.createAnalyser();
      an.fftSize = 256; src.connect(an);
      this.levels[id] = { an, buf: new Uint8Array(an.fftSize), talk: false };
    } catch (e) { return; }
    if (!this.loop) this.loop = setInterval(() => this.meter(), 150);
  },
  meter() {
    let changed = false;
    for (const id in this.levels) {
      const l = this.levels[id]; l.an.getByteTimeDomainData(l.buf);
      let sum = 0; for (const v of l.buf) sum += (v - 128) * (v - 128);
      const talk = Math.sqrt(sum / l.buf.length) > 7 && !(id === 'me' && !this.on) && !(id !== 'me' && this.silenced(id));
      if (talk !== l.talk) { l.talk = talk; changed = true; }
    }
    if (changed) paintTalk();
  },
  talking(seat) {
    if (ui.lobby && seat === ui.lobby.you) return !!(this.levels.me && this.levels.me.talk);
    const p = this.peers().find(x => x.seat === seat);
    return !!(p && this.levels[p.id] && this.levels[p.id].talk);
  },
  stop() {
    Object.values(this.calls).forEach(c => { try { c.close(); } catch (e) {} });
    Object.keys(this.audios).forEach(id => this.drop(id));
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    clearInterval(this.loop);
    Object.assign(this, { stream: null, on: false, calls: {}, audios: {}, levels: {}, loop: 0, called: new Set() });
    this.muted = new Set(); this.deaf = false;
  }
};
document.addEventListener('click', () => { Object.values(voice.audios).forEach(a => { if (a.paused) a.play().catch(() => {}); }); }, true);

// ON/OFF switch in the style of a hardware toggle.
function tgHTML(on, attrs, label, aria) {
  return '<button class="tg' + (on ? ' on' : '') + '" role="switch" aria-checked="' + on + '" aria-label="' + esc(aria) + '" title="' + esc(aria) + '" ' + attrs + '><span class="lab">' + label + '</span></button>';
}
function setTg(el, on, label, aria) {
  if (!el) return;
  el.classList.toggle('on', on); el.setAttribute('aria-checked', on);
  el.querySelector('.lab').textContent = label;
  if (aria) { el.setAttribute('aria-label', aria); el.title = aria; }
}
function paintVoiceButtons() {
  const live = !!(voice.stream && voice.on);
  setTg($('bVoiceLobby'), live, live ? 'ON' : 'OFF');
  $('voiceLbl').textContent = !voice.stream ? '🎤 Voice chat' : voice.on ? '🎤 Voice chat: mic on' : '🔇 Voice chat: muted';
  const mb = document.querySelector('#me [data-mv=mic]');
  if (mb) {
    mb.className = 'rx vb ' + (live ? 'live' : 'off');
    mb.innerHTML = svg('mic', live ? '' : ICON.slash);
    mb.setAttribute('aria-pressed', live);
    mb.setAttribute('aria-label', !voice.stream ? 'Your mic is off, tap to talk' : voice.on ? 'Your mic is on, tap to mute' : 'Your mic is off, tap to talk');
  }
  const sb = document.querySelector('#me [data-mv=spk]');
  if (sb) {
    const hear = !voice.deaf;
    sb.className = 'rx vb ' + (hear ? 'live' : 'off');
    sb.innerHTML = svg('sound', hear ? '' : ICON.slash);
    sb.setAttribute('aria-pressed', hear);
    sb.setAttribute('aria-label', hear ? 'You hear the other players, tap to mute them' : 'Other players muted, tap to hear them');
  }
}
$('bVoiceLobby').addEventListener('click', () => voice.start());

function renderVoiceList() {
  const lb = ui.lobby; if (!lb) return;
  const rows = lb.seats.map((s, i) => {
    if (!s) return '';
    const p = voice.peers().find(x => x.seat === i);
    const status = i === lb.you ? (voice.stream ? (voice.on ? 'You, mic on' : 'You, muted') : 'You, not in voice') : s.kind === 'bot' ? 'Bot' : s.mic === 'on' ? 'Talking allowed' : s.mic === 'off' ? 'Muted their mic' : 'Not in voice';
    let btn = '';
    if (i === lb.you) { const on = !!(voice.stream && voice.on); btn = tgHTML(on, 'data-me="1"', on ? 'ON' : 'OFF', 'Your mic'); }
    else if (p) { const on = !voice.muted.has(p.id); btn = tgHTML(on, 'data-mute="' + esc(p.id) + '"', on ? 'ON' : 'OFF', 'Hear ' + s.name); }
    return '<div class="vrow"><span class="av" style="background:' + s.color + '">' + initial(s.name) + '</span><span class="nm">' + esc(s.name) + '<br><small>' + status + '</small></span>' + btn + '</div>';
  }).join('');
  $('voiceList').innerHTML = rows;
}
$('voiceList').addEventListener('click', e => {
  const m = e.target.closest('[data-mute]'); if (m) voice.toggleMute(m.dataset.mute);
  if (e.target.closest('[data-me]')) voice.start().then(renderVoiceList);
});
$('voiceClose').addEventListener('click', () => $('dVoice').close());

/* ---------------- Table: events from the game ---------------- */
/* ---------------- Staying in the game: save, reconnect, resume ---------------- */
const SAVE_KEY = 'ladh-game', SEAT_KEY = 'ladh-seat';
function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
function saveJSON(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
let saveT = 0;
// The phone running the game (practice, or the room host) keeps a copy so a reload carries on.
function saveGame(now) {
  if (!ui.host || (ui.mode !== 'solo' && ui.mode !== 'host')) return;
  clearTimeout(saveT);
  const go = () => { if (ui.host) saveJSON(SAVE_KEY, { mode: ui.mode, snap: ui.host.snapshot() }); };
  if (now) go(); else saveT = setTimeout(go, 400);
}
function forgetGame() { clearTimeout(saveT); saveJSON(SAVE_KEY, null); saveJSON(SEAT_KEY, null); }
function netNote(text) {
  let n = $('netNote');
  if (!n) { n = document.createElement('div'); n.id = 'netNote'; n.className = 'netnote'; n.setAttribute('role', 'status'); $('app').appendChild(n); }
  n.textContent = text || ''; n.hidden = !text;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { saveGame(true); return; }
  // Back on the page: make sure we're still connected, and catch up.
  if (peer && peer.disconnected && !peer.destroyed) try { peer.reconnect(); } catch (e) {}
  if (ui.mode === 'client') {
    if (!hostConn || !hostConn.open) lostHost();
    else if (ui.client) ui.client.sync();
  }
});
addEventListener('pagehide', () => saveGame(true));

function onEvent(ev, view) {
  if (ev && ev.type === 'react') { showReact(ev.p, ev.e); return; }
  saveGame();
  ui.queue.push({ ev, view, t: Date.now() }); pump();
}

/* ---------------- Reactions and the 10 second auto play ---------------- */
const REACTS = ['😂', '😮', '👏', '😡', '🔥', '🙏'];
function sendReact(e) {
  const now = Date.now();
  if (now - (ui.lastReact || 0) < 700 || !ui.view) return;
  ui.lastReact = now;
  if (ui.mode === 'client') ui.client.react(e); else if (ui.host) ui.host.react(ui.view.me, e);
}
// The emoji floats up from the sender's name for a moment, on every screen.
function showReact(seat, e) {
  const em = REACTS[e]; if (!em || !ui.view || $('sGame').hidden) return;
  const host = seat === ui.view.me ? $('me').querySelector('.av') : document.querySelector('.seat[data-seat="' + seat + '"] .av');
  if (!host) return;
  const app = $('app'), base = app.getBoundingClientRect(), r = host.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'react'; el.textContent = em; el.setAttribute('aria-label', shortName(seat) + ' reacted ' + em);
  el.style.left = (r.left + r.width / 2 - base.left - 22) + 'px'; el.style.top = (r.top - base.top - 6) + 'px';
  app.appendChild(el);
  if (el.animate && !reduced()) {
    el.animate([{ transform: 'translateY(8px) scale(.4)', opacity: 0 }, { transform: 'translateY(-14px) scale(1.15)', opacity: 1, offset: .18 },
      { transform: 'translateY(-22px) scale(1)', opacity: 1, offset: .8 }, { transform: 'translateY(-34px) scale(.9)', opacity: 0 }], { duration: 1900, easing: 'ease-out', fill: 'forwards' });
  }
  setTimeout(() => el.remove(), 1950);
}
// The small countdown next to the turn line ("auto in 7s").
setInterval(() => {
  const el = document.getElementById('autoT'); if (!el) return;
  if (ui.mode !== 'client' && ui.host && ui.view && !ui.queue.length && !ui.animating) ui.autoAt = ui.host.deadline || 0;
  const left = Math.ceil((ui.autoAt - Date.now()) / 1000);
  if (!ui.autoAt || left > 10 || left < 0) { el.textContent = ''; el.hidden = true; return; }
  el.hidden = false; el.textContent = 'auto in ' + Math.max(0, left) + 's';
  el.classList.toggle('soon', left <= 3);
}, 250);

function resetTable() { ui.meParts = null; ui.rankSeen = new Set(); ui.asking = false; ui.shown = []; ui.banner = null; ui.badges = {}; ui.queue = []; ui.animating = false; ui.view = null; $('over').hidden = true; }

function seatEl(i) { return ui.view && i === ui.view.me ? $('me') : document.querySelector('.seat[data-seat="' + i + '"]'); }
const reduced = () => !Element.prototype.animate || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const wait = ms => new Promise(r => setTimeout(r, ms));

async function pump() {
  if (ui.animating || !ui.queue.length) return;
  ui.animating = true;
  const { ev, view, t } = ui.queue.shift();
  const f = view.f || 1;
  ui.autoAt = view.autoIn ? t + view.autoIn : 0;
  try {
    if (ev.type === 'deal' || ev.type === 'sync' || !ui.view) {
      if (ev.type === 'sync' && $('sGame').hidden && view) show('sGame');
      if (ev.type === 'deal') { ui.rankSeen = new Set(); ui.asking = false; ui.shown = []; ui.badges = {}; $('over').hidden = true; show('sGame'); }
      ui.view = view; ui.shown = view.trick.slice(); ui.sent = false;
      renderGame();
    } else if (ev.type === 'asking') {
      ui.asking = true;
      ui.view = view; renderGame();
      const v = view, nm = i => shortName(i, v);
      if (ev.from === v.me) toast('You asked ' + nm(ev.to) + ' for their cards…');
      else if (ev.to !== v.me) toast(nm(ev.from) + ' asked ' + nm(ev.to) + ' for their cards');
    } else if (ev.type === 'decline') {
      ui.asking = false;
      ui.view = view; renderGame();
      toast(ev.to === view.me ? 'You said no' : shortName(ev.to, view) + ' said no');
    } else if (ev.type === 'agreed') {
      ui.view = view; renderGame();
      const nm = i => shortName(i, view);
      if (ev.from === view.me) toast(nm(ev.to) + ' said yes. They have ' + ev.count + ' cards.');
      else if (ev.to === view.me) toast('You said yes. ' + nm(ev.from) + ' is deciding\u2026');
      else toast(nm(ev.to) + ' said yes. ' + nm(ev.from) + ' is deciding\u2026');
    } else if (ev.type === 'notake') {
      ui.asking = false;
      if ($('dTake').open) $('dTake').close();
      ui.view = view; renderGame();
      const nm = i => shortName(i, view);
      toast(ev.from === view.me ? 'You left ' + nm(ev.to) + '\u2019s cards' : nm(ev.from) + ' didn\u2019t take ' + (ev.to === view.me ? 'your' : nm(ev.to) + '\u2019s') + ' cards');
    } else if (ev.type === 'take') {
      ui.asking = false;
      if ($('dTake').open) $('dTake').close();
      const v = view, nm = i => shortName(i, v);
      const fromEl = seatEl(ev.to), toEl = seatEl(ev.from);
      const a = fromEl && fromEl.getBoundingClientRect(), b = toEl && toEl.getBoundingClientRect();
      toast(ev.from === v.me ? 'You took ' + nm(ev.to) + '\u2019s cards' : ev.to === v.me ? nm(ev.from) + ' took your cards' : nm(ev.from) + ' took ' + nm(ev.to) + '\u2019s cards');
      sfx.collect();
      if (a && b) await flyBacks(a, b, Math.min(ev.count, 6), f);
      ui.view = view; ui.shown = []; ui.sent = false;
      badge(ev.from, '+' + ev.count, 'plus', 1800);
      badge(ev.to, 'SAFE!', 'safe', 2500);
      if (view.over && view.loser >= 0) ui.stamping = true;
      renderGame();
      if (ui.stamping) { await stamp(view.loser, view); ui.stamping = false; renderOver(); }
    } else {
      const from = (ev.p === ui.view.me && (ui.dropRect || document.querySelector('#me [data-card="' + ev.card.s + ev.card.r + '"]'))) || seatEl(ev.p);
      const fromRect = from && (from.getBoundingClientRect ? from.getBoundingClientRect() : from); ui.dropRect = null;
      ev.cut ? sfx.cut() : sfx.throw();
      if (ev.type === 'play') {
        ui.view = view; ui.shown = view.trick.slice(); ui.sent = false;
        const prev = trickRects(); renderGame(); shiftTrick(prev); flyIn(fromRect, f);
        if (view.current === view.me && !view.over) sfx.turn();
        await wait(400 * f);
      } else {
        // Show the full trick first, with the last card thrown, then settle it.
        const r = ev.result, temp = JSON.parse(JSON.stringify(ui.view));
        temp.players[ev.p].count = Math.max(0, temp.players[ev.p].count - 1);
        if (ev.p === temp.me) temp.hand = temp.hand.filter(c => !(c.s === ev.card.s && c.r === ev.card.r));
        temp.legal = []; temp.current = -1;
        ui.view = temp; ui.shown = r.cards; ui.sent = true;
        const prev = trickRects(); renderGame(); shiftTrick(prev); flyIn(fromRect, f);
        await wait(400 * f);
        if (r.cut && !r.over) {
          // Every pick-up gets the stamp, with the name of who picks up the cards.
          sfx.cut();
          await stamp(r.collector, view, true);
        } else if (r.cut) {
          sfx.cut();
          await wait(500 * f);
        } else {
          // Clean round: no message and no movement, the cards just go onto the pile.
          await wait(450 * f);
        }
        if (r.cut) {
          flyOut(seatEl(r.collector), 360 * f);
          badge(r.collector, '+' + r.cards.length, 'plus', 1800); sfx.collect();
          await wait(420 * f);
        }
        if (r.split) {
          // Last two: the winner's last card was highest, so the other player's cards are shared out.
          const sp = r.split, nm = i => shortName(i, view);
          toast(sp.winner === view.me ? 'Your last card was highest! ' + nm(sp.other) + '\u2019s cards are shared between you'
            : nm(sp.winner) + '\u2019s last card was highest! ' + (sp.other === view.me ? 'Your' : nm(sp.other) + '\u2019s') + ' cards are shared');
          const a = seatEl(sp.other), b = seatEl(sp.winner);
          ui.view = view; ui.shown = []; renderGame();
          if (a && b) { sfx.collect(); await flyBacks(a.getBoundingClientRect(), b.getBoundingClientRect(), Math.min(sp.got, 6), f); }
          if (sp.got) badge(sp.winner, '+' + sp.got, 'plus', 1800);
          await wait(300);
        }
        ui.view = view; ui.shown = []; ui.sent = false;
        r.newlyOut.forEach(i => badge(i, 'SAFE!', 'safe', 2500));
        if (r.newlyOut.length) sfx.out();
        if (view.over) sfx.over();
        else if (view.current === view.me) sfx.turn();
        if (view.over && view.loser >= 0) ui.stamping = true;
        renderGame();
        if (ui.stamping) { await stamp(view.loser, view); ui.stamping = false; renderOver(); }
      }
    }
  } finally {
    ui.animating = false;
    if (ui.queue.length) pump();
  }
}

// A badge is a short word ("SAFE!") or, for a played card, just a small card.
function badgeHTML(b) {
  if (!b) return '';
  if (b.card) return '<span class="badge ' + b.kind + '" aria-label="' + esc(b.text) + '">' + cardHTML(b.card) + '</span>';
  return '<span class="badge ' + b.kind + '">' + esc(b.text) + '</span>';
}
// Big rubber stamp slammed onto the middle of the screen when a game ends with a Ladh.
async function stamp(seat, v, quick) {
  v = v || ui.view;
  const app = $('app');
  const el = document.createElement('div');
  const who = seat >= 0 && v ? shortName(seat, v) : '';
  el.className = 'stamp' + (quick ? ' quick' : '');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', 'Ladh, approved by Major' + (who ? ', ' + who : ''));
  el.innerHTML = '<b>LADH</b><small>Approved by Major</small>' + (who ? '<em>' + esc(who) + '</em>' : '');
  app.appendChild(el);
  setTimeout(() => { sfx.thud(); if (navigator.vibrate) try { navigator.vibrate(40); } catch (e) {} }, quick ? 150 : 230);
  await wait(quick ? 1500 : (reduced() ? 1400 : 2600));
  el.remove();
}

async function flyBacks(a, b, n, f) {
  if (reduced() || !Element.prototype.animate) return;
  const app = $('app'), base = app.getBoundingClientRect();
  const els = [];
  for (let i = 0; i < Math.max(1, n); i++) {
    const c = document.createElement('div'); c.className = 'flyback';
    c.style.left = (a.left + a.width / 2 - base.left - 15) + 'px'; c.style.top = (a.top + a.height / 2 - base.top - 21) + 'px';
    app.appendChild(c); els.push(c);
    c.animate([{ transform: 'none' }, { transform: 'translate(' + (b.left + b.width / 2 - a.left - a.width / 2) + 'px,' + (b.top + b.height / 2 - a.top - a.height / 2) + 'px)' }],
      { duration: 380 * f, delay: i * 45, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
  }
  await wait(380 * f + n * 45 + 40);
  els.forEach(c => c.remove());
}

function badge(seat, text, kind, ms, card) {
  const b = { text, kind, card };
  ui.badges[seat] = b;
  setTimeout(() => { if (ui.badges[seat] === b) { delete ui.badges[seat]; repaintSeats(); } }, ms);
}

// Cards move in straight lines: from the player to the middle, and from the middle to the pile or the collector.
function trickRects() { return [...document.querySelectorAll('#center .slot .card')].map(c => c.getBoundingClientRect()); }
function shiftTrick(prev) {
  if (reduced() || !prev.length) return;
  const now = document.querySelectorAll('#center .slot .card');
  prev.forEach((r, i) => {
    const c = now[i]; if (!c) return;
    const n = c.getBoundingClientRect(), dx = r.left - n.left, dy = r.top - n.top;
    if (Math.abs(dx) + Math.abs(dy) > 1) c.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.3,1)' });
  });
}
function flyIn(from, f) {
  if (!from || reduced()) return;
  const el = document.querySelector('#center .slot:last-child .card');
  if (!el) return;
  const to = el.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const s0 = Math.max(.5, Math.min(1.3, (from.width || to.width) / to.width));
  el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + s0 + ')' }, { transform: 'none' }],
    { duration: Math.max(200, 320 * f), easing: 'cubic-bezier(.2,.7,.3,1)' });
}
function flyOut(target, dur) {
  if (reduced() || !target) return;
  const t = target.getBoundingClientRect();
  document.querySelectorAll('#center .slot .card').forEach((c, i) => {
    const r = c.getBoundingClientRect();
    const dx = t.left + t.width / 2 - (r.left + r.width / 2), dy = t.top + t.height / 2 - (r.top + r.height / 2);
    const sc = Math.max(.35, Math.min(1, t.height / r.height));
    c.animate([{ transform: 'none' }, { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sc + ')' }],
      { duration: dur, delay: i * 25, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
  });
}

/* ---------------- Table: drawing ---------------- */
function shortName(i, v) { v = v || ui.view; if (!v || !v.players[i]) return ''; return i === v.me ? 'You' : v.players[i].name.replace(' (bot)', ''); }

function renderGame() {
  const v = ui.view; if (!v) return;
  const m = v.match;
  $('gChip').textContent = ui.mode === 'solo' ? 'Practice' : 'Room ' + (v.code || '');
  $('gSub').textContent = m ? 'Game ' + Math.min(m.played + (v.over ? 0 : 1), m.length) + ' of ' + m.length : '';
  if ($('dScore').open) renderScore();
  $('pileN').textContent = v.discard.length;
  $('dpile').classList.toggle('has', v.discard.length > 0);
  repaintSeats(); renderCenter(); renderMe(); renderDock(); renderOver();
}

// Set markup only when it changed (saves layout work on every event).
function setHTML(el, html) { if (el._h !== html || !el.firstChild && html) { el.innerHTML = html; el._h = html; } }
// Speaking rings change many times a second, so they only flip a class.
function paintTalk() {
  const v = ui.view; if (!v) { if (!$('sLobby').hidden) renderLobby(); return; }
  document.querySelectorAll('#seatsEl .seat').forEach(b => { const a = b.querySelector('.av'); if (a) a.classList.toggle('talk', voice.talking(+b.dataset.seat)); });
  const meAv = $('me').querySelector('.mebar .av'); if (meAv) meAv.classList.toggle('talk', voice.talking(v.me));
}
function repaintSeats() {
  const v = ui.view; if (!v) { if (!$('sLobby').hidden) renderLobby(); return; }
  // Players who have finished leave the table and move to the ranked list on the side.
  const others = []; for (let k = 1; k < v.n; k++) { const i = (v.me + k) % v.n; if (!v.players[i].out || (v.over && i === v.loser)) others.push(i); }
  renderRanks(v);
  setHTML($('seatsEl'), others.map((i, j) => {
    const p = v.players[i], turn = !v.over && v.current === i && !ui.banner;
    const b = ui.badges[i];
    const lob = ui.lobby && ui.lobby.seats[i];
    const mic = ui.mode === 'solo' ? '' : micIcon(lob ? lob.mic : p.mic, voice.mutedSeat(i));
    const canAsk = v.canAsk && !p.out && p.count > 0 && !ui.asking;
    const status = p.out ? '<span class="cnt safe">Safe</span>' : p.count > 0 ? '<span class="backs3" aria-hidden="true"><i></i><i></i><i></i></span>' : '';
    const gone = !p.connected && p.kind === 'human' ? ' (away)' : '';
    return '<button class="seat' + (p.out ? ' out' : '') + (canAsk ? ' askable' : '') + '" data-seat="' + i + '" aria-label="' + esc(p.name + (p.out ? ', safe' : '')) + '">' +
      badgeHTML(b) +
      '<span class="av' + (turn ? ' turn' : '') + (voice.talking(i) ? ' talk' : '') + '" style="background:' + p.color + '">' + initial(p.name) + mic + '</span>' +
      '<span class="nm">' + esc(p.name.replace(' (bot)', '')) + gone + '</span>' + status + (canAsk ? '<span class="askchip">Ask</span>' : '') + '</button>';
  }).join(''));
  const meBadge = $('me').querySelector('.badge'); if (meBadge) meBadge.remove();
  const mb = ui.badges[v.me]; if (mb) $('me').insertAdjacentHTML('afterbegin', badgeHTML(mb));
  const meAv = $('me').querySelector('.av'); if (meAv) meAv.classList.toggle('talk', voice.talking(v.me));
}
function renderRanks(v) {
  const done = (v.finished || []).slice();
  ui.rankSeen = ui.rankSeen || new Set();
  setHTML($('ranks'), done.map((i, k) => {
    const p = v.players[i], lob = ui.lobby && ui.lobby.seats[i];
    const mic = ui.mode === 'solo' ? '' : micIcon(lob ? lob.mic : p.mic, i !== v.me && voice.mutedSeat(i));
    const fresh = !ui.rankSeen.has(i);
    const nm = i === v.me ? 'You' : p.name.replace(' (bot)', '');
    return '<button type="button" class="rk' + (fresh ? ' new' : '') + '" data-rk="' + i + '" aria-label="Rank ' + (k + 1) + ', ' + esc(nm) + '"><b>' + (k + 1) + '</b><span>' + esc(nm) + '</span>' + mic + '</button>';
  }).join(''));
  done.forEach(i => ui.rankSeen.add(i));
}
$('ranks').addEventListener('click', e => {
  const r = e.target.closest('[data-rk]'); if (!r || ui.mode === 'solo' || !ui.view) return;
  const seat = +r.dataset.rk;
  if (seat === ui.view.me) { voice.start(); return; }
  const p = voice.peers().find(x => x.seat === seat);
  if (p && voice.audios[p.id]) { voice.toggleMute(p.id); toast((voice.muted.has(p.id) ? 'Muted ' : 'Unmuted ') + ui.view.players[seat].name); }
});
$('seatsEl').addEventListener('click', e => {
  const s = e.target.closest('.seat'); if (!s) return;
  if (s.classList.contains('askable')) { askConfirm(+s.dataset.seat); return; }
  if (ui.mode === 'solo') return;
  const p = voice.peers().find(x => x.seat === +s.dataset.seat);
  if (p && voice.audios[p.id]) { voice.toggleMute(p.id); toast((voice.muted.has(p.id) ? 'Muted ' : 'Unmuted ') + ui.view.players[p.seat].name); }
});

function renderCenter() {
  const v = ui.view; if (!v) return;
  let h = '';
  if (ui.shown.length) {
    const lead = ui.shown[0].card.s;
    let best = null; ui.shown.forEach(t => { if (t.card.s === lead && (!best || t.card.r > best.card.r)) best = t; });
    const cut = ui.shown.some(t => t.cut);
    h += '<div class="trick">' + ui.shown.map(t => '<div class="slot' + (t.cut ? ' cutc' : best && t.p === best.p ? ' hi' : '') + '">' + cardHTML(t.card) +
      '<span class="who">' + esc(shortName(t.p)) + (best && t.p === best.p ? ' ★' : '') + '</span></div>').join('') + '</div>';
    const suit = L.SUIT_NAME[lead] + ' ' + L.SUIT_SYM[lead];
    h += cut ? '<div class="hint small cut">Cut! <b>' + esc(shortName(best.p)) + '</b> has the highest ' + suit + '</div>'
      : '<div class="hint small">' + suit + ' led • <b>' + esc(shortName(best.p)) + '</b>' + (best.p === v.me ? ' are' : ' is') + ' highest</div>';
  } else if (!v.over) {
    const who = v.current === v.me ? '<b>You</b> start' : '<b>' + esc(shortName(v.current)) + '</b> starts';
    h += '<div class="hint">' + (v.first ? who + ' with A♠' : who + ' round ' + v.handNo) + '</div>';
    if (v.canAsk && myTurn()) h += '<div class="hint small tip">Or tap a player above to ask for all their cards</div>';
  }
  if (ui.banner) h += '<div class="banner' + (ui.banner.cut ? ' cut' : '') + '">' + ui.banner.text + '<small>' + esc(ui.banner.sub) + '</small></div>';
  $('center').innerHTML = h;
}

function myTurn() { const v = ui.view; return !!(v && !v.over && v.current === v.me && !ui.sent && !ui.banner && !ui.asking); }

function renderMe() {
  const v = ui.view, p = v.players[v.me];
  const turn = myTurn();
  const legal = turn ? v.legal : [];
  let line, go = false;
  if (p.out) line = 'You\u2019re safe! 🎉';
  else if (v.over) line = '';
  else if (turn) {
    go = true;
    if (!ui.shown.length) line = v.first ? '<b>Your turn</b>: play A♠ to start' : '<b>Your turn</b>: play any card';
    else {
      const lead = ui.shown[0].card.s;
      line = v.hand.some(c => c.s === lead) ? '<b>Your turn</b>: play a ' + L.SUIT_SYM[lead] + ' card' : 'No ' + L.SUIT_SYM[lead] + '? Play any card';
    }
  } else line = v.current < 0 ? '' : 'Waiting for <b>' + esc(shortName(v.current)) + '</b>…';
  if (line && !v.over && !p.out && v.current >= 0 && ui.autoAt) line += ' <span class="auto" id="autoT" hidden></span>';
  const ok = c => legal.some(x => x.s === c.s && x.r === c.r);
  const cards = v.hand.map(c => cardHTML(c, ok(c) ? 'ok' : '', true));
  const nRows = cards.length > 26 ? 3 : cards.length > 13 ? 2 : 1, per = Math.ceil(cards.length / nRows);
  const rows = []; for (let k = 0; k < nRows; k++) rows.push(cards.slice(k * per, (k + 1) * per));
  if (drag && !document.body.contains(drag.b)) drag = null;
  const online = ui.mode !== 'solo';
  const reacts = v.over && !online ? '' : '<div class="reacts">' +
    (online ? '<button type="button" class="rx vb" data-mv="mic"></button>' : '') +
    (v.over ? '' : '<span class="rxset" role="group" aria-label="Send a reaction">' + REACTS.map((em, i) => '<button type="button" class="rx" data-rx="' + i + '" aria-label="React ' + em + '">' + em + '</button>').join('') + '</span>') +
    (online ? '<button type="button" class="rx vb" data-mv="spk"></button>' : '') + '</div>';
  const parts = [reacts || '<div class="reacts" hidden></div>',
    '<div class="mebar"><span class="av" style="background:' + p.color + ';width:30px;height:30px;font-size:14px">' + initial(p.name) + '</span>' +
    (p.out ? '' : '<span class="cnt"><i></i>' + v.hand.length + '</span>') + '<span class="turnline' + (go ? ' go' : '') + '">' + line + '</span></div>',
    '<div class="hand' + (go ? ' active' : '') + '" role="group" aria-label="Your cards">' + rows.map(r => '<div class="hrow">' + r.join('') + '</div>').join('') + '</div>'];
  // Only redraw the parts that changed, so cards don't flicker and a drag in progress isn't broken.
  const me = $('me'), prev = ui.meParts;
  const kids = ['reacts', 'mebar', 'hand'].map(c => [...me.children].find(k => k.classList.contains(c)));
  let handNew = false;
  if (!prev || kids.some(k => !k)) { me.innerHTML = parts.join(''); handNew = true; }
  else parts.forEach((h, k) => { if (h !== prev[k]) { kids[k].outerHTML = h; if (k === 2) handNew = true; } });
  ui.meParts = parts;
  [...me.children].forEach(k => { if (k.classList.contains('badge')) k.remove(); });
  const mb = ui.badges[v.me]; if (mb) me.insertAdjacentHTML('afterbegin', badgeHTML(mb));
  if (handNew) {
    fitHand();
    me.querySelectorAll('.card').forEach(b => {
      if (!b.classList.contains('ok')) { b.setAttribute('aria-disabled', 'true'); b.tabIndex = -1; }
    });
  }
  paintVoiceButtons();
}
function fitHand() {
  const box = $('me').querySelector('.hand'); if (!box) return;
  const W = box.clientWidth - 8;
  box.querySelectorAll('.hrow').forEach(row => {
    const cs = row.querySelectorAll('.card'); if (!cs.length) return;
    const w = cs[0].getBoundingClientRect().width || 58;
    const gap = cs.length > 1 ? Math.min(4, (W - w) / (cs.length - 1) - w) : 0;
    cs.forEach((c, i) => { c.style.marginLeft = i ? gap + 'px' : '0'; });
  });
}
addEventListener('resize', fitHand);

function playEl(b) {
  if (!myTurn()) return false;
  const v = ui.view, c = v.hand.find(x => x.s + x.r === b.dataset.card); if (!c) return false;
  ui.sent = true;
  b.classList.remove('ok');
  clearTimeout(ui.sentT);
  ui.sentT = setTimeout(() => { if (ui.sent && ui.view && ui.view.current === ui.view.me && !ui.view.over) { ui.sent = false; renderMe(); } }, 4000);
  if (ui.mode === 'client') ui.client.play(c); else ui.host.act(v.me, c);
  return true;
}
// Tap a lifted card, or drag it up onto the play area.
let drag = null;
$('me').addEventListener('click', e => {
  const m = e.target.closest('[data-mv]');
  if (m) {
    if (m.dataset.mv === 'mic') voice.start();
    else { voice.setHear(voice.deaf); toast(voice.deaf ? 'Other players muted' : 'You can hear the other players'); }
    return;
  }
  const r = e.target.closest('[data-rx]'); if (r) sendReact(+r.dataset.rx);
});
$('me').addEventListener('pointerdown', e => {
  if (drag && (!document.body.contains(drag.b) || drag.id !== e.pointerId)) { const d = drag; drag = null; d.b.classList.remove('drag'); d.b.style.transform = ''; $('center').classList.remove('drop'); }
  const b = e.target.closest('.card.ok'); if (!b || !myTurn() || drag) return;
  drag = { b, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  try { b.setPointerCapture(e.pointerId); } catch (err) {}
});
document.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 8) return;
  drag.moved = true;
  drag.b.classList.add('drag');
  drag.b.style.transform = 'translate(' + dx + 'px,' + (dy - 16) + 'px) scale(1.08)';
  const r = $('center').getBoundingClientRect();
  $('center').classList.toggle('drop', e.clientY < r.bottom + 10);
  e.preventDefault();
});
function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  const over = $('center').classList.contains('drop');
  $('center').classList.remove('drop');
  if (!d.moved) { if (!cancelled) playEl(d.b); return; }
  ui.dragEnd = Date.now();
  if (!cancelled && over) {
    ui.dropRect = d.b.getBoundingClientRect();
    if (playEl(d.b)) return;
    ui.dropRect = null;
  }
  d.b.classList.remove('drag');
  d.b.style.transform = '';
}
// Listen on the whole page, so a card dropped anywhere (even off the hand) always ends the drag.
document.addEventListener('pointerup', e => endDrag(e, false));
document.addEventListener('pointercancel', e => endDrag(e, true));
// A plain click (keyboard Enter/Space, or a tap the pointer events missed) also plays the card.
$('me').addEventListener('click', e => {
  const b = e.target.closest('.card.ok'); if (!b || drag || Date.now() - (ui.dragEnd || 0) < 500) return;
  playEl(b);
});
$('me').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const list = [...$('me').querySelectorAll('.card.ok')]; if (!list.length) return;
  let i = list.indexOf(document.activeElement);
  i = e.key === 'ArrowRight' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
  list[i].focus(); e.preventDefault();
});

// Thin line icons for the top bar.
const ICON = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  sound: '<path d="M4 10v4h4l5 4V6l-5 4z"/><path d="M16.5 9.5a3.5 3.5 0 0 1 0 5M19 7a7 7 0 0 1 0 10"/>',
  score: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5.5a2.5 2.5 0 0 0 2.6 3.6M16 6h2.5a2.5 2.5 0 0 1-2.6 3.6M12 13v4M8.5 20h7M10 17h4v3h-4z"/>',
  more: '<circle class="dot" cx="5" cy="12" r="1.9"/><circle class="dot" cx="12" cy="12" r="1.9"/><circle class="dot" cx="19" cy="12" r="1.9"/>',
  players: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.6"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>',
  restart: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
  rules: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.4c-.7.3-1 .8-1 1.5v.6"/><circle class="dot" cx="12" cy="17" r="1.1"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  slash: '<path class="x" d="M4 4l16 16"/>'
};
const svg = (name, extra) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[name] + (extra || '') + '</svg>';

function renderDock() {
  setHTML($('topBtns'),
    '<button data-dock="score" aria-label="Scorecard">' + svg('score') + '</button>' +
    '<button data-dock="more" aria-label="More options" aria-haspopup="true">' + svg('more') + '</button>');
  paintVoiceButtons();
}
function openMenu() {
  const solo = ui.mode === 'solo';
  const items = [];
  if (!solo) items.push(['players', 'players', 'Players and voices']);
  items.push(['sound', 'sound', ui.sound ? 'Turn game sounds off' : 'Turn game sounds on']);
  if (ui.mode !== 'client') items.push(['new', 'restart', 'Restart match']);
  items.push(['rules', 'rules', 'How to play']);
  if (!solo && ui.view && ui.view.code) items.push(['copy', 'copy', 'Copy room code']);
  $('menu').innerHTML = items.map(([k, ic, t]) => '<button data-menu="' + k + '">' + svg(ic) + t + '</button>').join('');
  $('menu').hidden = false;
}
function closeMenu() { $('menu').hidden = true; }
document.addEventListener('click', e => { if (!$('menu').hidden && !e.target.closest('#menu') && !e.target.closest('[data-dock=more]')) closeMenu(); });
$('menu').addEventListener('click', async e => {
  const b = e.target.closest('[data-menu]'); if (!b) return;
  const k = b.dataset.menu; closeMenu();
  if (k === 'players') { renderVoiceList(); $('dVoice').showModal(); }
  else if (k === 'sound') { ui.sound = !ui.sound; store.sound = ui.sound; save(); toast(ui.sound ? 'Sound on' : 'Sound off'); }
  else if (k === 'new') { if (ui.host) { resetTable(); ui.host.newMatch(); toast('New match started'); } }
  else if (k === 'rules') $('dHow').showModal();
  else if (k === 'copy') {
    const link = location.origin + location.pathname + '#room-' + ui.view.code;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch (err) { toast('Room code: ' + ui.view.code); }
  }
});
$('topBtns').addEventListener('click', e => {
  const b = e.target.closest('[data-dock]'); if (!b) return;
  const k = b.dataset.dock;
  if (k === 'sound') { ui.sound = !ui.sound; store.sound = ui.sound; save(); renderDock(); }
  else if (k === 'mic') voice.start();
  else if (k === 'score') { closeMenu(); renderScore(); $('dScore').showModal(); }
  else if (k === 'more') { $('menu').hidden ? openMenu() : closeMenu(); }
});

function renderOver() {
  const v = ui.view, o = $('over');
  if (!v.over || ui.banner || ui.queue.length || ui.stamping) { o.hidden = true; return; }
  o.hidden = false;
  const name = i => i === v.me ? 'You' : v.players[i].name.replace(' (bot)', '');
  const m = v.match;
  let head;
  if (m && m.done) {
    const w = m.winners;
    head = '<div class="k">MATCH OVER</div><h2>' + (w.includes(v.me) ? (w.length > 1 ? 'You share the win!' : 'You win the match!') : esc(w.map(name).join(' & ')) + (w.length > 1 ? ' win' : ' wins')) + '</h2>' +
      '<p>' + m.length + ' games played. This game\u2019s Ladh: ' + (v.loser < 0 ? 'nobody' : esc(name(v.loser))) + '.</p>';
  } else {
    head = '<div class="k">' + (m ? 'GAME ' + m.played + ' OF ' + m.length : 'GAME OVER') + '</div>' +
      (v.loser < 0 ? '<h2>It\u2019s a tie</h2><p>Everyone ran out of cards together.</p>'
        : v.loser === v.me ? '<h2>You\u2019re the Ladh!</h2><p>You were left with ' + v.players[v.loser].count + ' cards.</p>'
        : '<h2>' + esc(name(v.loser)) + ' is the Ladh</h2><p>Left with ' + v.players[v.loser].count + ' cards.</p>');
  }
  let table = '';
  if (m) {
    const order = m.totals.map((t, i) => i).sort((a, b) => m.totals[b] - m.totals[a] || m.ladh[a] - m.ladh[b]);
    table = '<div class="tot">' + order.map(i => '<div><span>' + esc(name(i)) + (m.ladh[i] ? ' <b style="color:#fff;background:var(--cut);border-radius:6px;padding:0 6px;font-size:12px">Ladh ×' + m.ladh[i] + '</b>' : '') + '</span><span>' + m.totals[i] + ' pts</span></div>').join('') + '</div>';
  }
  const canDeal = ui.mode !== 'client';
  const next = m && !m.done ? 'Next game (' + (m.played + 1) + ' of ' + m.length + ')' : 'New match';
  o.innerHTML = '<div class="box">' + head + table +
    (canDeal ? '<button class="btn main" id="bAgain">' + next + '</button>' : '<p class="note">Waiting for the host to start the ' + (m && !m.done ? 'next game' : 'next match') + '.</p>') +
    '<button class="btn" id="bScore2" style="margin-top:8px">Scorecard</button></div>';
  if (canDeal) $('bAgain').addEventListener('click', () => { resetTable(); m && m.done ? ui.host.newMatch() : ui.host.start(); });
  $('bScore2').addEventListener('click', () => { renderScore(); $('dScore').showModal(); });
}

function renderScore() {
  const v = ui.view, m = v && v.match;
  if (!m) { $('scoreSub').textContent = 'No games yet.'; $('scoreTable').innerHTML = ''; $('ladhLog').innerHTML = ''; return; }
  const name = i => i === v.me ? 'You' : v.players[i].name.replace(' (bot)', '');
  $('scoreSub').textContent = 'Game ' + Math.min(m.played + (v.over ? 0 : 1), m.length) + ' of ' + m.length + (m.done ? ' \u2022 match over' : '');
  const best = Math.max(...m.totals);
  const cols = []; for (let k = 0; k < m.length; k++) cols.push(k);
  const order = m.totals.map((t, i) => i).sort((a, b) => m.totals[b] - m.totals[a] || m.ladh[a] - m.ladh[b]);
  $('scoreTable').innerHTML = '<thead><tr><th>Player</th>' + cols.map(k => '<th>G' + (k + 1) + '</th>').join('') + '<th>Ladh</th><th>Total</th></tr></thead><tbody>' +
    order.map(i => '<tr' + (m.played && m.totals[i] === best ? ' class="lead"' : '') + '><td>' + esc(name(i)) + '</td>' +
      cols.map(k => { const gm = m.games[k]; return gm && gm.ladh === i ? '<td class="lx"><span>Ladh</span></td>' : '<td>' + (gm ? gm.pts[i] : '–') + '</td>'; }).join('') +
      '<td class="lc"><span' + (m.ladh[i] ? ' class="has"' : '') + '>' + m.ladh[i] + '</span></td><td class="tot">' + m.totals[i] + '</td></tr>').join('') + '</tbody>';
  $('ladhLog').innerHTML = m.games.length ? m.games.map((gm, k) => '<span>Game ' + (k + 1) + ' Ladh: ' + (gm.ladh < 0 ? 'nobody' : esc(name(gm.ladh))) + '</span>').join('') : '';
}
$('scoreBack').addEventListener('click', () => $('dScore').close());

// Back: leave the game, after a check while a match is running.
$('bBack').addEventListener('click', () => {
  const v = ui.view;
  if (!v || (v.over && (!v.match || v.match.done))) { if (ui.mode === 'client' && ui.client) ui.client.quit(); forgetGame(); backHome(''); return; }
  $('leaveTxt').textContent = ui.mode === 'solo' ? 'The score for this match will be lost.'
    : ui.mode === 'host' ? 'The room will close for everyone.' : 'You\u2019ll leave the room, and a bot will play your cards.';
  $('dLeave').showModal();
});
$('leaveStay').addEventListener('click', () => $('dLeave').close());
$('leaveGo').addEventListener('click', () => {
  $('dLeave').close();
  if (ui.mode === 'client' && ui.client) ui.client.quit();
  forgetGame();
  if (ui.mode === 'client') setTimeout(() => backHome(''), 150); else backHome('');
});

/* ---------------- Asking for a whole hand ---------------- */
let askTarget = -1, askT = 0;
function askConfirm(seat) {
  askTarget = seat;
  $('askQ').textContent = 'Ask ' + shortName(seat) + ' for all their cards?';
  $('askInfo').textContent = 'If they say yes, you\u2019ll see how many cards they have and choose whether to take them.';
  $('dAskConfirm').showModal();
}
$('askNo').addEventListener('click', () => $('dAskConfirm').close());
$('askYes').addEventListener('click', () => {
  $('dAskConfirm').close();
  if (askTarget < 0 || !ui.view || !ui.view.canAsk) return;
  if (ui.mode === 'client') ui.client.ask(askTarget); else ui.host.ask(ui.view.me, askTarget);
});
function askPrompt(from) {
  const v = ui.view; if (!v) return;
  $('giveQ').textContent = shortName(from) + ' is asking for all your cards';
  $('giveInfo').textContent = 'If you say yes, they see how many cards you have and choose whether to take them. If they take them, you\u2019re out of this game.';
  $('giveYes').textContent = 'Yes'; $('giveNo').textContent = 'No';
  $('dGive').showModal();
  clearTimeout(askT); askT = setTimeout(() => { if ($('dGive').open) $('dGive').close(); }, 19000);
}
let takeFrom = -1, takeT = 0;
function takePrompt(to, count) {
  if (!ui.view) return;
  takeFrom = to;
  $('takeQ').textContent = shortName(to) + ' said yes';
  $('takeInfo').textContent = 'They have ' + count + ' card' + (count === 1 ? '' : 's') + '. Take them all? If you do, they\u2019re out of this game.';
  $('takeYes').textContent = 'Take ' + count + ' card' + (count === 1 ? '' : 's');
  $('dTake').showModal();
  clearTimeout(takeT); takeT = setTimeout(() => { if ($('dTake').open) $('dTake').close(); }, 19000);
}
function sendTake(take) {
  if (takeFrom < 0) return;
  takeFrom = -1;
  $('dTake').close(); clearTimeout(takeT);
  if (ui.mode === 'client') ui.client.confirm(take); else if (ui.host) ui.host.confirm(ui.view.me, take);
}
$('takeYes').addEventListener('click', () => sendTake(true));
$('takeNo').addEventListener('click', () => sendTake(false));
// Closing the window any other way counts as not taking the cards.
$('dTake').addEventListener('close', () => sendTake(false));
function sendAnswer(give) {
  $('dGive').close(); clearTimeout(askT);
  if (ui.mode === 'client') ui.client.answer(give); else if (ui.host) ui.host.answer(ui.view.me, give);
}
$('giveYes').addEventListener('click', () => sendAnswer(true));
$('giveNo').addEventListener('click', () => sendAnswer(false));

/* ---------------- Dialogs ---------------- */
$('bHowHome').addEventListener('click', () => $('dHow').showModal());
$('howClose').addEventListener('click', () => $('dHow').close());
$('bPile').addEventListener('click', () => {
  const d = ui.view ? ui.view.discard : [];
  $('pileTxt').textContent = d.length ? d.length + ' of 52 cards are out of the game.' : 'No cards thrown away yet.';
  $('pileCards').innerHTML = d.map(c => cardHTML(c)).join('');
  $('dPile').showModal();
});
$('pileClose').addEventListener('click', () => $('dPile').close());
$('dpile').addEventListener('click', () => $('bPile').click());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

show('sHome');

// Opening the page again carries on where you were: a practice game, your room as host, or your seat in a friend's room.
(function resume() {
  const saved = loadJSON(SAVE_KEY);
  const fresh = saved && saved.snap && Date.now() - (saved.snap.at || 0) < 6 * 3600e3;
  const finished = fresh && saved.snap.g && saved.snap.g.over && (!saved.snap.match || saved.snap.match.done);
  if (fresh && !finished && saved.mode === 'solo' && saved.snap.g) { startSolo(saved.snap); return; }
  if (fresh && saved.mode === 'host' && onlineOK) { createRoom(0, saved.snap); return; }
  const seat = loadJSON(SEAT_KEY);
  if (seat && seat.code && seat.token && onlineOK && Date.now() - (seat.at || 0) < 3 * 3600e3 && (!hashCode || hashCode.toUpperCase() === seat.code)) {
    $('joinCode').value = seat.code;
    connectRoom(seat.code, seat.token);
  }
})();
}
