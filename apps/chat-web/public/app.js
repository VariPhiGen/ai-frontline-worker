/* Chat-first UI: one chat per worker; cards carry "Get details" to the dashboards. */
(function () {
  var cfg = null, current = null, busy = false;
  var $ = function (id) { return document.getElementById(id); };
  var SUGGEST = {
    manager: ["Show open jobs", "Make a Follow-up Agent that chases escalated jobs", "Let Lone Worker speak Tamil"],
    brain: ["Today's numbers", "Replay the last job", "After the siren, also WhatsApp the shift in-charge"],
    followup: ["Show all follow-ups", "Pause follow-ups for zone 1", "Email the plant head a 6 pm summary"]
  };
  var TITLES = { control_room: "Control room", followups: "Follow-ups", history: "History", insights: "Insights", modules: "Modules" };

  function h(tag, attrs) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k]; if (v == null || v === false) continue;
      if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v); else if (k === "text") e.textContent = v; else e.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; (Array.isArray(c) ? c : [c]).forEach(function (x) { if (x != null && x !== false) e.append(x.nodeType ? x : String(x)); }); }
    return e;
  }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || "null"); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  var history = {};

  fetch("/api/config").then(function (r) { return r.json(); }).then(function (c) {
    cfg = c;
    var t = c.theme || {}, map = { accent: "--accent", accent_text: "--accent-text", accent_soft: "--accent-soft", blue: "--blue", green: "--green", page: "--page", sidebar: "--sidebar", border: "--border", text: "--text", muted: "--muted", font: "--font", mono: "--mono" };
    for (var k in t) if (map[k]) document.documentElement.style.setProperty(map[k], t[k]);
    $("product").textContent = c.product || "AI Frontline Worker";
    document.title = c.product || document.title;
    $("company").textContent = c.company || "";
    $("site").textContent = (c.site && c.site.name) || "";
    $("siteid").textContent = (c.site && c.site.id) || "";
    $("status").textContent = c.rakazo ? "● Workers connected" : "Workers not connected yet";
    $("status").style.color = c.rakazo ? "var(--green)" : "var(--muted)";
    renderWorkers();
    history = store("afw-history") || {};
    pick(store("afw-worker") || (c.workers[0] && c.workers[0].id));
  });

  function renderWorkers() {
    $("workers").textContent = "";
    cfg.workers.forEach(function (w) {
      $("workers").append(h("button", { class: "item" + (w.status === "paused" ? " paused" : ""), "data-worker": w.id, title: w.status === "paused" ? "Paused" : "", onclick: function () { pick(w.id); } }, h("span", { class: "av" }, w.initials || w.name[0]), w.name));
    });
    $("workers").append(h("button", { class: "item add", onclick: function () { window.AFWWorkers.openForm(null); } }, h("span", { class: "av plus" }, "+"), "New worker"));
  }
  function reloadWorkers(focusId) {
    fetch("/api/config").then(function (r) { return r.json(); }).then(function (c) {
      cfg.workers = c.workers; renderWorkers();
      var stillThere = current && cfg.workers.some(function (w) { return w.id === current.id; });
      if (!$("control").hidden) { Array.prototype.forEach.call(document.querySelectorAll("[data-worker]"), function (b) { b.classList.remove("on"); }); return; }
      pick(focusId || (stillThere ? current.id : cfg.workers[0] && cfg.workers[0].id));
    });
  }
  function pick(id) {
    current = cfg.workers.filter(function (w) { return w.id === id; })[0] || cfg.workers[0];
    if (!current) return;
    store("afw-worker", current.id);
    Array.prototype.forEach.call(document.querySelectorAll("[data-worker]"), function (b) { b.classList.toggle("on", b.dataset.worker === current.id); });
    $("wname").textContent = current.name; $("wcode").textContent = (current.code || "") + (current.status === "paused" ? " · paused" : ""); $("wabout").textContent = current.about || "";
    $("input").placeholder = "Message " + current.name + "…";
    $("chips").textContent = "";
    (SUGGEST[current.id] || ["Show open jobs", "What did you do today?"]).forEach(function (s) { $("chips").append(h("button", { type: "button", onclick: function () { send(s); } }, s)); });
    $("msgs").textContent = "";
    (history[current.id] || []).forEach(renderMsg);
    $("side").classList.remove("open");
    $("control").hidden = true; $("chat").hidden = false; $("nav-control").classList.remove("on");
    if (window.AFWControl) window.AFWControl.stop();
    scroll();
  }

  function renderMsg(m) {
    if (m.role === "user") return $("msgs").append(h("div", { class: "msg user" }, m.content));
    var text = String(m.content || "").replace(/```afw-card[\s\S]*?```/g, "").trim();
    if (text) $("msgs").append(h("div", { class: "msg " + (m.error ? "err" : "bot") }, text));
    (m.cards || []).forEach(function (c) { $("msgs").append(card(c)); });
  }

  function card(c) {
    var live = c.kind === "job" && /live/i.test(c.label || "");
    var body = h("div", { class: "cb" },
      h("div", null, h("div", { class: "ct" }, c.title || ""), c.subtitle ? h("div", { class: "cs" }, c.subtitle) : null),
      c.steps ? h("div", { class: "steps" }, c.steps.map(function (s) { return h("div", { class: (s.new && s.status === "done" ? "new " : "") + s.status, title: s.name + ": " + s.status }, h("i"), h("span", null, s.name)); })) : null,
      c.lines && c.lines.length ? h("div", { class: "lines" }, c.lines.map(function (l) { return [h("span", null, l[0]), h("span", null, l[1])]; })) : null,
      c.note ? h("div", { class: "cs" }, c.note) : null);
    var foot = h("div", { class: "cf" },
      (c.actions || []).map(function (a) { return h("button", { class: "btn" + (a.style === "primary" ? " primary" : ""), onclick: function () { send(a.prompt); } }, a.label); }),
      c.details ? h("button", { class: "btn soft right", onclick: function () { details(c.details.page, c.details.event_id); } }, "Get details →") : null);
    return h("div", { class: "card" + (live ? " live" : "") },
      h("div", { class: "ch" }, h("span", null, (live ? "● " : "") + (c.label || c.kind || "")), h("span", { class: "mono" }, c.ref || "")),
      body, foot.childNodes.length ? foot : null);
  }

  function details(page, eventId) {
    var q = eventId ? "?event_id=" + encodeURIComponent(eventId) : "";
    var url = "/details/" + page + q;
    $("dtitle").textContent = (TITLES[page] || page) + (eventId ? " · " + eventId : "");
    $("dframe").src = url; $("dopen").href = url; $("details").hidden = false;
    document.querySelector(".body").classList.add("with-details");
    // Pages are snapshots of the event log: reload them while open (not during a replay).
    clearInterval(details.timer);
    details.timer = setInterval(function () {
      try {
        var doc = $("dframe").contentDocument;
        if (doc && doc.querySelector(".dot.replay")) return;
        $("dframe").contentWindow.location.reload();
      } catch (e) { /* ignore */ }
    }, page === "control_room" ? 3000 : 10000);
  }
  $("dclose").onclick = function () { clearInterval(details.timer); $("details").hidden = true; $("dframe").src = "about:blank"; document.querySelector(".body").classList.remove("with-details"); };
  Array.prototype.forEach.call(document.querySelectorAll("[data-page]"), function (b) { b.onclick = function () { details(b.dataset.page); }; });
  $("menu").onclick = function () { $("side").classList.toggle("open"); };
  // Buttons inside dashboard pages ask the worker through the chat.
  window.addEventListener("message", function (e) { if (e.data && e.data.type === "afw-ask" && typeof e.data.text === "string") send(e.data.text); });

  function send(text) {
    text = String(text || "").trim();
    if (!text || busy || !current) return;
    var list = history[current.id] = history[current.id] || [];
    var msg = { role: "user", content: text }; list.push(msg); renderMsg(msg);
    $("input").value = ""; grow();
    busy = true; $("form").querySelector("button").disabled = true;
    var typing = h("div", { class: "typing" }, current.name + " is working…"); $("msgs").append(typing); scroll();
    var forWorker = current.id;
    fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ worker: forWorker, messages: list.map(function (m) { return { role: m.role, content: m.content }; }) }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        var m = res.ok ? { role: "assistant", content: res.j.text, cards: res.j.cards } : { role: "assistant", content: res.j.error || "Something went wrong", error: true };
        (history[forWorker] = history[forWorker] || []).push(m);
        if (current.id === forWorker) renderMsg(m);
      })
      .catch(function (e) { var m = { role: "assistant", content: "Could not reach the server: " + e.message, error: true }; list.push(m); renderMsg(m); })
      .finally(function () { typing.remove(); busy = false; $("form").querySelector("button").disabled = false; store("afw-history", trim(history)); scroll(); });
  }
  window.AFWUI = { h: h, details: details, send: send, cfg: function () { return cfg; }, reloadWorkers: reloadWorkers };
  $("wedit").onclick = function () { if (current) window.AFWWorkers.openForm(current); };
  $("nav-control").onclick = function () {
    $("chat").hidden = true; $("control").hidden = false;
    Array.prototype.forEach.call(document.querySelectorAll("[data-worker]"), function (b) { b.classList.remove("on"); });
    $("nav-control").classList.add("on"); $("side").classList.remove("open");
    window.AFWControl.start();
  };
  function trim(hh) { var o = {}; for (var k in hh) o[k] = hh[k].slice(-60); return o; }
  function scroll() { var t = $("thread"); t.scrollTop = t.scrollHeight; }
  function grow() { var i = $("input"); i.style.height = "auto"; i.style.height = Math.min(200, i.scrollHeight) + "px"; }
  $("input").addEventListener("input", grow);
  $("input").addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send($("input").value); } });
  $("form").addEventListener("submit", function (e) { e.preventDefault(); send($("input").value); });
})();
