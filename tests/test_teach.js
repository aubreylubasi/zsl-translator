// Run: node tests/test_teach.js
// Checks Teach (signs learnt on the phone), word suggestions and Practice,
// using the real phone models in app/www.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const W = path.join(__dirname, "..", "app", "www");
const Z = require(path.join(W, "js", "zsl.js"));
const T = require(path.join(W, "js", "personal.js"));
const S = require(path.join(W, "js", "suggest.js"));
const C = require(path.join(W, "js", "coach.js"));

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rand(); return u - 3; };
const argmax = (p) => p.reduce((b, v, i) => (v > p[b] ? i : b), 0);

const letters = new Z.Model(JSON.parse(fs.readFileSync(path.join(W, "zsl_model.json"))));
const words = new Z.Model(JSON.parse(fs.readFileSync(path.join(W, "zsl_words.json"))));
const D = Z.FEATURE_DIM;

// A made-up handshape: a fixed pattern in "standardised" units around the model's mean.
function shape(pattern, noise) {
  const x = new Float32Array(D);
  for (let i = 0; i < D; i++) x[i] = letters.mean[i] + (pattern[i] + noise * gauss()) * letters.scale[i];
  return x;
}
const pat = (s) => { seed = s; return Array.from({ length: D }, () => gauss() * 1.2); };
const MUM = pat(101), OTHER = pat(202);
function take(label, pattern, secs = 2, fps = 15) {
  const frames = [];
  for (let k = 0; k < secs * fps; k++) frames.push({ t: k / fps, x: shape(pattern, 0.12) });
  return { label, at: Date.now(), seconds: secs, moving: false, frames };
}

// 1. storage codec
const v = shape(MUM, 0.1), back = T.decode(T.encode(v));
let worst = 0; for (let i = 0; i < D; i++) worst = Math.max(worst, Math.abs(v[i] - back[i]));
assert.ok(worst < 6e-4, "codec error " + worst);
const kb = JSON.stringify(T.packTake(take("A", MUM))).length / 1024;
console.log("codec ok: max error " + worst.toExponential(1) + ", one 2 s take = " + kb.toFixed(1) + " KB");

// 2. nothing taught: identical to the trained model
const p0 = new T.Personal(letters, []);
const x0 = shape(OTHER, 0.1);
assert.deepStrictEqual(Array.from(p0.predict(x0)), Array.from(letters.predict(x0)));
console.log("no takes: same answers as the model");

// 3. teach a sign the model doesn't know
const p1 = new T.Personal(letters, [take("MUM", MUM), take("MUM", MUM), take("MUM", MUM)]);
assert.strictEqual(p1.labels.length, 27);
assert.strictEqual(p1.labels[26], "MUM");
let hits = 0;
for (let k = 0; k < 20; k++) { const p = p1.predict(shape(MUM, 0.15)); if (p1.labels[argmax(p)] === "MUM" && p[26] > 0.6) hits++; }
assert.ok(hits >= 18, "MUM recognised " + hits + "/20");
console.log("new sign MUM recognised " + hits + "/20 times (ref distance " + p1.ref.toFixed(2) + ")");

// 4. far from anything taught: the model decides alone
const far = p1.predict(x0), base = letters.predict(x0);
assert.ok(p1.lastShare < 0.03, "share " + p1.lastShare);
for (let i = 0; i < 26; i++) assert.ok(Math.abs(far[i] - base[i]) < 0.01);
console.log("unrelated hand: your takes get " + (p1.lastShare * 100).toFixed(2) + "% say");

// 5. correcting a letter the model gets wrong: teach "B" on a shape it reads as something else
const wrongLab = letters.labels[argmax(letters.predict(x0))];
const target = wrongLab === "B" ? "C" : "B";
const p2 = new T.Personal(letters, [take(target, OTHER), take(target, OTHER), take(target, OTHER)]);
const fixed = p2.labels[argmax(p2.predict(shape(OTHER, 0.15)))];
assert.strictEqual(fixed, target);
assert.strictEqual(p2.labels.length, 26, "no duplicate label");
console.log("model read the shape as " + wrongLab + "; after teaching it reads " + fixed);

