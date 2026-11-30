/* ZSL Translator: signs taught on the phone ("Teach").
 *
 * The person records a few short takes of a sign. The hand numbers (never
 * video) are kept on the phone, and a nearest-neighbour matcher sits next to
 * the trained network:
 *   - if the hand looks like one of your takes, your takes get a strong say,
 *   - if it looks like nothing you taught, the network decides alone,
 *   - signs the network doesn't know at all (a name sign, a new word) can be
 *     taught and typed straight away.
 * Takes can be exported as JSON and turned into training data with
 * import_phone.py, so the next trained model learns them for good.
 */
(function (root) {
  "use strict";
  var Z = root.ZSL || (typeof require !== "undefined" ? require("./zsl.js") : null);
  var NOT_A_SIGN = "_";
  var Q = 1000;            // features are stored as int16 thousandths
  var PER_TAKE = 10;       // matcher examples kept from each take
  var MAX_SHARE = 0.85;    // most weight your takes can ever get

  /* ---- compact storage: Float32Array <-> base64 int16 ---- */
  function b64(bytes) {
    if (typeof Buffer !== "undefined" && !root.btoa) return Buffer.from(bytes).toString("base64");
    var s = "";
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return root.btoa(s);
  }
  function unb64(str) {
    if (typeof Buffer !== "undefined" && !root.atob) return new Uint8Array(Buffer.from(str, "base64"));
    var s = root.atob(str), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function encode(vec) {
    var q = new Int16Array(vec.length);
    for (var i = 0; i < vec.length; i++) q[i] = Math.max(-32767, Math.min(32767, Math.round(vec[i] * Q)));
    return b64(new Uint8Array(q.buffer));
  }
  function decode(str) {
    var bytes = unb64(str), q = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1), out = new Float32Array(q.length);
    for (var i = 0; i < q.length; i++) out[i] = q[i] / Q;
    return out;
  }

  /* A take: {label, at (ms since 1970), seconds, frames: [{t, x: Float32Array}]} */
  function packTake(take) {
    return { label: take.label, at: take.at, seconds: take.seconds, moving: !!take.moving,
             frames: take.frames.map(function (f) { return [Math.round(f.t * 1000) / 1000, encode(f.x)]; }) };
  }
  function unpackTake(p) {
    return { label: p.label, at: p.at, seconds: p.seconds, moving: !!p.moving,
             frames: p.frames.map(function (f) { return { t: f[0], x: decode(f[1]) }; }) };
  }

  /* Pick the matcher examples from one take: what the model would see while the
   * sign is held (letters), or the motion window once enough of the sign has
   * happened (motion models). */
  function examplesFromTake(take, window) {
    var fr = take.frames, n = fr.length, out = [];
    if (!n) return out;
    var T = take.seconds || fr[n - 1].t, xs = [];
    if (window) {
      var w = new Z.Window(window.frames, window.seconds), start = Math.min(window.seconds * 0.6, T * 0.5);
      for (var i = 0; i < n; i++) {
        var v = w.update(fr[i].t, fr[i].x);
        if (fr[i].t >= start) xs.push(v);
      }
    } else {
      for (var j = 0; j < n; j++) if (fr[j].t >= T * 0.2 && fr[j].t <= T * 0.95) xs.push(fr[j].x);
    }
    if (xs.length <= PER_TAKE) return xs;
    for (var k = 0; k < PER_TAKE; k++) out.push(xs[Math.round(k * (xs.length - 1) / (PER_TAKE - 1))]);
    return out;
  }

  /* Personal signs for one model ("letters" or "words"). */
  function Personal(model, takes) {
    this.model = model;
    this.takes = takes || [];
    this.rebuild();
  }
  Personal.prototype.rebuild = function () {
    var m = this.model, labels = m.labels.slice(), moving = [];
    var ex = [];   // {z: standardised vector, c: class index, take: take index}
    var self = this;
    this.takes.forEach(function (tk, ti) {
      if (labels.indexOf(tk.label) < 0) labels.push(tk.label);
      if (tk.moving && moving.indexOf(tk.label) < 0) moving.push(tk.label);
      examplesFromTake(tk, m.window).forEach(function (x) {
        if (x.length !== m.mean.length) return;   // made for another model version
        ex.push({ z: self.standardise(x), c: labels.indexOf(tk.label), take: ti });
      });
    });
    this.labels = labels;
    this.moving = moving;
    this.examples = ex;
    this.ref = this.reference();
  };
  Personal.prototype.standardise = function (x) {
    var m = this.model, z = new Float32Array(x.length);
    for (var i = 0; i < x.length; i++) z[i] = (x[i] - m.mean[i]) / m.scale[i];
    return z;
  };
  function dist(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s / a.length);
  }
  /* How far apart two takes of the same sign usually are. Distances are judged
   * against this, so the matcher adapts to how steady the signer is. */
  Personal.prototype.reference = function () {
    var ex = this.examples, ds = [];
    for (var i = 0; i < ex.length; i++) {
      var best = Infinity;
      for (var j = 0; j < ex.length; j++) {
        if (ex[j].c !== ex[i].c || ex[j].take === ex[i].take) continue;
        var d = dist(ex[i].z, ex[j].z);
        if (d < best) best = d;
      }
      if (best < Infinity) ds.push(best);
    }
    if (!ds.length) return 0.6;
    ds.sort(function (a, b) { return a - b; });
    return Math.max(0.3, ds[Math.floor(ds.length / 2)]);
  };
  Personal.prototype.counts = function () {
    var c = {};
    this.takes.forEach(function (t) { c[t.label] = (c[t.label] || 0) + 1; });
    return c;
  };
  /* Probabilities over this.labels, mixing the network and your takes. */
  Personal.prototype.predict = function (x) {
    var p = this.model.predict(x), L = this.labels.length, out = new Float64Array(L), i;
    for (i = 0; i < p.length; i++) out[i] = p[i];
    if (!this.examples.length) return out;
    var z = this.standardise(x), best = new Float64Array(L).fill(Infinity), dmin = Infinity;
    for (i = 0; i < this.examples.length; i++) {
      var e = this.examples[i], d = dist(z, e.z);
      if (d < best[e.c]) best[e.c] = d;
      if (d < dmin) dmin = d;
    }
    var r = this.ref, q = new Float64Array(L), sum = 0;
    for (i = 0; i < L; i++) if (best[i] < Infinity) { q[i] = Math.exp(-Math.pow(best[i] / r, 2)); sum += q[i]; }
    var share = MAX_SHARE * Math.exp(-Math.pow(dmin / (2 * r), 2));
    this.lastShare = share;
    if (sum <= 0 || share < 1e-4) return out;
    for (i = 0; i < L; i++) out[i] = (1 - share) * out[i] + share * q[i] / sum;
    return out;
  };

  /* ---- saving on the phone (localStorage), one list per model ---- */
  function Store(storage, key) { this.s = storage; this.key = key || "zsl.teach.v1"; }
  Store.prototype.all = function () {
    try { var raw = this.s && this.s.getItem(this.key); return raw ? JSON.parse(raw) : {}; } catch (e) { return {}; }
  };
  Store.prototype.load = function (mode) { return (this.all()[mode] || []).map(unpackTake); };
  Store.prototype.save = function (mode, takes) {
    var all = this.all();
    all[mode] = takes.map(packTake);
    this.s.setItem(this.key, JSON.stringify(all));   // throws when the phone's storage is full
  };
  Store.prototype.bytes = function () { try { return (this.s.getItem(this.key) || "").length; } catch (e) { return 0; } };

  /* Everything taught, for import_phone.py. */
  function exportJSON(store, signer, featureDim) {
    return JSON.stringify({ app: "zsl-translator", kind: "teach-export", version: 1, signer: signer || "P01",
                            feature_dim: featureDim, quant: Q, exported: new Date().toISOString(), modes: store.all() });
  }

  var api = { Personal: Personal, Store: Store, encode: encode, decode: decode, packTake: packTake,
              unpackTake: unpackTake, examplesFromTake: examplesFromTake, exportJSON: exportJSON, NOT_A_SIGN: NOT_A_SIGN };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZSLTeach = api;
})(this);
