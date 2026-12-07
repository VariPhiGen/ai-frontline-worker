/* Desk: every worker's cases the way a supervisor looks over a desk. What each is working on, what waits on whom,
   what needs a person, what closed today. A person can answer a question, add a note, ask someone, hand a case over,
   change priority, take it over or close it. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var root = document.getElementById("desk"), timer = null, last = null, who = "all";
  var PR = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
  var ST = { "new": "New", ready: "Ready", working: "Working", waiting: "Waiting", snoozed: "Later", blocked: "Needs a person", done: "Done" };

  function ago(t) {
    if (!t) return "";
    var s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
    return s < 60 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " d ago";
  }
  function words(x) { return String(x == null ? "" : x).replace(/_/g, " "); }
  function admin() { var c = U().cfg(); return !!(c && c.user && c.user.role === "admin"); }
  function wname(id) { var w = (U().cfg().workers || []).filter(function (x) { return x.id === id; })[0]; return w ? w.name : id; }

  function overlay(title, lead, body) {
    var ov, box = h("div", { class: "wform" }, h("h2", null, title), lead ? h("p", { class: "muted" }, lead) : null, body);
    ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
    document.body.append(ov);
    return ov;
  }

  function answerButtons(w, after) {
    return h("span", { class: "dans" }, (w.answers || []).map(function (a) {
      return h("button", { class: "btn" + (a === "approve" || a === "cleared" || a === "acknowledged" ? " primary" : ""), type: "button", onclick: function (e) {
        e.target.disabled = true;
        api("POST", "/api/desk/waits/" + encodeURIComponent(w.code) + "/answer", { answer: a }).then(function (r) {
          U().toast(r.ok ? w.code + ": " + words(a) : r.note, !r.ok); after && after();
        }).catch(function (x) { U().toast(x.message, true); e.target.disabled = false; });
      } }, words(a).replace(/^./, function (c) { return c.toUpperCase(); }));
    }));
  }

  function card(c) {
    var wo = c.waiting_on;
    return h("button", { class: "dcard p-" + c.priority_name + (c.status === "blocked" ? " blocked" : ""), type: "button", onclick: function () { openCase(c.id); } },
      h("div", { class: "dtop" }, h("span", { class: "mono" }, c.id), c.priority_name !== "normal" ? h("span", { class: "dpri " + c.priority_name }, PR[c.priority_name]) : null,
        h("span", { class: "grow" }), h("small", { class: "muted" }, wname(c.worker_id))),
      h("b", null, c.title),
      wo ? h("small", { class: "dwait" }, "Waiting on " + ((wo.asked || []).filter(function (x, i, a) { return a.indexOf(x) === i; }).join(", ") || "a person") + " · " + wo.code + " · " + ago(wo.since)) :
        h("small", { class: "muted" }, (ST[c.status] || c.status) + (c.status === "done" && c.summary ? " · " + (c.summary.length > 110 ? c.summary.slice(0, 108) + "…" : c.summary) : "") + " · " + ago(c.updated_at)));
  }

  function col(title, list, empty) {
    return h("div", { class: "dcol" }, h("div", { class: "dcolh" }, h("b", null, title), h("span", { class: "chip" }, String(list.length))),
      list.length ? list.map(card) : h("small", { class: "muted" }, empty));
  }

  function render(b, lessons, notes) {
    root.textContent = "";
    var cs = b.cases.filter(function (c) { return who === "all" || c.worker_id === who; });
    var blocked = cs.filter(function (c) { return c.status === "blocked"; });
    var working = cs.filter(function (c) { return ["new", "ready", "working", "snoozed"].indexOf(c.status) >= 0; });
    var waiting = cs.filter(function (c) { return c.status === "waiting"; });
    var done = cs.filter(function (c) { return c.status === "done"; });
    var s = b.summary || {};
    var workers = (U().cfg().workers || []).map(function (w) { return w.id; });
    // Element.append would print a skipped (null) section as the word "null": leave those out.
    root.append.apply(root, [
      h("div", { class: "dhead" }, h("div", null, h("h1", null, "Desk"), h("p", { class: "lead" }, "Every case your workers are on: what they are doing, who they are waiting for, what needs you. Answers from WhatsApp, Telegram, SUMI calls or here bring a case back to its worker.")),
        h("button", { class: "btn primary", type: "button", onclick: newCase }, "New case")),
      h("div", { class: "grid4" },
        stat(s.open, "open"), stat(s.waiting, "waiting on people"), stat(s.blocked, "need a person"), stat(s.closed, "closed today" + (s.mins_to_close != null ? " · " + s.mins_to_close + " min avg" : ""))),
      h("div", { class: "dfilter" }, ["all"].concat(workers).map(function (id) {
        return h("button", { class: "chip" + (who === id ? " on" : ""), type: "button", onclick: function () { who = id; last = null; refresh(true); } }, id === "all" ? "All workers" : wname(id));
      })),
      blocked.length ? h("div", { class: "panel attn" }, h("h2", null, "Needs a person (" + blocked.length + ")"), h("div", { class: "dlist" }, blocked.map(card))) : null,
      h("div", { class: "dcols" }, col("Working on", working, "Nothing in progress."), col("Waiting on people", waiting, "No open questions."), col("Done today", done, "Nothing closed yet today.")),
      lessons.length ? h("div", { class: "panel" }, h("h2", null, "Lessons to approve"), h("div", { class: "sub" }, "What workers learned from closed cases. Approved lessons are used from the next case on."),
        h("div", { class: "rows" }, lessons.map(function (l) {
          return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, l.text), h("br"), h("small", null, wname(l.worker_id) + (l.case_id ? " · " + l.case_id : "") + " · " + ago(l.created_at))),
            admin() ? h("button", { class: "btn primary", type: "button", onclick: function () { decide(l.id, "approve"); } }, "Approve") : null,
            admin() ? h("button", { class: "btn", type: "button", onclick: function () { decide(l.id, "reject"); } }, "Reject") : null);
        }))) : null,
      h("div", { class: "panel" }, h("h2", null, "Handovers and stand-ups"),
        h("div", { class: "sub" }, "Sent on WhatsApp at each shift end and every evening, to the people on duty (Settings → Desk)."),
        admin() ? h("div", { class: "rowi" }, h("button", { class: "btn", type: "button", onclick: function () { report("handover"); } }, "Send handover now"), h("button", { class: "btn", type: "button", onclick: function () { report("standup"); } }, "Send stand-up now")) : null,
        notes.length ? h("div", { class: "rows" }, notes.slice(0, 4).map(function (n) {
          return h("details", { class: "dnote" }, h("summary", null, h("b", null, n.kind === "handover" ? "Handover" : n.kind === "weekly" ? "Weekly report" : "Stand-up"), " · " + ago(n.at) + (n.sent_to ? " · to " + n.sent_to : "")), h("pre", null, n.text));
        })) : h("small", { class: "muted" }, "None sent yet."))].filter(Boolean));
  }
  function stat(n, label) { return h("div", { class: "panel" }, h("b", { class: "statn" }, String(n == null ? 0 : n)), h("small", { class: "muted" }, label)); }
  function decide(id, d) { api("POST", "/api/desk/lessons/" + encodeURIComponent(id), { decision: d }).then(function () { U().toast(d === "approve" ? "Lesson approved" : "Lesson rejected"); refresh(true); }).catch(function (e) { U().toast(e.message, true); }); }
  function report(kind) { api("POST", "/api/desk/report/" + kind, {}).then(function (r) { U().toast((kind === "handover" ? "Handover" : "Stand-up") + (r.sent && r.sent.length ? " sent to " + r.sent.join(", ") : " written (nobody on duty to send it to)")); refresh(true); }).catch(function (e) { U().toast(e.message, true); }); }

  function sel(opts, val) { return h("select", null, opts.map(function (o) { return h("option", { value: o[0], selected: o[0] === val ? "selected" : null }, o[1]); })); }
  function fld(l, el, hint) { return h("label", { class: "fld" }, h("span", null, l), el, hint ? h("small", null, hint) : null); }

  function newCase() {
    var t = h("input", { type: "text", placeholder: "What has to be done, e.g. Check fire extinguishers in Store 2" });
    var w = sel((U().cfg().workers || []).map(function (x) { return [x.id, x.name]; }), "brain");
    var p = sel([["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"], ["low", "Low"]], "normal");
    var n = h("textarea", { rows: "3", placeholder: "Details for the worker (optional)" });
    var ov = overlay("New case", "The worker picks it up within a minute, asks people what it needs and closes it.", h("div", { class: "stack" },
      fld("Case", t), h("div", { class: "fgrid" }, fld("Worker", w), fld("Priority", p)), fld("Details", n),
      h("div", { class: "factions" }, h("button", { class: "btn primary", type: "button", onclick: function () {
        if (!t.value.trim()) return U().toast("What has to be done?", true);
        api("POST", "/api/desk/cases", { title: t.value.trim(), worker: w.value, priority: p.value, text: n.value.trim() || undefined }).then(function (c) { ov.remove(); U().toast(c.id + " is on " + wname(c.worker_id) + "'s desk"); refresh(true); }).catch(function (e) { U().toast(e.message, true); });
      } }, "Open case"), h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"))));
    t.focus();
  }

  function openCase(id) {
    api("GET", "/api/desk/cases/" + encodeURIComponent(id)).then(function (c) {
      var ov;
      function act(a, body, msg) { return api("POST", "/api/desk/cases/" + encodeURIComponent(c.id) + "/" + a, body || {}).then(function () { U().toast(msg); ov.remove(); refresh(true); openCase(c.id); }).catch(function (e) { U().toast(e.message, true); }); }
      var open = c.waits.filter(function (w) { return w.status === "open"; });
      var note = h("textarea", { rows: "2", placeholder: "A note or instruction for the worker, e.g. Call the contractor first" });
      var lesson = h("input", { type: "checkbox" });
      var q = h("input", { type: "text", placeholder: "Question, e.g. Is the hot-work permit signed?" }), to = h("input", { type: "text", placeholder: "Role or name, e.g. supervisor" }), ans = h("input", { type: "text", value: "yes, no" });
      var hw = sel((U().cfg().workers || []).filter(function (x) { return x.id !== c.worker_id; }).map(function (x) { return [x.id, x.name]; }));
      var pr = sel([["urgent", "Urgent"], ["high", "High"], ["normal", "Normal"], ["low", "Low"]], c.priority_name);
      var LBL = { opened: "Opened", contacted: "Reached", answered: "Answer", ready: "Back to the worker", note: "Note", instruction: "From a person", lesson: "Lesson", failed: "Failed", repeat: "Repeat" };
      var tl = h("div", { class: "dtlw" }, h("ol", { class: "dtl" }, c.log.map(function (l) {
        return h("li", { class: "k-" + l.kind }, h("small", { class: "muted" }, new Date(l.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) + " · " + l.by),
          h("div", null, LBL[l.kind] && l.kind !== "opened" ? h("b", null, LBL[l.kind] + ": ") : null, l.text));
      })));
      var body = h("div", { class: "stack" },
        h("div", { class: "rowi" }, h("span", { class: "chip" }, ST[c.status] || c.status), c.priority_name !== "normal" ? h("span", { class: "dpri " + c.priority_name }, PR[c.priority_name]) : null,
          h("small", null, wname(c.worker_id) + (c.event_id ? " · job " + c.event_id : "") + " · opened " + ago(c.created_at))),
        c.summary ? h("p", null, c.summary) : null,
        open.length ? h("div", { class: "panel attn" }, h("b", null, "Waiting for an answer"), open.map(function (w) {
          return h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, w.question), h("br"), h("small", null, w.code + " · asked " + ((w.asked || []).filter(function (x, i, a) { return a.indexOf(x) === i; }).join(", ") || "nobody reached yet") + " · " + ago(w.created_at) + (w.kind === "approval" ? " · approval" : ""))),
            answerButtons(w, function () { ov.remove(); refresh(true); openCase(c.id); }));
        })) : null,
        h("details", { open: "open" }, h("summary", null, "History (" + c.log.length + ")"), tl),
        c.status !== "done" ? h("div", { class: "panel subtle" }, h("b", null, "Tell the worker"), note, h("label", { class: "rowi" }, lesson, " Also keep this as a lesson (an admin approves it)"),
          h("button", { class: "btn", type: "button", onclick: function () { if (!note.value.trim()) return; act("note", { text: note.value.trim(), lesson: lesson.checked }, "Note added; " + wname(c.worker_id) + " picks it up"); } }, "Add note")) : null,
        c.status !== "done" ? h("details", null, h("summary", null, "Ask someone"), h("div", { class: "stack" }, h("div", { class: "fgrid" }, fld("Question", q), fld("Ask", to)), fld("Answers", ans, "Comma-separated. They get these as buttons on WhatsApp or Telegram, or SUMI calls them."),
          h("button", { class: "btn", type: "button", onclick: function () {
            if (!q.value.trim() || !to.value.trim()) return U().toast("Question and who to ask", true);
            act("ask", { question: q.value.trim(), to: to.value.trim(), answers: ans.value.split(",").map(function (x) { return x.trim(); }).filter(Boolean) }, "Asked " + to.value.trim());
          } }, "Ask"))) : null,
        c.status !== "done" ? h("div", { class: "fgrid" },
          fld("Hand to", h("span", { class: "rowi" }, hw, h("button", { class: "btn", type: "button", onclick: function () { act("handover", { worker: hw.value, note: note.value.trim() || "Handed over from the Desk" }, "Handed to " + wname(hw.value)); } }, "Hand over"))),
          fld("Priority", h("span", { class: "rowi" }, pr, h("button", { class: "btn", type: "button", onclick: function () { act("priority", { priority: pr.value }, "Priority changed"); } }, "Set")))) : null,
        h("div", { class: "factions" },
          c.status !== "done" && !c.playbook ? h("button", { class: "btn primary", type: "button", onclick: function () { act("wake", {}, wname(c.worker_id) + " works on it now"); } }, "Work on it now") : null,
          c.status !== "done" && c.status !== "blocked" ? h("button", { class: "btn", type: "button", onclick: function () { act("take", {}, "You have taken this case over"); } }, "Take over") : null,
          c.status !== "done" ? h("button", { class: "btn", type: "button", onclick: function () { var s = prompt("How was it closed?"); if (s !== null) act("close", { summary: s || undefined }, "Case closed"); } }, "Close case") : null,
          c.event_id ? h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); U().details("control_room", c.event_id); } }, "Open the job") : null,
          h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Done")));
      ov = overlay(c.id + " · " + c.title, null, body);
    }).catch(function (e) { U().toast(e.message, true); });
  }

  function refresh(force) {
    Promise.all([api("GET", "/api/desk/board"), api("GET", "/api/desk/lessons").catch(function () { return []; }), api("GET", "/api/desk/notes").catch(function () { return []; })]).then(function (x) {
      var k = JSON.stringify(x) + who;
      if (force || k !== last) { last = k; if (!root.contains(document.activeElement) || force) render(x[0], x[1], x[2]); }
      var n = x[0].cases.filter(function (c) { return c.status === "blocked"; }).length + x[0].waits.filter(function (w) { return w.kind === "approval"; }).length;
      var b = document.getElementById("dbadge"); if (b) { b.hidden = !n; b.textContent = n; }
    }).catch(function (e) { root.textContent = e.message; });
  }
  window.AFWDesk = {
    open: function () { last = null; refresh(true); clearInterval(timer); timer = setInterval(refresh, 5000); },
    stop: function () { clearInterval(timer); timer = null; },
    openCase: openCase
  };
})();
