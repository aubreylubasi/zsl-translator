// Run: node tests/test_tv.js
// "Learn from TV" on a made-up broadcast: an interpreter signs all the time,
// "president" and "minister" each have their own sign 0.8 to 2.6 s after the
// word is said, and "today" has no sign of its own. The miner should find the
// first two, reject the third, and point at the right moments.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const W = path.join(__dirname, "..", "app", "www");
const Z = require(path.join(W, "js", "zsl.js"));
const TV = require(path.join(W, "js", "newsminer.js"));
const SP = require(path.join(W, "js", "speech.js"));

let seed = 99;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rand(); return u - 3; };
const words = new Z.Model(JSON.parse(fs.readFileSync(path.join(W, "zsl_words.json"))));
const D = Z.FEATURE_DIM, FPS = 15;

// a sign = 4 key handshapes over 0.8 s, in standardised units
const newSign = () => Array.from({ length: 4 }, () => Array.from({ length: D }, () => gauss()));
function shapeAt(sign, u) {             // u in 0..1 through the sign
  const p = u * 3, i = Math.min(2, Math.floor(p)), f = p - i, x = new Float32Array(D);
  for (let d = 0; d < D; d++) {
    const z = sign[i][d] * (1 - f) + sign[i + 1][d] * f + 0.15 * gauss();
    x[d] = words.mean[d] + z * words.scale[d];
  }
  return x;
}

const vocab = Array.from({ length: 40 }, newSign);
const PRESIDENT = newSign(), MINISTER = newSign();
const LEN = 600;                         // a 10-minute broadcast
const schedule = [];                     // [start, sign]
const heard = [];
const truth = { PRESIDENT: [], MINISTER: [] };
function plant(word, sign, n) {
  for (let k = 0; k < n; k++) {
    const t = 20 + rand() * (LEN - 40), lag = 0.8 + rand() * 1.8;
    heard.push({ w: word, t });
    schedule.push([t + lag - 0.8, sign, word]);  // sign ends `lag` s after the word
  }
}
plant("PRESIDENT", PRESIDENT, 9);
plant("MINISTER", MINISTER, 7);
for (let k = 0; k < 8; k++) heard.push({ w: "TODAY", t: 20 + rand() * (LEN - 40) });
for (let k = 0; k < 400; k++) heard.push({ w: ["THE", "AND", "PEOPLE", "WATER", "SCHOOL"][k % 5], t: rand() * LEN });

// fill the rest with ordinary signing, with short gaps where the hands drop
const frames = [];
let t = 0;
schedule.sort((a, b) => a[0] - b[0]);
let si = 0;
while (t < LEN) {
  let sign, len = 0.8;
  if (si < schedule.length && schedule[si][0] <= t + 0.9) {
    t = Math.max(t, schedule[si][0]); sign = schedule[si][1];
    truth[schedule[si][2]].push(t + len);    // where the sign really ended
    si++;
  }
  else sign = vocab[Math.floor(rand() * vocab.length)];
  for (let f = 0; f < len * FPS; f++) frames.push({ t: t + f / FPS, x: shapeAt(sign, f / (len * FPS - 1)) });
  t += len + 0.1;
  if (rand() < 0.05) t += 1 + rand() * 2;   // hands out of view for a moment
}
console.log(`broadcast: ${frames.length} frames, ${heard.length} words heard`);

const miner = new TV.Miner(frames, heard, words, { rand: (() => { let s = 5; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })() });
const list = miner.wordList().map((w) => w.word);
assert.ok(!list.includes("THE") && !list.includes("AND"), "stop words left out");
assert.ok(list.includes("PRESIDENT") && list.includes("TODAY"));

const t0 = Date.now();
miner.run(null).then((found) => {
  const ms = Date.now() - t0;
  const by = Object.fromEntries(found.map((c) => [c.word, c]));
  for (const c of found) console.log(`${c.word.padEnd(10)} ${c.grade.padEnd(7)} ratio ${c.ratio.toFixed(2)}  matched ${c.matches.length}/${c.used}  lag ${c.lag.toFixed(1)} s`);
  assert.ok(by.PRESIDENT && by.PRESIDENT.grade === "likely", "PRESIDENT found");
  assert.ok(by.MINISTER && by.MINISTER.grade, "MINISTER found");
  assert.ok(!by.TODAY, "TODAY has no sign of its own");
  assert.ok(!by.PEOPLE && !by.WATER && !by.SCHOOL, "unrelated words rejected");
  for (const w of ["PRESIDENT", "MINISTER"]) {
    for (const m of by[w].matches) {
      // the take kept for this match (1.4 s before to 0.3 s after) must hold most of the real sign
      const near = truth[w].some((e) => Math.min(e, m.t + 0.3) - Math.max(e - 0.8, m.t - 1.4) >= 0.65);
      assert.ok(near, `${w} match at ${m.t.toFixed(1)} doesn't cover a real sign`);
    }
  }
  const take = miner.take(by.PRESIDENT.matches[0].t);
  assert.ok(take.frames.length >= 15 && take.frames[0].t >= 0 && take.seconds === 1.7);
  console.log(`every match's take holds the real sign; mined in ${ms} ms`);

  // the stick figure draws without errors
  const calls = { n: 0 };
  const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : () => { calls.n++; }), set: (o, k, v) => ((o[k] = v), true) });
  TV.drawFigure(ctx, take.frames[5].x, 100, 100, 80, { body: "#fff", hand: "#f80", other: "#6bf" });
  assert.ok(calls.n > 40);

  // word timing from a recogniser that revises its guesses
  const wc = new SP.WordClock();
  let got = [];
  got = got.concat(wc.update("the", 1.0));
  got = got.concat(wc.update("the president", 1.4));
  got = got.concat(wc.update("the presidents", 1.6));         // revision keeps 1.4
  got = got.concat(wc.update("the president said", 2.0));
  got = got.concat(wc.update("the president said today", 2.6, true));
  assert.deepStrictEqual(got.map((g) => g.w), ["THE", "PRESIDENT", "SAID", "TODAY"]);
  assert.deepStrictEqual(got.map((g) => g.t), [1.0, 1.4, 2.0, 2.6]);
  assert.deepStrictEqual(wc.update("next one", 3.0), [{ w: "NEXT", t: 3.0 }]);
  console.log("word timing ok");
  console.log("all Learn from TV tests passed");
}).catch((e) => { console.error(e); process.exit(1); });
