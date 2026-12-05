/* Control panel: status of everything, simulate the plant, run demo jobs, connections, activity. */
(function () {
  var h = function () { return window.AFWUI.h.apply(null, arguments); };
  var root = document.getElementById("control"), timer = null, last = null;
  function api(path, body) {
    return fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); });
  }
  function toast(msg, bad) {
    var t = h("div", { style: "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:" + (bad ? "#B42318" : "#1C1B19") + ";color:#fff;padding:12px 18px;border-radius:10px;font-size:16px;z-index:99" }, msg);
    document.body.append(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function act(label, fn, cls) { return h("button", { class: "btn" + (cls ? " " + cls : ""), onclick: fn }, label); }
  function dot(ok) { return h("span", { class: "dot " + (ok === true ? "ok" : ok === false ? "bad" : "") }); }
  function fmt(s) { if (s == null) return "—"; s = Math.round(s); return s < 60 ? s + " s" : Math.floor(s / 60) + " m " + (s % 60) + " s"; }
  function time(s) { return s ? new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : ""; }

  function demo(kind, ack, label) {
    api("/api/control/demo", { kind: kind, ack: ack }).then(function (r) {
      toast(label + " started · " + r.event_id);
      window.AFWUI.details("control_room", r.event_id);
    }).catch(function (e) { toast("Could not start: " + e.message, true); });
  }
  function alertNow(kind, conf, label) {
    api("/api/control/alert", { kind: kind, confidence: conf }).then(function (r) {
      toast(r.delivered && r.delivered.sent ? label + " sent to the Brain" : label + " fired · no Brain connected to handle it");
      refresh();
    }).catch(function (e) { toast(e.message, true); });
  }
  function telemetry(preset, label) {
    api("/api/control/telemetry", { preset: preset }).then(function () { toast(label + " started"); refresh(); }).catch(function (e) { toast(e.message, true); });
  }
  function moduleSwitch(id, on) {
    api("/api/control/module", { id: id, on: on }).then(function () { toast((on ? "Switched on: " : "Switched off: ") + id + " · Modules page updates at the next check"); refresh(); }).catch(function (e) { toast(e.message, true); });
  }
  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast("Copied"); }, function () { toast(text); }); }

  function render(st, actv) {
    var s = st.services, stats = st.stats || {}, down = st.mocks_down || [];
    var noBrain = !s.brain_webhook.ok;
    root.textContent = "";
    root.append(
      h("div", null, h("h1", null, "Control panel"), h("p", { class: "lead" }, "Everything in one place: what is running, simulate the plant, run demo jobs, and how to connect.")),
      h("div", { class: "grid4" },
        svc("Event log", s.event_log.ok, s.event_log.ok ? "Jobs, workflows, pages, MCP" : "Not reachable"),
        svc("Workers", s.workers.ok, s.workers.detail),
        svc("Alerts to the Brain", s.brain_webhook.ok, s.brain_webhook.detail),
        svc("Mock plant", s.mocks.ok, s.mocks.detail)),
      h("div", { class: "grid4" },
        stat("Jobs today", stats.jobs_today != null ? stats.jobs_today : "—"),
        stat("Median alert → warning", fmt(stats.median_warn_s)),
        stat("Closed with proof", stats.closed_with_proof_pct != null ? stats.closed_with_proof_pct + " %" : "—"),
        stat("Open follow-ups", st.open_followups)),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Run a demo job"), h("div", { class: "sub" }, "A scripted Brain plays a whole job through the event log, using the mock plant. Also the stall fallback."),
          h("div", { class: "btns" },
            act("Conveyor · nobody answers", function () { demo("conveyor", false, "Conveyor job"); }, "primary"),
            act("Conveyor · acknowledged", function () { demo("conveyor", true, "Conveyor job"); }),
            act("Lone worker", function () { demo("lone-worker", false, "Lone worker job"); }),
            act("Restricted zone", function () { demo("permit", false, "Permit job"); })),
          h("div", { class: "sub", style: "margin-top:0" }, "Opens the live Control room beside this panel.")),
        h("div", { class: "panel" },
          h("h2", null, "Simulate the plant"), h("div", { class: "sub" }, "Fires a real alert from the mock VMS, or telemetry into the rules."),
          noBrain ? h("div", { class: "notice" }, "No Brain is connected yet, so a fired alert is not handled by anyone. Use “Run a demo job” to see a full job.") : null,
          h("div", { class: "btns" },
            act("Person in conveyor zone", function () { alertNow("conveyor", null, "Conveyor alert"); }),
            act("Low-confidence alert", function () { alertNow("conveyor", 0.6, "Low-confidence alert"); }),
            act("Lone worker not moving", function () { alertNow("lone-worker", null, "Lone worker alert"); }),
            act("Restricted zone", function () { alertNow("permit", null, "Restricted zone alert"); })),
          h("div", { class: "btns" },
            act("Conveyor stops", function () { telemetry("stop", "Belt stop"); }),
            act("Motor overheats (2 min)", function () { telemetry("overheat", "Motor heating"); })))),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, h("h2", null, "Workers"), h("button", { class: "btn primary", onclick: function () { window.AFWWorkers.openForm(null); } }, "+ Add worker")),
        h("div", { class: "sub" }, "Their cards live here; their minds run in Rakazo. Paste each worker's instructions into its Rakazo bot."),
        h("div", { class: "rows" }, (st.workers || []).map(function (w) {
          return h("div", { class: "rowi" }, h("span", { class: "av" }, w.initials),
            h("div", { class: "grow" }, h("b", null, w.name + " "), h("small", { class: "mono" }, w.code + (w.status === "paused" ? " · paused" : "") + (w.core ? " · core" : "")), h("br"),
              h("small", null, (w.about || "") + ((w.may_control || []).length ? " · may control " + w.may_control.join(", ") : ""))),
            h("button", { class: "copy", onclick: function () { window.AFWWorkers.instructions(w); } }, "Instructions"),
            h("button", { class: "copy", onclick: function () { window.AFWWorkers.openForm(w); } }, "Edit"),
            w.core ? null : h("button", { class: "copy", style: "color:#B42318", onclick: function () { window.AFWWorkers.remove(w); } }, "Delete"));
        }))),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Modules"), h("div", { class: "sub" }, s.mocks.ok ? "Switch a mock module off to see the Modules page turn red." : "Health as last checked by the event log."),
          h("div", { class: "rows" }, (st.modules || []).map(function (m) {
            var off = down.indexOf(m.id) >= 0;
            return h("div", { class: "rowi" }, dot(m.ok),
              h("div", { class: "grow" }, h("b", null, m.name), h("br"), h("small", null, m.ok === false ? "Down · " + ((m.last_error && m.last_error.error) || "") : m.ok ? "Connected · " + (m.ms != null ? m.ms + " ms" : "") : "Not checked yet")),
              s.mocks.ok ? h("button", { class: "switch" + (off ? "" : " on"), "aria-label": (off ? "Switch on " : "Switch off ") + m.name, onclick: function () { moduleSwitch(m.id, off); } }) : null);
          })),
          act("Open Modules page", function () { window.AFWUI.details("modules"); }, "soft")),
        h("div", { class: "panel" },
          h("h2", null, "Workflows"), h("div", { class: "sub" }, "Change them by chatting with the Manager or the Brain."),
          h("div", { class: "rows" }, (st.workflows || []).map(function (w) {
            return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, w.name), h("br"), h("small", { class: "mono" }, w.workflow_id)), h("span", { class: "chip" }, "v" + w.version));
          })),
          h("div", { class: "btns" }, act("Open History", function () { window.AFWUI.details("history"); }, "soft"), act("Open Insights", function () { window.AFWUI.details("insights"); }, "soft")))),
      h("div", { class: "grid2" },
        h("div", { class: "panel" },
          h("h2", null, "Connections"), h("div", { class: "sub" }, "Give these to Rakazo. Keys are in the .env file on this server."),
          h("div", { class: "kv" },
            kv("MCP server", st.connections.mcp), kv("OpenAPI", st.connections.openapi), kv("API docs", st.connections.docs), kv("Chat app", st.connections.chat)),
          h("div", { class: "sub", style: "margin-top:0" }, "Module connectors: tools/openapi/*.openapi.json in the repo.")),
        h("div", { class: "panel" },
          h("h2", null, "Activity"),
          h("div", { class: "feed" },
            (actv.jobs || []).slice(0, 5).map(function (r) {
              return h("div", { style: "cursor:pointer", onclick: function () { window.AFWUI.details("control_room", r.event_id); } }, h("b", null, time(r.opened_at) + " · "), h("span", { class: "mono" }, r.event_id), " " + r.name + " · " + (r.closed ? r.result : "running " + r.progress.done + "/" + r.progress.total));
            }),
            (actv.plant || []).slice(0, 25).map(function (x) { return h("div", null, time(x.at) + " · ", h("b", null, x.module), " " + x.action + " · " + x.detail); })))));
  }
  function svc(name, ok, detail) { return h("div", { class: "panel svc" }, h("b", null, dot(ok), name), h("span", null, detail)); }
  function stat(n, v) { return h("div", { class: "panel" }, h("span", { style: "color:var(--muted);font-size:15px" }, n), h("span", { class: "statn" }, String(v))); }
  function kv(k, v) { return [h("span", { style: "color:var(--muted)" }, k), h("code", { title: v }, v), h("button", { class: "copy", onclick: function () { copy(v); } }, "Copy")]; }

  function refresh() {
    Promise.all([api("/api/control/status"), api("/api/control/activity")]).then(function (r) {
      var key = JSON.stringify(r);
      if (key !== last) { last = key; var y = root.scrollTop; render(r[0], r[1]); root.scrollTop = y; }
    }).catch(function (e) { root.textContent = "Could not load status: " + e.message; });
  }
  window.AFWControl = {
    refresh: function () { last = null; refresh(); },
    start: function () { last = null; refresh(); clearInterval(timer); timer = setInterval(refresh, 4000); },
    stop: function () { clearInterval(timer); timer = null; }
  };
})();
