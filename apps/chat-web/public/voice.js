/* Voice in the chat: a mic button (hold a short recording, it is turned into text on the platform's own
   server), fixed spoken commands answered without AI, read-back before actions, and spoken replies. */
(function () {
  var U = function () { return window.AFWUI; };
  var $ = function (id) { return document.getElementById(id); };
  var rec = null, chunks = [], timer = null, lang = null;
  var speakOn = false;
  try { speakOn = localStorage.getItem("afw-speak") === "1"; } catch (e) { /* private mode */ }
  var form = $("form");
  if (!form || !navigator.mediaDevices || !window.MediaRecorder) return;

  var mic = document.createElement("button");
  mic.type = "button"; mic.className = "mic"; mic.title = "Speak (click to start, click again to send)"; mic.setAttribute("aria-label", "Speak to the worker"); mic.textContent = "🎙️";
  var spk = document.createElement("button");
  spk.type = "button"; spk.className = "spk" + (speakOn ? " on" : ""); spk.setAttribute("aria-pressed", speakOn ? "true" : "false");
  spk.title = "Read replies aloud"; spk.textContent = speakOn ? "🔊" : "🔈";
  form.insertBefore(spk, form.querySelector(".send"));
  form.insertBefore(mic, form.querySelector(".send"));
  spk.onclick = function () {
    speakOn = !speakOn; spk.textContent = speakOn ? "🔊" : "🔈"; spk.classList.toggle("on", speakOn); spk.setAttribute("aria-pressed", speakOn ? "true" : "false");
    try { localStorage.setItem("afw-speak", speakOn ? "1" : "0"); } catch (e) { /* ignore */ }
  };

  function worker() { return (U().current && U().current()) || ""; }
  function bubble(cls, text) { var d = U().h("div", { class: "msg " + cls }, text); $("msgs").append(d); d.scrollIntoView({ block: "end" }); return d; }

  function start() {
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then(function (stream) {
      chunks = [];
      var type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].filter(function (t) { return MediaRecorder.isTypeSupported(t); })[0];
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () { stream.getTracks().forEach(function (t) { t.stop(); }); upload(new Blob(chunks, { type: (rec.mimeType || "audio/webm").split(";")[0] })); };
      rec.start();
      mic.classList.add("rec"); mic.textContent = "⏹"; mic.title = "Stop and send";
      timer = setTimeout(stop, 30000); // 30 s at most
    }).catch(function () { U().toast("The browser did not allow the microphone. Allow it for this site and try again.", true); });
  }
  function stop() { clearTimeout(timer); if (rec && rec.state === "recording") rec.stop(); mic.classList.remove("rec"); mic.textContent = "🎙️"; mic.title = "Speak"; }

  function upload(blob) {
    if (blob.size < 1200) { U().toast("That was too short. Hold the mic a little longer.", true); return; }
    mic.disabled = true; mic.textContent = "…";
    var w = worker();
    fetch("/api/voice/turn?worker=" + encodeURIComponent(w || ""), { method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
      .then(function (r) {
        lang = r.language || null;
        if (!r.heard) { U().toast(r.reply || "Nothing heard.", true); return; }
        if (r.command) {
          bubble("user", "🎙️ " + r.heard);
          var b = bubble("bot", r.reply);
          if (r.confirm) confirmButtons(b);
          speak(r.reply);
          return;
        }
        U().send(r.heard, { voice: true });
      })
      .catch(function (e) { U().toast("Voice: " + e.message, true); })
      .finally(function () { mic.disabled = false; mic.textContent = "🎙️"; });
  }

  function confirmButtons(b) {
    var row = U().h("div", { class: "btns" });
    ["yes", "no"].forEach(function (a) {
      row.append(U().h("button", { class: "btn" + (a === "yes" ? " primary" : ""), type: "button", onclick: function () {
        row.remove();
        U().api("POST", "/api/voice/command", { text: a }).then(function (r) { if (r.command) { bubble("bot", r.reply); speak(r.reply); } }).catch(function (e) { U().toast(e.message, true); });
      } }, a === "yes" ? "Yes" : "No"));
    });
    b.append(row);
  }

  function speak(text) {
    if (!speakOn || !text) return;
    var t = String(text).replace(/\[[^\]]*\]\([^)]*\)/g, "").slice(0, 600);
    fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t, language: lang || (/[ऀ-ॿ]/.test(t) ? "hi" : "en") }) })
      .then(function (r) { if (!r.ok) throw new Error("speech " + r.status); return r.blob(); })
      .then(function (b) { var a = new Audio(URL.createObjectURL(b)); a.play().catch(function () { /* autoplay blocked */ }); })
      .catch(function () { /* the text reply is already shown */ });
  }

  mic.onclick = function () { if (rec && rec.state === "recording") stop(); else start(); };
  window.AFWVoice = { replied: function (text) { speak(text); } };
})();
