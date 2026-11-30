/* ZSL Translator: Practice. The app names a sign, you sign it, it checks.
 * Signs you get wrong come back more often; signs you know well come back less.
 * Progress stays on the phone. */
(function (root) {
  "use strict";

  function Coach(labels, saved, rand) {
    this.labels = labels.filter(function (l) { return l !== "_"; });
    this.stats = saved || {};     // label -> {ok, miss, best (s)}
    this.rand = rand || Math.random;
    this.target = null; this.prev = null;
    this.streak = 0; this.score = 0; this.tries = 0; this.started = 0;
  }
  Coach.prototype.stat = function (l) { return this.stats[l] || (this.stats[l] = { ok: 0, miss: 0, best: null }); };
  /* Weight: new signs and often-missed signs come up more. */
  Coach.prototype.weight = function (l) {
    var s = this.stats[l];
    if (!s) return 3;
    return Math.max(0.4, 1 + 2 * s.miss - 0.5 * s.ok);
  };
  Coach.prototype.next = function (now) {
    var pool = this.labels.length > 1 ? this.labels.filter(function (l) { return l !== this.target; }, this) : this.labels;
    var total = 0, i;
    for (i = 0; i < pool.length; i++) total += this.weight(pool[i]);
    var r = this.rand() * total;
    for (i = 0; i < pool.length; i++) { r -= this.weight(pool[i]); if (r <= 0) break; }
    this.prev = this.target;
    this.target = pool[Math.min(i, pool.length - 1)];
    this.tries = 0;
    this.started = now || 0;
    return this.target;
  };
  /* Call with each sign the app reads. Returns "right", "wrong" or null. */
  Coach.prototype.check = function (sign, now) {
    if (!this.target || !sign || sign === "_") return null;
    var s = this.stat(this.target);
    if (sign === this.target) {
      var took = Math.max(0, (now || 0) - this.started);
      if (this.tries === 0) { s.ok++; this.streak++; this.score++; } else { this.streak = 0; }
      if (s.best == null || took < s.best) s.best = Math.round(took * 10) / 10;
      this.took = took;
      return "right";
    }
    if (this.tries === 0) s.miss++;
    this.tries++;
    this.streak = 0;
    return "wrong";
  };
  /* Up to n signs that need the most work. */
  Coach.prototype.weakest = function (n) {
    var self = this;
    return this.labels.filter(function (l) { return self.stats[l] && self.stats[l].miss > 0; })
      .sort(function (a, b) {
        var sa = self.stats[a], sb = self.stats[b];
        return (sb.miss / (sb.ok + sb.miss)) - (sa.miss / (sa.ok + sa.miss)) || sb.miss - sa.miss;
      }).slice(0, n || 3);
  };

  var api = { Coach: Coach };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZSLCoach = api;
})(this);
