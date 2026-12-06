/* Control panel (everything at a glance) and Team live (what every worker is doing). */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var root = document.getElementById("control"), team = document.getElementById("team");
  var timer = null, teamTimer = null, last = null, lastTeam = null, liveWorker = "", teamWorker = "";
  var workers = function () { return U().cfg().workers || []; };
  var wname = function (id) { var w = workers().filter(function (x) { return x.id === id; })[0]; return w ? w.name : (id || "System"); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  var isAdmin = function () { return U().cfg().user.role === "admin"; };
  function act(label, fn, cls) { return h("button", { class: "btn" + (cls ? " " + cls : ""), onclick: fn }, label); }
  function dot(ok) { return h("span", { class: "dot " + (ok === true ? "ok" : ok === false ? "bad" : "") }); }
  function fmt(s) { if (s == null) return "—"; s = Math.round(s); return s < 60 ? s + " s" : Math.floor(s / 60) + " m " + (s % 60) + " s"; }
  function time(s) { return s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : ""; }
  function when(s) { if (!s) return "—"; var d = new Date(s); return d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }); }
  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast("Copied"); }, function () { toast(text); }); }

  function alertNow(kind, conf, label) {
    api("POST", "/api/control/alert", { kind: kind, confidence: conf }).then(function (r) {
      toast(label + " sent · the Brain is running the workflow");
      setTimeout(function () { api("GET", "/api/control/activity").then(function (a) { var j = a.jobs && a.jobs[0]; if (j) U().details("control_room", j.event_id); }); }, 1200);
      refresh();
    }).catch(function (e) { toast(e.message, true); });
  }
  function telemetry(preset, label) { api("POST", "/api/control/telemetry", { preset: preset }).then(function () { toast(label + " started"); refresh(); }).catch(function (e) { toast(e.message, true); }); }
  function moduleSwitch(id, on) { api("POST", "/api/control/module", { id: id, on: on }).then(function () { toast((on ? "Switched on: " : "Switched off: ") + id); refresh(); }).catch(function (e) { toast(e.message, true); }); }

  function render(st, actv) {
    var s = st.services, stats = st.stats || {}, down = st.mocks_down || [], admin = isAdmin();
    root.textContent = "";
    var kids = [
      h("div", null, h("h1", null, "Control panel"), h("p", { class: "lead" }, "What is running, what needs you, and how to drive the enterprise.")),
      h("div", { class: "grid4" },
        svc("Worker engine", s.engine.ok, s.engine.detail), svc("Model", s.model.ok, s.model.detail),
        svc("Event log", s.event_log.ok, s.event_log.detail), svc("Sample modules", s.mocks.ok, s.mocks.detail)),
      h("div", { class: "grid4" },
        stat("Jobs today", stats.jobs_today != null ? stats.jobs_today : "—"), stat("Median alert → warning", fmt(stats.median_warn_s)),
        stat("Closed with proof", stats.closed_with_proof_pct != null ? stats.closed_with_proof_pct + " %" : "—"), stat("Being chased", st.followups.length)),
      (st.approvals || []).length || (st.proposals || []).length ? h("div", { class: "panel attn" },
        h("h2", null, "Needs you"),
        (st.approvals || []).map(function (a) { return U().approvalCard(Object.assign({ worker: a.worker_id }, a)); }),
        (st.proposals || []).map(function (p) {
          return h("div", { class: "card" }, h("div", { class: "ch" }, h("span", null, "Proposed change · " + (p.workflow_id || "")), h("span", { class: "mono" }, p.id)),
            h("div", { class: "cb" }, h("div", { class: "ct sm" }, p.title), h("div", { class: "cs pre" }, p.detail), p.spec ? h("div", { class: "cs" }, "Includes a new workflow version.") : h("div", { class: "cs" }, "Accepting saves it as a lesson every worker remembers.")),
            admin ? h("div", { class: "cf" }, act("Accept", function () { decideP(p.id, "accept"); }, "primary"), act("Reject", function () { decideP(p.id, "reject"); })) : null);
        })) : null,
      h("div", { class: "panel showcase" },
        h("div", { class: "row-h" }, h("div", null, h("h2", null, "Live view for clients"), h("div", { class: "sub" }, "A full-screen view of the workers and the systems they work through, moving as things happen. Put it on a TV.")),
          h("div", { class: "btns" },
            (function () {
              var sel = h("select", { class: "wfpick", "aria-label": "Which worker" }, [h("option", { value: "" }, "All workers")].concat(workers().map(function (w) { return h("option", { value: w.id, selected: w.id === liveWorker ? "selected" : null }, w.name); })));
              sel.onchange = function () { liveWorker = sel.value; var a = sel.parentNode.querySelector("a.btn"); if (a) a.href = "/live" + (liveWorker ? "?worker=" + encodeURIComponent(liveWorker) : ""); };
              return sel;
            })(),
            h("a", { class: "btn primary", href: "/live" + (liveWorker ? "?worker=" + encodeURIComponent(liveWorker) : ""), target: "_blank", rel: "noopener" }, "Open Live view"),
            admin ? act("Copy TV link", function () {
              api("POST", "/api/live/link", {}).then(function (r) { copy(location.origin + "/live?kiosk=1" + (liveWorker ? "&worker=" + encodeURIComponent(liveWorker) : "") + "&t=" + r.token); toast("TV link copied. It shows the Live view without signing in; make a new one to turn the old one off."); }).catch(function (e) { toast(e.message, true); });
            }) : null))),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Simulate an alert"), h("div", { class: "sub" }, "Sends a real alert. The Brain runs the workflow through the modules — sirens, PA, WhatsApp, follow-ups."),
          admin ? [h("div", { class: "btns" },
            act("Person in conveyor zone", function () { alertNow("conveyor", null, "Conveyor alert"); }, "primary"),
            act("Conveyor 1 · AI check + human review", function () { alertNow("conveyor-1", null, "Conveyor 1 alert"); }),
            act("Low-confidence alert", function () { alertNow("conveyor", 0.6, "Low-confidence alert"); }),
            act("Lone worker not moving", function () { alertNow("lone-worker", null, "Lone worker alert"); }),
            act("Restricted zone", function () { alertNow("permit", null, "Restricted zone alert"); })),
          h("div", { class: "btns" }, act("Conveyor stops", function () { telemetry("stop", "Belt stop"); }), act("Motor overheats (2 min)", function () { telemetry("overheat", "Motor heating"); }))]
            : h("div", { class: "notice" }, "Only an admin can fire test alerts.")),
        h("div", { class: "panel" },
          h("h2", null, "Being chased"), h("div", { class: "sub" }, "The Follow-up Agent keeps trying until the job is done."),
          h("div", { class: "rows" }, st.followups.length ? st.followups.slice(0, 6).map(function (f) {
            return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, f.person + " "), h("small", { class: "mono" }, f.followup_id), h("br"), h("small", null, f.reason)), h("span", { class: "chip" }, f.tries + "/" + f.max_tries));
          }) : h("small", { class: "muted" }, "Nobody is being chased.")),
          act("Open Follow-ups", function () { U().details("followups"); }, "soft"))),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, h("h2", null, "Workers"), admin ? h("button", { class: "btn primary", onclick: function () { window.AFWWorkers.openForm(null); } }, "+ Add worker") : null),
        h("div", { class: "rows" }, (st.workers || []).map(function (w) {
          return h("div", { class: "rowi" }, h("span", { class: "av" }, w.initials),
            h("div", { class: "grow" }, h("b", null, w.name + " "), h("small", { class: "mono" }, w.code + (w.status === "paused" ? " · paused" : "") + (w.model ? " · " + w.model : "")), h("br"),
              h("small", null, (w.about || "") + ((w.may_control || []).length ? " · may switch " + w.may_control.join(", ") : ""))),
            h("button", { class: "copy", onclick: function () { U().pick(w.id); } }, "Chat"),
            admin ? h("button", { class: "copy", onclick: function () { window.AFWWorkers.openForm(w); } }, "Edit") : null,
            admin && !w.core ? h("button", { class: "copy danger-t", onclick: function () { window.AFWWorkers.remove(w); } }, "Delete") : null);
        }))),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Routines"), h("div", { class: "sub" }, "Jobs workers do on a schedule. Ask any worker in chat to add one."),
          h("div", { class: "rows" }, (st.routines || []).length ? st.routines.map(function (r) {
            return h("div", { class: "rowi" },
              h("div", { class: "grow" }, h("b", null, r.name + " "), h("small", { class: "mono" }, r.worker_id + " · " + r.schedule), h("br"), h("small", null, r.enabled ? "Next: " + when(r.next_run_at) + (r.last_run_at ? " · last: " + when(r.last_run_at) : "") : "Off")),
              h("button", { class: "copy", onclick: function () { api("POST", "/api/routines/" + r.id + "/run", {}).then(function () { toast(r.name + " ran · see the worker's chat"); refresh(); }).catch(function (e) { toast(e.message, true); }); } }, "Run now"),
              h("button", { class: "switch" + (r.enabled ? " on" : ""), "aria-label": (r.enabled ? "Turn off " : "Turn on ") + r.name, onclick: function () { api("PATCH", "/api/routines/" + r.id, { enabled: !r.enabled }).then(refresh).catch(function (e) { toast(e.message, true); }); } }),
              h("button", { class: "copy danger-t", onclick: function () { if (confirm("Delete routine " + r.name + "?")) api("DELETE", "/api/routines/" + r.id).then(refresh); } }, "Delete"));
          }) : h("small", { class: "muted" }, "No routines yet."))),
        h("div", { class: "panel" },
          h("h2", null, "Modules"), h("div", { class: "sub" }, s.mocks.ok ? "Switch a sample module off to see what the workers do." : "Health as last checked."),
          h("div", { class: "rows" }, (st.modules || []).map(function (m) {
            var off = down.indexOf(m.id) >= 0;
            return h("div", { class: "rowi" }, dot(m.ok),
              h("div", { class: "grow" }, h("b", null, m.name), h("br"), h("small", null, m.configured === false ? "Not connected · add it in Settings → Integrations" : m.ok === false ? "Down · " + ((m.last_error && m.last_error.error) || "") : m.ok ? "Connected" + (m.ms != null ? " · " + m.ms + " ms" : "") : "Not checked yet")),
              s.mocks.ok && admin ? h("button", { class: "switch" + (off ? "" : " on"), "aria-label": (off ? "Switch on " : "Switch off ") + m.name, onclick: function () { moduleSwitch(m.id, off); } }) : null);
          })))),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Workflows"), h("div", { class: "sub" }, "Change them by chatting with the Manager or the Brain. Changes wait for approval."),
          h("div", { class: "rows" }, (st.workflows || []).map(function (w) {
            return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, w.name), h("br"), h("small", { class: "mono" }, w.workflow_id)), h("span", { class: "chip" }, "v" + w.version));
          })),
          h("div", { class: "btns" }, act("History", function () { U().details("history"); }, "soft"), act("Insights", function () { U().details("insights"); }, "soft"))),
        h("div", { class: "panel" },
          h("h2", null, "Connect other software"), h("div", { class: "sub" }, "Outside apps and AI agents can talk to the workers. Use an API key from the server's .env."),
          h("div", { class: "kv" },
            kv("Chat API (OpenAI format)", st.connections.workers_api), kv("Workers MCP", st.connections.workers_mcp), kv("Engine OpenAPI", st.connections.engine_openapi),
            kv("Events MCP", st.connections.events_mcp), kv("Events OpenAPI", st.connections.events_openapi),
            kv("WhatsApp webhook", st.connections.whatsapp_webhook), kv("Telegram webhook", st.connections.telegram_webhook))))
    ];
    kids.forEach(function (k) { if (k) root.append(k); });
  }
  function decideP(id, d) { api("POST", "/api/proposals/" + id, { decision: d }).then(function (r) { toast(id + " " + r.status); refresh(); U().engineRefresh(); }).catch(function (e) { toast(e.message, true); }); }
  function svc(name, ok, detail) { return h("div", { class: "panel svc" }, h("b", null, dot(ok), name), h("span", null, detail)); }
  function stat(n, v) { return h("div", { class: "panel" }, h("span", { style: "color:var(--muted);font-size:15px" }, n), h("span", { class: "statn" }, String(v))); }
  function kv(k, v) { return [h("span", { style: "color:var(--muted)" }, k), h("code", { title: v }, v), h("button", { class: "copy", onclick: function () { copy(v); } }, "Copy")]; }

  function refresh() {
    api("GET", "/api/control/status").then(function (st) {
      var key = JSON.stringify(st);
      if (key !== last) { last = key; var y = root.scrollTop; render(st); root.scrollTop = y; }
    }).catch(function (e) { root.textContent = "Could not load status: " + e.message; });
  }

  // ── Team live ──
  var KIND_ICON = { message: "💬", action: "⚡", refused: "⛔", approval: "✋", job: "🚨", followup: "📞", routine: "⏰", proposal: "💡", error: "⚠", telemetry: "📈", alert: "🚨", contact: "👤", settings: "⚙" };
  function renderTeam(a) {
    team.textContent = "";
    team.append(
      h("div", null, h("h1", null, "Team live"), h("p", { class: "lead" }, "The activity log for operators: what each worker did, as it happens. For clients, use the Live view.")),
      h("div", { class: "wchips" }, [["", "All workers"]].concat(workers().map(function (w) { return [w.id, w.name]; })).map(function (x) {
        var n = x[0] ? (a.team || []).filter(function (t) { return t.worker_id === x[0]; }).length : (a.team || []).length;
        return h("button", { type: "button", class: "wchip" + (teamWorker === x[0] ? " on" : ""), onclick: function () { teamWorker = x[0]; renderTeam(a); } }, x[1], h("small", null, String(n)));
      })),
      h("div", { class: "grid2" },
        h("div", { class: "panel" }, h("div", { class: "row-h" }, h("h2", null, teamWorker ? wname(teamWorker) : "All workers"),
            teamWorker ? h("a", { class: "copy", href: "/live?worker=" + encodeURIComponent(teamWorker), target: "_blank", rel: "noopener" }, "Live view") : null),
          (function () {
            var rows = (a.team || []).filter(function (x) { return !teamWorker || x.worker_id === teamWorker; });
            return rows.length ? h("div", { class: "feed tall" }, rows.map(function (x) {
              return h("div", { class: "fi k-" + x.kind }, h("span", { class: "fic" }, KIND_ICON[x.kind] || "•"), h("span", { class: "ft" }, time(x.at)), teamWorker ? null : h("b", null, wname(x.worker_id) + " "), x.text);
            })) : h("small", { class: "muted" }, "Nothing from this worker yet.");
          })()),
        h("div", { class: "panel" }, h("h2", null, "Enterprise systems"), h("div", { class: "sub" }, "What the modules were asked to do."),
          h("div", { class: "feed tall" },
            (a.jobs || []).slice(0, 5).map(function (r) {
              return h("div", { class: "fi", style: "cursor:pointer", onclick: function () { U().details("control_room", r.event_id); } }, h("span", { class: "fic" }, "🚨"), h("span", { class: "ft" }, time(r.opened_at)), h("span", { class: "mono" }, r.event_id), " " + r.name + " · " + (r.closed ? (r.result || "closed") : "running " + r.progress.done + "/" + r.progress.total));
            }),
            (a.systems || []).slice(0, 40).map(function (x) { return h("div", { class: "fi" }, h("span", { class: "ft" }, time(x.at)), h("b", null, x.module + " "), x.action + " · " + x.detail); })))));
  }
  function refreshTeam() {
    api("GET", "/api/control/activity").then(function (a) { var k = JSON.stringify(a); if (k !== lastTeam) { lastTeam = k; renderTeam(a); } }).catch(function (e) { team.textContent = e.message; });
  }

  window.AFWControl = {
    refresh: function () { last = null; refresh(); },
    start: function () { last = null; refresh(); clearInterval(timer); timer = setInterval(refresh, 4000); },
    stop: function () { clearInterval(timer); timer = null; },
    startTeam: function () { lastTeam = null; refreshTeam(); clearInterval(teamTimer); teamTimer = setInterval(refreshTeam, 2500); },
    stopTeam: function () { clearInterval(teamTimer); teamTimer = null; }
  };
})();
