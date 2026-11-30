/* ZSL Translator: speech to words, for "Listen" and "Learn from TV".
 *
 * In the Android app the phone's on-device recogniser does the work
 * (AndroidSpeech in SpeechBridge.java), so the sound stays on the phone.
 * In a desktop browser it falls back to the browser's recogniser, for testing.
 *
 * WordClock gives each heard word the time it was first heard. Recognisers
 * revise the last few words while you speak, so a word only counts once a
 * later word follows it, or the sentence is finished. */
(function (root) {
  "use strict";

  function tokens(text) {
    return String(text || "").toUpperCase().replace(/[’']/g, "").split(/[^A-Z0-9]+/).filter(Boolean);
  }

  function WordClock() { this.reset(); }
  WordClock.prototype.reset = function () { this.prev = []; this.times = []; this.sent = 0; };
  /* text: everything heard in the current sentence so far. Returns newly settled words [{w, t}]. */
  WordClock.prototype.update = function (text, now, final) {
    var words = tokens(text), times = [], k = 0, i;
    while (k < words.length && k < this.prev.length && words[k] === this.prev[k]) k++;
    for (i = 0; i < words.length; i++) {
      // a word that only changed spelling (a revision) keeps the time of the word it replaced
      times.push(i < this.times.length ? this.times[i] : now);
    }
    this.prev = words; this.times = times;
    var settled = final ? words.length : words.length - 1, out = [];
    for (i = this.sent; i < settled; i++) out.push({ w: words[i], t: times[i] });
    if (settled > this.sent) this.sent = settled;
    if (final) this.reset();
    return out;
  };

  /* handlers: onText(sentence, final), onWords([{w,t}]), onState("listening"|"stopped"|"error", detail) */
  function Listener(handlers, clock) {
    this.h = handlers || {};
    this.clock = clock || function () { return performance.now() / 1000; };
    this.words = new WordClock();
    this.on = false;
    this.web = null;
    var self = this;
    root.__zslSpeech = function (m) { self.message(m); };
  }
  Listener.prototype.status = function () {
    if (root.AndroidSpeech && root.AndroidSpeech.status) return root.AndroidSpeech.status();
    return (root.SpeechRecognition || root.webkitSpeechRecognition) ? "web" : "none";
  };
  Listener.prototype.message = function (m) {
    var h = this.h, now = this.clock();
    if (m.type === "partial" || m.type === "final") {
      var fin = m.type === "final";
      var got = this.words.update(m.text, now, fin);
      if (got.length && h.onWords) h.onWords(got);
      if (h.onText) h.onText(m.text, fin);
    } else if (m.type === "state") {
      if (m.text === "stopped") { this.on = false; this.words.reset(); }
      if (h.onState) h.onState(m.text, m.msg);
    } else if (m.type === "error") {
      if (m.msg === "retrying") return;
      this.on = false;
      if (h.onState) h.onState("error", m.msg || String(m.code));
    }
  };
  /* kind: "device" (sound stays on the phone) or "standard" (may use the internet) */
  Listener.prototype.start = function (kind) {
    this.on = true;
    this.words.reset();
    if (root.AndroidSpeech) { root.AndroidSpeech.start(kind || "device"); return; }
    var SR = root.SpeechRecognition || root.webkitSpeechRecognition, self = this;
    if (!SR) { this.message({ type: "error", msg: "none" }); return; }
    var r = new SR();
    r.continuous = true; r.interimResults = true; r.lang = "en-GB";
    r.onresult = function (e) {
      for (var i = e.resultIndex; i < e.results.length; i++) {
        self.message({ type: e.results[i].isFinal ? "final" : "partial", text: e.results[i][0].transcript });
      }
    };
    r.onend = function () { if (self.on && self.web === r) { try { r.start(); } catch (x) {} } };
    r.onerror = function (e) { if (e.error === "not-allowed") self.message({ type: "error", msg: "no-permission" }); };
    this.web = r;
    r.start();
    this.message({ type: "state", text: "listening", msg: "web" });
  };
  Listener.prototype.stop = function () {
    this.on = false;
    if (root.AndroidSpeech) { root.AndroidSpeech.stop(); return; }
    if (this.web) { var r = this.web; this.web = null; try { r.stop(); } catch (x) {} this.message({ type: "state", text: "stopped" }); }
  };

  var api = { WordClock: WordClock, Listener: Listener, tokens: tokens };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZSLSpeech = api;
})(this);
