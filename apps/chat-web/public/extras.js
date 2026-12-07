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
    function poll() {
      api("GET", "/api/voice/status").then(function (s) {
        if (!s.service.ok) { status.textContent = s.service.error; return; }
        var st = s.service.state || {};
        status.textContent = (s.service.ready ? "Ready" : "Getting ready: " + (st.whisper || "loading")) + " · speech model " + s.service.whisper_model + (s.service.gpu ? " on GPU" : " on CPU") +
          (s.service.indic ? " · IndicConformer installed" : "") + " · voices: " + (st.piper || "");
        if (!s.service.ready) setTimeout(poll, 5000);
      }).catch(function (e) { status.textContent = e.message; });
    }
    poll();
    var on = check(v.enabled !== false, "Voice on (the Voice button in the chat, WhatsApp and Telegram voice notes)");
    var stt = sel(v.stt.engine || "whisper", [["whisper", "Whisper"], ["indic", "IndicConformer (22 Indian languages; needs VOICE_WITH_INDIC=1)"]]);
    var model = sel(v.stt.model || "", [["", "As set on the server (WHISPER_MODEL)"], ["small", "small: quick on a laptop"], ["large-v3-turbo", "large-v3-turbo: most accurate, best with a GPU"], ["tiny", "tiny: fastest, rough"]]);
    var lang = sel(v.stt.language || "auto", [["auto", "Detect"], ["hi", "Hindi"], ["en", "English"], ["mr", "Marathi"], ["gu", "Gujarati"], ["ta", "Tamil"], ["te", "Telugu"], ["kn", "Kannada"], ["bn", "Bengali"], ["pa", "Punjabi"], ["or", "Odia"], ["ml", "Malayalam"]]);
    var readback = check(v.readback !== false, "Read back actions and wait for \"yes\" (recommended: speech can be misheard)");
    var replies = check(!!v.voice_replies, "Reply to WhatsApp and Telegram voice notes with a voice note too");
    var typed = check(!!v.commands_in_text, "Also answer typed commands (\"read my alerts\") by rule, without AI");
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

  // ── Channels and routing ──
  function channels() {
    var wrap = h("div", { class: "stack" }, "Loading…");
    var workers = [];
    function load() {
      Promise.all([api("GET", "/api/channels/overview"), api("GET", "/api/workers").catch(function () { return []; })]).then(function (x) { workers = x[1]; draw(x[0]); }).catch(function (e) { wrap.textContent = e.message; });
    }
    function draw(o) {
      wrap.textContent = "";
      var names = {}; o.endpoints.forEach(function (e) { names[e.id] = e.name; });
      var sent = {}; (o.today || []).forEach(function (t) { sent[t.endpoint] = sent[t.endpoint] || {}; sent[t.endpoint][t.status] = t.n; });
      // Integrations and what they deliver through
      wrap.append(h("div", { class: "panel" }, h("h2", null, "Integrations and their endpoints"),
        h("div", { class: "sub" }, "Connect integrations once in Settings → Integrations. Each brings endpoints: a SUMI agent or omni agent, a WhatsApp number, a Telegram bot, the PA voice. Routes below decide which carries each message."),
        h("div", { class: "rows" }, o.connectors.map(function (c) {
          var eps = o.endpoints.filter(function (e) { return e.connector === c.id && e.status !== "gone"; });
          return h("div", { class: "rowi" }, h("span", { class: "chip " + (c.ready ? "ok" : "warn") }, c.ready ? "Connected" : "Not set up"),
            c.fields ? h("button", { class: "copy", onclick: function () { connectForm(c); } }, c.ready ? "Change" : "Connect") : null,
            h("div", { class: "grow" }, h("b", null, c.name), h("br"), h("small", { class: "muted" }, "Channels: " + c.channels.map(function (k) { return o.channels[k] || k; }).join(", ")),
              eps.map(function (e) { var t = sent[e.id] || {}; return h("div", null, h("small", null, "• " + e.name + " · " + e.channels.map(function (k) { return o.channels[k] || k; }).join(", ") + (e.status === "draft" ? " · draft" : "") + (e.health === "down" ? " · last send failed: " + (e.health_note || "") : "") + (t.sent ? " · " + t.sent + " sent today" : ""), h("code", { class: "muted" }, "  " + e.id))); })));
        })),
        h("div", { class: "btns" }, h("button", { class: "btn", onclick: function (ev) { ev.target.textContent = "Refreshing…"; api("POST", "/api/channels/sync").then(load).catch(function (e) { toast(e.message, true); }); } }, "Refresh endpoints"))));
      // Connecting an integration that only needs settings: the form comes from the connector's own field list.
      var cform = h("div");
      function connectForm(c) {
        var vals = Object.assign({}, c.values || {}), inputs = {};
        cform.textContent = "";
        cform.append(h("div", { class: "panel" }, h("h2", null, "Connect " + c.name), c.help ? h("div", { class: "sub" }, c.help) : null,
          h("div", { class: "fgrid" }, c.fields.map(function (f) {
            var el = f.type === "lines" ? h("textarea", { rows: 3, placeholder: f.label }, vals[f.key] || "") : h("input", { type: f.secret ? "password" : "text", value: vals[f.key] || "", placeholder: f.secret && vals[f.key] ? "Saved. Leave as is to keep it." : "" });
            if (f.secret) el.setAttribute("autocomplete", "new-password");
            inputs[f.key] = el;
            return field(f.label + (f.required ? " *" : ""), el);
          })),
          h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
            var body = {}; Object.keys(inputs).forEach(function (k) { body[k] = inputs[k].value.trim(); });
            api("PUT", "/api/channels/connectors/" + c.id, body).then(function (o) {
              var now = o.connectors.filter(function (x) { return x.id === c.id; })[0];
              toast(now && now.ready ? c.name + " connected; its channels are ready" : "Saved. Fill the required fields to connect.", !(now && now.ready)); cform.textContent = ""; load();
            }).catch(function (e) { toast(e.message, true); });
          } }, "Save and connect"), h("button", { class: "btn", onclick: function () { cform.textContent = ""; } }, "Cancel"))));
        cform.scrollIntoView({ block: "nearest" });
      }
      wrap.append(cform);
      // Channels at a glance: what carries each one; one click sets up a missing one.
      wrap.append(h("div", { class: "panel" }, h("h2", null, "Channels"),
        h("div", { class: "sub" }, "Set up automatically: when a workflow change that needs a channel is approved, or when you ask a worker in chat (\"set up WhatsApp in Hindi\"), the platform uses an agent that already serves it or makes one through the integration."),
        h("div", { class: "rows" }, (o.status || []).map(function (st) {
          var ready = st.via.length > 0;
          return h("div", { class: "rowi" }, h("span", { class: "chip " + (ready ? "ok" : "warn") }, ready ? "Ready" : "Not set up"),
            h("div", { class: "grow" }, h("b", null, st.label), h("br"), h("small", { class: "muted" }, st.via.length ? "Through " + st.via.join(", then ") : st.can_make ? "An agent can be made through a connected integration" : "Connect an integration that offers it")),
            !ready && st.can_make ? h("button", { class: "btn small", onclick: function (ev) {
              ev.target.disabled = true; ev.target.textContent = "Setting up… (up to 30 s)";
              api("POST", "/api/channels/ensure", { channel: st.channel }).then(function (r) { toast(r.endpoint ? st.label + " goes through " + (r.name || r.endpoint) + (r.created ? " (made now)" : "") : r.note, !r.endpoint); load(); }).catch(function (e) { toast(e.message, true); load(); });
            } }, "Set up") : null);
        }))));
      // Routing table (advanced: set up automatically)
      var eps = o.endpoints.filter(function (e) { return e.status !== "gone"; });
      var rows = h("div", { class: "mdtable" }, h("table", null, h("thead", null, h("tr", null, ["Channel", "Only for", "Endpoints in order (first, then fallbacks)", ""].map(function (x) { return h("th", null, x); }))),
        h("tbody", null, o.routes.map(function (r) {
          var only = [r.language && "language " + r.language, r.purpose && "purpose " + r.purpose, r.zone && "zone " + r.zone, r.worker && "worker " + r.worker].filter(Boolean).join(", ") || "Everyone (default)";
          return h("tr", null, h("td", null, o.channels[r.channel] || r.channel), h("td", null, only + (r.enabled ? "" : " · off")),
            h("td", null, r.endpoints.map(function (e, i) { return (i ? " → " : "") + (names[e] || e); }).join("")),
            h("td", null, h("button", { class: "copy", onclick: function () { edit(r); } }, "Edit"), " ", h("button", { class: "copy danger-t", onclick: function () { if (confirm("Remove this route?")) api("DELETE", "/api/channels/routes/" + r.id).then(load); } }, "Remove")));
        }))));
      var form = h("div");
      function edit(r) {
        r = r || { channel: "whatsapp", endpoints: [] };
        var list = (r.endpoints || []).slice();
        var ch = h("select", null, Object.keys(o.channels).map(function (k) { return h("option", { value: k, selected: k === r.channel ? "selected" : null }, o.channels[k]); }));
        var lang = h("input", { type: "text", value: r.language || "", placeholder: "any" });
        var purpose = h("input", { type: "text", value: r.purpose || "", placeholder: "any (e.g. safety, ask, approval)" });
        var zone = h("input", { type: "text", value: r.zone || "", placeholder: "any" });
        var wk = h("select", null, [h("option", { value: "" }, "Any worker")].concat(workers.map(function (w) { return h("option", { value: w.id, selected: w.id === r.worker ? "selected" : null }, w.name); })));
        var chosen = h("div", { class: "rows" }), add = h("select");
        var on = h("input", { type: "checkbox", checked: r.enabled !== false ? "checked" : null });
        function fill() {
          chosen.textContent = "";
          list.forEach(function (id, i) {
            chosen.append(h("div", { class: "rowi" }, h("b", null, (i + 1) + ". "), h("span", { class: "grow" }, names[id] || id),
              i ? h("button", { class: "copy", type: "button", onclick: function () { list.splice(i - 1, 0, list.splice(i, 1)[0]); fill(); } }, "Up") : null,
              h("button", { class: "copy danger-t", type: "button", onclick: function () { list.splice(i, 1); fill(); } }, "Remove")));
          });
          if (!list.length) chosen.append(h("small", { class: "muted" }, "Add at least one endpoint."));
          add.textContent = "";
          add.append(h("option", { value: "" }, "+ Add an endpoint for " + (o.channels[ch.value] || ch.value) + "…"));
          eps.filter(function (e) { return e.channels.indexOf(ch.value) >= 0 && list.indexOf(e.id) < 0; }).forEach(function (e) { add.append(h("option", { value: e.id }, e.name)); });
        }
        add.onchange = function () { if (add.value) { list.push(add.value); fill(); } };
        ch.onchange = function () { list = list.filter(function (id) { var e = eps.filter(function (x) { return x.id === id; })[0]; return e && e.channels.indexOf(ch.value) >= 0; }); fill(); };
        fill();
        form.textContent = "";
        form.append(h("div", { class: "panel" }, h("h2", null, r.id ? "Change route" : "New route"),
          h("div", { class: "fgrid" }, field("Channel", ch), field("Worker", wk, "Any = the site default"), field("Language", lang, "e.g. hi; empty = any"), field("Purpose", purpose), field("Zone", zone)),
          h("b", null, "Endpoints, first choice first"), chosen, add,
          h("label", { class: "check" }, on, h("span", null, "Route on")),
          h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
            api("PUT", "/api/channels/routes", { id: r.id, channel: ch.value, language: lang.value.trim() || null, purpose: purpose.value.trim() || null, zone: zone.value.trim() || null, worker: wk.value || null, endpoints: list, enabled: on.checked })
              .then(function () { toast("Route saved"); form.textContent = ""; load(); }).catch(function (e) { toast(e.message, true); });
          } }, "Save route"), h("button", { class: "btn", onclick: function () { form.textContent = ""; } }, "Cancel"))));
        form.scrollIntoView({ block: "nearest" });
      }
      wrap.append(h("details", { class: "panel" }, h("summary", null, h("b", null, "Advanced: routing rules")),
        h("div", { class: "sub" }, "Made automatically; change them only for special cases (a different agent for one worker, zone or language). The most specific rule wins; if an endpoint refuses or is down, the next one is tried and the reason is logged."),
        rows, h("div", { class: "btns" }, h("button", { class: "btn", onclick: function () { edit(null); } }, "+ Add a rule")), form));
      // Make a shared agent (SUMI)
      var sumiOk = o.connectors.some(function (c) { return c.id === "sumi" && c.ready; });
      if (sumiOk) {
        var mch = h("select", null, ["call", "whatsapp", "sms", "email", "rcs"].map(function (k) { return h("option", { value: k }, o.channels[k] || k); }));
        var mlang = h("select", null, [["*", "Workers' own languages"], ["hi", "Hindi"], ["en", "English"], ["gu", "Gujarati"], ["mr", "Marathi"], ["ta", "Tamil"], ["te", "Telugu"], ["bn", "Bengali"], ["kn", "Kannada"]].map(function (l) { return h("option", { value: l[0] }, l[1]); }));
        var mg = h("select", null, [["", "Voice: any"], ["female", "Female voice"], ["male", "Male voice"]].map(function (g) { return h("option", { value: g[0] }, g[1]); }));
        var mb = h("button", { class: "btn primary" }, "Make agent");
        mb.onclick = function () {
          mb.disabled = true; mb.textContent = "Making… (up to 30 s)";
          api("POST", "/api/channels/provision", { connector: "sumi", channel: mch.value, language: mlang.value, gender: mg.value || undefined }).then(function (r) {
            toast(r.status === "published" ? "Agent ready: " + r.name + ". Add it to a route." : "Saved as a draft in SUMI: " + (r.note || ""), r.status !== "published"); load();
          }).catch(function (e) { toast(e.message, true); mb.disabled = false; mb.textContent = "Make agent"; });
        };
        wrap.append(h("div", { class: "panel" }, h("h2", null, "Make a shared SUMI agent"),
          h("div", { class: "sub" }, "One agent per channel and language serves every worker: it speaks as the worker that sends (name and persona are filled on each call or message). Then add it to a route."),
          h("div", { class: "inline-add" }, mch, mlang, mg, mb)));
      }
      // Try a route
      var tch = h("select", null, Object.keys(o.channels).map(function (k) { return h("option", { value: k }, o.channels[k]); }));
      var twk = h("select", null, [h("option", { value: "" }, "Any worker")].concat(workers.map(function (w) { return h("option", { value: w.id }, w.name); })));
      var tlang = h("input", { type: "text", placeholder: "language (optional)" }), tout = h("small", { class: "muted" });
      wrap.append(h("div", { class: "panel" }, h("h2", null, "Which endpoint would be used?"),
        h("div", { class: "inline-add" }, tch, twk, tlang, h("button", { class: "btn", onclick: function () {
          api("POST", "/api/channels/explain", { channel: tch.value, worker: twk.value || undefined, language: tlang.value.trim() || undefined }).then(function (r) {
            tout.textContent = r.note || ("Route: " + r.route + ". Tries: " + r.endpoints.map(function (e) { return e.name; }).join(" → "));
          });
        } }, "Check")), tout));
    }
    load();
    return wrap;
  }

  window.AFWExtras = { channels: channels, voice: voice, playbooks: playbooks, quality: quality, documents: documents };
})();
