// Plant history (AVEVA PI Web API, InfluxDB, or the platform's own readings), SOPs synced from
// SharePoint / OneDrive and Google Drive into Enterprise knowledge, and safety incident reports.
import { activity } from "./db.mjs";
import { el } from "./clients.mjs";
import { restSignIn } from "./oauth.mjs";

const iso = (x) => (x ? new Date(x).toISOString() : null);
/** "7d", "24h", "90m", a date, or nothing (default) → Date. */
export function rel(x, dflt) {
  if (!x) return dflt;
  const m = String(x).trim().match(/^-?(\d+)\s*(m|min|h|d|w)$/i);
  if (m) return new Date(Date.now() - Number(m[1]) * { m: 6e4, min: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2].toLowerCase()]);
  const d = new Date(x);
  return isNaN(d) ? dflt : d;
}
/** Min, max, average, first and last, and at most n points evenly spread. */
export function summarize(points, n = 120) {
  const nums = points.filter((p) => typeof p.value === "number" && isFinite(p.value));
  const v = nums.map((p) => p.value);
  const step = Math.max(1, Math.ceil(points.length / n));
  return {
    count: points.length,
    ...(v.length ? { min: Math.min(...v), max: Math.max(...v), avg: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000, max_at: nums[v.indexOf(Math.max(...v))]?.ts, min_at: nums[v.indexOf(Math.min(...v))]?.ts } : {}),
    first: points[0] ?? null, last: points.at(-1) ?? null,
    points: points.filter((_, i) => i % step === 0).slice(0, n)
  };
}
/** InfluxDB annotated CSV → rows of objects. */
export function influxCsv(text) {
  const rows = []; let head = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) { head = null; continue; }
    if (line.startsWith("#")) continue;
    const cells = line.split(",");
    if (!head) { head = cells; continue; }
    rows.push(Object.fromEntries(head.map((h, i) => [h, cells[i]])));
  }
  return rows;
}

export class Records {
  constructor(ctx) { this.ctx = ctx; }
  async cfg(k) { return (await this.ctx.settings.get())[k] ?? {}; }

  // ── History ──
  /** One tag's history: from the site historian when one is connected, else from the platform's own readings ("asset.metric"). */
  async history({ tag, from, to, every }) {
    if (!tag) throw Object.assign(new Error("which tag? e.g. dg1.oil_temp, or a historian tag name"), { status: 422 });
    const start = rel(from, new Date(Date.now() - 864e5)), end = rel(to, new Date());
    const h = await this.cfg("historian");
    let points, source;
    if (h.system === "pi" && h.url) { points = await this.piHistory(h, tag, start, end); source = "AVEVA PI"; }
    else if (h.system === "influx" && h.url) { points = await this.influxHistory(h, tag, start, end, every); source = "InfluxDB"; }
    if (!points) {
      const [asset, ...m] = String(tag).split(".");
      const rows = await el(`/api/telemetry/${encodeURIComponent(asset)}?${new URLSearchParams({ ...(m.length ? { metric: m.join(".") } : {}), since: start.toISOString(), until: end.toISOString(), limit: "1000" })}`);
      points = rows.reverse().map((r) => ({ ts: iso(r.ts), value: isNaN(Number(r.value)) ? r.value : Number(r.value), ...(m.length ? {} : { metric: r.metric }) }));
      source = "platform readings";
    }
    return { tag, from: start.toISOString(), to: end.toISOString(), source, ...summarize(points) };
  }

