/* Settings pages: Voice, Playbooks (and camera second opinions), Quality test, and the SOP/manual documents. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  function field(label, input, hint) { return h("label", { class: "fld" }, h("span", null, label), input, hint ? h("small", null, hint) : null); }
  function inp(value, ph, type) { return h("input", { type: type || "text", value: value == null ? "" : value, placeholder: ph || "" }); }
  function sel(value, opts) { return h("select", null, opts.map(function (o) { return h("option", { value: o[0], selected: String(o[0]) === String(value) ? "selected" : null }, o[1]); })); }
  function check(on, label) { var c = h("input", { type: "checkbox", checked: on ? "checked" : null }); return { el: h("label", { class: "check" }, c, h("span", null, label)), get: function () { return c.checked; } }; }

  // ── Voice (free, on this server) ──
  function voice(S, save) {
    var v = JSON.parse(JSON.stringify(S.voice || {}));
    v.stt = v.stt || {}; v.tts = v.tts || {}; v.pa = v.pa || {};
    var status = h("div", { class: "sub" }, "Checking the voice service…");
    function check() {
      api("GET", "/api/voice/status").then(function (s) {
        if (!s.service.ok) { status.textContent = s.service.error; return; }
        var st = s.service.state || {};
        status.textContent = (s.service.ready ? "Ready" : "Getting ready: " + (st.whisper || "loading")) + " · speech model " + s.service.whisper_model + (s.service.gpu ? " on GPU" : " on CPU") +
          (s.service.indic ? " · IndicConformer installed" : "") + " · voices: " + (st.piper || "");
        if (!s.service.ready) setTimeout(check, 5000);
      }).catch(function (e) { status.textContent = e.message; });
    }
    check();
    var on = check0(v.enabled !== false, "Voice on (the Voice button in the chat, WhatsApp and Telegram voice notes)");
    var stt = sel(v.stt.engine || "whisper", [["whisper", "Whisper"], ["indic", "IndicConformer (22 Indian languages; needs VOICE_WITH_INDIC=1)"]]);
    var model = sel(v.stt.model || "", [["", "As set on the server (WHISPER_MODEL)"], ["small", "small: quick on a laptop"], ["large-v3-turbo", "large-v3-turbo: most accurate, best with a GPU"], ["tiny", "tiny: fastest, rough"]]);
    var lang = sel(v.stt.language || "auto", [["auto", "Detect"], ["hi", "Hindi"], ["en", "English"], ["mr", "Marathi"], ["gu", "Gujarati"], ["ta", "Tamil"], ["te", "Telugu"], ["kn", "Kannada"], ["bn", "Bengali"], ["pa", "Punjabi"], ["or", "Odia"], ["ml", "Malayalam"]]);
    var readback = check0(v.readback !== false, "Read back actions and wait for \"yes\" (recommended: speech can be misheard)");
    var replies = check0(!!v.voice_replies, "Reply to WhatsApp and Telegram voice notes with a voice note too");
    var typed = check0(!!v.commands_in_text, "Also answer typed commands (\"read my alerts\") by rule, without AI");
    var paLang = inp(v.pa.language || "hi", "hi");
    var paUrl = inp(v.pa.url, "https://pa-gateway.local/announce (optional)");
    var paTok = inp(v.pa.token, "Bearer token (optional)", "password");
    var tryText = inp("Please wear your helmet.", "Text to hear");
    var tryLang = sel("en", [["en", "English"], ["hi", "Hindi"]]);
    function collect() {
      v.enabled = on.get(); v.stt.engine = stt.value; v.stt.model = model.value; v.stt.language = lang.value;
      v.readback = readback.get(); v.voice_replies = replies.get(); v.commands_in_text = typed.get();
      v.pa.language = paLang.value.trim() || "hi"; v.pa.url = paUrl.value.trim(); v.pa.token = paTok.value.trim();
      return v;
    }
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "Voice"), status, on.el,
        h("div", { class: "sub" }, "Free and on this server: speech is turned into text here and replies are spoken by a local voice. Nothing goes to a cloud speech service."),
        h("div", { class: "fgrid" },
          field("Speech to text", stt), field("Speech model", model, "A new model downloads the first time it is used."),
          field("Language people speak", lang, "Detect works for Hindi, English and Hinglish. Pick one for regional languages.")),
        readback.el, replies.el, typed.el,
        h("div", { class: "sub" }, "In the chat, press Voice once: the worker listens, answers aloud, and listens again until you press it again (or Esc). Commands answered by rules, no AI: \"status of conveyor 2\", \"acknowledge EV-0012\", \"who is on shift\", \"read my alerts\" (also in Hindi). Anything else goes to the worker. Voice can never start equipment."),
        h("div", { class: "inline-add" }, tryText, tryLang, h("button", { class: "btn", type: "button", onclick: function () {
          fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: tryText.value, language: tryLang.value }) })
            .then(function (r) { if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || r.status); }); return r.blob(); })
            .then(function (b) { return new Audio(URL.createObjectURL(b)).play(); }).catch(function (e) { toast("Could not speak: " + e.message, true); });
        } }, "Play"))),
      h("div", { class: "panel" }, h("h2", null, "PA announcements"),
        h("div", { class: "sub" }, "Workers and playbooks can make spoken announcements in the site's language. The audio is kept for 7 days at a link a PA system can play."),
        h("div", { class: "fgrid" }, field("Language", paLang, "hi or en"), field("PA system address", paUrl, "Gets {zone, text, language, audio_url} as JSON."), field("PA token", paTok))),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () { save("voice", collect()); } }, "Save voice settings")));
  }
  function check0(onv, label) { return check(onv, label); }

  // ── Playbooks and camera second opinions ──
  function playbooks(S, save) {
    var rows = h("div", { class: "rows" }, "Loading…");
    function load() {
      api("GET", "/api/playbooks").then(function (list) {
        rows.textContent = "";
        list.forEach(function (p) {
          rows.append(h("div", { class: "rowi" },
            h("div", { class: "grow" }, h("b", null, p.name), h("br"), h("small", null, p.about), h("br"),
              h("small", { class: "muted" }, "Starts on " + p.trigger.module + " alert \"" + p.trigger.alert + "\" · " + p.steps + " steps · " + (p.ai_steps ? p.ai_steps + " AI step, only when nobody answers" : "no AI") + (p.conflict ? " · the workflow \"" + p.conflict + "\" already handles this alert" : ""))),
            p.installed ? h("span", { class: "chip" }, "Installed") : h("button", { class: "btn", disabled: p.conflict ? "disabled" : null, onclick: function () {
              api("POST", "/api/playbooks/" + p.id + "/install").then(function () { toast("Installed: " + p.name); load(); }).catch(function (e) { toast(e.message, true); });
            } }, "Install")));
        });
      }).catch(function (e) { rows.textContent = e.message; });
    }
    load();
    var so = JSON.parse(JSON.stringify(S.second_opinion || {}));
    var eng = sel(so.engine || "off", [["off", "Off: use the camera's own score"], ["foundry", "Foundry site model (no AI model, free)"]]);
    var model = inp(so.foundry_model, "e.g. ppe-yolo-v3");
    var map = h("textarea", { rows: 4, placeholder: "no_helmet = ppe-yolo-v3\nguard_missing = guard-det-v1" }, Object.keys(so.models || {}).map(function (k) { return k + " = " + so.models[k]; }).join("\n"));
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "Playbooks"),
        h("div", { class: "sub" }, "Ready-made workflows for the most common Desk cases. They run on rules (ask, wait, escalate, record); the AI is used only for the unusual step. Install one, then adjust it in Workflows."),
        rows),
      h("div", { class: "panel" }, h("h2", null, "Second opinion on camera alerts"),
        h("div", { class: "sub" }, "Before people are called, a site model trained in VariPhi Foundry re-checks a live still from the alert's camera. Cheaper and faster than a general AI vision model, and trained on this site's cameras."),
        h("div", { class: "fgrid" }, field("Check with", eng), field("Default model", model, "Used for alert types not listed below."), field("Model per alert type", map, "One per line: alert = model"))),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        var m = {};
        map.value.split("\n").forEach(function (l) { var p = l.split("="); if (p.length === 2 && p[0].trim() && p[1].trim()) m[p[0].trim()] = p[1].trim(); });
        save("second_opinion", { engine: eng.value, foundry_model: model.value.trim(), models: m, min_confidence: so.min_confidence || 0.5 });
      } }, "Save second opinion")));
  }

  // ── Quality test ──
  function quality() {
    var box = h("div", { class: "rows" }, "Loading…"), detail = h("div");
    var poll = null;
    function show(id) {
      clearTimeout(poll);
      api("GET", "/api/quality/runs/" + id).then(function (r) {
        detail.textContent = "";
        var per = r.total ? r.usd / Math.max(1, r.results.length) : 0;
        detail.append(h("h3", null, "Run " + r.id + " · " + (r.passed || 0) + " of " + r.results.length + " right first time" + (r.status === "running" ? " (running, " + r.results.length + " of " + r.total + ")" : "") + " · US$" + Number(r.usd || 0).toFixed(3) + " (US$" + per.toFixed(4) + " per task)"));
        r.results.forEach(function (x) {
          detail.append(h("div", { class: "qrow" }, h("b", { class: x.pass ? "ok" : "bad" }, x.pass ? "✓" : "✗"),
            h("div", null, h("b", null, x.prompt), h("br"), h("small", null, x.answer || "(no answer)"), x.fails.length ? h("div", { class: "bad" }, x.fails.join(" · ")) : null),
            h("small", null, (x.tier || "") + " · US$" + Number(x.usd || 0).toFixed(4) + " · " + Math.round(x.ms / 100) / 10 + " s")));
        });
        if (r.status === "running") poll = setTimeout(function () { show(id); load(); }, 4000);
      });
    }
    function load() {
      api("GET", "/api/quality/runs").then(function (runs) {
        box.textContent = "";
        if (!runs.length) box.append(h("small", { class: "muted" }, "No test runs yet."));
        runs.forEach(function (r) {
          box.append(h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, (r.passed || 0) + " / " + r.total), " right first time · US$" + Number(r.usd || 0).toFixed(3), h("br"),
            h("small", null, new Date(r.at).toLocaleString() + " · " + (r.model || "") + " · " + r.status + (r.by_who ? " · by " + r.by_who : ""))),
            h("button", { class: "copy", onclick: function () { show(r.id); } }, "Open")));
        });
      });
    }
    load();
    return h("div", { class: "stack" }, h("div", { class: "panel" }, h("h2", null, "Quality test"),
      h("div", { class: "sub" }, "30 real tasks (questions, Desk work, follow-ups, briefings, SOPs, guardrails, voice commands) answered by the Brain worker on today's data. Nothing is sent or changed: actions are skipped. Run it after changing the model or the instructions, and compare right-first-time and cost per task with the last run."),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        api("POST", "/api/quality/runs", {}).then(function (r) { toast("Test run " + r.id + " started (" + r.total + " tasks)"); load(); show(r.id); }).catch(function (e) { toast(e.message, true); });
      } }, "Run the quality test")), box, detail));
  }

  // ── Documents (SOPs, manuals) for knowledge_search ──
  function documents() {
    var rows = h("div", { class: "rows" });
    var file = h("input", { type: "file", accept: ".pdf,.docx,.txt,.md" });
    var title = inp("", "Title (optional)");
    function load() {
      api("GET", "/api/knowledge").then(function (ds) {
        rows.textContent = "";
        if (!ds.length) rows.append(h("small", { class: "muted" }, "No documents yet. Add SOPs, permits and manuals; workers search them only when they need a procedure."));
        ds.forEach(function (d) {
          rows.append(h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, d.title), h("br"), h("small", null, d.passages + " passages · " + Math.round((d.chars || 0) / 1000) + "k characters · " + (d.added_by || "") + " · " + new Date(d.created_at).toLocaleDateString())),
            h("button", { class: "copy danger-t", onclick: function () { if (confirm("Remove " + d.title + "?")) api("DELETE", "/api/knowledge/" + d.id).then(load); } }, "Remove")));
        });
      }).catch(function (e) { rows.textContent = e.message; });
    }
    load();
    return h("div", { class: "panel" }, h("h2", null, "SOPs and manuals"),
      h("div", { class: "sub" }, "PDF, Word, text or Markdown. Split into passages and searched by keywords on this server, no AI. Adding a document with the same title replaces it."),
      h("form", { class: "inline-add", onsubmit: function (e) {
        e.preventDefault(); var f = file.files[0]; if (!f) return;
        if (f.size > 20 * 1024 * 1024) { toast("The file is over 20 MB", true); return; }
        fetch("/api/knowledge/file" + (title.value.trim() ? "?title=" + encodeURIComponent(title.value.trim()) : ""), { method: "POST", headers: { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(f.name) }, body: f })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
          .then(function (d) { toast("Added " + d.title + " (" + d.passages + " passages)"); file.value = ""; title.value = ""; load(); })
          .catch(function (x) { toast(x.message, true); });
      } }, file, title, h("button", { class: "btn primary", type: "submit" }, "Add document")),
      rows);
  }

  window.AFWExtras = { voice: voice, playbooks: playbooks, quality: quality, documents: documents };
})();
