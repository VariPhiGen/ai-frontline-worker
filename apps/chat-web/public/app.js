/* Chat-first UI: one conversation per worker, live replies, tool trail, approval and job cards, "Get details". */
(function () {
  var cfg = null, current = null, busy = false, attached = null, approvalsCache = {}, presence = {};
  var $ = function (id) { return document.getElementById(id); };
  var SUGGEST = {
    manager: ["Show all workers", "Make a Gate Worker for the main gate that speaks Hindi", "Which workflows do we have?"],
    brain: ["Enterprise status", "Who is on shift?", "Every weekday at 9:00, send me a shift briefing", "Look at camera 1"],
    followup: ["Show all follow-ups", "Chase Imran to close work order WO-1 by 5 pm", "Who has not answered today?"]
  };
  var TITLES = { control_room: "Control room", followups: "Follow-ups", history: "History", insights: "Insights", modules: "Modules" };

  function h(tag, attrs) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k]; if (v == null || v === false) continue;
      if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v); else if (k === "text") e.textContent = v; else if (k === "html") e.innerHTML = v; else e.setAttribute(k, v);
    }
    var add = function (x) { if (x == null || x === false) return; if (Array.isArray(x)) return x.forEach(add); e.append(x.nodeType ? x : String(x)); };
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return e;
  }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || "null"); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function api(method, path, body) {
    return fetch(path, { method: method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        if (r.status === 401) { location.href = "/login"; throw new Error("signed out"); }
        return r.text().then(function (t) { var j; try { j = JSON.parse(t); } catch (e) { j = t; } if (!r.ok) throw new Error((j && j.error) || r.status); return j; });
      });
  }
  function toast(msg, bad) {
    var t = h("div", { class: "toast" + (bad ? " bad" : "") }, msg);
    document.body.append(t); setTimeout(function () { t.remove(); }, 3600);
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  /** Small, safe markdown: escape first, then bold, code, headings, bullets, links to dashboards. */
  function md(s) {
    var out = [], list = null, table = null;
    function inline(l) { return l.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/_(Running without a model[^_]*)_/g, "<i>$1</i>"); }
    function closeList() { if (list) { out.push(list === "ol" ? "</ol>" : "</ul>"); list = null; } }
    function cells(l) { return l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return inline(c.trim()); }); }
    function closeTable() {
      if (!table) return;
      // Tables the model writes in Markdown become real tables (scroll sideways when wide).
      var head = table[0], body = table.slice(1).filter(function (r) { return !r.every(function (c) { return /^:?-{2,}:?$/.test(c); }); });
      out.push("<div class='mdtable'><table><thead><tr>" + head.map(function (c) { return "<th>" + c + "</th>"; }).join("") + "</tr></thead><tbody>" +
        body.map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + c + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>");
      table = null;
    }
    esc(s).split("\n").forEach(function (line) {
      if (/^\s*\|.*\|\s*$/.test(line)) { closeList(); if (!table && out[out.length - 1] === "<br>") out.pop(); (table = table || []).push(cells(line)); return; }
      closeTable();
      var l = inline(line);
      if (/^\s*[-*•]\s+/.test(l)) { if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; } out.push("<li>" + l.replace(/^\s*[-*•]\s+/, "") + "</li>"); return; }
      if (/^\s*\d+[.)]\s+/.test(l)) { if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; } out.push("<li>" + l.replace(/^\s*\d+[.)]\s+/, "") + "</li>"); return; }
      closeList();
      if (/^#{1,4}\s/.test(l)) out.push("<b class='mdh'>" + l.replace(/^#+\s/, "") + "</b>");
      else if (/^```/.test(l)) return;
      else if (l.trim() === "") { if (out.length && out[out.length - 1] !== "<br>") out.push("<br>"); }
      else out.push("<p>" + l + "</p>");
    });
    closeTable(); closeList();
    while (out.length && out[out.length - 1] === "<br>") out.pop();
    return out.join("");
  }

  // Light / dark / follow the system.
  (function themeButton() {
    var b = $("theme"); if (!b || !window.AFWTheme) return;
    var ICON = { auto: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 2v12" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>',
      light: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3"/></svg>',
      dark: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z"/></svg>' };
    var NAME = { auto: "System", light: "Light", dark: "Dark" }, NEXT = { auto: "light", light: "dark", dark: "auto" };
    function draw() { var m = window.AFWTheme.get(); b.innerHTML = ICON[m] + "<span>" + NAME[m] + "</span>"; b.title = "Look: " + NAME[m] + ". Click for " + NAME[NEXT[m]] + "."; }
    b.onclick = function () { window.AFWTheme.set(NEXT[window.AFWTheme.get()]); draw(); };
    draw();
  })();

  api("GET", "/api/config").then(function (c) {
    cfg = c;
    // Colours come from the light/dark theme; site.json may only change the font.
    var t = c.theme || {}, map = { font: "--font", mono: "--mono" };
    for (var k in t) if (map[k]) document.documentElement.style.setProperty(map[k], t[k]);
    var b = c.brand || {};
    $("bname").textContent = b.name || c.company || "VariPhi";
    $("btag").textContent = b.tagline || c.product || "AI Frontline Worker";
    if (!b.logo) $("blogo").hidden = true;
    document.title = (b.name ? b.name + " · " : "") + (b.tagline || c.product || document.title);
    $("company").textContent = c.company || "";
    $("site").textContent = (c.site && c.site.name) || "";
    $("company").hidden = true; document.querySelector(".top .sl").hidden = true;
    document.body.classList.toggle("is-admin", c.user.role === "admin");
    if (c.user.role !== "admin") Array.prototype.forEach.call(document.querySelectorAll(".admin-only"), function (e) { e.hidden = true; });
    $("me-name").textContent = c.user.name || c.user.username; $("me-role").textContent = c.user.role === "admin" ? "Admin" : "Operator";
    $("me-av").textContent = (c.user.name || c.user.username || "?")[0].toUpperCase();
    $("logout").hidden = !c.login;
    document.body.classList.toggle("is-admin", c.user.role === "admin");
    engineStatus(c.engine);
    renderWorkers();
    pick(store("afw-worker") || (c.workers[1] && c.workers[1].id) || (c.workers[0] && c.workers[0].id));
  }).catch(function (e) { document.body.textContent = "Could not load: " + e.message; });

  // Model ids shown under their names (e.g. qwen3:8b → VariPhi SLM 8B). Worker models may be "profile:model".
  var MNAMES = {};
  function modelLabel(v) {
    if (!v) return v;
    if (MNAMES[v]) return MNAMES[v];
    var i = String(v).indexOf(":"), rest = i > 0 ? String(v).slice(i + 1) : "";
    return MNAMES[rest] || (rest && !/^\d/.test(rest) ? rest : v);
  }
  function engineStatus(e) {
    var s = $("status");
    if (e && e.model_names) MNAMES = e.model_names;
    if (!e || !e.ok) { s.textContent = "● Worker engine not reachable"; s.style.color = "var(--red)"; return; }
    var m = e.model || {};
    s.textContent = m.provider === "offline" ? "● Offline mode · add a model in Settings" : "● " + (m.name || modelLabel(m.model) || "model") + (m.ready ? "" : " · key missing");
    s.style.color = m.provider === "offline" || !m.ready ? "var(--muted)" : "var(--green)";
    var n = (e.pending_approvals || 0) + (e.open_proposals || 0);
    $("badge").hidden = !n; $("badge").textContent = n;
  }
  setInterval(function () { api("GET", "/api/brain/status").then(function (s) { engineStatus({ ok: true, model: s.model, model_names: s.model_names, pending_approvals: s.pending_approvals, open_proposals: s.open_proposals }); }).catch(function () {}); }, 15000);

  function renderWorkers() {
    $("workers").textContent = "";
    // The search box only shows with many workers. Browsers sometimes autofill it (e.g. with a saved
    // username when a password field is on screen), which used to hide every worker.
    var q = $("wsearch").hidden || cfg.workers.length <= 6 ? "" : ($("wsearch").value || "").toLowerCase();
    $("wcount").textContent = cfg.workers.length > 6 ? "· " + cfg.workers.length : "";
    $("wsearch").hidden = cfg.workers.length <= 6;
    cfg.workers.filter(function (w) { return !q || (w.name + " " + (w.about || "") + " " + (w.code || "")).toLowerCase().indexOf(q) >= 0; }).forEach(function (w) {
      var st = presence[w.id] || {};
      $("workers").append(h("button", { class: "item" + (w.status === "paused" ? " paused" : ""), "data-worker": w.id, "data-state": st.status || "idle", title: w.status === "paused" ? "Paused" : w.about || "", onclick: function () { pick(w.id); } },
        h("span", { class: "av", style: "--wc:" + window.AFWColor(w) }, w.initials || w.name[0]),
        h("span", { class: "grow" }, w.name, h("span", { class: "doing", id: "doing-" + w.id }, st.status && st.status !== "idle" ? (st.doing || "") : ""))));
    });
    if (cfg.user.role === "admin") $("workers").append(h("button", { class: "item add", onclick: function () { window.AFWWorkers.openForm(null); } }, h("span", { class: "av plus" }, "+"), "New worker"));
  }
  function reloadWorkers(focusId) {
    api("GET", "/api/config").then(function (c) {
      cfg.workers = c.workers; renderWorkers();
      if (!$("chat").hidden) pick(focusId || (current && cfg.workers.some(function (w) { return w.id === current.id; }) ? current.id : cfg.workers[0] && cfg.workers[0].id));
    });
  }

  function show(view) {
    ["control", "desk", "team", "settings", "reviews", "people", "chat"].forEach(function (v) { $(v).hidden = v !== view; });
    if (view !== "chat") closeFlows();
    ["nav-control", "nav-desk", "nav-team", "nav-settings", "nav-reviews", "nav-people"].forEach(function (id) { $(id).classList.toggle("on", id === "nav-" + view); });
    if (view === "reviews" && window.AFWReviews) window.AFWReviews.open(); else if (window.AFWReviews) window.AFWReviews.stop();
    if (view === "people" && window.AFWPeople) window.AFWPeople.open();
    if (window.AFWDesk) { if (view === "desk") window.AFWDesk.open(); else window.AFWDesk.stop(); }
    if (view !== "chat") Array.prototype.forEach.call(document.querySelectorAll("[data-worker]"), function (b) { b.classList.remove("on"); });
    $("side").classList.remove("open");
    if (window.AFWControl) { if (view === "control") window.AFWControl.start(); else window.AFWControl.stop(); }
    if (window.AFWControl) { if (view === "team") window.AFWControl.startTeam(); else window.AFWControl.stopTeam(); }
    if (view === "settings" && window.AFWSettings) window.AFWSettings.open();
  }

  function pick(id) {
    current = cfg.workers.filter(function (w) { return w.id === id; })[0] || cfg.workers[0];
    if ($("wlive") && current) $("wlive").href = "/live?worker=" + encodeURIComponent(current.id);
    if (!current) return;
    store("afw-worker", current.id);
    show("chat");
    Array.prototype.forEach.call(document.querySelectorAll("[data-worker]"), function (b) { b.classList.toggle("on", b.dataset.worker === current.id); });
    $("wname").textContent = current.name; $("wcode").textContent = (current.code || "") + (current.status === "paused" ? " · paused" : "") + (current.model ? " · " + modelLabel(current.model) : "");
    $("wabout").textContent = current.about || "";
    $("wedit").hidden = cfg.user.role !== "admin";
    $("input").placeholder = "Message " + current.name + "…";
    $("chips").textContent = "";
    (SUGGEST[current.id] || ["What can you do?", "Enterprise status", "What do you remember?"]).forEach(function (s) { $("chips").append(h("button", { type: "button", onclick: function () { send(s); } }, s)); });
    $("msgs").textContent = "";
    var tid = store("afw-thread-" + current.id);
    if (tid) loadThread(tid, current.id);
    else $("msgs").append(h("div", { class: "msg bot" }, "Hello. I'm " + current.name + ". " + (current.about || "")));
    scroll();
  }

  function loadThread(tid, forWorker) {
    api("GET", "/api/threads/" + encodeURIComponent(tid)).then(function (t) {
      if (!current || current.id !== forWorker) return;
      $("msgs").textContent = "";
      var aprIds = [];
      t.messages.forEach(function (m) {
        if (m.role === "user" && m.author === "sumi") {
          // A call or message result the platform put in this chat; the worker's answer follows it.
          var first = (m.content.filter(function (b) { return b.type === "text"; })[0] || {}).text || "";
          $("msgs").append(h("div", { class: "msg note" }, "📞 " + first.replace(/^\(result\)\s*/, "").split("\n")[0].replace(/ Tell the user.*$/, "")));
          return;
        }
        if (m.role === "user") {
          var txt = m.content.filter(function (b) { return b.type === "text"; }).map(function (b) { return b.text; }).join("\n");
          var imgs = m.content.filter(function (b) { return b.type === "image"; }).length;
          if (txt || imgs) $("msgs").append(h("div", { class: "msg user" }, (imgs ? "📷 " : "") + txt));
          return;
        }
        var trail = m.content.filter(function (b) { return b.type === "tool_use"; });
        var text = m.content.filter(function (b) { return b.type === "text"; }).map(function (b) { return b.text; }).join("");
        if (text) {
          $("msgs").append(h("div", { class: "msg bot", html: md(text) }));
          (text.match(/APR-\d{4}/g) || []).forEach(function (id) { if (aprIds.indexOf(id) < 0) aprIds.push(id); });
        }
        if (trail.length) $("msgs").append(h("div", { class: "trail" }, trail.map(function (u) { return h("span", { class: "tchip done" }, u.name.replace(/__/g, " · ").replace(/_/g, " ")); })));
      });
      if (aprIds.length) api("GET", "/api/approvals").then(function (list) {
        list.filter(function (a) { return aprIds.indexOf(a.id) >= 0 && a.status === "pending"; }).forEach(function (a) { $("msgs").append(approvalCard(a)); });
        scroll();
      });
      scroll();
    }).catch(function () { store("afw-thread-" + forWorker, null); });
  }

  // ── Cards ──
  function proposalCard(c) {
    shownProposals[c.id] = true;
    var d = c.diff || {}, foot = h("div", { class: "cf" });
    var list = function (cls, sign, items) { return items && items.length ? items.map(function (t) { return h("div", { class: "dl " + cls }, h("b", null, sign), h("span", null, t)); }) : []; };
    var lines = [].concat(d.trigger ? [h("div", { class: "dl" }, h("b", null, "⚡"), h("span", null, d.trigger))] : [], list("add", "+", d.added), list("del", "−", d.removed), list("chg", "~", d.changed), list("path", "→", d.paths));
    function done(r) {
      foot.textContent = "";
      var ok = r.status === "applied" || r.status === "accepted";
      foot.append(h("span", { class: ok ? "okt" : "muted" }, ok ? "Approved · " + (r.saved ? (r.saved.name || c.workflow_id) + " v" + r.saved.version + " is now live" : "saved") : "Rejected · nothing changed"));
      engineRefresh();
    }
    if (c.status === "open" && c.admin) {
      var decide = function (d2) { return function () {
        Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = true; });
        api("POST", "/api/proposals/" + encodeURIComponent(c.id), { decision: d2 }).then(function (r) {
          done(r);
          if (!$("flows").hidden) openFlows();
          if (current) send((d2 === "accept" ? "I approved " : "I rejected ") + c.id + (d2 === "accept" && r.saved ? ". " + (r.saved.name || c.workflow_id) + " v" + r.saved.version + " is live now." : ". Keep the current version."));
        }).catch(function (x) { toast(x.message, true); Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = false; }); });
      }; };
      foot.append(h("button", { class: "btn primary", onclick: decide("accept") }, "Approve change"), h("button", { class: "btn", onclick: decide("reject") }, "Reject"));
    } else foot.append(h("span", { class: "muted" }, c.status === "open" ? "Waiting for an admin to approve" : c.status === "applied" ? "Approved and live" : c.status));
    if (c.spec) foot.append(h("button", { class: "btn soft right", onclick: function () { openFlows({ spec: c.spec, id: c.id, title: c.title }); } }, "See the new version"));
    return h("div", { class: "card appr wfchange" },
      h("div", { class: "ch" }, h("span", null, d.new_workflow ? "New workflow" : "Workflow change" + (c.version ? " · now v" + c.version : "")), h("span", { class: "mono" }, c.id)),
      h("div", { class: "cb" }, h("div", { class: "ct sm" }, c.title), c.detail && c.detail !== c.title ? h("div", { class: "cs" }, c.detail) : null,
        lines.length ? h("div", { class: "diff" }, lines) : (c.spec ? null : h("div", { class: "cs" }, "An idea for a person to review; no new version attached."))),
      foot);
  }
  function card(c) {
    if (c.kind === "proposal") return shownProposals[c.id] ? h("span") : proposalCard(c);
    var live = c.kind === "job" && /live/i.test(c.label || "");
    var body = h("div", { class: "cb" },
      h("div", null, h("div", { class: "ct" }, c.title || ""), c.subtitle ? h("div", { class: "cs" }, c.subtitle) : null),
      c.steps ? h("div", { class: "steps" }, c.steps.map(function (s) { return h("div", { class: (s.new && s.status === "done" ? "new " : "") + s.status, title: s.name + ": " + s.status }, h("i"), h("span", null, s.name)); })) : null,
      c.lines && c.lines.length ? h("div", { class: "lines" }, c.lines.map(function (l) { return [h("span", null, l[0]), h("span", null, l[1])]; })) : null,
      c.note ? h("div", { class: "cs" }, c.note) : null);
    var foot = h("div", { class: "cf" },
      c.ack ? h("button", { class: "btn primary", onclick: function (e) { api("POST", "/api/runs/" + encodeURIComponent(c.ack) + "/ack", {}).then(function () { e.target.textContent = "Acknowledged ✓"; e.target.disabled = true; }).catch(function (x) { toast(x.message, true); }); } }, "Acknowledge") : null,
      c.details ? h("button", { class: "btn soft right", onclick: function () { details(c.details.page, c.details.event_id); } }, "Open details") : null);
    return h("div", { class: "card" + (live ? " live" : "") },
      h("div", { class: "ch" }, h("span", null, (live ? "● " : "") + (c.label || c.kind || "")), h("span", { class: "mono" }, c.ref || "")),
      body, foot.childNodes.length ? foot : null);
  }
  function fileCard(c) {
    var url = c.session ? "/api/sandbox-files/" + encodeURIComponent(c.session) + "/" + encodeURIComponent(c.name)
      : "/api/files/" + encodeURIComponent(c.file_id) + (c.profile ? "?profile=" + encodeURIComponent(c.profile) : "");
    var ext = String(c.name || "").split(".").pop().toLowerCase();
    var kind = { xlsx: "Excel", xls: "Excel", csv: "CSV", docx: "Word", pptx: "PowerPoint", pdf: "PDF", png: "Image", jpg: "Image", jpeg: "Image", svg: "Image", json: "JSON", txt: "Text", md: "Text", html: "Web page", zip: "Archive" }[ext] || "File";
    var size = c.size ? (c.size > 1048576 ? (c.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(c.size / 1024)) + " KB") : "";
    var img = /^(png|jpe?g|svg)$/.test(ext) ? h("img", { class: "fileprev", src: url + (url.indexOf("?") < 0 ? "?" : "&") + "inline=1", alt: c.name }) : null;
    return h("div", { class: "card filecard" },
      img,
      h("div", { class: "cb row" }, h("span", { class: "fileic" }, ext.slice(0, 4).toUpperCase() || "FILE"),
        h("div", { class: "grow" }, h("div", { class: "ct sm" }, c.name), h("div", { class: "cs" }, [kind, size].filter(Boolean).join(" · "))),
        h("a", { class: "btn", href: url, download: c.name }, "Download")));
  }
  function detailsCard(c) {
    return h("div", { class: "card" }, h("div", { class: "cb row" }, h("div", { class: "grow" }, h("div", { class: "ct sm" }, c.title)), h("button", { class: "btn soft", onclick: function () { details(c.page, c.event_id); } }, "Open details")));
  }
  function approvalCard(a) {
    var foot = h("div", { class: "cf" });
    var input = a.input || {};
    var summary = Object.keys(input).slice(0, 6).map(function (k) { return [h("span", null, k), h("span", { class: "mono" }, typeof input[k] === "object" ? JSON.stringify(input[k]).slice(0, 80) : String(input[k]).slice(0, 120))]; });
    if (a.status === "pending" && cfg.user.role === "admin") {
      var decide = function (d) { return function () {
        Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = true; });
        api("POST", "/api/approvals/" + a.id, { decision: d }).then(function (r) { foot.textContent = ""; foot.append(h("span", { class: r.status === "approved" ? "okt" : "muted" }, r.note)); engineRefresh(); })
          .catch(function (x) { toast(x.message, true); Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = false; }); });
      }; };
      foot.append(h("button", { class: "btn primary", onclick: decide("approve") }, "Approve"), h("button", { class: "btn", onclick: decide("decline") }, "Decline"));
    } else foot.append(h("span", { class: "muted" }, a.status === "pending" ? "Waiting for an admin to approve" : a.status));
    return h("div", { class: "card appr" },
      h("div", { class: "ch" }, h("span", null, "Needs approval"), h("span", { class: "mono" }, a.id)),
      h("div", { class: "cb" }, h("div", { class: "ct sm" }, (a.worker || a.worker_id) + " wants to: " + (a.title || a.tool)), h("div", { class: "cs" }, a.reason || ""), summary.length ? h("div", { class: "lines" }, summary) : null),
      foot);
  }
  function engineRefresh() { api("GET", "/api/brain/status").then(function (s) { engineStatus({ ok: true, model: s.model, model_names: s.model_names, pending_approvals: s.pending_approvals, open_proposals: s.open_proposals }); }).catch(function () {}); }

  function details(page, eventId) {
    var q = eventId ? "?event_id=" + encodeURIComponent(eventId) : "";
    var url = "/details/" + page + q;
    $("dtitle").textContent = (TITLES[page] || page) + (eventId ? " · " + eventId : "");
    closeFlows();
    $("dframe").src = url; $("dopen").href = url; $("details").hidden = false;
    document.querySelector(".body").classList.add("with-details");
    clearInterval(details.timer);
    details.timer = setInterval(function () {
      try { var doc = $("dframe").contentDocument; if (doc && doc.querySelector(".dot.replay")) return; $("dframe").contentWindow.location.reload(); } catch (e) { /* ignore */ }
    }, page === "control_room" ? 3000 : 10000);
  }
  $("dclose").onclick = function () { clearInterval(details.timer); $("details").hidden = true; $("dframe").src = "about:blank"; document.querySelector(".body").classList.remove("with-details"); };
  Array.prototype.forEach.call(document.querySelectorAll("[data-page]"), function (b) { b.onclick = function () { details(b.dataset.page); }; });
  $("menu").onclick = function () { $("side").classList.toggle("open"); };
  window.addEventListener("message", function (e) {
    if (!e.data || e.data.type !== "afw-ask" || typeof e.data.text !== "string") return;
    var m = e.data.text.match(/^Acknowledge (EV-\d{8}-\d{4})/);
    if (m) return api("POST", "/api/runs/" + m[1] + "/ack", {}).then(function () { toast("Acknowledged " + m[1]); }).catch(function (x) { toast(x.message, true); });
    if ($("chat").hidden && current) pick(current.id);
    send(e.data.text);
  });

  // ── Sending, with live replies ──
  $("file").onchange = function () {
    var f = this.files[0]; if (!f) return;
    if (f.size > 4 * 1024 * 1024) { toast("Photo is over 4 MB", true); return; }
    var r = new FileReader();
    r.onload = function () { attached = { media_type: f.type, data: String(r.result).split(",")[1], name: f.name }; $("attached").hidden = false; $("attached").textContent = "📷 " + f.name + "  ✕"; };
    r.readAsDataURL(f);
  };
  $("attached").onclick = function () { attached = null; $("attached").hidden = true; $("file").value = ""; };

  function send(text, opts) {
    text = String(text || "").trim();
    if ((!text && !attached) || busy || !current) return Promise.resolve("");
    var spoken = !!(opts && opts.voice);
    // Resolves with the worker's final reply (voice mode speaks it).
    var finish, finished = new Promise(function (r) { finish = r; });
    var forWorker = current.id;
    var userMsg = h("div", { class: "msg user" }, (attached ? "📷 " : "") + (spoken ? "🎙️ " : "") + text);
    $("msgs").append(userMsg);
    (text.match(/PR-\d{4}/g) || []).forEach(function (id) { if (!shownProposals[id] && !/^I (approved|rejected) /.test(text)) { shownProposals[id] = true; addProposal(id, userMsg); } });
    $("input").value = ""; grow();
    busy = true; $("form").querySelector(".send").disabled = true;
    var trail = h("div", { class: "trail" }), bubble = h("div", { class: "msg bot" }), typing = h("div", { class: "typing" }, current.name + " is working…");
    $("msgs").append(trail, bubble, typing); scroll();
    var acc = "", chips = {};
    // Spoken messages are marked so the worker reads back before any action (speech can be misheard).
    var body = { text: spoken ? "(voice) " + text : text || "What is in this photo?", thread_id: store("afw-thread-" + forWorker) || undefined };
    if (attached) body.images = [{ media_type: attached.media_type, data: attached.data }];
    attached = null; $("attached").hidden = true; $("file").value = "";
    fetch("/api/chat/" + encodeURIComponent(forWorker), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) {
        if (r.status === 401) { location.href = "/login"; return; }
        if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || r.status); });
        var reader = r.body.getReader(), dec = new TextDecoder(), buf = "";
        function pump() {
          return reader.read().then(function (x) {
            if (x.done) return;
            buf += dec.decode(x.value, { stream: true });
            var i;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              var raw = buf.slice(0, i); buf = buf.slice(i + 2);
              var line = raw.split("\n").filter(function (l) { return l.indexOf("data:") === 0; }).map(function (l) { return l.slice(5).trim(); }).join("");
              if (line) { try { onEvent(JSON.parse(line)); } catch (e) { /* partial */ } }
            }
            return pump();
          });
        }
        return pump();
      })
      .catch(function (e) { bubble.className = "msg err"; bubble.textContent = "Could not reach the worker: " + e.message; })
      .finally(function () { typing.remove(); busy = false; $("form").querySelector(".send").disabled = false; if (!trail.childNodes.length) trail.remove(); scroll(); finish(bubble.className === "msg err" ? bubble.textContent : acc); });

    return finished;

    function onEvent(ev) {
      if (ev.type === "text") {
        if (ev.depth) return;
        acc += ev.delta; bubble.innerHTML = md(acc); scroll();
        if (opts && opts.onText) opts.onText(acc); // voice mode speaks each sentence as soon as it is complete
      } else if (ev.type === "tool") {
        var key = ev.id + (ev.depth || 0);
        var label = (ev.depth ? "↳ " + ev.worker + ": " : "") + (ev.title || ev.name);
        if (!chips[key]) { chips[key] = h("span", { class: "tchip" }, label); trail.append(chips[key]); }
        chips[key].className = "tchip " + ev.status;
        if (ev.status === "failed") chips[key].title = ev.error || "";
        if (ev.depth === 0 || !ev.depth) { if (acc && ev.status === "running") { acc += "\n\n"; } }
        scroll();
      } else if (ev.type === "approval") {
        approvalsCache[ev.approval.id] = ev.approval;
        $("msgs").insertBefore(approvalCard(ev.approval), typing); engineRefresh();
      } else if (ev.type === "card") {
        if (ev.card.type === "details") $("msgs").insertBefore(detailsCard(ev.card), typing);
        else if (ev.card.type === "file") $("msgs").insertBefore(fileCard(ev.card), typing);
      } else if (ev.type === "error") {
        bubble.className = "msg err"; bubble.textContent = ev.message;
      } else if (ev.type === "done") {
        if (ev.thread_id) store("afw-thread-" + forWorker, ev.thread_id);
        if (ev.text) bubble.innerHTML = md(ev.text); // the final, filtered reply
        finish(ev.text || acc);
        if (!bubble.textContent.trim()) bubble.remove();
        api("POST", "/api/cards", { text: ev.text || acc }).then(function (cards) { cards.forEach(function (c) { $("msgs").append(card(c)); }); scroll(); }).catch(function () {});
      }
    }
  }

  // Live presence: each worker's mark in the sidebar shows what it is doing right now.
  function watchPresence() {
    var es;
    try { es = new EventSource("/api/live/stream"); } catch (e) { return; }
    es.onmessage = function (m) {
      var e; try { e = JSON.parse(m.data); } catch (x) { return; }
      // A call or message result landed in a chat: show it if that chat is open.
      if (e.kind === "thread" && current && e.worker === current.id && store("afw-thread-" + current.id) === e.thread_id && !busy) { loadThread(e.thread_id, current.id); return; }
      if (e.kind !== "worker" || !e.worker) return;
      presence[e.worker] = { status: e.status, doing: e.doing };
      var b = document.querySelector('[data-worker="' + e.worker + '"]'); if (!b) return;
      b.setAttribute("data-state", e.status || "idle");
      var d = document.getElementById("doing-" + e.worker); if (d) d.textContent = e.status && e.status !== "idle" ? (e.doing || (e.status === "thinking" ? "Thinking" : "")) : "";
    };
    es.onerror = function () { es.close(); setTimeout(watchPresence, 5000); };
  }
  setTimeout(watchPresence, 500);

  window.AFWUI = { prefill: function (t) { var i = $("input"); i.value = t; grow(); i.focus(); i.setSelectionRange(t.length, t.length); }, addProposal: addProposal, h: h, md: md, api: api, toast: toast, details: details, send: send, cfg: function () { return cfg; }, reloadWorkers: reloadWorkers, show: show, pick: pick, approvalCard: approvalCard, engineRefresh: engineRefresh, current: function () { return current && current.id; } };
  $("wedit").onclick = function () { if (current) window.AFWWorkers.openForm(current); };
  $("wnew").onclick = function () { if (!current) return; store("afw-thread-" + current.id, null); pick(current.id); };
  $("nav-control").onclick = function () { show("control"); };
  $("nav-team").onclick = function () { show("team"); };
  $("nav-settings").onclick = function () { show("settings"); };
  $("nav-reviews").onclick = function () { show("reviews"); };
  $("nav-people").onclick = function () { show("people"); };
  $("nav-desk").onclick = function () { show("desk"); };
  // Workflows live beside the worker's chat. Changes become proposals that a person approves there.
  function openFlows(preview) {
    $("dclose").onclick();
    $("flows").hidden = false; document.querySelector(".body").classList.add("with-details", "with-flows");
    window.AFWFlows.open($("flows"), { worker: current, preview: preview, close: closeFlows });
  }
  function closeFlows() { if ($("flows").hidden) return; $("flows").hidden = true; document.querySelector(".body").classList.remove("with-details", "with-flows"); }
  $("wflows").onclick = function () { if ($("flows").hidden) openFlows(); else closeFlows(); };
  var shownProposals = {};
  function addProposal(id, after) {
    return api("GET", "/api/proposal-card/" + encodeURIComponent(id)).then(function (c) { var el = proposalCard(c); if (after && after.parentNode) after.parentNode.insertBefore(el, after.nextSibling); else $("msgs").append(el); scroll(); });
  }
  $("wsearch").addEventListener("input", function () { renderWorkers(); });
  function reviewBadge() { api("GET", "/api/reviews?status=pending").then(function (l) { $("rbadge").hidden = !l.length; $("rbadge").textContent = l.length; }).catch(function () {}); }
  setInterval(reviewBadge, 10000); setTimeout(reviewBadge, 1500);
  if (/[?&]review=/.test(location.search)) setTimeout(function () { show("reviews"); }, 800);
  $("logout").onclick = function () { api("POST", "/api/auth/logout", {}).then(function () { location.href = "/login"; }); };
  function scroll() { var t = $("thread"); t.scrollTop = t.scrollHeight; }
  function grow() { var i = $("input"); i.style.height = "auto"; i.style.height = Math.min(200, i.scrollHeight) + "px"; }
  $("input").addEventListener("input", grow);
  $("input").addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send($("input").value); } });
  $("form").addEventListener("submit", function (e) { e.preventDefault(); send($("input").value); });
})();
