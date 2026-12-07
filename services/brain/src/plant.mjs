// Live plant data: MQTT and Modbus TCP readers that feed the telemetry stream.
// Readings go to the event log like any sensor, so telemetry rules, workflows and
// workers see them the same way. Read-only: nothing here writes to a machine.
import net from "node:net";
import mqtt from "mqtt";
import { el } from "./clients.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { activity } from "./db.mjs";

const clean = (x) => String(x ?? "").trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");

/** "plant/dg1/oil = dg1.oil_temp" or "plant/#" → [{ topic, asset, metric }] */
export function parseTopics(text) {
  return String(text ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#!") && !/^\/\//.test(l)).map((l) => {
    const [t, map] = l.split("=").map((x) => x?.trim());
    const [asset, ...m] = String(map ?? "").split(".");
    return { topic: t, asset: map ? clean(asset) : null, metric: map && m.length ? clean(m.join("_")) : null };
  }).filter((x) => x.topic);
}

/** MQTT topic filter match (+ one level, # the rest). */
export function topicMatch(filter, topic) {
  const f = filter.split("/"), t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

/** Turns one MQTT message into readings. JSON objects give one metric per key. */
export function mqttReadings(rule, topic, payload) {
  const parts = topic.split("/").filter(Boolean);
  const text = Buffer.isBuffer(payload) ? payload.toString("utf8") : String(payload);
  let v; try { v = JSON.parse(text); } catch { v = text.trim(); }
  const scalar = (x) => (typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && x.length <= 64));
  if (v && typeof v === "object" && !Array.isArray(v)) {
    if ("value" in v && scalar(v.value)) {
      return [{ asset: rule.asset ?? clean(parts.at(-2) ?? parts[0]), metric: rule.metric ?? clean(v.metric ?? parts.at(-1)), value: v.value, ts: v.ts ?? v.timestamp }];
    }
    // "devices/dg1/telemetry", "factory/line2/status": the last level names the message, the one before it the asset.
    const generic = /^(status|state|states|telemetry|data|values?|readings?|metrics?|json|up|attributes|sensors?|tele|stat)$/i;
    const asset = rule.asset ?? clean(v.asset ?? v.device ?? (parts.length > 1 && generic.test(parts.at(-1)) ? parts.at(-2) : parts.at(-1)));
    const out = [];
    for (const [k, x] of Object.entries(v)) {
      if (["asset", "device", "ts", "timestamp", "time"].includes(k)) continue;
      if (scalar(x)) out.push({ asset, metric: clean(k), value: x, ts: v.ts ?? v.timestamp });
      else if (x && typeof x === "object" && !Array.isArray(x)) for (const [k2, y] of Object.entries(x)) if (scalar(y)) out.push({ asset, metric: clean(`${k}_${k2}`), value: y, ts: v.ts ?? v.timestamp });
    }
    return out.slice(0, 100);
  }
  if (!scalar(v)) return [];
  return [{ asset: rule.asset ?? clean(parts.at(-2) ?? parts[0] ?? "mqtt"), metric: rule.metric ?? clean(parts.at(-1) ?? "value"), value: v }];
}

/**
 * "dg1.oil_temp = 192.168.1.20:502 1 hr40010 u16 0.1"
 * address, unit id, register (hr/ir/co/di + number, or 0xxxx/1xxxx/3xxxx/4xxxx), type, scale.
 */
