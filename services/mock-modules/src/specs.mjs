/**
 * OpenAPI 3.1 connector specs for each enterprise module.
 * The mock server implements exactly these paths, so the same files work
 * against the mocks and, after changing `servers`, against the real modules.
 * Export them to tools/openapi with:  npm run export-openapi
 */
const obj = { type: "object", additionalProperties: true };
const body = (props, required = []) => ({ required: true, content: { "application/json": { schema: { type: "object", required, properties: props } } } });
const ok = (d = "OK") => ({ "200": { description: d, content: { "application/json": { schema: obj } } } });
const s = (description, extra = {}) => ({ type: "string", description, ...extra });
const pathParam = (name) => ({ name, in: "path", required: true, schema: { type: "string" } });
const query = (name, description) => ({ name, in: "query", required: false, schema: { type: "string" }, description });

function doc(id, title, description, paths, security = [{ bearer: [] }]) {
  return {
    openapi: "3.1.0",
    info: { title, version: "0.1.0", description },
    servers: [{ url: `http://mocks:8090/${id}`, description: "Mock module (change to the real module URL)" }],
    security,
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    paths
  };
}

export const SPECS = {
  vms: doc("vms", "VMS", "Cameras, alerts, snapshots and the devices the VMS controls: PA speakers, sirens, gates.", {
    "/cameras": { get: { operationId: "vmsListCameras", summary: "List cameras with zone and status", responses: ok() } },
    "/alerts": { get: { operationId: "vmsRecentAlerts", summary: "Recent alerts", parameters: [query("zone", "Filter by zone")], responses: ok() } },
    "/snapshot": { post: { operationId: "vmsSnapshot", summary: "Take a still from a camera (proof photo)", requestBody: body({ camera: s("Camera id") }, ["camera"]), responses: ok() } },
    "/pa/announce": { post: { operationId: "vmsAnnounce", summary: "Play an announcement on a PA zone in a language", requestBody: body({ device: s("e.g. pa.zone_2"), text: s("What to say"), language: s("hi, gu, ta, en …") }, ["device", "text"]), responses: ok() } },
    "/siren": { post: { operationId: "vmsSiren", summary: "Sound a camera-linked siren", requestBody: body({ device: s("e.g. siren.cam_14"), duration_s: { type: "integer" } }, ["device"]), responses: ok() } },
    "/gate": { post: { operationId: "vmsGate", summary: "Open or close a gate or barrier on the VMS", requestBody: body({ device: s("e.g. gate.3"), action: s("open or close", { enum: ["open", "close"] }) }, ["device", "action"]), responses: ok() } }
  }),
  home_assistant: doc("ha", "Home Assistant", "Hooters, beacons, lights, relays and fans through the Home Assistant REST API (long-lived token).", {
    "/api/states": { get: { operationId: "haStates", summary: "All device states", responses: ok() } },
    "/api/states/{entity_id}": { get: { operationId: "haState", summary: "One device state", parameters: [pathParam("entity_id")], responses: ok() } },
    "/api/services/{domain}/{service}": { post: { operationId: "haCallService", summary: "Switch a device, e.g. domain=switch service=turn_on entity_id=beacon.conveyor_2", parameters: [pathParam("domain"), pathParam("service")], requestBody: body({ entity_id: s("Device id"), duration_s: { type: "integer", description: "Mock only: turn off again after this many seconds" } }, ["entity_id"]), responses: ok() } }
  }),
  erp: doc("erp", "ERP", "Permits, work orders and the shift roster.", {
    "/permits": { get: { operationId: "erpFindPermits", summary: "Find permits for a person or zone, valid now or not", parameters: [query("person", "Name or badge"), query("zone", "Zone id")], responses: ok() } },
    "/permits/{id}": { get: { operationId: "erpGetPermit", parameters: [pathParam("id")], responses: ok() } },
    "/work-orders": { get: { operationId: "erpListWorkOrders", parameters: [query("status", "open or closed")], responses: ok() }, post: { operationId: "erpCreateWorkOrder", summary: "Create a work order for a job", requestBody: body({ event_id: s("Event ID"), title: s("Short title"), zone: s("Zone"), owner: s("Person responsible"), kind: s("work_order, incident or log") }, ["title"]), responses: ok() } },
    "/work-orders/{id}": { get: { operationId: "erpGetWorkOrder", summary: "Status of a work order (the Follow-up Agent checks this)", parameters: [pathParam("id")], responses: ok() } },
    "/work-orders/{id}/close": { post: { operationId: "erpCloseWorkOrder", parameters: [pathParam("id")], requestBody: body({ note: s("Closing note"), proof_ref: s("Snapshot id") }), responses: ok() } },
    "/roster": { get: { operationId: "erpRoster", summary: "Shift roster", responses: ok() } }
  }),
  people: doc("people", "People", "Who is on shift in which zone, their supervisor, and job cards on the frontline worker app.", {
    "/shift": { get: { operationId: "peopleOnShift", summary: "People on shift, by zone, with role, language and phone", parameters: [query("zone", "Zone id"), query("role", "e.g. supervisor, area_in_charge, maintenance")], responses: ok() } },
    "/assign": { post: { operationId: "peopleAssign", summary: "Push a job card to a person's frontline app", requestBody: body({ event_id: s("Event ID"), to: s("Person id or role"), task: s("What to do"), zone: s("Zone") }, ["to", "task"]), responses: ok() } },
    "/jobs": { get: { operationId: "peopleJobs", summary: "Job cards and whether they were acknowledged", parameters: [query("event_id", "Event ID")], responses: ok() } },
    "/jobs/{id}/ack": { post: { operationId: "peopleAcknowledge", summary: "Mark a job card acknowledged (normally done by the worker app)", parameters: [pathParam("id")], requestBody: body({ by: s("Person") }), responses: ok() } }
  }),
  sumi: doc("sumi", "Sumi", "Calls, WhatsApp and email to people in their own language. Results come back to the callback URL.", {
    "/call": { post: { operationId: "sumiCall", summary: "Phone a person and talk in their language; result is posted to the callback", requestBody: body({ to: s("Person name"), phone: s("Phone number"), language: s("hi, gu, ta, en …"), message: s("What the call is about"), followup_id: s("FU-… to log the result against"), event_id: s("Event ID") }, ["to", "message"]), responses: ok() } },
    "/whatsapp": { post: { operationId: "sumiWhatsApp", summary: "Send a WhatsApp message; replies are posted to the callback", requestBody: body({ to: s("Person name"), phone: s("Phone number"), language: s("Language"), message: s("Text"), followup_id: s("FU-…"), event_id: s("Event ID") }, ["to", "message"]), responses: ok() } },
    "/email": { post: { operationId: "sumiEmail", summary: "Send an email", requestBody: body({ to: s("Person or address"), subject: s("Subject"), message: s("Body"), followup_id: s("FU-…") }, ["to", "message"]), responses: ok() } },
    "/conversations/{id}": { get: { operationId: "sumiConversation", summary: "State and transcript summary of a call or chat", parameters: [pathParam("id")], responses: ok() } }
  }),
  training: doc("training", "Model training", "Model list and scores; send clips for review or retraining.", {
    "/models": { get: { operationId: "trainingModels", summary: "Models with their latest score", responses: ok() } },
    "/clips": { post: { operationId: "trainingSendClip", summary: "Send a clip or still for review", requestBody: body({ event_id: s("Event ID"), camera: s("Camera"), reason: s("Why, e.g. low confidence 0.62") }, ["reason"]), responses: ok() } },
    "/check": { post: { operationId: "trainingCheck", summary: "Second-opinion check of an alert by the deployed model; returns a score 0-1", requestBody: body({ event_id: s("Event ID"), model: s("Model id, e.g. person-in-zone"), camera: s("Camera"), snapshot_id: s("Snapshot"), alert: s("Alert type") }, ["model"]), responses: ok() } },
    "/feedback": { post: { operationId: "trainingFeedback", summary: "Human feedback on an alert (confirmed or false alarm) to retrain the model", requestBody: body({ event_id: s("Event ID"), model: s("Model id"), verdict: s("confirmed | false_alarm"), score: { type: "number" }, note: s("What the person said"), by: s("Who reviewed"), snapshot_id: s("Snapshot") }, ["model", "verdict"]), responses: ok() } }
  })
};
