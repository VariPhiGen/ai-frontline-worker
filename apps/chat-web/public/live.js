/* Live view: the AI workers and the enterprise systems they work through, driven by real engine events. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var NS = "http://www.w3.org/2000/svg";
  var qs = new URLSearchParams(location.search);
  var token = qs.get("t");
  var kiosk = qs.get("kiosk") === "1";
  var withT = function (u) { return token ? u + (u.indexOf("?") < 0 ? "?" : "&") + "t=" + encodeURIComponent(token) : u; };
  var S = null, pos = {}, names = {}, idleTimer = null;
  var W = 1200, H = 860, CX = 600, CY = 392;
  if (kiosk) document.body.classList.add("kiosk");
  // A TV link can pin the look: ?theme=light or ?theme=dark.
  var tq = qs.get("theme");
  // One worker: ?worker=<id> puts it in the centre and shows only its own work.
  var focus = qs.get("worker") || "";
  if (tq === "light" || tq === "dark") document.documentElement.setAttribute("data-theme", tq);

  function svg(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmtS(s) { if (s == null) return "—"; s = Math.round(s); return s < 60 ? s + " s" : Math.floor(s / 60) + "m " + (s % 60) + "s"; }
  function tick() { $("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }); }
  setInterval(tick, 1000); tick();

  // ── Layout ──
  function layout() {
    var g = { rings: $("rings"), links: $("links"), nodes: $("nodes") };
    g.rings.textContent = g.links.textContent = g.nodes.textContent = "";
    pos = {}; names = {};
    var fw = focus ? S.workers.filter(function (w) { return w.id === focus; })[0] : null;
    var workers = fw ? [] : S.workers.filter(function (w) { return w.id !== "brain"; });
    var brain = fw || S.workers.filter(function (w) { return w.id === "brain"; })[0] || S.workers[0];
    var systems = S.systems;
    svg("ellipse", { cx: CX, cy: CY, rx: 210, ry: 175, class: "orbit" }, g.rings);
    svg("ellipse", { cx: CX, cy: CY, rx: 500, ry: 312, class: "orbit" }, g.rings);
    // Systems around the outside.
    systems.forEach(function (s, i) {
      var a = -Math.PI / 2 + (i / systems.length) * Math.PI * 2;
      pos[s.id] = { x: CX + Math.cos(a) * 500, y: CY + Math.sin(a) * 312, kind: "sys" };
      names[s.id] = s.name;
    });
    // Workers on the inner ring, Brain in the middle.
    if (brain) { pos[brain.id] = { x: CX, y: CY, kind: "wk", r: 58 }; names[brain.id] = brain.name; }
    workers.forEach(function (w, i) {
      var a = -Math.PI / 2 + Math.PI / Math.max(workers.length, 1) + (i / workers.length) * Math.PI * 2;
      pos[w.id] = { x: CX + Math.cos(a) * 210, y: CY + Math.sin(a) * 175, kind: "wk", r: 40 };
      names[w.id] = w.name;
    });
    names.people = names.people || "People";
    // Links.
    systems.forEach(function (s) { if (brain) svg("path", { d: curve(pos[brain.id], pos[s.id]), class: "link" }, g.links); });
    workers.forEach(function (w) { if (brain) svg("line", { x1: pos[w.id].x, y1: pos[w.id].y, x2: CX, y2: CY, class: "link wl" }, g.links); });
    // System nodes.
    systems.forEach(function (s) {
      var p = pos[s.id], gg = svg("g", { class: "sys " + (s.ok === false ? "down" : s.ok ? "ok" : ""), id: "n-" + cssId(s.id), transform: "translate(" + p.x + "," + p.y + ")" }, g.nodes);
      svg("rect", { x: -92, y: -30, width: 184, height: 60, rx: 14 }, gg);
      var t = svg("text", { x: 0, y: -3, "text-anchor": "middle" }, gg); t.textContent = trim(s.name, 18);
      var r = svg("text", { x: 0, y: 17, "text-anchor": "middle", class: "role" }, gg); r.textContent = trim(s.role || s.kind, 26);
    });
    // Worker nodes.
    S.workers.forEach(function (w) {
      var p = pos[w.id]; if (!p) return;
      var gg = svg("g", { class: "wk " + (w.id === "brain" || w.id === focus ? "brain " : "") + (w.paused ? "paused " : "") + (w.status || "idle"), id: "n-" + cssId(w.id), transform: "translate(" + p.x + "," + p.y + ")" }, g.nodes);
      svg("circle", { r: p.r + 26, fill: "url(#" + (w.id === "brain" ? "glowM" : "glowI") + ")", opacity: ".35", class: "halo" }, gg);
      svg("circle", { r: p.r + 8, class: "ring" }, gg);
      svg("circle", { r: p.r, class: "core", style: "fill:" + (window.AFWColor ? window.AFWColor(w) : "") }, gg);
      var t = svg("text", { y: 7, "text-anchor": "middle", style: p.r > 50 ? "font-size:24px" : "" }, gg); t.textContent = w.initials || w.name[0];
      var n = svg("text", { y: p.r + 24, "text-anchor": "middle", class: "nm" }, gg); n.textContent = w.name;
      var d = svg("text", { y: p.r + 42, "text-anchor": "middle", class: "dg", id: "d-" + cssId(w.id) }, gg); d.textContent = w.doing ? trim(w.doing, 30) : "";
    });
  }
  function cssId(id) { return String(id).replace(/[^a-z0-9_-]/gi, "_"); }
  function trim(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
  function curve(a, b) {
    var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    var cx = mx + (CX - mx) * 0.25, cy = my + (CY - my) * 0.25;
    return "M" + a.x + "," + a.y + " Q" + cx + "," + cy + " " + b.x + "," + b.y;
  }

  // ── Packets ──
  function packet(from, to, color, stopHalf) {
    var a = pos[from], b = pos[to];
    if (!a || !b) return;
    var grad = color === "r" ? "glowR" : color === "m" ? "glowM" : "glowI";
    var core = "var(--pk-" + (color === "r" || color === "m" ? color : "i") + ")";
    var gEl = svg("g", {}, $("packets"));
    svg("circle", { r: 22, fill: "url(#" + grad + ")" }, gEl);
    svg("circle", { r: 6.5, style: "fill:" + core }, gEl);
    var trail = svg("path", { d: curve(a, b), fill: "none", style: "stroke:" + core, "stroke-width": 2.5, "stroke-opacity": 0.55, "stroke-dasharray": "0 2000" }, $("packets"));
    var len = trail.getTotalLength(), t0 = performance.now(), dur = 950, end = stopHalf ? 0.55 : 1;
    function step(now) {
      var k = Math.min(1, (now - t0) / dur) * end;
      var pt = trail.getPointAtLength(len * k);
      gEl.setAttribute("transform", "translate(" + pt.x + "," + pt.y + ")");
      trail.setAttribute("stroke-dasharray", (len * k) + " 2000");
      if (k < end) return requestAnimationFrame(step);
      if (stopHalf) { var x = svg("text", { x: pt.x, y: pt.y + 9, "text-anchor": "middle", style: "fill:var(--pk-r);font:800 30px sans-serif" }, $("packets")); x.textContent = "✕"; setTimeout(function () { x.remove(); }, 1600); }
      else flash(to, color);
      gEl.style.transition = trail.style.transition = "opacity .6s"; gEl.style.opacity = trail.style.opacity = 0;
      setTimeout(function () { gEl.remove(); trail.remove(); }, 650);
    }
    requestAnimationFrame(step);
  }
  function flash(id, color) {
    var n = document.getElementById("n-" + cssId(id)); if (!n) return;
    n.classList.add(color === "r" ? "bad" : "hit");
    setTimeout(function () { n.classList.remove("hit"); n.classList.remove("bad"); }, 900);
  }

  // ── Panels ──
  function kpis() {
    var k = S.kpis || {};
    var items = [["Jobs today", k.jobs_today != null ? k.jobs_today : 0], ["Alert → warning", fmtS(k.median_warn_s)], ["Closed with proof", k.closed_with_proof_pct != null ? k.closed_with_proof_pct + "%" : "—"], ["Being chased", k.being_chased || 0], ["Needs a person", k.approvals || 0]];
    $("kpis").innerHTML = items.map(function (x, i) { return '<div class="kpi' + (i === 4 && x[1] ? " warn" : "") + '"><span>' + x[0] + "</span><b>" + esc(x[1]) + "</b></div>"; }).join("");
  }
  var ICON = { done: "", running: "", waiting: "", blocked: "", skipped: "", failed: "" };
  function job() {
    var j = (S.jobs || [])[0];
    if (!j) { $("job").innerHTML = '<h3>Live job</h3><div class="muted">No job yet. Waiting for the next alert.</div>'; return; }
    var steps = j.steps.filter(function (s) { return s.status !== "pending" || !j.closed; });
    $("job").innerHTML = '<h3>' + (j.closed ? "Last job" : "Live job") + '</h3><div class="jh"><span class="jt">' + esc(j.name) + '</span><span class="jid">' + esc(j.event_id) + '</span></div>' +
      '<div class="jz">' + (j.zone ? "Zone " + esc(j.zone) + " · " : "") + new Date(j.opened_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) + (j.closed ? " · closed" : "") + "</div>" +
      '<div class="steps">' + steps.map(function (s) { return '<div class="st ' + s.status + '" data-step="' + esc(s.id) + '"><span class="ic"></span><span>' + esc(s.name) + (s.result ? "<small>" + esc(trim(s.result, 60)) + "</small>" : s.status === "blocked" ? "<small>A person must do this</small>" : "") + "</span></div>"; }).join("") + "</div>";
  }
  function approvals() {
    var a = (S.approvals || []).filter(function (x) { return !focus || x.worker === focus; }), r = focus && focus !== "brain" ? [] : (S.reviews || []);
    $("appr").hidden = !a.length && !r.length;
    $("appr").innerHTML = "<h3>Needs a person</h3>" + a.map(function (x) { return '<div class="ai"><b>✋</b> ' + esc(names[x.worker] || x.worker) + " asks to " + esc(x.title) + "</div>"; }).join("") +
      r.map(function (x) { return '<div class="ai"><b>👁</b> Review: ' + esc(x.question) + ' <span class="muted">(score ' + esc(x.score) + " / " + esc(x.threshold) + ")</span></div>"; }).join("");
  }
  function learning() {
    var m = (S.models || []).filter(function (x) { return x.alerts; });
    $("learn").hidden = !m.length || (focus && focus !== "brain");
    $("learn").innerHTML = "<h3>Learning from people</h3>" + m.map(function (x) {
      return '<div class="lm"><b>' + esc(x.model) + '</b><div class="bar"><i style="width:' + (x.automation_pct || 0) + '%"></i></div><div class="lmr"><span>' + (x.automation_pct || 0) + "% automatic</span><span>threshold " + esc(x.threshold) + (x.threshold < x.start_threshold ? " ↓ from " + esc(x.start_threshold) : "") + "</span><span>" + (x.precision_pct == null ? "" : x.precision_pct + "% agreed") + "</span></div></div>";
    }).join("");
  }
  function feed(text, icon, cls) {
    var el = document.createElement("div");
    el.className = "fe " + (cls || "");
    el.innerHTML = "<span>" + icon + "</span><span>" + text + '</span><span class="t">' + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) + "</span>";
    $("feed").prepend(el);
    while ($("feed").children.length > 30) $("feed").lastChild.remove();
  }
  function caption(text, cls) {
    var c = $("caption"); c.innerHTML = text; c.className = "caption " + (cls || "hot");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { c.className = "caption"; c.textContent = "Watching the enterprise. Waiting for the next alert…"; }, 15000);
  }
  function setDoing(id, status, doing) {
    var n = document.getElementById("n-" + cssId(id)); if (!n) return;
    n.classList.remove("idle", "thinking", "acting", "finishing");
    n.classList.add(status || "idle");
    var d = document.getElementById("d-" + cssId(id)); if (d) d.textContent = status === "idle" ? "" : trim(doing || (status === "thinking" ? "Thinking…" : ""), 30);
  }
  var nm = function (id) { return esc(names[id] || id || ""); };

  // ── Events ──
  var refreshTimer = null;
  function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(load, 700); }
  function onEvent(e) {
    // In one-worker view, skip what other workers do (hand-offs to this worker still show).
    if (focus && e.worker && e.worker !== focus && e.to !== focus) return;
    switch (e.kind) {
      case "worker": setDoing(e.worker, e.status, e.doing); break;
      case "alert":
        packet(pos[e.from] ? e.from : "vms", e.worker || "brain", "i");
        feed("<b>" + nm(pos[e.from] ? e.from : "vms") + "</b> → <b>" + nm(e.worker || "brain") + "</b>: " + esc(e.text) + (e.zone ? " · " + esc(e.zone) : ""), "🚨");
        caption("🚨 " + esc(e.text) + (e.zone ? " · <b>" + esc(e.zone) + "</b>" : ""));
        break;
      case "step":
      case "tool": {
        var target = pos[e.system] ? e.system : null;
        if (e.status === "refused") {
          if (target) packet(e.worker, target, "r", true); flash(e.worker, "r");
          feed("<b>" + nm(e.worker) + "</b>: " + esc(e.title) + " — <b>blocked</b>. " + esc(e.reason || "A person must do this."), "⛔", "bad");
          caption("⛔ " + esc(e.title) + " is blocked for AI — <b>a person must do this</b>", "bad");
        } else if (e.status === "approval") {
          if (target) packet(e.worker, target, "r", true);
          feed("<b>" + nm(e.worker) + "</b> asks a person to approve: " + esc(e.title), "✋");
          caption("✋ " + nm(e.worker) + " is waiting for a person to approve <b>" + esc(e.title) + "</b>");
          refreshSoon();
        } else if (e.status === "running" || (e.status === "done" && e.kind === "tool" && e.worker === "followup")) {
          if (target) packet(e.worker, target, e.write || e.kind === "step" ? "m" : "i");
          if (e.kind === "step" || e.write || e.worker === "followup") caption("<b>" + nm(e.worker) + "</b> → " + nm(target) + ": " + esc(e.title) + (e.device ? " · <span style='font-family:var(--mono)'>" + esc(e.device) + "</span>" : ""));
          if (e.kind === "tool") feed("<b>" + nm(e.worker) + "</b> → " + (target ? nm(target) + ": " : "") + esc(e.title), e.write ? "⚡" : "🔎");
        } else if (e.status === "done" && e.kind === "step") {
          feed("<b>" + nm(e.worker) + "</b> → " + nm(target) + ": " + esc(e.title) + (e.result ? " · " + esc(trim(e.result, 70)) : ""), "✓", "good");
          var row = document.querySelector('.st[data-step="' + e.step + '"]'); if (row) row.classList.add("flash");
          refreshSoon();
        } else if (e.status === "failed") {
          feed("<b>" + nm(e.worker) + "</b>: " + esc(e.title) + " failed · " + esc(e.reason || ""), "⚠", "bad");
        }
        break;
      }
      case "handoff":
        packet(e.worker, e.to, "i");
        feed("<b>" + nm(e.worker) + "</b> → <b>" + nm(e.to) + "</b>: " + esc(trim(e.text, 90)), "🤝");
        caption("🤝 " + nm(e.worker) + " hands work to <b>" + nm(e.to) + "</b>");
        break;
      case "message":
        if (pos[e.from]) packet(e.from, e.worker, "i");
        feed("<b>" + (e.author ? esc(e.author) + (e.channel && !/^(app|api)$/.test(e.channel) ? " (" + esc(e.channel) + ")" : "") : nm(e.from)) + "</b> → <b>" + nm(e.worker) + "</b>: " + esc(trim(e.text, 90)), "💬");
        break;
      case "reply":
        if (pos[e.to]) packet(e.worker, e.to, "i");
        feed("<b>" + nm(e.worker) + "</b> replied" + (e.channel && e.channel !== "app" ? " on " + esc(e.channel) : "") + ": " + esc(trim(e.text, 90)), "↩");
        break;
      case "job":
        if (e.status === "closed") { feed("<b>" + esc(e.event_id) + "</b> closed with proof", "✅", "good"); caption("✅ Job <b>" + esc(e.event_id) + "</b> closed with proof", "hot"); }
        else feed("Job <b>" + esc(e.event_id) + "</b> started · " + esc(e.text), "▶");
        refreshSoon();
        break;
      case "review":
        if (e.status === "pending") {
          packet("brain", pos.people ? "people" : "eventlog", "r", false);
          feed("<b>Model not sure</b> (score " + esc(e.score) + " < " + esc(e.threshold) + "): a person is asked to check", "👁");
          caption("👁 The model is not sure (" + esc(e.score) + "). <b>A person reviews it</b>; their answer trains the model");
        } else {
          if (pos.training) packet(pos.people ? "people" : "brain", "training", "m");
          feed("<b>" + esc(e.by || "A person") + "</b>: " + (e.status === "confirmed" ? "real alert" : "false alarm") + " → sent to model training" + (e.moved ? " · threshold now <b>" + esc(e.threshold) + "</b>" : ""), "🎓", "good");
          caption("🎓 Feedback sent to model training" + (e.moved ? " · threshold now <b>" + esc(e.threshold) + "</b> — more alerts will be automatic" : ""));
        }
        refreshSoon();
        break;
      case "approval":
        if (e.status !== "pending") { feed(esc(e.title) + " — " + esc(e.status) + (e.by ? " by " + esc(e.by) : ""), e.status === "approved" ? "✅" : "✋"); refreshSoon(); }
        break;
    }
  }

  function load() {
    return fetch(withT("/api/live/state")).then(function (r) {
      if (r.status === 401) { location.href = "/login"; throw new Error("signed out"); }
      return r.json();
    }).then(function (st) {
      var shapeKey = JSON.stringify([st.workers.map(function (w) { return w.id + w.paused; }), st.systems.map(function (s) { return s.id + s.ok; })]);
      var first = !S;
      S = st;
      if (first || shapeKey !== load.key) { load.key = shapeKey; layout(); }
      if (st.brand) { $("bname").textContent = st.brand.name || "VariPhi"; $("btag").textContent = st.brand.tagline || "AI Frontline Worker"; }
      var fwk = focus && st.workers.filter(function (w) { return w.id === focus; })[0];
      $("site").textContent = ((st.site && st.site.name) || "") + (fwk ? " · " + fwk.name : "");
      if ($("wpick") && $("wpick").options.length !== st.workers.length + 1) {
        $("wpick").innerHTML = '<option value="">All workers</option>' + st.workers.map(function (w) { return '<option value="' + esc(w.id) + '"' + (w.id === focus ? " selected" : "") + ">" + esc(w.name) + "</option>"; }).join("");
      }
      kpis(); job(); approvals(); learning();
      if (first) (st.recent || []).slice(-12).forEach(function (e) { if (["alert", "job", "handoff"].indexOf(e.kind) >= 0 || e.status === "refused") replayQuiet(e); });
    }).catch(function () {});
  }
  function replayQuiet(e) {
    var t = e.kind === "alert" ? ["🚨", "<b>" + nm(e.from) + "</b>: " + esc(e.text)] : e.kind === "job" ? [e.status === "closed" ? "✅" : "▶", "Job <b>" + esc(e.event_id) + "</b> " + esc(e.status)] : e.kind === "handoff" ? ["🤝", "<b>" + nm(e.worker) + "</b> → <b>" + nm(e.to) + "</b>"] : ["⛔", "<b>" + nm(e.worker) + "</b>: " + esc(e.title) + " — blocked"];
    feed(t[1], t[0], e.status === "refused" ? "bad" : "");
  }

  function connect() {
    var es = new EventSource(withT("/api/live/stream"));
    es.onmessage = function (m) { try { onEvent(JSON.parse(m.data)); } catch (x) { /* ignore */ } };
    es.onerror = function () { es.close(); setTimeout(connect, 3000); };
  }

  load().then(connect);
  setInterval(load, 15000);

  // Presenter tools (not on the TV link).
  if (!kiosk && !token) {
    $("toolbar").hidden = false;
    $("demo").onclick = function () {
      fetch("/api/control/alert", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "conveyor" }) })
        .then(function (r) { if (!r.ok) throw new Error(r.status === 403 ? "Only an admin can fire test alerts" : "Could not fire"); })
        .catch(function (e) { caption(esc(e.message), "bad"); });
    };
  }
  if ($("wpick")) $("wpick").onchange = function () {
    var q = new URLSearchParams(location.search);
    if (this.value) q.set("worker", this.value); else q.delete("worker");
    location.search = q.toString();
  };
  if ($("mode")) $("mode").onclick = function () {
    var dark = document.documentElement.getAttribute("data-theme") === "dark" || (!document.documentElement.getAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches);
    window.AFWTheme.set(dark ? "light" : "dark");
  };
  $("full").onclick = function () { (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(function () {}); };
  var loopMin = Number(qs.get("loop") || 0);
  if (loopMin >= 2 && !token) setInterval(function () { $("demo").click(); }, loopMin * 60000);
})();
