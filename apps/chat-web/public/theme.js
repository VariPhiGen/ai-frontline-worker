/* Light or dark: the person's choice (saved in this browser), else the system setting. Loaded first to avoid a flash. */
(function () {
  var KEY = "afw-theme";
  function get() { try { return localStorage.getItem(KEY) || "auto"; } catch (e) { return "auto"; } }
  function apply(m, root) {
    root = root || document.documentElement;
    if (m === "light" || m === "dark") root.setAttribute("data-theme", m); else root.removeAttribute("data-theme");
  }
  apply(get());
  window.AFWTheme = {
    get: get,
    set: function (m) {
      try { if (m === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, m); } catch (e) {}
      apply(m);
      Array.prototype.forEach.call(document.querySelectorAll("iframe"), function (f) { try { apply(m, f.contentDocument.documentElement); } catch (e) {} });
    }
  };
  // One colour per worker, the same in the app and the Live view. No blue.
  var FIXED = { brain: "#BE0FCD", manager: "#3F3F46", conveyor: "#E8590C", lone: "#2B8A3E", followup: "#C2255C" };
  var PALETTE = ["#E8590C", "#2B8A3E", "#C2255C", "#8B5E34", "#5C940D", "#862E9C", "#D9480F", "#A61E4D", "#6B6B00", "#495057", "#B35C00", "#2F6B3F"];
  window.AFWColor = function (w) {
    var id = String((w && (w.id || w)) || "");
    if (w && w.color) return w.color;
    if (FIXED[id]) return FIXED[id];
    var n = 0; for (var i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0;
    return PALETTE[n % PALETTE.length];
  };
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(e.newValue || "auto"); });
})();
