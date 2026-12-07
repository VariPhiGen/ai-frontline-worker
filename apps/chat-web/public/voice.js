/* Voice mode: one button turns it on and off. While it is on, the platform listens, notices when you
   start and stop speaking, turns what you said into text on its own server (free), answers simple
   commands by rule or passes the rest to the worker, speaks the reply, then listens again. */
(function () {
  var U = function () { return window.AFWUI; };
  var $ = function (id) { return document.getElementById(id); };
  var form = $("form");
  if (!form) return;

  var on = false, ctx = null, stream = null, src = null, node = null;
  var state = "off";            // off | preparing | listening | hearing | working | speaking
  var paused = false;           // true while working or speaking (so the platform doesn't hear itself)
  var rate = 16000, frames = [], preroll = [], speechMs = 0, silenceMs = 0, noise = 0.01, lang = null;
  var MAX_MS = 15000, END_SILENCE_MS = 900, START_MS = 160, PREROLL_FRAMES = 4;

  var btn = document.createElement("button");
  btn.type = "button"; btn.className = "vbtn"; btn.setAttribute("aria-pressed", "false");
  btn.innerHTML = '<span class="vdot" aria-hidden="true"></span><span class="vlabel">Voice</span>';
  btn.title = "Voice mode: talk to the worker hands-free. Click again to stop.";
  form.insertBefore(btn, form.querySelector(".send"));
  var pill = document.createElement("div");
  pill.className = "vstate"; pill.setAttribute("aria-live", "polite"); pill.hidden = true;
  form.parentNode.insertBefore(pill, form);

  var LABEL = { preparing: "Getting voice ready…", listening: "Listening. Speak any time.", hearing: "Hearing you…", working: "Working on it…", speaking: "Speaking… (talk after it finishes)" };
  function set(s, extra) {
    state = s;
    btn.className = "vbtn" + (on ? " on " + s : "");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.querySelector(".vlabel").textContent = on ? "Voice on" : "Voice";
    pill.hidden = !on;
    pill.textContent = extra || LABEL[s] || "";
  }
  function bubble(cls, text) { var d = U().h("div", { class: "msg " + cls }, text); $("msgs").append(d); d.scrollIntoView({ block: "end" }); return d; }

  // ── Turning it on and off ──
  btn.onclick = function () { if (on) stop(); else start(); };

  function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { U().toast("This browser can't use the microphone here. Open the app on localhost or over https.", true); return; }
    on = true; set("preparing");
    // Audio must be unlocked inside the click, or Safari will not play replies later.
    var AC = window.AudioContext || window.webkitAudioContext;
    ctx = ctx || new AC();
    ctx.resume();
    var unlock = ctx.createBufferSource(); unlock.buffer = ctx.createBuffer(1, 1, 22050); unlock.connect(ctx.destination); unlock.start(0);
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (s) {
      if (!on) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = s;
      src = ctx.createMediaStreamSource(stream);
      node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = onAudio;
      src.connect(node); node.connect(ctx.destination); // the processor outputs silence
      waitReady();
    }).catch(function () { on = false; set("off"); U().toast("The browser did not allow the microphone. Allow it for this site and try again.", true); });
  }

  function stop() {
    on = false; paused = false; frames = []; preroll = [];
    if (node) { node.disconnect(); node.onaudioprocess = null; node = null; }
    if (src) { src.disconnect(); src = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (playing) { try { playing.stop(); } catch (e) { /* already stopped */ } playing = null; }
    set("off");
  }

  // The speech model downloads the first time the platform starts; wait for it with a clear message.
  function waitReady() {
    if (!on) return;
    U().api("GET", "/api/voice/status").then(function (s) {
      if (!on) return;
      if (s.enabled === false) { U().toast("Voice is switched off in Settings → Voice.", true); stop(); return; }
      if (!s.service.ok) { set("preparing", s.service.error); setTimeout(waitReady, 5000); return; }
      if (!s.service.ready) { set("preparing", "Getting voice ready: " + (s.service.state && s.service.state.whisper || "loading") + "…"); setTimeout(waitReady, 4000); return; }
      paused = false; set("listening");
    }).catch(function (e) { set("preparing", e.message); setTimeout(waitReady, 5000); });
  }

  // ── Listening: notice speech, keep it, send it when the person stops ──
  function onAudio(e) {
    if (!on || paused || state === "preparing") return;
    var input = e.inputBuffer.getChannelData(0);
    var f = down(input, ctx.sampleRate, rate);
    var ms = (f.length / rate) * 1000;
    var rms = 0; for (var i = 0; i < f.length; i++) rms += f[i] * f[i]; rms = Math.sqrt(rms / f.length);
    var loud = rms > Math.max(0.012, noise * 3);
    if (state === "listening") {
      if (!loud) noise = noise * 0.95 + rms * 0.05; // follow the room's background level
      preroll.push(f); if (preroll.length > PREROLL_FRAMES) preroll.shift();
      if (loud) { speechMs += ms; if (speechMs >= START_MS) { frames = preroll.slice(); preroll = []; silenceMs = 0; set("hearing"); } }
      else speechMs = 0;
      return;
    }
    if (state === "hearing") {
      frames.push(f);
      silenceMs = loud ? 0 : silenceMs + ms;
      var total = frames.reduce(function (a, x) { return a + x.length; }, 0) / rate * 1000;
      if (silenceMs >= END_SILENCE_MS || total >= MAX_MS) { var clip = frames; frames = []; speechMs = 0; send(clip); }
    }
  }

  function down(buf, from, to) {
    if (from === to) return new Float32Array(buf);
    var ratio = from / to, n = Math.floor(buf.length / ratio), out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var a = Math.floor(i * ratio), b = Math.min(buf.length, Math.floor((i + 1) * ratio)), s = 0;
      for (var j = a; j < b; j++) s += buf[j];
      out[i] = s / Math.max(1, b - a);
    }
    return out;
  }

  function wav(chunks) {
    var n = chunks.reduce(function (a, x) { return a + x.length; }, 0);
    var b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
    var o = 44;
    chunks.forEach(function (c) { for (var i = 0; i < c.length; i++, o += 2) { var x = Math.max(-1, Math.min(1, c[i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); } });
    return new Blob([b], { type: "audio/wav" });
  }

  // ── One spoken turn ──
  function send(clip) {
    var ms = clip.reduce(function (a, x) { return a + x.length; }, 0) / rate * 1000;
    if (ms < 450) { set("listening"); return; } // a cough or a click
    paused = true; set("working");
    var w = (U().current && U().current()) || "";
    fetch("/api/voice/turn?worker=" + encodeURIComponent(w), { method: "POST", headers: { "content-type": "audio/wav" }, body: wav(clip) })
      .then(function (r) { if (r.status === 401) { location.href = "/login"; throw new Error("signed out"); } return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
      .then(function (r) {
        lang = r.language || lang;
        if (!r.heard || !r.heard.replace(/[^\p{L}\p{N}]/gu, "")) { resume(); return; }
        if (r.command) {
          bubble("user", "🎙️ " + r.heard);
          bubble("bot", r.reply);
          return speak(r.reply);
        }
        return U().send(r.heard, { voice: true }).then(function (reply) { return speak(reply); });
      })
      .catch(function (e) { U().toast("Voice: " + e.message, true); resume(); });
  }

  function resume() { if (!on) return; paused = false; frames = []; preroll = []; speechMs = 0; set("listening"); }

  // ── Speaking the reply (local voice on the platform) ──
  var playing = null;
  function speak(text) {
    if (!on) return;
    var t = String(text || "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").split(/\n\n/).slice(0, 3).join(" ").slice(0, 600).trim();
    if (!t) { resume(); return; }
    set("speaking");
    return fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t, language: /[ऀ-ॿ]/.test(t) ? "hi" : (lang === "hi" ? "hi" : "en") }) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || r.status); }); return r.arrayBuffer(); })
      .then(function (buf) { return new Promise(function (ok, bad) { ctx.decodeAudioData(buf, ok, bad); }); })
      .then(function (audio) {
        if (!on) return;
        var s = ctx.createBufferSource(); s.buffer = audio; s.connect(ctx.destination);
        playing = s;
        var done = false, end = function () { if (done) return; done = true; playing = null; setTimeout(resume, 250); };
        s.onended = end;
        setTimeout(end, audio.duration * 1000 + 1500); // in case the browser never reports the end
        s.start(0);
      })
      .catch(function (e) { U().toast("Could not speak the reply: " + e.message, true); resume(); });
  }

  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && on) stop(); });
  window.AFWVoice = { active: function () { return on; } };
})();
