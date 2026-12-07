/* Settings: model (Claude or any OpenAI-compatible model), channels, safety, connectors, users, enterprise knowledge. Admin only. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  var root = document.getElementById("settings");
  var tab = "model", S = null;
  var TABS = [["model", "Model"], ["agent", "Agent"], ["skills", "Skills"], ["steps", "Custom steps"], ["safety", "Safety & runner"], ["desk", "Desk"], ["integrations", "Integrations"], ["voice", "Voice"], ["playbooks", "Playbooks"], ["knowledge", "Enterprise knowledge"], ["quality", "Quality test"], ["users", "Users"]];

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
      ({ model: model, channels: channels, safety: safety, desk: desk, integrations: integrations, knowledge: knowledge, users: users,
        voice: function () { return window.AFWExtras.voice(S, save); }, playbooks: function () { return window.AFWExtras.playbooks(S, save); }, quality: function () { return window.AFWExtras.quality(); },
        agent: function () { return window.AFWAgentSettings.agent(S, save); }, skills: function () { return window.AFWAgentSettings.skills(); }, steps: function () { return window.AFWAgentSettings.steps(); } })[tab]());
  }

  // ── Model ──
  function model() {
    var m = JSON.parse(JSON.stringify(S.model));
    var presets = S.presets;
    var wrap = h("div", { class: "stack" });
    function draw() {
      wrap.textContent = "";
      m.profiles.forEach(function (p, idx) {
        // Older saves named each local server as its own provider; they are all "Local model" now.
        var local = presets.filter(function (x) { return x.servers; })[0];
        if (local && local.servers.some(function (v) { return v.id === p.preset; })) { p.server = p.preset; p.preset = local.id; }
        var pre = presets.filter(function (x) { return x.id === p.preset; })[0] || presets[presets.length - 2];
        var srv = pre.servers ? (pre.servers.filter(function (v) { return v.id === p.server; })[0] || pre.servers.filter(function (v) { return v.base_url === p.base_url; })[0] || pre.servers[0]) : null;
        if (srv) p.server = srv.id;
        var presetSel = h("select", null, presets.map(function (x) { return h("option", { value: x.id, selected: x.id === p.preset ? "selected" : null }, x.label); }));
        presetSel.onchange = function () { var x = presets.filter(function (y) { return y.id === presetSel.value; })[0]; p.preset = x.id; p.provider = x.provider; p.base_url = x.base_url; p.server = x.servers ? x.servers[0].id : undefined; if (x.models.length) p.model = x.models[0]; draw(); };
        var srvSel = srv ? h("select", null, pre.servers.map(function (v) { return h("option", { value: v.id, selected: v.id === srv.id ? "selected" : null }, v.label); })) : null;
        if (srvSel) srvSel.onchange = function () { var v = pre.servers.filter(function (y) { return y.id === srvSel.value; })[0]; p.server = v.id; p.base_url = v.base_url; p.model = v.models[0] || ""; p._live = null; draw(); };
        var base = inp(p.base_url, "https://…"); base.oninput = function () { p.base_url = base.value; };
        var key = inp(p.api_key, pre.needs_key ? "Paste the API key" : "Not needed", "password"); key.setAttribute("autocomplete", "new-password"); key.setAttribute("spellcheck", "false"); key.setAttribute("data-1p-ignore", ""); key.oninput = function () { p.api_key = key.value.trim(); };
        // Model: a dropdown of known models plus what this key can use; "Other…" to type one.
        var labels = pre.labels || {};
        var known = ((srv || pre).models || []).concat(p._live || []).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
        if (p.model && known.indexOf(p.model) < 0) known.push(p.model);
        var mod = inp(p.model, "Type the model name"); mod.oninput = function () { p.model = mod.value.trim(); };
        var msel = h("select", null, known.map(function (x) { return h("option", { value: x, selected: x === p.model ? "selected" : null }, labels[x] || x); }).concat([h("option", { value: "__other" }, "Other… (type a name)")]));
        mod.hidden = known.length > 0;
        msel.onchange = function () { if (msel.value === "__other") { mod.hidden = false; mod.value = ""; mod.focus(); } else { mod.hidden = true; p.model = msel.value; } };
        var loadBtn = h("button", { class: "copy", type: "button", onclick: function () {
          loadBtn.textContent = "Loading…";
          api("POST", "/api/settings/model/models", { id: p.id, provider: p.provider, base_url: p.base_url, api_key: p.api_key }).then(function (r) {
            if (r.error || !r.models.length) { loadBtn.textContent = "Load models"; U().toast(r.error ? "Could not list models: " + r.error : "The provider did not list any models; type the name.", true); return; }
            p._live = r.models.map(function (x) { return x.id || x; }); draw();
          });
        } }, "Load models");
        var dl = h("span", { class: "mpick" }, msel, loadBtn);
        var id = inp(p.id, "short name"); id.oninput = function () { p.id = id.value.replace(/[^a-z0-9_-]/gi, "").toLowerCase(); };
        // The last Test or download message survives a redraw of the panel.
        var result = h("div", { class: "cs" + (p._rc ? " " + p._rc : "") }, p._rt || "");
        new MutationObserver(function () { p._rt = result.textContent; p._rc = /okt|errt/.exec(result.className) ? /okt|errt/.exec(result.className)[0] : ""; }).observe(result, { childList: true, characterData: true, subtree: true, attributes: true });
        var def = h("label", { class: "check" }, h("input", { type: "radio", name: "defp", checked: m.default_profile === p.id ? "checked" : null, onchange: function () { m.default_profile = p.id; } }), h("span", null, "Default for all workers"));
        wrap.append(h("div", { class: "panel" },
          h("div", { class: "row-h" }, h("h2", null, "Model profile"), def),
          h("div", { class: "fgrid" },
            field("Name", id, "Workers can pick it as name:model"),
            field("Provider", presetSel),
            srvSel ? field("Runs on", srvSel) : null,
            p.provider === "offline" ? null : field("Model", h("span", { class: "mfield" }, dl, mod), srv ? "Download model puts it on " + (srv.id === "docker" || srv.id === "ollama-host" ? "this computer" : "the model server") + " (once). Each worker can use a different model (Edit worker → Model)." : (p._live ? p._live.length + " models available to this key. " : "Load models shows every model this key can use. ") + "Each worker can use a different one (Edit worker → Model)."),
            p.provider === "offline" || (srv && !pre.needs_key) || pre.id === "vgi" ? null : field("API key", key, p.api_key ? "Saved. Leave as is to keep it." : null),
            p.provider === "offline" || pre.id === "claude" || pre.id === "vgi" ? null : field("Server address", base, srv ? srv.hint : "OpenAI-compatible /v1 address")),
          p.provider === "offline" ? h("div", { class: "notice" }, "Offline: workers answer simple questions and run workflows, but can't reason. Good for testing.") : null,
          h("div", { class: "btns" },
            h("button", { class: "btn", type: "button", onclick: function () {
              result.textContent = "Testing…";
              api("POST", "/api/settings/model/test", { id: p.id, provider: p.provider, base_url: p.base_url, api_key: p.api_key, model: p.model }).then(function (r) {
                if (r.ok && r.models && r.models.length && !p._live) { p._live = r.models.map(function (x) { return x.id || x; }); setTimeout(draw, 1500); }
                result.textContent = r.ok ? "✓ Works · replied “" + r.reply + "” in " + r.ms + " ms" + (r.models && r.models.length ? " · " + r.models.length + " models available" : "") : "✗ " + r.error;
                result.className = "cs " + (r.ok ? "okt" : "errt");
              });
            } }, "Test"),
            srv && srv.id !== "vllm" ? (function () {
              // Local model: download it onto the model server (Docker Desktop or Ollama), with progress.
              var b = h("button", { class: "btn", type: "button" }, "Download model");
              function poll() {
                api("GET", "/api/settings/model/download?model=" + encodeURIComponent(p.model)).then(function (j) {
                  if (j.state === "downloading") {
                    result.className = "cs";
                    result.textContent = "Downloading " + (labels[p.model] || p.model).split(" · ")[0] + "… " + (j.total ? Math.floor(100 * j.done / j.total) + "% of " + (j.total / 1e9).toFixed(1) + " GB" : "starting");
                    setTimeout(poll, 2000);
                  } else if (j.state === "done") { result.className = "cs okt"; result.textContent = "✓ Downloaded. Press Test, then Save model settings."; b.disabled = false; }
                  else if (j.state === "error") { result.className = "cs errt"; result.textContent = "✗ " + j.error; b.disabled = false; }
                });
              }
              b.onclick = function () {
                b.disabled = true; result.className = "cs"; result.textContent = "Starting the download…";
                api("POST", "/api/settings/model/download", { base_url: p.base_url, model: p.model }).then(function () { poll(); }).catch(function (e) { b.disabled = false; result.className = "cs errt"; result.textContent = "✗ " + e.message; });
              };
              return b;
            })() : null,
            m.profiles.length > 1 ? h("button", { class: "btn danger", type: "button", onclick: function () { m.profiles.splice(idx, 1); if (m.default_profile === p.id) m.default_profile = m.profiles[0].id; draw(); } }, "Remove") : null),
          result));
      });
      // Background work: routine jobs nobody waits on, on a model of its own choosing — any profile, any model,
      // so a site can pair a small model for background with a large one for chat (Claude, VGI SLM, Ollama…).
      m.background = m.background || { enabled: true, model: "auto", escalate: true };
      m.background.workers = m.background.workers || {};
      var bg = m.background;
      function bgSplit(v) { v = String(v || ""); var i = v.indexOf(":"); var p = i > 0 ? m.profiles.filter(function (x) { return x.id === v.slice(0, i); })[0] : null; return p ? { profile: p.id, model: v.slice(i + 1) } : { profile: "", model: v }; }
      function modelsOf(pid) {
        var p = m.profiles.filter(function (x) { return x.id === pid; })[0]; if (!p) return [];
        var pre = presets.filter(function (x) { return x.id === p.preset; })[0] || { models: [] };
        var srv = pre.servers ? (pre.servers.filter(function (v) { return v.id === p.server; })[0] || pre.servers[0]) : null;
        return [p.model].concat((srv || pre).models || [], p._live || []).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
      }
      var mode = bg.enabled === false ? "off" : (!bg.model || bg.model === "auto") ? "auto" : "own";
      var cur = bgSplit(mode === "own" ? bg.model : "");
      var modeSel = h("select", null, h("option", { value: "own", selected: mode === "own" ? "selected" : null }, "Its own model (choose below)"),
        h("option", { value: "auto", selected: mode === "auto" ? "selected" : null }, "Automatic: the small model of the same family (Claude → Haiku), else the worker's model"),
        h("option", { value: "off", selected: mode === "off" ? "selected" : null }, "Off: each worker's own model"));
      var profSel = h("select", null, m.profiles.map(function (p) { return h("option", { value: p.id, selected: p.id === (cur.profile || m.default_profile) ? "selected" : null }, p.id + " · " + (p.preset || p.provider)); }));
      var modelSel = h("select"), modelTxt = inp(cur.model, "Type the model name, e.g. vgi-slm-4b or claude-haiku-5-5");
      function fillModels() {
        var list = modelsOf(profSel.value);
        modelSel.textContent = "";
        list.forEach(function (x) { modelSel.append(h("option", { value: x, selected: x === cur.model ? "selected" : null }, x)); });
        modelSel.append(h("option", { value: "__other", selected: cur.model && list.indexOf(cur.model) < 0 ? "selected" : null }, "Other… (type a name)"));
        modelTxt.hidden = modelSel.value !== "__other";
      }
      function sync() {
        bg.enabled = modeSel.value !== "off";
        var mod = modelSel.value === "__other" ? modelTxt.value.trim() : modelSel.value;
        bg.model = modeSel.value === "own" ? profSel.value + ":" + mod : "auto";
        own.hidden = modeSel.value !== "own";
      }
      fillModels();
      modeSel.onchange = sync; profSel.onchange = function () { cur.model = ""; fillModels(); sync(); };
      modelSel.onchange = function () { modelTxt.hidden = modelSel.value !== "__other"; if (!modelTxt.hidden) modelTxt.focus(); sync(); };
      modelTxt.oninput = sync;
      var bgRes = h("div", { class: "cs" });
      var testBtn = h("button", { class: "btn", type: "button", onclick: function () {
        var p = m.profiles.filter(function (x) { return x.id === profSel.value; })[0]; if (!p) return;
        bgRes.textContent = "Testing…"; bgRes.className = "cs";
        api("POST", "/api/settings/model/test", { id: p.id, provider: p.provider, base_url: p.base_url, api_key: p.api_key, model: modelSel.value === "__other" ? modelTxt.value.trim() : modelSel.value }).then(function (r) {
          bgRes.textContent = r.ok ? "✓ Works · replied “" + r.reply + "” in " + r.ms + " ms" : "✗ " + r.error; bgRes.className = "cs " + (r.ok ? "okt" : "errt");
        }).catch(function (e) { bgRes.textContent = "✗ " + e.message; bgRes.className = "cs errt"; });
      } }, "Test");
      var own = h("div", { class: "fgrid" }, field("Runs on", profSel, "Any model profile above, including a second local server just for background work."),
        field("Model", h("span", { class: "mfield" }, modelSel, modelTxt), "For example a 4B model for background and an 8B or Claude model for chat."), h("div", { class: "btns" }, testBtn, bgRes));
      own.hidden = mode !== "own";
      // Optional: a different background model for particular workers.
      var perBox = h("textarea", { rows: 3, placeholder: "One per line: worker id = profile:model\nfollowup = local:vgi-slm-4b" },
        Object.keys(bg.workers).map(function (k) { return k + " = " + bg.workers[k]; }).join("\n"));
      perBox.oninput = function () {
        var o = {}; perBox.value.split("\n").forEach(function (l) { var i = l.indexOf("="); if (i > 0 && l.slice(0, i).trim() && l.slice(i + 1).trim()) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
        bg.workers = o;
      };
      var esc = h("input", { type: "checkbox", checked: bg.escalate !== false ? "checked" : null });
      esc.onchange = function () { bg.escalate = esc.checked; };
      sync();
      wrap.append(h("div", { class: "panel" }, h("h2", null, "Background work"),
        h("div", { class: "sub" }, "Desk sessions, routines and briefings, follow-up replies and job reviews run on this model, separate from the chat model. People chatting with a worker always get the worker's own model."),
        h("div", { class: "fgrid" }, field("Background model", modeSel)), own,
        h("div", { class: "fgrid" }, field("Per worker (optional)", perBox, "Overrides the background model for these workers. Use the profile names above.")),
        h("label", { class: "check" }, esc, h("span", null, "If it fails or gets stuck, try once on the worker's own model"))));
      wrap.append(h("div", { class: "btns" },
        h("button", { class: "btn", type: "button", onclick: function () { m.profiles.push({ id: "p" + (m.profiles.length + 1), preset: "claude", provider: "anthropic", base_url: "https://api.anthropic.com", api_key: "", model: "claude-haiku-5-5" }); draw(); } }, "+ Add another model"),
        h("button", { class: "btn primary", type: "button", onclick: function () {
          var ids = m.profiles.map(function (p) { return p.id; });
          if (ids.some(function (x, i) { return !x || ids.indexOf(x) !== i; })) return toast("Each profile needs its own name", true);
          save("model", JSON.parse(JSON.stringify(m, function (k, v) { return k.charAt(0) === "_" ? undefined : v; })));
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

  // ── Desk: shifts, who asks whom, stand-ups, each worker's authority ──
  function desk() {
    var d = JSON.parse(JSON.stringify(S.desk || {}));
    var tz = inp(d.timezone || "Asia/Kolkata", "Asia/Kolkata"), max = inp(d.max_in_progress != null ? d.max_in_progress : 5, "5", "number");
    var lad = (d.ladder || []).map(function (r) { return r.channel + " " + Math.round((r.wait_s || 120) / 60); }).join(", ");
    var ladder = inp(lad, "whatsapp 2, call 3");
    var above = inp(Object.keys(d.role_above || {}).map(function (k) { return k + " > " + d.role_above[k]; }).join(", "), "shift_in_charge > supervisor, supervisor > ops_head");
    var manager = inp(d.manager || "ops_head", "ops_head"), approver = inp(d.approver || "", "same as the manager");
    var shifts = inp((d.shifts || []).map(function (x) { return x.name + " " + x.start + "-" + x.end; }).join(", "), "A 06:00-14:00, B 14:00-22:00, C 22:00-06:00");
    var handTo = inp(d.handover_to || "shift_in_charge", "shift_in_charge"), standup = inp(d.standup_at || "", "21:30", "time"), standTo = inp((d.standup_to || []).join(", "), "ops_head"), weekly = inp(d.weekly_day || "Mon", "Mon");
    var merge = inp(d.merge_minutes != null ? d.merge_minutes : 30, "30", "number");
    var on = sw(d.enabled !== false), tell = sw(d.tell_manager !== false);
    var auth = d.authority || {}, rows = h("div", { class: "stack" });
    var workers = ["*"].concat((U().cfg().workers || []).map(function (w) { return w.id; }));
    var boxes = {};
    workers.forEach(function (id) {
      var a = auth[id] || {};
      boxes[id] = { tell: inp(list(a.tell), "e.g. vms_device_command"), ask: inp(list(a.ask), "e.g. vms_ptz_goto, erp__*"), never: inp(list(a.never), "e.g. channels_send") };
      rows.append(h("div", { class: "panel subtle" }, h("b", null, id === "*" ? "Every worker" : (U().cfg().workers.filter(function (w) { return w.id === id; })[0] || {}).name || id),
        h("div", { class: "fgrid" }, field("Does, then tells the manager", boxes[id].tell), field("Asks a person first", boxes[id].ask), field("Never", boxes[id].never))));
    });
    function list(x) { return (x || []).join(", "); }
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "How workers work their desk"),
        h("div", { class: "sub" }, "Each worker picks its most urgent case, asks people what it needs and moves on while it waits. Answers on WhatsApp, Telegram, a SUMI call or the Desk bring the case back."),
        h("div", { class: "rowi" }, on, h("span", null, "Work loop on (needs a model; without one, cases wait in the Desk for a person)")),
        h("div", { class: "fgrid" }, field("Cases in progress per worker", max), field("Site time zone", tz), field("Same alert within (minutes) joins the open case", merge))),
      h("div", { class: "panel" }, h("h2", null, "Asking people"),
        h("div", { class: "sub" }, "When nobody answers, the question moves on: each step is a channel and how many minutes to wait. Then the person above."),
        h("div", { class: "fgrid" }, field("Ladder", ladder, "channel minutes, in order: whatsapp, telegram, call, email"), field("Who is above whom", above, "role > role above"),
          field("Manager to tell (role or name)", manager), field("Approves worker actions", approver, "role or name; empty = the manager")),
        h("div", { class: "rowi" }, tell, h("span", null, "Tell the manager at once about blocked cases, declines and missed answers"))),
      h("div", { class: "panel" }, h("h2", null, "Shifts, handovers and stand-ups"),
        h("div", { class: "fgrid" }, field("Shifts", shifts, "name start-end; a person's shift in People can be a name or hours"), field("Handover note goes to", handTo, "at each shift end, the person on duty"),
          field("Daily stand-up at", standup), field("Stand-up goes to", standTo, "roles or names"), field("Weekly report on", weekly, "Mon … Sun, at the stand-up time"))),
      h("div", { class: "panel" }, h("h2", null, "Authority"), h("div", { class: "sub" }, "By tool name (* allowed). Checked in code before every action. Conveyors, cranes and power stay with people whatever is set here."), rows),
      h("div", { class: "factions" }, h("button", { class: "btn primary", onclick: function () {
        var out = Object.assign({}, d, { enabled: on.classList.contains("on"), tell_manager: tell.classList.contains("on"), timezone: tz.value.trim() || "Asia/Kolkata",
          max_in_progress: Number(max.value) || 5, merge_minutes: Number(merge.value) || 30, manager: manager.value.trim() || "ops_head", approver: approver.value.trim() || undefined,
          handover_to: handTo.value.trim() || "shift_in_charge", standup_at: standup.value || "", standup_to: split(standTo.value), weekly_day: weekly.value.trim() || "Mon" });
        out.ladder = split(ladder.value).map(function (x) { var p = x.split(/\s+/); return { channel: p[0], wait_s: Math.max(1, Number(p[1]) || 2) * 60 }; });
        out.role_above = {}; split(above.value).forEach(function (x) { var p = x.split(">"); if (p.length === 2) out.role_above[p[0].trim()] = p[1].trim(); });
        out.shifts = split(shifts.value).map(function (x) { var m = x.match(/^(\S+)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/); return m ? { name: m[1], start: m[2], end: m[3] } : null; }).filter(Boolean);
        out.authority = {}; Object.keys(boxes).forEach(function (id) { var a = { tell: split(boxes[id].tell.value), ask: split(boxes[id].ask.value), never: split(boxes[id].never.value) }; if (a.tell.length || a.ask.length || a.never.length) out.authority[id] = a; });
        save("desk", out);
      } }, "Save")));
  }

  // ── Safety & runner ──
  var ACTIONS = [
    ["home_assistant", "Switch devices (siren, beacon, lights)", "auto"], ["vms", "VMS: PA, siren, snapshots", "auto"], ["vms__vmsGate", "Open or close gates", "ask"],
    ["channels", "Send WhatsApp, Telegram, calls, email", "auto"], ["followups", "Start or close follow-ups", "auto"], ["people", "Assign jobs to people", "auto"],
    ["erp", "Create work orders", "auto"], ["erp__erpCloseWorkOrder", "Close work orders", "ask"], ["training", "Send clips and feedback to model training", "auto"],
    ["workflow_start", "Start a workflow by chat", "ask"], ["workers", "Create or change workers", "ask"],
    ["connectors", "Change data in outside systems (SAP, Oracle…)", "ask"], ["routines", "Create routines", "auto"], ["memory", "Remember things", "auto"]
  ];
  function safety() {
    var s = JSON.parse(JSON.stringify(S.safety)), r = JSON.parse(JSON.stringify(S.runner));
    var policy = s.policy || {};
    var extra = inp(list(s.extra_blocked_devices), "e.g. press.*, furnace.door.*");
    var stopOn = sw((s.allow_stop || []).length > 0);
    var stopList = inp(list((s.allow_stop || []).length ? s.allow_stop : ["conveyor.*"]), "conveyor.*");
    var auto = sw(r.auto_run), review = sw(r.after_action_review);
    var selects = {};
    var rows = ACTIONS.map(function (a) {
      var cur = policy[a[0]] || (a[0] === "connectors" ? null : null) || "";
      var sel = h("select", null, [["", "Default (" + (a[2] === "ask" ? "ask a person" : "automatic") + ")"], ["auto", "Automatic"], ["ask", "Ask a person"], ["never", "Never"]].map(function (o) { return h("option", { value: o[0], selected: cur === o[0] ? "selected" : null }, o[1]); }));
      selects[a[0]] = sel;
      return h("div", { class: "rowi" }, h("div", { class: "grow" }, a[1]), sel);
    });
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "What AI workers may do on their own"),
        h("div", { class: "sub" }, "Automatic = they just do it and it is logged. Ask a person = an Approve card appears. Never = refused. Anything asked from WhatsApp or Telegram that changes something always waits for a person."),
        h("div", { class: "rows policy" }, rows)),
      h("div", { class: "panel" }, h("h2", null, "Never allowed"),
        h("div", { class: "sub" }, "Conveyor, crane and power isolation are blocked for every worker. You can add more; you cannot remove those."),
        h("div", { class: "chips" }, ["conveyor.*", "crane.*", "power.isolation.*"].map(function (d) { return h("span", { class: "chip mono" }, d); })),
        field("Also block", extra, "Device patterns, comma-separated")),
      h("div", { class: "panel stopbox" },
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "Allow AI to STOP these devices"), h("div", { class: "sub" }, "Lets a workflow (and the Brain) stop or switch off a blocked device in an emergency, e.g. stop the belt when a person is in the danger zone. Starting or restarting stays a person's job, always. Leave off if a safety PLC already stops it.")), stopOn),
        field("Devices the AI may stop", stopList, "Patterns, e.g. conveyor.*  (cranes and power isolation are not recommended)")),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "Run workflows automatically"), h("div", { class: "sub" }, "When an alert arrives, the Brain runs the matching workflow at once.")), auto),
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "After-action review"), h("div", { class: "sub" }, "After each job, the Brain writes a short review and may propose a better workflow for you to accept.")), review)),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        var pol = {}; Object.keys(selects).forEach(function (k) { if (selects[k].value) pol[k] = selects[k].value; });
        var allowStop = stopOn.classList.contains("on") ? split(stopList.value).filter(function (p) { return !/^(power|crane)/.test(p) || confirm("Allow AI to stop " + p + "? This is not recommended."); }) : [];
        save("safety", { extra_blocked_devices: split(extra.value), approvals: s.approvals || { tools: null, devices: null }, allow_stop: allowStop, policy: pol })
          .then(function () { return save("runner", { auto_run: auto.classList.contains("on"), after_action_review: review.classList.contains("on") }); });
      } }, "Save")));
  }

  // ── Integrations ──
  function logo(c) {
    if (!c.logo) return h("span", { class: "clogo blank" }, (c.vendor || c.name || "?").slice(0, 1));
    return h("span", { class: "clogo" }, h("img", { src: c.logo, alt: "", loading: "lazy" }));
  }
  var SU = null; // SUMI status for the Integrations screen
  var VS = null; // VariPhi Vision VMS status
  var VI = null; // VIOT status
  var VF = null; // VariPhi Foundry status
  var VARIPHI = [
    { id: "vms", name: "VariPhi Vision VMS", logo: "/brand/logo.svg", summary: "Cameras, AI events and alerts, live stills, smart search of recorded video, PTZ presets, sirens and lights, evidence. New VMS alerts start jobs." },
    { id: "sumi", name: "SUMI", logo: "/static/logo-sumi.png", summary: "Talks to people for your workers: phone calls in Hindi, Gujarati, Tamil, English and more, WhatsApp and email. Reports back what they said." },
    { id: "foundry", name: "VariPhi Foundry", logo: "/brand/logo.svg", summary: "Your own AI models: datasets, trainings, detection models and number-plate reading. Workers check cameras with site models, follow trainings and start them with approval." },
    { id: "viot", name: "VIOT asset telemetry", logo: "/static/logo-viot.png", wide: true, vendor: "Virtuoso NetSoft", summary: "Live and past readings from your devices and assets, their details and alarms. Active VIOT alarms start jobs; workflows can read any value." }
  ];

  // VariPhi Foundry setup: sign in with a Foundry user → Check → Save.
  function foundryForm(onDone) {
    api("GET", "/api/settings").then(function (all) {
      var c = Object.assign({ auth: "login", notify_trainings: true }, all.foundry || {});
      var url = inp(c.url, "https://a4000-clearml.vgiskill.com/ml");
      var user = inp(c.username, "Foundry user name"); user.setAttribute("autocomplete", "off");
      var pass = inp(c.password, "Password", "password"); pass.setAttribute("autocomplete", "new-password");
      var tell = h("label", { class: "rowi" }, h("input", { type: "checkbox", checked: c.notify_trainings !== false ? "checked" : null }), " Note finished and failed trainings on the Desk");
      var res = h("div", { class: "cs" });
      function body() { return { url: url.value.trim(), auth: "login", username: user.value.trim(), password: pass.value, notify_trainings: tell.querySelector("input").checked }; }
      function check() {
        res.className = "cs"; res.textContent = "Checking…";
        return api("POST", "/api/integrations/foundry/test", body()).then(function (r) {
          if (!r.ok) { res.className = "cs errt"; res.textContent = "✗ " + r.error; return; }
          res.className = "cs okt";
          res.textContent = "✓ Connected as " + r.user + (r.role ? " (" + r.role + ")" : "") + " · " + r.datasets + " datasets · " + r.trainings + " trainings" + (r.device ? " · " + r.device.toUpperCase() : "");
        }).catch(function (e) { res.className = "cs errt"; res.textContent = "✗ " + e.message; });
      }
      var ov = overlay("VariPhi Foundry", "VariPhi's model platform: datasets, trainings, detection models, number-plate OCR and exports. Workers can check a camera with your own model, read plates, follow trainings and start one when a person approves.", h("div", { class: "stack" },
        h("ol", { class: "steps" },
          h("li", null, "In Foundry, an admin adds a user for the workers (Settings → Users & access) with the pages they need: datasets, training, inference, ocr, models."),
          h("li", null, "Enter that user below, press Check, then Save. Leave the address empty for the VariPhi Foundry server."),
          h("li", null, "Starting or stopping a training uses the GPU, so it always waits for a person's approval.")),
        h("div", { class: "fgrid" }, field("Foundry address", url), h("span")),
        h("div", { class: "fgrid" }, field("User name", user), field("Password", pass, c.password ? "Saved. Leave as is to keep it." : null)),
        tell, h("div", { class: "rowi" }, h("button", { class: "btn", type: "button", onclick: check }, "Check")), res,
        h("div", { class: "factions" },
          h("button", { class: "btn primary", type: "button", onclick: function () {
            api("PUT", "/api/integrations/foundry", body()).then(function (st) { VF = st; toast("VariPhi Foundry is on · workers can use your models now"); ov.remove(); onDone && onDone(); }).catch(function (e) { toast(e.message, true); });
          } }, "Save"),
          h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
      if (c.username) check();
    });
  }

  // VIOT setup: address → sign in with a VIOT user (or a token) → Check → Save.
  function viotForm(onDone) {
    api("GET", "/api/settings").then(function (all) {
      var c = Object.assign({ auth: "login", alarms_to_jobs: true }, all.viot || {});
      var url = inp(c.url, "https://viot.virtuosonetsoft.com");
      var mode = h("select", null, [["login", "VIOT user name and password"], ["token", "Access token"]].map(function (o) { return h("option", { value: o[0], selected: c.auth === o[0] ? "selected" : null }, o[1]); }));
      var user = inp(c.username, "e.g. ai-worker@yourcompany.com"); user.setAttribute("autocomplete", "off");
      var pass = inp(c.password, "VIOT password", "password"); pass.setAttribute("autocomplete", "new-password");
      var tok = inp(c.token, "Token", "password"); tok.setAttribute("autocomplete", "new-password");
      var jobs = h("label", { class: "rowi" }, h("input", { type: "checkbox", checked: c.alarms_to_jobs !== false ? "checked" : null }), " Active VIOT alarms start jobs for the workers");
      var loginBox = h("div", { class: "fgrid" }, field("User name", user, "A VIOT user that can see the devices"), field("Password", pass, c.password ? "Saved. Leave as is to keep it." : null));
      var tokBox = h("div", { class: "fgrid" }, field("Access token", tok, c.token ? "Saved. Leave as is to keep it." : "Tokens expire; a user name and password keeps working"));
      function shown() { loginBox.style.display = mode.value === "login" ? "" : "none"; tokBox.style.display = mode.value === "token" ? "" : "none"; }
      mode.onchange = shown; shown();
      var res = h("div", { class: "cs" });
      function body() { return { url: url.value.trim(), auth: mode.value, username: user.value.trim(), password: pass.value, token: tok.value.trim(), alarms_to_jobs: jobs.querySelector("input").checked }; }
      function check() {
        res.className = "cs"; res.textContent = "Checking…";
        return api("POST", "/api/integrations/viot/test", body()).then(function (r) {
          if (!r.ok) { res.className = "cs errt"; res.textContent = "✗ " + r.error; return; }
          res.className = "cs okt";
          res.textContent = "✓ Connected" + (r.user ? " as " + r.user : "") + (r.devices != null ? " · " + r.devices + " devices" : "") + (r.assets != null ? " · " + r.assets + " assets" : "");
        }).catch(function (e) { res.className = "cs errt"; res.textContent = "✗ " + e.message; });
      }
      var ov = overlay("VIOT asset telemetry", "Virtuoso NetSoft's asset telemetry, powered by VariPhi. Workers read live and past values, see device details, and handle alarms; workflows can read any value.", h("div", { class: "stack" },
        h("ol", { class: "steps" },
          h("li", null, "In VIOT, an admin adds a user for the workers (a tenant or customer user that can see the devices)."),
          h("li", null, "Enter that user below, press Check, then Save. Leave the address empty for viot.virtuosonetsoft.com."),
          h("li", null, "Workers can then read devices and assets, and each new active alarm starts the matching workflow (the alarm type becomes the alert).")),
        h("div", { class: "fgrid" }, field("VIOT address", url), field("Sign in with", mode)),
        loginBox, tokBox, jobs,
        h("div", { class: "rowi" }, h("button", { class: "btn", type: "button", onclick: check }, "Check")), res,
        h("div", { class: "factions" },
          h("button", { class: "btn primary", type: "button", onclick: function () {
            api("PUT", "/api/integrations/viot", body()).then(function (st) { VI = st; toast("VIOT is on · workers can read your devices now"); ov.remove(); onDone && onDone(); }).catch(function (e) { toast(e.message, true); });
          } }, "Save"),
          h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
      if (c.username || c.token) check();
    });
  }

  // VariPhi Vision VMS setup: address → sign in with a VMS user (or a token) → Check → Save.
  function vmsForm(onDone) {
    api("GET", "/api/settings").then(function (all) {
      var c = Object.assign({ auth: "login", alerts_to_jobs: true }, all.vision_vms || {});
      var url = inp(c.url, "https://vms.yoursite.local");
      var mode = h("select", null, [["login", "VMS user name and password"], ["token", "Access token"], ["none", "No sign-in (VMS in dev mode)"]].map(function (o) {
        return h("option", { value: o[0], selected: c.auth === o[0] ? "selected" : null }, o[1]); }));
      var user = inp(c.username, "e.g. ai-worker"); user.setAttribute("autocomplete", "off");
      var pass = inp(c.password, "VMS password", "password"); pass.setAttribute("autocomplete", "new-password");
      var tok = inp(c.token, "Bearer token from the VMS", "password"); tok.setAttribute("autocomplete", "new-password");
      var jobs = h("label", { class: "rowi" }, h("input", { type: "checkbox", checked: c.alerts_to_jobs !== false ? "checked" : null }), " New VMS alerts start jobs for the workers");
      var loginBox = h("div", { class: "fgrid" }, field("User name", user, "A VMS user with the operator role"), field("Password", pass, c.password ? "Saved. Leave as is to keep it." : null));
      var tokBox = h("div", { class: "fgrid" }, field("Access token", tok, c.token ? "Saved. Leave as is to keep it." : "Tokens from the VMS sign-in expire; a user name and password keeps working"));
      function shown() { loginBox.style.display = mode.value === "login" ? "" : "none"; tokBox.style.display = mode.value === "token" ? "" : "none"; }
      mode.onchange = shown; shown();
      var res = h("div", { class: "cs" });
      function body() { return { url: url.value.trim(), auth: mode.value, username: user.value.trim(), password: pass.value, token: tok.value.trim(), alerts_to_jobs: jobs.querySelector("input").checked }; }
      function check() {
        if (!url.value.trim()) return toast("Enter the VMS address", true);
        res.className = "cs"; res.textContent = "Checking…";
        return api("POST", "/api/integrations/vision-vms/test", body()).then(function (r) {
          if (!r.ok) { res.className = "cs errt"; res.textContent = "✗ " + r.error; return; }
          res.className = "cs okt";
          res.textContent = "✓ Connected" + (r.user ? " as " + r.user : "") + (r.role ? " (" + r.role + ")" : "") + " · " + r.cameras + " cameras" + (r.version ? " · VMS " + r.version : "");
        }).catch(function (e) { res.className = "cs errt"; res.textContent = "✗ " + e.message; });
      }
      var steps = h("ol", { class: "steps" },
        h("li", null, "In the VMS, an admin adds a user for the workers (Users → Add, role operator). Operators can see cameras, acknowledge alerts and use devices."),
        h("li", null, "Enter the VMS address and that user below, press Check, then Save."),
        h("li", null, "Workers can then look at cameras, search video, handle alerts and sound sirens on their device list. New alerts start the matching workflow."));
      var ov = overlay("VariPhi Vision VMS", "Your cameras and their AI, for the workers: live stills, AI events, alerts, smart search, PTZ and devices. Conveyors, cranes and power stay with people.", h("div", { class: "stack" },
        steps,
        h("div", { class: "fgrid" }, field("VMS address", url), field("Sign in with", mode)),
        loginBox, tokBox, jobs,
        h("div", { class: "rowi" }, h("button", { class: "btn", type: "button", onclick: check }, "Check")), res,
        h("div", { class: "factions" },
          h("button", { class: "btn primary", type: "button", onclick: function () {
            if (!url.value.trim()) return toast("Enter the VMS address", true);
            api("PUT", "/api/integrations/vision-vms", body()).then(function (st) { VS = st; toast("VariPhi Vision VMS is on · workers can use the cameras now"); ov.remove(); onDone && onDone(); }).catch(function (e) { toast(e.message, true); });
          } }, "Save"),
          h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
      if (c.url) check();
    });
  }

  // SUMI setup: API key → pick the call agent (and the omni agent for WhatsApp/email) → Save → try a call.
  function sumiForm(onDone) {
    api("GET", "/api/settings").then(function (all) {
      var c = Object.assign({}, all.sumi || {});
      var key = inp(c.api_key, "vp_live_… from platform.convophi.com", "password"); key.setAttribute("autocomplete", "new-password");
      var ws = inp(c.workspace_id, "Optional: workspace ID (default workspace if empty)");
      var base = inp(c.base_url, "https://api.platform.convophi.com/api/external/v1");
      var cc = inp(c.country_code || "91", "91");
      var agentSel = h("select", null, c.agent_id ? h("option", { value: c.agent_id }, c.agent_name || c.agent_id) : h("option", { value: "" }, "Check the key to list agents"));
      var omniSel = h("select", null, h("option", { value: "" }, "None (calls only)"), c.omni_agent_id ? h("option", { value: c.omni_agent_id, selected: "selected" }, c.omni_agent_id) : null);
      var res = h("div", { class: "cs" }), callRes = h("div", { class: "cs" });
      function body() { return { api_key: key.value.trim(), workspace_id: ws.value.trim(), base_url: base.value.trim() || undefined, country_code: cc.value.trim() || "91",
        agent_id: agentSel.value, agent_name: agentSel.value ? (agentSel.options[agentSel.selectedIndex].getAttribute("data-name") || agentSel.options[agentSel.selectedIndex].text) : "", omni_agent_id: omniSel.value }; }
      function check() {
        res.className = "cs"; res.textContent = "Checking the key…";
        return api("POST", "/api/integrations/sumi/test", body()).then(function (r) {
          if (!r.ok) { res.className = "cs errt"; res.textContent = "✗ " + r.error; return; }
          var keepA = agentSel.value, keepO = omniSel.value;
          agentSel.textContent = ""; omniSel.textContent = ""; omniSel.append(h("option", { value: "" }, "None (calls only)"));
          if (!r.agents.length) agentSel.append(h("option", { value: "" }, "No agents yet: make one in platform.convophi.com"));
          r.agents.forEach(function (a) {
            agentSel.append(h("option", { value: a.id, "data-name": a.name, selected: a.id === keepA ? "selected" : null }, a.name + (a.language ? " (" + a.language + ")" : "")));
            omniSel.append(h("option", { value: a.id, selected: a.id === keepO ? "selected" : null }, a.name));
          });
          res.className = "cs okt";
          res.textContent = "✓ Key works" + (r.organisation ? " · " + r.organisation : "") + (r.workspace ? " · " + r.workspace : "") + " · " + r.agents.length + " agents. Pick the call agent, then Save.";
        });
      }
      var to = inp("", "Your name from People, or a phone number (+91…)");
      var steps = h("ol", { class: "steps" },
        h("li", null, "Sign in to ", h("a", { href: "https://platform.convophi.com/", target: "_blank", rel: "noopener" }, "platform.convophi.com"), " as an admin and open Govern → PartnerAPI."),
        h("li", null, "Create API key: name it e.g. VariPhi Workers, access level Custom with calls.operate, calls.listen, dash.view, agents.view, agents.edit and agents.publish (so workers can have their own agents), and omni.operate for WhatsApp and email. Copy the key: it is shown once."),
        h("li", null, "Paste it below, press Check key and Save. Then make the shared agent below, or pick one you already have. Each worker can get its own agent in Edit worker → SUMI."));
      var ov = overlay("SUMI by VariPhi", "SUMI calls people for your workers and talks to them in their language, then reports what they said. Workers use it for alerts, follow-ups and escalations; every call follows the approval rules.", h("div", { class: "stack" },
        
        steps,
        h("div", { class: "fgrid" }, field("API key", key, c.api_key ? "Saved. Leave as is to keep it." : null), h("div", { class: "rowi" }, h("button", { class: "btn", type: "button", onclick: check }, "Check key"))),
        h("div", { class: "fgrid" }, field("Shared call agent", agentSel, "Used by workers without their own agent"), field("WhatsApp and email", omniSel, "An omni agent, if you have one")),
        h("details", null, h("summary", null, "Advanced"), h("div", { class: "fgrid" }, field("Workspace ID", ws), field("Country code for 10-digit numbers", cc), field("API address", base))),
        res,
        h("div", { class: "panel subtle" }, h("b", null, "Results"),
          h("small", { class: "muted" }, SU && SU.results === "webhook" ? " SUMI sends each call's result to " + SU.webhook_url + "." : " The platform checks open calls every 20 seconds. With a public https address you can have SUMI send results instead."),
          SU && SU.results !== "webhook" ? h("button", { class: "copy", type: "button", onclick: function () {
            api("POST", "/api/integrations/sumi/webhook", {}).then(function (r) { toast("SUMI sends results to " + r.url); }).catch(function (e) { toast(e.message, true); });
          } }, "Use webhook") : null),
        h("div", { class: "panel subtle" }, h("b", null, "Agents for workers"),
          h("small", { class: "muted" }, " Connect once; every worker uses it. Workers without their own agent call through the shared agent. Make the shared agent here (after Save), or a worker's own in Edit worker → SUMI."),
          h("button", { class: "btn", type: "button", onclick: function (e) {
            var b = e.target; b.disabled = true; b.textContent = "Making… (up to 30 s)";
            api("POST", "/api/workers/*/sumi/create", { language: "*" }).then(function (r) {
              toast(r.status === "published" ? "Shared agent ready: " + r.name : "Saved as a draft in SUMI: " + (r.note || "not published yet"), r.status !== "published");
              agentSel.append(h("option", { value: r.agent_id, "data-name": r.name, selected: "selected" }, r.name)); b.textContent = "Make the shared agent again"; b.disabled = false;
            }).catch(function (er) { toast(er.message, true); b.disabled = false; b.textContent = "Make the shared agent"; });
          } }, "Make the shared agent")),
        h("div", { class: "panel subtle" }, h("b", null, "Try a call"), h("div", { class: "fgrid" }, field("Call", to)),
          h("button", { class: "btn", type: "button", onclick: function () {
            if (!to.value.trim()) return toast("Who should SUMI call?", true);
            if (!confirm("SUMI will phone " + to.value.trim() + " now. Go ahead?")) return;
            callRes.className = "cs"; callRes.textContent = "Calling…";
            api("POST", "/api/integrations/sumi/call", { to: to.value.trim() }).then(function (r) { callRes.className = "cs okt"; callRes.textContent = "✓ Call placed to " + r.to + " · " + r.conversation_id; })
              .catch(function (e) { callRes.className = "cs errt"; callRes.textContent = "✗ " + e.message; });
          } }, "Call now"), callRes),
        h("div", { class: "factions" },
          h("button", { class: "btn primary", type: "button", onclick: function () {
            var b = body();
            api("PUT", "/api/integrations/sumi", b).then(function (st) { SU = st; toast("SUMI is on · workers can call people now"); ov.remove(); onDone && onDone(); }).catch(function (e) { toast(e.message, true); });
          } }, "Save"),
          h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
      if (c.api_key) check();
    });
  }

  function integrations() {
    var box = h("div", { class: "stack" }, "Loading…");
    var cat = "All";
    function load() {
      return Promise.all([api("GET", "/api/integrations"), api("GET", "/api/integrations/sumi").catch(function () { return null; }), api("GET", "/api/integrations/vision-vms").catch(function () { return null; }), api("GET", "/api/integrations/viot").catch(function () { return null; }), api("GET", "/api/integrations/foundry").catch(function () { return null; })])
        .then(function (r) { SU = r[1]; VS = r[2]; VI = r[3]; VF = r[4]; draw(r[0]); }).catch(function (e) { box.textContent = e.message; });
    }
    load();
    function draw(I) {
      box.textContent = "";
      // VariPhi's own products first, built in.
      var vp = h("div", { class: "catalog vp" }, VARIPHI.map(function (v) {
        var on, st;
        if (v.id === "sumi") { on = SU && SU.ready; st = on ? "✓ Connected" + (SU.agent_name ? " · " + SU.agent_name : "") + (SU.last_24h ? " · " + SU.last_24h + " today" : "") : SU && SU.configured ? "Pick a call agent to finish" : "Set up"; }
        else if (v.id === "foundry") { on = VF && VF.ready; st = on ? "✓ Connected" + (VF.user ? " · " + VF.user : "") + (VF.trainings_24h ? " · " + VF.trainings_24h + " trainings done today" : "") : "Set up"; }
        else if (v.id === "viot") { on = VI && VI.ready; st = on ? "✓ Connected" + (VI.user ? " · " + VI.user : "") + (VI.alarms_24h ? " · " + VI.alarms_24h + (VI.alarms_24h === 1 ? " alarm" : " alarms") + " today" : "") : "Set up"; }
        else { on = VS && VS.ready; st = on ? "✓ Connected" + (VS.user ? " · " + VS.user : "") + (VS.alerts_24h ? " · " + VS.alerts_24h + (VS.alerts_24h === 1 ? " alert" : " alerts") + " today" : "") : VS && VS.configured ? "Finish sign-in" : "Set up"; }
        return h("button", { class: "ccard", type: "button", onclick: function () { ({ sumi: sumiForm, viot: viotForm, vms: vmsForm, foundry: foundryForm })[v.id](function () { load(); }); } },
          h("div", { class: "ctop" }, h("span", { class: "clogo" + (v.wide ? " wide" : "") }, h("img", { src: v.logo, alt: "" })), h("span", { class: "vendor" }, v.wide ? "" : (v.vendor || "VariPhi")), h("span", { class: "badge " + (on ? "official" : "generic") }, on ? "on" : "built in")),
          h("b", null, v.name), v.vendor ? h("small", { class: "powered" }, v.vendor + " · powered by VariPhi") : null, h("span", { class: "csum" }, v.summary),
          h("span", { class: "ctype" + (on ? " okt" : "") }, st));
      }));
      box.append(h("div", { class: "panel" }, h("h2", null, "VariPhi"),
        h("div", { class: "sub" }, "Built into the platform. Vision VMS gives workers your cameras and their AI; Foundry, your own AI models; SUMI lets them talk to people by phone, WhatsApp and email; VIOT gives them your devices' readings and alarms."), vp));
      var cats = ["All"].concat(I.catalog.map(function (c) { return c.category; }).filter(function (c, i, a) { return a.indexOf(c) === i; }));
      var grid = h("div", { class: "catalog" });
      function drawGrid() {
        grid.textContent = "";
        I.catalog.filter(function (c) { return cat === "All" || c.category === cat; }).forEach(function (c) {
          grid.append(h("button", { class: "ccard", type: "button", onclick: function () { c.type === "inbox" ? inboxForm(null, I) : connectorForm(c, null, I); } },
            h("div", { class: "ctop" }, logo(c), h("span", { class: "vendor" }, c.vendor), h("span", { class: "badge " + c.status }, c.status)),
            h("b", null, c.name), h("span", { class: "csum" }, c.summary),
            h("span", { class: "ctype" }, c.type === "mcp" ? "MCP · link" : c.type === "mcp_stdio" ? "MCP · command" : c.type === "openapi" ? "OpenAPI" : "Webhook in")));
        });
      }
      drawGrid();
      // Alert inboxes (a VMS or camera AI sending its events here) are listed with the other connections.
      function inboxRow(x) {
        return h("div", { class: "rowi" }, h("span", { class: "dot ok" }), h("span", { class: "clogo blank" }, "⇣"),
          h("div", { class: "grow" }, h("b", null, x.name + " "), h("small", { class: "mono" }, "alert inbox · " + x.url)),
          h("button", { class: "copy", onclick: function () { inboxForm(x, I); } }, "Edit"),
          h("button", { class: "copy danger-t", onclick: function () { if (confirm("Remove inbox " + x.name + "?")) api("DELETE", "/api/integrations/inboxes/" + x.id).then(draw); } }, "Remove"));
      }
      box.append(
        h("div", { class: "panel" }, h("h2", null, "Connected"),
          h("div", { class: "rows" }, I.connectors.length ? I.connectors.map(function (c) {
            var st = c.status || {};
            var tpl = I.catalog.filter(function (t) { return t.id === c.template; })[0];
            return h("div", { class: "rowi" }, h("span", { class: "dot " + (st.ok ? "ok" : "bad") }), tpl ? logo(tpl) : null,
              h("div", { class: "grow" }, h("b", null, (c.name || c.id) + " "), h("small", { class: "mono" }, c.id + " · " + (c.type === "mcp_stdio" ? "command" : c.type) + (c.read_only ? " · read-only" : "") + (c.auth === "oauth" ? " · sign-in" : "")), h("br"),
                h("small", null, st.ok ? st.tools + " tools" : (st.error || "not connected")),
                c.signin ? h("small", { class: c.signin.signed_in ? "okt" : "muted" }, c.signin.signed_in ? " · signed in" : " · not signed in") : null),
              c.auth === "oauth" ? h("button", { class: "copy", onclick: function () { signIn(c.id, c.name || c.id, function () { render(); }); } }, c.signin && c.signin.signed_in ? "Sign in again" : "Sign in") : null,
              c.auth === "oauth" && c.signin && c.signin.signed_in ? h("button", { class: "copy", onclick: function () { if (confirm("Sign out of " + (c.name || c.id) + "? Workers lose its tools until someone signs in again.")) api("POST", "/api/integrations/connectors/" + c.id + "/signout", {}).then(draw).catch(function (e) { toast(e.message, true); }); } }, "Sign out") : null,
              c.origin === "app" ? h("button", { class: "copy", onclick: function () { connectorForm(I.catalog.filter(function (t) { return t.id === c.template; })[0] || { type: c.type, name: c.name, fields: [] }, c, I); } }, "Edit") : h("small", { class: "muted" }, "from connectors.json"),
              c.origin === "app" ? h("button", { class: "copy danger-t", onclick: function () { if (confirm("Remove " + (c.name || c.id) + "?")) api("DELETE", "/api/integrations/connectors/" + c.id).then(draw).catch(function (e) { toast(e.message, true); }); } }, "Remove") : null);
          }).concat((I.inboxes || []).map(inboxRow)) : (I.inboxes || []).length ? (I.inboxes || []).map(inboxRow) : h("small", { class: "muted" }, "Nothing yet. Add one below."))),
        h("div", { class: "panel" }, h("h2", null, "Add an integration"),
          h("div", { class: "sub" }, "Ready-made connections to systems you already use. Changes in outside systems always wait for a person to approve."),
          h("div", { class: "chips" }, cats.map(function (c) { return h("button", { type: "button", class: cat === c ? "on" : "", onclick: function (e) { cat = c; Array.prototype.forEach.call(e.target.parentNode.children, function (b) { b.classList.toggle("on", b === e.target); }); drawGrid(); } }, c); })),
          grid),
        h("div", { class: "stack msgapps" }, h("h2", { class: "sec" }, "Messaging apps: WhatsApp and Telegram bots"), channels()));
    }
    return box;
  }

  function overlay(title, lead, body) {
    var ov, box = h("div", { class: "wform" }, h("h2", null, title), lead ? h("p", { class: "muted" }, lead) : null, body);
    ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
    document.body.append(ov);
    return ov;
  }

  // Opens the vendor's sign-in page in a small window and waits for it to come back.
  function signIn(id, name, onDone, win) {
    win = win || window.open("about:blank", "afw-signin", "width=560,height=720");   // opened on the click, so it is not blocked
    api("POST", "/api/integrations/connectors/" + encodeURIComponent(id) + "/signin", {}).then(function (r) {
      if (r.connected) { if (win) win.close(); toast("Connected to " + name); onDone(true, "Connected"); return; }
      if (!win) { location.href = r.url; return; }
      win.location.href = r.url;
      function back(e) {
        if (e.origin !== location.origin || !e.data || e.data.type !== "afw-signin") return;
        window.removeEventListener("message", back);
        toast(e.data.ok ? "Signed in to " + name : e.data.text, !e.data.ok);
        onDone(e.data.ok, e.data.text);
      }
      window.addEventListener("message", back);
    }).catch(function (e) { if (win) win.close(); toast(e.message, true); onDone(false, e.message); });
  }

  function connectorForm(tpl, cur, I) {
    var c = Object.assign({ type: tpl.type, template: tpl.id, name: tpl.name, enabled: true }, tpl.defaults || {}, cur || {});
    var idIn = inp(c.id || (tpl.id || "x").replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase(), "short name"); if (cur) idIn.disabled = true;
    var nameIn = inp(c.name, "Name shown to people");
    var inputs = {};
    var presetRows = [];
    var fields = (tpl.fields || []).map(function (f) {
      var v = f.header ? (c.headers || {})[f.header] : c[f.key]; if (f.key === "env" && v && typeof v === "object") v = Object.keys(v).map(function (k) { return k + "=" + v[k]; }).join("\n");
      var el = f.key === "env" ? h("textarea", { rows: "3", placeholder: f.placeholder }, v || "") : inp(Array.isArray(v) ? v.join(" ") : v, f.placeholder, f.secret ? "password" : "text");
      inputs[f.key] = el;
      // Ready-made choices (region, product, live/test) fill the address, and the scopes or token URL that go with it.
      var chips = f.presets ? h("div", { class: "chips presets" }, f.presets.map(function (p) {
        var b = h("button", { type: "button", class: el.value === p.value ? "on" : "" }, p.label);
        b.onclick = function () {
          el.value = p.value;
          if (p.scope) oauthIn.scope.value = p.scope;
          if (p.token_url) appIn.token_url.value = p.token_url;
          Array.prototype.forEach.call(b.parentNode.children, function (x) { x.className = x === b ? "on" : ""; });
        };
        return b;
      })) : null;
      if (chips) presetRows.push(chips);
      return h("div", { class: "stack" }, field(f.label, el), chips);
    });
    var specIn = tpl.type === "openapi" ? h("textarea", { rows: "4", placeholder: "…or paste the OpenAPI file (JSON) here" }) : null;
    var ro = h("input", { type: "checkbox", checked: c.read_only ? "checked" : null }), en = h("input", { type: "checkbox", checked: c.enabled !== false ? "checked" : null });
    var res = h("div", { class: "cs" });

    // Ways to connect, simplest first:
    //   Sign in       – log in on the vendor's own page (OAuth). Many vendors need no app ID at all.
    //   App ID/secret – the app gets its own token from the vendor and renews it (no person signs in).
    //   Token         – paste a token, key or password.
    var canSignIn = tpl.type === "mcp" || tpl.type === "openapi";
    var modes = tpl.connect || (canSignIn ? ["oauth", "token"] : []);
    var mode = c.auth === "oauth" ? "oauth" : c.auth === "client_credentials" ? "app" : (cur ? "token" : modes[0] || "token");
    if (modes.indexOf(mode) < 0) mode = modes[0] || "token";
    // Does sign-in need an app made at the vendor? "https": only when this platform has no public https address.
    var needsApp = tpl.type === "openapi" || tpl.app_id === "required" || (tpl.app_id === "https" && !I.public_https);
    var oauthIn = {
      client_id: inp(c.client_id, needsApp ? "Client ID of the app you made at the vendor" : "Only if the vendor gave you one"),
      client_secret: inp(c.client_secret, needsApp ? "Client secret of that app" : "Only if the vendor gave you one", "password"),
      scope: inp(c.scope, "Optional, e.g. read write"),
      authorize_url: inp(c.authorize_url, "e.g. https://accounts.zoho.in/oauth/v2/auth"),
      token_url: inp(c.token_url, "e.g. https://accounts.zoho.in/oauth/v2/token")
    };
    var appIn = {
      token_url: inp(c.token_url, "Token URL from the vendor's docs"),
      client_id: inp(c.client_id, "Client ID / API key"),
      client_secret: inp(c.client_secret, "Client secret", "password"),
      scope: inp(c.scope, "Optional")
    };
    function copyBtn() { return h("button", { type: "button", class: "copy", onclick: function () { navigator.clipboard && navigator.clipboard.writeText(I.redirect_url); toast("Copied"); } }, "Copy"); }
    function returnRow() { return h("div", { class: "rowi" }, h("small", null, "Return address to allow at the vendor: "), h("code", null, I.redirect_url || ""), copyBtn()); }
    function steps(list) { return list && list.length ? h("ol", { class: "steps" }, list.map(function (t) { return h("li", null, t); })) : null; }
    var appFields = h("div", { class: "fgrid" }, field("App client ID", oauthIn.client_id), field("App client secret", oauthIn.client_secret), field("Scopes", oauthIn.scope));
    var oauthBox = h("div", { class: "stack" },
      tpl.type === "openapi"
        ? h("div", { class: "stack" },
            h("small", { class: "muted" }, "Make an app at the vendor (their developer or API console), allow the return address below, and fill in its details."),
            h("div", { class: "fgrid" }, field("Sign-in page (authorize URL)", oauthIn.authorize_url), field("Token URL", oauthIn.token_url),
              field("App client ID", oauthIn.client_id), field("App client secret", oauthIn.client_secret), field("Scopes", oauthIn.scope)),
            returnRow())
        : needsApp
          // The vendor wants an app made once: say exactly how, and show its fields.
          ? h("div", { class: "stack appneed" },
              h("small", null, h("b", null, "One-time setup at " + (tpl.vendor || "the vendor") + ". "), "After this, anyone only presses Sign in."),
              steps(tpl.app_steps), returnRow(), appFields)
          : h("div", { class: "stack" },
              h("small", { class: "okt" }, "✓ No app ID needed. " + ((tpl.defaults || {}).url ? "Press" : "Paste the server's URL, press") + " Save & sign in, and log in on " + (tpl.vendor && tpl.vendor !== "Any" ? tpl.vendor + "'s" : "the vendor's") + " own page."),
              h("small", { class: "muted" }, "Workers get the same rights as the account you sign in with."),
              h("details", { open: c.client_id ? "open" : null },
                h("summary", null, "App ID from the vendor (only if they ask for one)"), appFields, returnRow())),
      cur && cur.signin ? h("small", { class: cur.signin.signed_in ? "okt" : "muted" }, cur.signin.signed_in
        ? "✓ Signed in" + (cur.signin.at ? " on " + new Date(cur.signin.at).toLocaleString() : "") + (cur.signin.can_renew ? " · renews on its own" : "")
        : "Not signed in yet") : null);
    var appBox = h("div", { class: "stack" },
      h("small", { class: "muted" }, "No one signs in: the platform gets its own token with the app's ID and secret, and renews it on its own."),
      steps(tpl.app_steps),
      h("div", { class: "fgrid" }, field("Token URL", appIn.token_url), field("Client ID", appIn.client_id), field("Client secret", appIn.client_secret), field("Scopes", appIn.scope)));
    var tokenRows = ["token", "header_name"].map(function (k) { return inputs[k] ? inputs[k].parentNode.parentNode : null; }).filter(Boolean);
    var LABEL = { oauth: "Sign in", app: "App ID and secret", token: "Token or password" };
    var tabs = {}; modes.forEach(function (m) { tabs[m] = h("button", { type: "button", onclick: function () { setMode(m); } }, LABEL[m]); });
    var signBtn = h("button", { class: "btn primary", type: "button" }, "Save & sign in");
    function setMode(m) {
      mode = m;
      Object.keys(tabs).forEach(function (k) { tabs[k].className = k === m ? "on" : ""; });
      oauthBox.hidden = m !== "oauth"; appBox.hidden = m !== "app"; signBtn.hidden = m !== "oauth";
      tokenRows.forEach(function (r) { r.hidden = m !== "token"; });
    }

    function collect() {
      var tokenAuth = c.auth === "oauth" || c.auth === "client_credentials" ? (tpl.defaults || {}).auth_token || "bearer" : c.auth;
      var o = { id: idIn.value.trim(), name: nameIn.value.trim() || tpl.name, type: tpl.type, template: tpl.id,
        auth: mode === "oauth" ? "oauth" : mode === "app" ? "client_credentials" : tokenAuth, read_only: ro.checked, enabled: en.checked };
      var headers = Object.assign({}, c.headers || {});
      (tpl.fields || []).forEach(function (f) {
        var v = inputs[f.key].value;
        if (f.header) { if (v.trim()) headers[f.header] = v.trim(); else delete headers[f.header]; } else o[f.key] = f.key === "env" ? v : v.trim();
      });
      if (Object.keys(headers).length) o.headers = headers;
      if (mode === "oauth") Object.keys(oauthIn).forEach(function (k) { if (oauthIn[k].value.trim()) o[k] = oauthIn[k].value.trim(); });
      if (mode === "app") { Object.keys(appIn).forEach(function (k) { if (appIn[k].value.trim()) o[k] = appIn[k].value.trim(); }); if (c.token_auth) o.token_auth = c.token_auth; }
      if (specIn && specIn.value.trim()) o.spec = specIn.value.trim(); else if (cur && cur.spec) o.spec = cur.spec;
      return o;
    }
    function saveIt() {
      var o = collect(); if (!o.id) { toast("Give it a short name", true); return Promise.reject(new Error("no id")); }
      return api("PUT", "/api/integrations/connectors/" + encodeURIComponent(o.id), o).then(function () { return o; });
    }
    signBtn.onclick = function () {
      var o = collect(); if (!o.id) return toast("Give it a short name", true);
      var win = window.open("about:blank", "afw-signin", "width=560,height=720");
      if (win) win.document.write("<p style='font:16px system-ui;padding:24px'>Opening " + (o.name || "").replace(/</g, "&lt;") + " sign-in…</p>");
      res.textContent = "Opening the sign-in page…"; res.className = "cs";
      saveIt().then(function () {
        signIn(o.id, o.name, function (ok, text) {
          res.className = "cs " + (ok ? "okt" : "errt");
          res.textContent = ok ? "✓ " + text : "✗ " + text;
          if (ok) { ov.remove(); render(); }
        }, win);
      }).catch(function (e) { if (win) win.close(); res.className = "cs errt"; res.textContent = "✗ " + e.message; });
    };

    var ov = overlay((cur ? "Edit " : "Add ") + tpl.name, tpl.notes, h("div", { class: "stack" },
      h("div", { class: "fgrid" }, field("Short name", idIn, "Used in tool names, e.g. sap"), field("Name", nameIn)),
      modes.length > 1 ? h("div", { class: "chips" }, h("span", { class: "muted" }, "Connect with: "), modes.map(function (m) { return tabs[m]; })) : null,
      h("div", { class: "fgrid" }, fields), canSignIn ? oauthBox : null, canSignIn ? appBox : null, specIn ? field("OpenAPI file", specIn) : null,
      h("div", { class: "checks" }, h("label", { class: "check" }, ro, h("span", null, "Read-only (workers can look, not change)")), h("label", { class: "check" }, en, h("span", null, "On"))),
      tpl.docs ? h("small", null, "Docs: ", h("a", { href: tpl.docs, target: "_blank", rel: "noopener" }, tpl.docs)) : null,
      res,
      h("div", { class: "factions" },
        signBtn,
        h("button", { class: "btn", type: "button", onclick: function () {
          res.textContent = "Connecting…"; res.className = "cs";
          api("POST", "/api/integrations/test", collect()).then(function (r) {
            res.className = "cs " + (r.ok ? "okt" : "errt");
            res.textContent = r.ok ? "✓ Connected in " + r.ms + " ms · " + r.tools + " tools" + (r.writes ? " (" + r.writes + " can change things — they need approval)" : "") + (r.sample.length ? ": " + r.sample.join(", ") : "") : "✗ " + r.error;
          });
        } }, "Test"),
        h("button", { class: "btn", type: "button", onclick: function () {
          saveIt().then(function () { toast("Saved · workers can use it now"); ov.remove(); render(); }).catch(function (e) { if (e.message !== "no id") toast(e.message, true); });
        } }, "Save"),
        h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
    setMode(mode);
  }

  var MAP_KEYS = [["alert", "Alert type", "e.g. event.type"], ["zone", "Zone", "e.g. source.zone"], ["camera", "Camera", "e.g. camera.id"], ["confidence", "Confidence (0–1 or %)", "e.g. score"], ["text", "Description", "e.g. message"], ["snapshot_id", "Snapshot", "e.g. image_id"]];
  var GUESS = { alert: ["alert", "event", "type", "eventType", "event_type", "eventName", "rule", "label", "ruleName", "analyticsType", "name"], zone: ["zone", "area", "region", "location", "site", "zoneName"], camera: ["camera", "cameraId", "camera_id", "cameraName", "channel", "channelID", "objectId", "deviceId", "source", "device"], confidence: ["confidence", "score", "probability", "certainty"], text: ["text", "message", "description", "name", "title"], snapshot_id: ["snapshot", "snapshot_id", "image", "imageId", "thumbnail"] };
  function guessPaths(obj) {
    var found = {};
    (function walk(o, path, depth) {
      if (!o || typeof o !== "object" || depth > 4) return;
      Object.keys(o).forEach(function (k) {
        var p = path ? path + "." + k : k, v = o[k];
        Object.keys(GUESS).forEach(function (field) { if (!found[field] && GUESS[field].some(function (g) { return g.toLowerCase() === k.toLowerCase(); }) && (typeof v !== "object" || v === null)) found[field] = p; });
        if (Array.isArray(v)) walk(v[0], p + "[0]", depth + 1); else walk(v, p, depth + 1);
      });
    })(obj, "", 0);
    return found;
  }
  // Prefer the event's name for both its type and its description.

  function inboxForm(cur, I) {
    var x = Object.assign({ id: "", name: "", mapping: {}, defaults: { module: "vms" }, enabled: true }, cur || {});
    var idIn = inp(x.id, "e.g. milestone"); if (cur) idIn.disabled = true;
    var nameIn = inp(x.name, "e.g. Milestone XProtect");
    var sample = h("textarea", { rows: "7", class: "mono-ta", placeholder: '{"event":{"type":"Person in zone","zone":"Conveyor 2"},"camera":{"id":"14"},"score":94}' }, x.sample || "");
    var map = {};
    var mapRows = MAP_KEYS.map(function (k) { map[k[0]] = inp((x.mapping || {})[k[0]], k[2]); return field(k[1], map[k[0]]); });
    var defAlert = inp((x.defaults || {}).alert, "If the event has no type, e.g. person_in_zone");
    var defZone = inp((x.defaults || {}).zone, "If the event has no zone, e.g. zone-1");
    var values = h("textarea", { rows: "3", placeholder: "Their value = our value, one per line\nPerson in zone = person_in_zone\nConveyor 2 = conveyor-2" }, toLines(Object.assign({}, x.alert_values || {}, x.zone_values || {})));
    var res = h("div", { class: "cs" });
    function collect() {
      var m = {}; Object.keys(map).forEach(function (k) { if (map[k].value.trim()) m[k] = map[k].value.trim(); });
      var pairs = fromLines(values.value);
      return { id: idIn.value.trim(), name: nameIn.value.trim() || idIn.value.trim(), enabled: true, mapping: m, defaults: { module: "vms", alert: defAlert.value.trim() || undefined, zone: defZone.value.trim() || undefined }, alert_values: pairs, zone_values: pairs, sample: sample.value.trim() || undefined, token: x.token };
    }
    var ov = overlay(cur ? "Edit alert inbox" : "New alert inbox", "1. Paste one event your VMS sends (JSON). 2. Press Find fields, check them. 3. Test. 4. Save, then paste the link into your VMS's HTTP/webhook action.", h("div", { class: "stack" },
      h("div", { class: "fgrid" }, field("Short name", idIn), field("Name", nameIn)),
      field("Sample event from your VMS", sample),
      h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: function () {
        var o; try { o = JSON.parse(sample.value); } catch (e) { return toast("The sample is not valid JSON", true); }
        var g = guessPaths(o); Object.keys(g).forEach(function (k) { if (!map[k].value) map[k].value = g[k]; }); toast("Filled " + Object.keys(g).length + " fields; check them");
      } }, "Find fields")),
      h("div", { class: "fgrid" }, mapRows, field("Default alert type", defAlert), field("Default zone", defZone)),
      field("Translate values", values, "So their words match our workflows (alert types and zone ids)."),
      res,
      h("div", { class: "factions" },
        h("button", { class: "btn", type: "button", onclick: function () {
          api("POST", "/api/integrations/inboxes/test", { inbox: collect(), sample: sample.value || "{}" }).then(function (r) {
            res.className = "cs " + (r.workflow ? "okt" : "");
            res.innerHTML = "";
            res.append(h("div", null, "Becomes: ", h("code", null, JSON.stringify({ alert: r.alert.alert, zone: r.alert.zone, camera: r.alert.camera, confidence: r.alert.confidence }))),
              h("div", null, r.workflow ? "✓ Starts workflow: " + r.workflow.name : r.note));
          }).catch(function (e) { res.className = "cs errt"; res.textContent = e.message; });
        } }, "Test mapping"),
        h("button", { class: "btn primary", type: "button", onclick: function () {
          var o = collect(); if (!o.id) return toast("Give it a short name", true);
          api("PUT", "/api/integrations/inboxes/" + encodeURIComponent(o.id), o).then(function (r) {
            ov.remove();
            overlay("Inbox ready", "In your VMS, add an HTTP request (webhook) action on the events you want, with method POST, JSON body, to this link:", h("div", { class: "stack" },
              h("code", { class: "bigcode" }, r.url),
              h("div", { class: "factions" }, h("button", { class: "btn primary", onclick: function () { navigator.clipboard && navigator.clipboard.writeText(r.url); toast("Copied"); } }, "Copy link"), h("button", { class: "btn", onclick: function () { document.querySelectorAll(".overlay").forEach(function (o) { o.remove(); }); render(); } }, "Done"))));
          }).catch(function (e) { toast(e.message, true); });
        } }, "Save"),
        h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
  }
  function toLines(o) { return Object.keys(o || {}).map(function (k) { return k + " = " + o[k]; }).join("\n"); }
  function fromLines(t) { var o = {}; String(t || "").split("\n").forEach(function (l) { var i = l.indexOf("="); if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }); return o; }

  // ── Enterprise knowledge (shared memory) ──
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
    return h("div", { class: "stack" }, window.AFWExtras.documents(), h("div", { class: "panel" }, h("h2", null, "What every worker knows"),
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