export function parsePoints(text) {
  const out = [], errors = [];
  for (const raw of String(text ?? "").split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#") || l.startsWith("//")) continue;
    const [name, spec] = l.split("=").map((x) => x?.trim());
    const [asset, ...m] = String(name ?? "").split(".");
    const t = String(spec ?? "").split(/\s+/).filter(Boolean);
    if (!asset || !m.length || t.length < 3) { errors.push(`${l}: write it as asset.metric = host:port unit register [type] [scale]`); continue; }
    const [host, port = "502"] = t[0].split(":");
    const unit = Number(t[1]);
    let fc, addr;
    const r = t[2].toLowerCase();
    let mm;
    if ((mm = r.match(/^(hr|ir|co|di)[:]?(\d+)$/))) { fc = { co: 1, di: 2, hr: 3, ir: 4 }[mm[1]]; addr = Number(mm[2]); }
    else if (/^[0134]\d{4,5}$/.test(r)) { fc = { 0: 1, 1: 2, 3: 4, 4: 3 }[r[0]]; addr = Number(r.slice(1)) - 1; }
    else { errors.push(`${l}: register "${t[2]}" should look like hr10, ir5, 40011 or 30001`); continue; }
    const type = (t[3] ?? (fc <= 2 ? "bool" : "u16")).toLowerCase();
    if (!["bool", "u16", "s16", "u32", "s32", "f32", "u32sw", "s32sw", "f32sw"].includes(type)) { errors.push(`${l}: type ${type} is not one of u16 s16 u32 s32 f32 (sw = swapped words)`); continue; }
    const scale = t[4] !== undefined ? Number(t[4]) : 1;
    if (!host || !Number.isInteger(unit) || unit < 0 || unit > 255 || addr < 0 || addr > 65535 || isNaN(scale)) { errors.push(`${l}: check the host, unit (0–255) and register`); continue; }
    out.push({ asset: clean(asset), metric: clean(m.join("_")), host, port: Number(port), unit, fc, addr, type, scale });
  }
  return { points: out, errors };
}

