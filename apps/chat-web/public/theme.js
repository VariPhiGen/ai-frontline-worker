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
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(e.newValue || "auto"); });
})();
