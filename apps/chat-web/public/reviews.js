/* Reviews: alerts the model was not sure about. A person's answer trains the model; the threshold moves with it. */
(function () {
  var U = function () { return window.AFWUI; };
  var h = function () { return U().h.apply(null, arguments); };
  var api = function (m, p, b) { return U().api(m, p, b); };
  var root = document.getElementById("reviews"), timer = null, last = null;

  function pct(x) { return x == null ? "—" : x + "%"; }
  function spark(m) {
    // Threshold over time: fewer reviews needed as it goes down.
    var pts = [{ to: m.start_threshold }].concat(m.history || []).map(function (x) { return x.to; });
    if (pts.length < 2) pts.push(m.threshold);
    var W = 220, H = 56, min = 0.5, max = 1;
    var d = pts.map(function (v, i) { return (i ? "L" : "M") + (i * W / (pts.length - 1)).toFixed(1) + "," + (H - (v - min) / (max - min) * H).toFixed(1); }).join(" ");
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 " + W + " " + H); svg.setAttribute("class", "spark");
    svg.innerHTML = '<path d="' + d + '" fill="none" style="stroke:var(--accent)" stroke-width="2.5"/>';
    return svg;
  }

  function render(reviews, models) {
    root.textContent = "";
    var pending = reviews.filter(function (r) { return r.status === "pending"; });
    var done = reviews.filter(function (r) { return r.status !== "pending"; }).slice(0, 12);
    root.append.apply(root, [
      h("div", null, h("h1", null, "Reviews"), h("p", { class: "lead" }, "When the model is not sure, a person decides. Every answer goes back to model training, and the threshold moves, so more alerts are handled automatically over time.")),
      models.length ? h("div", { class: "grid4" }, models.map(function (m) {
        return h("div", { class: "panel" }, h("b", null, m.model),
          h("div", { class: "mrow" }, h("span", null, "Automatic"), h("b", null, pct(m.automation_pct))),
          h("div", { class: "mrow" }, h("span", null, "Threshold"), h("b", null, m.threshold + (m.threshold < m.start_threshold ? " ↓" : ""))),
          h("div", { class: "mrow" }, h("span", null, "People agreed"), h("b", null, pct(m.precision_pct))),
          spark(m), h("small", { class: "muted" }, m.alerts + " alerts in 30 days · " + m.reviewed + " checked by people"));
      })) : null,
      h("div", { class: "panel" }, h("h2", null, pending.length ? "Waiting for you (" + pending.length + ")" : "Nothing waiting"),
        pending.length ? h("div", { class: "rvlist" }, pending.map(card)) : h("small", { class: "muted" }, "New reviews appear here, and the Live view shows them too.")),
      done.length ? h("div", { class: "panel" }, h("h2", null, "Answered"), h("div", { class: "rows" }, done.map(function (r) {
        return h("div", { class: "rowi" }, h("span", { class: "chip" }, r.verdict === "confirmed" ? "Real" : r.verdict === "false_alarm" ? "False alarm" : r.status),
          h("div", { class: "grow" }, h("b", null, r.id + " "), h("small", { class: "mono" }, r.event_id + " · score " + r.score), h("br"), h("small", null, (r.decided_by ? "by " + r.decided_by : "") + (r.note ? " · " + r.note : ""))));
      }))) : null].filter(Boolean));
  }

  function card(r) {
    var note = h("input", { type: "text", placeholder: "What did you see? (goes to model training)" });
    var img = h("img", { class: "rvimg", alt: "Camera still", src: "/api/reviews/" + encodeURIComponent(r.id) + "/image" });
    img.onerror = function () { img.replaceWith(h("div", { class: "rvimg none" }, "No still from camera " + (r.camera || ""))); };
    var foot = h("div", { class: "btns" });
    function decide(v) {
      return function () {
        Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = true; });
        api("POST", "/api/reviews/" + encodeURIComponent(r.id), { verdict: v, note: note.value.trim() || undefined }).then(function (x) {
          U().toast((v === "confirmed" ? "Confirmed" : "Marked false alarm") + " · sent to model training" + (x.threshold_changed ? " · threshold now " + x.threshold : ""));
          refresh(true);
        }).catch(function (e) { U().toast(e.message, true); Array.prototype.forEach.call(foot.querySelectorAll("button"), function (b) { b.disabled = false; }); });
      };
    }
    foot.append(h("button", { class: "btn primary", onclick: decide("confirmed") }, "Yes, it's real"), h("button", { class: "btn", onclick: decide("false_alarm") }, "False alarm"));
    return h("div", { class: "rv" }, img,
      h("div", { class: "rvb" },
        h("div", { class: "ch2" }, h("span", { class: "mono" }, r.id + " · " + (r.event_id || "")), h("span", { class: "chip" }, "score " + r.score + " / needs " + r.threshold)),
        h("b", { class: "rvq" }, r.question || "Is this alert real?"),
        h("small", { class: "muted" }, (r.reason || "") + (r.zone ? " · zone " + r.zone : "") + (r.camera ? " · camera " + r.camera : "")),
        note, foot,
        r.event_id ? h("button", { class: "linkbtn", onclick: function () { U().details("control_room", r.event_id); } }, "Open the job") : null));
  }

  function refresh(force) {
    Promise.all([api("GET", "/api/reviews"), api("GET", "/api/models").catch(function () { return []; })]).then(function (x) {
      var k = JSON.stringify(x);
      if (force || k !== last) { last = k; if (!root.contains(document.activeElement) || force) render(x[0], x[1]); }
    }).catch(function (e) { root.textContent = e.message; });
  }
  window.AFWReviews = {
    open: function () { last = null; refresh(true); clearInterval(timer); timer = setInterval(refresh, 4000); },
    stop: function () { clearInterval(timer); timer = null; }
  };
})();
