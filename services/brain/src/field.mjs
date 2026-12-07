// Field work: photos sent from the floor, checklists filled on a phone link, and site weather with heat-stress bands.
import { randomBytes } from "node:crypto";
import { activity } from "./db.mjs";
import { el } from "./clients.mjs";

const id = (p) => `${p}_${randomBytes(6).toString("hex")}`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** NOAA heat index (Rothfusz), °C in, °C out. Below 27 °C it is the air temperature. */
export function heatIndex(tC, rh) {
  if (tC == null || rh == null) return null;
  if (tC < 27) return Math.round(tC * 10) / 10;
  const T = tC * 9 / 5 + 32, R = rh;
  let hi = -42.379 + 2.04901523 * T + 10.14333127 * R - 0.22475541 * T * R - 0.00683783 * T * T - 0.05481717 * R * R + 0.00122874 * T * T * R + 0.00085282 * T * R * R - 0.00000199 * T * T * R * R;
  if (R < 13 && T >= 80 && T <= 112) hi -= ((13 - R) / 4) * Math.sqrt((17 - Math.abs(T - 95)) / 17);
  else if (R > 85 && T >= 80 && T <= 87) hi += ((R - 85) / 10) * ((87 - T) / 5);
  return Math.round(((hi - 32) * 5 / 9) * 10) / 10;
}

export const HEAT_BANDS = [
  { id: "ok", from: -99, label: "Normal", advice: "Normal work. Drinking water available." },
  { id: "caution", from: 27, label: "Caution", advice: "Water every 20 minutes. Watch new and returning workers." },
  { id: "extreme_caution", from: 32, label: "Extreme caution", advice: "Shade breaks every hour; buddy checks; heavy outdoor work early or late." },
  { id: "danger", from: 41, label: "Danger", advice: "Rest 15 minutes every hour in shade; rotate heavy jobs; supervisor checks for heat illness signs." },
  { id: "extreme_danger", from: 54, label: "Extreme danger", advice: "Stop heavy outdoor work. Only essential tasks, with cool-down rest and a medic on call." }
];
export const band = (hi) => [...HEAT_BANDS].reverse().find((b) => hi != null && hi >= b.from) ?? HEAT_BANDS[0];
const rank = (bid) => HEAT_BANDS.findIndex((b) => b.id === bid);

/** Item answers checked against limits: a finding is a "no" where yes is expected, or a number out of range. */
export function check(items, answers) {
  const findings = [], missing = [];
  items.forEach((it, i) => {
    const a = answers?.[i] ?? {};
    const v = a.value;
    const empty = v === undefined || v === null || v === "";
    if (it.kind === "photo") { if (it.required !== false && !a.photo_id) missing.push(it.text); return; }
    if (empty) { if (it.required !== false) missing.push(it.text); return; }
    if (it.kind === "yes_no") {
      const yes = /^(y|yes|ok|true|1|haan|ha|ji)$/i.test(String(v));
      if (yes !== ((it.expect ?? "yes") === "yes")) findings.push({ item: i, text: it.text, answer: yes ? "Yes" : "No", note: a.note ?? "" });
    } else if (it.kind === "number") {
      const n = Number(v);
      if (isNaN(n)) missing.push(it.text);
      else if ((it.min != null && n < it.min) || (it.max != null && n > it.max)) findings.push({ item: i, text: it.text, answer: `${n}${it.unit ? ` ${it.unit}` : ""}`, limit: `${it.min ?? "…"}–${it.max ?? "…"}`, note: a.note ?? "" });
    }
    if (a.photo_required_missing) missing.push(`${it.text} (photo)`);
  });
  return { findings, missing };
}

