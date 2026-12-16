// Motor de BPM instantáneo (beta): cambia la velocidad sin cambiar el tono (WSOLA).
// Recibe audio ya decodificado desde la app y lo estira/comprime al vuelo.
// Un cambio de velocidad se nota en ~25 ms (el siguiente salto de ventana).
class FitmixStretch extends AudioWorkletProcessor {
  constructor() {
    super();
    this.N = 2048; this.H = 1024; this.D = 512;        // ventana, salto de salida, tolerancia de búsqueda
    this.C = 1 << 22; this.M = this.C - 1;             // búfer circular (~87 s a 48 kHz)
    this.L = new Float32Array(this.C); this.R = new Float32Array(this.C);
    this.win = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.N);
    this.aL = new Float32Array(this.N); this.aR = new Float32Array(this.N); // suma traslapada
    this.qL = new Float32Array(this.H); this.qR = new Float32Array(this.H); this.qi = this.H;
    this.rate = 1; this.blocks = 0;
    this.reset(0);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.t === "push") { this.write(d.l, d.r); }
      else if (d.t === "rate") { this.rate = Math.max(0.25, Math.min(4, d.v)); }
      else if (d.t === "reset") { this.reset(d.pos); }
      else if (d.t === "eof") { this.eof = true; }
    };
  }
  reset(pos) {
    this.w = pos; this.nom = pos; this.prev = pos; this.started = false; this.eof = false; this.ended = false;
    this.aL.fill(0); this.aR.fill(0); this.qi = this.H; this.starved = false;
  }
  write(l, r) {
    const M = this.M; let w = this.w;
    for (let i = 0; i < l.length; i++) { this.L[(w + i) & M] = l[i]; this.R[(w + i) & M] = r[i]; }
    this.w = w + l.length;
  }
  // Busca el desplazamiento que mejor continúa la forma de onda anterior (en mono, primero grueso y luego fino).
  best(nom, tpl) {
    const L = this.L, R = this.R, M = this.M, D = this.D, len = this.N >> 1;
    let bo = 0, bv = -Infinity;
    for (let o = -D; o <= D; o += 4) {
      let c = 0, e = 1e-9;
      for (let i = 0; i < len; i += 4) {
        const a = L[(nom + o + i) & M] + R[(nom + o + i) & M], b = L[(tpl + i) & M] + R[(tpl + i) & M];
        c += a * b; e += a * a;
      }
      const v = c / Math.sqrt(e);
      if (v > bv) { bv = v; bo = o; }
    }
    const c0 = bo; bv = -Infinity;
    for (let o = Math.max(-D, c0 - 3); o <= Math.min(D, c0 + 3); o++) {
      let c = 0, e = 1e-9;
      for (let i = 0; i < len; i += 2) {
        const a = L[(nom + o + i) & M] + R[(nom + o + i) & M], b = L[(tpl + i) & M] + R[(tpl + i) & M];
        c += a * b; e += a * a;
      }
      const v = c / Math.sqrt(e);
      if (v > bv) { bv = v; bo = o; }
    }
    return bo;
  }
  hop() {
    const N = this.N, H = this.H, D = this.D, M = this.M;
    let pos;
    if (!this.started) {
      if (this.w - this.nom < N && !this.eof) return false;
      pos = Math.round(this.nom); this.started = true;
    } else {
      const nom = this.nom + H * this.rate, tpl = this.prev + H;
      const need = Math.max(Math.round(nom) + D, tpl) + N;
      if (need > this.w) {
        if (!this.eof) return false;
        if (Math.round(nom) >= this.w) return false;
      }
      this.nom = nom;
      const n = Math.round(nom);
      pos = need > this.w ? n : n + this.best(n, tpl);
    }
    this.prev = pos;
    const aL = this.aL, aR = this.aR, win = this.win, L = this.L, R = this.R, w = this.w;
    for (let i = 0; i < N; i++) {
      const k = pos + i; if (k >= w) break;
      aL[i] += L[k & M] * win[i]; aR[i] += R[k & M] * win[i];
    }
    this.qL.set(aL.subarray(0, H)); this.qR.set(aR.subarray(0, H));
    aL.copyWithin(0, H); aR.copyWithin(0, H); aL.fill(0, N - H); aR.fill(0, N - H);
    this.qi = 0;
    return true;
  }
  process(_, outputs) {
    const oL = outputs[0][0], oR = outputs[0][1] || outputs[0][0], n = oL.length;
    for (let i = 0; i < n; i++) {
      if (this.qi >= this.H) {
        if (!this.hop()) {
          oL.fill(0, i); oR.fill(0, i);
          if (this.eof && !this.ended && this.started) { this.ended = true; this.port.postMessage({ t: "ended" }); }
          else if (!this.eof && this.started && !this.starved) { this.starved = true; this.port.postMessage({ t: "starve" }); }
          break;
        }
        this.starved = false;
      }
      oL[i] = this.qL[this.qi]; oR[i] = this.qR[this.qi]; this.qi++;
    }
    if (++this.blocks % 24 === 0) this.port.postMessage({ t: "pos", p: this.nom, w: this.w });
    return true;
  }
}
registerProcessor("fitmix-stretch", FitmixStretch);
