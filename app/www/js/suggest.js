/* ZSL Translator: word suggestions while fingerspelling.
 *
 * Spelling a long word letter by letter is slow, and one misread letter spoils
 * it. While a word is being spelt, this offers up to three words that fit:
 *   - common English words plus Zambian places, names and greetings (words.txt),
 *   - words you accepted before rise to the top,
 *   - double letters may be missing (the LL in HELLO needs the hand dropped in
 *     between, which people often skip),
 *   - one letter the model often mixes up (M/N, U/V/R, A/S/E/T...) is forgiven.
 */
(function (root) {
  "use strict";
  // handshapes that look alike in the alphabet model; swapping them costs half
  var LOOKALIKE = ["MN", "UV", "UR", "VR", "VK", "AS", "AE", "ST", "ET", "AT", "GH", "IJ", "DZ", "OC", "PQ", "BF", "XC"];
  var HALF = {};
  LOOKALIKE.forEach(function (p) { HALF[p] = HALF[p[1] + p[0]] = true; });

  function sub(a, b) { return a === b ? 0 : HALF[a + b] ? 0.5 : 1; }
  function collapse(w) { return w.replace(/(.)\1+/g, "$1"); }
  function prefixCost(typed, word) {
    if (word.length < typed.length) return Infinity;
    var c = 0;
    for (var i = 0; i < typed.length; i++) { c += sub(typed[i], word[i]); if (c > 1) return Infinity; }
    return c;
  }

  function Suggester(words, learned) {
    this.words = [];
    var seen = {};
    for (var i = 0; i < words.length; i++) {
      var w = String(words[i]).trim().toUpperCase();
      if (/^[A-Z]+$/.test(w) && !seen[w]) { seen[w] = 1; this.words.push(w); }
    }
    this.collapsed = this.words.map(collapse);
    this.learned = learned || {};   // word -> times accepted
  }

  /* The word being spelt: letters after the last space. */
  Suggester.currentWord = function (text) {
    var m = /([A-Z]+)$/.exec(text || "");
    return m ? m[1] : "";
  };

  Suggester.prototype.suggest = function (typed, n) {
    typed = String(typed || "").toUpperCase();
    n = n || 3;
    if (typed.length < 2) return [];
    var limit = typed.length >= 4 ? 1 : typed.length === 3 ? 0.5 : 0;
    var hits = [], self = this;
    function add(w, cost, rank) {
      var boost = self.learned[w] ? 2000 * Math.min(self.learned[w], 5) : 0;
      var score = cost * 10000 + rank - boost + (w === typed ? -50000 : 0);
      hits.push({ word: w, cost: cost, score: score });
    }
    for (var i = 0; i < this.words.length; i++) {
      var w = this.words[i];
      if (w.length < 2 && w !== typed) continue;
      var c = Math.min(prefixCost(typed, w), prefixCost(collapse(typed), this.collapsed[i]));
      if (c <= limit) add(w, c, i);
    }
    Object.keys(this.learned).forEach(function (w) {
      if (self.words.indexOf(w) < 0) {
        var c = prefixCost(typed, w);
        if (c <= limit) add(w, c, self.words.length);
      }
    });
    hits.sort(function (a, b) { return a.score - b.score; });
    var out = [];
    for (var k = 0; k < hits.length && out.length < n; k++) if (out.indexOf(hits[k].word) < 0) out.push(hits[k].word);
    return out;
  };

  /* Put the chosen word in place of the one being spelt. */
  Suggester.prototype.accept = function (text, word) {
    this.learned[word] = (this.learned[word] || 0) + 1;
    return text.replace(/[A-Z]+$/, "") + word + " ";
  };

  var api = { Suggester: Suggester, collapse: collapse };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZSLSuggest = api;
})(this);