/** "boiler.temp = opc.tcp://10.0.0.9:4840 ns=2;s=Boiler1.Temp [scale]" → OPC UA points. */
export function parseOpcua(text) {
  const out = [], errors = [];
  for (const raw of String(text ?? "").split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#") || l.startsWith("//")) continue;
    const i = l.indexOf("=");
    const name = l.slice(0, i).trim(), spec = l.slice(i + 1).trim().split(/\s+/);
    const [asset, ...m] = name.split(".");
    if (i < 0 || !asset || !m.length || spec.length < 2 || !/^opc\.tcp:\/\//.test(spec[0]) || !/^(ns=\d+;)?[isgb]=.+/.test(spec[1])) { errors.push(`${l}: write it as asset.metric = opc.tcp://host:4840 ns=2;s=Tag.Name [scale]`); continue; }
    const scale = spec[2] !== undefined ? Number(spec[2]) : 1;
    if (isNaN(scale)) { errors.push(`${l}: scale must be a number`); continue; }
    out.push({ asset: clean(asset), metric: clean(m.join("_")), endpoint: spec[0], node: spec[1], scale });
  }
  return { points: out, errors };
}

const BAC_TYPES = { ai: 0, ao: 1, av: 2, bi: 3, bo: 4, bv: 5, msi: 13, mso: 14, msv: 19, "analog-input": 0, "analog-output": 1, "analog-value": 2, "binary-input": 3, "binary-output": 4, "binary-value": 5, "multi-state-input": 13, "multi-state-output": 14, "multi-state-value": 19 };
/** "ahu1.supply_temp = 192.168.1.40[:47808] ai:3 [scale]" → BACnet/IP points (present value). */
export function parseBacnet(text) {
  const out = [], errors = [];
  for (const raw of String(text ?? "").split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#") || l.startsWith("//")) continue;
    const [name, rest] = l.split("=").map((x) => x?.trim());
    const [asset, ...m] = String(name ?? "").split(".");
    const t = String(rest ?? "").split(/\s+/).filter(Boolean);
    const mm = String(t[1] ?? "").toLowerCase().match(/^([a-z-]+):(\d+)$/);
    if (!asset || !m.length || !t[0] || !mm || BAC_TYPES[mm[1]] === undefined) { errors.push(`${l}: write it as asset.metric = host[:47808] ai:3 (ai ao av bi bo bv msi mso msv)`); continue; }
    const [host, port = "47808"] = t[0].split(":");
    const scale = t[2] !== undefined ? Number(t[2]) : 1;
    if (isNaN(scale)) { errors.push(`${l}: scale must be a number`); continue; }
    out.push({ asset: clean(asset), metric: clean(m.join("_")), host, port: Number(port), type: BAC_TYPES[mm[1]], instance: Number(mm[2]), scale });
  }
  return { points: out, errors };
}

/** Decodes registers into a value for the point type. */
export function decode(p, regs) {
  if (p.type === "bool") return regs[0] ? 1 : 0;
  const b = Buffer.alloc(regs.length * 2);
  regs.forEach((r, i) => b.writeUInt16BE(r, i * 2));
  const sw = p.type.endsWith("sw");
  const w = sw && b.length >= 4 ? Buffer.concat([b.subarray(2, 4), b.subarray(0, 2)]) : b;
  const t = p.type.replace("sw", "");
  const raw = t === "u16" ? w.readUInt16BE(0) : t === "s16" ? w.readInt16BE(0) : t === "u32" ? w.readUInt32BE(0) : t === "s32" ? w.readInt32BE(0) : w.readFloatBE(0);
  const v = raw * p.scale;
  return Math.round(v * 1e6) / 1e6;
}

/** A small Modbus TCP client: one socket per device, one request at a time. */
class ModbusTcp {
  constructor(host, port) { this.host = host; this.port = port; this.sock = null; this.tid = 0; this.queue = Promise.resolve(); }
  connect() {
    if (this.sock && !this.sock.destroyed) return Promise.resolve(this.sock);
    return new Promise((res, rej) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const fail = (e) => { s.destroy(); rej(e); };
      s.setTimeout(4000, () => fail(new Error(`${this.host}:${this.port} did not answer`)));
      s.once("error", fail);
      s.once("connect", () => { s.removeListener("error", fail); s.on("error", () => s.destroy()); s.setTimeout(0); this.sock = s; res(s); });
    });
  }
  read(unit, fc, addr, count) {
    const job = this.queue.then(() => this.#read(unit, fc, addr, count));
    this.queue = job.catch(() => {});
    return job;
  }
  async #read(unit, fc, addr, count) {
    const s = await this.connect();
    const tid = (this.tid = (this.tid + 1) & 0xffff);
    const req = Buffer.alloc(12);
    req.writeUInt16BE(tid, 0); req.writeUInt16BE(0, 2); req.writeUInt16BE(6, 4); req.writeUInt8(unit, 6);
    req.writeUInt8(fc, 7); req.writeUInt16BE(addr, 8); req.writeUInt16BE(count, 10);
    return new Promise((res, rej) => {
      let buf = Buffer.alloc(0);
      const done = (e, v) => { clearTimeout(timer); s.removeListener("data", onData); s.removeListener("close", onClose); e ? rej(e) : res(v); };
      const timer = setTimeout(() => { s.destroy(); done(new Error(`${this.host} unit ${unit}: no reply`)); }, 3000);
      const onClose = () => done(new Error(`${this.host}: connection closed`));
      const onData = (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.length < 9) return;
        const len = buf.readUInt16BE(4);
        if (buf.length < 6 + len) return;
        if (buf.readUInt16BE(0) !== tid) { buf = buf.subarray(6 + len); return; }
        const f = buf.readUInt8(7);
        if (f & 0x80) return done(new Error(`${this.host} unit ${unit}: Modbus exception ${buf.readUInt8(8)}${{ 1: " (function not supported)", 2: " (register does not exist)", 3: " (bad value)", 4: " (device error)" }[buf.readUInt8(8)] ?? ""}`));
        const n = buf.readUInt8(8), data = buf.subarray(9, 9 + n);
        if (fc <= 2) return done(null, Array.from({ length: count }, (_, i) => (data[i >> 3] >> (i & 7)) & 1));
        done(null, Array.from({ length: n / 2 }, (_, i) => data.readUInt16BE(i * 2)));
      };
      s.on("data", onData); s.once("close", onClose);
      s.write(req);
    });
  }
  close() { this.sock?.destroy(); this.sock = null; }
}

export class Plant {
  constructor(ctx) {
    this.ctx = ctx; this.client = null; this.mqttKey = ""; this.latest = new Map(); this.sentAt = new Map(); this.pending = [];
    this.devices = new Map(); this.state = { mqtt: { status: "off", messages: 0, last: null, error: null }, modbus: { status: "off", reads: 0, last: null, errors: {} } };
    this.flushing = null;
  }
  async cfg() { return (await this.ctx.settings.get()).plant ?? {}; }

