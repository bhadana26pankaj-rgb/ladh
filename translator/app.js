// Earbud Translator, online version. Everything runs through Sarvam's APIs:
//   speech -> Saaras v4 (/speech-to-text, transcribe, language auto-detect) -> text + detected language
//   for each earbud whose chosen language differs: text -> that language (/translate, Mayura or Sarvam-Translate)
//   -> Bulbul v3 (/text-to-speech) -> played into that earbud only.
(function () {
  'use strict';
  const { Vad, rms, downsample, encodeWav, isCompleteIn, langBase, hasDevanagari } = window.Core;

  const API = 'https://api.sarvam.ai';
  const STT_RATE = 16000;
  const FRAME_MS = 20;
  const PREROLL_MS = 300;
  const CAP_MS = 8000;        // longest sentence before we cut it
  const MORE_WAIT_MS = 2000;  // extra wait when a sentence sounds unfinished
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
    outs: [$('outL'), $('outR')], inLang: $('inLang'), earTest: $('earTest'), enVoice: $('enVoice'), hiVoice: $('hiVoice'), pace: $('pace'), mic: $('mic'),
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

  async function transcribe(wav) {
    const fd = new FormData();
    fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
    fd.append('model', 'saaras:v4');
    fd.append('mode', 'transcribe');
    fd.append('language_code', 'unknown');
    const j = await call('/speech-to-text', { method: 'POST', body: fd });
    const text = (j.transcript || '').trim();
    let lang = j.language_code || null;
    if (!lang && text) lang = hasDevanagari(text) ? 'hi-IN' : 'en-IN';
    return { text, lang };
  }

  async function translate(text, from, to) {
    const useMayura = MAYURA.has(from) && MAYURA.has(to);
    const body = useMayura
      ? { input: text.slice(0, 1000), source_language_code: from, target_language_code: to, model: 'mayura:v1', mode: 'modern-colloquial' }
      : { input: text.slice(0, 2000), source_language_code: from, target_language_code: to, model: 'sarvam-translate:v1' };
    const j = await call('/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return (j.translated_text || '').trim();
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
  const WORKLET = `class Tap extends AudioWorkletProcessor { process(inp) { const c = inp[0] && inp[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor('tap', Tap);`;

  let running = false, stream = null, micNode = null, tapNode = null, wakeLock = null;
  let state = 'idle';           // listening | speaking | waitMore | working
  let frameBuf = [], frameLen = 0, frameSize = 0;
  let preroll = [], segment = [], segMs = 0;
  let pending = null, moreTimer = null;
  const vad = new Vad({ frameMs: FRAME_MS, pauseMs: 700 });

  function resetCapture() { segment = []; segMs = 0; preroll = []; vad.reset(); }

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
    if (state === 'working') return;                       // one sentence at a time: ignore the mic while translating/playing
    const ev = vad.push(level);
    if (state === 'listening' || state === 'waitMore') {
      if (ev === 'start') {
        if (state === 'waitMore') { clearTimeout(moreTimer); segment = pending.audio.concat(preroll); segMs = pending.ms + preroll.length * FRAME_MS; }
        else { segment = preroll.slice(); segMs = preroll.length * FRAME_MS; }
        preroll = [];
        segment.push(frame); segMs += FRAME_MS;
        state = 'speaking';
        setStatus('Hearing you…');
        return;
      }
      preroll.push(frame);
      if (preroll.length > PREROLL_MS / FRAME_MS) preroll.shift();
      return;
    }
    if (state === 'speaking') {
      segment.push(frame); segMs += FRAME_MS;
      if (ev === 'noise') { if (pending) { state = 'waitMore'; armMoreTimer(); } else { state = 'listening'; setStatus('Listening…'); } segment = []; segMs = 0; return; }
      if (ev === 'pause' || segMs >= CAP_MS) {
        const audio = segment, ms = segMs;
        segment = []; segMs = 0; vad.reset();
        processSegment(audio, ms, ms >= CAP_MS);
      }
    }
  }

  function armMoreTimer() {
    clearTimeout(moreTimer);
    moreTimer = setTimeout(() => {
      if (state !== 'waitMore' || !pending) return;
      const p = pending; pending = null;
      deliver(p.text, p.lang);
    }, MORE_WAIT_MS);
  }

  function framesToWav(frames) {
    const n = frames.reduce((a, f) => a + f.length, 0);
    const all = new Float32Array(n);
    let o = 0; for (const f of frames) { all.set(f, o); o += f.length; }
    return encodeWav(downsample(all, ctx.sampleRate, STT_RATE), STT_RATE);
  }

  async function processSegment(audio, ms, capped) {
    state = 'working';
    setStatus('Translating…');
    const wav = framesToWav(audio);
    let r;
    try { r = await transcribe(wav); }
    catch (e) { return fail(e); }
    if (!running) return;
    if (!r.text) { pending = null; return resume(); }
    // Sounds unfinished? Wait up to 2 s for the speaker to carry on (once), unless we hit the 8 s cap.
    const continuation = !!pending;   // this audio already includes one wait for the rest
    if (!capped && !continuation && !isCompleteIn(r.text, r.lang) && ms < CAP_MS - 1000) {
      pending = { audio, ms, text: r.text, lang: r.lang };
      state = 'waitMore'; vad.reset(); preroll = [];
      setStatus('Waiting for the rest of the sentence…');
      armMoreTimer();
      return;
    }
    pending = null;
    deliver(r.text, r.lang);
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

  async function deliver(text, lang) {
    state = 'working';
    els.inLang.textContent = 'Heard ' + langName(lang);
    const groups = plan(lang);
    if (groups.size === 0) {
      setStatus('Both earbuds are set to ' + langName(lang) + ', so nothing to translate.');
      return resume(true);
    }
    setStatus('Translating…');
    try {
      const jobs = [...groups].map(async ([to, ears]) => {
        const out = await translate(text, lang, to);
        const audio = await speak(out, to, ears[0]);
        return { to, ears, out, audio };
      });
      const results = await Promise.all(jobs);
      if (!running) return;
      els.caption.textContent = results.map((r) => r.out).join('\n');
      setActive(results.length === 1 && results[0].ears.length === 1 ? results[0].ears[0] : -2);
      setStatus('Speaking ' + results.map((r) => langName(r.to)).join(' and ') + '…');
      await Promise.all(results.map((r) => playInEar(r.audio, r.ears.length === 2 ? null : r.ears[0])));
      if (!running) return;
      setActive(-1);
      await tone(880, 150, null);               // "your turn" beep in both ears
      await new Promise((res) => setTimeout(res, ECHO_GUARD_MS));
    } catch (e) { setActive(-1); return fail(e); }
    resume();
  }

  function resume(keepStatus) {
    if (!running) return;
    resetCapture(); pending = null;
    state = 'listening';
    if (!keepStatus) setStatus('Listening…');
  }

  function fail(e) {
    setStatus(e && e.message ? e.message : String(e), true);
    if (!running) return;
    resetCapture(); pending = null;
    state = 'listening';
    setTimeout(() => { if (running && state === 'listening') setStatus('Listening…'); }, 4000);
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
    resetCapture(); state = 'listening';
    els.go.classList.add('on'); els.micIcon.classList.add('hidden'); els.stopIcon.classList.remove('hidden');
    setStatus('Listening…');
  }

  function stop() {
    running = false; state = 'idle'; pending = null; clearTimeout(moreTimer);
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