  async piHistory(h, tag, start, end) {
    const base = String(h.url).replace(/\/$/, "");
    const auth = h.username ? { authorization: `Basic ${Buffer.from(`${h.username}:${h.password}`).toString("base64")}` } : h.token ? { authorization: `Bearer ${h.token}` } : {};
    const get = async (u) => {
      const r = await fetch(u, { headers: { accept: "application/json", ...auth }, signal: AbortSignal.timeout(20000) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(`PI Web API ${r.status}: ${d.Errors?.join("; ") ?? d.Message ?? ""}`), { status: 502 });
      return d;
    };
    const path = String(tag).startsWith("\\\\") ? tag : `\\\\${h.server}\\${tag}`;
    const pt = await get(`${base}/points?${new URLSearchParams({ path })}`);
    const d = await get(`${base}/streams/${encodeURIComponent(pt.WebId)}/recorded?${new URLSearchParams({ startTime: start.toISOString(), endTime: end.toISOString(), maxCount: "5000" })}`);
    return (d.Items ?? []).filter((x) => x.Good !== false).map((x) => ({ ts: iso(x.Timestamp), value: typeof x.Value === "object" && x.Value !== null ? x.Value.Name ?? x.Value.Value : x.Value }));
  }

  async influxHistory(h, tag, start, end, every) {
    // tag: measurement.field, or measurement,tagkey=value.field
    const [left, field] = [String(tag).slice(0, String(tag).lastIndexOf(".")), String(tag).slice(String(tag).lastIndexOf(".") + 1)];
    if (!left || !field) throw Object.assign(new Error("for InfluxDB write the tag as measurement.field, or measurement,host=dg1.field"), { status: 422 });
    const [meas, ...tags] = left.split(",");
    const q = (s) => JSON.stringify(String(s));
    const filters = [`r._measurement == ${q(meas)}`, `r._field == ${q(field)}`, ...tags.map((t) => { const [k, v] = t.split("="); return `r[${q(k)}] == ${q(v)}`; })];
    const win = every || (end - start > 3 * 864e5 ? "1h" : end - start > 6 * 36e5 ? "5m" : "1m");
    if (!/^\d+(s|m|h|d)$/.test(win)) throw Object.assign(new Error("every is like 1m, 5m, 1h"), { status: 422 });
    const flux = `from(bucket: ${q(h.bucket)}) |> range(start: ${start.toISOString()}, stop: ${end.toISOString()}) |> filter(fn: (r) => ${filters.join(" and ")}) |> aggregateWindow(every: ${win}, fn: mean, createEmpty: false) |> keep(columns: ["_time", "_value"])`;
    const r = await fetch(`${String(h.url).replace(/\/$/, "")}/api/v2/query?${new URLSearchParams({ org: h.org ?? "" })}`, { method: "POST", headers: { authorization: `Token ${h.token}`, accept: "application/csv", "content-type": "application/vnd.flux" }, body: flux, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    if (!r.ok) throw Object.assign(new Error(`InfluxDB ${r.status}: ${text.slice(0, 200)}`), { status: 502 });
    return influxCsv(text).map((x) => ({ ts: iso(x._time), value: Number(x._value) })).filter((x) => x.ts);
  }

  async testHistorian(h) {
    if (h.system === "pi") { const r = await fetch(`${String(h.url).replace(/\/$/, "")}/system`, { headers: h.username ? { authorization: `Basic ${Buffer.from(`${h.username}:${h.password}`).toString("base64")}` } : {}, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`PI Web API ${r.status}`); return { ok: true, note: "PI Web API answered" }; }
    if (h.system === "influx") { const r = await fetch(`${String(h.url).replace(/\/$/, "")}/api/v2/buckets?${new URLSearchParams({ name: h.bucket ?? "" })}`, { headers: { authorization: `Token ${h.token}` }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`InfluxDB ${r.status}`); return { ok: true, note: "InfluxDB answered" }; }
    return { ok: true, note: "Using the platform's own readings" };
  }

  // ── SOPs from SharePoint / OneDrive and Google Drive ──
  async sources() {
    const list = await this.ctx.tools?.connectors?.configured().catch(() => []) ?? [];
    return list.filter((c) => ["google-drive-sops", "sharepoint-sops"].includes(c.template));
  }
  folderId(c) {
    const f = String(c.folder ?? "").trim();
    if (c.template === "google-drive-sops") return f.match(/folders\/([\w-]+)/)?.[1] ?? f;
    return f; // SharePoint / OneDrive: the folder's sharing link
  }
  async files(c) {
    const token = await restSignIn.accessToken(this.ctx, c);
    const H = { authorization: `Bearer ${token}`, accept: "application/json" };
    const get = async (u, raw = false) => {
      const r = await fetch(u, { headers: H, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`${new URL(u).host} ${r.status}: ${(await r.text()).slice(0, 160)}`);
      return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
    };
    const id = this.folderId(c);
    if (!id) throw new Error("set the folder on the card");
    if (c.template === "google-drive-sops") {
      const base = String(c.base_url || "https://www.googleapis.com/drive/v3").replace(/\/$/, "");
      const d = await get(`${base}/files?${new URLSearchParams({ q: `'${id.replace(/'/g, "")}' in parents and trashed = false`, fields: "files(id,name,mimeType,modifiedTime,size)", pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`);
      return (d.files ?? []).map((f) => ({ id: f.id, name: f.name, modified: f.modifiedTime, size: Number(f.size ?? 0),
        fetch: f.mimeType === "application/vnd.google-apps.document" ? () => get(`${base}/files/${f.id}/export?mimeType=text/plain`, true).then((b) => ({ name: `${f.name}.txt`, buf: b }))
          : () => get(`${base}/files/${f.id}?alt=media&supportsAllDrives=true`, true).then((b) => ({ name: f.name, buf: b })) }));
    }
    const base = String(c.base_url || "https://graph.microsoft.com/v1.0").replace(/\/$/, "");
    const share = /^https?:\/\//.test(id) ? `u!${Buffer.from(id).toString("base64url")}` : null;
    const d = share ? await get(`${base}/shares/${share}/driveItem/children?$top=200`) : await get(`${base}/me/drive/root:/${encodeURI(id.replace(/^\/+/, ""))}:/children?$top=200`);
    return (d.value ?? []).filter((x) => x.file).map((x) => ({ id: x.id, name: x.name, modified: x.lastModifiedDateTime, size: x.size,
      fetch: () => (x["@microsoft.graph.downloadUrl"] ? fetch(x["@microsoft.graph.downloadUrl"], { signal: AbortSignal.timeout(60000) }).then(async (r) => ({ name: x.name, buf: Buffer.from(await r.arrayBuffer()) }))
        : get(`${base}/drives/${x.parentReference?.driveId}/items/${x.id}/content`, true).then((b) => ({ name: x.name, buf: b }))) }));
  }

  /** New or changed files are read into Enterprise knowledge; removed ones are taken out. */
  async syncDocs({ only } = {}) {
    const out = [];
    for (const c of await this.sources()) {
      if (only && c.id !== only) continue;
      const r = { source: c.name ?? c.id, added: 0, updated: 0, removed: 0, skipped: [] };
      try {
        const files = (await this.files(c)).filter((f) => /\.(pdf|docx|txt|md)$/i.test(f.name) || !/\.\w{2,5}$/.test(f.name));
        const known = new Map((await this.ctx.db.query(`SELECT * FROM kb_sync WHERE source=$1`, [c.id])).rows.map((x) => [x.file_id, x]));
        for (const f of files.slice(0, 200)) {
          const k = known.get(f.id);
          known.delete(f.id);
          if (k && k.modified === f.modified) continue;
          if (f.size > 25 * 1024 * 1024) { r.skipped.push(`${f.name} (over 25 MB)`); continue; }
          try {
            const { name, buf } = await f.fetch();
            const text = await this.ctx.knowledge.extract(/\.\w{2,5}$/.test(name) ? name : `${name}.txt`, buf);
            if (k?.doc_id) await this.ctx.knowledge.remove(k.doc_id).catch(() => {});
            const doc = await this.ctx.knowledge.add({ title: f.name.replace(/\.\w{2,5}$/, ""), text, source: `${c.name ?? c.id}: ${f.name}`, tags: ["synced"], by: "sync" });
            await this.ctx.db.query(`INSERT INTO kb_sync (source, file_id, name, modified, doc_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (source, file_id) DO UPDATE SET name=$3, modified=$4, doc_id=$5, synced_at=now()`, [c.id, f.id, f.name, f.modified, doc.id]);
            k ? r.updated++ : r.added++;
          } catch (e) { r.skipped.push(`${f.name}: ${e.message}`); }
        }
        for (const gone of known.values()) {
          if (gone.doc_id) await this.ctx.knowledge.remove(gone.doc_id).catch(() => {});
          await this.ctx.db.query(`DELETE FROM kb_sync WHERE source=$1 AND file_id=$2`, [c.id, gone.file_id]);
          r.removed++;
        }
      } catch (e) { r.error = e.message; }
      if (r.added || r.updated || r.removed || r.error) await activity(this.ctx.db, null, "knowledge", `${r.source}: ${r.added} added, ${r.updated} updated, ${r.removed} removed${r.error ? ` (${r.error})` : ""}`);
      out.push(r);
    }
    return out;
  }

  // ── Safety incidents ──
  async nextIncident() { return `INC-${String((await this.ctx.db.query(`SELECT count(*)::int n FROM incidents`)).rows[0].n + 1).padStart(4, "0")}`; }

  /** Records an incident, near miss or observation; serious ones open a case; forwards to the EHS system if one is set. */
  async report({ kind = "observation", title, details, zone, severity = "low", people, photo_ids, reported_by, case_id, when }, by) {
    const KINDS = ["incident", "injury", "near_miss", "unsafe_act", "unsafe_condition", "observation", "environment", "property_damage"];
    if (!title) throw Object.assign(new Error("what happened, in one line?"), { status: 422 });
    const k = KINDS.includes(kind) ? kind : "observation";
    const sev = ["low", "medium", "high", "critical"].includes(severity) ? severity : "low";
    const id = await this.nextIncident();
    const occurred = when ? rel(when, new Date()) : new Date();
    let cid = case_id ?? null;
    if (!cid && (["high", "critical"].includes(sev) || ["incident", "injury"].includes(k))) {
      cid = (await this.ctx.desk.open({ title: `${k.replace("_", " ")}: ${title}`.slice(0, 160), worker: "brain", priority: sev === "critical" ? "urgent" : "high", source: "incident", text: details ?? title, by: by ?? reported_by ?? "system" }).catch(() => null))?.id ?? null;
    }
    await this.ctx.db.query(`INSERT INTO incidents (id, kind, title, details, zone, severity, people, photo_ids, reported_by, case_id, occurred_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, k, String(title).slice(0, 300), details ? String(details).slice(0, 4000) : null, zone ?? null, sev, JSON.stringify(people ?? []), JSON.stringify(photo_ids ?? []), reported_by ?? null, cid, occurred, by ?? null]);
    for (const ph of photo_ids ?? []) await this.ctx.field?.attach(ph, { case_id: cid ?? undefined, note: `${id}: ${title}` }).catch(() => {});
    const f = await this.cfg("incidents");
    let forwarded = null;
    if (f.forward_url) {
      try {
        const r = await fetch(f.forward_url, { method: "POST", headers: { "content-type": "application/json", ...(f.token ? { authorization: /^(bearer|basic) /i.test(f.token) ? f.token : `Bearer ${f.token}` } : {}) },
          body: JSON.stringify({ id, kind: k, title, details, zone, severity: sev, people, reported_by, occurred_at: occurred.toISOString(), photos: (photo_ids ?? []).map((p) => `${this.ctx.appUrl ?? ""}/field/photos/${p}`), site: this.ctx.site?.site?.name }), signal: AbortSignal.timeout(20000) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(`${r.status}`);
        forwarded = String(d.id ?? d.number ?? d.reference ?? "sent");
        await this.ctx.db.query(`UPDATE incidents SET ext_ref=$2 WHERE id=$1`, [id, forwarded]);
      } catch (e) { await activity(this.ctx.db, null, "incident", `${id} could not be sent to the EHS system: ${e.message}`); }
    }
    if (f.notify && ["high", "critical"].includes(sev)) await this.ctx.desk?.sendTo(f.notify, `${id} ${k.replace("_", " ")} (${sev})${zone ? ` in ${zone}` : ""}: ${title}`).catch(() => {});
    await activity(this.ctx.db, null, "incident", `${id} ${k.replace("_", " ")} (${sev}): ${title}${reported_by ? ` · reported by ${reported_by}` : ""}`);
    return { id, kind: k, severity: sev, case_id: cid, forwarded };
  }
  async incidents({ kind, zone, since, limit = 30 } = {}) {
    const a = [], w = [];
    if (kind) { a.push(kind); w.push(`kind=$${a.length}`); }
    if (zone) { a.push(`%${zone}%`); w.push(`zone ILIKE $${a.length}`); }
    if (since) { a.push(rel(since, new Date(0))); w.push(`occurred_at >= $${a.length}`); }
    a.push(Math.min(Number(limit) || 30, 200));
    const rows = (await this.ctx.db.query(`SELECT id, kind, title, zone, severity, reported_by, case_id, ext_ref, occurred_at FROM incidents ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY occurred_at DESC LIMIT $${a.length}`, a)).rows;
    const counts = rows.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] ?? 0) + 1 }), {});
    return { counts, incidents: rows };
  }

  async tick() {
    const every = Math.max(Number((await this.cfg("knowledge")).sync_minutes ?? 60), 15) * 60000;
    if (this.lastSync && Date.now() - this.lastSync < every) return;
    this.lastSync = Date.now();
    if ((await this.sources()).length) await this.syncDocs();
  }
}
