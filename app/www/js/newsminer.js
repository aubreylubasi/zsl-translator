/* ZSL Translator: "Learn from TV". Finds the sign an interpreter uses for a
 * spoken word, from hand numbers and the words the phone heard.
 *
 * The sound only gives hints: the interpreter signs 1 to 3 seconds after the
 * word is said, in ZSL word order, and many words have no sign. So for a word
 * that was said several times, look at the few seconds after each time and
 * find the movement that keeps coming back:
 *
 *   1. Every 0.2 s after each "president", describe the last 1.2 s of signing
 *      (the same motion window the Words model uses).
 *   2. For each of those moments, measure how close the other "president"
 *      clips come to it, and how close random clips from the same broadcast
 *      come to it. A real sign is close in the first and not in the second;
 *      a resting hand or an everyday movement is close in both.
 *   3. The best moment is the sign. Each clip where it shows up again counts
 *      as a match, and those matches become takes for "Teach a sign" after a
 *      person says yes.
 *
 * Nothing here sees video: only the hand numbers from zsl.js frameFeatures. */
(function (root) {
  "use strict";
  var Z = root.ZSL || (typeof require !== "undefined" ? require("./zsl.js") : null);

  // words that never have a sign of their own, or are too common to tell apart
  var STOP = ("A AN THE AND OR BUT IF OF TO IN ON AT BY FOR FROM WITH AS IS ARE WAS WERE BE BEEN BEING AM " +
    "IT ITS THIS THAT THESE THOSE THERE THEIR THEY THEM HE HIM HIS SHE HER WE US OUR YOU YOUR I ME MY " +
    "WILL WOULD SHALL SHOULD CAN COULD MAY MIGHT MUST DO DOES DID DONE HAVE HAS HAD NOT NO SO THAN THEN " +
    "ALSO JUST ONLY VERY ABOUT INTO OVER UNDER UP DOWN OUT OFF WHO WHOM WHICH WHAT WHEN WHERE WHY HOW " +
    "ALL ANY SOME MORE MOST SUCH OTHER SAID SAYS SAY ONE UM UH OH OK OKAY YES YEAH LIKE").split(" ");
  var STOPSET = {};
  STOP.forEach(function (w) { STOPSET[w] = 1; });

  var DEFAULTS = {
    lagMin: -0.5,       // seconds after the word is heard where the sign may END
    lagMax: 4.0,
    stepS: 0.2,         // look every 0.2 s
    merge: 2.5,         // the same word twice within 2.5 s counts once
    minCount: 3,        // a word must be heard at least this often
    maxUses: 16,        // at most this many times per word (keeps it fast on a phone)
    background: 14,     // random clips to compare against
    awayFromWord: 6,    // random clips must be this far from the word
    hitFactor: 0.7,     // a clip matches when it is this much closer than random clips are
    maxRatio: 0.8,      // report a word when its sign is at least this much closer than random
    clipBefore: 1.4, clipAfter: 0.3
  };

  function Miner(frames, words, model, opts) {
    var o = {}, k;
    for (k in DEFAULTS) o[k] = DEFAULTS[k];
    for (k in (opts || {})) o[k] = opts[k];
    this.o = o;
    this.frames = frames.slice().sort(function (a, b) { return a.t - b.t; });
    this.times = this.frames.map(function (f) { return f.t; });
    this.words = words;
    var win = model.window || { frames: 6, seconds: 1.2 };
    this.k = win.frames; this.W = win.seconds;
    var D = Z.FEATURE_DIM, n = D * this.k;
    // standardise with the model's own numbers so every feature counts fairly
    this.mean = new Float32Array(n); this.scale = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var j = model.mean.length === n ? i : i % model.mean.length;
      this.mean[i] = model.mean[j]; this.scale[i] = model.scale[j] || 1;
    }
    this.cache = {};
    this.rand = o.rand || mulberry(12345);
  }

  function mulberry(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* index of the last frame at or before t, or -1 */
  Miner.prototype.at = function (t) {
    var lo = 0, hi = this.times.length - 1, ans = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (this.times[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };

  /* The motion window ending at time t, standardised, or null if the hands
   * weren't seen well enough then. */
  Miner.prototype.describe = function (t) {
    var key = Math.round(t * 10);
    if (key in this.cache) return this.cache[key];
    t = key / 10;
    var end = this.at(t), out = null;
    if (end >= 0 && t - this.times[end] <= 0.25) {
      var start = this.at(t - this.W), count = end - Math.max(start, -1);
      if (count >= 4 && this.times[Math.max(start + 1, 0)] <= t - this.W * 0.5) {
        var D = Z.FEATURE_DIM, k = this.k, v = new Float32Array(D * k), j = Math.max(start, 0);
        for (var i = 0; i < k; i++) {
          var ts = t - this.W * (k - 1 - i) / (k - 1);
          while (j + 1 <= end && this.times[j + 1] <= ts + 1e-9) j++;
          var x = this.frames[j].x, o = i * D;
          for (var d = 0; d < D; d++) v[o + d] = (x[d] - this.mean[o + d]) / this.scale[o + d];
        }
        out = v;
      }
    }
    this.cache[key] = out;
    return out;
  };

  function dist(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s / a.length);
  }
  function median(xs) {
    if (!xs.length) return Infinity;
    var s = xs.slice().sort(function (a, b) { return a - b; }), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /* All moments to look at after a word heard at time t: [{t, v}] */
  Miner.prototype.clip = function (t) {
    var out = [];
    for (var lag = this.o.lagMin; lag <= this.o.lagMax + 1e-9; lag += this.o.stepS) {
      var v = this.describe(t + lag);
      if (v) out.push({ t: t + lag, v: v });
    }
    return out;
  };

  function nearest(a, clip) {
    var best = Infinity, bt = null;
    for (var i = 0; i < clip.length; i++) { var d = dist(a, clip[i].v); if (d < best) { best = d; bt = clip[i].t; } }
    return { d: best, t: bt };
  }

  /* Words heard often enough to try, most often first: [{word, times}] */
  Miner.prototype.wordList = function () {
    var by = {}, o = this.o;
    this.words.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (h) {
      var w = String(h.w).toUpperCase();
      if (w.length < 2 || STOPSET[w] || !/^[A-Z]+$/.test(w)) return;
      var list = by[w] || (by[w] = []);
      if (!list.length || h.t - list[list.length - 1] > o.merge) list.push(h.t);
    });
    return Object.keys(by).filter(function (w) { return by[w].length >= o.minCount; })
      .map(function (w) { return { word: w, times: by[w] }; })
      .sort(function (a, b) { return b.times.length - a.times.length || (a.word < b.word ? -1 : 1); });
  };

  Miner.prototype.backgroundTimes = function (avoid) {
    var t0 = this.times[0], t1 = this.times[this.times.length - 1], out = [], tries = 0, o = this.o;
    while (out.length < o.background && tries++ < o.background * 40) {
      var t = t0 + this.rand() * (t1 - t0);
      var ok = avoid.every(function (a) { return Math.abs(a - t) > o.awayFromWord; });
      if (ok) out.push(t);
    }
    return out;
  };

  /* Look for the sign for one word. Returns a candidate or null. */
  Miner.prototype.mine = function (word, heardTimes) {
    var o = this.o, self = this;
    var uses = heardTimes;
    if (uses.length > o.maxUses) {
      var pick = [];
      for (var u = 0; u < o.maxUses; u++) pick.push(uses[Math.round(u * (uses.length - 1) / (o.maxUses - 1))]);
      uses = pick;
    }
    var clips = uses.map(function (t) { return { heard: t, c: self.clip(t) }; })
      .filter(function (c) { return c.c.length >= 5; });
    if (clips.length < o.minCount) return null;
    var bg = this.backgroundTimes(heardTimes).map(function (t) { return self.clip(t); })
      .filter(function (c) { return c.length >= 5; });
    if (bg.length < 4) return null;

    var best = null;
    for (var i = 0; i < clips.length; i++) {
      for (var a = 0; a < clips[i].c.length; a++) {
        var v = clips[i].c[a].v, same = [], other = [];
        for (var j = 0; j < clips.length; j++) if (j !== i) same.push(nearest(v, clips[j].c).d);
        var s = median(same);
        if (best && s >= best.s * 1.6) continue;           // can't win: skip the slow part
        for (var b = 0; b < bg.length; b++) other.push(nearest(v, bg[b]).d);
        var sb = median(other), ratio = s / Math.max(sb, 1e-6);
        if (!best || ratio < best.ratio) best = { ratio: ratio, s: s, sb: sb, v: v, from: i, t: clips[i].c[a].t };
      }
    }
    if (!best) return null;

    var matches = [];
    clips.forEach(function (c, j) {
      var n = nearest(best.v, c.c);
      if (n.d < o.hitFactor * best.sb) matches.push({ heard: c.heard, t: n.t, lag: n.t - c.heard, d: n.d });
    });
    var rate = matches.length / clips.length;
    var grade = best.ratio < 0.72 && rate >= 0.6 ? "likely" : best.ratio < o.maxRatio && matches.length >= o.minCount ? "maybe" : null;
    return { word: word, heard: heardTimes.length, used: clips.length, ratio: best.ratio, matches: matches,
             rate: rate, grade: grade, lag: median(matches.map(function (m) { return m.lag; })) };
  };

  /* The frames around a match, timed from 0: a take for "Teach a sign". */
  Miner.prototype.take = function (t) {
    var a = this.at(t - this.o.clipBefore) + 1, b = this.at(t + this.o.clipAfter), t0 = t - this.o.clipBefore, out = [];
    for (var i = Math.max(a, 0); i <= b; i++) out.push({ t: Math.max(0, this.frames[i].t - t0), x: this.frames[i].x });
    return { frames: out, seconds: this.o.clipBefore + this.o.clipAfter };
  };

  /* Mine every word, a few at a time so the phone stays responsive.
   * onProgress(done, total, word); resolves with the candidates worth showing, best first. */
  Miner.prototype.run = function (onProgress, maxWords) {
    var self = this, list = this.wordList().slice(0, maxWords || 40), out = [], i = 0;
    return new Promise(function (resolve) {
      function next() {
        var until = Date.now() + 60;
        while (i < list.length && Date.now() < until) {
          var c = self.mine(list[i].word, list[i].times);
          if (c && c.grade) out.push(c);
          i++;
          if (onProgress) onProgress(i, list.length, list[i - 1].word);
        }
        if (i < list.length) setTimeout(next, 0);
        else resolve(out.sort(function (a, b) { return (a.grade === b.grade ? 0 : a.grade === "likely" ? -1 : 1) || a.ratio - b.ratio; }));
      }
      next();
    });
  };

  /* Draw one frame of hand numbers as a stick figure (no video is ever kept).
   * The features give each hand relative to the shoulders, so the figure can
   * be rebuilt: shoulders at y = 0, one shoulder-width = `unit` pixels. */
  var LINKS = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
  function drawFigure(ctx, x, cx, cy, unit, colours) {
    ctx.lineCap = "round";
    ctx.strokeStyle = colours.body; ctx.lineWidth = Math.max(2, unit / 30);
    ctx.beginPath(); ctx.arc(cx, cy - unit * 0.62, unit * 0.27, 0, 6.283); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - unit / 2, cy); ctx.lineTo(cx + unit / 2, cy); ctx.stroke();
    var H = 67;
    for (var s = 0; s < 2; s++) {
      var o = s * H;
      if (!x[o + 66]) continue;
      var wx = cx + x[o + 63] * unit, wy = cy + x[o + 64] * unit, palm = x[o + 65] * unit, pts = [];
      for (var i = 0; i < 21; i++) pts.push([wx + x[o + 3 * i] * palm, wy + x[o + 3 * i + 1] * palm]);
      ctx.strokeStyle = s === 0 ? colours.hand : colours.other; ctx.lineWidth = Math.max(1.5, unit / 45);
      LINKS.forEach(function (l) { ctx.beginPath(); ctx.moveTo(pts[l[0]][0], pts[l[0]][1]); ctx.lineTo(pts[l[1]][0], pts[l[1]][1]); ctx.stroke(); });
    }
  }

  var api = { Miner: Miner, drawFigure: drawFigure, STOP: STOP, DEFAULTS: DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZSLTV = api;
})(this);
