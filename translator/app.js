// Earbud Translator, online version. Everything runs through Sarvam's APIs:
//   speech -> Saaras v4 (/speech-to-text, mode=translate, language auto-detect) -> English text + detected language
//   for each earbud whose chosen language differs from the spoken one:
//     English earbud: use that text directly; other earbuds: English -> that language (/translate, Mayura)
//   -> Bulbul v3 streaming (/text-to-speech/stream, raw PCM) -> played into that earbud as soon as audio arrives.
(function () {
  'use strict';
  const { Vad, rms, downsample, encodeWav, isComplete, langBase, hasDevanagari } = window.Core;

  const API = 'https://api.sarvam.ai';
  const STT_RATE = 16000;
  const FRAME_MS = 20;
  const PREROLL_MS = 300;
  const CAP_MS = 8000;        // longest sentence before we cut it
  const PAUSE_MS = 500;       // silence that ends a sentence
  const KEEP_TAIL_MS = 150;   // silence kept at the end of the audio we upload
  const MORE_WAIT_MS = 1500;  // extra wait when a sentence sounds unfinished
  const TTS_RATE = 24000;
  const ECHO_GUARD_MS = 400;  // keep ignoring the mic briefly after playback so it can't hear its own tail
  // Languages Sarvam can both translate into and speak (Bulbul v3).
  const LANGS = [['en-IN', 'English'], ['hi-IN', 'Hindi'], ['bn-IN', 'Bengali'], ['gu-IN', 'Gujarati'], ['kn-IN', 'Kannada'],
    ['ml-IN', 'Malayalam'], ['mr-IN', 'Marathi'], ['od-IN', 'Odia'], ['pa-IN', 'Punjabi'], ['ta-IN', 'Tamil'], ['te-IN', 'Telugu']];
  const MAYURA = new Set(LANGS.map((l) => l[0]));
  const LANG_NAMES = { 'as-IN': 'Assamese', 'ur-IN': 'Urdu', 'ne-IN': 'Nepali', 'kok-IN': 'Konkani', 'ks-IN': 'Kashmiri', 'sd-IN': 'Sindhi',
    'sa-IN': 'Sanskrit', 'sat-IN': 'Santali', 'mni-IN': 'Manipuri', 'brx-IN': 'Bodo', 'mai-IN': 'Maithili', 'doi-IN': 'Dogri' };
  LANGS.forEach(([c, n]) => { LANG_NAMES[c] = n; });
  const langName = (c) => LANG_NAMES[c] || c;
  const VOICES = ['shubh', 'aditya', 'rahul', 'rohan', 'amit', 'dev', 'kabir', 'varun', 'priya', 'ritu', 'neha', 'pooja', 'simran', 'kavya', 'ishita', 'shreya'];

  const $ = (id) => document.getElementById(id);
  const els = {
    key: $('key'), saveKey: $('saveKey'), testKey: $('testKey'), forgetKey: $('forgetKey'),
    go: $('go'), status: $('status'), ring: $('ring'), micIcon: $('micIcon'), stopIcon: $('stopIcon'), caption: $('caption'),
    outs: [$('outL'), $('outR')], timing: $('timing'), inLang: $('inLang'), earTest: $('earTest'), enVoice: $('enVoice'), hiVoice: $('hiVoice'), pace: $('pace'), mic: $('mic'),
    sides: [$('sideL'), $('sideR')], settings: $('settings'),
  };
  const openSettings = () => els.settings.classList.add('open');
  const closeSettings = () => els.settings.classList.remove('open');
  $('openSettings').onclick = openSettings;
  $('closeSettings').onclick = closeSettings;
  $('sheetBg').onclick = closeSettings;

  // ---------- settings ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('sarvamtx.' + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('sarvamtx.' + k, v); } catch {} },
    del(k) { try { localStorage.removeItem('sarvamtx.' + k); } catch {} },
  };
  for (const sel of [els.enVoice, els.hiVoice]) {
    for (const v of VOICES) { const o = document.createElement('option'); o.value = v; o.textContent = v[0].toUpperCase() + v.slice(1); sel.appendChild(o); }
  }
  els.enVoice.value = store.get('enVoice', 'shubh');
  els.hiVoice.value = store.get('hiVoice', 'priya');
  // Output language per earbud (left, right). Older saved "English goes right" setting maps to the swap.
  const oldEnEar = store.get('enEar', '0');
  const defaults = oldEnEar === '1' ? ['hi-IN', 'en-IN'] : ['en-IN', 'hi-IN'];
  els.outs.forEach((sel, i) => {
    for (const [code, name] of LANGS) { const o = document.createElement('option'); o.value = code; o.textContent = name; sel.appendChild(o); }
    const saved = store.get('out' + i, defaults[i]);
    sel.value = MAYURA.has(saved) ? saved : defaults[i];
    sel.onchange = () => store.set('out' + i, sel.value);
  });
  els.pace.value = store.get('pace', '1.15');
  const savedKey = store.get('key', '');
  if (savedKey) els.key.value = savedKey;
  // ear: 0 left, 1 right, -2 both, -1 none
  function setActive(ear) { els.sides.forEach((s, i) => s.classList.toggle('active', i === ear || ear === -2)); }
  els.enVoice.onchange = () => store.set('enVoice', els.enVoice.value);
  els.hiVoice.onchange = () => store.set('hiVoice', els.hiVoice.value);
  els.pace.onchange = () => store.set('pace', els.pace.value);
  els.mic.onchange = () => store.set('mic', els.mic.value);
  els.saveKey.onclick = () => { const k = els.key.value.trim(); if (!k) return; store.set('key', k); setStatus('Key saved on this phone.'); };
  els.forgetKey.onclick = () => { store.del('key'); els.key.value = ''; setStatus('Key removed from this phone.'); };
  const apiKey = () => els.key.value.trim();

  function setStatus(text, isErr) { els.status.textContent = text; els.status.classList.toggle('err', !!isErr); }

  // ---------- Sarvam calls ----------
  class ApiError extends Error {}
  async function call(path, init) {
    let res;
    try {
      res = await fetch(API + path, { ...init, headers: { 'api-subscription-key': apiKey(), ...(init.headers || {}) } });
    } catch (e) {
      throw new ApiError("Couldn't reach Sarvam. Check the internet. If it keeps failing, Sarvam may be blocking calls from web pages.");
    }
    if (!res.ok) {
      let msg = '';
      try { const j = await res.json(); msg = (j.error && j.error.message) || j.message || ''; } catch {}
      if (res.status === 401 || res.status === 403) throw new ApiError('Sarvam refused the key. Check that it is pasted correctly.');
      if (res.status === 402) throw new ApiError('Sarvam says the credits are used up.');
      if (res.status === 429) throw new ApiError('Too many requests to Sarvam. Wait a moment.');
      throw new ApiError('Sarvam error ' + res.status + (msg ? ': ' + msg : ''));
    }
    return res.json();
  }

  async function stt(wav, mode) {
    const fd = new FormData();
    fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
    fd.append('model', 'saaras:v4');
    fd.append('mode', mode);
    fd.append('language_code', 'unknown');
    return call('/speech-to-text', { method: 'POST', body: fd });
  }

  // One call gives both the English meaning and the spoken language.
  async function speechToEnglish(wav) {
    const j = await stt(wav, 'translate');
    return { english: (j.transcript || '').trim(), lang: j.language_code || null };
  }

  // Only used when Sarvam doesn't say which language it heard.
  async function detectLanguage(wav) {
    const j = await stt(wav, 'transcribe');
    return j.language_code || (hasDevanagari(j.transcript) ? 'hi-IN' : 'en-IN');
  }

  async function translate(text, from, to) {
    const useMayura = MAYURA.has(from) && MAYURA.has(to);
    const body = useMayura
      ? { input: text.slice(0, 1000), source_language_code: from, target_language_code: to, model: 'mayura:v1', mode: 'modern-colloquial' }
      : { input: text.slice(0, 2000), source_language_code: from, target_language_code: to, model: 'sarvam-translate:v1' };
    const j = await call('/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return (j.translated_text || '').trim();
  }

  function ttsBody(text, lang, ear, extra) {
    return JSON.stringify({
      text: text.slice(0, 2500), language_code: lang, model: 'bulbul:v3',
      speaker: ear === 1 ? els.hiVoice.value : els.enVoice.value,
      pace: Number(els.pace.value), speech_sample_rate: TTS_RATE, ...extra,
    });
  }

  async function speak(text, lang, ear) {
    const j = await call('/text-to-speech', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text.slice(0, 2500), language_code: lang, model: 'bulbul:v3',
        speaker: ear === 1 ? els.hiVoice.value : els.enVoice.value,
        pace: Number(els.pace.value), speech_sample_rate: 24000,
      }),
    });
    const b64 = (j.audios || []).join('');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  els.testKey.onclick = async () => {
    if (!apiKey()) { setStatus('Paste your key first.', true); return; }
    store.set('key', apiKey());
    setStatus('Testing the key with a short translation…');
    try { const t = await translate('Hello, how are you?', 'en-IN', 'hi-IN'); setStatus('Key works. "Hello, how are you?" → ' + t); }
    catch (e) { setStatus(e.message, true); }
  };

  // ---------- audio ----------
  let ctx = null, merger = null;
  function ensureCtx() {
    if (ctx) return ctx;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    try { ctx.destination.channelCount = 2; ctx.destination.channelCountMode = 'explicit'; ctx.destination.channelInterpretation = 'discrete'; } catch {}
    merger = ctx.createChannelMerger(2);
    merger.connect(ctx.destination);
    return ctx;
  }

  // Route a sound into one ear (0 = left, 1 = right), or both when ear is null.
  function routed(node, ear) {
    const mono = ctx.createGain();
    mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
    node.connect(mono);
    if (ear === null || ear === 0) mono.connect(merger, 0, 0);
    if (ear === null || ear === 1) mono.connect(merger, 0, 1);
  }

  function tone(freq, ms, ear, when = 0) {
    const t0 = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.25, t0 + 0.01);
    g.gain.setValueAtTime(0.25, t0 + ms / 1000 - 0.02);
    g.gain.linearRampToValueAtTime(0, t0 + ms / 1000);
    osc.connect(g); routed(g, ear);
    osc.start(t0); osc.stop(t0 + ms / 1000 + 0.02);
    return new Promise((r) => setTimeout(r, when * 1000 + ms + 30));
  }

  async function playInEar(wavBuffer, ear) {
    const buf = await ctx.decodeAudioData(wavBuffer.slice(0));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    routed(src, ear);
    await new Promise((r) => { src.onended = r; src.start(); });
  }

  els.earTest.onclick = async () => {
    ensureCtx(); await ctx.resume();
    closeSettings();
    setActive(0); setStatus('Left ear now…'); await tone(600, 600, 0);
    await new Promise((r) => setTimeout(r, 300));
    setActive(1); setStatus('Right ear now…'); await tone(900, 600, 1); setActive(-1);
    setStatus('If both ears heard both beeps, the earbuds are mixing to mono (see the microphone note in Settings).');
  };

  async function listMics() {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const keep = store.get('mic', '');
      els.mic.length = 1;
      for (const d of devs) {
        if (d.kind !== 'audioinput' || !d.deviceId || d.deviceId === 'default') continue;
        const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || 'Microphone';
        els.mic.appendChild(o);
      }
      els.mic.value = [...els.mic.options].some((o) => o.value === keep) ? keep : '';
    } catch {}
  }

  // ---------- the listening loop ----------
  // The mic never stops. Each sentence is cut at a short pause and sent off at once, while the
  // mic keeps listening. Sentences are translated in parallel and played strictly in the order spoken.
  const WORKLET = `class Tap extends AudioWorkletProcessor { process(inp) { const c = inp[0] && inp[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor('tap', Tap);`;
  const GAP_S = 0.2;            // small gap between two played sentences
  const ECHO_WINDOW_MS = 2500;  // a sentence heard this soon after we played something like it is our own echo

  let running = false, stream = null, micNode = null, tapNode = null, wakeLock = null, ticker = null;
  let frameBuf = [], frameLen = 0, frameSize = 0;
  let speaking = false, preroll = [], segment = [], segMs = 0, segStartAt = 0;
  let lastItem = null, outChain = Promise.resolve(), playhead = 0, inFlight = 0, gen = 0;
  let recent = [], spans = [], liveSources = new Set(), errorUntil = 0, beepTimer = null;
  const vad = new Vad({ frameMs: FRAME_MS, pauseMs: PAUSE_MS });

  const now = () => performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
  const isPlaying = () => !!ctx && playhead > ctx.currentTime;

  function onSamples(chunk) {
    if (!running) return;
    frameBuf.push(chunk); frameLen += chunk.length;
    while (frameLen >= frameSize) {
      const frame = new Float32Array(frameSize);
      let off = 0;
      while (off < frameSize) {
        const head = frameBuf[0];
        const take = Math.min(head.length, frameSize - off);
        frame.set(head.subarray(0, take), off); off += take;
        if (take === head.length) frameBuf.shift(); else frameBuf[0] = head.subarray(take);
      }
      frameLen -= frameSize;
      onFrame(frame);
    }
  }

  function onFrame(frame) {
    const level = rms(frame);
    els.ring.style.transform = 'scale(' + (1 + Math.min(0.35, level * 3)) + ')';
    // While a translation plays, only clearly louder sound counts as a new speaker,
    // so sound leaking from the earbuds isn't taken for speech.
    const playing = isPlaying();
    vad.factor = playing ? 6 : 3;
    vad.minLevel = playing ? 0.02 : 0.008;
    const ev = vad.push(level);
    if (!speaking) {
      if (ev === 'start') {
        speaking = true; segment = preroll.slice(); preroll = [];
        segment.push(frame); segMs = segment.length * FRAME_MS; segStartAt = now() - segMs;
        noteSpeechStart();
        return;
      }
      preroll.push(frame);
      if (preroll.length > PREROLL_MS / FRAME_MS) preroll.shift();
      return;
    }
    segment.push(frame); segMs += FRAME_MS;
    if (ev === 'noise') {                         // a cough or a click, not speech
      speaking = false; segment = []; segMs = 0;
      if (lastItem && lastItem.continued && !lastItem.settled) lastItem.followUp.resolve('separate');
      return;
    }
    if (ev === 'pause') {
      const trim = Math.floor((PAUSE_MS - KEEP_TAIL_MS) / FRAME_MS);   // don't upload the silence that ended it
      const audio = segment.slice(0, Math.max(1, segment.length - trim));
      onSegment(audio, segMs - trim * FRAME_MS, false, segStartAt, now() - PAUSE_MS);
      speaking = false; segment = []; segMs = 0;
    } else if (segMs >= CAP_MS) {                 // very long sentence: send what we have and keep going
      onSegment(segment, segMs, true, segStartAt, now());
      segment = []; segMs = 0; segStartAt = now();
    }
  }

  function noteSpeechStart() {
    const p = lastItem;
    if (p && !p.settled && !p.capped && now() - p.endAt <= MORE_WAIT_MS) { p.continued = true; p.startedNext.resolve(); }
  }

  function framesToWav(frames) {
    const n = frames.reduce((a, f) => a + f.length, 0);
    const all = new Float32Array(n);
    let o = 0; for (const f of frames) { all.set(f, o); o += f.length; }
    return encodeWav(downsample(all, ctx.sampleRate, STT_RATE), STT_RATE);
  }

  // A new sentence is ready. Its place in the playing order is fixed now.
  function onSegment(audio, ms, capped, startAt, endAt) {
    const prev = lastItem;
    const item = { audio, ms, capped, startAt, endAt, myGen: gen, settled: false, continued: false, joined: false,
      followUp: deferred(), startedNext: deferred() };
    lastItem = item;
    inFlight++;
    clearTimeout(beepTimer);
    const prevScheduled = outChain;
    const scheduled = deferred();
    outChain = scheduled.promise;
    item.sttPromise = startStt(item, prev);
    runItem(item, prevScheduled)
      .catch((e) => { if (item.myGen === gen) showError(e); })
      .finally(() => { scheduled.resolve(); inFlight--; maybeBeep(); });
  }

  async function startStt(item, prev) {
    // If the last sentence sounded unfinished and this one followed quickly, send both as one sentence.
    if (prev && prev.continued && !prev.settled) {
      const pr = await prev.sttPromise.catch(() => null);
      if (!prev.settled && pr && pr.english && !isComplete(pr.english)) {
        item.audio = prev.audio.concat(item.audio); item.ms += prev.ms; item.joined = true; item.startAt = prev.startAt;
        prev.followUp.resolve('merged');
      } else prev.followUp.resolve('separate');
    }
    item.wav = framesToWav(item.audio);
    const t0 = now();
    const r = await speechToEnglish(item.wav);
    item.sttMs = now() - t0;
    return r;
  }

  // Wait until we know whether this sentence stands alone or gets joined with the next one.
  async function decide(item) {
    const r = await item.sttPromise;
    if (!r.english) { item.settled = true; return null; }
    if (item.capped || item.joined || isComplete(r.english)) { item.settled = true; return r; }
    const left = item.endAt + MORE_WAIT_MS - now();
    if (!item.continued && left > 0) await Promise.race([sleep(left), item.startedNext.promise]);
    if (!item.continued) { item.settled = true; return r; }
    const f = await item.followUp.promise;
    item.settled = true;
    return f === 'merged' ? null : r;
  }

  // Which earbuds get what: every earbud whose language differs from the spoken one gets a translation.
  // Two earbuds set to the same language share one translation.
  function plan(spoken) {
    const groups = new Map();
    els.outs.forEach((sel, ear) => {
      const to = sel.value;
      if (langBase(to) === langBase(spoken)) return;
      if (!groups.has(to)) groups.set(to, []);
      groups.get(to).push(ear);
    });
    return groups;
  }

  function looksLikeEcho(item, english) {
    const w = new Set(english.toLowerCase().match(/[a-z']+/g) || []);
    if (w.size < 2) return false;
    return recent.some((r) => {
      if (item.startAt > r.until) return false;
      let same = 0; for (const x of w) if (r.words.has(x)) same++;
      return same / (w.size + r.words.size - same) >= 0.6;
    });
  }

  // Collects audio pieces for one earbud and plays them in order once it's this sentence's turn.
  class Track {
    constructor(ears) { this.ear = ears.length === 2 ? null : ears[0]; this.ears = ears; this.parts = []; this.count = 0; this.rate = TTS_RATE;
      this.attached = false; this.done = false; this.started = false; this.next = 0; this.finished = deferred(); this.firstAt = null; }
    push(f, rate) { if (rate) this.rate = rate; this.parts.push(f); this.count += f.length; if (this.attached && this.count >= (this.started ? 1200 : 2400)) this.flush(); }
    attach(t) { this.attached = true; this.next = t; if (this.done || this.count >= 2400) this.flush(); if (this.done) this.finished.resolve(); }
    end() { this.done = true; if (this.attached) { this.flush(); this.finished.resolve(); } }
    flush() {
      if (!this.count || !running) { this.parts = []; this.count = 0; return; }
      const buf = ctx.createBuffer(1, this.count, this.rate);
      const ch = buf.getChannelData(0);
      let o = 0; for (const p of this.parts) { ch.set(p, o); o += p.length; }
      this.parts = []; this.count = 0;
      const src = ctx.createBufferSource();
      src.buffer = buf; routed(src, this.ear);
      liveSources.add(src); src.onended = () => liveSources.delete(src);
      const t = Math.max(ctx.currentTime + 0.03, this.next);
      src.start(t);
      const end = t + buf.length / this.rate;
      spans.push({ ears: this.ears, from: t, to: end });
      this.next = end;
      if (!this.started) { this.started = true; this.firstAt = now() + (t - ctx.currentTime) * 1000; }
    }
  }

  // Streams raw 16-bit PCM from Sarvam into a track. Returns false if streaming isn't available.
  async function streamInto(track, text, lang) {
    let res;
    try {
      res = await fetch(API + '/text-to-speech/stream', {
        method: 'POST', headers: { 'api-subscription-key': apiKey(), 'Content-Type': 'application/json' },
        body: ttsBody(text, lang, track.ears[0], { output_audio_codec: 'linear16' }),
      });
    } catch { return false; }
    if (!res.ok || !res.body || !res.body.getReader) return false;
    const reader = res.body.getReader();
    let carry = null, checked = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!running) { try { reader.cancel(); } catch {} break; }
      let bytes = value;
      if (carry) { const m = new Uint8Array(carry.length + bytes.length); m.set(carry); m.set(bytes, carry.length); bytes = m; carry = null; }
      if (!checked) {
        if (bytes.length < 44) { carry = bytes; continue; }
        checked = true;
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) bytes = bytes.subarray(44); // skip a WAV header if one comes
      }
      const even = bytes.length & ~1;
      if (even < bytes.length) carry = bytes.slice(even);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, even);
      const f = new Float32Array(even / 2);
      for (let i = 0; i < f.length; i++) f[i] = dv.getInt16(i * 2, true) / 32768;
      track.push(f);
    }
    return true;
  }

  async function voiceInto(track, text, lang) {
    if (await streamInto(track, text, lang)) return;
    const buf = await ctx.decodeAudioData((await speak(text, lang, track.ears[0])).slice(0));   // normal voice call
    track.push(buf.getChannelData(0), buf.sampleRate);
  }

  async function runItem(item, prevScheduled) {
    const r = await decide(item);
    if (!r || item.myGen !== gen) return;
    if (looksLikeEcho(item, r.english)) return;
    const lang = r.lang || await detectLanguage(item.wav);
    if (item.myGen !== gen) return;
    els.inLang.textContent = 'Heard ' + langName(lang);
    const groups = plan(lang);
    if (groups.size === 0) { showError(new Error('Both earbuds are set to ' + langName(lang) + ', so nothing to translate.')); return; }
    // Start translating and voicing straight away, even if an earlier sentence is still playing.
    let trMs = 0;
    const tracks = [...groups].map(([to, ears]) => {
      const track = new Track(ears);
      track.work = (async () => {
        let out = r.english;
        if (langBase(to) !== 'en') { const t0 = now(); out = await translate(r.english, 'en-IN', to); trMs = Math.max(trMs, now() - t0); }
        track.text = out;
        track.v0 = now();
        await voiceInto(track, out, to);
      })().finally(() => track.end());
      return track;
    });
    await prevScheduled;                                   // keep the spoken order
    if (item.myGen !== gen) return;
    const startAt = Math.max(ctx.currentTime + 0.03, playhead + (playhead > ctx.currentTime ? GAP_S : 0));
    const queued = playhead > ctx.currentTime;
    tracks.forEach((t) => t.attach(startAt));
    await Promise.all(tracks.map((t) => t.work.catch((e) => { throw e; })));
    await Promise.all(tracks.map((t) => t.finished.promise));
    if (item.myGen !== gen) return;
    const end = Math.max(...tracks.map((t) => t.next));
    playhead = Math.max(playhead, end);
    els.caption.textContent = tracks.map((t) => t.text).filter(Boolean).join('\n');
    recent.push({ words: new Set(r.english.toLowerCase().match(/[a-z']+/g) || []), until: now() + (end - ctx.currentTime) * 1000 + ECHO_WINDOW_MS });
    recent = recent.filter((x) => x.until > now());
    const firstAt = Math.min(...tracks.map((t) => t.firstAt || Infinity));
    if (isFinite(firstAt)) showTiming(item, firstAt, trMs, Math.min(...tracks.map((t) => (t.firstAt && t.v0 ? Math.max(0, t.firstAt - t.v0) : Infinity))), queued);
  }

  function showTiming(item, firstAt, trMs, voiceMs, queued) {
    const sec = (ms) => (ms / 1000).toFixed(1);
    els.timing.textContent = (queued ? 'Waited for the previous sentence · ' : 'Delay ' + sec(firstAt - item.endAt) + ' s · ')
      + 'speech-to-text ' + sec(item.sttMs || 0) + (trMs ? ' · translate ' + sec(trMs) : '') + ' · voice ' + sec(voiceMs);
  }

  function maybeBeep() {
    clearTimeout(beepTimer);
    if (!running || inFlight > 0) return;
    const wait = Math.max(0, (playhead - ctx.currentTime) * 1000) + 80;
    beepTimer = setTimeout(() => { if (running && inFlight === 0 && !speaking && !isPlaying()) tone(880, 150, null); }, wait);
  }

  function showError(e) { setStatus(e && e.message ? e.message : String(e), true); errorUntil = now() + 4000; }

  function tick() {
    if (!running) return;
    const t = ctx.currentTime;
    spans = spans.filter((s) => s.to > t);
    const on = [false, false];
    for (const s of spans) if (s.from <= t) s.ears.forEach((e) => { on[e] = true; });
    els.sides.forEach((side, i) => side.classList.toggle('active', on[i]));
    if (now() < errorUntil) return;
    setStatus(speaking ? 'Hearing you…' : on[0] || on[1] ? 'Speaking…' : inFlight > 0 ? 'Translating…' : 'Listening…');
  }

  async function start() {
    if (!apiKey()) { setStatus('Add your Sarvam key in Settings first.', true); openSettings(); return; }
    store.set('key', apiKey());
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setStatus('This browser has no microphone access. Open the page in Chrome or Safari over https.', true); return; }
    ensureCtx(); await ctx.resume();
    try {
      const micId = els.mic.value;
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
        ...(micId ? { deviceId: { exact: micId } } : {}),
      } });
    } catch (e) { setStatus('Microphone blocked. Allow the mic for this site in the browser settings.', true); return; }
    listMics();
    frameSize = Math.round(ctx.sampleRate * FRAME_MS / 1000);
    frameBuf = []; frameLen = 0;
    micNode = ctx.createMediaStreamSource(stream);
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      tapNode = new AudioWorkletNode(ctx, 'tap');
      tapNode.port.onmessage = (ev) => onSamples(ev.data);
      micNode.connect(tapNode);
    } catch {
      tapNode = ctx.createScriptProcessor(2048, 1, 1);
      tapNode.onaudioprocess = (ev) => onSamples(ev.inputBuffer.getChannelData(0).slice(0));
      const mute = ctx.createGain(); mute.gain.value = 0;
      micNode.connect(tapNode); tapNode.connect(mute); mute.connect(ctx.destination);
    }
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch {}
    running = true;
    speaking = false; preroll = []; segment = []; segMs = 0; vad.reset(); lastItem = null;
    outChain = Promise.resolve(); playhead = 0; inFlight = 0; recent = []; spans = []; errorUntil = 0;
    ticker = setInterval(tick, 100);
    els.go.classList.add('on'); els.micIcon.classList.add('hidden'); els.stopIcon.classList.remove('hidden');
    setStatus('Listening…');
  }

  function stop() {
    running = false; gen++; clearInterval(ticker); clearTimeout(beepTimer);
    for (const s of liveSources) { try { s.stop(); } catch {} } liveSources.clear();
    try { micNode && micNode.disconnect(); tapNode && tapNode.disconnect(); } catch {}
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; micNode = null; tapNode = null;
    try { wakeLock && wakeLock.release(); } catch {} wakeLock = null;
    els.go.classList.remove('on'); els.micIcon.classList.remove('hidden'); els.stopIcon.classList.add('hidden');
    els.ring.style.transform = ''; setActive(-1);
    setStatus('Tap the mic to start');
    els.inLang.textContent = 'Auto-detect';
  }

  els.go.onclick = () => (running ? stop() : start());
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && running) { try { wakeLock = await navigator.wakeLock.request('screen'); } catch {} }
  });
  listMics();
})();
