/* Add, edit and delete workers: who they are, which model they use, what they may use and switch, what they remember. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  var KINDS = [["watch", "Watch worker (one hazard, one area)"], ["follow_up", "Follow-up agent (chases people)"], ["inspector", "Inspector (checks images)"], ["other", "Other"], ["manager", "Manager"], ["brain", "Brain"]];
  var join = function (a) { return (a || []).join(", "); };
  var POL = [["channels", "Send WhatsApp / calls"], ["home_assistant", "Switch devices"], ["vms", "VMS: PA, siren"], ["followups", "Follow-ups"], ["erp", "Work orders"], ["people", "Assign people"], ["workflows", "Workflows"], ["connectors", "Outside systems"]];
  function field(label, input, hint, wide) { return h("label", { class: "fld" + (wide ? " wide" : "") }, h("span", null, label), input, hint ? h("small", null, hint) : null); }
  function text(name, value, ph) { return h("input", { type: "text", name: name, value: value || "", placeholder: ph || "" }); }

  // SUMI: the worker's own call agent (made here), or one linked from SUMI; else the shared agent.
  var LANGS = [["*", "All its languages"], ["hi", "Hindi"], ["en", "English"], ["gu", "Gujarati"], ["mr", "Marathi"], ["ta", "Tamil"], ["te", "Telugu"], ["bn", "Bengali"], ["kn", "Kannada"], ["pa", "Punjabi"]];
  function sumiPanel(cur) {
    var box = h("div", { class: "sumip" }, h("h3", null, "SUMI calls and messages"), h("p", { class: "muted" }, "Loading…"));
    var id = encodeURIComponent(cur.id), channels = [];
    function langLabel(l) { var x = LANGS.filter(function (y) { return y[0] === l; })[0]; return x ? x[1] : l; }
    function draw(st, agents, voices) {
      box.textContent = "";
      var u = st.uses;
      var src = !u ? "none" : u.source === "own" ? "its own agent" : u.source === "shared" ? "the shared agent" : u.source === "settings" ? "the agent picked in Settings → Integrations → SUMI" : "the agent the workflow step names";
      box.append(h("h3", null, "SUMI calls and messages"),
        h("p", { class: "lead sm" }, u ? ["Calls go through ", h("b", null, u.agent_name || u.agent_id), " — " + src + ". Each call fills in who it is for, what to say and what to ask, so the same agent says something different every time."]
          : "No SUMI call agent yet. Make one for this worker below, or set up SUMI in Settings → Integrations."),
        h("p", { class: "muted sm" }, "A worker can have one agent per channel: one for calls, one for WhatsApp, one for SMS or email. Messages go through the worker's agent for that channel; without one, through the omni agent in Settings."));
      // The worker's own agents
      var rows = (st.rows || []);
      if (rows.length) box.append(h("div", { class: "sumirows" }, rows.map(function (r) {
        return h("div", { class: "sumirow" },
          h("span", { class: "chip " + (r.status === "published" || r.status === "linked" ? "ok" : "warn") }, r.status === "published" ? "Live" : r.status === "linked" ? "Linked" : "Draft"),
          h("div", { class: "grow" }, h("b", null, r.agent_name || r.agent_id), h("br"),
            h("small", { class: "muted" }, chLabel(r.kind) + " · " + langLabel(r.language) + (r.managed ? " · made by the platform" : " · built in SUMI") + " · " + r.agent_id),
            r.note ? h("div", { class: "notice" }, "SUMI: " + r.note) : null),
          r.managed ? h("button", { type: "button", class: "btn small", onclick: function (e) { make(Object.assign({ channel: r.kind, language: r.language }, r.options || {}), e.target); } }, r.status === "published" ? "Update in SUMI" : "Try publishing again") : null,
          h("button", { type: "button", class: "btn small danger-t", onclick: function () {
            api("DELETE", "/api/workers/" + id + "/sumi/" + r.kind + "/" + encodeURIComponent(r.language)).then(load).catch(function (er) { toast(er.message, true); });
          } }, "Stop using"));
      })));
      // Make an agent for one channel: calls, WhatsApp, SMS, email or RCS. A worker can have one per channel.
      box.append(newAgent(voices, channels));
      // Link one built in SUMI
      if (agents) {
        var kind = h("select", null, (channels || []).map(function (c) { return h("option", { value: c.id }, "For " + c.label); }).concat([h("option", { value: "omni" }, "For WhatsApp / email (omni agent)")]));
        var pick = h("select", null, [h("option", { value: "" }, "Pick an agent in SUMI…")].concat(agents.map(function (a) {
          return h("option", { value: a.id }, a.name + (a.type ? " · " + a.type.replace(/_/g, " ") : "") + (a.used_by ? " · used by " + (a.used_by === "*" ? "all" : a.used_by) : ""));
        })));
        var llang = h("select", null, LANGS.map(function (l) { return h("option", { value: l[0] }, l[1]); }));
        box.append(h("div", { class: "sumiact" }, h("b", null, "Or use an agent built in SUMI"),
          h("small", { class: "muted" }, "Its {{placeholders}} are filled by name: person, message, language, job. WhatsApp / email needs an omni agent."),
          h("div", { class: "inl" }, kind, pick, llang, h("button", { type: "button", class: "btn small", onclick: function () {
            var a = agents.filter(function (x) { return x.id === pick.value; })[0]; if (!a) return toast("Pick an agent", true);
            api("PUT", "/api/workers/" + id + "/sumi/link", { kind: kind.value, language: llang.value, agent_id: a.id, agent_name: a.name }).then(function () { toast("Linked"); load(); }).catch(function (er) { toast(er.message, true); });
          } }, "Use it"))));
      }
      // Preview and a test call
      var pv = h("pre", { class: "sumipv" }, "");
      var phone = h("input", { type: "text", placeholder: "Your number, e.g. +9198…" });
      box.append(h("div", { class: "sumiact" }, h("b", null, "What it will say"),
        h("div", { class: "inl" }, h("button", { type: "button", class: "btn small", onclick: function () {
          api("POST", "/api/workers/" + id + "/sumi/preview", {}).then(function (p) {
            if (!p.agent) { pv.textContent = p.note; return; }
            var v = p.values || {};
            pv.textContent = (p.script ? p.script + "\n\n" : "Agent built in SUMI: its own script, with these values:\n") + Object.keys(v).map(function (k) { return "{{" + k + "}} = " + v[k]; }).join("\n");
          }).catch(function (er) { pv.textContent = er.message; });
        } }, "Show a sample call"), phone, h("button", { type: "button", class: "btn small", onclick: function () {
          if (!phone.value.trim()) return toast("Type your number", true);
          api("POST", "/api/integrations/sumi/call", { to: phone.value.trim(), worker: cur.id }).then(function () { toast("Calling " + phone.value.trim() + " as " + cur.name); }).catch(function (er) { toast(er.message, true); });
        } }, "Test call to me")), pv));
    }
    function make(body, btn) {
      var label = btn ? btn.textContent : "";
      if (btn) { btn.disabled = true; btn.textContent = "Making… (up to 30 s)"; }
      api("POST", "/api/workers/" + id + "/sumi/create", body).then(function (r) {
        toast(r.status === "published" ? "Agent ready in SUMI: " + r.name : "Saved as a draft in SUMI: " + (r.note || "not published yet"), r.status !== "published"); load();
      }).catch(function (er) { toast(er.message, true); if (btn) { btn.disabled = false; btn.textContent = label; } });
    }
    function chLabel(k) { var c = (channels || []).filter(function (x) { return x.id === k; })[0]; return c ? c.label : k === "omni" ? "WhatsApp / email (omni)" : k; }
    /** The choices SUMI needs to make an agent from this worker. */
    function newAgent(voices) {
      var ch = h("select", null, (channels || []).map(function (c) { return h("option", { value: c.id }, c.label); }));
      var lang = h("select", null, LANGS.map(function (l) { return h("option", { value: l[0] }, l[1]); }));
      var persona = h("input", { type: "text", value: cur.name, placeholder: "Name people see or hear" });
      var gender = h("select", null, [["", "Any"], ["female", "Female"], ["male", "Male"]].map(function (g) { return h("option", { value: g[0] }, g[1]); }));
      var voice = h("select");
      var greeting = h("input", { type: "text", placeholder: "Leave empty for the default opening" });
      var purpose = h("input", { type: "text", value: cur.about || "", placeholder: "What this agent does, in one line" });
      var extra = h("textarea", { rows: 2, placeholder: "Anything else it must do or never do (optional)" });
      var inbound = h("input", { type: "checkbox" });
      var needs = h("div", { class: "notice" });
      var voiceRow = field("Voice", voice, "Only for calls. Filtered to the language."), genderRow = field("Voice gender", gender);
      function sync() {
        var c = (channels || []).filter(function (x) { return x.id === ch.value; })[0] || {};
        needs.textContent = "Needs in SUMI: " + (c.needs || "");
        var call = ch.value === "call";
        voiceRow.hidden = genderRow.hidden = !call;
        greeting.placeholder = call ? "Opening line, e.g. Namaste {{person_name}}, main {{worker_name}} bol raha hoon" : "First line of the message, e.g. Namaste {{person_name}}";
        var l = lang.value === "*" ? "" : lang.value;
        voice.textContent = "";
        voice.append(h("option", { value: "" }, "SUMI picks one for the language"));
        (voices || []).filter(function (v) { return !l || String(v.language || "").toLowerCase().indexOf(l) === 0; })
          .filter(function (v) { return !gender.value || !v.gender || v.gender === gender.value; })
          .forEach(function (v) { voice.append(h("option", { value: v.id }, v.name + (v.language ? " · " + v.language : "") + (v.gender ? " · " + v.gender : ""))); });
      }
      ch.onchange = lang.onchange = gender.onchange = sync; sync();
      var btn = h("button", { type: "button", class: "btn primary small" }, "Make agent");
      btn.onclick = function () {
        make({ channel: ch.value, language: lang.value, persona: persona.value.trim(), gender: gender.value || undefined, voice_id: voice.value || undefined,
          greeting: greeting.value.trim() || undefined, purpose: purpose.value.trim() || undefined, instructions: extra.value.trim() || undefined, inbound: inbound.checked }, btn);
      };
      return h("div", { class: "sumiact" }, h("b", null, "Make an agent for this worker"),
        h("small", { class: "muted" }, "One agent per channel (and per language if you want). Each is made from this worker's role, with the standard details filled on every call or message: who it is for, what to say, what to ask."),
        h("div", { class: "fgrid" },
          field("Channel", ch), field("Language", lang, "Any = the worker's languages"),
          field("Name people see or hear", persona), genderRow, voiceRow,
          field("Opening line", greeting, "May use {{person_name}}, {{worker_name}}, {{site_name}}."),
          field("What it does", purpose), field("Extra instructions", extra)),
        h("label", { class: "check" }, inbound, h("span", null, "Also answer when people call or message this channel first")),
        needs, h("div", { class: "btns" }, btn));
    }
    function load() {
      Promise.all([api("GET", "/api/workers/" + id + "/sumi"), api("GET", "/api/sumi/agents").catch(function () { return null; }), api("GET", "/api/sumi/voices").catch(function () { return []; }), api("GET", "/api/sumi/channels").catch(function () { return []; })])
        .then(function (x) { channels = x[3]; draw(x[0], x[1], x[2]); })
        .catch(function (er) { box.textContent = ""; box.append(h("h3", null, "SUMI calls and messages"), h("p", { class: "muted" }, er.message)); });
    }
    load();
    return box;
  }

  function openForm(w) {
    Promise.all([api("GET", "/api/workers"), api("GET", "/api/tool-groups").catch(function () { return []; }), (window.AFWUI.cfg().user.role === "admin" ? api("GET", "/api/settings").catch(function () { return null; }) : Promise.resolve(null))]).then(function (r) {
      var all = r[0], groups = r[1], settings = r[2];
      var cur = w ? all.filter(function (x) { return x.id === w.id; })[0] || w : null;
      var isNew = !cur;
      var kindSel = h("select", { name: "kind", disabled: cur && cur.core ? "disabled" : null },
        KINDS.filter(function (k) { return !isNew || (k[0] !== "manager" && k[0] !== "brain"); }).map(function (k) { return h("option", { value: k[0], selected: cur && cur.kind === k[0] ? "selected" : null }, k[1]); }));
      var boss = h("select", { name: "reports_to" }, h("option", { value: "" }, "Nobody"),
        all.filter(function (x) { return !cur || x.id !== cur.id; }).map(function (x) { return h("option", { value: x.id, selected: (cur ? cur.reports_to : "brain") === x.id ? "selected" : null }, x.name + " (" + x.code + ")"); }));
      var status = h("select", { name: "status" }, ["active", "paused"].map(function (s) { return h("option", { value: s, selected: cur && cur.status === s ? "selected" : null }, s === "active" ? "Active" : "Paused"); }));

      // Model choices: a dropdown of the profiles in Settings and their models.
      var curModel = (cur && cur.model) || "", opts = [], seen = {};
      var defP = settings && (settings.model.profiles || []).filter(function (p) { return p.id === settings.model.default_profile; })[0];
      opts.push(h("option", { value: "" }, "Default" + (defP && defP.model ? " (" + defP.model + ")" : " (from Settings)")));
      if (settings) (settings.model.profiles || []).forEach(function (p) {
        var preset = (settings.presets || []).filter(function (x) { return x.id === p.preset; })[0] || { models: [] };
        var labels = preset.labels || {};
        [p.model].concat(preset.models || []).filter(function (m, i, a) { return m && a.indexOf(m) === i; }).forEach(function (m) {
          var v = p.id + ":" + m; seen[v] = true;
          opts.push(h("option", { value: v, selected: v === curModel ? "selected" : null }, (labels[m] || m) + ((settings.model.profiles || []).length > 1 ? "  ·  " + p.id : "")));
        });
      });
      if (curModel && !seen[curModel]) opts.push(h("option", { value: curModel, selected: "selected" }, curModel));
      var modelIn = h("select", { name: "model" }, opts);
      var models = null;

      var picked = (cur && cur.tools) || [];
      // Show what the worker really has: its own list, or its type's defaults. "Always on" can't be unticked.
      var kindNow = (cur && cur.kind) || "watch";
      var on = function (g) { return g.always || (picked.length ? picked.indexOf(g.id) >= 0 : (g.kinds || []).indexOf(kindNow) >= 0); };
      var box = function (g) { return h("label", { class: "check" }, h("input", { type: "checkbox", name: g.always ? "tool-always" : "tool", value: g.id, checked: on(g) ? "checked" : null, disabled: g.always ? "disabled" : null }), h("span", null, g.label.replace(/ \(Claude\)$/, "") + (g.writes && !g.always ? " · can change things" : ""))); };
      var sect = function (title, list, hint) { return list.length ? h("div", { class: "toolsect" }, h("b", null, title), hint ? h("small", { class: "muted" }, hint) : null, h("div", { class: "checks" }, list.map(box))) : null; };
      var toolBox = h("div", { class: "toolgroups" },
        sect("Internet extras (Claude only)", groups.filter(function (g) { return g.cloud; }), "Need a Claude model, internet, and Settings → Agent switched on. Off on air-gapped sites."),
        sect("Enterprise systems and actions", groups.filter(function (g) { return !g.cloud && !g.always; })),
        sect("Always on", groups.filter(function (g) { return g.always; })));
      var chans = (cur && cur.channels) || [];
      var chanBox = h("div", { class: "checks" }, ["whatsapp", "telegram"].map(function (c) {
        return h("label", { class: "check" }, h("input", { type: "checkbox", name: "channel", value: c, checked: chans.indexOf(c) >= 0 ? "checked" : null }), h("span", null, c === "whatsapp" ? "WhatsApp" : "Telegram"));
      }));

      var form = h("form", { class: "wform" },
        h("h2", null, isNew ? "New worker" : "Edit " + cur.name + " · " + cur.code),
        h("div", { class: "fgrid" },
          field("Name", text("name", cur && cur.name, "e.g. Gate Worker")),
          field("Type", kindSel),
          field("What it does", text("about", cur && cur.about, "One line, e.g. Checks permits at the substation gate")),
          field("Reports to", boss),
          field("Watches", text("zones", cur && join(cur.zones), "Zones or cameras, comma-separated")),
          field("Speaks", text("languages", cur && join(cur.languages), "e.g. Hindi, Gujarati")),
          field("May switch", text("may_control", cur && join(cur.may_control), "e.g. siren.conveyor_2, pa.zone_2"), "Conveyor, crane and power isolation can never be added."),
          field("Model", h("span", { class: "inl" }, modelIn, models), "Default uses the model in Settings. Add more models or providers in Settings → Model."),
          field("Extra instructions", h("textarea", { name: "instructions", rows: "4", placeholder: "How this worker should behave, in plain words. E.g. Always WhatsApp Meena first. Speak Hindi to workers, English to managers." }, (cur && cur.instructions) || ""), null, true),
          field("Tools", toolBox, "Ticked = what this worker can use. Untick to take a tool away.", true),
          field("Answers on", chanBox, "Set up WhatsApp and Telegram in Settings → Integrations.", false),
          field("Custom settings", h("textarea", { name: "settings_text", rows: "4", placeholder: "One per line: name = value\nshift_start = 06:00\nescalate_after_min = 10\nsupervisor = Ravi K." }, Object.keys((cur && cur.settings) || {}).map(function (k) { return k + " = " + cur.settings[k]; }).join("\n")), "The worker reads these and uses them. Change them any time.", true),
          field("This worker's approval rules", h("div", { class: "checks pol" }, POL.map(function (p) {
            var v = ((cur && cur.policy) || {})[p[0]] || "";
            return h("label", { class: "polr" }, h("span", null, p[1]), h("select", { name: "pol:" + p[0] }, [["", "Enterprise default"], ["auto", "Automatic"], ["ask", "Ask a person"], ["never", "Never"]].map(function (o) { return h("option", { value: o[0], selected: v === o[0] ? "selected" : null }, o[1]); })));
          })), "Overrides Settings → Safety for this worker only.", true),
          field("Status", status)),
        !isNew && window.AFWUI.cfg().user.role === "admin" ? sumiPanel(cur) : null,
        h("div", { class: "factions" },
          h("button", { type: "submit", class: "btn primary" }, isNew ? "Create worker" : "Save changes"),
          h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
          !isNew ? h("button", { type: "button", class: "btn soft", onclick: function () { instructions(cur); } }, "See full instructions") : null,
          !isNew ? h("button", { type: "button", class: "btn soft", onclick: function () { memory(cur); } }, "Memory") : null,
          !isNew && !cur.core ? h("button", { type: "button", class: "btn danger", onclick: function () { remove(cur, close); } }, "Delete") : null,
          !isNew && cur.core ? h("small", { class: "muted" }, "Core worker: pause it instead of deleting.") : null));
      form.onsubmit = function (e) {
        e.preventDefault();
        var d = {};
        Array.prototype.forEach.call(form.elements, function (el) { if (el.name && !el.disabled && el.type !== "checkbox" && el.name.indexOf("pol:") !== 0 && el.name !== "settings_text") d[el.name] = el.value; });
        d.settings = {}; String(form.querySelector("[name=settings_text]").value || "").split("\n").forEach(function (l) { var i = l.indexOf("="); if (i > 0) d.settings[l.slice(0, i).trim()] = l.slice(i + 1).trim(); });
        d.policy = {}; Array.prototype.forEach.call(form.querySelectorAll("select[name^='pol:']"), function (sel) { if (sel.value) d.policy[sel.name.slice(4)] = sel.value; });
        ["zones", "languages", "may_control"].forEach(function (k) { d[k] = d[k].split(",").map(function (s) { return s.trim(); }).filter(Boolean); });
        d.tools = Array.prototype.map.call(form.querySelectorAll("input[name=tool]:checked"), function (x) { return x.value; });
        d.channels = Array.prototype.map.call(form.querySelectorAll("input[name=channel]:checked"), function (x) { return x.value; });
        if (!d.name.trim()) return toast("Give the worker a name", true);
        (isNew ? api("POST", "/api/workers", d) : api("PATCH", "/api/workers/" + encodeURIComponent(cur.id), d)).then(function (saved) {
          toast((isNew ? "Created " : "Saved ") + saved.name + " · " + saved.code);
          close(); refreshAll(saved.id);
        }).catch(function (err) { toast(err.message, true); });
      };
      var overlay = h("div", { class: "overlay", onclick: function (e) { if (e.target === overlay) close(); } }, form);
      document.body.append(overlay);
      form.querySelector("input[name=name]").focus();
      function close() { overlay.remove(); }
    }).catch(function (e) { toast("Could not load: " + e.message, true); });
  }

  function remove(w, done) {
    if (!window.confirm("Delete " + w.name + " (" + w.code + ")? Its memory, routines and chats are erased too.")) return;
    api("DELETE", "/api/workers/" + encodeURIComponent(w.id)).then(function () { toast("Deleted " + w.name); if (done) done(); refreshAll(); }).catch(function (e) { toast(e.message, true); });
  }

  function overlayBox(title, lead, content, extra) {
    var ov;
    var box = h("div", { class: "wform" }, h("h2", null, title), lead ? h("p", { class: "muted" }, lead) : null, content,
      h("div", { class: "factions" }, extra || null, h("button", { class: "btn", onclick: function () { ov.remove(); } }, "Close")));
    ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
    document.body.append(ov);
    return ov;
  }

  function instructions(w) {
    api("GET", "/api/workers/" + encodeURIComponent(w.id) + "/instructions").then(function (t) {
      overlayBox("Instructions · " + w.name, "Built from the worker's card and its extra instructions. The worker reads this before every conversation.", h("textarea", { readonly: "readonly", class: "instr" }, t));
    }).catch(function (e) { toast(e.message, true); });
  }

  function memory(w) {
    var list = h("div", { class: "rows" });
    var input = h("input", { type: "text", placeholder: "Teach " + w.name + " something, e.g. Belt 2 motor runs hot after 4 pm in summer" });
    function load() {
      api("GET", "/api/memories?worker=" + encodeURIComponent(w.id)).then(function (ms) {
        list.textContent = "";
        if (!ms.length) list.append(h("small", { class: "muted" }, "Nothing remembered yet."));
        ms.forEach(function (m) {
          list.append(h("div", { class: "rowi" }, h("span", { class: "chip" }, m.kind), h("div", { class: "grow" }, m.text, h("br"), h("small", null, new Date(m.created_at).toLocaleString())),
            h("button", { class: "copy danger-t", onclick: function () { api("DELETE", "/api/memories/" + m.id).then(load); } }, "Forget")));
        });
      });
    }
    var add = h("form", { class: "inline-add", onsubmit: function (e) { e.preventDefault(); if (!input.value.trim()) return; api("POST", "/api/memories", { worker_id: w.id, text: input.value.trim(), kind: "fact" }).then(function () { input.value = ""; load(); }); } }, input, h("button", { class: "btn primary", type: "submit" }, "Add"));
    overlayBox("Memory · " + w.name, "What this worker remembers. It also recalls enterprise knowledge shared by all workers.", h("div", null, add, list));
    load();
  }

  function refreshAll(focusId) {
    if (U().reloadWorkers) U().reloadWorkers(focusId);
    if (window.AFWControl && window.AFWControl.refresh) window.AFWControl.refresh();
  }

  window.AFWWorkers = { openForm: openForm, remove: remove, instructions: instructions, memory: memory };
})();