// 6. motion model: takes are replayed through the 1.2 s window
const pw = new T.Personal(words, [take("MUM", MUM, 2.5), take("MUM", MUM, 2.5)]);
assert.ok(pw.examples.length > 0 && pw.examples[0].z.length === words.mean.length);
const wwin = new Z.Window(words.window.frames, words.window.seconds);
let wx = null; for (let k = 0; k < 30; k++) wx = wwin.update(k / 15, shape(MUM, 0.12));
assert.strictEqual(pw.labels[argmax(pw.predict(wx))], "MUM");
console.log("words model: taught sign read through the motion window");

// 7. the typist types a taught word
const typ = new Z.Typist(p1.labels, { freeMove: [] });
for (let k = 0; k < 40; k++) typ.update(p1.predict(shape(MUM, 0.1)), 1 / 15, 0.1);
assert.strictEqual(typ.text, "MUM ");
console.log("typist typed: " + JSON.stringify(typ.text));

// 8. phone storage round trip, and the export
const mem = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = String(v); } };
const st = new T.Store(mem, "t");
st.save("letters", [take("MUM", MUM)]); st.save("words", [take("_", OTHER, 3)]);
assert.strictEqual(st.load("letters")[0].label, "MUM");
assert.strictEqual(st.load("words")[0].frames.length, 45);
const ex = JSON.parse(T.exportJSON(st, "P07", D));
assert.strictEqual(ex.kind, "teach-export"); assert.strictEqual(ex.signer, "P07");
fs.writeFileSync(path.join(require("os").tmpdir(), "zsl_teach_export_test.json"), JSON.stringify(ex));
console.log("store and export ok");

// 9. word suggestions
const list = fs.readFileSync(path.join(W, "words.txt"), "utf8").split("\n");
const sg = new S.Suggester(list, {});
const has = (typed, word) => { const s = sg.suggest(typed, 3); assert.ok(s.includes(word), typed + " -> " + s.join(",")); return s; };
console.log("HELO   ->", has("HELO", "HELLO").join(" "));
console.log("LUSAK  ->", has("LUSAK", "LUSAKA").join(" "));
console.log("NDOL   ->", has("NDOL", "NDOLA").join(" "));
console.log("THAMK  ->", has("THAMK", "THANK").join(" "));   // N read as M
console.log("ZAMBLA ->", has("ZAMBLA", "ZAMBIA").join(" "));
assert.deepStrictEqual(sg.suggest("H", 3), []);
assert.strictEqual(S.Suggester.currentWord("I AM AUB"), "AUB");
assert.strictEqual(S.Suggester.currentWord("HELLO "), "");
assert.strictEqual(sg.accept("I AM AUB", "AUBREY"), "I AM AUBREY ");
sg.learned.CHIMWEMWE = 3;
assert.strictEqual(sg.suggest("CHIM", 1)[0], "CHIMWEMWE");
console.log("suggestions ok");

// 10. practice: missed signs come back more often
const coach = new C.Coach(["A", "B", "C", "_"], {}, rand);
assert.ok(!coach.labels.includes("_"));
coach.next(0); const first = coach.target;
assert.strictEqual(coach.check(first === "A" ? "B" : "A", 1), "wrong");
assert.strictEqual(coach.check(first, 2.5), "right");
assert.strictEqual(coach.score, 0, "a second try doesn't score");
for (let k = 0; k < 6; k++) { coach.stats.A = { ok: 0, miss: 6, best: null }; coach.stats.B = { ok: 8, miss: 0, best: 1 }; coach.stats.C = { ok: 8, miss: 0, best: 1 }; }
const tally = { A: 0, B: 0, C: 0 }; let prev = null;
for (let k = 0; k < 600; k++) { coach.next(k); assert.notStrictEqual(coach.target, prev); prev = coach.target; tally[coach.target]++; }
assert.ok(tally.A > tally.B && tally.A > tally.C, JSON.stringify(tally));
assert.deepStrictEqual(coach.weakest(1), ["A"]);
console.log("practice picks:", JSON.stringify(tally));
console.log("all teach, suggestion and practice tests passed");
