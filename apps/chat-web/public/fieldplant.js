/* Settings → Field and plant: live plant data (MQTT, Modbus, alert rules), checklists, weather, attendance and calendars. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var toast = function (m, b) { return U().toast(m, b); };
  function field(label, input, hint) { return h("label", { class: "fld" }, h("span", null, label), input, hint ? h("small", null, hint) : null); }
  function inp(value, ph, type) { return h("input", { type: type || "text", value: value == null ? "" : value, placeholder: ph || "" }); }
  function area(value, ph, rows) { return h("textarea", { rows: rows || 4, placeholder: ph || "", spellcheck: "false" }, value || ""); }
  function sel(value, opts) { return h("select", null, opts.map(function (o) { return h("option", { value: o[0], selected: String(o[0]) === String(value) ? "selected" : null }, o[1]); })); }
  function check(on, label) { var c = h("input", { type: "checkbox", checked: on ? "checked" : null }); return { el: h("label", { class: "check" }, c, h("span", null, label)), get: function () { return c.checked; } }; }
  function copy(o) { return JSON.parse(JSON.stringify(o || {})); }
  function when(t) { return t ? new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""; }

  /** "Oil pressure | number 2-5 bar" → { text, kind, min, max, unit }. One item per line. */
  function parseItems(text) {
    return String(text).split("\n").map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      var parts = l.split("|").map(function (x) { return x.trim(); }), it = { text: parts[0], kind: "yes_no" };
      parts.slice(1).forEach(function (p) {
        var m;
        if ((m = p.match(/^number\s*(-?[\d.]+)?\s*(?:-|to)?\s*(-?[\d.]+)?\s*(.*)$/i))) { it.kind = "number"; if (m[1] !== undefined) it.min = Number(m[1]); if (m[2] !== undefined) it.max = Number(m[2]); it.unit = (m[3] || "").trim(); }
        else if (/^photo$/i.test(p)) it.kind = "photo";
        else if (/^\+\s*photo$/i.test(p)) it.photo = true;
        else if (/^text$/i.test(p)) it.kind = "text";
        else if (/^expect no$/i.test(p)) it.expect = "no";
        else if (/^optional$/i.test(p)) it.required = false;
      });
      return it;
    });
  }
  function itemsText(items) {
    return (items || []).map(function (it) {
      var p = [it.text];
      if (it.kind === "number") p.push(("number " + (it.min != null ? it.min : "") + (it.max != null ? "-" + it.max : "") + " " + (it.unit || "")).trim());
      if (it.kind === "photo") p.push("photo"); if (it.kind === "text") p.push("text");
      if (it.photo && it.kind !== "photo") p.push("+photo"); if (it.expect === "no") p.push("expect no"); if (it.required === false) p.push("optional");
      return p.join(" | ");
    }).join("\n");
  }

  function fieldPlant(S, save) {
    var wrap = h("div", { class: "stack" });

    // ── Live plant data ──
    var P = copy(S.plant); P.mqtt = P.mqtt || {}; P.modbus = P.modbus || {};
    var mUrl = inp(P.mqtt.url, "mqtt://192.168.1.10:1883 or mqtts://broker:8883");
    var mUser = inp(P.mqtt.username, "user"), mPass = inp(P.mqtt.password, "password", "password");
    var mTopics = area(P.mqtt.topics, "plant/dg1/oil_temp = dg1.oil_temp\nplant/+/status\nfactory/line2/#", 4);
    var points = area(P.modbus.points, "dg1.oil_temp = 192.168.1.20:502 1 hr40 u16 0.1\ndg1.kw = 192.168.1.20:502 1 40100 f32\npump3.running = 192.168.1.31 2 co5", 5);
    var every = inp(P.modbus.every_s || 10, "10", "number"), gap = inp(P.min_interval_s || 10, "10", "number");
    var pstat = h("div", { class: "sub" }, "…"), checkOut = h("div", { class: "sub" });
    function plantStatus() {
      api("GET", "/api/plant/status").then(function (s) {
        var m = s.mqtt, b = s.modbus;
        pstat.textContent = "MQTT: " + (m.url ? m.status + (m.error ? " (" + m.error + ")" : "") + " · " + m.messages + " messages" + (m.last ? ", last " + when(m.last) : "") : "not set up") +
          " · Modbus: " + (b.points ? b.status + " · " + b.points + " points" + (b.last ? ", read " + when(b.last) : "") : "not set up") + " · " + s.values + " live values";
        var errs = Object.keys(b.errors || {});
        if (errs.length) pstat.append(h("div", { class: "warnline" }, errs.slice(0, 5).map(function (k) { return h("div", null, b.errors[k]); })));
      }).catch(function (e) { pstat.textContent = e.message; });
    }
    plantStatus();
    var live = h("div", { class: "ptable" });
    function loadLive() {
      api("GET", "/api/plant/live").then(function (rows) {
        live.textContent = "";
        if (!rows.length) { live.append(h("div", { class: "sub" }, "No readings yet.")); return; }
        rows.slice(0, 60).forEach(function (r) { live.append(h("div", { class: "rowi" }, h("b", { class: "grow" }, r.asset + "." + r.metric), h("span", null, String(r.value)), h("small", null, (r.source || "") + " · " + when(r.ts)))); });
      }).catch(function (e) { live.textContent = e.message; });
    }
    loadLive();

    var rulesBox = h("div", { class: "ptable" });
    var rId = inp("", "dg1_oil_hot"), rAsset = inp("", "dg1"), rMetric = inp("", "oil_temp"), rOp = sel(">", [[">", ">"], [">=", "≥"], ["<", "<"], ["<=", "≤"]]), rVal = inp("", "95", "number"), rFor = inp("", "60", "number"), rWf = inp("", "workflow id (optional)");
    function loadRules() {
      api("GET", "/api/telemetry/rules").then(function (rows) {
        rulesBox.textContent = "";
        if (!rows.length) rulesBox.append(h("div", { class: "sub" }, "No rules yet. Workers add them too (\"tell me if DG1 oil goes above 95\")."));
        rows.forEach(function (r) {
          var what = r.kind === "threshold" ? r.metric + " " + (r.op || ">") + " " + r.value + (r.for_s ? " for " + r.for_s + " s" : "") : r.kind === "state_change" ? r.metric + " " + r.from + " → " + r.to : r.metric + " rising " + r.per_min + "/min";
          rulesBox.append(h("div", { class: "rowi" }, h("span", { class: "chip " + (r.open ? "warn" : "ok") }, r.open ? "Open" : "Watching"),
            h("div", { class: "grow" }, h("b", null, r.asset + ": " + what), h("small", null, " " + r.id + (r.workflow_id ? " · runs " + r.workflow_id : " · opens a case") + (r.source === "site" ? " · site file" : ""))),
            r.source === "saved" ? h("button", { class: "copy", onclick: function () { api("DELETE", "/api/telemetry/rules/" + encodeURIComponent(r.id)).then(loadRules).catch(function (e) { toast(e.message, true); }); } }, "Remove") : null));
        });
      }).catch(function (e) { rulesBox.textContent = e.message; });
    }
    loadRules();

    wrap.append(h("div", { class: "panel" }, h("h2", null, "Live plant data"), pstat,
      h("div", { class: "sub" }, "Readings from PLCs, meters and gateways go into the same stream as other sensors: workers see them, and alert rules start workflows. Read-only: nothing here writes to a machine."),
      h("h3", null, "MQTT"),
      h("div", { class: "fgrid" }, field("Broker", mUrl), field("User", mUser), field("Password", mPass)),
      field("Topics", mTopics, "One per line. \"topic = asset.metric\" for a single value; a topic alone (wildcards + and # allowed) reads JSON payloads, one metric per key."),
      h("h3", null, "Modbus TCP"),
      field("Points", points, "asset.metric = host[:port] unit register [type] [scale]. Registers: hr10 / ir10 / co10 / di10, or 40011 / 30011 style. Types u16 s16 u32 s32 f32 (add sw for swapped words). RS485 devices: through a Modbus TCP gateway."),
      h("div", { class: "fgrid" }, field("Read every (seconds)", every), field("Send at most every (seconds)", gap, "Unchanged values are sent once a minute.")),
      checkOut,
      h("div", { class: "btns" },
        h("button", { class: "btn primary", onclick: function () {
          P.mqtt.url = mUrl.value.trim(); P.mqtt.username = mUser.value.trim(); P.mqtt.password = mPass.value; P.mqtt.topics = mTopics.value; P.modbus.points = points.value; P.modbus.every_s = Number(every.value) || 10; P.min_interval_s = Number(gap.value) || 10;
          save("plant", P); setTimeout(function () { plantStatus(); loadLive(); }, 4000);
        } }, "Save plant data"),
        h("button", { class: "btn", onclick: function () {
          api("POST", "/api/plant/check", { points: points.value, topics: mTopics.value }).then(function (r) {
            checkOut.textContent = r.points.points.length + " Modbus points and " + r.topics.length + " MQTT topics understood." + (r.points.errors.length ? " Fix: " + r.points.errors.join(" · ") : "");
          }).catch(function (e) { toast(e.message, true); });
        } }, "Check"),
        h("button", { class: "btn", onclick: function () { plantStatus(); loadLive(); } }, "Refresh"))),
      h("div", { class: "panel" }, h("h2", null, "Live values"), live),
      h("div", { class: "panel" }, h("h2", null, "Alert rules on readings"), rulesBox,
        h("div", { class: "fgrid" }, field("Rule id", rId), field("Asset", rAsset), field("Metric", rMetric), field("When", rOp), field("Value", rVal), field("Held for (s)", rFor), field("Workflow to run", rWf)),
        h("div", { class: "btns" }, h("button", { class: "btn", onclick: function () {
          if (!rId.value.trim() || !rAsset.value.trim() || !rMetric.value.trim() || rVal.value === "") { toast("Fill rule id, asset, metric and value", true); return; }
          api("PUT", "/api/telemetry/rules/" + encodeURIComponent(rId.value.trim()), { asset: rAsset.value.trim(), metric: rMetric.value.trim(), kind: "threshold", op: rOp.value, value: Number(rVal.value), for_s: rFor.value ? Number(rFor.value) : undefined, workflow_id: rWf.value.trim() || undefined })
            .then(function () { toast("Rule saved; it works now"); loadRules(); }).catch(function (e) { toast(e.message, true); });
        } }, "Add rule"))));

    // ── Checklists ──
    var clBox = h("div", { class: "ptable" }), runsBox = h("div", { class: "ptable" });
    var cName = inp("", "Forklift daily check"), cZone = inp("", "Zone (optional)");
    var cItems = area("", "Horn and lights work?\nForks free of cracks? | +photo\nHydraulic oil level | number 40-90 %\nLeak under the truck? | expect no\nPhoto of the dashboard | photo\nRemarks | text | optional", 6);
    var sendTo = inp("", "person from People"), sendCh = sel("whatsapp", [["whatsapp", "WhatsApp"], ["sms", "SMS"], ["telegram", "Telegram"], ["email", "Email"], ["slack", "Slack"], ["teams", "Teams"]]);
    var editing = null;
    function loadCl() {
      api("GET", "/api/field/checklists").then(function (rows) {
        clBox.textContent = "";
        if (!rows.length) clBox.append(h("div", { class: "sub" }, "No checklists yet. Make one below, or ask a worker: \"make a daily crane checklist\"."));
        rows.forEach(function (c) {
          clBox.append(h("div", { class: "rowi" }, h("div", { class: "grow" }, h("b", null, c.name), h("small", null, " " + c.items.length + " items" + (c.zone ? " · " + c.zone : ""))),
            h("button", { class: "copy", onclick: function () { editing = c.id; cName.value = c.name; cZone.value = c.zone || ""; cItems.value = itemsText(c.items); cName.focus(); } }, "Edit"),
            h("button", { class: "copy", onclick: function () {
              api("POST", "/api/field/checklists/send", { checklist: c.id, to: sendTo.value.trim() || undefined, channel: sendCh.value }).then(function (r) {
                if (r.sent && !r.sent.ok) toast("Link made but not sent: " + r.sent.error, true);
                else toast(r.sent ? "Sent to " + sendTo.value + " on " + r.sent.channel : "Link: " + r.link);
                loadRuns();
              }).catch(function (e) { toast(e.message, true); });
            } }, "Send"),
            h("button", { class: "copy", onclick: function () { api("DELETE", "/api/field/checklists/" + encodeURIComponent(c.id)).then(loadCl).catch(function (e) { toast(e.message, true); }); } }, "Delete")));
        });
      }).catch(function (e) { clBox.textContent = e.message; });
    }
    function loadRuns() {
      api("GET", "/api/field/runs?limit=15").then(function (rows) {
        runsBox.textContent = "";
        if (!rows.length) runsBox.append(h("div", { class: "sub" }, "Nothing sent yet."));
        rows.forEach(function (r) {
          var f = (r.findings || []).length;
          runsBox.append(h("div", { class: "rowi" }, h("span", { class: "chip " + (r.status === "done" ? (f ? "warn" : "ok") : "") }, r.status === "done" ? (f ? f + " finding" + (f > 1 ? "s" : "") : "All clear") : r.expired ? "Expired" : "Waiting"),
            h("div", { class: "grow" }, h("b", null, r.checklist), h("small", null, " " + (r.person || "anyone") + " · " + when(r.done_at || r.created_at)),
              f ? h("div", null, h("small", null, r.findings.map(function (x) { return x.text + ": " + x.answer; }).join(" · "))) : null)));
        });
      }).catch(function (e) { runsBox.textContent = e.message; });
    }
    loadCl(); loadRuns();
    wrap.append(h("div", { class: "panel" }, h("h2", null, "Checklists"),
      h("div", { class: "sub" }, "Inspections, permits and start-up checks filled on a phone link, with camera photos. A \"no\" or a number out of range is a finding: it starts the workflow for field / checklist_finding, or opens a case."),
      clBox, h("div", { class: "inline-add" }, field("Send to", sendTo), field("On", sendCh)),
      h("h3", null, "Recent"), runsBox,
      h("h3", null, "Make or change a checklist"),
      h("div", { class: "fgrid" }, field("Name", cName), field("Zone", cZone)),
      field("Items", cItems, "One per line. Add after |: number MIN-MAX UNIT, photo, +photo (yes/no with a photo), text, expect no, optional."),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        if (!cName.value.trim()) { toast("Give the checklist a name", true); return; }
        api("PUT", "/api/field/checklists", { id: editing || undefined, name: cName.value.trim(), zone: cZone.value.trim() || null, items: parseItems(cItems.value) })
          .then(function () { toast("Checklist saved"); editing = null; cName.value = ""; cZone.value = ""; cItems.value = ""; loadCl(); }).catch(function (e) { toast(e.message, true); });
      } }, "Save checklist"))));

    // ── Weather ──
    var F = copy(S.field); F.weather = F.weather || {};
    var wOn = check(!!F.weather.enabled, "Watch the site weather (free, Open-Meteo): heat stress, thunderstorms and strong wind become alerts");
    var wPlace = inp(F.weather.place, "Town, e.g. Jamnagar"), wLat = inp(F.weather.lat, "latitude"), wLon = inp(F.weather.lon, "longitude");
    var wFrom = sel(F.weather.heat_alert_from || "danger", [["caution", "Caution (27 °C heat index)"], ["extreme_caution", "Extreme caution (32 °C)"], ["danger", "Danger (41 °C)"], ["extreme_danger", "Extreme danger (54 °C)"], ["off", "No heat alerts"]]);
    var wGust = inp(F.weather.wind_gust_kmh || 45, "45", "number"), linkH = inp(F.link_hours || 24, "24", "number");
    var wNow = h("div", { class: "sub" });
    wrap.append(h("div", { class: "panel" }, h("h2", null, "Weather and heat stress"), wOn.el,
      h("div", { class: "fgrid" }, field("Site", wPlace, "Or latitude and longitude"), field("Latitude", wLat), field("Longitude", wLon), field("Heat alerts from", wFrom), field("Stop-lift wind gust (km/h)", wGust), field("Checklist links valid for (hours)", linkH)),
      h("div", { class: "sub" }, "Alerts: field / heat_stress, field / thunderstorm, field / high_wind (once per level per day). Weather is also kept as readings of site_weather."),
      wNow,
      h("div", { class: "btns" },
        h("button", { class: "btn primary", onclick: function () {
          F.weather.enabled = wOn.get(); F.weather.place = wPlace.value.trim(); F.weather.lat = wLat.value.trim(); F.weather.lon = wLon.value.trim(); F.weather.heat_alert_from = wFrom.value; F.weather.wind_gust_kmh = Number(wGust.value) || 45; F.link_hours = Number(linkH.value) || 24;
          save("field", F);
        } }, "Save"),
        h("button", { class: "btn", onclick: function () {
          wNow.textContent = "Checking…";
          api("GET", "/api/field/weather?fresh=1").then(function (w) {
            wNow.textContent = w.place + ": " + w.temp_c + " °C, humidity " + w.humidity + " %, heat index " + w.heat_index_c + " °C (" + w.heat.label + "). " + w.work_advice.join(" ") +
              (w.next_12h.peak_heat_index_c != null ? " Peak in 12 h: " + w.next_12h.peak_heat_index_c + " °C (" + w.next_12h.peak_band + ")." : "");
          }).catch(function (e) { wNow.textContent = e.message; });
        } }, "Weather now (save first)"))));

    // ── People systems ──
    var W = copy(S.workforce); W.attendance = W.attendance || {};
    var key = inp(W.attendance.secret, "at least 12 characters", "password");
    var hook = location.origin + "/hooks/attendance";
    var feed = inp(W.attendance.feed_url, "https://…/attendance-report.csv or JSON"), ftok = inp(W.attendance.token, "Bearer token or Zoho-oauthtoken …", "password");
    var fEvery = inp(W.attendance.every_min || 15, "15", "number"), grace = inp(W.attendance.grace_min || 20, "20", "number");
    var noShow = check(!!W.attendance.no_show_alerts, "Alert when people due on a shift have not punched in (people / no_show)");
    var cals = area(W.calendars, "Maintenance = https://calendar.google.com/calendar/ical/…/basic.ics\nHolidays = https://outlook.office365.com/owa/calendar/…/calendar.ics", 3);
    var wstat = h("div", { class: "sub" }, "…"), today = h("div", { class: "sub" });
    function wfStatus() {
      api("GET", "/api/workforce/status").then(function (s) {
        wstat.textContent = "Attendance: " + (s.attendance.webhook ? "webhook ready" : "no webhook key") + (s.attendance.report ? " · report link set" : "") + " · " + s.attendance.punches_24h + " punches in 24 h" +
          (s.attendance.last_punch ? ", last " + when(s.attendance.last_punch) : "") + " · Calendars: " + (s.calendars.join(", ") || "none");
      }).catch(function (e) { wstat.textContent = e.message; });
    }
    wfStatus();
    wrap.append(h("div", { class: "panel" }, h("h2", null, "People systems"), wstat,
      h("div", { class: "sub" }, "Attendance from any HRMS or biometric system: it posts punches to the webhook (Keka, Darwinbox, Zoho People, greytHR through their webhooks or Zoho Flow / Power Automate; eSSL or ZKTeco through their push bridge), or the platform reads a report link. Punches match People by employee ID, then mobile, then name. JSON or CSV with columns like employee_id, name, time, type (in/out), or date, check_in, check_out."),
      h("div", { class: "fgrid" }, field("Webhook key", key, "POST to " + hook + " with header x-afw-key"), field("Report link", feed), field("Report token", ftok), field("Read the report every (minutes)", fEvery), field("No-show grace (minutes)", grace)),
      noShow.el,
      field("iCal links", cals, "name = iCal link, one per line: any calendar server, also one on site. For Google and Outlook accounts, sign in instead: Settings → Integrations → Google Calendar or Outlook Calendar (needs the internet)."),
      today,
      h("div", { class: "btns" },
        h("button", { class: "btn primary", onclick: function () {
          W.attendance.secret = key.value; W.attendance.feed_url = feed.value.trim(); W.attendance.token = ftok.value; W.attendance.every_min = Number(fEvery.value) || 15; W.attendance.grace_min = Number(grace.value) || 20; W.attendance.no_show_alerts = noShow.get(); W.calendars = cals.value;
          save("workforce", W); setTimeout(wfStatus, 1500);
        } }, "Save"),
        h("button", { class: "btn", onclick: function () { var k = Array.from(crypto.getRandomValues(new Uint8Array(18))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""); key.type = "text"; key.value = k; } }, "New webhook key"),
        h("button", { class: "btn", onclick: function () {
          api("GET", "/api/workforce/today").then(function (t) {
            today.textContent = t.note || ("Today: " + t.present.length + " in (" + t.present.map(function (p) { return p.name + " " + p.in; }).join(", ") + ")" +
              (t.on_shift_not_in.length ? " · not in yet: " + t.on_shift_not_in.map(function (p) { return p.name; }).join(", ") : "") + (t.left.length ? " · left: " + t.left.length : ""));
          }).catch(function (e) { today.textContent = e.message; });
        } }, "Who is in today"))));
    return wrap;
  }

  window.AFWFieldPlant = { view: fieldPlant, parseItems: parseItems, itemsText: itemsText };
})();