  /** Starts, restarts or stops the MQTT subscriber to match settings. */
  async apply() {
    const c = (await this.cfg()).mqtt ?? {};
    const key = JSON.stringify([c.url, c.username, c.password, c.topics, c.enabled]);
    if (key === this.mqttKey && this.client) return;
    this.mqttKey = key;
    this.client?.end(true); this.client = null;
    const rules = parseTopics(c.topics);
    if (!c.url || c.enabled === false || !rules.length) { this.state.mqtt = { ...this.state.mqtt, status: c.url ? "no topics" : "off", error: null }; return; }
    this.state.mqtt = { status: "connecting", messages: 0, last: null, error: null };
    const cl = mqtt.connect(c.url, { username: c.username || undefined, password: c.password || undefined, clientId: `afw-${Math.random().toString(16).slice(2, 10)}`, reconnectPeriod: 5000, connectTimeout: 10000 });
    this.client = cl;
    cl.on("connect", () => {
      this.state.mqtt.status = "connected"; this.state.mqtt.error = null;
      cl.subscribe(rules.map((r) => r.topic), { qos: 0 }, (e) => e && (this.state.mqtt.error = e.message));
      activity(this.ctx.db, null, "plant", `MQTT connected to ${c.url.replace(/\/\/[^@]*@/, "//")} (${rules.length} topic${rules.length === 1 ? "" : "s"})`).catch(() => {});
    });
    cl.on("error", (e) => { this.state.mqtt.error = e.message; this.state.mqtt.status = "error"; });
    cl.on("offline", () => { this.state.mqtt.status = "offline"; });
    cl.on("message", (topic, payload) => {
      const rule = rules.find((r) => topicMatch(r.topic, topic));
      if (!rule) return;
      this.state.mqtt.messages++; this.state.mqtt.last = new Date().toISOString();
      for (const r of mqttReadings(rule, topic, payload)) this.take({ ...r, source: "mqtt" });
    });
  }

  /** Keeps the latest value, and queues it for the event log when it changed or the interval passed. */
  take(r) {
    if (!r.asset || !r.metric || r.value === undefined || r.value === null) return;
    const k = `${r.asset}.${r.metric}`, prev = this.latest.get(k);
    const ts = r.ts ? new Date(typeof r.ts === "number" && r.ts < 1e12 ? r.ts * 1000 : r.ts).getTime() || Date.now() : Date.now();
    this.latest.set(k, { asset: r.asset, metric: r.metric, value: r.value, ts, source: r.source });
    const minGap = Number((this.ctx.settings.cache?.plant?.min_interval_s) ?? 10) * 1000;
    const last = this.sentAt.get(k) ?? 0;
    if (prev && String(prev.value) === String(r.value) && Date.now() - last < Math.max(minGap, 60000)) return;
    if (prev && Date.now() - last < minGap) return;
    this.sentAt.set(k, Date.now());
    this.pending.push({ asset: r.asset, metric: r.metric, value: r.value, ts: new Date(ts).toISOString() });
    if (this.pending.length > 5000) this.pending.splice(0, this.pending.length - 5000);
  }

