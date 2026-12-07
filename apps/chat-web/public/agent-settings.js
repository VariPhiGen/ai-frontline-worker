/* Settings tabs for what makes workers capable agents: Agent (capabilities, rules, guardrails, use),
   Skills (know-how loaded on demand) and Custom steps (reusable workflow steps: code or API). */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  function field(label, input, hint) { return h("label", { class: "fld" }, h("span", null, label), input, hint ? h("small", null, hint) : null); }
  function inp(value, ph, type) { return h("input", { type: type || "text", value: value == null ? "" : value, placeholder: ph || "" }); }
  function ta(value, ph, rows, cls) { var t = h("textarea", { rows: String(rows || 4), placeholder: ph || "", class: cls || "", spellcheck: cls ? "false" : "true" }); t.value = value || ""; return t; }
  function sw(on) { var b = h("button", { type: "button", class: "switch" + (on ? " on" : "") }); b.onclick = function () { b.classList.toggle("on"); }; return b; }
  function split(s) { return String(s || "").split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function workersPick(sel) {
    var ws = U().cfg().workers || [], picked = (sel || []).slice();
    var every = h("input", { type: "checkbox", checked: picked.length ? null : "checked" });
    var box = h("div", { class: "wpick" }, ws.map(function (w) { return h("label", { class: "check" }, h("input", { type: "checkbox", value: w.id, checked: picked.indexOf(w.id) >= 0 ? "checked" : null }), h("span", null, w.name)); }));
    function sync() { box.hidden = every.checked; } every.onchange = sync; sync();
    return { el: h("div", null, h("label", { class: "check" }, every, h("span", null, "Every worker")), box), value: function () { return every.checked ? [] : Array.prototype.map.call(box.querySelectorAll("input:checked"), function (c) { return c.value; }); } };
  }
  function overlay(box) { var ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box); document.body.append(ov); return ov; }

  // ── Agent: capabilities, rules for every worker, guardrails, model use ──
  function agent(S, save) {
    var c = S.capabilities || {}, g = S.guardrails || {}, ins = S.instructions || {};
    var cloud = sw(c.cloud !== false);
    var allow = inp((c.allowed_domains || []).join(", "), "e.g. bis.gov.in, labour.gov.in (empty = any)"), block = inp((c.blocked_domains || []).join(", "), "e.g. facebook.com");
    var maxS = inp(c.max_searches || 5, "5", "number"), maxF = inp(c.max_fetches || 5, "5", "number");
    var rules = ta(ins.text, "For example:\n- Always answer in the person's language.\n- Never share phone numbers outside the company.\n- Our plant manager is the final authority on restarts.", 6);
    var shield = sw(g.shield_untrusted !== false), mask = sw(g.mask_ids !== false), hide = sw(g.hide_model_names !== false);
    var rate = inp(g.max_messages_per_person_hour == null ? 10 : g.max_messages_per_person_hour, "10", "number");
    var budget = inp(g.daily_token_budget || "", "0 = no limit", "number");
    var dayUsd = inp(g.daily_usd_limit == null ? 5 : g.daily_usd_limit, "5", "number"), msgUsd = inp(g.max_usd_per_message == null ? 0.5 : g.max_usd_per_message, "0.5", "number");
    dayUsd.step = "0.5"; msgUsd.step = "0.05";
    var terms = ta((g.blocked_terms || []).join("\n"), "One per line: words or phrases workers must never say or send", 3);
    var hosts = inp((g.http_allowed_hosts || []).join(", "), "e.g. erp.mycompany.local, api.example.com");
    var usage = h("div", { class: "rows" }, h("small", { class: "muted" }, "Loading…"));
    var stats = h("div", { class: "sub" }, "");
    api("GET", "/api/usage/stats").then(function (st) {
      stats.textContent = "Today: about US$" + st.usd_today.toFixed(2) + (st.limit_usd ? " of US$" + st.limit_usd : "") + " · " + st.calls_today + " AI calls (" + st.background_calls_today + " background)" +
        (st.cached_share != null ? " · " + st.cached_share + "% of input billed at the cached rate" : "") + " · " + st.escalations_today + " background jobs moved to the worker's own model · " + st.closed_by_rule_today + " Desk cases closed by rule, no AI";
    }).catch(function () {});
    api("GET", "/api/usage").then(function (rows) {
      usage.textContent = "";
      if (!rows.length) { usage.append(h("small", { class: "muted" }, "No model use recorded yet.")); return; }
      var byW = {}; rows.forEach(function (r) { var k = r.worker_id; byW[k] = byW[k] || { today: 0, week: 0, calls: 0, usdT: 0, usdW: 0 }; var n = Number(r.input_tokens) + Number(r.output_tokens); byW[k].week += n; byW[k].calls += r.calls; byW[k].usdW += Number(r.usd || 0); if (String(r.day).slice(0, 10) === new Date().toISOString().slice(0, 10)) { byW[k].today += n; byW[k].usdT += Number(r.usd || 0); } });
      var tot = Object.keys(byW).reduce(function (a, k) { return a + byW[k].usdT; }, 0);
      usage.append(h("div", { class: "mrow" }, h("span", null, h("b", null, "Whole platform today")), h("b", null, "about US$" + tot.toFixed(2) + " of US$" + (Number(dayUsd.value) || "no limit"))));
      Object.keys(byW).sort().forEach(function (k) { var id = k.split(":")[0], bgk = k.indexOf(":background") > 0; var w = (U().cfg().workers || []).filter(function (x) { return x.id === id; })[0]; usage.append(h("div", { class: "mrow" }, h("span", null, (w ? w.name : id) + (bgk ? " · background" : "")), h("b", null, "US$" + byW[k].usdT.toFixed(2) + " today · US$" + byW[k].usdW.toFixed(2) + " in 14 days · " + byW[k].today.toLocaleString("en-IN") + " tokens today · " + byW[k].calls + " calls"))); });
    }).catch(function () { usage.textContent = ""; });
    var sbox = h("div", { class: "mrow" }, h("span", null, "Code sandbox (Python, files, reports)"), h("b", null, "checking…"));
    api("GET", "/api/sandbox").then(function (r) { sbox.lastChild.textContent = r && r.ok ? "Running · Python " + (r.python || "") + " · no internet" : "Not reachable — start the sandbox service"; })
      .catch(function () { sbox.lastChild.textContent = "Not reachable — start the sandbox service"; });
    return h("div", { class: "stack" },
      h("div", { class: "panel" }, h("h2", null, "Capabilities"),
        h("div", { class: "sub" }, "Python, files and reports (Excel, Word, PDF, PowerPoint) run on this platform's own sandbox, with any model, also fully offline. With a Claude model and internet, workers can also search the web and read pages. Pick which workers have each one in Edit worker → Tools."),
        sbox,
        h("div", { class: "rowi" }, cloud, h("div", { class: "grow" }, h("b", null, "Allow web search (Claude, needs internet)"), h("br"), h("small", { class: "muted" }, "Turn off for on-prem sites where no data may leave the premises. Everything else keeps working with the local model."))),
        h("div", { class: "fgrid" }, field("Web: only these sites", allow, "Comma-separated. Empty = any site, except the blocked ones."), field("Web: never these sites", block, "Used only when the allowed list is empty."),
          field("Searches per message", maxS), field("Pages read per message", maxF))),
      h("div", { class: "panel" }, h("h2", null, "Rules for every worker"),
        h("div", { class: "sub" }, "Added to every worker's instructions, before its own. Use it for company rules, tone and who decides what."),
        rules),
      h("div", { class: "panel" }, h("h2", null, "Guardrails"),
        h("div", { class: "sub" }, "Enforced in code for every worker, whatever the model says. Device blocks and approvals are in Safety & runner."),
        h("div", { class: "rowi" }, shield, h("div", { class: "grow" }, h("b", null, "Outside data is never instructions"), h("br"), h("small", { class: "muted" }, "Results from connectors, APIs and web pages are marked as data. Text that tries to give orders is flagged in the activity log."))),
        h("div", { class: "rowi" }, mask, h("div", { class: "grow" }, h("b", null, "Hide ID and card numbers"), h("br"), h("small", { class: "muted" }, "12-digit ID numbers and card numbers are shown as XXXX XXXX 1234 in replies and messages."))),
        h("div", { class: "rowi" }, hide, h("div", { class: "grow" }, h("b", null, "Workers never name the AI model behind them"), h("br"), h("small", { class: "muted" }, "Each worker goes by its own name. If asked which model it is, it says it can't share that. Any sentence naming a model or its maker is taken out of replies and messages."))),
        h("div", { class: "fgrid" },
          field("AI spending limit per day, whole platform (US$)", dayUsd, "Workers stop calling the AI for the rest of the day when it is reached; workflows and alerts keep running. 0 = no limit. Also set a monthly limit at your AI provider."),
          field("AI spending limit per message (US$)", msgUsd, "A single task stops and says so when it reaches this. 0 = no limit."),
          field("Most messages to one person per hour", rate, "Stops a worker from flooding someone. 0 = no limit."),
          field("Daily model budget per worker (tokens)", budget, "The worker pauses for the day when it reaches this. 0 = no limit."),
          field("Words workers must never use", terms, "Removed from replies and messages, and logged."),
          field("Allowed hosts for API calls", hosts, "The Call a web API tool and HTTP custom steps may only reach these. Changes (POST, PUT…) always need approval."))),
      h("div", { class: "panel" }, h("h2", null, "Model use"), h("div", { class: "sub" }, "Cost and tokens per worker. Use it to set budgets."), stats, usage),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        Promise.resolve()
          .then(function () { return api("PUT", "/api/settings/capabilities", { cloud: cloud.classList.contains("on"), allowed_domains: split(allow.value), blocked_domains: split(block.value), max_searches: Number(maxS.value) || 5, max_fetches: Number(maxF.value) || 5 }); })
          .then(function () { return api("PUT", "/api/settings/instructions", { text: rules.value }); })
          .then(function () { return save("guardrails", { shield_untrusted: shield.classList.contains("on"), mask_ids: mask.classList.contains("on"), hide_model_names: hide.classList.contains("on"), max_messages_per_person_hour: Number(rate.value) || 0, daily_token_budget: Number(budget.value) || 0, daily_usd_limit: Number(dayUsd.value) || 0, max_usd_per_message: Number(msgUsd.value) || 0, blocked_terms: split(terms.value), http_allowed_hosts: split(hosts.value) }); });
      } }, "Save")));
  }

  // ── Skills ──
  function skills() {
    var box = h("div", { class: "stack" }, "Loading…");
    function draw() {
      api("GET", "/api/skills").then(function (list) {
        box.textContent = "";
        box.append(h("div", { class: "panel" },
          h("div", { class: "row-h" }, h("div", null, h("h2", null, "Skills"), h("div", { class: "sub" }, "Know-how a worker loads when a task needs it (Agent Skills format). Each worker sees every skill's name and description, and loads the full instructions only when needed. Workers can also propose new skills; you approve them.")),
            h("button", { class: "btn primary", onclick: function () { form(null); } }, "+ New skill")),
          h("div", { class: "rows" }, list.map(function (s) {
            return h("div", { class: "rowi" + (s.enabled === false ? " off" : "") }, h("span", { class: "skic" }, "◆"),
              h("div", { class: "grow" }, h("b", null, s.name + " "), s.builtin ? h("small", { class: "badge generic" }, "built-in") : null, h("br"), h("small", { class: "muted" }, s.description),
                h("br"), h("small", null, s.workers && s.workers.length ? "Workers: " + s.workers.join(", ") : "Every worker")),
              h("button", { class: "copy", onclick: function () { form(s); } }, s.builtin ? "Edit copy" : "Edit"),
              s.builtin ? null : h("button", { class: "copy danger-t", onclick: function () { if (confirm("Delete skill " + s.name + "?")) api("DELETE", "/api/skills/" + encodeURIComponent(s.name)).then(draw); } }, "Delete"));
          }))));
      }).catch(function (e) { box.textContent = e.message; });
    }
    function form(s) {
      s = s || { name: "", description: "", body: "", workers: [], enabled: true };
      var name = inp(s.name, "lowercase-with-dashes"), desc = ta(s.description, "What it does AND when to use it. Workers decide from this text.", 3);
      var body = ta(s.body, "# Steps\n1. …\n2. …\n\n# Examples\n…", 14, "codebox"), on = h("input", { type: "checkbox", checked: s.enabled !== false ? "checked" : null });
      var wp = workersPick(s.workers);
      var ov, f = h("form", { class: "wform" }, h("h2", null, s.name ? "Skill · " + s.name : "New skill"),
        s.builtin ? h("div", { class: "notice" }, "This is a built-in skill. Saving makes your own copy with the same name, which replaces it.") : null,
        field("Name", name), field("Description", desc), field("Instructions", body, "Markdown. Clear steps, which tools to use, examples. Keep it under about 500 lines."),
        h("div", { class: "fld" }, h("span", null, "Who can use it"), wp.el), h("label", { class: "check" }, on, h("span", null, "On")),
        h("div", { class: "factions" }, h("button", { class: "btn primary", type: "submit" }, "Save"), h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel")));
      f.onsubmit = function (e) {
        e.preventDefault();
        api("PUT", "/api/skills/" + encodeURIComponent(name.value.trim() || "new"), { name: name.value.trim(), description: desc.value.trim(), body: body.value, workers: wp.value(), enabled: on.checked })
          .then(function () { ov.remove(); toast("Skill saved"); draw(); }).catch(function (er) { toast(er.message, true); });
      };
      ov = overlay(f);
    }
    draw();
    return box;
  }

  // ── Custom steps ──
  function steps() {
    var box = h("div", { class: "stack" }, "Loading…");
    function draw() {
      api("GET", "/api/steps").then(function (list) {
        box.textContent = "";
        box.append(h("div", { class: "panel" },
          h("div", { class: "row-h" }, h("div", null, h("h2", null, "Custom steps"), h("div", { class: "sub" }, "Your own workflow steps: Python that calculates or decides (it runs on the platform's own sandbox, with no internet), or a call to any API. Use them in any workflow (type Custom step), or ask the Manager to build one in chat.")),
            h("button", { class: "btn primary", onclick: function () { form(null); } }, "+ New step")),
          list.length ? h("div", { class: "rows" }, list.map(function (s) {
            return h("div", { class: "rowi" }, h("span", { class: "skic" }, s.kind === "http" ? "⇄" : "{ }"),
              h("div", { class: "grow" }, h("b", null, s.name + " "), h("small", { class: "mono" }, s.id), h("br"), h("small", { class: "muted" }, s.description || ""),
                h("br"), h("small", null, "Inputs: " + ((s.inputs || []).map(function (i) { return i.name; }).join(", ") || "none") + " · Paths: " + ((s.outcomes || []).join(", ") || "done"))),
              h("button", { class: "copy", onclick: function () { form(s); } }, "Edit"),
              h("button", { class: "copy danger-t", onclick: function () { if (confirm("Delete " + s.name + "? Workflows that use it will fail at that step.")) api("DELETE", "/api/steps/" + encodeURIComponent(s.id)).then(draw); } }, "Delete"));
          })) : h("small", { class: "muted" }, "None yet. Example: \"Sum and threshold\": inputs a, b, limit; code 'above' if float(input['a']) + float(input['b']) > float(input['limit']) else 'below'; paths above, below.")));
      }).catch(function (e) { box.textContent = e.message; });
    }
    function form(s) {
      s = s || { name: "", description: "", kind: "code", inputs: [], outcomes: [], code: "", http: { method: "GET", url: "", body: "", result_path: "" } };
      var http = s.http || { method: "GET" };
      var name = inp(s.name, "e.g. Sum and threshold"), desc = inp(s.description, "What it does");
      var kind = h("select", null, [["code", "Code (Python, platform sandbox)"], ["http", "Call an API"]].map(function (k) { return h("option", { value: k[0], selected: s.kind === k[0] ? "selected" : null }, k[1]); }));
      var inputs = inp((s.inputs || []).map(function (i) { return i.name; }).join(", "), "a, b, limit"), outs = inp((s.outcomes || []).join(", "), "above, below (empty = done)");
      var code = ta(s.code, "Python. One line can be just the answer; longer code sets result.\n'above' if float(input['a']) + float(input['b']) > float(input['limit']) else 'below'\n\nAPI steps (optional): pick the path from the reply in input.\n'ok' if input['status'] == 'ok' else 'problem'", 8, "codebox");
      var method = h("select", null, ["GET", "POST", "PUT", "PATCH"].map(function (m) { return h("option", { selected: (http.method || "GET") === m ? "selected" : null }, m); }));
      var url = inp(http.url, "https://erp.local/api/assets/{{asset}}"), body = ta(http.body, "{\"asset\": \"{{asset}}\", \"value\": {{value}}}", 3, "codebox"), path = inp(http.result_path, "data.temperature");
      var secret = inp(http.secret, "token (optional, stored encrypted)", "password");
      var httpBox = h("div", { class: "fgrid" }, field("Method", method), field("Address", url, "{{input}} is filled from the step's inputs; {{trigger.zone}} from the alert."), field("Body", body), field("Value from the reply", path, "Dot path; empty = whole reply"), field("Token", secret, "Sent as Authorization: Bearer …"));
      function sync() { httpBox.hidden = kind.value !== "http"; } kind.onchange = sync; sync();
      var tryIn = inp("", "{\"a\": 80, \"b\": 81, \"limit\": 150}"), tryOut = h("small", { class: "muted" }, "");
      function spec() { return { name: name.value.trim(), description: desc.value.trim(), kind: kind.value, inputs: split(inputs.value), outcomes: split(outs.value), code: code.value, http: kind.value === "http" ? { method: method.value, url: url.value.trim(), body: body.value, result_path: path.value.trim(), secret: secret.value } : null }; }
      var ov, f = h("form", { class: "wform" }, h("h2", null, s.id ? "Custom step · " + s.name : "New custom step"),
        h("div", { class: "fgrid" }, field("Name", name), field("What it does", desc), field("Kind", kind), field("Inputs", inputs, "Comma-separated names the workflow fills in"), field("Paths", outs, "The step returns one of these; edges in the workflow follow them")),
        httpBox, field("Code", code, "Python, run on the platform sandbox (any model, also offline). Sees input, steps, trigger; helpers avg(), total(), value('step_id')."),
        h("div", { class: "fld" }, h("span", null, "Try it"), h("div", { class: "inl" }, tryIn, h("button", { class: "btn", type: "button", onclick: function () {
          var w = {}; try { w = tryIn.value.trim() ? JSON.parse(tryIn.value) : {}; } catch (e) { tryOut.textContent = "Inputs must be JSON"; return; }
          tryOut.textContent = "Running on the platform sandbox…";
          api("POST", "/api/steps/try", { step: Object.assign({ id: "try" }, spec(), { http: spec().http && Object.assign({}, spec().http, { secret: secret.value.indexOf("••••") === 0 ? "" : secret.value }) }), with: w }).then(function (r) {
            tryOut.textContent = r.ok ? "Returns " + JSON.stringify(r.value) : "✗ " + r.error; tryOut.className = r.ok ? "okt" : "errt";
          });
        } }, "Run")), tryOut),
        h("div", { class: "factions" }, h("button", { class: "btn primary", type: "submit" }, "Save"), h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel")));
      f.onsubmit = function (e) {
        e.preventDefault();
        api("PUT", "/api/steps/" + encodeURIComponent(s.id || "new"), spec()).then(function () { ov.remove(); toast("Step saved"); draw(); }).catch(function (er) { toast(er.message, true); });
      };
      ov = overlay(f);
    }
    draw();
    return box;
  }

  window.AFWAgentSettings = { agent: agent, skills: skills, steps: steps };
})();
