/* Settings: model (Claude or any OpenAI-compatible model), channels, safety, connectors, users, plant knowledge. Admin only. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  var root = document.getElementById("settings");
  var tab = "model", S = null;
  var TABS = [["model", "Model"], ["channels", "Channels"], ["safety", "Safety & runner"], ["connectors", "Connected systems"], ["knowledge", "Plant knowledge"], ["users", "Users"]];

  function field(label, input, hint) { return h("label", { class: "fld" }, h("span", null, label), input, hint ? h("small", null, hint) : null); }
  function inp(value, ph, type) { return h("input", { type: type || "text", value: value == null ? "" : value, placeholder: ph || "" }); }
  function sw(on) { var b = h("button", { type: "button", class: "switch" + (on ? " on" : "") }); b.onclick = function () { b.classList.toggle("on"); }; return b; }
  function list(a) { return (a || []).join(", "); }
  function split(s) { return String(s).split(",").map(function (x) { return x.trim(); }).filter(Boolean); }

  function open() {
    root.textContent = "Loading settings…";
    api("GET", "/api/settings").then(function (s) { S = s; render(); }).catch(function (e) { root.textContent = e.message; });
  }
  function render() {
    root.textContent = "";
    root.append(h("div", null, h("h1", null, "Settings"), h("p", { class: "lead" }, "Saved on the server. Keys are stored encrypted and only shown masked.")),
      h("div", { class: "tabs" }, TABS.map(function (t) { return h("button", { class: "tab" + (tab === t[0] ? " on" : ""), onclick: function () { tab = t[0]; render(); } }, t[1]); })),
      ({ model: model, channels: channels, safety: safety, connectors: connectors, knowledge: knowledge, users: users })[tab]());
  }

  // ── Model ──
  function model() {
    var m = JSON.parse(JSON.stringify(S.model));
    var presets = S.presets;
    var wrap = h("div", { class: "stack" });
    function draw() {
      wrap.textContent = "";
      m.profiles.forEach(function (p, idx) {
        var pre = presets.filter(function (x) { return x.id === p.preset; })[0] || presets[presets.length - 2];
        var presetSel = h("select", null, presets.map(function (x) { return h("option", { value: x.id, selected: x.id === p.preset ? "selected" : null }, x.label); }));
        presetSel.onchange = function () { var x = presets.filter(function (y) { return y.id === presetSel.value; })[0]; p.preset = x.id; p.provider = x.provider; p.base_url = x.base_url; if (x.models.length) p.model = x.models[0]; draw(); };
        var base = inp(p.base_url, "https://…"); base.oninput = function () { p.base_url = base.value; };
        var key = inp(p.api_key, pre.needs_key ? "Paste the API key" : "Not needed", "password"); key.oninput = function () { p.api_key = key.value; };
        var dl = h("datalist", { id: "ml-" + idx }, (pre.models || []).map(function (x) { return h("option", { value: x }); }));
        var mod = inp(p.model, "Model name"); mod.setAttribute("list", "ml-" + idx); mod.oninput = function () { p.model = mod.value; };
        var id = inp(p.id, "short name"); id.oninput = function () { p.id = id.value.replace(/[^a-z0-9_-]/gi, "").toLowerCase(); };
        var result = h("div", { class: "cs" });
        var def = h("label", { class: "check" }, h("input", { type: "radio", name: "defp", checked: m.default_profile === p.id ? "checked" : null, onchange: function () { m.default_profile = p.id; } }), h("span", null, "Default for all workers"));
        wrap.append(h("div", { class: "panel" },
          h("div", { class: "row-h" }, h("h2", null, "Model profile"), def),
          h("div", { class: "fgrid" },
            field("Name", id, "Workers can pick it as name:model"),
            field("Provider", presetSel),
            p.provider === "offline" ? null : field("Model", h("span", { class: "inl" }, mod, dl), pre.id === "claude" ? "claude-sonnet-5-5 is a good default; claude-opus-5-5 for the Brain; claude-haiku-5-5 for cheap, fast jobs." : "Type the model name your provider uses."),
            p.provider === "offline" ? null : field("API key", key, p.api_key ? "Saved. Leave as is to keep it." : null),
            p.provider === "offline" || pre.id === "claude" ? null : field("Server address", base, pre.id === "ollama" ? "Ollama on this server: start it with the llm profile (see README)." : "OpenAI-compatible /v1 address")),
          p.provider === "offline" ? h("div", { class: "notice" }, "Offline: workers answer simple questions and run workflows, but can't reason. Good for testing.") : null,
          h("div", { class: "btns" },
            h("button", { class: "btn", type: "button", onclick: function () {
              result.textContent = "Testing…";
              api("POST", "/api/settings/model/test", { id: p.id, provider: p.provider, base_url: p.base_url, api_key: p.api_key, model: p.model }).then(function (r) {
                result.textContent = r.ok ? "✓ Works · replied “" + r.reply + "” in " + r.ms + " ms" + (r.models && r.models.length ? " · " + r.models.length + " models available" : "") : "✗ " + r.error;
                result.className = "cs " + (r.ok ? "okt" : "errt");
              });
            } }, "Test"),
            m.profiles.length > 1 ? h("button", { class: "btn danger", type: "button", onclick: function () { m.profiles.splice(idx, 1); if (m.default_profile === p.id) m.default_profile = m.profiles[0].id; draw(); } }, "Remove") : null),
          result));
      });
      wrap.append(h("div", { class: "btns" },
        h("button", { class: "btn", type: "button", onclick: function () { m.profiles.push({ id: "p" + (m.profiles.length + 1), preset: "claude", provider: "anthropic", base_url: "https://api.anthropic.com", api_key: "", model: "claude-haiku-5-5" }); draw(); } }, "+ Add another model"),
        h("button", { class: "btn primary", type: "button", onclick: function () {
          var ids = m.profiles.map(function (p) { return p.id; });
          if (ids.some(function (x, i) { return !x || ids.indexOf(x) !== i; })) return toast("Each profile needs its own name", true);
          save("model", m);
        } }, "Save model settings")),
        h("div", { class: "panel" }, h("h2", null, "Limits"), h("div", { class: "fgrid" },
          field("Longest reply (tokens)", (function () { var x = inp(m.max_tokens, "", "number"); x.oninput = function () { m.max_tokens = Number(x.value); }; return x; })()),
          field("Most tool steps per message", (function () { var x = inp(m.max_steps, "", "number"); x.oninput = function () { m.max_steps = Number(x.value); }; return x; })()))));
    }
    draw();
    return wrap;
  }

  // ── Channels ──
  function channels() {
    var c = JSON.parse(JSON.stringify(S.channels));
    var workers = (U().cfg().workers || []);
    function wsel(v, set) { var s = h("select", null, workers.map(function (w) { return h("option", { value: w.id, selected: w.id === v ? "selected" : null }, w.name); })); s.onchange = function () { set(s.value); }; return s; }
    function bind(o, k, ph, type) { var x = inp(o[k], ph, type); x.oninput = function () { o[k] = x.value; }; return x; }
    var openSw = sw(c.open);
    var conn = U().cfg();
    var contacts = h("div", { class: "rows" }, "Loading…");
    api("GET", "/api/contacts").then(function (list) {
      contacts.textContent = "";
      if (!list.length) contacts.append(h("small", { class: "muted" }, "Nobody has messaged yet. People appear here after their first message."));
      list.forEach(function (p) {
        contacts.append(h("div", { class: "rowi" }, h("span", { class: "chip" }, p.channel), h("div", { class: "grow" }, h("b", null, p.name || p.external_id), " ", h("small", { class: "mono" }, p.external_id)),
          wsel(p.worker_id, function (v) { api("PATCH", "/api/contacts/" + p.channel + "/" + encodeURIComponent(p.external_id), { worker_id: v }).then(function () { toast("Saved"); }); }),
          h("button", { class: "switch" + (p.allowed ? " on" : ""), "aria-label": "Allowed", onclick: function (e) { api("PATCH", "/api/contacts/" + p.channel + "/" + encodeURIComponent(p.external_id), { allowed: !p.allowed }).then(function () { p.allowed = !p.allowed; e.target.classList.toggle("on"); }); } })));
      });
    });
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "WhatsApp (Meta Cloud API)"),
        h("div", { class: "sub" }, "From your Meta app: WhatsApp → API setup. Webhook URL: your-domain/channels/whatsapp, verify token as below, subscribe to “messages”."),
        h("div", { class: "fgrid" },
          field("Access token", bind(c.whatsapp, "token", "System user token", "password")), field("Phone number ID", bind(c.whatsapp, "phone_id", "e.g. 106540352242922")),
          field("App secret", bind(c.whatsapp, "app_secret", "To check messages really come from Meta", "password")), field("Verify token", bind(c.whatsapp, "verify_token", "Any long random text", "password")),
          field("API version", bind(c.whatsapp, "graph_version", "v23.0")), field("Answered by", wsel(c.whatsapp.default_worker, function (v) { c.whatsapp.default_worker = v; })))),
      h("div", { class: "panel" }, h("h2", null, "Telegram"),
        h("div", { class: "sub" }, "Make a bot with @BotFather, paste its token, save, then press Connect. Needs this server on https."),
        h("div", { class: "fgrid" },
          field("Bot token", bind(c.telegram, "token", "123456:ABC…", "password")), field("Webhook secret", bind(c.telegram, "secret", "Any random text", "password")),
          field("Answered by", wsel(c.telegram.default_worker, function (v) { c.telegram.default_worker = v; }))),
        h("div", { class: "btns" }, h("button", { class: "btn", onclick: function () { api("POST", "/api/channels/telegram/setup", {}).then(function (r) { toast("Connected @" + r.bot); }).catch(function (e) { toast(e.message, true); }); } }, "Connect Telegram"))),
      h("div", { class: "panel" }, h("div", { class: "row-h" }, h("h2", null, "Let anyone message the workers"), openSw),
        h("div", { class: "sub" }, "Off (recommended): only people you allow below can chat. Outside chats can never change anything without an approval.")),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () { c.open = openSw.classList.contains("on"); save("channels", c); } }, "Save channels")),
      h("div", { class: "panel" }, h("h2", null, "People on WhatsApp and Telegram"), h("div", { class: "sub" }, "Allow a person, and choose which worker answers them."), contacts));
  }

  // ── Safety & runner ──
  function safety() {
    var s = JSON.parse(JSON.stringify(S.safety)), r = JSON.parse(JSON.stringify(S.runner));
    var extra = inp(list(s.extra_blocked_devices), "e.g. press.*, furnace.door.*");
    var apTools = inp(list((s.approvals || {}).tools), "Default: gate, close work order, workflow and worker changes");
    var apDev = inp(list((s.approvals || {}).devices), "Default: gate.*, pa.all*");
    var auto = sw(r.auto_run), review = sw(r.after_action_review);
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "Never allowed"),
        h("div", { class: "sub" }, "Conveyor, crane and power isolation are always blocked for every worker. You can add more; you cannot remove those."),
        h("div", { class: "chips" }, ["conveyor.*", "crane.*", "power.isolation.*"].map(function (d) { return h("span", { class: "chip mono" }, d); })),
        field("Also block", extra, "Device patterns, comma-separated")),
      h("div", { class: "panel" }, h("h2", null, "Needs a person to approve"),
        h("div", { class: "fgrid" }, field("Tools", apTools, "Tool names or patterns; empty = default"), field("Devices", apDev, "Device patterns; empty = default"))),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "Run workflows automatically"), h("div", { class: "sub" }, "When an alert arrives, the Brain runs the matching workflow at once.")), auto),
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "After-action review"), h("div", { class: "sub" }, "After each job, the Brain writes a short review and may propose a better workflow for you to accept.")), review)),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        save("safety", { extra_blocked_devices: split(extra.value), approvals: { tools: apTools.value.trim() ? split(apTools.value) : null, devices: apDev.value.trim() ? split(apDev.value) : null } })
          .then(function () { return save("runner", { auto_run: auto.classList.contains("on"), after_action_review: review.classList.contains("on") }); });
      } }, "Save")));
  }

  // ── Connected systems ──
  function connectors() {
    var box = h("div", { class: "stack" }, "Loading…");
    api("GET", "/api/brain/status").then(function (st) {
      box.textContent = "";
      box.append(
        h("div", { class: "panel" }, h("h2", null, "Plant modules"), h("div", { class: "sub" }, "Built in. Point each at your real system with its *_URL setting in .env (VMS_URL, HOME_ASSISTANT_URL, ERP_URL, PEOPLE_URL, SUMI_URL, TRAINING_URL)."),
          h("div", { class: "rows" }, st.groups.filter(function (g) { return g.id.indexOf("connector:") < 0; }).map(function (g) { return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, g.label)), h("small", null, g.tools + " tools" + (g.writes ? " · " + g.writes + " change things" : ""))); }))),
        h("div", { class: "panel" }, h("h2", null, "Other systems (OpenAPI or MCP)"),
          h("div", { class: "sub" }, "SAP, Maximo, HRMS, access control, any REST API with an OpenAPI file, or any MCP server. Add them in config/connectors.json on the server, then press Reload. Changes in outside systems always need approval."),
          h("div", { class: "rows" }, st.connectors.length ? st.connectors.map(function (c) {
            return h("div", { class: "rowi" }, h("span", { class: "dot " + (c.ok ? "ok" : "bad") }), h("div", { class: "grow" }, h("b", null, c.name + " "), h("small", { class: "mono" }, c.type + " · " + (c.url || "")), h("br"), h("small", null, c.ok ? c.tools + " tools" : c.error || "not connected")));
          }) : h("small", { class: "muted" }, "None yet. See config/connectors.example.json.")),
          h("div", { class: "btns" }, h("button", { class: "btn", onclick: function () { api("POST", "/api/connectors/reload", {}).then(function () { toast("Reloaded"); render(); }).catch(function (e) { toast(e.message, true); }); } }, "Reload connectors"))));
    }).catch(function (e) { box.textContent = e.message; });
    return box;
  }

  // ── Plant knowledge (shared memory) ──
  function knowledge() {
    var rows = h("div", { class: "rows" });
    var text = inp("", "e.g. Belt 2 fitter is Imran A., ext 214. Night shift starts 22:00."), kind = h("select", null, ["fact", "sop", "asset", "person", "lesson"].map(function (k) { return h("option", { value: k }, k); }));
    function load() {
      api("GET", "/api/memories?worker=*").then(function (ms) {
        rows.textContent = "";
        if (!ms.length) rows.append(h("small", { class: "muted" }, "Nothing yet. Workers add lessons here after incidents; you can add facts and SOPs."));
        ms.forEach(function (m) { rows.append(h("div", { class: "rowi" }, h("span", { class: "chip" }, m.kind), h("div", { class: "grow" }, m.text, h("br"), h("small", null, (m.created_by || m.source || "") + " · " + new Date(m.created_at).toLocaleString())), h("button", { class: "copy danger-t", onclick: function () { api("DELETE", "/api/memories/" + m.id).then(load); } }, "Forget"))); });
      });
    }
    load();
    return h("div", { class: "stack" }, h("div", { class: "panel" }, h("h2", null, "What every worker knows"),
      h("div", { class: "sub" }, "Assets, people, SOPs and lessons. Workers recall these when they are relevant."),
      h("form", { class: "inline-add", onsubmit: function (e) { e.preventDefault(); if (!text.value.trim()) return; api("POST", "/api/memories", { worker_id: "*", kind: kind.value, text: text.value.trim() }).then(function () { text.value = ""; load(); }); } }, kind, text, h("button", { class: "btn primary", type: "submit" }, "Add")),
      rows));
  }

  // ── Users ──
  function users() {
    var rows = h("div", { class: "rows" });
    var u = inp("", "username"), n = inp("", "Full name"), p = inp("", "Password (8+ characters)", "password"), r = h("select", null, h("option", { value: "operator" }, "Operator"), h("option", { value: "admin" }, "Admin"));
    function load() {
      api("GET", "/api/users").then(function (list) {
        rows.textContent = "";
        list.forEach(function (x) {
          rows.append(h("div", { class: "rowi" }, h("span", { class: "av" }, (x.name || x.username)[0].toUpperCase()), h("div", { class: "grow" }, h("b", null, x.name + " "), h("small", { class: "mono" }, x.username), h("br"), h("small", null, (x.role === "admin" ? "Admin" : "Operator") + (x.last_login ? " · last in " + new Date(x.last_login).toLocaleString() : ""))),
            h("button", { class: "copy", onclick: function () { var pw = prompt("New password for " + x.username + " (8+ characters)"); if (pw) api("PATCH", "/api/users/" + x.username, { role: x.role, password: pw }).then(function () { toast("Password changed"); }).catch(function (e) { toast(e.message, true); }); } }, "Reset password"),
            h("button", { class: "copy danger-t", onclick: function () { if (confirm("Remove " + x.username + "?")) api("DELETE", "/api/users/" + x.username).then(load).catch(function (e) { toast(e.message, true); }); } }, "Remove")));
        });
      }).catch(function (e) { rows.textContent = e.message; });
    }
    load();
    return h("div", { class: "stack" }, h("div", { class: "panel" }, h("h2", null, "Who can sign in"),
      h("div", { class: "sub" }, "Operators chat with workers and acknowledge jobs. Admins also approve actions, edit workers and change settings."),
      h("form", { class: "inline-add", onsubmit: function (e) { e.preventDefault(); api("POST", "/api/users", { username: u.value.trim(), name: n.value.trim() || undefined, password: p.value, role: r.value }).then(function () { u.value = n.value = p.value = ""; toast("User added"); load(); }).catch(function (x) { toast(x.message, true); }); } }, u, n, p, r, h("button", { class: "btn primary", type: "submit" }, "Add user")),
      rows));
  }

  function save(section, value) {
    return api("PUT", "/api/settings/" + section, value).then(function (s) { S = s; toast("Saved"); render(); U().engineRefresh(); }).catch(function (e) { toast(e.message, true); });
  }

  window.AFWSettings = { open: open };
})();
