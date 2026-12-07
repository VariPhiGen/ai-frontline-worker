import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePoints, decode, mqttReadings, topicMatch, parseTopics } from "../src/plant.mjs";
import { heatIndex, band, check, normItems } from "../src/field.mjs";
import { punches, when, parseIcs, parseCsv } from "../src/workforce.mjs";

test("Modbus point lines", () => {
  const { points, errors } = parsePoints("dg1.oil = 10.0.0.5:5020 1 hr40 u16 0.1\ndg1.kw = 10.0.0.5 2 40101 f32sw\npump.run = 10.0.0.6 1 co5\nx = bad\n# note");
  assert.equal(points.length, 3);
  assert.deepEqual([points[0].fc, points[0].addr, points[0].port, points[0].scale], [3, 40, 5020, 0.1]);
  assert.deepEqual([points[1].fc, points[1].addr, points[1].port, points[1].unit], [3, 100, 502, 2]);
  assert.equal(points[2].fc, 1);
  assert.equal(errors.length, 1);
});

test("register decoding", () => {
  const f = Buffer.alloc(4); f.writeFloatBE(312.5);
  assert.equal(decode({ type: "u16", scale: 0.1 }, [925]), 92.5);
  assert.equal(decode({ type: "s16", scale: 1 }, [0xfff4]), -12);
  assert.equal(decode({ type: "f32", scale: 1 }, [f.readUInt16BE(0), f.readUInt16BE(2)]), 312.5);
  assert.equal(decode({ type: "f32sw", scale: 1 }, [f.readUInt16BE(2), f.readUInt16BE(0)]), 312.5);
  assert.equal(decode({ type: "u32", scale: 1 }, [1, 2]), 65538);
});

test("MQTT topics and payloads", () => {
  assert.ok(topicMatch("plant/+/status", "plant/l2/status"));
  assert.ok(topicMatch("plant/#", "plant/a/b/c"));
  assert.ok(!topicMatch("plant/+", "plant/a/b"));
  const [r] = parseTopics("plant/dg1/oil = dg1.oil_temp");
  assert.deepEqual(mqttReadings(r, "plant/dg1/oil", Buffer.from("88.5")), [{ asset: "dg1", metric: "oil_temp", value: 88.5 }]);
  const js = mqttReadings({ topic: "f/#" }, "factory/line2/status", Buffer.from('{"speed":1.4,"motor":{"temp_c":61},"ts":1700000000}'));
  assert.deepEqual(js.map((x) => `${x.asset}.${x.metric}=${x.value}`), ["line2.speed=1.4", "line2.motor_temp_c=61"]);
  assert.equal(mqttReadings({ topic: "#" }, "a/b", Buffer.from('{"value":5,"metric":"level"}'))[0].metric, "level");
});

test("heat index and bands", () => {
  assert.equal(heatIndex(25, 80), 25);
  const hi = heatIndex(40, 45);
  assert.ok(hi > 49 && hi < 53, String(hi));
  assert.equal(band(hi).id, "danger");
  assert.equal(band(30).id, "caution");
});

