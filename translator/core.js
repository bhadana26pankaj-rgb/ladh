// Pure helpers for the Sarvam earbud translator (no browser APIs), so they can be tested in Node.
(function (root) {
  'use strict';

  // Words that mean an English sentence is clearly not finished yet.
  const EN_OPENERS = new Set([
    'and', 'but', 'or', 'so', 'because', 'the', 'a', 'an', 'to', 'of', 'in', 'on', 'at',
    'for', 'with', 'from', 'my', 'your', 'our', 'their', 'his', 'her', 'is', 'are', 'was',
    'were', 'am', 'i', 'we', 'you', 'they', 'he', 'she', 'it', 'that', 'which', 'who', 'if',
    'when', 'then', 'um', 'uh', 'like', 'very', 'really', 'will', 'would', 'can', 'could',
    'should', 'have', 'has', 'had', 'do', 'does', 'did', 'not', 'this', 'these', 'those',
  ]);

  function words(text) {
    return String(text || '').trim().split(/\s+/).filter(Boolean);
  }

  // The speech-to-text call always returns English (Sarvam's translate mode),
  // so one English check covers both Hindi and English speakers.
  function isComplete(text) {
    const w = words(text);
    if (w.length === 0) return false;
    if (/[.?!]["')\]]?$/.test(w[w.length - 1]) && w.length >= 2) return true;
    const last = w[w.length - 1].toLowerCase().replace(/[^a-z']/g, '');
    if (EN_OPENERS.has(last)) return false;
    return w.length >= 3;
  }

  // Hindi is verb-final: these words usually close a sentence.
  const HI_ENDERS = new Set(['है', 'हैं', 'हूँ', 'हूं', 'हो', 'था', 'थी', 'थे', 'थीं', 'गया', 'गई', 'गए', 'गयी', 'किया', 'दिया', 'लिया',
    'हुआ', 'हुई', 'हुए', 'चाहिए', 'रहा', 'रही', 'रहे', 'सकता', 'सकती', 'सकते', 'नहीं', 'हाँ', 'हां', 'जी', 'ठीक', 'धन्यवाद', 'शुक्रिया',
    'करो', 'करें', 'करिए', 'बताओ', 'बताइए']);
  const HI_OPENERS = new Set(['और', 'लेकिन', 'पर', 'कि', 'तो', 'का', 'की', 'के', 'को', 'में', 'से', 'ने', 'या', 'क्योंकि', 'जो', 'अगर', 'जब',
    'मैं', 'हम', 'मेरा', 'मेरी', 'मेरे', 'यह', 'वह', 'एक']);

  // Sentence check for the language that was spoken (transcript in its own script).
  function isCompleteIn(text, lang) {
    const base = String(lang || '').slice(0, 2).toLowerCase();
    if (base === 'en' || !base) return isComplete(text);
    const w = words(text);
    if (w.length === 0) return false;
    if (/[.?!।॥]["')\]]?$/.test(w[w.length - 1]) && w.length >= 2) return true;
    const last = w[w.length - 1].replace(/[,;:।.?!]+$/, '');
    if (base === 'hi') {
      if (HI_OPENERS.has(last)) return false;
      if (HI_ENDERS.has(last)) return true;
      if (/(गा|गी|गे)$/.test(last)) return true;
      return w.length >= 4;
    }
    return w.length >= 3;
  }

  function langBase(code) { return String(code || '').slice(0, 2).toLowerCase(); }

  // Average-based downsampler, e.g. 48000 Hz -> 16000 Hz.
  function downsample(input, fromRate, toRate) {
    if (fromRate === toRate) return Float32Array.from(input);
    const ratio = fromRate / toRate;
    const outLen = Math.floor(input.length / ratio);
    const out = new Float32Array(outLen);
    let pos = 0;
    for (let i = 0; i < outLen; i++) {
      const end = Math.min(input.length, Math.round((i + 1) * ratio));
      let sum = 0, n = 0;
      for (; pos < end; pos++) { sum += input[pos]; n++; }
      out[i] = n ? sum / n : 0;
    }
    return out;
  }

  // 16-bit mono PCM WAV file as an ArrayBuffer.
  function encodeWav(samples, rate) {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buf;
  }

  function rms(frame) {
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
    return Math.sqrt(s / (frame.length || 1));
  }

  // Energy-based voice detector working on 20 ms frames.
  // Emits 'start' when speech begins and 'pause' after `pauseMs` of quiet.
  // The noise floor adapts while nobody is speaking.
  class Vad {
    constructor(opts = {}) {
      this.frameMs = opts.frameMs || 20;
      this.pauseMs = opts.pauseMs || 700;
      this.minSpeechMs = opts.minSpeechMs || 250;
      this.floor = opts.floor || 0.004;
      this.factor = opts.factor || 3.0;
      this.minLevel = opts.minLevel || 0.008;
      this.reset();
    }
    reset() { this.inSpeech = false; this.voicedMs = 0; this.quietMs = 0; this.onsetMs = 0; }
    threshold() { return Math.max(this.minLevel, this.floor * this.factor); }
    // Returns one of: null, 'start', 'pause'
    push(level) {
      const loud = level > this.threshold();
      if (!this.inSpeech) {
        if (loud) {
          this.onsetMs += this.frameMs;
          if (this.onsetMs >= 60) { this.inSpeech = true; this.voicedMs = this.onsetMs; this.quietMs = 0; this.onsetMs = 0; return 'start'; }
        } else {
          this.onsetMs = 0;
          this.floor = this.floor * 0.97 + level * 0.03;
        }
        return null;
      }
      if (loud) { this.voicedMs += this.frameMs; this.quietMs = 0; return null; }
      this.quietMs += this.frameMs;
      if (this.quietMs >= this.pauseMs) {
        const enough = this.voicedMs >= this.minSpeechMs;
        this.reset();
        return enough ? 'pause' : 'noise';
      }
      return null;
    }
  }

  function isHindiCode(code) { return /^hi/i.test(code || ''); }
  function hasDevanagari(text) { return /[\u0900-\u097F]/.test(text || ''); }

  const api = { EN_OPENERS, words, isComplete, isCompleteIn, langBase, downsample, encodeWav, rms, Vad, isHindiCode, hasDevanagari };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
