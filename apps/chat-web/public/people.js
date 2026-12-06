/* People: everyone the workers may need to reach, how, and which workers may reach them. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var root = document.getElementById("people");
  var CH = [["whatsapp", "WhatsApp"], ["call", "Call (Sumi)"], ["telegram", "Telegram"], ["email", "Email"]];
  var isAdmin = function () { return U().cfg().user.role === "admin"; };

  function open() {
    root.textContent = "Loading…";
    api("GET", "/api/people").then(render).catch(function (e) { root.textContent = e.message; });
  }

  var workers = function () { return (U().cfg().workers || []); };
  var wname = function (id) { var w = workers().filter(function (x) { return x.id === id; })[0]; return w ? w.name : id; };
  function access(p) {
    var ws = p.workers || [];
    if (!ws.length) return h("span", { class: "acc all" }, "All workers");
    return h("span", { class: "acc" }, ws.map(function (id) { return h("span", { class: "wpill" }, wname(id)); }));
  }

  function render(list) {
    var q = h("input", { class: "pq", placeholder: "Search name, role, zone, number…" });
    var rows = h("div", { class: "ptable" });
    function draw() {
      var t = q.value.toLowerCase();
      rows.textContent = "";
      rows.append(h("div", { class: "pr ph" }, h("span", null, "Name"), h("span", null, "Role · zone"), h("span", null, "Reach on"), h("span", null, "Shift · language"), h("span", null, "Who can reach them"), h("span")));
      list.filter(function (p) { return !t || JSON.stringify(p).toLowerCase().indexOf(t) >= 0; }).forEach(function (p) {
        rows.append(h("div", { class: "pr" + (p.active ? "" : " off") },
          h("span", null, h("b", null, p.name), p.notes ? h("small", null, p.notes) : null),
          h("span", null, (p.role || "").replace(/_/g, " "), h("small", null, p.zone || "")),
          h("span", { class: "pch" }, (p.channels || []).map(function (c, i) {
            var has = c === "call" ? p.phone : c === "whatsapp" ? (p.whatsapp || p.phone) : c === "telegram" ? p.telegram : p.email;
            return h("span", { class: "cpill" + (has ? "" : " miss"), title: has ? String(has) : "missing" }, (i + 1) + ". " + c);
          })),
          h("span", null, p.shift || "—", h("small", null, p.language || "")),
          access(p),
          h("span", { class: "pact" },
            h("button", { class: "copy", onclick: function () { test(p); } }, "Test"),
            isAdmin() ? h("button", { class: "copy", onclick: function () { form(p); } }, "Edit") : null)));
      });
    }
    q.addEventListener("input", draw); draw();
    root.textContent = "";
    root.append(
      h("div", null, h("h1", null, "People"), h("p", { class: "lead" }, "Everyone the workers may need to reach, in one place. Workers pick each person's preferred channel: Sumi calls and WhatsApp in their language, the WhatsApp or Telegram bot, or email.")),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, q, isAdmin() ? h("div", { class: "btns" },
          h("button", { class: "btn", onclick: function () { api("POST", "/api/people/import", {}).then(function (r) { U().toast("Imported " + r.imported + " from the People module"); open(); }).catch(function (e) { U().toast(e.message, true); }); } }, "Import from roster"),
          h("button", { class: "btn primary", onclick: function () { form(null); } }, "+ Add person")) : null),
        list.length ? rows : h("small", { class: "muted" }, "Nobody yet. Add people or import them from the People module.")));
  }

  function test(p) {
    var ch = prompt("Send a test message to " + p.name + " on which channel? (" + (p.channels || []).join(", ") + ")", (p.channels || ["whatsapp"])[0]);
    if (!ch) return;
    api("POST", "/api/people/" + encodeURIComponent(p.id) + "/contact", { channel: ch.trim(), text: "Test from the AI Frontline Worker. No action needed." })
      .then(function (r) { U().toast("Sent via " + r.via); }).catch(function (e) { U().toast(e.message, true); });
  }

  function form(p) {
    var x = Object.assign({ channels: ["whatsapp", "call", "email"], active: true }, p || {});
    var f = {};
    var inp = function (k, ph, type) { f[k] = h("input", { type: type || "text", value: x[k] || "", placeholder: ph || "" }); return f[k]; };
    var fld = function (l, el, hint) { return h("label", { class: "fld" }, h("span", null, l), el, hint ? h("small", null, hint) : null); };
    var order = h("input", { type: "text", value: (x.channels || []).join(", "), placeholder: "whatsapp, call, email" });
    var active = h("input", { type: "checkbox", checked: x.active ? "checked" : null });
    var picked = (x.workers || []).slice();
    var every = h("input", { type: "checkbox", checked: picked.length ? null : "checked" });
    var wbox = h("div", { class: "wpick" }, workers().map(function (w) {
      var cb = h("input", { type: "checkbox", value: w.id, checked: picked.indexOf(w.id) >= 0 ? "checked" : null });
      return h("label", { class: "check" }, cb, h("span", null, w.name));
    }));
    function sync() { wbox.hidden = every.checked; }
    every.addEventListener("change", sync); sync();
    var ov, box = h("form", { class: "wform" },
      h("h2", null, p ? "Edit " + p.name : "Add person"),
      h("div", { class: "fgrid" },
        fld("Name", inp("name", "e.g. Ravi K.")), fld("Role", inp("role", "e.g. supervisor, shift_in_charge"), "Workflows find people by role and zone."),
        fld("Zone", inp("zone", "e.g. conveyor-2, or all")), fld("Language", inp("language", "hi, en, gu, ta…")),
        fld("Phone (calls)", inp("phone", "+91…")), fld("WhatsApp", inp("whatsapp", "+91… (if different)")),
        fld("Telegram chat id", inp("telegram", "They get it by messaging the bot")), fld("Email", inp("email", "name@company.com", "email")),
        fld("Shift", inp("shift", "e.g. A 06:00–14:00")), fld("Reach in this order", order, "whatsapp, call, telegram, email"),
        fld("Notes", inp("notes", "e.g. prefers calls after 18:00"))),
      h("div", { class: "fld" }, h("span", null, "Who can reach them"),
        h("label", { class: "check" }, every, h("span", null, "Every worker")), wbox,
        h("small", null, "Untick to choose. Workers not chosen can't find, message or call this person, and workflows skip them.")),
      h("label", { class: "check" }, active, h("span", null, "Active")),
      h("div", { class: "factions" },
        h("button", { class: "btn primary", type: "submit" }, "Save"),
        h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"),
        p ? h("button", { class: "btn danger", type: "button", onclick: function () { if (confirm("Remove " + p.name + "?")) api("DELETE", "/api/people/" + encodeURIComponent(p.id)).then(function () { ov.remove(); open(); }); } }, "Remove") : null));
    box.onsubmit = function (e) {
      e.preventDefault();
      var d = {}; Object.keys(f).forEach(function (k) { d[k] = f[k].value.trim(); });
      d.channels = order.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean); d.active = active.checked;
      d.workers = every.checked ? [] : Array.prototype.map.call(wbox.querySelectorAll("input:checked"), function (c) { return c.value; });
      api("PUT", "/api/people/" + (p ? encodeURIComponent(p.id) : "new"), d).then(function () { ov.remove(); U().toast("Saved"); open(); }).catch(function (er) { U().toast(er.message, true); });
    };
    ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
    document.body.append(ov);
  }

  window.AFWPeople = { open: open };
})();