test("checklist findings", () => {
  const items = normItems(["Guard fitted?", { text: "Oil", min: 40, max: 90, unit: "%" }, { text: "Leak?", expect: "no" }, { text: "Photo", kind: "photo" }, { text: "Remarks", kind: "text", required: false }]);
  assert.equal(items[1].kind, "number");
  const r = check(items, [{ value: "no" }, { value: "95" }, { value: "no" }, { photo_id: "ph_1" }, {}]);
  assert.deepEqual(r.findings.map((f) => f.item), [0, 1]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(check(items, [{ value: "haan" }, { value: "50" }, {}, {}, {}]).missing, ["Leak?", "Photo"]);
});

test("attendance rows in many shapes", () => {
  const a = punches({ "Employee Code": "E1", "Employee Name": "Ravi", Date: "07/12/2026", "Check In": "06:04", "Check Out": "14:10" }, "+05:30");
  assert.deepEqual(a.map((p) => [p.kind, p.at.toISOString()]), [["in", "2026-12-07T00:34:00.000Z"], ["out", "2026-12-07T08:40:00.000Z"]]);
  const b = punches({ userId: "77", timestamp: "2026-12-07 22:01:00", direction: "OUT" }, "+05:30");
  assert.equal(b[0].kind, "out"); assert.equal(b[0].employee_id, "77");
  assert.equal(when("07/12/2026 2:05 PM", null, "+05:30").toISOString(), "2026-12-07T08:35:00.000Z");
  assert.equal(parseCsv('a,b\n"x, y",2\n')[0].a, "x, y");
});

test("iCal events with repeats", () => {
  const t = new Date(Date.now() + 86400000).toISOString().slice(0, 10).replace(/-/g, "");
  const ev = parseIcs(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:${t}T090000\r\nDTEND:${t}T100000\r\nSUMMARY:Shut\\, down\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\nEND:VCALENDAR`, "+05:30");
  assert.equal(ev.length, 3);
  assert.equal(ev[0].title, "Shut, down");
  assert.equal(ev[1].start - ev[0].start, 7 * 86400000);
});

import { parseOpcua, parseBacnet } from "../src/plant.mjs";
import { presenceEvent, deviceEvent } from "../src/safety.mjs";
import { summarize, influxCsv, rel } from "../src/records.mjs";

test("OPC UA and BACnet point lines", () => {
  const o = parseOpcua("b.t = opc.tcp://h:4840 ns=2;s=Boiler1.Temp 0.1\nx = bad");
  assert.deepEqual([o.points[0].endpoint, o.points[0].node, o.points[0].scale], ["opc.tcp://h:4840", "ns=2;s=Boiler1.Temp", 0.1]);
  assert.equal(o.errors.length, 1);
  const b = parseBacnet("ahu.t = 10.0.0.4 ai:3\nfire.a = 10.0.0.5:47809 binary-input:1 1\nx.y = h zz:1");
  assert.deepEqual(b.points.map((p) => [p.port, p.type, p.instance]), [[47808, 0, 3], [47809, 3, 1]]);
  assert.equal(b.errors.length, 1);
});

test("access and device events in many shapes", () => {
  const a = presenceEvent({ CardNo: "C-1", DoorName: "Main gate", Direction: "OUT", EventTime: "2026-12-07 10:00:00" });
  assert.deepEqual([a.badge, a.zone, a.kind], ["C-1", "Main gate", "out"]);
  assert.equal(presenceEvent({ card: "C-2", event: "Access Denied" }).denied, true);
  const g = deviceEvent({ serial: "GX", gas: "h2s", ppm: "12", level: "High" });
  assert.deepEqual([g.type, g.gas, g.value, g.level], ["gas", "H2S", 12, "high"]);
  assert.equal(deviceEvent({ alarm: "Man Down", tag: "T1" }).type, "man_down");
  assert.equal(deviceEvent({ event: "SOS pressed" }).type, "sos");
});

test("history helpers", () => {
  const s = summarize([{ ts: "a", value: 3 }, { ts: "b", value: 9 }, { ts: "c", value: 6 }]);
  assert.deepEqual([s.min, s.max, s.avg, s.max_at, s.count], [3, 9, 6, "b", 3]);
  const rows = influxCsv("#datatype,string\r\n,result,table,_time,_value\r\n,_result,0,2026-12-07T00:00:00Z,5\r\n\r\n");
  assert.equal(rows[0]._value, "5");
  assert.ok(Math.abs(rel("2h").getTime() - (Date.now() - 72e5)) < 1000);
});

import { nameDistance } from "../src/people.mjs";
test("name spellings", () => {
  assert.equal(nameDistance("Nitish", "Nithish"), 0);
  assert.equal(nameDistance("Suresh", "Sooresh"), 0);
  assert.equal(nameDistance("Vikas", "Wikas"), 0);
  assert.ok(nameDistance("Ravi", "Mohan") > 2);
});

import { readFileSync } from "node:fs";
test("tools a worker must always have are never behind Tool Search", () => {
  const src = readFileSync(new URL("../src/llm.mjs", import.meta.url), "utf8");
  const core = new RegExp(src.match(/const CORE_TOOLS = \/(.+)\/;/)[1]);
  for (const t of ["sumi_agent_create", "sumi_result", "sumi_call", "people_find", "people_contact", "workorder_create", "incident_report", "muster_status", "meter_record", "send_message", "channel_ensure"]) assert.ok(core.test(t), t);
});
