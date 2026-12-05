/*
 * Layered layout for a workflow spec. Runs inside the page (no libraries,
 * no network) and in tests. Steps go left to right by longest path from the
 * trigger; each step sits in its module's lane; clashes move right.
 */
(function (root) {
  function layout(spec, lanesIn) {
    var steps = spec.steps || [], edges = spec.edges || [];
    var ids = steps.map(function (s) { return s.id; });
    var byId = {}; steps.forEach(function (s) { byId[s.id] = s; });

    // 1. Lanes: configured order first, then any module not listed.
    var lanes = (lanesIn || []).map(function (l) { return { id: l.id, name: l.name }; });
    var laneIdx = {}; lanes.forEach(function (l, i) { laneIdx[l.id] = i; });
    steps.forEach(function (s) {
      var key = s.lane || s.module || "brain";
      if (laneIdx[key] === undefined) { laneIdx[key] = lanes.length; lanes.push({ id: key, name: key === "brain" ? "Brain" : key.replace(/_/g, " ") }); }
    });

    // 2. Columns: longest path from the entry (cycles cut by a visit limit).
    var incoming = {}; ids.forEach(function (id) { incoming[id] = []; });
    edges.forEach(function (e) { if (incoming[e.to]) incoming[e.to].push(e.from); });
    var col = {};
    ids.forEach(function (id) { col[id] = incoming[id].length ? -1 : 0; });
    for (var pass = 0; pass < ids.length + 1; pass++) {
      var changed = false;
      edges.forEach(function (e) {
        if (col[e.from] >= 0 && col[e.to] < col[e.from] + 1 && col[e.from] + 1 <= ids.length) { col[e.to] = col[e.from] + 1; changed = true; }
      });
      if (!changed) break;
    }
    ids.forEach(function (id) { if (col[id] < 0) col[id] = 0; });

    // 3. Clashes: same lane and column → move right, then keep successors after.
    var order = ids.slice().sort(function (a, b) { return col[a] - col[b] || ids.indexOf(a) - ids.indexOf(b); });
    for (var round = 0; round < 4; round++) {
      var taken = {};
      order.forEach(function (id) {
        var ln = laneIdx[byId[id].lane || byId[id].module || "brain"];
        while (taken[ln + ":" + col[id]]) col[id]++;
        taken[ln + ":" + col[id]] = true;
      });
      var moved = false;
      edges.forEach(function (e) {
        if (col[e.to] <= col[e.from] && !isBack(e)) { col[e.to] = col[e.from] + 1; moved = true; }
      });
      if (!moved) break;
      order.sort(function (a, b) { return col[a] - col[b]; });
    }
    function isBack(e) { return reaches(e.to, e.from); }
    function reaches(a, b) {
      var seen = {}, q = [a];
      while (q.length) { var x = q.shift(); if (x === b) return true; if (seen[x]) continue; seen[x] = 1; edges.forEach(function (e) { if (e.from === x) q.push(e.to); }); }
      return false;
    }

    // 4. Drop lanes nobody uses, keep the order.
    var used = {}; steps.forEach(function (s) { used[laneIdx[s.lane || s.module || "brain"]] = true; });
    var keep = [], remap = {};
    lanes.forEach(function (l, i) { if (used[i]) { remap[i] = keep.length; keep.push(l); } });
    var nodes = {};
    steps.forEach(function (s) { nodes[s.id] = { col: col[s.id], lane: remap[laneIdx[s.lane || s.module || "brain"]] }; });
    var cols = 0; ids.forEach(function (id) { cols = Math.max(cols, col[id] + 1); });
    return { lanes: keep, nodes: nodes, cols: cols };
  }
  root.AFWLayout = layout;
  if (typeof module !== "undefined" && module.exports) module.exports = layout;
})(typeof window !== "undefined" ? window : globalThis);
