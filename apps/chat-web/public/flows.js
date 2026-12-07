/* Workflow builder: see a workflow as boxes and arrows, change steps and outcomes, check it, save a new version. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var root = document.getElementById("flows"), opts = {}, preview = null;
  var NS = "http://www.w3.org/2000/svg";
  var TYPES = {
    trigger: "Alert comes in", ai_check: "AI check (score)", human_review: "Person reviews (feedback to training)", act: "Switch a device",
    talk: "Message or call someone", assign: "Assign a job", wait_human: "Wait for acknowledgement", ask: "Ask a person and wait (approval or answer)", decide: "Decide (question)",
    follow_up: "Follow-up (keep chasing)", record: "Work order", learn: "Send to model training", close: "Close the job",
    read: "Read a value (sensor, alert, API)", code: "Code (calculate, transform, decide)", custom: "Custom step (from your step library)"
  };
  var OUTCOMES = { ai_check: ["pass", "low_confidence", "failed"], wait_human: ["acknowledged", "timeout"], human_review: ["confirmed", "rejected", "timeout"] };
  var FIELDS = {
    trigger: [], close: [],
    ai_check: [["min_confidence", "Pass at score ≥", "0.9", "number"], ["adaptive", "Learn the threshold from people's reviews", "", "check"], ["spot_check_pct", "Spot-check % of automatic ones", "10", "number"], ["check", "Second opinion from", "foundry (a site model in VariPhi Foundry) / training"], ["model", "Model (name in Foundry, or model id)", "person-in-zone"], ["class", "Class to look for (Foundry)", "person"]],
    human_review: [["question", "Question for the person", "Is there really a person in the zone?"], ["notify", "Tell this role to review", "shift_in_charge"], ["timeout_s", "Wait up to (seconds)", "600", "number"]],
    act: [["device", "Device", "e.g. siren.conveyor_2, pa.zone_1, conveyor.belt_1"], ["service", "Action", "turn_on / turn_off / stop"], ["duration_s", "For (seconds)", "60", "number"], ["text", "PA text", "Please step out of the zone"], ["language", "Language", "hi"]],
    talk: [["to", "To (role or name)", "shift_in_charge"], ["channel", "Channel", "", "channel"], ["language", "Language", "hi"], ["text", "Message", "What to say"], ["purpose", "Purpose (routing)", "safety / ask / chase (optional)"], ["endpoint", "Send through", "", "endpoint"]],
    assign: [["to", "To (role)", "supervisor"], ["task", "Task", "Check the area and close the job"]],
    wait_human: [["to", "Ask (role or name)", "shift_in_charge"], ["timeout_s", "Wait up to (seconds)", "300", "number"]],
    ask: [["to", "Ask (role or name)", "shift_in_charge"], ["question", "Question", "Person in the danger zone. Is the area clear?"], ["answers", "Answers (comma-separated)", "approve, decline"], ["ladder", "Ladder (JSON)", "[{\"channel\":\"whatsapp\",\"wait_s\":120},{\"channel\":\"call\",\"wait_s\":180}]", "json"], ["deadline_s", "Give up after (seconds)", "1800", "number"], ["kind", "Kind", "approval / answer"], ["endpoint", "Send through", "", "endpoint"]],
    decide: [["question", "Question", "Does the person have a valid permit?"], ["options", "Answers (comma-separated)", "yes, no"]],
    follow_up: [["to", "Chase (role)", "supervisor"], ["channels", "Channels in order", "whatsapp, call, email"], ["max_tries", "Tries", "3", "number"], ["cadence_s", "Every (seconds)", "600", "number"], ["until", "Until", "work_order_closed"], ["tell_after_max", "Then tell (role)", "ops_head"]],
    record: [["title", "Work order title", "Conveyor danger zone"], ["kind", "Kind", "safety"]],
    learn: [["reason", "Reason", "Low confidence clip"]],
    read: [["source", "From", "telemetry / trigger / module"], ["asset", "Asset (telemetry)", "conveyor_2"], ["metric", "Metric", "motor_temp_c"], ["field", "Field (alert or API reply)", "confidence"], ["module", "Module (API)", "erp"], ["path", "API path", "/assets/{zone}"], ["unit", "Unit", "°C"]],
    custom: [["step", "Step from the library (id)", "sum-and-threshold"], ["with", "Its inputs (JSON)", "{\"limit\": 150}", "json"]],
    code: [["code", "Code (Python, runs on the platform sandbox)", "'above' if value('t1') + value('t2') > vars['limit'] else 'below'", "code"], ["outcomes", "Paths it can take (comma-separated)", "above, below"], ["vars", "Constants (JSON)", "{\"limit\": 80}", "json"]]
  };
  var META = null, list = [], spec = null, sel = null, dirty = false, LIB = {};

  function outcomes(st) {
    if (st.type === "custom") { var d = LIB[st.step]; var o = d && d.outcomes && d.outcomes.length ? d.outcomes : (st.outcomes && st.outcomes.length ? st.outcomes : ["done"]); return o.concat(["failed"]); }
    if (st.type === "code") return (st.outcomes && st.outcomes.length ? st.outcomes : ["done"]).concat(["failed"]);
    if (st.type === "ask") return (st.answers && st.answers.length ? st.answers : ["approve", "decline"]).concat(["timeout", "failed"]);
    return st.type === "decide" ? (st.options || ["yes", "no"]).concat(["failed"]) : OUTCOMES[st.type] || ["done", "failed"];
  }

  function open(el, o) {
    if (el) root = el;
    opts = o || {}; preview = opts.preview || null;
    if (preview) { spec = JSON.parse(JSON.stringify(preview.spec)); sel = null; dirty = false; }
    root.textContent = "Loading workflows…";
    Promise.all([api("GET", "/api/workflows"), META ? Promise.resolve(META) : api("GET", "/api/lanes"), api("GET", "/api/steps").catch(function () { return []; }), api("GET", "/api/connected").catch(function () { return null; }), api("GET", "/api/channels/overview").catch(function () { return null; })]).then(function (x) {
      list = x[0]; META = x[1]; LIB = {}; (x[2] || []).forEach(function (d) { LIB[d.id] = d; }); CONN = x[3]; ROUTING = x[4];
      if (!spec && list.length) return load(list[0].workflow_id);
      if (!preview && spec && !dirty) return load(spec.workflow_id);
      draw();
    }).catch(function (e) { root.textContent = e.message; });
  }
  function load(id) {
    if (dirty && !confirm("Discard your changes?")) return;
    preview = null;
    api("GET", "/api/workflows/" + encodeURIComponent(id)).then(function (s) { spec = JSON.parse(JSON.stringify(s)); delete spec.created_at; delete spec.note; delete spec.by; sel = null; dirty = false; draw(); });
  }
  function blank() {
    if (dirty && !confirm("Discard your changes?")) return;
    spec = { workflow_id: "new-workflow", version: 1, name: "New workflow", trigger: { module: "vms", alert: "person_in_zone", zone: "" },
      steps: [{ id: "alert", type: "trigger", module: "vms", name: "Alert" }, { id: "close", type: "close", module: "vms", name: "Close" }],
      edges: [{ from: "alert", to: "close", on: "done" }] };
    sel = "alert"; dirty = true; draw();
  }

  // ── Layout: columns by longest path from the alert, rows by module ──
  function layout() {
    var col = {}, lanes = (META.lanes || []).map(function (l) { return l.id; });
    spec.steps.forEach(function (s) { if (s.module && lanes.indexOf(s.module) < 0) lanes.push(s.module); });
    var entry = spec.steps.filter(function (s) { return s.type === "trigger"; })[0] || spec.steps[0];
    col[entry.id] = 0;
    for (var pass = 0; pass < spec.steps.length; pass++) spec.edges.forEach(function (e) { if (col[e.from] != null && (col[e.to] == null || col[e.to] < col[e.from] + 1) && col[e.from] + 1 < 40) col[e.to] = col[e.from] + 1; });
    var maxc = 0; spec.steps.forEach(function (s) { if (col[s.id] == null) col[s.id] = 0; maxc = Math.max(maxc, col[s.id]); });
    var usedLanes = lanes.filter(function (l) { return spec.steps.some(function (s) { return (s.module || lanes[0]) === l; }); });
    var pos = {}, cellUse = {};
    spec.steps.forEach(function (s) {
      var r = usedLanes.indexOf(s.module || lanes[0]), key = col[s.id] + ":" + r;
      var k = cellUse[key] = (cellUse[key] || 0) + 1;
      pos[s.id] = { x: 150 + col[s.id] * 210, y: 50 + r * 112 + (k - 1) * 26, c: col[s.id] };
    });
    return { pos: pos, lanes: usedLanes, w: 150 + (maxc + 1) * 210 + 20, h: 50 + usedLanes.length * 112 };
  }

  function graph() {
    var L = layout();
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + L.w + " " + L.h); svg.setAttribute("class", "wfsvg"); svg.style.minWidth = Math.min(L.w * (root && root.classList.contains("wfpanel") ? 0.55 : 0.8), 1300) + "px";
    var add = function (tag, a, parent) { var e = document.createElementNS(NS, tag); for (var k in a) e.setAttribute(k, a[k]); (parent || svg).appendChild(e); return e; };
    var defs = add("defs", {}); var mk = add("marker", { id: "ah", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, defs); add("path", { d: "M0,0 L10,5 L0,10 z", style: "fill:var(--muted)" }, mk);
    L.lanes.forEach(function (l, i) {
      add("rect", { x: 0, y: 8 + i * 112, width: L.w, height: 104, style: "fill:" + (i % 2 ? "var(--surface)" : "var(--sunken)"), rx: 8 });
      var t = add("text", { x: 14, y: 30 + i * 112, class: "lane" }); t.textContent = ((META.lanes || []).filter(function (x) { return x.id === l; })[0] || { name: l }).name;
    });
    spec.edges.forEach(function (e, i) {
      var a = L.pos[e.from], b = L.pos[e.to]; if (!a || !b) return;
      var x1 = a.x + 84, y1 = a.y + 28, x2 = b.x - 84, y2 = b.y + 28;
      if (b.c <= a.c) { x2 = b.x; y2 = b.y; }
      var mx = (x1 + x2) / 2;
      var bad = /fail|timeout|low|reject|no$|expired/.test(e.on);
      add("path", { d: "M" + x1 + "," + y1 + " C" + mx + "," + y1 + " " + mx + "," + y2 + " " + x2 + "," + y2, fill: "none", style: "stroke:" + (bad ? "var(--red-line)" : "var(--strong)"), "stroke-width": 2, "stroke-dasharray": bad ? "5 4" : "", "marker-end": "url(#ah)" });
      if (e.on !== "done") { var lb = add("text", { x: mx, y: (y1 + y2) / 2 - 6, "text-anchor": "middle", class: "elab" }); lb.textContent = e.on.replace(/_/g, " "); }
    });
    spec.steps.forEach(function (s) {
      var p = L.pos[s.id], g = add("g", { class: "wfn" + (sel === s.id ? " sel" : "") + (s.type === "human_review" ? " hr" : "") + (blockedStep(s) ? " blk" : "") + (missing(s).length ? " off" : ""), transform: "translate(" + (p.x - 84) + "," + p.y + ")" });
      add("rect", { width: 168, height: 56, rx: 12 }, g);
      var t = add("text", { x: 12, y: 23, class: "nm" }, g); t.textContent = trim(s.name || s.id, 20);
      var t2 = add("text", { x: 12, y: 42, class: "ty" }, g); t2.textContent = trim((TYPES[s.type] || s.type) + (s.device ? " · " + s.device : ""), 28);
      if (missing(s).length) {
        t2.textContent = trim("Not connected: " + missing(s).map(function (x) { return SYS[x] || x; }).join(", "), 28); t2.setAttribute("class", "ty offt");
        var ti = add("title", {}, g); ti.textContent = "Not connected: " + missing(s).map(function (x) { return SYS[x] || x; }).join(", ");
      }
      else if (needsNet(s)) { var nt = add("text", { x: 156, y: 19, "text-anchor": "end", class: "net" }, g); nt.textContent = "internet"; }
      g.addEventListener("click", function () { sel = s.id; draw(); });
    });
    return svg;
  }
  // Code runs on the platform; only API nodes to hosts outside the site network need the internet.
  function localUrl(u) {
    try { var host = new URL(String(u).replace(/\{\{[^}]*\}\}/g, "x")).hostname; } catch (e) { return true; }
    return /^(localhost|llm|ollama|host\.docker\.internal)$/.test(host) || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host.indexOf(".") < 0;
  }
  function needsNet(s) {
    if (s.needs_internet) return true;
    var d = s.type === "custom" ? LIB[s.step] : null;
    return !!(d && d.kind === "http" && d.http && d.http.url && !localUrl(d.http.url));
  }
  // Which outside system a step needs, and whether that system is connected (red when it is not).
  var CONN = null, ROUTING = null;
  var SYS = { vms: "Vision VMS", home_assistant: "Home Assistant", telemetry: "VIOT telemetry", erp: "ERP", training: "Model training", foundry: "VariPhi Foundry",
    sumi: "SUMI", whatsapp: "WhatsApp", call: "SUMI calls", telegram: "Telegram", email: "email (SUMI)" };
  function systemsOf(s) {
    var k = String(s.device || "").split(".")[0];
    switch (s.type) {
      case "trigger": return [/telemetry|viot/.test(s.module || (spec.trigger || {}).module || "") ? "telemetry" : "vms"];
      case "ai_check": return s.check === "foundry" || s.module === "foundry" ? ["foundry", "vms"] : s.check === "training" || s.module === "training" ? ["training"] : [];
      case "act": return [s.module === "vms" || k === "pa" || k === "gate" ? "vms" : "home_assistant"];
      case "talk": return [s.channel || "whatsapp"];
      case "ask": return (s.ladder || []).map(function (r) { return r.channel; }).concat(s.channel ? [s.channel] : []);
      case "follow_up": return [(s.channels || [s.channel || "whatsapp", "call"]).filter(function (c) { return !CONN || CONN[c] !== false; }).length ? null : (s.channels || [s.channel || "whatsapp"])[0]];
      case "record": return ["erp"];
      case "learn": return ["training"];
      case "read": return s.source === "trigger" || (!s.asset && !s.path && s.field) ? [] : s.path ? [s.module || "erp"] : ["telemetry"];
      default: return [];
    }
  }
  function missing(s) {
    if (!CONN) return [];
    return systemsOf(s).filter(function (x, i, a) { return x && a.indexOf(x) === i && x !== "app" && CONN[x] === false; });
  }
  function trim(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
  function glob(p, v) { return new RegExp("^" + String(p).split("*").map(function (x) { return x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"); }).join(".*") + "$").test(v); }
  function blockedStep(s) {
    if (!s.device) return false;
    var b = (META.blocked || []).some(function (p) { return glob(p, s.device); });
    var stopOk = /^(stop|turn_off|off)$/.test(String(s.service || s.action || "")) && (META.allow_stop || []).some(function (p) { return glob(p, s.device); });
    return b && !stopOk;
  }

  function editor() {
    var s = spec.steps.filter(function (x) { return x.id === sel; })[0];
    if (!s) return h("div", { class: "wfed" }, h("h3", null, "Trigger"),
      fld("Name", bind(spec, "name")), fld("Workflow id", bind(spec, "workflow_id"), "kebab-case, e.g. conveyor-1-loop"),
      fld("Alert from module", bind(spec.trigger, "module")), fld("Alert type", bind(spec.trigger, "alert")), fld("Zone", bind(spec.trigger, "zone"), "Empty = any zone"),
      h("small", { class: "muted" }, "Click a box to edit that step."));
    var typeSel = h("select", null, Object.keys(TYPES).map(function (t) { return h("option", { value: t, selected: s.type === t ? "selected" : null }, TYPES[t]); }));
    typeSel.onchange = function () { s.type = typeSel.value; dirty = true; draw(); };
    var modSel = h("select", null, (META.lanes || []).map(function (l) { return h("option", { value: l.id, selected: s.module === l.id ? "selected" : null }, l.name); }));
    modSel.onchange = function () { s.module = modSel.value; dirty = true; draw(); };
    var outs = spec.edges.filter(function (e) { return e.from === s.id; });
    var nextBox = h("div", { class: "nexts" }, outs.map(function (e) {
      var o = h("select", null, outcomes(s).map(function (x) { return h("option", { value: x, selected: e.on === x ? "selected" : null }, x.replace(/_/g, " ")); }));
      var t = h("select", null, spec.steps.filter(function (x) { return x.id !== s.id && x.type !== "trigger"; }).map(function (x) { return h("option", { value: x.id, selected: e.to === x.id ? "selected" : null }, x.name || x.id); }));
      o.onchange = function () { e.on = o.value; dirty = true; draw(); }; t.onchange = function () { e.to = t.value; dirty = true; draw(); };
      return h("div", { class: "nx" }, h("span", null, "If"), o, h("span", null, "go to"), t, h("button", { class: "copy danger-t", type: "button", onclick: function () { spec.edges.splice(spec.edges.indexOf(e), 1); dirty = true; draw(); } }, "✕"));
    }));
    return h("div", { class: "wfed" },
      h("h3", null, "Step"),
      fld("Name", bind(s, "name")), fld("Type", typeSel), fld("Module", modSel),
      (FIELDS[s.type] || []).map(function (f) { return f[3] === "check" ? h("label", { class: "check" }, chk(s, f[0]), h("span", null, f[1])) : f[3] === "channel" ? fld(f[1], pickChannel(s)) : f[3] === "endpoint" ? fld(f[1], pickEndpoint(s), "Default route = Settings → Channels and routing decides, with fallbacks.") : fld(f[1], bind(s, f[0], f[2], f[3])); }),
      s.type === "code" ? h("div", { class: "codetest" }, h("button", { class: "btn small", type: "button", onclick: function (e) {
        var out = e.target.parentNode.querySelector("small");
        var sample = {}; spec.steps.forEach(function (x) { if (x.id !== s.id) sample[x.id] = { value: x.type === "read" ? 50 : x.type === "ai_check" ? 0.9 : null, outcome: "done", result: null }; });
        out.textContent = "Running on the platform sandbox…";
        api("POST", "/api/code/try", { code: s.code || "", steps: sample, vars: s.vars || {}, trigger: spec.trigger || {} }).then(function (r) {
          out.textContent = r.ok ? "Returns " + JSON.stringify(r.value) + " with sample values (each read = 50)" : "✗ " + r.error;
          out.className = r.ok ? "okt" : "errt";
        });
      } }, "Try the code"), h("small", { class: "muted" }, "Runs on the platform's own sandbox (no internet) with sample values. Nothing is saved.")) : null,
      needsNet(s) ? h("div", { class: "notice" }, "This node calls an API outside the site network, so it needs the internet. Code nodes and on-site APIs run locally.") : null,
      missing(s).length ? h("div", { class: "notice bad" }, "Not connected: " + missing(s).map(function (x) { return SYS[x] || x; }).join(", ") + ". When the job runs this step fails and the job goes on its “failed” path. Connect it in Settings → Integrations.") : null,
      blockedStep(s) ? h("div", { class: "notice" }, "This device is blocked for AI: the step will be marked “a person must do this”." + (/conveyor/.test(s.device) ? " Use action stop to let the AI stop it (Settings → Safety)." : "")) : null,
      s.type !== "close" ? h("div", null, h("h3", null, "Then"), nextBox,
        h("button", { class: "btn small", type: "button", onclick: function () { var t = spec.steps.filter(function (x) { return x.id !== s.id && x.type !== "trigger"; })[0]; if (!t) return; spec.edges.push({ from: s.id, to: t.id, on: outcomes(s)[0] }); dirty = true; draw(); } }, "+ Add a next step")) : null,
      s.type !== "trigger" ? h("button", { class: "btn danger small", type: "button", onclick: function () {
        spec.steps = spec.steps.filter(function (x) { return x !== s; }); spec.edges = spec.edges.filter(function (e) { return e.from !== s.id && e.to !== s.id; }); sel = null; dirty = true; draw();
      } }, "Delete step") : null);
  }
  // Channels and endpoints come from Settings → Channels and routing, so every integration appears here by itself.
  function pickChannel(s) {
    var chans = (ROUTING && ROUTING.channels) || { whatsapp: "WhatsApp", call: "Phone call", telegram: "Telegram", sms: "SMS", email: "Email", slack: "Slack", teams: "Microsoft Teams", pa: "PA announcement" };
    var el = h("select", null, Object.keys(chans).map(function (k) { return h("option", { value: k, selected: (s.channel || "whatsapp") === k ? "selected" : null }, chans[k]); }));
    el.onchange = function () { s.channel = el.value; if (s.endpoint && !endpointFits(s.endpoint, el.value)) delete s.endpoint; dirty = true; status("Unsaved changes"); draw(); };
    return el;
  }
  function endpointFits(id, ch) { var e = ((ROUTING && ROUTING.endpoints) || []).filter(function (x) { return x.id === id; })[0]; return !e || !ch || e.channels.indexOf(ch) >= 0; }
  function pickEndpoint(s) {
    var ch = s.type === "talk" ? (s.channel || "whatsapp") : null;
    var eps = ((ROUTING && ROUTING.endpoints) || []).filter(function (e) { return e.status !== "gone" && (!ch || e.channels.indexOf(ch) >= 0); });
    var el = h("select", null, [h("option", { value: "" }, "Default route")].concat(eps.map(function (e) { return h("option", { value: e.id, selected: s.endpoint === e.id ? "selected" : null }, e.name + " · " + e.channels.join(", ")); })));
    if (s.endpoint && !eps.some(function (e) { return e.id === s.endpoint; })) el.append(h("option", { value: s.endpoint, selected: "selected" }, s.endpoint));
    el.onchange = function () { if (el.value) s.endpoint = el.value; else delete s.endpoint; delete s.sumi_agent; dirty = true; status("Unsaved changes"); };
    return el;
  }
  function fld(l, el, hint) { return h("label", { class: "fld" }, h("span", null, l), el, hint ? h("small", null, hint) : null); }
  function bind(o, k, ph, type) {
    var v = o[k]; if (Array.isArray(v)) v = v.join(", ");
    if (type === "json" && v && typeof v === "object") v = JSON.stringify(v);
    var i = type === "code" ? h("textarea", { rows: "6", class: "codebox", spellcheck: "false", placeholder: ph || "" }) : h("input", { type: type === "json" ? "text" : (type || "text"), value: v == null ? "" : v, placeholder: ph || "" });
    if (type === "code") i.value = v == null ? "" : v;
    i.oninput = function () {
      var x = i.value;
      if (type === "number") x = x === "" ? undefined : Number(x);
      if (type === "json") { if (x.trim() === "") x = undefined; else { try { x = JSON.parse(x); i.classList.remove("bad"); } catch (e) { i.classList.add("bad"); return; } } }
      if (k === "options" || k === "channels" || k === "outcomes" || k === "answers") x = x.split(",").map(function (y) { return y.trim(); }).filter(Boolean);
      if (x === "" || x === undefined) delete o[k]; else o[k] = x;
      dirty = true; status("Unsaved changes");
    };
    i.onchange = function () { draw(); };
    return i;
  }
  function chk(o, k) { var c = h("input", { type: "checkbox", checked: o[k] ? "checked" : null }); c.onchange = function () { o[k] = c.checked; dirty = true; status("Unsaved changes"); }; return c; }
  var statusEl = null;
  function status(t, cls) { if (statusEl) { statusEl.textContent = t; statusEl.className = "wfstatus " + (cls || ""); } }

  function addStep() {
    var t = prompt("Step type: " + Object.keys(TYPES).filter(function (x) { return x !== "trigger"; }).join(", "), "talk");
    if (!t || !TYPES[t]) return;
    var n = 1, id; do { id = t.replace(/_/g, "-") + (n > 1 ? "-" + n : ""); n++; } while (spec.steps.some(function (s) { return s.id === id; }));
    var mod = { ai_check: "training", human_review: "training", act: "home_assistant", talk: "sumi", assign: "people", wait_human: "people", ask: "people", follow_up: "sumi", record: "erp", learn: "training", decide: "erp", close: "vms" }[t] || "vms";
    spec.steps.push({ id: id, type: t, module: mod, name: TYPES[t] });
    if (sel) { var from = spec.steps.filter(function (s) { return s.id === sel; })[0]; if (from && from.type !== "close") spec.edges.push({ from: sel, to: id, on: outcomes(from)[0] }); }
    sel = id; dirty = true; draw();
  }

  function head(extra) {
    return h("div", { class: "dh" }, h("b", null, preview ? "Proposed change · " + preview.id : "Workflows"), h("span", { class: "grow" }), extra || null,
      h("button", { class: "btn", type: "button", onclick: function () { if (dirty && !confirm("Close without proposing your changes?")) return; dirty = false; if (opts.close) opts.close(); } }, "Close"));
  }
  function propose() {
    api("POST", "/api/workflows/validate", spec).then(function (r) {
      if (!r.ok) { status("✗ " + r.errors.join(" · "), "errt"); return; }
      var note = prompt("What changes, in one line? " + (opts.worker ? opts.worker.name : "The worker") + " sees it in the chat and an admin approves it.", "");
      if (note === null) return;
      note = note.trim() || "Edited in the workflow editor";
      api("PUT", "/api/proposals", { spec: spec, title: note, detail: note, worker_id: opts.worker ? opts.worker.id : undefined }).then(function (pr) {
        dirty = false; status("Proposed as " + pr.id + " · waiting for approval", "okt");
        U().send("I proposed a change to the " + (spec.name || spec.workflow_id) + " workflow (" + pr.id + "): " + note + ". Check it and tell me if anything looks wrong before it is approved.");
      }).catch(function (e) { status("✗ " + e.message, "errt"); });
    });
  }
  function draw() {
    root.textContent = "";
    if (!spec) {
      root.append(head(), h("div", { class: "wfbody" }, h("p", { class: "lead" }, "No workflows yet."), h("button", { class: "btn primary", onclick: blank }, "+ New workflow")));
      return;
    }
    if (preview) {
      root.append(head(), h("div", { class: "wfbody" },
        h("div", { class: "notice" }, "Not live yet. This is " + preview.id + ": " + (preview.title || "") + ". Approve or reject it in the chat."),
        h("div", { class: "wfbar" }, h("button", { class: "btn", onclick: function () { load(spec.workflow_id); } }, "Back to the live version")),
        h("div", { class: "wfcanvas" }, graph())));
      return;
    }
    var admin = U().cfg().user.role === "admin";
    var pick = h("select", { class: "wfpick" }, list.map(function (w) { return h("option", { value: w.workflow_id, selected: w.workflow_id === spec.workflow_id ? "selected" : null }, w.name + " · v" + w.version); }));
    pick.onchange = function () { load(pick.value); };
    statusEl = h("span", { class: "wfstatus" }, dirty ? "Changes not proposed yet" : "Live · v" + spec.version);
    var who = opts.worker ? opts.worker.name : "the worker";
    root.append(head(pick), h("div", { class: "wfbody" },
      h("div", { class: "wfask" },
        h("button", { class: "btn primary", type: "button", onclick: function () { U().prefill("Build a new workflow: when "); } }, "Describe a new workflow"),
        h("button", { class: "btn", type: "button", onclick: function () { U().prefill("Change the " + (spec.name || spec.workflow_id) + " workflow: "); } }, "Ask " + who + " to change this"),
        h("small", { class: "muted" }, "Say it in your words in the chat. " + who + " drafts it, checks it, and puts it here for approval.")),
      h("p", { class: "cs" }, "What happens, step by step, when an alert comes in. " + (admin ? "Edit here or ask in the chat; every change goes to the chat for approval, then becomes a new version." : "Ask the worker in the chat to change it.")),
      admin ? h("div", { class: "wfbar" },
        h("button", { class: "btn", onclick: function () { sel = null; draw(); } }, "Trigger: " + [spec.trigger.module, spec.trigger.alert, spec.trigger.zone].filter(Boolean).join(" · ")),
        h("button", { class: "btn", onclick: addStep }, "+ Add step" + (sel ? " after selected" : "")),
        h("button", { class: "btn", onclick: function () {
          api("POST", "/api/workflows/validate", spec).then(function (r) { status(r.ok ? "✓ Looks right" : "✗ " + r.errors.join(" · "), r.ok ? "okt" : "errt"); });
        } }, "Check"),
        h("button", { class: "btn", onclick: blank }, "+ New"),
        h("button", { class: "btn", onclick: propose }, "Propose my edits"),
        statusEl) : null,
      admin ? h("div", { class: "wfwrap" }, h("div", { class: "wfcanvas" }, graph()), editor()) : h("div", { class: "wfcanvas" }, graph())));
  }

  window.AFWFlows = { open: open };
})();