  /** Sends queued readings to the event log (rules there open conditions and wake workers). */
  async flush() {
    if (this.flushing || !this.pending.length) return this.flushing;
    const batch = this.pending.splice(0, 500);
    this.flushing = el("/api/telemetry/ingest", "POST", batch).catch((e) => { this.pending.unshift(...batch.slice(-1000)); throw e; }).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  /** Polls every Modbus point once. */
  async pollModbus() {
    const c = (await this.cfg()).modbus ?? {};
    if (c.enabled === false) { this.state.modbus.status = "off"; return; }
    const { points, errors } = parsePoints(c.points);
    if (!points.length) { this.state.modbus.status = errors.length ? "check points" : "off"; this.state.modbus.errors = Object.fromEntries(errors.map((e, i) => [`line${i}`, e])); return; }
    const errs = {};
    await Promise.all(points.map(async (p) => {
      try { this.take({ asset: p.asset, metric: p.metric, value: await this.readPoint(p), source: "modbus" }); this.state.modbus.reads++; }
      catch (e) { errs[`${p.asset}.${p.metric}`] = e.message; }
    }));
    errors.forEach((e, i) => (errs[`line${i}`] = e));
    this.state.modbus = { status: Object.keys(errs).length === points.length ? "error" : "polling", reads: this.state.modbus.reads, last: new Date().toISOString(), errors: errs, points: points.length };
  }

  async readPoint(p) {
    const key = `${p.host}:${p.port}`;
    if (!this.devices.has(key)) this.devices.set(key, new ModbusTcp(p.host, p.port));
    const words = p.fc <= 2 ? 1 : /32/.test(p.type) ? 2 : 1;
    try { return decode(p, await this.devices.get(key).read(p.unit, p.fc, p.addr, words)); }
    catch (e) { this.devices.get(key)?.close(); throw e; }
  }

  // ── OPC UA: one session per server, all its points read in one call ──
  async opcuaSession(endpoint) {
    this.opc ??= new Map();
    const hit = this.opc.get(endpoint);
    if (hit?.session && !hit.closed) return hit.session;
    const { OPCUAClient, MessageSecurityMode, SecurityPolicy, UserTokenType } = require("node-opcua-client");
    const c = (await this.cfg()).opcua ?? {};
    const client = OPCUAClient.create({ applicationName: "AI Frontline Worker", endpointMustExist: false, securityMode: MessageSecurityMode[c.security_mode || "None"] ?? MessageSecurityMode.None,
      securityPolicy: SecurityPolicy[c.security_policy || "None"] ?? SecurityPolicy.None, connectionStrategy: { maxRetry: 1, initialDelay: 1000, maxDelay: 3000 }, requestedSessionTimeout: 60000 });
    await client.connect(endpoint);
    const session = await client.createSession(c.username ? { type: UserTokenType.UserName, userName: c.username, password: c.password } : undefined);
    const entry = { client, session, closed: false };
    client.on("connection_lost", () => { entry.closed = true; });
    session.on("session_closed", () => { entry.closed = true; });
    this.opc.set(endpoint, entry);
    return session;
  }
  async closeOpc(endpoint) {
    const e = this.opc?.get(endpoint);
    if (!e) return;
    this.opc.delete(endpoint);
    await e.session?.close().catch(() => {}); await e.client?.disconnect().catch(() => {});
  }
  async readOpcua(points) {
    const { AttributeIds, StatusCodes } = require("node-opcua-client");
    const by = new Map();
    for (const p of points) by.set(p.endpoint, [...(by.get(p.endpoint) ?? []), p]);
    const out = [];
    for (const [endpoint, list] of by) {
      try {
        const session = await Promise.race([this.opcuaSession(endpoint), new Promise((_, r) => setTimeout(() => r(new Error(`${endpoint} did not answer`)), 8000))]);
        const vals = await session.read(list.map((p) => ({ nodeId: p.node, attributeId: AttributeIds.Value })));
        list.forEach((p, i) => {
          const dv = vals[i];
          if (dv.statusCode !== StatusCodes.Good) return out.push({ p, error: `${p.node}: ${dv.statusCode.name}` });
          let v = dv.value?.value;
          if (typeof v === "number") v = Math.round(v * p.scale * 1e6) / 1e6; else if (typeof v === "boolean") v = v ? 1 : 0; else if (v != null && typeof v !== "string") v = String(v);
          out.push({ p, value: v });
        });
      } catch (e) { await this.closeOpc(endpoint); for (const p of list) out.push({ p, error: e.message }); }
    }
    return out;
  }

  // ── BACnet/IP: present value of each object ──
  async bacnet() {
    if (this.bac) return this.bac;
    const BACnet = require("@bacnet-js/client");
    const Client = BACnet.default ?? BACnet;
    const port = Number((await this.cfg()).bacnet?.local_port || 47808);
    this.bac = new Client({ port, apduTimeout: 4000 });
    this.bac.on("error", (e) => { this.state.bacnet = { ...(this.state.bacnet ?? {}), error: e.message }; });
    return this.bac;
  }
  async readBacnet(points) {
    const out = [];
    const cl = await this.bacnet();
    for (const p of points) {
      try {
        const r = await cl.readProperty({ address: `${p.host}:${p.port}` }, { type: p.type, instance: p.instance }, 85);
        let v = r.values?.[0]?.value;
        if (typeof v === "number") v = Math.round(v * p.scale * 1e6) / 1e6; else if (typeof v === "boolean") v = v ? 1 : 0;
        out.push({ p, value: v });
      } catch (e) { out.push({ p, error: `${p.host} ${p.type}:${p.instance}: ${e.message}` }); }
    }
    return out;
  }

  /** Polls OPC UA and BACnet points once. */
  async pollOthers() {
    const c = await this.cfg();
    for (const [key, parse, read] of [["opcua", parseOpcua, (x) => this.readOpcua(x)], ["bacnet", parseBacnet, (x) => this.readBacnet(x)]]) {
      const cc = c[key] ?? {};
      const { points, errors } = parse(cc.points);
      if (cc.enabled === false || !points.length) { this.state[key] = { status: errors.length ? "check points" : "off", points: 0, errors: Object.fromEntries(errors.map((e, i) => [`line${i}`, e])) }; continue; }
      const res = await read(points);
      const errs = Object.fromEntries(res.filter((r) => r.error).map((r) => [`${r.p.asset}.${r.p.metric}`, r.error]));
      for (const r of res) if (!r.error && r.value !== undefined && r.value !== null) this.take({ asset: r.p.asset, metric: r.p.metric, value: r.value, source: key });
      errors.forEach((e, i) => (errs[`line${i}`] = e));
      this.state[key] = { status: Object.keys(errs).length >= points.length ? "error" : "polling", points: points.length, reads: (this.state[key]?.reads ?? 0) + res.filter((r) => !r.error).length, last: new Date().toISOString(), errors: errs };
    }
  }

  /** A configured point by name, read now. */
  async readNow(name) {
    const c = await this.cfg();
    const { points } = parsePoints(c.modbus?.points);
    const n = clean(name);
    const pick = (ps) => ps.filter((p) => `${p.asset}.${p.metric}` === n || p.asset === n);
    const list = pick(points);
    const others = [...(await this.readOpcua(pick(parseOpcua(c.opcua?.points).points))), ...(await this.readBacnet(pick(parseBacnet(c.bacnet?.points).points)))];
    for (const r of others) if (!r.error) this.take({ asset: r.p.asset, metric: r.p.metric, value: r.value, source: "read" });
    const all = [...points, ...parseOpcua(c.opcua?.points).points, ...parseBacnet(c.bacnet?.points).points];
    if (!list.length && !others.length) throw Object.assign(new Error(`No point called ${name}. Points: ${all.map((p) => `${p.asset}.${p.metric}`).join(", ") || "none set up"}`), { status: 404 });
    const out = others.map((r) => (r.error ? { point: `${r.p.asset}.${r.p.metric}`, error: r.error } : { point: `${r.p.asset}.${r.p.metric}`, value: r.value }));
    for (const p of list) {
      try { const value = await this.readPoint(p); this.take({ asset: p.asset, metric: p.metric, value, source: "modbus" }); out.push({ point: `${p.asset}.${p.metric}`, value }); }
      catch (e) { out.push({ point: `${p.asset}.${p.metric}`, error: e.message }); }
    }
    return out;
  }

  /** Latest values: from this engine first, then what the event log has (other sources). */
  async live({ asset } = {}) {
    const mine = [...this.latest.values()].filter((r) => !asset || r.asset.includes(clean(asset)));
    const logged = await el(`/api/telemetry${asset ? `?asset=${encodeURIComponent(asset)}` : ""}`).catch(() => []);
    const seen = new Set(mine.map((r) => `${r.asset}.${r.metric}`));
    return [...mine.map((r) => ({ ...r, ts: new Date(r.ts).toISOString() })), ...logged.filter((r) => !seen.has(`${r.asset}.${r.metric}`)).map((r) => ({ ...r, source: "log" }))]
      .sort((a, b) => a.asset.localeCompare(b.asset) || a.metric.localeCompare(b.metric)).slice(0, 300);
  }

  async status() {
    const c = await this.cfg();
    return { mqtt: { ...this.state.mqtt, url: c.mqtt?.url ? c.mqtt.url.replace(/\/\/[^@]*@/, "//") : null, topics: parseTopics(c.mqtt?.topics).length },
      modbus: { ...this.state.modbus, points: parsePoints(c.modbus?.points).points.length },
      opcua: { status: "off", ...(this.state.opcua ?? {}), points: parseOpcua(c.opcua?.points).points.length },
      bacnet: { status: "off", ...(this.state.bacnet ?? {}), points: parseBacnet(c.bacnet?.points).points.length },
      values: this.latest.size, queued: this.pending.length };
  }

  async tick() {
    await this.apply();
    const every = Number((await this.cfg()).modbus?.every_s ?? 10) * 1000;
    if (!this.lastPoll || Date.now() - this.lastPoll >= every) { this.lastPoll = Date.now(); await this.pollModbus(); await this.pollOthers(); }
    await this.flush().catch(() => {});
  }

  stop() { this.client?.end(true); for (const d of this.devices.values()) d.close(); for (const k of this.opc?.keys() ?? []) this.closeOpc(k); try { this.bac?.close(); } catch { /* closed */ } }
}
