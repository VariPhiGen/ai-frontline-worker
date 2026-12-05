/* Add, edit and delete workers. Saved in the event log; their minds run in Rakazo. */
(function () {
  var h = function () { return window.AFWUI.h.apply(null, arguments); };
  var KINDS = [["watch", "Watch worker (one hazard, one area)"], ["follow_up", "Follow-up agent (chases people)"], ["inspector", "Inspector (checks images)"], ["other", "Other"], ["manager", "Manager"], ["brain", "Brain"]];
  function api(method, path, body) {
    return fetch(path, { method: method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.text().then(function (t) { var j; try { j = JSON.parse(t); } catch (e) { j = t; } if (!r.ok) throw new Error((j && j.error) || r.status); return j; }); });
  }
  function toast(msg, bad) {
    var t = h("div", { style: "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:" + (bad ? "#B42318" : "#1C1B19") + ";color:#fff;padding:12px 18px;border-radius:10px;font-size:16px;z-index:200;max-width:80vw" }, msg);
    document.body.append(t); setTimeout(function () { t.remove(); }, 3600);
  }
  var join = function (a) { return (a || []).join(", "); };

  function field(label, input, hint) {
    return h("label", { class: "fld" }, h("span", null, label), input, hint ? h("small", null, hint) : null);
  }
  function text(name, value, ph) { return h("input", { type: "text", name: name, value: value || "", placeholder: ph || "" }); }

  function openForm(w) {
    Promise.all([api("GET", "/api/workers"), w ? Promise.resolve(w) : Promise.resolve(null)]).then(function (r) {
      var all = r[0], cur = w ? all.filter(function (x) { return x.id === w.id; })[0] || w : null;
      var isNew = !cur;
      var kindSel = h("select", { name: "kind", disabled: cur && cur.core ? "disabled" : null },
        KINDS.filter(function (k) { return !isNew || (k[0] !== "manager" && k[0] !== "brain"); }).map(function (k) { return h("option", { value: k[0], selected: cur && cur.kind === k[0] ? "selected" : null }, k[1]); }));
      var boss = h("select", { name: "reports_to" }, h("option", { value: "" }, "Nobody"),
        all.filter(function (x) { return !cur || x.id !== cur.id; }).map(function (x) { return h("option", { value: x.id, selected: (cur ? cur.reports_to : "brain") === x.id ? "selected" : null }, x.name + " (" + x.code + ")"); }));
      var status = h("select", { name: "status" }, ["active", "paused"].map(function (s) { return h("option", { value: s, selected: cur && cur.status === s ? "selected" : null }, s === "active" ? "Active" : "Paused"); }));
      var form = h("form", { class: "wform" },
        h("h2", null, isNew ? "New worker" : "Edit " + cur.name + " · " + cur.code),
        h("p", { class: "muted" }, "The worker's card. Its instructions for Rakazo are built from this card."),
        h("div", { class: "fgrid" },
          field("Name", text("name", cur && cur.name, "e.g. Permit Clerk")),
          field("Type", kindSel),
          field("What it does", text("about", cur && cur.about, "One line, e.g. Checks permits at the substation gate")),
          field("Reports to", boss),
          field("Watches", text("zones", cur && join(cur.zones), "Zones or cameras, comma-separated")),
          field("Speaks", text("languages", cur && join(cur.languages), "e.g. Hindi, Gujarati")),
          field("May control", text("may_control", cur && join(cur.may_control), "e.g. siren.conveyor_2, pa.zone_2"), "Conveyor, crane and power isolation can never be added."),
          field("May not control", text("may_not_control", cur ? join(cur.may_not_control) : "conveyor.*, crane.*, power.isolation.*"), "The locked devices always stay on this list."),
          field("Learns from", text("learns_from", cur && cur.learns_from, "e.g. person-in-zone model")),
          field("Bot name in Rakazo", text("bot", cur && cur.bot, "Filled from the name if empty")),
          field("Status", status)),
        h("div", { class: "factions" },
          h("button", { type: "submit", class: "btn primary" }, isNew ? "Create worker" : "Save changes"),
          h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
          !isNew ? h("button", { type: "button", class: "btn soft", onclick: function () { instructions(cur); } }, "Instructions for Rakazo") : null,
          !isNew && !cur.core ? h("button", { type: "button", class: "btn danger", onclick: function () { remove(cur, close); } }, "Delete") : null,
          !isNew && cur.core ? h("small", { class: "muted" }, "Core worker: pause it instead of deleting.") : null));
      form.onsubmit = function (e) {
        e.preventDefault();
        var d = {}; Array.prototype.forEach.call(form.elements, function (el) { if (el.name && !el.disabled) d[el.name] = el.value; });
        ["zones", "languages", "may_control", "may_not_control"].forEach(function (k) { d[k] = d[k].split(",").map(function (s) { return s.trim(); }).filter(Boolean); });
        if (!d.name.trim()) return toast("Give the worker a name", true);
        (isNew ? api("POST", "/api/workers", d) : api("PATCH", "/api/workers/" + encodeURIComponent(cur.id), d)).then(function (saved) {
          toast((isNew ? "Created " : "Saved ") + saved.name + " · " + saved.code);
          close(); refreshAll(saved.id);
        }).catch(function (err) { toast(err.message, true); });
      };
      var overlay = h("div", { class: "overlay", onclick: function (e) { if (e.target === overlay) close(); } }, form);
      document.body.append(overlay);
      form.querySelector("input[name=name]").focus();
      function close() { overlay.remove(); }
    }).catch(function (e) { toast("Could not load workers: " + e.message, true); });
  }

  function remove(w, done) {
    if (!window.confirm("Delete " + w.name + " (" + w.code + ")? Its chat history in this browser stays, the worker record is removed.")) return;
    api("DELETE", "/api/workers/" + encodeURIComponent(w.id)).then(function () {
      toast("Deleted " + w.name); if (done) done(); refreshAll();
    }).catch(function (e) { toast(e.message, true); });
  }

  function instructions(w) {
    api("GET", "/api/workers/" + encodeURIComponent(w.id) + "/instructions").then(function (t) {
      var ta = h("textarea", { readonly: "readonly", class: "instr" }, t);
      var box = h("div", { class: "wform" }, h("h2", null, "Instructions for Rakazo · " + w.name),
        h("p", { class: "muted" }, "Paste this into the bot “" + w.bot + "” in Rakazo (bot settings → instructions)."), ta,
        h("div", { class: "factions" },
          h("button", { class: "btn primary", onclick: function () { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast("Copied"); }, function () { ta.select(); toast("Select all and copy"); }); } }, "Copy"),
          h("button", { class: "btn", onclick: function () { ov.remove(); } }, "Close")));
      var ov = h("div", { class: "overlay", onclick: function (e) { if (e.target === ov) ov.remove(); } }, box);
      document.body.append(ov);
    }).catch(function (e) { toast(e.message, true); });
  }

  function refreshAll(focusId) {
    if (window.AFWUI.reloadWorkers) window.AFWUI.reloadWorkers(focusId);
    if (window.AFWControl && window.AFWControl.refresh) window.AFWControl.refresh();
  }

  window.AFWWorkers = { openForm: openForm, remove: remove, instructions: instructions, api: api };
})();
