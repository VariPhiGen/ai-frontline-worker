(function () {
  var f = document.getElementById("f"), err = document.getElementById("err"), first = false;
  fetch("/api/auth/state").then(function (r) { return r.json(); }).then(function (s) {
    if (s.signed_in || !s.login) { location.href = "/"; return; }
    if (!s.engine) { err.textContent = "The worker engine is starting. Try again in a moment."; }
    if (s.needs_first_admin) {
      first = true;
      document.getElementById("title").textContent = "Create the first admin";
      document.getElementById("lead").textContent = "No accounts yet. This account can add others in Settings.";
      document.getElementById("name-f").hidden = false;
      f.password.setAttribute("autocomplete", "new-password");
      f.password.setAttribute("minlength", "8");
      document.getElementById("go").textContent = "Create admin";
    }
  });
  f.onsubmit = function (e) {
    e.preventDefault(); err.textContent = "";
    var body = { username: f.username.value.trim(), password: f.password.value, name: f.name.value.trim() || undefined };
    fetch(first ? "/api/auth/first-admin" : "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); location.href = "/"; }); })
      .catch(function (x) { err.textContent = x.message; });
  };
})();
