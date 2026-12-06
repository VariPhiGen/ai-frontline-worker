/* Insights: the four headline numbers and jobs by hour. */
(function () {
  var h = AFW.h, d = AFW.data, t = d.today || {}, app = document.getElementById("app");
  function kpi(n, v, note) { return h("div", { class: "card kpi" }, h("span", { class: "n" }, n), h("span", { class: "v" }, String(v)), note ? h("span", { class: "n" }, note) : null); }
  var byHour = d.by_hour || [];
  var max = Math.max.apply(null, [1].concat(byHour.map(function (b) { return b.total; })));
  var colors = ["var(--accent)", "var(--ink2)", "var(--amber)", "var(--green)", "var(--node-off)"];
  var names = d.workflow_names || [];
  var chart = h("div", { style: { display: "flex", alignItems: "flex-end", gap: "18px", height: "320px", padding: "0 8px", borderBottom: "1px solid var(--border)" } },
    byHour.map(function (b) {
      return h("div", { style: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: "6px", justifyContent: "flex-end", height: "100%" } },
        h("span", { style: { fontSize: "15px", fontWeight: 600 } }, b.total || ""),
        h("div", { style: { width: "56%", display: "flex", flexDirection: "column-reverse", borderRadius: "4px 4px 0 0", overflow: "hidden" } },
          names.map(function (n, i) { var v = b.by[n] || 0; return v ? h("span", { title: n + ": " + v, style: { height: (v / max * 280) + "px", background: colors[i % colors.length] } }) : null; })));
    }));
  var labels = h("div", { style: { display: "flex", gap: "18px", padding: "8px 8px 0" } }, byHour.map(function (b) { return h("span", { style: { flex: 1, textAlign: "center", fontSize: "14px", color: "var(--muted)" } }, b.hour); }));
  var legend = h("div", { class: "row", style: { gap: "16px", fontSize: "14px", color: "var(--muted)" } }, names.map(function (n, i) { return h("span", { class: "row", style: { gap: "6px" } }, h("span", { style: { width: "12px", height: "12px", borderRadius: "2px", background: colors[i % colors.length] } }), n); }));
  var later = ["Open and overdue jobs", "False alarm rate and trend", "Top 5 zones by repeat hazard", "Device actions by type", "Human response time", "Model score over time", "Clips sent for retraining", "Module uptime"];
  app.append(AFW.topbar("Insights"),
    h("main", null,
      h("div", null, h("h1", null, "Insights · today"), h("div", { class: "sub" }, "Counted from the event log · matches History")),
      h("div", { class: "kpis" },
        kpi("Jobs handled today", t.jobs_today != null ? t.jobs_today : 0, (t.closed || 0) + " closed · " + (t.open_jobs || 0) + " open"),
        kpi("Median alert → warning", AFW.dur(t.median_warn_s), "Siren or first message"),
        kpi("Median alert → closure", AFW.dur(t.median_close_s), "Includes human response"),
        kpi("Closed with proof", t.closed_with_proof_pct != null ? t.closed_with_proof_pct + " %" : "—", "Of closed jobs")),
      h("div", { style: { display: "grid", gridTemplateColumns: "minmax(0,1.5fr) minmax(0,1fr)", gap: "16px" } },
        h("div", { class: "card", style: { padding: "18px 22px", display: "flex", flexDirection: "column", gap: "14px" } },
          h("div", { class: "row", style: { justifyContent: "space-between" } }, h("b", null, "Jobs by hour, by workflow"), legend), chart, labels),
        h("div", { class: "card", style: { padding: "18px 22px", borderStyle: "dashed" } },
          h("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "12px" } }, h("b", null, "Coming next"), h("span", { class: "pill idle" }, "After the event")),
          h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" } }, later.map(function (k) { return h("span", { style: { border: "1px dashed var(--border-strong)", borderRadius: "8px", padding: "12px", color: "var(--muted)", fontSize: "16px" } }, k); }))))));
})();
