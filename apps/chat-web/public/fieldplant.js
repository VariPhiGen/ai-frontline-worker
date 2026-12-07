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
    P.opcua = P.opcua || {}; P.bacnet = P.bacnet || {};
    var opc = area(P.opcua.points, "boiler1.temp = opc.tcp://192.168.1.50:4840 ns=2;s=Boiler1.Temp\nline3.speed = opc.tcp://192.168.1.50:4840 ns=3;i=1023 0.01", 3);
    var oUser = inp(P.opcua.username, "user (optional)"), oPass = inp(P.opcua.password, "password", "password");
    var oMode = sel(P.opcua.security_mode || "None", [["None", "No security"], ["Sign", "Sign"], ["SignAndEncrypt", "Sign and encrypt"]]);
    var bac = area(P.bacnet.points, "ahu1.supply_temp = 192.168.1.60 ai:3\nfire_panel.alarm = 192.168.1.61 bi:1", 3);
    var every = inp(P.modbus.every_s || 10, "10", "number"), gap = inp(P.min_interval_s || 10, "10", "number");
    var pstat = h("div", { class: "sub" }, "…"), checkOut = h("div", { class: "sub" });
    function plantStatus() {
      api("GET", "/api/plant/status").then(function (s) {
        var m = s.mqtt;
        function one(label, b) { return label + ": " + (b && b.points ? b.status + " · " + b.points + " points" + (b.last ? ", read " + when(b.last) : "") : "not set up"); }
        pstat.textContent = "MQTT: " + (m.url ? m.status + (m.error ? " (" + m.error + ")" : "") + " · " + m.messages + " messages" + (m.last ? ", last " + when(m.last) : "") : "not set up") +
          " · " + one("Modbus", s.modbus) + " · " + one("OPC UA", s.opcua) + " · " + one("BACnet", s.bacnet) + " · " + s.values + " live values";
        var errs = [];
        ["modbus", "opcua", "bacnet"].forEach(function (k) { var e = (s[k] && s[k].errors) || {}; Object.keys(e).forEach(function (x) { errs.push(e[x]); }); });
        if (errs.length) pstat.append(h("div", { class: "warnline" }, errs.slice(0, 6).map(function (t) { return h("div", null, t); })));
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
      h("h3", null, "OPC UA"),
      field("Nodes", opc, "asset.metric = opc.tcp://host:4840 NodeId [scale]. NodeIds as in UaExpert, e.g. ns=2;s=Boiler1.Temp or ns=3;i=1023. Siemens S7-1500, Rockwell (via Kepware), Schneider, Ignition and most SCADA serve OPC UA."),
      h("div", { class: "fgrid" }, field("User", oUser), field("Password", oPass), field("Security", oMode)),
      h("h3", null, "BACnet/IP"),
      field("Objects", bac, "asset.metric = host[:47808] type:instance [scale]. Types ai ao av bi bo bv msi mso msv. Building systems, chillers, AHUs and fire panels with BACnet."),
      h("div", { class: "fgrid" }, field("Read every (seconds)", every), field("Send at most every (seconds)", gap, "Unchanged values are sent once a minute.")),
      checkOut,
      h("div", { class: "btns" },
        h("button", { class: "btn primary", onclick: function () {
          P.mqtt.url = mUrl.value.trim(); P.mqtt.username = mUser.value.trim(); P.mqtt.password = mPass.value; P.mqtt.topics = mTopics.value; P.modbus.points = points.value; P.modbus.every_s = Number(every.value) || 10; P.min_interval_s = Number(gap.value) || 10;
          P.opcua.points = opc.value; P.opcua.username = oUser.value.trim(); P.opcua.password = oPass.value; P.opcua.security_mode = oMode.value; P.opcua.security_policy = oMode.value === "None" ? "None" : "Basic256Sha256"; P.bacnet.points = bac.value;
          save("plant", P); setTimeout(function () { plantStatus(); loadLive(); }, 4000);
        } }, "Save plant data"),
        h("button", { class: "btn", onclick: function () {
          api("POST", "/api/plant/check", { points: points.value, topics: mTopics.value, opcua: opc.value, bacnet: bac.value }).then(function (r) {
            var errs = r.points.errors.concat(r.opcua.errors, r.bacnet.errors);
            checkOut.textContent = r.topics.length + " MQTT topics, " + r.points.points.length + " Modbus points, " + r.opcua.points.length + " OPC UA nodes and " + r.bacnet.points.length + " BACnet objects understood." + (errs.length ? " Fix: " + errs.join(" · ") : "");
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
    // ── Maintenance system ──
    var M = copy(S.maintenance);
    var mSys = sel(M.system || "off", [["off", "None: work orders stay on the platform"], ["maximo", "IBM Maximo"], ["upkeep", "UpKeep"], ["sap_pm", "SAP PM (maintenance notifications)"], ["rest", "Any maintenance system (REST)"]]);
    var mIn = { url: inp(M.url, "https://maximo.company.com"), api_key: inp(M.api_key, "API key or token", "password"), site: inp(M.site, "Maximo site ID"), username: inp(M.username, "SAP user"), password: inp(M.password, "SAP password", "password"), notification_type: inp(M.notification_type || "M1", "M1") };
    var mHelp = h("div", { class: "sub" }), mRows = h("div", { class: "fgrid" }), mOut = h("div", { class: "sub" }), woBox = h("div", { class: "ptable" });
    var NEED = { maximo: ["url", "api_key", "site"], upkeep: ["api_key"], sap_pm: ["url", "username", "password", "notification_type"], rest: ["url", "api_key"], off: [] };
    var LBL = { url: "Address", api_key: "API key / token", site: "Site", username: "User", password: "Password", notification_type: "Notification type" };
    var HELP = { off: "Workflows and workers raise work orders on the platform; connect a system to raise them there too.", maximo: "Maximo Manage REST API: an API key (Administration → API Keys), the address and the site ID. Status is read back every few minutes.", upkeep: "An UpKeep session token.", sap_pm: "S/4HANA API_MAINTNOTIFICATION: a technical user; M1 = malfunction report.", rest: "Work orders are POSTed as JSON to the address; GET address/<id> gives the status." };
    function mDraw() { mRows.textContent = ""; (NEED[mSys.value] || []).forEach(function (k) { mRows.append(field(LBL[k], mIn[k])); }); mHelp.textContent = HELP[mSys.value]; }
    mSys.addEventListener("change", mDraw); mDraw();
    function mCollect() { var o = { system: mSys.value }; Object.keys(mIn).forEach(function (k) { o[k] = mIn[k].value.trim(); }); return o; }
    function loadWo() {
      api("GET", "/api/maintenance/orders?limit=10").then(function (rows) {
        woBox.textContent = "";
        if (!rows.length) woBox.append(h("div", { class: "sub" }, "No work orders yet."));
        rows.forEach(function (w) { woBox.append(h("div", { class: "rowi" }, h("span", { class: "chip " + (w.status === "done" ? "ok" : w.ext_error ? "warn" : "") }, w.status.replace("_", " ")), h("div", { class: "grow" }, h("b", null, w.id + " · " + w.title), h("small", null, " " + (w.priority) + (w.asset ? " · " + w.asset : "") + (w.ext_ref ? " · " + w.system + " " + w.ext_ref + (w.ext_status ? " (" + w.ext_status + ")" : "") : w.ext_error ? " · not sent yet: " + w.ext_error : "") + " · " + when(w.created_at))))); });
      }).catch(function (e) { woBox.textContent = e.message; });
    }
    loadWo();
    wrap.append(h("div", { class: "panel" }, h("h2", null, "Maintenance work orders"), field("Maintenance system", mSys), mHelp, mRows, mOut,
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () { save("maintenance", mCollect()); } }, "Save"),
        h("button", { class: "btn", onclick: function () { mOut.textContent = "Checking…"; api("POST", "/api/maintenance/test", mCollect()).then(function (r) { mOut.textContent = r.note; }).catch(function (e) { mOut.textContent = e.message; }); } }, "Test")),
      h("h3", null, "Recent"), woBox));

    // ── Safety: who is where, mustering, safety devices, incidents ──
    var Z = copy(S.safety_site);
    var zKey = inp(Z.secret, "at least 12 characters", "password"), gates = inp(Z.gate_zones, "e.g. Main gate, Gate 2"), asm = inp(Z.assembly_zones, "e.g. Assembly A, Assembly B");
    var auto = check(!!Z.auto_muster, "Start a muster by itself on a fire, smoke, gas leak or evacuation alarm");
    var scope = sel(Z.muster_scope || "site", [["site", "Everyone on site"], ["zone", "Only the alarm's zone"]]), mins = inp(Z.muster_minutes || 30, "30", "number");
    var onsite = h("div", { class: "sub" }), roll = h("div", { class: "sub" }), reason = inp("", "Reason, e.g. Fire drill");
    function loadOnsite() { api("GET", "/api/safety/onsite").then(function (r) { onsite.textContent = r.count + " on site (" + r.basis + "): " + r.people.slice(0, 20).map(function (p) { return p.name + (p.zone ? " · " + p.zone : ""); }).join(", "); }).catch(function (e) { onsite.textContent = e.message; }); }
    function loadRoll() { api("GET", "/api/safety/muster").then(function (m) { roll.textContent = (m.status === "open" ? "RUNNING " : "Last ") + m.id + " (" + (m.reason || "") + "): " + m.safe.length + " safe, " + m.need_help.length + " need help" + (m.need_help.length ? " (" + m.need_help.join(", ") + ")" : "") + ", " + m.missing.length + " missing" + (m.missing.length ? " (" + m.missing.join(", ") + ")" : ""); }).catch(function () { roll.textContent = "No muster has run."; }); }
    loadOnsite(); loadRoll();
    var I = copy(S.incidents);
    var fUrl = inp(I.forward_url, "https://ehs.company.com/api/incidents (optional)"), fTok = inp(I.token, "token", "password"), fNot = inp(I.notify, "e.g. ehs_head, ops_head");
    var incBox = h("div", { class: "sub" });
    api("GET", "/api/incidents?since=30d").then(function (r) { incBox.textContent = r.incidents.length ? "Last 30 days: " + Object.keys(r.counts).map(function (k) { return r.counts[k] + " " + k.replace("_", " "); }).join(", ") : "No incidents reported in the last 30 days."; }).catch(function () {});
    var base = location.origin;
    wrap.append(h("div", { class: "panel" }, h("h2", null, "Safety: who is where and mustering"),
      h("div", { class: "sub" }, "Badge readers (Matrix COSEC, ZKTeco, HID, Honeywell…), location tags (UWB or Bluetooth) and safety devices (gas detectors, man-down wearables, SOS buttons) post events to the platform with the key below. Their bridges or the vendor's webhook/HTTP push send JSON or CSV."),
      h("div", { class: "fgrid" }, field("Key", zKey, "Header x-afw-key, or ?key="), field("Gate readers", gates, "An exit badged here means the person left the site"), field("Assembly points", asm, "A badge here during a muster marks the person safe")),
      h("small", { class: "muted" }, "Badges and tags: " + base + "/hooks/access, " + base + "/hooks/location · Safety devices: " + base + "/hooks/safety-device. A gas alarm, man down or SOS becomes an alert (wearable / gas_alarm, man_down, sos): its workflow runs, or a case opens."),
      auto.el, h("div", { class: "fgrid" }, field("Muster", scope), field("Roll call lasts (minutes)", mins)),
      onsite, roll,
      h("div", { class: "inline-add" }, reason, h("button", { class: "btn", onclick: function () {
        if (!confirm("Start a muster now? Everyone on site is asked if they are safe and the PA announces it.")) return;
        api("POST", "/api/safety/muster", { reason: reason.value.trim() || "Emergency" }).then(function () { toast("Muster started"); loadRoll(); }).catch(function (e) { toast(e.message, true); });
      } }, "Start muster"), h("button", { class: "btn", onclick: function () { api("POST", "/api/safety/muster/end", { note: "ended in Settings" }).then(function (r) { toast(r.summary); loadRoll(); }).catch(function (e) { toast(e.message, true); }); } }, "End muster"),
        h("button", { class: "btn", onclick: function () { loadOnsite(); loadRoll(); } }, "Refresh")),
      h("h3", null, "Incident reports"), incBox,
      h("div", { class: "fgrid" }, field("Send to the EHS system", fUrl, "Intelex, Sphera, Cority or your own: JSON is POSTed here"), field("Its token", fTok), field("Tell for high and critical", fNot, "Roles or names from People")),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () {
        Z.secret = zKey.value; Z.gate_zones = gates.value; Z.assembly_zones = asm.value; Z.auto_muster = auto.get(); Z.muster_scope = scope.value; Z.muster_minutes = Number(mins.value) || 30;
        save("safety_site", Z); I.forward_url = fUrl.value.trim(); I.token = fTok.value; I.notify = fNot.value.trim(); save("incidents", I);
      } }, "Save"), h("button", { class: "btn", onclick: function () { var k = Array.from(crypto.getRandomValues(new Uint8Array(18))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""); zKey.type = "text"; zKey.value = k; } }, "New key"))));

    // ── Plant history and SOP sync ──
    var HS = copy(S.historian);
    var hSys = sel(HS.system || "platform", [["platform", "The platform's own readings"], ["pi", "AVEVA PI (PI Web API)"], ["influx", "InfluxDB 2"]]);
    var hIn = { url: inp(HS.url, "https://pi-server/piwebapi or http://influx:8086"), server: inp(HS.server, "PI Data Archive name"), username: inp(HS.username, "user"), password: inp(HS.password, "password", "password"), token: inp(HS.token, "token", "password"), org: inp(HS.org, "org"), bucket: inp(HS.bucket, "bucket") };
    var HN = { platform: [], pi: ["url", "server", "username", "password"], influx: ["url", "token", "org", "bucket"] };
    var hRows = h("div", { class: "fgrid" }), hOut = h("div", { class: "sub" }), hTag = inp("", "tag, e.g. dg1.oil_temp"), sOut = h("div", { class: "sub" });
    function hDraw() { hRows.textContent = ""; HN[hSys.value].forEach(function (k) { hRows.append(field(k.replace("_", " "), hIn[k])); }); }
    hSys.addEventListener("change", hDraw); hDraw();
    function hCollect() { var o = { system: hSys.value }; Object.keys(hIn).forEach(function (k) { o[k] = hIn[k].value.trim(); }); return o; }
    wrap.append(h("div", { class: "panel" }, h("h2", null, "Plant history"),
      h("div", { class: "sub" }, "Workers answer \"was DG1 running hot last week?\" from the site historian, or from the platform's own readings."),
      field("History from", hSys), hRows, hOut,
      h("div", { class: "inline-add" }, hTag, h("button", { class: "btn", onclick: function () { hOut.textContent = "…"; api("GET", "/api/history?from=24h&tag=" + encodeURIComponent(hTag.value.trim())).then(function (r) { hOut.textContent = r.tag + " (" + r.source + "), 24 h: " + r.count + " values" + (r.max != null ? ", min " + r.min + ", max " + r.max + ", avg " + r.avg : ""); }).catch(function (e) { hOut.textContent = e.message; }); } }, "Last 24 h")),
      h("div", { class: "btns" }, h("button", { class: "btn primary", onclick: function () { save("historian", hCollect()); } }, "Save"),
        h("button", { class: "btn", onclick: function () { api("POST", "/api/history/test", hCollect()).then(function (r) { hOut.textContent = r.note; }).catch(function (e) { hOut.textContent = e.message; }); } }, "Test"))),
      h("div", { class: "panel" }, h("h2", null, "SOPs from SharePoint or Google Drive"),
        h("div", { class: "sub" }, "Connect the card \"SOPs from SharePoint or OneDrive\" or \"SOPs from Google Drive\" in Settings → Integrations and give it the folder. New and changed files are read into Enterprise knowledge every hour; removed files are taken out. Needs the internet; on air-gapped sites upload SOPs in Enterprise knowledge."),
        sOut, h("div", { class: "btns" }, h("button", { class: "btn", onclick: function () { sOut.textContent = "Syncing…"; api("POST", "/api/knowledge/sync").then(function (r) { sOut.textContent = r.length ? r.map(function (x) { return x.source + ": " + x.added + " added, " + x.updated + " updated, " + x.removed + " removed" + (x.error ? " (" + x.error + ")" : "") + (x.skipped.length ? "; skipped " + x.skipped.join(", ") : ""); }).join(" · ") : "No SOP folder is connected."; }).catch(function (e) { sOut.textContent = e.message; }); } }, "Sync now"))));
    return wrap;
  }

  window.AFWFieldPlant = { view: fieldPlant, parseItems: parseItems, itemsText: itemsText };
})();
