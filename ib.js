// Motor de BPM instantáneo (beta). Imita lo básico de un <audio> (src, play, pause, currentTime,
// duration, playbackRate y eventos) para que el reproductor lo use igual.
// Descarga la mezcla MP3 por partes (Range), la decodifica en bloques de ~8 s y la manda al
// procesador ib-worklet.js, que cambia la velocidad sin cambiar el tono.
(function () {
  const BITRATES = {
    1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],   // MPEG1 capa III
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],       // MPEG2/2.5 capa III
  };
  const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  function hdr(b, i) {
    if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
    if (ver === 1 || layer !== 1) return null;
    const bi = b[i + 2] >> 4, si = (b[i + 2] >> 2) & 3, pad = (b[i + 2] >> 1) & 1;
    if (bi === 0 || bi === 15 || si === 3) return null;
    const br = BITRATES[ver === 3 ? 1 : 2][bi] * 1000, sr = RATES[ver][si];
    const len = Math.floor((ver === 3 ? 144 : 72) * br / sr) + pad;
    const mono = (b[i + 3] >> 6) === 3;
    return { ver, br, sr, len, spf: ver === 3 ? 1152 : 576, mono };
  }
  // Primer cuadro válido a partir de i (confirmado por el siguiente encabezado).
  function sync(b, i) {
    for (; i + 4 <= b.length; i++) {
      const h = hdr(b, i);
      if (h && (i + h.len + 4 > b.length || hdr(b, i + h.len))) return i;
    }
    return -1;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const CHUNK = 256 * 1024, AHEAD = 40, BATCH_S = 8, PRE = 6, REF = 2048;

  class IBPlayer extends EventTarget {
    constructor() {
      super();
      this.ctx = null; this.node = null; this.ready = null;
      this.paused = true; this.duration = NaN; this._rate = 1; this._src = ""; this.size = 0;
      this.gen = 0; this.reader = null; this.p = 0; this.w = 0; this.meta = null; this.preservesPitch = true; this.defaultPlaybackRate = 1;
    }
    _ctx() {
      if (this.ctx) return;
      const C = window.AudioContext || window.webkitAudioContext;
      this.ctx = new C({ latencyHint: "balanced" });
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (e) {}
      this.ready = this.ctx.audioWorklet.addModule("/ib-worklet.js").then(() => {
        this.node = new AudioWorkletNode(this.ctx, "fitmix-stretch", { numberOfInputs: 0, outputChannelCount: [2] });
        this.node.connect(this.ctx.destination);
        this.node.port.onmessage = (e) => {
          const d = e.data;
          if (d.t === "pos") { this.p = d.p; }
          else if (d.t === "ended") { this.paused = true; this.ctx.suspend(); this.dispatchEvent(new Event("ended")); }
        };
        this.node.port.postMessage({ t: "rate", v: this._rate });
      });
    }
    _post(m, tr) { this.ready.then(() => this.node.port.postMessage(m, tr || [])); }
    get src() { return this._src; }
    set src(u) { this._ctx(); this._src = u; this.meta = null; this.delta = undefined; this.duration = NaN; this._start(0); }
    removeAttribute() { this.gen++; this._src = ""; this.pause(); }
    load() {}
    get playbackRate() { return this._rate; }
    set playbackRate(v) { this._rate = v; if (this.ready) this._post({ t: "rate", v }); }
    get currentTime() { return this.ctx ? Math.max(0, this.p / this.ctx.sampleRate) : 0; }
    set currentTime(t) { if (this._src) this._start(Math.max(0, t || 0)); }
    play() {
      this._ctx(); this.paused = false;
      const r = this.ctx.resume();
      this.dispatchEvent(new Event("play"));
      return Promise.resolve(r).then(() => this.ready);
    }
    pause() {
      if (this.paused) return;
      this.paused = true; if (this.ctx) this.ctx.suspend();
      this.dispatchEvent(new Event("pause"));
    }
    async _range(a, b) {
      // Mezcla descargada en el teléfono: se lee de la app, sin internet.
      if (this.reader) return this.reader(a, b);
      const r = await fetch(this._src, { headers: { Range: `bytes=${a}-${b}` } });
      if (r.status !== 206) throw new Error("Sin acceso por partes (" + r.status + ")");
      return new Uint8Array(await r.arrayBuffer());
    }
    async _meta(g) {
      const b = await this._range(0, 128 * 1024 - 1);
      let off = 0;
      if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) off = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
      if (off >= b.length) throw new Error("Etiqueta ID3 muy grande");
      off = sync(b, off); if (off < 0) throw new Error("No es un MP3 compatible");
      const h = hdr(b, off);
      const side = h.ver === 3 ? (h.mono ? 17 : 32) : (h.mono ? 9 : 17);
      const x = off + 4 + side, tag = String.fromCharCode(b[x], b[x + 1], b[x + 2], b[x + 3]);
      let frames = 0, toc = null, data = off;
      if (tag === "Xing" || tag === "Info") {
        const fl = (b[x + 4] << 24) | (b[x + 5] << 16) | (b[x + 6] << 8) | b[x + 7];
        let k = x + 8;
        if (fl & 1) { frames = ((b[k] << 24) | (b[k + 1] << 16) | (b[k + 2] << 8) | b[k + 3]) >>> 0; k += 4; }
        if (fl & 2) k += 4;
        if (fl & 4) toc = Array.from(b.subarray(k, k + 100));
        data = off + h.len;
      }
      const size = this.size || 0;
      const dur = frames ? frames * h.spf / h.sr : size ? (size - data) * 8 / h.br : NaN;
      if (g !== this.gen) return null;
      this.meta = { ...h, data, toc, dur, size };
      this.duration = dur;
      this.dispatchEvent(new Event("loadedmetadata"));
      return this.meta;
    }
    _byteAt(t) {
      const m = this.meta, span = (m.size || 0) - m.data;
      if (!m.dur || !span) return m.data;
      const f = Math.min(0.999, t / m.dur);
      if (m.toc) {
        const i = Math.min(99, Math.floor(f * 100)), a = m.toc[i], b = i < 99 ? m.toc[i + 1] : 256;
        return m.data + Math.floor((a + (b - a) * (f * 100 - i)) / 256 * span);
      }
      return m.data + Math.floor(f * span);
    }
    async _start(t) {
      const g = ++this.gen;
      try {
        await this.ready;
        const m = this.meta || await this._meta(g);
        if (!m || g !== this.gen) return;
        const sr = this.ctx.sampleRate;
        this.p = this.w = Math.round(t * sr);
        this.node.port.postMessage({ t: "reset", pos: this.w });
        await this._loop(g, this._byteAt(t), m, sr);
      } catch (e) {
        if (g !== this.gen) return;
        console.warn("ib:", e);
        this.lastError = e.message;
        this.dispatchEvent(new Event("error"));
      }
    }
    async _loop(g, off, m, sr) {
      const size = m.size || Infinity, spfOut = m.spf * sr / m.sr, batchN = Math.round(BATCH_S * m.sr / m.spf);
      let pend = new Uint8Array(0), synced = false, frames = [], pre = [], tail = null;
      while (g === this.gen) {
        const eof = off >= size;
        if (!eof) {
          while (g === this.gen && (this.w - this.p) / sr > AHEAD) await sleep(300);
          if (g !== this.gen) return;
          const end = Math.min(size - 1, off + CHUNK - 1);
          const buf = await this._range(off, end);
          off += buf.length;
          const nb = new Uint8Array(pend.length + buf.length); nb.set(pend); nb.set(buf, pend.length);
          let i = 0;
          if (!synced) { i = sync(nb, 0); if (i < 0) { pend = nb.slice(-3); continue; } synced = true; }
          for (;;) {
            const h = hdr(nb, i);
            if (!h) { const j = sync(nb, i + 1); if (j < 0) break; i = j; continue; }
            if (i + h.len > nb.length) break;
            frames.push(nb.subarray(i, i + h.len)); i += h.len;
          }
          pend = nb.slice(i);
        }
        const last = off >= size;
        if (frames.length >= batchN || (last && frames.length)) {
          const all = pre.concat(frames);
          const total = all.reduce((s, f) => s + f.length, 0), bytes = new Uint8Array(total);
          let k = 0; for (const f of all) { bytes.set(f, k); k += f.length; }
          const ab = await this.ctx.decodeAudioData(bytes.buffer);
          if (g !== this.gen) return;
          const L = ab.getChannelData(0), R = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
          let s0 = 0;
          // si el decodificador se salta cuadros iniciales (depósito de bits), el bloque sale más corto
          if (pre.length && tail) s0 = this._align(L, R, tail, Math.round(pre.length * spfOut) - Math.max(0, Math.round(all.length * spfOut) - L.length));
          const l = L.slice(s0), r = R.slice(s0);
          if (l.length) {
            tail = new Float32Array(REF);
            for (let i = 0; i < REF; i++) { const j = l.length - REF + i; tail[i] = j >= 0 ? l[j] + r[j] : 0; }
            const n = l.length;
            this.node.port.postMessage({ t: "push", l, r }, [l.buffer, r.buffer]);
            this.w += n;
          }
          pre = frames.slice(-PRE); frames = [];
        }
        if (last && !frames.length) { this.node.port.postMessage({ t: "eof" }); return; }
      }
    }
    // Ubica dónde empieza el audio nuevo: busca en el bloque recién decodificado el final del anterior.
    // El desfase del decodificador es constante, así que se aprende en la primera unión con buena señal
    // y después sólo se afina alrededor de él (evita confundirse con música muy repetitiva).
    _align(L, R, tail, expected) {
      let e = 0; for (let i = 0; i < REF; i++) e += tail[i] * tail[i];
      const base = expected - REF;
      if (e < 1e-3) return Math.min(L.length, expected + (this.delta || 0));
      const wide = this.delta === undefined, span = wide ? 2600 : 24, center = base + (this.delta || 0);
      const lo = Math.max(0, center - span), hi = Math.min(L.length - REF, center + span);
      const score = (o, step) => { let c = 0, en = 1e-9;
        for (let i = 0; i < REF; i += step) { const a = L[o + i] + R[o + i]; c += a * tail[i]; en += a * a; }
        return c / Math.sqrt(en * e / (REF / step)); };
      const sc = [];
      for (let o = lo; o <= hi; o += wide ? 2 : 1) sc.push([o, score(o, wide ? 4 : 2)]);
      if (!sc.length) return Math.min(L.length, expected + (this.delta || 0));
      const top = Math.max(...sc.map((x) => x[1]));
      // entre los picos casi iguales, el más cercano a lo esperado
      let bo = sc.filter((x) => x[1] >= top * 0.97).sort((a, b) => Math.abs(a[0] - center) - Math.abs(b[0] - center))[0][0];
      let bv = -Infinity; const c0 = bo;
      for (let o = Math.max(lo, c0 - 2); o <= Math.min(hi, c0 + 2); o++) { const v = score(o, 1); if (v > bv) { bv = v; bo = o; } }
      if (wide && bv > 0.9) this.delta = bo - base;
      return Math.min(L.length, bo + REF);
    }
  }
  window.IBPlayer = IBPlayer;
})();
