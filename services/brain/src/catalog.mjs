// Ready-made integrations for Settings → Integrations. Each becomes tools the workers can use.
// "official" = published by the vendor; "community" = open-source; "generic" = works with anything of that kind.
// Facts checked Dec 2026; vendors change URLs and sign-in, so every card has a Test button.

const url = (key, label, placeholder, extra = {}) => ({ key, label, placeholder, ...extra });

export const CATALOG = [
  {
    id: "home-assistant-mcp", name: "Home Assistant", vendor: "Home Assistant", category: "Plant devices", status: "official", type: "mcp",
    summary: "Sirens, beacons, lights, relays and sensors through Home Assistant's built-in MCP server.",
    fields: [url("url", "MCP server URL", "http://homeassistant.local:8123/api/mcp"), url("token", "Access token", "Long-lived token (Profile → Security)", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Turn it on in Home Assistant: Settings → System → AI → Model Context Protocol. Safety still applies: conveyor, crane and power isolation stay blocked.",
    docs: "https://www.home-assistant.io/integrations/mcp_server/"
  },
  {
    id: "sap-odata", name: "SAP S/4HANA (OData API)", vendor: "SAP", category: "ERP", status: "official", type: "openapi",
    summary: "Work orders, notifications, materials and purchase orders through SAP's standard OData APIs.",
    fields: [url("spec_url", "OpenAPI file URL", "OpenAPI JSON of the API, e.g. Maintenance Order (from SAP Business Accelerator Hub)"), url("base_url", "API address", "https://my-s4.example.com/sap/opu/odata/sap/API_MAINTENANCEORDER"), url("token", "Password or token", "Basic user:password or a bearer token", { secret: true })],
    defaults: { auth: "basic" },
    notes: "Download the API's OpenAPI file from SAP Business Accelerator Hub and paste its URL, or upload it. Use a technical user with only the rights the workers need.",
    docs: "https://api.sap.com/"
  },
  {
    id: "sap-mcp-gateway", name: "SAP via MCP gateway", vendor: "SAP / AWS", category: "ERP", status: "official", type: "mcp",
    summary: "SAP systems through an MCP server: SAP Integration Suite's MCP gateway or the AWS for SAP MCP Server.",
    fields: [url("url", "MCP server URL", "https://…/mcp"), url("token", "Access token", "OAuth or bearer token", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Use the URL your SAP BTP or AWS team gives you. Agents see the SAP OData services the gateway exposes.",
    docs: "https://aws.amazon.com/about-aws/whats-new/2026/05/aws-sap-mcp-amazon-bedrock/"
  },
  {
    id: "oracle-ords-mcp", name: "Oracle Database (ORDS)", vendor: "Oracle", category: "Database", status: "official", type: "mcp",
    summary: "Query Oracle Database through the /mcp endpoint built into Oracle REST Data Services.",
    fields: [url("url", "ORDS MCP URL", "https://ords.example.com/ords/…/mcp"), url("token", "Access token", "OAuth token for a least-privilege database user", { secret: true })],
    defaults: { auth: "bearer", read_only: true },
    notes: "Read-only by default. Give the workers a database user that can only see the tables they need.",
    docs: "https://www.oracle.com/mcp/"
  },
  {
    id: "oracle-sqlcl", name: "Oracle Database (SQLcl)", vendor: "Oracle", category: "Database", status: "official", type: "mcp_stdio",
    summary: "Oracle's SQLcl run as a local MCP server, using its saved connections.",
    fields: [url("command", "Command", "sql"), url("args", "Arguments", "-mcp")],
    defaults: { command: "sql", args: "-mcp", read_only: true },
    notes: "SQLcl must be installed where the worker engine runs (build a custom engine image, or run it on the server and use the ORDS option instead).",
    docs: "https://www.oracle.com/sqlcl/"
  },
  {
    id: "dynamics365-erp", name: "Microsoft Dynamics 365 ERP", vendor: "Microsoft", category: "ERP", status: "official", type: "mcp",
    summary: "Finance and Supply Chain data and actions through the Dynamics 365 ERP MCP server.",
    fields: [url("url", "MCP server URL", "From your Dynamics 365 environment"), url("token", "Entra ID access token", "Bearer token for an agent user", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Add this platform on the Allowed MCP Clients page in Dynamics 365 first. The agent works with the same rights as its Dynamics user.",
    docs: "https://learn.microsoft.com/dynamics365/fin-ops-core/dev-itpro/copilot/copilot-mcp"
  },
  {
    id: "opcua", name: "OPC UA (PLC, SCADA, historian)", vendor: "Community", category: "Industrial", status: "community", type: "mcp_stdio",
    summary: "Read live tags, history and alarms from any OPC UA server: PLCs, SCADA gateways, Kepware, Ignition.",
    fields: [url("command", "Command", "e.g. npx"), url("args", "Arguments", "e.g. -y <opc-ua-mcp-package>"), url("env", "Settings", "OPCUA_SERVER_URL=opc.tcp://192.168.1.10:4840")],
    defaults: { read_only: true },
    notes: "Several open-source OPC UA MCP servers exist; pick one and keep it read-only. Workers never write to PLCs.",
    docs: "https://mcpservers.org/servers/industriagents/opcua-mcp"
  },
  {
    id: "vms-inbox", name: "Any VMS or camera AI (alert webhook)", vendor: "Milestone, Genetec, Hikvision, Axis, Frigate…", category: "Cameras", status: "generic", type: "inbox",
    summary: "Your VMS sends its events to a link here. Map its fields once; its alerts then start the workflows.",
    fields: [], defaults: {},
    notes: "Most VMSs can send an HTTP request on an event or rule. Paste one sample event to map the fields.",
    docs: null
  },
  {
    id: "mcp-http", name: "Any MCP server (link)", vendor: "Any", category: "Generic", status: "generic", type: "mcp",
    summary: "Connect any MCP server that has a URL.",
    fields: [url("url", "MCP server URL", "https://…/mcp"), url("token", "Token", "Optional", { secret: true }), url("header_name", "Token header", "Authorization (default)")],
    defaults: { auth: "bearer" }, notes: "Changes made in outside systems always wait for a person to approve.", docs: "https://modelcontextprotocol.io/"
  },
  {
    id: "mcp-stdio", name: "Any MCP server (command)", vendor: "Any", category: "Generic", status: "generic", type: "mcp_stdio",
    summary: "Run an MCP server as a command next to the worker engine.",
    fields: [url("command", "Command", "e.g. npx"), url("args", "Arguments", "e.g. -y @scope/server"), url("env", "Settings", "KEY=value, one per line")],
    defaults: {}, notes: "The command must exist inside the worker engine container (Node.js is there; Python is not).", docs: null
  },
  {
    id: "openapi", name: "Any REST API (OpenAPI)", vendor: "Any", category: "Generic", status: "generic", type: "openapi",
    summary: "Maximo, HRMS, access control, your own apps: anything with an OpenAPI file.",
    fields: [url("spec_url", "OpenAPI file URL", "https://…/openapi.json"), url("base_url", "API address", "Leave empty to use the file's server"), url("token", "Token", "Optional", { secret: true }), url("header_name", "Token header", "Authorization (default)")],
    defaults: { auth: "bearer" }, notes: "Each operation becomes a tool. Tick read-only if workers should only look.", docs: null
  }
];

/** Headers for a saved connector from its token settings. */
export function authHeaders(c) {
  const h = { ...(c.headers ?? {}) };
  if (c.token) {
    const name = c.header_name || "authorization";
    if (/^authorization$/i.test(name)) h.authorization = c.auth === "basic" ? (c.token.startsWith("Basic ") ? c.token : `Basic ${Buffer.from(c.token).toString("base64")}`) : (/^(Bearer|Basic) /.test(c.token) ? c.token : `Bearer ${c.token}`);
    else h[name] = c.token;
  }
  return h;
}

export function parseEnv(text) {
  if (!text) return {};
  if (typeof text === "object") return text;
  return Object.fromEntries(String(text).split(/\n|;/).map((l) => l.trim()).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
}
export function parseArgs(text) {
  if (Array.isArray(text)) return text;
  return String(text ?? "").match(/"[^"]*"|\S+/g)?.map((a) => a.replace(/^"|"$/g, "")) ?? [];
}

/** Reads a value from an event by a simple path: "data.zone", "objects[0].label", "$.score". */
export function pick(obj, path) {
  if (path == null || path === "") return undefined;
  const parts = String(path).replace(/^\$\.?/, "").replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur = obj;
  for (const p of parts) { if (cur == null) return undefined; cur = cur[p]; }
  return cur;
}

/** Turns a VMS event into our alert using the inbox's field map. */
export function mapEvent(inbox, body) {
  const m = inbox.mapping ?? {};
  const out = { type: "vms_alert", source: inbox.id, module: inbox.defaults?.module ?? "vms" };
  for (const k of ["alert", "zone", "camera", "confidence", "text", "snapshot_id"]) {
    const v = pick(body, m[k]);
    out[k] = v !== undefined && v !== null && v !== "" ? v : inbox.defaults?.[k];
  }
  // Value translation, e.g. {"Person in zone": "person_in_zone"}
  if (inbox.alert_values && out.alert != null && inbox.alert_values[out.alert]) out.alert = inbox.alert_values[out.alert];
  if (inbox.zone_values && out.zone != null && inbox.zone_values[out.zone]) out.zone = inbox.zone_values[out.zone];
  if (out.confidence != null) { const n = Number(out.confidence); out.confidence = Number.isFinite(n) ? (n > 1 ? n / 100 : n) : undefined; }
  if (out.camera != null) out.camera = String(out.camera);
  if (inbox.workflow_id) out.workflow_id = inbox.workflow_id;
  return out;
}