export function normItems(items) {
  if (!Array.isArray(items) || !items.length) throw Object.assign(new Error("a checklist needs at least one item"), { status: 422 });
  return items.slice(0, 60).map((x) => {
    const o = typeof x === "string" ? { text: x } : x;
    const kind = ["yes_no", "number", "photo", "text"].includes(o.kind) ? o.kind : o.min != null || o.max != null ? "number" : "yes_no";
    return { text: String(o.text ?? "").slice(0, 200), kind, ...(kind === "yes_no" ? { expect: o.expect === "no" ? "no" : "yes" } : {}),
      ...(kind === "number" ? { min: o.min ?? null, max: o.max ?? null, unit: o.unit ?? "" } : {}), required: o.required !== false, photo: !!o.photo };
  }).filter((x) => x.text);
}

export class Field {
  constructor(ctx) { this.ctx = ctx; this.weatherCache = null; }
  async cfg() { return (await this.ctx.settings.get()).field ?? {}; }
  db() { return this.ctx.db; }

  // ── Photos ──
  async savePhoto({ bytes, mime = "image/jpeg", channel = "app", externalId = null, person = null, caption = null, run_id = null, item = null, worker_id = null }) {
    if (!bytes?.length) throw Object.assign(new Error("empty photo"), { status: 422 });
    if (bytes.length > 12 * 1024 * 1024) throw Object.assign(new Error("photo too large (12 MB at most)"), { status: 413 });
    const pid = id("ph");
    await this.db().query(`INSERT INTO field_photos (id, channel, external_id, person, caption, mime, bytes, run_id, item, worker_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [pid, channel, externalId ? String(externalId) : null, person, caption, mime, bytes, run_id, item, worker_id]);
    return pid;
  }
  async photo(pid) { return (await this.db().query(`SELECT * FROM field_photos WHERE id=$1`, [pid])).rows[0] ?? null; }
  async photos({ person, case_id, limit = 20 } = {}) {
    const args = [], w = [];
    if (person) { args.push(`%${person}%`); w.push(`person ILIKE $${args.length}`); }
    if (case_id) { args.push(case_id); w.push(`case_id = $${args.length}`); }
    args.push(Math.min(Number(limit) || 20, 100));
    return (await this.db().query(`SELECT id, channel, person, caption, mime, length(bytes) AS bytes, run_id, item, case_id, note, created_at FROM field_photos ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT $${args.length}`, args)).rows
      .map((p) => ({ ...p, url: `${this.ctx.appUrl ?? ""}/field/photos/${p.id}` }));
  }
  async attach(pid, { case_id, note }) {
    const r = await this.db().query(`UPDATE field_photos SET case_id=COALESCE($2, case_id), note=COALESCE($3, note) WHERE id=$1 RETURNING id, case_id, note`, [pid, case_id ?? null, note ?? null]);
    if (!r.rowCount) throw Object.assign(new Error(`no photo ${pid}`), { status: 404 });
    if (case_id) await this.ctx.desk?.log(case_id, "field", "photo", `Photo ${pid}${note ? `: ${note}` : ""}`, { photo_id: pid, url: `${this.ctx.appUrl ?? ""}/field/photos/${pid}` }).catch(() => {});
    return r.rows[0];
  }

  /** A photo from WhatsApp or Telegram: saved as proof, then the worker sees it (meter readings, defects, evidence). */
  async inboundPhoto({ channel, externalId, name, fetch, mime, caption }) {
    const bytes = await fetch();
    const who = (await this.ctx.desk?.whoIs(channel, externalId).catch(() => null))?.name ?? name ?? String(externalId);
    const pid = await this.savePhoto({ bytes, mime, channel, externalId, person: who, caption });
    await activity(this.db(), null, "field", `Photo from ${who} on ${channel}${caption ? `: ${caption.slice(0, 80)}` : ""}`, { photo_id: pid });
    const images = bytes.length <= 4.5 * 1024 * 1024 && /^image\/(jpeg|png|gif|webp)$/.test(mime) ? [{ type: "base64", media_type: mime, data: bytes.toString("base64") }] : [];
    const text = `(photo ${pid}) ${caption || "Photo sent without a caption."}${images.length ? "" : " [too large to view; it is saved]"}`;
    return { text, images, photo_id: pid };
  }

  // ── Checklists ──
  async checklists() { return (await this.db().query(`SELECT id, name, items, zone, updated_at FROM field_checklists ORDER BY name`)).rows; }
  async checklist(idOrName) {
    const r = await this.db().query(`SELECT * FROM field_checklists WHERE id=$1 OR lower(name)=lower($1) LIMIT 1`, [String(idOrName ?? "")]);
    if (r.rows[0]) return r.rows[0];
    const like = await this.db().query(`SELECT * FROM field_checklists WHERE name ILIKE $1 ORDER BY length(name) LIMIT 2`, [`%${idOrName}%`]);
    if (like.rows.length === 1) return like.rows[0];
    throw Object.assign(new Error(`No checklist called ${idOrName}. Checklists: ${(await this.checklists()).map((c) => c.name).join(", ") || "none yet"}`), { status: 404 });
  }
  async saveChecklist({ id: cid, name, items, zone }, by) {
    if (!name) throw Object.assign(new Error("a checklist needs a name"), { status: 422 });
    const its = normItems(items);
    const key = cid || name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 50) || id("cl");
    await this.db().query(`INSERT INTO field_checklists (id, name, items, zone, created_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (id) DO UPDATE SET name=$2, items=$3, zone=$4, updated_at=now()`, [key, name, JSON.stringify(its), zone ?? null, by ?? null]);
    return { id: key, name, items: its, zone: zone ?? null };
  }
  async deleteChecklist(cid) { await this.db().query(`DELETE FROM field_checklists WHERE id=$1`, [cid]); return { deleted: cid }; }

  /** Sends a person a phone link to fill a checklist; their answers come back to the worker. */
  async send({ checklist, to, channel, case_id, worker, hours }) {
    const cl = await this.checklist(checklist);
    const person = to ? await this.ctx.people.get(to).catch(() => null) : null;
    const c = await this.cfg();
    const token = randomBytes(18).toString("base64url");
    const rid = id("run");
    const ttl = Math.min(Math.max(Number(hours ?? c.link_hours ?? 24), 1), 24 * 14);
    await this.db().query(`INSERT INTO field_runs (id, token, checklist_id, person, person_id, channel, worker_id, case_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + ($9 || ' hours')::interval)`,
      [rid, token, cl.id, person?.name ?? to ?? null, person?.id ?? null, channel ?? null, worker ?? null, case_id ?? null, String(ttl)]);
    const link = this.link(token);
    let sent = null;
    if (to) {
      const ch = channel || (person?.whatsapp || person?.phone ? "whatsapp" : person?.telegram ? "telegram" : person?.email ? "email" : "whatsapp");
      sent = await this.ctx.channels.send({ channel: ch, to, text: `${cl.name}: please fill this checklist on your phone${cl.zone ? ` (${cl.zone})` : ""}. ${link}`, from: worker ? { name: worker } : undefined })
        .then((r) => ({ ok: true, channel: ch, via: r?.via ?? ch })).catch((e) => ({ ok: false, channel: ch, error: e.message }));
    }
    return { run_id: rid, checklist: cl.name, link, expires_in_hours: ttl, sent };
  }
  link(token) { return `${this.ctx.appUrl ?? ""}/f/${token}`; }
  async runByToken(token) {
    const r = (await this.db().query(`SELECT r.*, c.name, c.items, c.zone FROM field_runs r JOIN field_checklists c ON c.id = r.checklist_id WHERE r.token=$1`, [String(token)])).rows[0];
    return r ?? null;
  }
  async runs({ status, checklist, limit = 20 } = {}) {
    const args = [], w = [];
    if (status) { args.push(status); w.push(`r.status=$${args.length}`); }
    if (checklist) { args.push(`%${checklist}%`); w.push(`c.name ILIKE $${args.length}`); }
    args.push(Math.min(Number(limit) || 20, 100));
    return (await this.db().query(`SELECT r.id, c.name AS checklist, r.person, r.status, r.findings, r.missing, r.case_id, r.created_at, r.done_at, r.expires_at < now() AND r.status='open' AS expired
      FROM field_runs r JOIN field_checklists c ON c.id = r.checklist_id ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY r.created_at DESC LIMIT $${args.length}`, args)).rows;
  }

  /** The phone page posts answers here (photos as data URLs, already shrunk by the page). */
  async submit(token, body) {
    const run = await this.runByToken(token);
    if (!run) throw Object.assign(new Error("This link is not valid."), { status: 404 });
    if (run.status !== "open") throw Object.assign(new Error("This checklist was already sent. Thank you."), { status: 409 });
    if (new Date(run.expires_at) < new Date()) throw Object.assign(new Error("This link has expired. Ask for a new one."), { status: 410 });
    const items = run.items;
    const answers = [];
    for (let i = 0; i < items.length; i++) {
      const a = body?.answers?.[i] ?? {};
      const out = { value: a.value === undefined ? null : String(a.value).slice(0, 500), note: a.note ? String(a.note).slice(0, 500) : "" };
      const m = typeof a.photo === "string" && a.photo.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (m) out.photo_id = await this.savePhoto({ bytes: Buffer.from(m[2], "base64"), mime: m[1], channel: "checklist", person: run.person, caption: items[i].text, run_id: run.id, item: i });
      if (items[i].photo && !out.photo_id && items[i].kind !== "photo") out.photo_required_missing = true;
      answers.push(out);
    }
    const { findings, missing } = check(items, answers);
    if (missing.length && !body?.force) return { ok: false, missing };
    await this.db().query(`UPDATE field_runs SET status='done', answers=$2, findings=$3, missing=$4, done_at=now(), filled_by=$5 WHERE id=$1`,
      [run.id, JSON.stringify(answers), JSON.stringify(findings), JSON.stringify(missing), body?.name ? String(body.name).slice(0, 80) : run.person]);
    const who = body?.name || run.person || "someone";
    const summary = findings.length ? `${run.name} by ${who}: ${findings.length} finding${findings.length === 1 ? "" : "s"}: ${findings.map((f) => `${f.text} → ${f.answer}${f.limit ? ` (limit ${f.limit})` : ""}${f.note ? `, "${f.note}"` : ""}`).join("; ")}` : `${run.name} by ${who}: all clear`;
    await activity(this.db(), run.worker_id, "field", summary, { run_id: run.id, findings });
    if (run.case_id) await this.ctx.desk?.log(run.case_id, "field", "checklist", summary, { run_id: run.id, findings }).catch(() => {});
    if (findings.length) {
      // A finding is an alert like any other: a workflow on field/checklist_finding runs, or it becomes a case on the Desk.
      await this.ctx.runner.handleAlert({ module: "field", alert: "checklist_finding", text: summary, zone: run.zone ?? undefined, severity: findings.length > 2 ? "high" : "medium", source: "checklist",
        trigger: { module: "field", alert: "checklist_finding", zone: run.zone ?? undefined, text: summary, checklist: run.name, run_id: run.id, person: who, case_id: run.case_id ?? undefined } }).catch((e) => activity(this.db(), null, "field", `Checklist finding not routed: ${e.message}`));
    }
    return { ok: true, findings: findings.length, summary };
  }

  page(run, notice) {
    if (!run) return `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Checklist</title><body style="font:16px system-ui;padding:24px">${esc(notice ?? "This link is not valid.")}</body>`;
    const items = run.items;
    const done = run.status !== "open", expired = new Date(run.expires_at) < new Date();
    const rows = items.map((it, i) => {
      const input = it.kind === "yes_no" ? `<div class="yn"><label><input type="radio" name="v${i}" value="yes"> Yes</label><label><input type="radio" name="v${i}" value="no"> No</label></div>`
        : it.kind === "number" ? `<input name="v${i}" inputmode="decimal" placeholder="${esc([it.min != null ? `min ${it.min}` : "", it.max != null ? `max ${it.max}` : "", it.unit].filter(Boolean).join(" · ") || "number")}">`
        : it.kind === "text" ? `<textarea name="v${i}" rows="2"></textarea>` : "";
      const cam = it.kind === "photo" || it.photo ? `<label class="cam">Photo${it.kind === "photo" || it.photo ? " (needed)" : ""}<input type="file" accept="image/*" capture="environment" data-i="${i}"></label><img id="p${i}" hidden>` : `<label class="cam opt">Add photo<input type="file" accept="image/*" capture="environment" data-i="${i}"></label><img id="p${i}" hidden>`;
      return `<li><p>${esc(it.text)}${it.required === false ? " <small>(optional)</small>" : ""}</p>${input}${cam}<input class="note" name="n${i}" placeholder="Note (optional)"></li>`;
    }).join("");
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(run.name)}</title>
<style>body{font:16px/1.4 system-ui,sans-serif;margin:0;background:#f3f5f7;color:#1c2430}header{background:#123047;color:#fff;padding:16px 18px}h1{font-size:19px;margin:0}header p{margin:4px 0 0;opacity:.8;font-size:14px}
ol{list-style:none;margin:0;padding:12px}li{background:#fff;border-radius:10px;padding:14px;margin-bottom:10px;border:1px solid #dde3e8}li p{margin:0 0 10px;font-weight:600}
.yn{display:flex;gap:10px}.yn label{flex:1;border:1px solid #b9c4ce;border-radius:8px;padding:12px;text-align:center}.yn input{margin-right:6px}
input[name^=v],textarea,.note{width:100%;box-sizing:border-box;font:inherit;padding:11px;border:1px solid #b9c4ce;border-radius:8px}.note{margin-top:8px;font-size:14px;padding:8px}
.cam{display:block;margin-top:10px;padding:11px;border:1px dashed #6b8296;border-radius:8px;text-align:center;color:#123047}.cam.opt{border-color:#c9d2da;color:#5a6b7a;font-size:14px;padding:8px}.cam input{display:none}
img{max-width:100%;border-radius:8px;margin-top:8px}button{display:block;width:calc(100% - 24px);margin:4px 12px 28px;padding:15px;font:600 17px system-ui;background:#0b6e4f;color:#fff;border:0;border-radius:10px}
#msg{margin:0 12px 12px;padding:12px;border-radius:8px;display:none}#msg.err{display:block;background:#fdecea;color:#8a1c12}#msg.ok{display:block;background:#e6f4ea;color:#0b5132}</style></head>
<body><header><h1>${esc(run.name)}</h1><p>${esc([run.zone, run.person ? `For ${run.person}` : ""].filter(Boolean).join(" · "))}</p></header>
${done ? `<p id="msg" class="ok" style="display:block">This checklist was sent. Thank you.</p>` : expired ? `<p id="msg" class="err" style="display:block">This link has expired. Ask for a new one.</p>` : `<form id="f"><ol>${rows}</ol>${run.person ? "" : `<div style="margin:0 12px 12px"><input name="who" placeholder="Your name" style="width:100%;box-sizing:border-box;font:inherit;padding:11px;border:1px solid #b9c4ce;border-radius:8px"></div>`}<p id="msg"></p><button type="submit">Send checklist</button></form>`}
<script>
const N=${items.length},photos={};
function shrink(file){return new Promise((ok,bad)=>{const r=new FileReader();r.onload=()=>{const im=new Image();im.onload=()=>{const s=Math.min(1,1600/Math.max(im.width,im.height));const c=document.createElement('canvas');c.width=Math.round(im.width*s);c.height=Math.round(im.height*s);c.getContext('2d').drawImage(im,0,0,c.width,c.height);ok(c.toDataURL('image/jpeg',.8))};im.onerror=bad;im.src=r.result};r.onerror=bad;r.readAsDataURL(file)})}
document.querySelectorAll('input[type=file]').forEach(el=>el.addEventListener('change',async()=>{const i=el.dataset.i;if(!el.files[0])return;photos[i]=await shrink(el.files[0]);const im=document.getElementById('p'+i);im.src=photos[i];im.hidden=false}));
const f=document.getElementById('f'),msg=document.getElementById('msg');
f&&f.addEventListener('submit',async e=>{e.preventDefault();const answers=[];for(let i=0;i<N;i++){const el=f.querySelector('[name=v'+i+']:checked')||f.querySelector('[name=v'+i+']:not([type=radio])');answers.push({value:el?el.value:null,note:(f.querySelector('[name=n'+i+']')||{}).value||'',photo:photos[i]||null})}
const b=f.querySelector('button');b.disabled=true;b.textContent='Sending…';
try{const r=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({answers,name:(f.querySelector('[name=who]')||{}).value||undefined})});const d=await r.json();
if(d.ok){f.remove();msg.className='ok';msg.textContent=d.findings?'Sent. '+d.findings+' item(s) need attention; your supervisor has been told.':'Sent. All clear, thank you.';document.body.append(msg);}
else{msg.className='err';msg.textContent=d.missing?'Please answer: '+d.missing.join('; '):(d.error||'Could not send. Try again.');b.disabled=false;b.textContent='Send checklist'}}
catch(x){msg.className='err';msg.textContent='No connection. Try again.';b.disabled=false;b.textContent='Send checklist'}});
</script></body></html>`;
  }

  // ── Weather and heat stress ──
  async place(c) {
    if (c.lat != null && c.lon != null && c.lat !== "" && c.lon !== "") return { lat: Number(c.lat), lon: Number(c.lon), name: c.place || `${c.lat}, ${c.lon}` };
    if (!c.place) throw Object.assign(new Error("Set the site location in Settings → Field and plant (a town name, or latitude and longitude)"), { status: 422 });
    if (this.geo?.q === c.place) return this.geo.p;
    const r = await fetch(`${process.env.GEOCODE_API_BASE || "https://geocoding-api.open-meteo.com"}/v1/search?${new URLSearchParams({ name: c.place, count: "1" })}`, { signal: AbortSignal.timeout(10000) }).then((x) => x.json());
    const g = r?.results?.[0];
    if (!g) throw Object.assign(new Error(`Could not find ${c.place}; enter latitude and longitude instead`), { status: 422 });
    const p = { lat: g.latitude, lon: g.longitude, name: [g.name, g.admin1, g.country].filter(Boolean).join(", ") };
    this.geo = { q: c.place, p };
    return p;
  }

  /** Current weather, heat index band with advice, and the next 12 hours' peak. */
  async weather({ fresh = false } = {}) {
    const c = (await this.cfg()).weather ?? {};
    if (!fresh && this.weatherCache && Date.now() - this.weatherCache.at < 10 * 60000) return this.weatherCache.data;
    const p = await this.place(c);
    const q = new URLSearchParams({ latitude: String(p.lat), longitude: String(p.lon), timezone: "auto", forecast_hours: "12",
      current: "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m",
      hourly: "temperature_2m,relative_humidity_2m,precipitation_probability,weather_code,wind_gusts_10m" });
    const r = await fetch(`${process.env.WEATHER_API_BASE || "https://api.open-meteo.com"}/v1/forecast?${q}`, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(`Weather service ${r.status}`);
    const d = await r.json();
    const cur = d.current ?? {};
    const hi = heatIndex(cur.temperature_2m, cur.relative_humidity_2m);
    const h = d.hourly ?? {};
    const hours = (h.time ?? []).map((t, i) => ({ time: t, heat_index_c: heatIndex(h.temperature_2m?.[i], h.relative_humidity_2m?.[i]), rain_chance: h.precipitation_probability?.[i], gust_kmh: h.wind_gusts_10m?.[i], thunder: (h.weather_code?.[i] ?? 0) >= 95 }));
    const peak = hours.reduce((m, x) => (x.heat_index_c != null && (m == null || x.heat_index_c > m.heat_index_c) ? x : m), null);
    const b = band(hi);
    const thunder = (cur.weather_code ?? 0) >= 95, thunderSoon = hours.slice(0, 3).some((x) => x.thunder);
    const gustLimit = Number(c.wind_gust_kmh ?? 45);
    const data = {
      place: p.name, time: cur.time, temp_c: cur.temperature_2m, humidity: cur.relative_humidity_2m, feels_like_c: cur.apparent_temperature, heat_index_c: hi,
      heat: { band: b.id, label: b.label, advice: b.advice }, rain_mm: cur.precipitation, wind_kmh: cur.wind_speed_10m, gust_kmh: cur.wind_gusts_10m,
      thunderstorm: thunder, thunder_next_3h: thunderSoon, high_wind: (cur.wind_gusts_10m ?? 0) >= gustLimit,
      next_12h: { peak_heat_index_c: peak?.heat_index_c ?? null, peak_at: peak?.time ?? null, peak_band: peak ? band(peak.heat_index_c).label : null, max_rain_chance: Math.max(0, ...hours.map((x) => x.rain_chance ?? 0)), max_gust_kmh: Math.max(0, ...hours.map((x) => x.gust_kmh ?? 0)) },
      work_advice: [b.advice, thunder || thunderSoon ? "Thunderstorm: stop work at height, cranes and open yards until 30 minutes after the last thunder." : null,
        (cur.wind_gusts_10m ?? 0) >= gustLimit ? `Gusts ${Math.round(cur.wind_gusts_10m)} km/h: stop crane lifts and work at height.` : null].filter(Boolean),
      source: "Open-Meteo"
    };
    this.weatherCache = { at: Date.now(), data };
    return data;
  }

  /** Every few minutes: weather becomes telemetry (site_weather) and rising risk becomes an alert, once per level per day. */
  async tick() {
    const c = (await this.cfg()).weather ?? {};
    if (!c.enabled || (!c.place && (c.lat == null || c.lat === ""))) return;
    const every = Math.max(Number(c.every_min ?? 30), 10) * 60000;
    if (this.lastWeather && Date.now() - this.lastWeather < every) return;
    this.lastWeather = Date.now();
    const w = await this.weather({ fresh: true });
    const ts = new Date().toISOString();
    await el("/api/telemetry/ingest", "POST", [
      ["temp_c", w.temp_c], ["humidity", w.humidity], ["heat_index_c", w.heat_index_c], ["gust_kmh", w.gust_kmh], ["rain_mm", w.rain_mm], ["thunder", w.thunderstorm ? 1 : 0]
    ].filter(([, v]) => v != null).map(([metric, value]) => ({ asset: "site_weather", metric, value, ts }))).catch(() => {});
    const day = ts.slice(0, 10);
    this.raised ??= {};
    const raise = async (key, alert, severity, text) => {
      if (this.raised[key] === day) return;
      this.raised[key] = day;
      await this.ctx.runner.handleAlert({ module: "field", alert, severity, text, source: "weather", trigger: { module: "field", alert, severity, text, zone: "site" } }).catch(() => {});
    };
    const from = c.heat_alert_from ?? "danger";
    if (rank(w.heat.band) >= rank(from) && rank(from) > 0) await raise(`heat:${w.heat.band}`, "heat_stress", rank(w.heat.band) >= rank("danger") ? "high" : "medium", `Heat index ${w.heat_index_c} °C at ${w.place} (${w.heat.label}). ${w.heat.advice}`);
    if (c.storm_alerts !== false && (w.thunderstorm || w.thunder_next_3h)) await raise("thunder", "thunderstorm", "high", `Thunderstorm ${w.thunderstorm ? "now" : "expected within 3 hours"} at ${w.place}. Stop work at height, cranes and open yards.`);
    if (c.storm_alerts !== false && w.high_wind) await raise("wind", "high_wind", "high", `Wind gusts ${Math.round(w.gust_kmh)} km/h at ${w.place}. Stop crane lifts and work at height.`);
  }
}
