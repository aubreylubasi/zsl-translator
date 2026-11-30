/* ZSL Translator phone app: camera -> MediaPipe -> model -> text/speech.
 * Everything runs on the device; no network needed.
 *
 * Three ways to use it:
 *   Translate  signs are typed out (with word suggestions while spelling)
 *   Teach      record your own takes of a sign; the app adapts to your hands
 *              and can learn signs the trained model doesn't know
 *   Practice   the app names a sign, you sign it, it checks */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var video = $("video"), canvas = $("overlay"), ctx = canvas.getContext("2d");
  var stage = $("stage"), statusEl = $("status"), notice = $("notice");
  var signEl = $("sign"), barEl = $("bar"), hintEl = $("hint"), guessEl = $("guess"), textEl = $("text");
  var suggestEl = $("suggest"), modeBtn = $("mode");

  var HAND_LINKS = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
  var POSE_LINKS = [[11,12],[11,13],[13,15],[12,14],[14,16]];

  var facing = "environment", stream = null;
  var model = null, personal = null, typist = null, meter = null, hands = null, pose = null, win = null;
  var lastHands = [], lastPose = null, frame = 0, lastT = null, busy = false, framing = null;
  var FRAMING_HINTS = {
    "no-body": "Step back: show your head and shoulders",
    "fake-body": "Step back: show your head and shoulders",
    "too-close": "Too close: move the hand away from the camera"
  };
  var autoSpeak = false;
  var stats = { frames: 0, start: 0 };
  // Two models: the alphabet, and word signs from the lesson videos (zsl_words.json).
  var MODES = {
    letters: { file: "zsl_model.json", button: "Letters", ready: "letters ready",
               placeholder: "Letters you hold still for half a second appear here." },
    words: { file: "zsl_words.json", button: "Words", ready: "words ready",
             placeholder: "Words you sign appear here." }
  };
  var mode = "letters", loaded = {};

  var store = new ZSLTeach.Store(safeStorage(), "zsl.teach.v1");
  var prefs = loadJSON("zsl.prefs.v1", { signer: "P01", learned: {}, coach: {} });
  var suggester = null;
  var coach = null, coachBusyUntil = 0;
  var rec = null;      // Teach recording: {label, moving, phase, t0, frames}
  var REC = { countdown: 3, letters: 2.0, words: 2.5 };

  window.__zsl = { stats: stats, get text() { return typist ? typist.text : ""; }, log: [] };

  function safeStorage() { try { var s = window.localStorage; s.getItem("x"); return s; } catch (e) { return null; } }
  function loadJSON(key, dflt) {
    try { var s = safeStorage(), raw = s && s.getItem(key); if (raw) { var v = JSON.parse(raw); for (var k in dflt) if (!(k in v)) v[k] = dflt[k]; return v; } } catch (e) {}
    return dflt;
  }
  function savePrefs() { try { var s = safeStorage(); if (s) s.setItem("zsl.prefs.v1", JSON.stringify(prefs)); } catch (e) {} }

  function setStatus(text, cls) { statusEl.textContent = text; statusEl.className = "status" + (cls ? " " + cls : ""); }
  function readyStatus() { setStatus(personal.labels.length + " " + MODES[mode].ready, "ready"); }
  var noticeTimer = null;
  function showNotice(text, ms) {
    clearTimeout(noticeTimer);
    notice.textContent = text; notice.hidden = !text;
    if (text && ms) noticeTimer = setTimeout(function () { notice.hidden = true; }, ms);
  }

  function speak(text) {
    text = (text || "").trim();
    if (!text) return;
    if (window.AndroidTTS && window.AndroidTTS.speak) { window.AndroidTTS.speak(text); return; }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  }

  /* ---------------- translate ---------------- */

  function renderText() {
    var t = typist ? typist.text : "";
    if (coach) textEl.innerHTML = '<span class="placeholder">Practice: nothing is typed until you stop.</span>';
    else if (!t) textEl.innerHTML = '<span class="placeholder">' + MODES[mode].placeholder + '</span>';
    else {
      textEl.textContent = t;
      var c = document.createElement("span"); c.className = "caret"; c.innerHTML = "&nbsp;";
      textEl.appendChild(c);
      textEl.scrollTop = textEl.scrollHeight;
    }
    renderSuggestions();
  }

  function renderSuggestions() {
    suggestEl.innerHTML = "";
    if (!suggester || !typist || coach || mode !== "letters") { suggestEl.hidden = true; return; }
    var list = suggester.suggest(ZSLSuggest.Suggester.currentWord(typist.text), 3);
    suggestEl.hidden = !list.length;
    list.forEach(function (w) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = w;
      b.addEventListener("click", function () {
        typist.text = suggester.accept(typist.text, w);
        typist.last = null;
        prefs.learned = suggester.learned; savePrefs();
        renderText();
        if (autoSpeak) speak(w);
      });
      suggestEl.appendChild(b);
    });
  }

  function renderGuess() {
    signEl.classList.remove("word");
    if (rec) { signEl.textContent = rec.label === "_" ? "–" : rec.label; signEl.classList.toggle("word", rec.label.length > 2); barEl.style.width = "0"; hintEl.textContent = "Teaching"; return; }
    if (framing) {
      signEl.textContent = "–"; barEl.style.width = "0"; guessEl.classList.remove("sure");
      hintEl.textContent = FRAMING_HINTS[framing];
      return;
    }
    if (!typist || !typist.guess) {
      signEl.textContent = "–"; barEl.style.width = "0"; guessEl.classList.remove("sure");
      hintEl.textContent = lastHands.length ? "Hold still…" : "Show a sign";
      return;
    }
    if (typist.guess === ZSL.NOT_A_SIGN) {
      signEl.textContent = "–"; barEl.style.width = "0"; guessEl.classList.remove("sure");
      hintEl.textContent = "Not a sign";
      return;
    }
    signEl.textContent = typist.guess;
    signEl.classList.toggle("word", typist.guess.length > 2);
    barEl.style.width = Math.round(typist.conf * 100) + "%";
    var sure = typist.conf >= typist.minConf;
    guessEl.classList.toggle("sure", sure && typist.still);
    var mine = personal && personal.lastShare > 0.3 ? " (your takes)" : "";
    hintEl.textContent = !sure ? "Not sure yet" : typist.still ? Math.round(typist.conf * 100) + "% sure" + mine : "Moving: hold still";
  }

  function draw() {
    var w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = "round";
    if (lastPose) {
      ctx.strokeStyle = "rgba(201,222,207,0.7)"; ctx.lineWidth = Math.max(2, w / 300);
      POSE_LINKS.forEach(function (l) {
        var a = lastPose[l[0]], b = lastPose[l[1]];
        ctx.beginPath(); ctx.moveTo(a.x * w, a.y * h); ctx.lineTo(b.x * w, b.y * h); ctx.stroke();
      });
    }
    var recording = rec && rec.phase === "rec";
    lastHands.forEach(function (hand, k) {
      ctx.strokeStyle = recording ? "#FF5A4E" : k === 0 ? "#F08A24" : "#6FB7FF"; ctx.lineWidth = Math.max(2, w / 220);
      HAND_LINKS.forEach(function (l) {
        ctx.beginPath(); ctx.moveTo(hand[l[0]].x * w, hand[l[0]].y * h); ctx.lineTo(hand[l[1]].x * w, hand[l[1]].y * h); ctx.stroke();
      });
      ctx.fillStyle = "#FFFFFF";
      hand.forEach(function (p) { ctx.beginPath(); ctx.arc(p.x * w, p.y * h, Math.max(2, w / 260), 0, 6.283); ctx.fill(); });
    });
  }

  async function startCamera() {
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
    } catch (e) {
      setStatus("No camera", "err");
      showNotice("The app needs the camera. Allow camera access in Settings > Apps > ZSL Translator > Permissions, then reopen it.");
      throw e;
    }
    video.srcObject = stream;
    await video.play();
    stage.classList.toggle("mirror", facing === "user");
    lastHands = []; lastPose = null; framing = null;
    if (win) win.reset();
  }

  async function step() {
    if (busy || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    try {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      }
      await hands.send({ image: video });
      if (frame % 2 === 0 || !lastPose) await pose.send({ image: video }); // shoulders move slowly
      frame++;
      var now = performance.now() / 1000;
      var dt = lastT == null ? 0 : Math.min(now - lastT, 0.5);
      lastT = now;
      var aspect = video.videoWidth / video.videoHeight;
      var speed = meter.update(lastHands, aspect, now);
      framing = ZSL.framingIssue(lastHands, lastPose, aspect);
      var feats = framing ? null : ZSL.frameFeatures(lastHands, lastPose, aspect);

      if (rec) {
        recordStep(now, feats);
      } else {
        var ev = null, before = typist.text;
        if (framing) {
          typist.pause(); // can't trust a guess without real shoulders: don't type anything
        } else {
          var x = win ? win.update(now, feats) : feats; // motion model: last 1.2 s of signing
          ev = typist.update(x ? personal.predict(x) : null, dt, speed);
        }
        if (coach) {
          typist.text = before;   // practice never types
          if (ev === "sign") coachHeard(typist.labels[typist.last], now);
        } else {
          if (ev === "sign") { renderText(); window.__zsl.log.push(typist.text.trim().slice(-1) + "@" + (video.currentTime || now).toFixed(1)); }
          if (ev === "word") { renderText(); if (autoSpeak) speak(typist.text.trim().split(" ").pop()); }
        }
      }
      renderGuess();
      draw();
      stats.frames++;
    } catch (e) {
      console.error(e);
    } finally {
      busy = false;
    }
  }

  function loop() {
    step().finally(function () { requestAnimationFrame(loop); });
  }

  async function loadModel(m) {
    if (!loaded[m]) {
      var res = await fetch(MODES[m].file);
      if (!res.ok) throw new Error(MODES[m].file + " is missing");
      loaded[m] = new ZSL.Model(await res.json());
    }
    return loaded[m];
  }

  /* (Re)build the recogniser for the current model plus the signs taught on this phone. */
  function rebuild() {
    var text = typist ? typist.text : "";
    personal = new ZSLTeach.Personal(model, store.load(mode));
    win = model.window ? new ZSL.Window(model.window.frames, model.window.seconds) : null;
    typist = new ZSL.Typist(personal.labels, { minConf: 0.6, hold: 0.5, gap: 1.0, still: 1.0,
                                               freeMove: model.moving.concat(personal.moving) });
    typist.text = text;
    if (coach) coach.labels = personal.labels.filter(function (l) { return l !== "_"; });
  }

  /* Switch between the letters and words models. The typed text is kept. */
  async function useMode(m) {
    model = await loadModel(m);
    mode = m;
    rebuild();
    modeBtn.textContent = MODES[m].button;
    modeBtn.setAttribute("aria-label", "Reading " + MODES[m].button.toLowerCase() + ". Tap to switch.");
  }

  /* ---------------- teach ---------------- */

  var sheet = $("teach"), tSign = $("tSign"), tNew = $("tNew"), tMoving = $("tMoving"), tList = $("tList"), tInfo = $("tInfo");

  function teachOpen() {
    if (coach) coachStop();
    $("tTitle").textContent = "Teach a sign (" + MODES[mode].button.toLowerCase() + ")";
    $("tSigner").value = prefs.signer;
    var keep = tSign.value;
    tSign.innerHTML = "";
    var labels = personal.labels.filter(function (l) { return l !== "_"; });
    labels.forEach(function (l) { var o = document.createElement("option"); o.value = l; o.textContent = l; tSign.appendChild(o); });
    [["_", "Not a sign (resting, scratching, moving between signs)"], ["+", "New sign…"]].forEach(function (p) {
      var o = document.createElement("option"); o.value = p[0]; o.textContent = p[1]; tSign.appendChild(o);
    });
    if (keep && [].some.call(tSign.options, function (o) { return o.value === keep; })) tSign.value = keep;
    teachForm();
    teachList();
    sheet.hidden = false;
  }
  function teachClose() { sheet.hidden = true; }
  function teachForm() {
    var isNew = tSign.value === "+";
    $("tNewRow").hidden = !isNew;
    $("tMovingRow").hidden = tSign.value === "_";
    if (!isNew) tMoving.checked = (model.moving || []).concat(personal.moving).indexOf(tSign.value) >= 0;
  }
  function teachList() {
    var counts = personal.counts(), keys = Object.keys(counts).sort();
    tList.innerHTML = "";
    if (!keys.length) {
      tList.innerHTML = '<li class="empty">Nothing taught yet. Three or more takes of a sign work best.</li>';
    }
    keys.forEach(function (l) {
      var li = document.createElement("li"), name = document.createElement("span"), del = document.createElement("button");
      var known = model.labels.indexOf(l) >= 0;
      name.textContent = (l === "_" ? "Not a sign" : l) + ": " + counts[l] + (counts[l] === 1 ? " take" : " takes") + (known || l === "_" ? "" : " (new sign)");
      del.type = "button"; del.className = "small"; del.textContent = "Delete";
      del.setAttribute("aria-label", "Delete all takes of " + l);
      del.addEventListener("click", function () {
        saveTakes(store.load(mode).filter(function (t) { return t.label !== l; }));
        teachList();
      });
      li.appendChild(name); li.appendChild(del); tList.appendChild(li);
    });
    var kb = Math.round(store.bytes() / 1024);
    tInfo.textContent = "Saved on this phone only (" + kb + " KB). Hand numbers only, never video.";
  }
  function saveTakes(takes) {
    try {
      store.save(mode, takes);
    } catch (e) {
      showNotice("The phone's app storage is full. Export your takes, then delete some.", 5000);
      return false;
    }
    rebuild();
    readyStatus();
    return true;
  }
  function teachRecord() {
    var label = tSign.value, moving = tMoving.checked;
    if (label === "+") {
      label = tNew.value.trim().toUpperCase().replace(/\s+/g, " ");
      if (!/^[A-Z0-9][A-Z0-9 '\-]{0,23}$/.test(label)) { tNew.focus(); showNotice("Give the new sign a name: letters, numbers and spaces.", 3500); return; }
      if (label.length === 1 && mode === "letters") moving = false;
    }
    if (label === "_") moving = false;
    teachClose();
    rec = { label: label, moving: moving, phase: "count", t0: performance.now() / 1000, frames: [], seen: 0,
            seconds: REC[mode] * (label === "_" ? 1.5 : 1) };
    typist.pause();
  }
  function recordStep(now, feats) {
    var el = now - rec.t0, shown = rec.label === "_" ? "not a sign" : rec.label;
    if (rec.phase === "count") {
      var left = Math.ceil(REC.countdown - el);
      if (left > 0) { showNotice("Get ready to sign " + shown + "… " + left); return; }
      rec.phase = "rec"; rec.t0 = now; el = 0;
    }
    if (feats) rec.frames.push({ t: el, x: feats });
    rec.seen++;
    var bars = Math.round((el / rec.seconds) * 10);
    showNotice("Recording " + shown + "  " + "■".repeat(Math.min(10, bars)) + "□".repeat(Math.max(0, 10 - bars)));
    if (el < rec.seconds) return;
    var done = rec;
    rec = null;
    if (done.frames.length < Math.max(5, done.seen * 0.4)) {
      showNotice("Your hand and shoulders weren't clear for most of that take, so it wasn't kept. Try again.", 4000);
      teachOpen();
      return;
    }
    var takes = store.load(mode);
    takes.push({ label: done.label, at: Date.now(), seconds: done.seconds, moving: done.moving, frames: done.frames });
    if (saveTakes(takes)) {
      var n = personal.counts()[done.label];
      showNotice("Saved take " + n + " of " + shown + "." + (n < 3 ? " One or two more make it steadier." : ""), 3000);
    }
    teachOpen();
    if (tSign.value === "+") { tSign.value = done.label; teachForm(); }
  }
  function teachExport() {
    prefs.signer = ($("tSigner").value || "P01").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "P01";
    savePrefs();
    var json = ZSLTeach.exportJSON(store, prefs.signer, ZSL.FEATURE_DIM);
    var name = "zsl-teach-" + prefs.signer + "-" + new Date().toISOString().slice(0, 10) + ".json";
    if (window.AndroidFiles && window.AndroidFiles.save) { window.AndroidFiles.save(name, json); return; }
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  window.__zslSaved = function (ok) { showNotice(ok ? "Takes exported." : "Export cancelled.", 2500); };

  /* ---------------- practice ---------------- */

  var coachEl = $("coach");
  function coachStart() {
    teachClose();
    coach = new ZSLCoach.Coach(personal.labels, prefs.coach[mode] || (prefs.coach[mode] = {}));
    $("practice").classList.add("on");
    $("practice").setAttribute("aria-pressed", "true");
    $("practice").textContent = "Stop practice";
    coachEl.hidden = false;
    renderText();
    typist.pause(); typist.last = null;
    coachNext();
    renderSuggestions();
  }
  function coachStop() {
    coach = null;
    coachEl.hidden = true;
    $("practice").classList.remove("on");
    $("practice").setAttribute("aria-pressed", "false");
    $("practice").textContent = "Practice";
    savePrefs();
    renderText();
  }
  function coachNext() {
    coach.next(performance.now() / 1000);
    $("cTarget").textContent = coach.target;
    $("cTarget").classList.toggle("word", coach.target.length > 2);
    $("cMsg").textContent = "Sign this";
    coachEl.classList.remove("right", "wrong");
    coachScore();
  }
  function coachScore() {
    var weak = coach.weakest(3);
    $("cScore").textContent = "Score " + coach.score + "   Streak " + coach.streak + (weak.length ? "   Work on: " + weak.join(", ") : "");
  }
  function coachHeard(sign, now) {
    if (now < coachBusyUntil) return;
    var r = coach.check(sign, now);
    if (!r) return;
    coachEl.classList.toggle("right", r === "right");
    coachEl.classList.toggle("wrong", r === "wrong");
    if (r === "right") {
      $("cMsg").textContent = "Right! " + coach.took.toFixed(1) + " s";
      coachBusyUntil = now + 1.0;
      savePrefs();
      setTimeout(function () { if (coach) coachNext(); }, 1000);
    } else {
      $("cMsg").textContent = "That read as " + (sign.length > 1 ? sign : "the letter " + sign) + ". Try again.";
    }
    coachScore();
  }

  /* ---------------- start ---------------- */

  async function init() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("Not supported", "err");
      showNotice("This browser can't use the camera.");
      return;
    }
    setStatus("Loading AI…");
    await useMode("letters");
    try { await loadModel("words"); modeBtn.hidden = false; } catch (e) { console.warn("No words model", e); }
    try {
      var res = await fetch("words.txt");
      if (res.ok) suggester = new ZSLSuggest.Suggester((await res.text()).split("\n"), prefs.learned);
    } catch (e) { console.warn("No word list", e); }
    meter = new ZSL.MotionMeter(0.2);

    hands = new Hands({ locateFile: function (f) { return "mediapipe/hands/" + f; } });
    hands.setOptions({ maxNumHands: 2, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false });
    hands.onResults(function (r) { lastHands = r.multiHandLandmarks || []; });
    await hands.initialize();  // one at a time: the two engines share loader names

    pose = new Pose({ locateFile: function (f) { return "mediapipe/pose/" + f; } });
    pose.setOptions({ modelComplexity: 1, smoothLandmarks: true, enableSegmentation: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false });
    pose.onResults(function (r) { lastPose = r.poseLandmarks || null; });
    await pose.initialize();

    setStatus("Starting camera…");
    await startCamera();
    readyStatus();
    stats.start = performance.now();
    renderText();
    loop();
  }

  $("flip").addEventListener("click", function () {
    facing = facing === "environment" ? "user" : "environment";
    startCamera().catch(function () {});
  });
  modeBtn.addEventListener("click", function () {
    if (!typist || rec) return;
    var practising = !!coach;
    if (practising) coachStop();
    useMode(mode === "letters" ? "words" : "letters").then(function () {
      readyStatus();
      renderText(); renderGuess();
      if (practising) coachStart();
      if (!sheet.hidden) teachOpen();
    }).catch(function (e) { console.error(e); });
  });
  $("speak").addEventListener("click", function () { speak(typist && typist.text); });
  $("space").addEventListener("click", function () { if (typist && typist.text && !/ $/.test(typist.text)) { typist.text += " "; renderText(); } });
  $("back").addEventListener("click", function () { if (typist) { typist.text = typist.text.slice(0, -1); typist.last = null; renderText(); } });
  $("clear").addEventListener("click", function () { if (typist) { typist.text = ""; typist.last = null; renderText(); } });
  $("auto").addEventListener("click", function () {
    autoSpeak = !autoSpeak;
    this.classList.toggle("on", autoSpeak);
    this.setAttribute("aria-pressed", String(autoSpeak));
  });
  $("teachBtn").addEventListener("click", function () { if (personal && !rec) teachOpen(); });
  $("practice").addEventListener("click", function () { if (!personal || rec) return; if (coach) coachStop(); else coachStart(); });
  $("tClose").addEventListener("click", teachClose);
  $("tRecord").addEventListener("click", teachRecord);
  $("tExport").addEventListener("click", teachExport);
  $("cSkip").addEventListener("click", function () { if (coach) coachNext(); });
  tSign.addEventListener("change", teachForm);
  tMoving.addEventListener("change", function () {
    // changing "moving" for a sign that already has takes updates them all
    var l = tSign.value;
    if (l === "+" || l === "_") return;
    var takes = store.load(mode), hit = false;
    takes.forEach(function (t) { if (t.label === l) { t.moving = tMoving.checked; hit = true; } });
    if (hit) saveTakes(takes);
  });
  $("tSigner").addEventListener("change", function () {
    prefs.signer = (this.value || "P01").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "P01";
    this.value = prefs.signer; savePrefs();
  });

  init().catch(function (e) {
    console.error(e);
    if (statusEl.className.indexOf("err") < 0) { setStatus("Error", "err"); showNotice("Something went wrong while starting: " + (e && e.message ? e.message : e)); }
  });
})();
