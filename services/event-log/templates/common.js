/* Shared helpers for every page. No network: data arrives in #afw-data. */
var AFW = window.AFW || {};
window.AFW = AFW;
AFW.data = JSON.parse(document.getElementById("afw-data").textContent || "{}");
(function applyTheme(t) {
  // Colours follow light/dark (chosen in the app, else the system). Only the font comes from site.json.
  var map = { font: "--font", mono: "--mono" };
  for (var k in t || {}) if (map[k]) document.documentElement.style.setProperty(map[k], t[k]);
  try { var m = localStorage.getItem("afw-theme"); if (m === "light" || m === "dark") document.documentElement.setAttribute("data-theme", m); } catch (e) {}
  window.addEventListener("storage", function (e) { if (e.key === "afw-theme") { if (e.newValue === "light" || e.newValue === "dark") document.documentElement.setAttribute("data-theme", e.newValue); else document.documentElement.removeAttribute("data-theme"); } });
})(AFW.data.theme);

AFW.h = function (tag, attrs) {
  var e = document.createElement(tag);
  for (var k in attrs || {}) {
    var v = attrs[k];
    if (v == null || v === false) continue;
    if (k === "style" && typeof v === "object") Object.assign(e.style, v);
    else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i];
    if (c == null || c === false) continue;
    if (Array.isArray(c)) c.forEach(function (x) { if (x != null && x !== false) e.append(x.nodeType ? x : String(x)); });
    else e.append(c.nodeType ? c : String(c));
  }
  return e;
};
AFW.ms = function (s) { return s ? new Date(s).getTime() : null; };
AFW.dur = function (sec) {
  if (sec == null || isNaN(sec)) return "—";
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + " s";
  var m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return m + " m" + (s ? " " + String(s).padStart(2, "0") + " s" : "");
  return Math.floor(m / 60) + " h " + (m % 60) + " m";
};
AFW.clock = function (sec) {
  if (sec == null) return "--:--";
  sec = Math.max(0, Math.floor(sec));
  return String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
};
AFW.time = function (s) { if (!s) return "—"; var d = new Date(s); return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }); };
AFW.shortId = function (id) { return id ? id.replace(/^EV-\d{8}-/, "EV-…-") : ""; };
/** Buttons talk to the worker; outside the app they just say what they would send. */
AFW.ask = function (text) {
  if (typeof window.askBot === "function") return window.askBot(text);
  if (window.parent && window.parent !== window) window.parent.postMessage({ type: "afw-ask", text: text }, "*");
  AFW.toast("Sent to worker: " + text);
};
AFW.toast = function (msg) {
  var t = AFW.h("div", { style: { position: "fixed", bottom: "24px", left: "50%", transform: "translateX(-50%)", background: "var(--toast)", color: "var(--on-toast)", padding: "12px 18px", borderRadius: "10px", fontSize: "16px", zIndex: 99 } }, msg);
  document.body.append(t); setTimeout(function () { t.remove(); }, 2600);
};
AFW.topbar = function (pageName, right) {
  var d = AFW.data;
  var b = d.brand, logo;
  if (b && b.logo_svg) { logo = AFW.h("div", { class: "logo-svg" }); logo.innerHTML = b.logo_svg; }
  return AFW.h("div", { class: "top" },
    logo || AFW.h("div", { class: "mark" }, AFW.h("i")),
    b && b.name ? AFW.h("span", { class: "brand2" }, AFW.h("b", null, b.name), AFW.h("small", null, b.tagline || d.product || "")) : AFW.h("span", { class: "brand" }, d.product || "AI Frontline Worker"),
    AFW.h("span", { class: "crumb" }, "/ ", AFW.h("b", null, (d.site && d.site.name) || ""), " / ", pageName),
    AFW.h("div", { class: "live" }, right || [AFW.h("span", { class: "dot" }), "Saved " + AFW.time(d.saved_at)]));
};
