/* People: everyone the workers may need to reach, and how. Plus the Sumi brief (what the call agent knows). */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var root = document.getElementById("people");
  var CH = [["whatsapp", "WhatsApp"], ["call", "Call (Sumi)"], ["telegram", "Telegram"], ["email", "Email"]];
  var isAdmin = function () { return U().cfg().user.role === "admin"; };

  function open() {
    root.textContent = "Loading…";
    Promise.all([api("GET", "/api/people"), api("GET", "/api/sumi/brief").catch(function () { return {}; })]).then(function (x) { render(x[0], x[1]); }).catch(function (e) { root.textContent = e.message; });
  }

  function render(list, brief) {
    var q = h("input", { class: "pq", placeholder: "Search name, role, zone, number…" });
    var rows = h("div", { class: "ptable" });
    function draw() {
      var t = q.value.toLowerCase();
      rows.textContent = "";
      rows.append(h("div", { class: "pr ph" }, h("span", null, "Name"), h("span", null, "Role · zone"), h("span", null, "Reach on"), h("span", null, "Shift · language"), h("span")));
      list.filter(function (p) { return !t || JSON.stringify(p).toLowerCase().indexOf(t) >= 0; }).forEach(function (p) {
        rows.append(h("div", { class: "pr" + (p.active ? "" : " off") },
          h("span", null, h("b", null, p.name), p.notes ? h("small", null, p.notes) : null),
          h("span", null, (p.role || "").replace(/_/g, " "), h("small", null, p.zone || "")),
          h("span", { class: "pch" }, (p.channels || []).map(function (c, i) {
            var has = c === "call" ? p.phone : c === "whatsapp" ? (p.whatsapp || p.phone) : c === "telegram" ? p.telegram : p.email;
            return h("span", { class: "cpill" + (has ? "" : " miss"), title: has ? String(has) : "missing" }, (i + 1) + ". " + c);
          })),
          h("span", null, p.shift || "—", h("small", null, p.language || "")),
          h("span", { class: "pact" },
            h("button", { class: "copy", onclick: function () { test(p); } }, "Test"),
            isAdmin() ? h("button", { class: "copy", onclick: function () { form(p); } }, "Edit") : null)));
      });
    }
    q.addEventListener("input", draw); draw();
    var briefIn = h("textarea", { rows: "4" }, brief.brief || ""), faqIn = h("textarea", { rows: "6", placeholder: "Q: When will the belt restart?\nA: Only after the supervisor checks the area." }, brief.faq || "");
    root.textContent = "";
    root.append(
      h("div", null, h("h1", null, "People"), h("p", { class: "lead" }, "Everyone the workers may need to reach, in one place. Workers pick each person's preferred channel: Sumi calls and WhatsApp in their language, the WhatsApp or Telegram bot, or email.")),
      h("div", { class: "panel" },
        h("div", { class: "row-h" }, q, isAdmin() ? h("div", { class: "btns" },
          h("button", { class: "btn", onclick: function () { api("POST", "/api/people/import", {}).then(function (r) { U().toast("Imported " + r.imported + " from the People module"); open(); }).catch(function (e) { U().toast(e.message, true); }); } }, "Import from roster"),
          h("button", { class: "btn primary", onclick: function () { form(null); } }, "+ Add person")) : null),
        list.length ? rows : h("small", { class: "muted" }, "Nobody yet. Add people or import them from the People module.")),
      h("div", { class: "panel" },
        h("h2", null, "Sumi brief"),
        h("div", { class: "sub" }, "What the Sumi call and WhatsApp agent is told before every contact. Workers add answers here when people ask something Sumi could not answer."),
        h("label", { class: "fld" }, h("span", null, "Brief"), briefIn),
        h("label", { class: "fld" }, h("span", null, "Questions and answers"), faqIn),
        isAdmin() ? h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () { api("PUT", "/api/sumi/brief", { brief: briefIn.value, faq: faqIn.value }).then(function () { U().toast("Sumi brief saved"); }).catch(function (e) { U().toast(e.message, true); }); } }, "Save brief")) : null));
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
    var ov, box = h("form", { class: "wform" },
      h("h2", null, p ? "Edit " + p.name : "Add person"),
      h("div", { class: "fgrid" },
        fld("Name", inp("name", "e.g. Ravi K.")), fld("Role", inp("role", "e.g. supervisor, shift_in_charge"), "Workflows find people by role and zone."),
        fld("Zone", inp("zone", "e.g. conveyor-2, or all")), fld("Language", inp("language", "hi, en, gu, ta…")),
        fld("Phone (calls)", inp("phone", "+91…")), fld("WhatsApp", inp("whatsapp", "+91… (if different)")),
        fld("Telegram chat id", inp("telegram", "They get it by messaging the bot")), fld("Email", inp("email", "name@company.com", "email")),
        fld("Shift", inp("shift", "e.g. A 06:00–14:00")), fld("Reach in this order", order, "whatsapp, call, telegram, email"),
        fld("Notes", inp("notes", "e.g. prefers calls after 18:00"))),
      h("label", { class: "check" }, active, h("span", null, "Active")),
      h("div", { class: "factions" },
        h("button", { class: "btn primary", type: "submit" }, "Save"),
        h("button", { class: "btn", type: "button", onclick: function () { ov.remove(); } }, "Cancel"),
        p ? h("button", { class: "btn danger", type: "button", onclick: function () { if (confirm("Remove " + p.name + "?")) api("DELETE", "/api/people/" + encodeURIComponent(p.id)).then(function () { ov.remove(); open(); }); } }, "Remove") : null));
    box.onsubmit = function (e) {
      e.preventDefault();
      var d = {}; Object.keys(f).forEach(function (k) { d[k] = f[k].value.trim(); });
      d.channels = order.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean); d.active = active.checked;
      api("PUT", "/api/people/" + (p ? encodeURIComponent(p.id) : "new"), d).then(function () { ov.remove(); U().toast("Saved"); open(); }).catch(function (er) { U().toast(er.message, true); });
    };
    ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
    document.body.append(ov);
  }

  window.AFWPeople = { open: open };
})();
