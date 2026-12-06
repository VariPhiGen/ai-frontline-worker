/* History: every job, newest first; filter by zone, workflow or result; open a job to replay it. */
(function () {
  var h = AFW.h, d = AFW.data, app = document.getElementById("app");
  var runs = d.runs || [];
  var f = { zone: "", workflow: "", result: "" };
  function uniq(k) { var s = {}; runs.forEach(function (r) { if (r[k]) s[r[k]] = 1; }); return Object.keys(s).sort(); }
  function sel(label, key, opts) {
    return h("label", { class: "row", style: { gap: "8px", fontSize: "16px", color: "var(--muted)" } }, label,
      h("select", { onchange: function (e) { f[key] = e.target.value; draw(); } }, h("option", { value: "" }, "All"), opts.map(function (o) { return h("option", { value: o }, o); })));
  }
  var body = h("tbody");
  var count = h("span", { style: { marginLeft: "auto", color: "var(--muted)", fontSize: "16px" } });
  app.append(AFW.topbar("History"),
    h("main", null,
      h("div", null, h("h1", null, "History"), h("div", { class: "sub" }, "Every job, newest first · open one to replay it on the Control room")),
      h("div", { class: "row" }, sel("Zone", "zone", uniq("zone")), sel("Workflow", "workflow", uniq("name")), sel("Result", "result", ["Open", "Closed with proof", "Closed"]), count),
      h("div", { class: "card", style: { overflow: "hidden" } },
        h("table", null,
          h("thead", null, h("tr", null, ["Event ID", "Hazard", "Zone", "Worker", "Owner", "Time to warn", "Time to close", "Result"].map(function (c, i) { return h("th", { class: i >= 5 && i <= 6 ? "r" : null }, c); }))),
          body))));
  function draw() {
    body.textContent = "";
    var list = runs.filter(function (r) {
      if (f.zone && r.zone !== f.zone) return false;
      if (f.workflow && r.name !== f.workflow) return false;
      if (f.result === "Open" && r.closed) return false;
      if (f.result && f.result !== "Open" && r.result !== f.result) return false;
      return true;
    });
    count.textContent = list.length + " of " + runs.length + " jobs";
    if (!list.length) body.append(h("tr", null, h("td", { colspan: 8, class: "empty" }, "No jobs yet")));
    list.forEach(function (r) {
      body.append(h("tr", { class: "click", title: "Replay this job", onclick: function () { AFW.ask("Replay job " + r.event_id + " on the Control room"); } },
        h("td", null, h("span", { class: "mono", style: { color: r.closed ? "var(--ink2)" : "var(--accent-text)" } }, r.event_id), h("div", { style: { fontSize: "14px", color: "var(--muted)" } }, AFW.time(r.opened_at))),
        h("td", null, r.name), h("td", null, r.zone || "—"), h("td", null, r.worker || "—"), h("td", null, r.owner || "—"),
        h("td", { class: "r" }, AFW.dur(r.warn_s)), h("td", { class: "r" }, r.closed ? AFW.dur(r.close_s) : "Open"),
        h("td", null, h("span", { class: "pill " + (r.proof ? "ok" : r.closed ? "info" : "run") }, r.closed ? r.result : "Running · " + r.progress.done + "/" + r.progress.total))));
    });
  }
  draw();
})();
