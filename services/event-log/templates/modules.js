/* Modules: one card per module so an operator sees at once whether a fault is in the brain or a module. */
(function () {
  var h = AFW.h, d = AFW.data, app = document.getElementById("app");
  var mods = d.modules || [];
  var down = mods.filter(function (m) { return m.ok === false; }).length;
  var up = mods.filter(function (m) { return m.ok === true; }).length;
  var off = mods.filter(function (m) { return !m.configured; }).length;
  function ago(s) { if (!s) return "never"; var x = (Date.now() - new Date(s).getTime()) / 1000; return x < 90 ? Math.round(x) + " s ago" : AFW.time(s); }
  app.append(AFW.topbar("Modules"),
    h("main", null,
      h("div", { class: "card", style: { padding: "18px 24px", display: "flex", gap: "28px", alignItems: "center", flexWrap: "wrap" } },
        h("b", { style: { fontSize: "22px" } }, "Brain: ", h("span", { style: { color: "var(--green)" } }, "running")),
        h("b", { style: { fontSize: "22px" } }, "Modules: ", h("span", { style: { color: "var(--green)" } }, up + " connected"), down ? h("span", { style: { color: "var(--red)" } }, " · " + down + " down") : null, off ? h("span", { style: { color: "var(--muted)" } }, " · " + off + " not connected") : null),
        h("span", { style: { marginLeft: "auto", color: "var(--muted)" } }, "A red card means the fault is in that module, not in the brain.")),
      h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(380px,1fr))", gap: "16px" } },
        mods.map(function (m) {
          var bad = m.ok === false, unknown = m.ok == null;
          return h("div", { class: "card", style: { padding: "18px 22px", display: "flex", flexDirection: "column", gap: "8px", border: bad ? "2px solid var(--red)" : null, background: bad ? "var(--red-soft)" : null } },
            h("div", { class: "row", style: { justifyContent: "space-between" } }, h("b", { style: { fontSize: "22px" } }, m.name),
              h("span", { class: "pill " + (bad ? "bad" : unknown ? "idle" : "ok") }, bad ? "Down" : unknown ? (m.configured ? "Not checked yet" : "Not connected") : "Connected")),
            h("span", { style: { color: "var(--muted)", fontSize: "15px" } }, m.connection),
            h("div", { style: { display: "grid", gridTemplateColumns: "150px 1fr", rowGap: "8px", fontSize: "16px", marginTop: "4px" } },
              h("span", { style: { color: "var(--muted)" } }, "Last good call"), h("span", null, ago(m.last_ok_at)),
              h("span", { style: { color: "var(--muted)" } }, "Response time"), h("span", null, m.ms != null ? m.ms + " ms" : "—"),
              h("span", { style: { color: "var(--muted)" } }, "Last error"), h("span", { style: { color: m.last_error ? "var(--red)" : "var(--muted)" } }, m.last_error ? AFW.time(m.last_error.at) + " · " + m.last_error.error : "None")),
            !m.configured ? h("span", { style: { fontSize: "15px" } }, "Add its address in Settings → Integrations, or set it in .env. Workers do not get its tools until then.") : null,
            h("span", { style: { color: "var(--muted)", fontSize: "15px", borderTop: "1px solid var(--border)", paddingTop: "10px", marginTop: "auto" } }, m.role));
        }))));
})();
