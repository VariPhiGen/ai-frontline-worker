/* Control room: draws whatever workflow is running from its spec and event rows. */
(function () {
  var h = AFW.h, d = AFW.data, now = function () { return Date.now(); };
  var app = document.getElementById("app");
  var STEP_W = 168, STEP_H = 78, COL_W = 196, LANE_H = 104, LANE_LABEL = 150, TOP = 8;
  var BLOCK = (d.blocked_devices || []).map(function (p) { return new RegExp("^" + p.split("*").map(function (x) { return x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"); }).join(".*") + "$"); });
  function lockedDevice(dev) { return !!dev && BLOCK.some(function (re) { return re.test(dev); }); }
  var replay = { on: d.mode === "replay", speed: 2, t0: null, cursor: 0 };

  function rowsAt(limitMs) {
    var rows = d.events || [];
    if (!replay.on || limitMs == null) return rows;
    return rows.filter(function (r) { return AFW.ms(r.created_at) <= limitMs; });
  }
  function stateOf(rows) {
    var s = {};
    rows.forEach(function (r) {
      var p = s[r.step_id] || {};
      s[r.step_id] = { status: r.status, result: r.result || p.result, started_at: r.started_at || p.started_at, ended_at: r.ended_at || p.ended_at, edge_taken: r.edge_taken || p.edge_taken, actor: r.actor || p.actor, confidence: r.confidence != null ? r.confidence : p.confidence };
    });
    return s;
  }

  if (!d.run) return renderWaiting();
  var spec = d.spec, run = d.run;
  var L = window.AFWLayout(spec, d.lanes);

  function renderWaiting() {
    var t = d.today || {};
    app.append(AFW.topbar("Control room"),
      h("main", null,
        h("div", { class: "card", style: { padding: "80px 40px", display: "flex", flexDirection: "column", alignItems: "center", gap: "16px" } },
          h("span", { class: "dot", style: { width: "18px", height: "18px", boxShadow: "0 0 0 10px rgba(31,157,99,.15)" } }),
          h("h1", { style: { fontSize: "44px" } }, "Waiting for the next event"),
          h("div", { class: "sub" }, (d.armed || []).length + " workflows armed · " + (d.armed || []).map(function (w) { return w.name + " v" + w.version; }).join(" · "))),
        kpis(t),
        d.last_job ? h("div", { class: "card", style: { padding: "18px 22px" } },
          h("div", { class: "label" }, "Last job"),
          h("div", { style: { fontSize: "22px", fontWeight: 600, marginTop: "6px" } }, d.last_job.name + " · ", h("span", { class: "mono" }, d.last_job.event_id)),
          h("div", { style: { color: "var(--green)", fontWeight: 600, marginTop: "4px" } }, d.last_job.result + (d.last_job.close_s != null ? " · " + AFW.dur(d.last_job.close_s) : ""))) : null));
  }
  function kpis(t) {
    return h("div", { class: "kpis" },
      kpi("Jobs today", t.jobs_today != null ? t.jobs_today : "—"),
      kpi("Median alert → warning", AFW.dur(t.median_warn_s)),
      kpi("Median alert → closure", AFW.dur(t.median_close_s)),
      kpi("Closed with proof", t.closed_with_proof_pct != null ? t.closed_with_proof_pct + " %" : "—"));
  }
  function kpi(n, v) { return h("div", { class: "card kpi" }, h("span", { class: "n" }, n), h("span", { class: "v" }, String(v))); }

  // ── Static frame ──
  var t0 = AFW.ms(run.opened_at);
  var warnEl = h("span", { style: { fontSize: "30px", fontWeight: 700, color: "var(--green)" } }, "--:--");
  var closeEl = h("span", { style: { fontSize: "30px", fontWeight: 700, color: "var(--accent-text)" } }, "--:--");
  var liveEl = h("div", { class: "live" });
  var newIn = spec.version;
  var top = AFW.topbar("Control room", liveEl);
  var title = h("div", { class: "row", style: { alignItems: "flex-start" } },
    h("div", null,
      h("div", { class: "row" }, h("h1", null, run.name), h("span", { class: "mono", style: { color: "var(--muted)", fontSize: "18px" } }, run.event_id)),
      h("div", { class: "sub" }, spec.workflow_id + " v" + spec.version + " · " + triggerText(run.trigger) + " · started " + AFW.time(run.opened_at))),
    h("div", { class: "row", style: { marginLeft: "auto", gap: "28px" } },
      h("div", null, h("div", { class: "label" }, "Alert → warning"), warnEl),
      h("div", null, h("div", { class: "label" }, "Alert → closure"), closeEl),
      h("button", { class: "btn primary", "data-open-only": "1", onclick: function () { AFW.ask("Acknowledge " + run.event_id); } }, "Acknowledge"),
      h("button", { class: "btn", "data-open-only": "1", onclick: function () { AFW.ask("Close job " + run.event_id + " with proof"); } }, "Close job"),
      h("button", { class: "btn soft", onclick: startReplay }, "Replay")));

  var jobs = h("div", { class: "row", style: { gap: "12px" } }, (d.open_jobs || []).map(function (j) {
    var pct = Math.round(100 * j.done / Math.max(1, j.total));
    var current = j.event_id === run.event_id;
    return h("button", { class: "btn small" + (current ? " on" : ""), style: { display: "flex", alignItems: "center", gap: "10px", height: "44px" }, onclick: function () { AFW.ask("Show job " + j.event_id + " on the Control room"); } },
      h("span", { class: "mono", style: { fontSize: "14px" } }, AFW.shortId(j.event_id)), j.name,
      h("span", { style: { width: "80px", height: "6px", background: "var(--border)", borderRadius: "3px", position: "relative", overflow: "hidden" } },
        h("span", { style: { position: "absolute", left: 0, top: 0, bottom: 0, width: pct + "%", background: current ? "var(--accent)" : "var(--node-off)" } })),
      h("span", { style: { color: "var(--muted)", fontSize: "14px" } }, j.done + "/" + j.total));
  }));

  // Fit the graph to the screen: columns share the width, lanes share the height.
  var availW = Math.max(900, (window.innerWidth || 1920) - 80 - 2);
  COL_W = Math.max(150, Math.min(220, Math.floor((availW - LANE_LABEL - 16) / L.cols)));
  STEP_W = COL_W - 26;
  LANE_H = Math.max(86, Math.min(110, Math.floor(((window.innerHeight || 1080) - 430) / L.lanes.length)));
  STEP_H = Math.min(78, LANE_H - 22);
  var vizW = LANE_LABEL + L.cols * COL_W + 20, vizH = TOP + L.lanes.length * LANE_H + 8;
  var viz = h("div", { style: { position: "relative", width: vizW + "px", height: vizH + "px" } });
  var vizWrap = h("div", { class: "card" },
    h("div", { class: "card-h" }, h("span", null, "Workflow by module"),
      h("span", { class: "row", style: { gap: "14px", fontSize: "14px", color: "var(--muted)", fontWeight: 500 } },
        legend("var(--green)", "Done"), legend("var(--accent)", "Running"), (spec.steps || []).some(function (x) { return x.new_in === spec.version; }) ? legend("var(--ink2)", "New in v" + newIn) : null, legend("var(--border-strong)", "Pending / not taken"), legend("var(--node-off)", "Locked"),
        h("span", { id: "speeds", class: "row", style: { gap: "6px", display: replay.on ? "flex" : "none" } }, [1, 2, 4].map(function (x) {
          return h("button", { class: "btn small", "data-s": x, onclick: function () { replay.speed = x; markSpeed(); } }, x + "×");
        })))),
    h("div", { style: { overflowX: "auto", padding: "8px 0" } }, viz));
  var feed = h("div", { class: "card", style: { padding: "14px 20px" } });
  var devices = h("div", { class: "card", style: { padding: "14px 20px" } });
  app.append(top, h("main", null, title, jobs, vizWrap, h("div", { style: { display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: "16px" } }, feed, devices)));

  function legend(c, t) { return h("span", { class: "row", style: { gap: "6px" } }, h("span", { style: { width: "12px", height: "12px", borderRadius: "3px", background: c } }), t); }
  function triggerText(t) { t = t || {}; return [t.camera && "Cam " + t.camera, t.zone && "Zone " + t.zone, t.rule && "Rule " + t.rule].filter(Boolean).join(" · ") || "alert"; }
  function markSpeed() { Array.prototype.forEach.call(document.querySelectorAll("#speeds button"), function (b) { b.classList.toggle("on", +b.dataset.s === replay.speed); }); }

  // ── Graph drawing ──
  function pos(id) { var n = L.nodes[id]; return { x: LANE_LABEL + n.col * COL_W, y: TOP + n.lane * LANE_H + (LANE_H - STEP_H) / 2 }; }
  var LOOK = {
    done: ["var(--green-soft)", "2px solid var(--green)", "var(--green)", "#fff"],
    running: ["var(--accent-soft)", "3px solid var(--accent)", "var(--accent)", "#fff"],
    waiting: ["var(--accent-soft)", "3px solid var(--accent)", "var(--accent)", "#fff"],
    failed: ["var(--red-soft)", "2px solid var(--red)", "var(--red)", "#fff"],
    blocked: ["var(--head)", "2px dashed var(--node-off)", "var(--node-off)", "#fff"],
    skipped: ["transparent", "2px dashed var(--border-strong)", "var(--head)", "var(--muted)"],
    pending: ["var(--panel)", "2px solid var(--border-strong)", "var(--head)", "var(--muted)"]
  };
  function detailFor(st, s) {
    if (s && s.result) return s.result;
    switch (st.type) {
      case "trigger": return triggerText(run.trigger);
      case "ai_check": return "Min " + Math.round((st.min_confidence || 0.85) * 100) + " %";
      case "act": return st.device || "";
      case "talk": return (st.channel || "message") + (st.language ? " · " + st.language : "");
      case "follow_up": return (st.channels || []).join(" → ");
      case "assign": return String(st.to || "").replace(/_/g, " ");
      case "record": return String(st.action || "record").replace(/_/g, " ");
      case "wait_human": return (st.timeout_s || 30) + " s to answer";
      case "decide": return st.question || "";
      case "learn": return "Clip for review";
      case "close": return "Proof: " + (st.proof || "none");
      default: return "";
    }
  }
  function pillFor(s, st) {
    var status = s ? s.status : (lockedDevice(st.device) ? "blocked" : "pending");
    if (status === "done") return "✓ " + AFW.dur((AFW.ms(s.ended_at) - AFW.ms(s.started_at)) / 1000 || 0);
    if (status === "running" || status === "waiting") {
      var el = (clockNow() - AFW.ms(s.started_at)) / 1000;
      if (st.type === "wait_human") return "● " + Math.max(0, Math.round((st.timeout_s || 30) - el)) + " s left";
      return "● " + AFW.dur(el);
    }
    return { failed: "Failed", blocked: "Locked", skipped: "Not taken", pending: "Pending" }[status] || status;
  }
  function clockNow() { return replay.on && replay.t0 != null ? replayTime() : now(); }

  function draw(state) {
    viz.textContent = "";
    L.lanes.forEach(function (l, i) {
      viz.append(h("div", { style: { position: "absolute", left: 0, right: 0, top: TOP + i * LANE_H + "px", height: LANE_H + "px", borderBottom: "1px dashed var(--line-soft)", background: i % 2 ? "var(--row-hover)" : "transparent", display: "flex", alignItems: "center", paddingLeft: "20px", fontSize: "16px", fontWeight: 600, color: "var(--text)" } }, l.name));
    });
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", vizW); svg.setAttribute("height", vizH);
    svg.style.position = "absolute"; svg.style.left = 0; svg.style.top = 0; svg.style.overflow = "visible";
    var labelSeen = {};
    (spec.edges || []).forEach(function (e) {
      var a = pos(e.from), b = pos(e.to), fs = state[e.from];
      var taken = fs && fs.edge_taken === e.on && ["done", "failed"].indexOf(fs.status) >= 0;
      var dead = [e.to, e.from].some(function (k) { return state[k] && (state[k].status === "skipped" || state[k].status === "blocked"); }) || (fs && ["done", "failed"].indexOf(fs.status) >= 0 && fs.edge_taken !== e.on);
      var x1 = a.x + STEP_W, y1 = a.y + STEP_H / 2, x2 = b.x, y2 = b.y + STEP_H / 2, mx = x1 + (COL_W - STEP_W) / 2;
      var dpath;
      if (x2 > x1) {
        var nb = L.nodes[e.from], nt = L.nodes[e.to];
        if (nb.lane === nt.lane && nt.col - nb.col > 1) { var yb = a.y + STEP_H + 10; dpath = "M" + (a.x + STEP_W / 2) + " " + (a.y + STEP_H) + "V" + yb + "H" + (b.x + STEP_W / 2) + "V" + (b.y + STEP_H); }
        else dpath = "M" + x1 + " " + y1 + "H" + mx + "V" + y2 + "H" + x2;
      } else { var yl = Math.max(a.y, b.y) + STEP_H + 12; dpath = "M" + (a.x + STEP_W / 2) + " " + (a.y + STEP_H) + "V" + yl + "H" + (b.x + STEP_W / 2) + "V" + (b.y + STEP_H); }
      var p = document.createElementNS(svg.namespaceURI, "path");
      p.setAttribute("d", dpath); p.setAttribute("fill", "none");
      p.style.stroke = taken ? "var(--green)" : dead ? "var(--border)" : "var(--border-strong)";
      p.setAttribute("stroke-width", taken ? 2.5 : 2);
      if (dead) p.setAttribute("stroke-dasharray", "5 5");
      svg.append(p);
      var pairKey = e.from + ">" + e.to;
      if (e.on !== "done" && e.on !== "pass" && !labelSeen[pairKey]) {
        labelSeen[pairKey] = true;
        var t = document.createElementNS(svg.namespaceURI, "text");
        t.setAttribute("x", mx + 6); t.setAttribute("y", (y1 + y2) / 2 + (y1 === y2 ? -8 : 4));
        t.setAttribute("font-size", "13"); t.style.fill = "var(--muted)";
        t.textContent = (spec.edges || []).filter(function (x) { return x.from === e.from && x.to === e.to; }).map(function (x) { return x.on.replace(/_/g, " "); }).join(" / ");
        svg.append(t);
      }
    });
    viz.append(svg);
    (spec.steps || []).forEach(function (st) {
      var s = state[st.id], status = s ? s.status : (lockedDevice(st.device) ? "blocked" : "pending"), lk = LOOK[status] || LOOK.pending, p = pos(st.id);
      var isNew = st.new_in && st.new_in === spec.version;
      var border = isNew && status !== "done" ? "2px dashed var(--ink2)" : lk[1];
      var card = h("div", { title: st.type + (st.device ? " · " + st.device : ""), style: { position: "absolute", left: p.x + "px", top: p.y + "px", width: STEP_W + "px", height: STEP_H + "px", borderRadius: "10px", padding: "8px 12px", background: isNew && status === "pending" ? "var(--ink2-soft)" : lk[0], border: border, opacity: status === "skipped" ? 0.55 : 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: "2px", boxShadow: status === "running" || status === "waiting" ? "0 0 0 6px rgba(217,72,31,.14)" : "none" } },
        h("span", { style: { position: "absolute", right: "8px", top: "-12px", fontSize: "13px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", whiteSpace: "nowrap", background: isNew ? "var(--ink2)" : lk[2], color: isNew ? "var(--panel)" : lk[3] } }, isNew ? "New in v" + st.new_in : pillFor(s, st)),
        h("span", { style: { fontSize: (STEP_W < 160 ? 19 : 21) + "px", fontWeight: 600, lineHeight: 1.15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, st.name || st.id),
        h("span", { style: { fontSize: "15px", color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, status === "blocked" ? "🔒 " + ((s && s.result) || d.blocked_reason || "A person must do this") : detailFor(st, s)));
      viz.append(card);
    });
  }

  function drawSide(rows, state) {
    feed.textContent = ""; devices.textContent = "";
    feed.append(h("div", { class: "label", style: { marginBottom: "8px" } }, "What the brain just did"));
    rows.filter(function (r) { return r.status !== "pending"; }).slice(-6).forEach(function (r) {
      var st = (spec.steps || []).filter(function (x) { return x.id === r.step_id; })[0] || {};
      feed.append(h("div", { class: "row", style: { gap: "14px", fontSize: "17px", padding: "4px 0", color: r.status === "running" || r.status === "waiting" ? "var(--accent-text)" : "inherit" } },
        h("span", { style: { color: "var(--muted)", width: "86px" } }, AFW.time(r.ended_at || r.started_at || r.created_at)),
        (st.name || r.step_id) + " · " + (r.result || r.status) + (r.actor ? "  (" + r.actor + ")" : "")));
    });
    devices.append(h("div", { class: "label", style: { marginBottom: "8px" } }, "Devices in this job"));
    var seen = {};
    rows.forEach(function (r) { if (r.device) seen[r.device] = r; });
    Object.keys(seen).forEach(function (dev) {
      var r = seen[dev];
      devices.append(h("div", { class: "row", style: { justifyContent: "space-between", fontSize: "17px", padding: "4px 0" } },
        h("span", { class: "mono", style: { fontSize: "15px" } }, dev),
        h("span", { class: "pill " + (r.status === "done" ? "ok" : r.status === "blocked" ? "idle" : r.status === "failed" ? "bad" : "run") }, r.status === "blocked" ? "Person only" : r.status)));
    });
    if (!Object.keys(seen).length) devices.append(h("div", { style: { color: "var(--muted)" } }, "No device used yet"));
  }

  function tick() {
    var rows = rowsAt(replay.on ? replayTime() : null), state = stateOf(rows);
    draw(state); drawSide(rows, state);
    var warnRow = rows.filter(function (r) { var st = (spec.steps || []).filter(function (x) { return x.id === r.step_id; })[0]; return st && (st.type === "act" || st.type === "talk") && r.status === "done"; })[0];
    var closeRow = rows.filter(function (r) { var st = (spec.steps || []).filter(function (x) { return x.id === r.step_id; })[0]; return st && st.type === "close" && r.status === "done"; })[0];
    warnEl.textContent = warnRow ? AFW.clock((AFW.ms(warnRow.ended_at) - t0) / 1000) : AFW.clock((clockNow() - t0) / 1000);
    closeEl.textContent = AFW.clock(((closeRow ? AFW.ms(closeRow.ended_at) : clockNow()) - t0) / 1000);
    closeEl.style.color = closeRow ? "var(--green)" : "var(--accent-text)";
    Array.prototype.forEach.call(document.querySelectorAll("[data-open-only]"), function (b) { b.style.display = closeRow ? "none" : ""; });
    liveEl.textContent = "";
    liveEl.append(h("span", { class: "dot" + (replay.on ? " replay" : "") }), replay.on ? "Replay " + replay.speed + "×" : (closeRow ? "Closed · saved " : "Live · saved ") + AFW.time(d.saved_at));
  }
  function replayTime() {
    var rows = d.events || [], first = AFW.ms(run.opened_at), last = rows.length ? AFW.ms(rows[rows.length - 1].created_at) : first;
    var t = first + (now() - replay.t0) * replay.speed;
    if (t > last + 3000) { replay.t0 = now(); t = first; }
    return t;
  }
  function startReplay() { replay.on = true; replay.t0 = now(); document.getElementById("speeds").style.display = "flex"; markSpeed(); tick(); }
  if (replay.on) startReplay();
  tick(); setInterval(tick, 1000);
})();
