/* Follow-ups: who the Follow-up Agent is chasing, every try, and what is next. */
(function () {
  var h = AFW.h, d = AFW.data, s = d.stats || {}, app = document.getElementById("app");
  var list = d.followups || [];
  var openId = (list.filter(function (f) { return f.status === "open" || f.status === "waiting"; })[0] || {}).followup_id;
  function kpi(n, v, accent) { return h("div", { class: "card kpi" }, h("span", { class: "n" }, n), h("span", { class: "v", style: { color: accent ? "var(--accent-text)" : null } }, String(v))); }
  var pillCls = { open: "run", waiting: "run", resolved: "ok", escalated: "warn", cancelled: "idle" };
  var label = { open: "Due now", waiting: "Waiting", resolved: "Resolved", escalated: "Told the operations head", cancelled: "Cancelled" };
  var body = h("tbody");
  app.append(AFW.topbar("Follow-ups"),
    h("main", null,
      h("div", null, h("h1", null, "Follow-ups"), h("div", { class: "sub" }, "The Follow-up Agent keeps chasing until the owner confirms or the work order closes")),
      h("div", { class: "kpis" },
        kpi("Open follow-ups", s.open || 0, true), kpi("Resolved today", s.resolved_today || 0),
        kpi("Median time to reply", AFW.dur(s.median_reply_s)), kpi("Told the operations head", s.escalated || 0)),
      h("div", { class: "card", style: { overflow: "hidden" } },
        h("table", null, h("thead", null, h("tr", null, ["", "Follow-up", "Person", "Reason", "Channels", "Tries", "Next try", "Status"].map(function (c) { return h("th", null, c); }))), body))));
  function draw() {
    body.textContent = "";
    if (!list.length) body.append(h("tr", null, h("td", { colspan: 8, class: "empty" }, "No follow-ups yet")));
    list.forEach(function (f) {
      var open = f.followup_id === openId;
      body.append(h("tr", { class: "click", onclick: function () { openId = open ? null : f.followup_id; draw(); } },
        h("td", { style: { width: "40px", color: "var(--muted)" } }, open ? "⌄" : "›"),
        h("td", null, h("span", { class: "mono", style: { color: f.status === "resolved" ? "var(--ink2)" : "var(--accent-text)" } }, f.followup_id), h("div", { style: { fontSize: "14px", color: "var(--muted)" } }, f.event_id ? AFW.shortId(f.event_id) : (f.ref || ""))),
        h("td", null, f.person + (f.role ? " · " + f.role.replace(/_/g, " ") : "")),
        h("td", null, f.reason), h("td", null, (f.channels || []).join(", ")),
        h("td", null, f.tries + " / " + f.max_tries),
        h("td", null, f.status === "resolved" || f.status === "cancelled" ? "—" : AFW.time(f.next_try_at)),
        h("td", null, h("span", { class: "pill " + (pillCls[f.status] || "idle") }, label[f.status] || f.status))));
      if (open) {
        // Identical entries in a row (e.g. the same error every few minutes) show as one card with a count.
        var rows = [];
        (f.log || []).forEach(function (l) {
          var p = rows[rows.length - 1];
          if (p && p.channel === l.channel && p.outcome === l.outcome && (p.summary || "") === (l.summary || "")) { p.times = (p.times || 1) + 1; p.last = l.at; }
          else rows.push(Object.assign({}, l));
        });
        var tries = rows.map(function (l) {
          var good = /answered|confirmed|replied|closed|resolved/.test(l.outcome), bad = /error|failed|skipped/.test(l.outcome);
          return h("div", { style: { flex: "1", minWidth: "200px", border: "2px solid " + (good ? "var(--green)" : bad ? "var(--amber, #b45309)" : "var(--border)"), background: good ? "var(--green-soft)" : "var(--panel)", borderRadius: "10px", padding: "12px 14px", display: "flex", flexDirection: "column", gap: "4px" } },
            h("span", { style: { fontSize: "14px", color: "var(--muted)" } }, AFW.time(l.at) + (l.times ? " – " + AFW.time(l.last) + " · " + l.times + " times" : "") + (l.language ? " · " + l.language : "")),
            h("b", null, l.channel.replace(/_/g, " ")), h("span", { style: { fontSize: "15px" } }, l.summary || l.outcome));
        });
        (f.extra_rules || []).forEach(function (r) { tries.push(h("div", { style: { flex: "1", minWidth: "200px", border: "2px dashed var(--ink2)", background: "var(--ink2-soft)", borderRadius: "10px", padding: "12px 14px" } }, h("span", { style: { fontSize: "14px", color: "var(--muted)" } }, "Rule added by chat"), h("div", { style: { fontWeight: 600 } }, r))); });
        if (!tries.length) tries.push(h("span", { style: { color: "var(--muted)" } }, "No tries yet"));
        body.append(h("tr", null, h("td", { colspan: 8, style: { background: "var(--row-hover)" } }, h("div", { class: "row", style: { gap: "12px", alignItems: "stretch" } }, tries))));
      }
    });
  }
  draw();
})();
