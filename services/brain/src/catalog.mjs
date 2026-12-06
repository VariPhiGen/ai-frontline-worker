// Ready-made integrations for Settings → Integrations. Each becomes tools the workers can use.
// "official" = published by the vendor; "community" = open-source; "generic" = works with anything of that kind.
// Facts checked Dec 2026; vendors change URLs and sign-in, so every card has a Test button.

const url = (key, label, placeholder, extra = {}) => ({ key, label, placeholder, ...extra });

export const CATALOG = [
  {
    id: "home-assistant-mcp", logo: "/static/logo-homeassistant.svg", name: "Home Assistant", vendor: "Home Assistant", category: "Devices", status: "official", type: "mcp",
    summary: "Sirens, beacons, lights, relays and sensors through Home Assistant's built-in MCP server.",
    fields: [url("url", "MCP server URL", "http://homeassistant.local:8123/api/mcp"), url("token", "Access token", "Long-lived token (Profile → Security)", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Turn it on in Home Assistant: Settings → System → AI → Model Context Protocol. Safety still applies: conveyor, crane and power isolation stay blocked.",
    docs: "https://www.home-assistant.io/integrations/mcp_server/"
  },
  {
    id: "sap-odata", logo: "/static/logo-sap.svg", name: "SAP S/4HANA (OData API)", vendor: "SAP", category: "ERP", status: "official", type: "openapi",
    summary: "Work orders, notifications, materials and purchase orders through SAP's standard OData APIs.",
    fields: [url("spec_url", "OpenAPI file URL", "OpenAPI JSON of the API, e.g. Maintenance Order (from SAP Business Accelerator Hub)"), url("base_url", "API address", "https://my-s4.example.com/sap/opu/odata/sap/API_MAINTENANCEORDER"), url("token", "Password or token", "Basic user:password or a bearer token", { secret: true })],
    defaults: { auth: "basic" },
    notes: "Download the API's OpenAPI file from SAP Business Accelerator Hub and paste its URL, or upload it. Use a technical user with only the rights the workers need.",
    docs: "https://api.sap.com/"
  },
  {
    id: "sap-mcp-gateway", logo: "/static/logo-sap.svg", name: "SAP via MCP gateway", vendor: "SAP / AWS", category: "ERP", status: "official", type: "mcp",
    summary: "SAP systems through an MCP server: SAP Integration Suite's MCP gateway or the AWS for SAP MCP Server.",
    fields: [url("url", "MCP server URL", "https://…/mcp"), url("token", "Access token", "OAuth or bearer token", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Use the URL your SAP BTP or AWS team gives you. Agents see the SAP OData services the gateway exposes.",
    docs: "https://aws.amazon.com/about-aws/whats-new/2026/05/aws-sap-mcp-amazon-bedrock/"
  },
  {
    id: "oracle-ords-mcp", logo: "/static/logo-oracle.png", name: "Oracle Database (ORDS)", vendor: "Oracle", category: "Database", status: "official", type: "mcp",
    summary: "Query Oracle Database through the /mcp endpoint built into Oracle REST Data Services.",
    fields: [url("url", "ORDS MCP URL", "https://ords.example.com/ords/…/mcp"), url("token", "Access token", "OAuth token for a least-privilege database user", { secret: true })],
    defaults: { auth: "bearer", read_only: true },
    notes: "Read-only by default. Give the workers a database user that can only see the tables they need.",
    docs: "https://www.oracle.com/mcp/"
  },
  {
    id: "oracle-sqlcl", logo: "/static/logo-oracle.png", name: "Oracle Database (SQLcl)", vendor: "Oracle", category: "Database", status: "official", type: "mcp_stdio",
    summary: "Oracle's SQLcl run as a local MCP server, using its saved connections.",
    fields: [url("command", "Command", "sql"), url("args", "Arguments", "-mcp")],
    defaults: { command: "sql", args: "-mcp", read_only: true },
    notes: "SQLcl must be installed where the worker engine runs (build a custom engine image, or run it on the server and use the ORDS option instead).",
    docs: "https://www.oracle.com/sqlcl/"
  },
  {
    id: "dynamics365-erp", logo: "/static/logo-microsoft.png", name: "Microsoft Dynamics 365 ERP", vendor: "Microsoft", category: "ERP", status: "official", type: "mcp",
    summary: "Finance and Supply Chain data and actions through the Dynamics 365 ERP MCP server.",
    fields: [url("url", "MCP server URL", "From your Dynamics 365 environment"), url("token", "Entra ID access token", "Bearer token for an agent user", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Add this platform on the Allowed MCP Clients page in Dynamics 365 first. The agent works with the same rights as its Dynamics user.",
    docs: "https://learn.microsoft.com/dynamics365/fin-ops-core/dev-itpro/copilot/copilot-mcp"
  },
  {
    id: "opcua", logo: "/static/logo-opcua.png", name: "OPC UA (PLC, SCADA, historian)", vendor: "Community", category: "Industrial", status: "community", type: "mcp_stdio",
    summary: "Read live tags, history and alarms from any OPC UA server: PLCs, SCADA gateways, Kepware, Ignition.",
    fields: [url("command", "Command", "e.g. npx"), url("args", "Arguments", "e.g. -y <opc-ua-mcp-package>"), url("env", "Settings", "OPCUA_SERVER_URL=opc.tcp://192.168.1.10:4840")],
    defaults: { read_only: true },
    notes: "Several open-source OPC UA MCP servers exist; pick one and keep it read-only. Workers never write to PLCs.",
    docs: "https://mcpservers.org/servers/industriagents/opcua-mcp"
  },
  {
    id: "zoho-crm", logo: "/static/logo-zoho.svg", name: "Zoho CRM", vendor: "Zoho", category: "CRM", status: "official", type: "mcp",
    summary: "Leads, deals, contacts, tasks and notes through Zoho CRM's built-in MCP servers.",
    fields: [url("url", "MCP server URL", "From Zoho CRM: Setup → Developer Hub → MCP for AI agents"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Zoho CRM has pre-built MCP servers (data, insights, customization, automation). Pick the one with only the rights the workers need.",
    docs: "https://www.zoho.com/crm/developer/docs/mcp/overview.html"
  },
  {
    id: "zoho-mcp", logo: "/static/logo-zoho.svg", name: "Zoho apps (Books, Desk, Cliq…)", vendor: "Zoho", category: "CRM", status: "official", type: "mcp",
    summary: "One MCP server across Zoho apps such as Books, Desk, Mail, Projects and Cliq, built in the Zoho MCP console.",
    fields: [url("url", "MCP server URL", "From the Zoho MCP console"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer" }, notes: "Choose the tools the server exposes in the Zoho MCP console; workers only see those.", docs: "https://www.zoho.com/mcp"
  },
  {
    id: "hubspot", logo: "/static/logo-hubspot.svg", name: "HubSpot", vendor: "HubSpot", category: "CRM", status: "official", type: "mcp",
    summary: "Read and update contacts, companies, deals and tickets through HubSpot's remote MCP server.",
    fields: [url("url", "MCP server URL", "https://mcp.hubspot.com"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer", url: "https://mcp.hubspot.com" }, notes: "Uses OAuth. Paste an access token from a HubSpot app with the CRM scopes you need.", docs: "https://mcp.hubspot.com"
  },
  {
    id: "salesforce", logo: "/static/logo-salesforce.png", name: "Salesforce", vendor: "Salesforce", category: "CRM", status: "official", type: "mcp",
    summary: "Salesforce-hosted MCP servers: records, flows, Apex actions and queries, with Salesforce permissions applied.",
    fields: [url("url", "MCP server URL", "Hosted MCP server URL from your org"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer" }, notes: "Needs Enterprise Edition or above. The worker acts with the rights of the connected Salesforce user.", docs: "https://developer.salesforce.com/blogs/2026/04/salesforce-hosted-mcp-servers-are-now-generally-available"
  },
  {
    id: "samsara", logo: "/static/logo-samsara.png", name: "Samsara (fleet)", vendor: "Samsara", category: "Logistics", status: "official", type: "mcp",
    summary: "Live fleet data: vehicles, locations, drivers, safety events, through Samsara's hosted MCP server.",
    fields: [url("url", "MCP server URL", "https://mcp.samsara.com/v2/mcp"), url("token", "Access token", "Samsara sign-in token", { secret: true })],
    defaults: { auth: "bearer", url: "https://mcp.samsara.com/v2/mcp", read_only: true }, notes: "Read-only fleet data. EU organisations use Samsara's EU endpoint.", docs: "https://developers.samsara.com/docs/mcp"
  },
  {
    id: "geotab", logo: "/static/logo-geotab.png", name: "Geotab (fleet)", vendor: "Geotab", category: "Logistics", status: "official", type: "mcp",
    summary: "MyGeotab fleet telematics: trips, locations, faults and driver data, read live.",
    fields: [url("url", "MCP server URL", "From Geotab's MCP setup"), url("token", "Access token", "", { secret: true })],
    defaults: { auth: "bearer", read_only: true }, notes: "Fleet data is read live from MyGeotab; nothing is copied.", docs: "https://developers.geotab.com/ai/mcp/mygeotab"
  },
  {
    id: "shiprocket", logo: "/static/logo-shiprocket.png", name: "Shiprocket (shipping)", vendor: "Shiprocket", category: "Logistics", status: "official", type: "mcp_stdio",
    summary: "Courier rates, create and track shipments across Indian couriers through Shiprocket's MCP server.",
    fields: [url("command", "Command", "npm"), url("args", "Arguments", "--prefix /path/to/shiprocket-mcp start --silent"), url("env", "Settings", "SELLER_EMAIL=…\nSELLER_PASSWORD=…")],
    defaults: { command: "npm" }, notes: "Run Shiprocket's open-source MCP server next to the engine, or use its remote HTTP mode with the 'Any MCP server (link)' card.", docs: "https://github.com/bfrs/shiprocket-mcp"
  },
  {
    id: "dhl", logo: "/static/logo-dhl.svg", name: "DHL shipment tracking", vendor: "DHL", category: "Logistics", status: "official", type: "openapi",
    summary: "Track parcels and freight across DHL divisions through DHL's developer API.",
    fields: [url("spec_url", "OpenAPI file URL", "From the DHL Developer Portal"), url("base_url", "API address", ""), url("token", "API key", "", { secret: true }), url("header_name", "Key header", "DHL-API-Key")],
    defaults: { auth: "header", header_name: "DHL-API-Key", read_only: true }, notes: "Get an API key from the DHL Developer Portal.", docs: "https://developer.dhl.com/"
  },
  {
    id: "ups", logo: "/static/logo-ups.svg", name: "UPS", vendor: "UPS", category: "Logistics", status: "official", type: "openapi",
    summary: "Rates, shipping and tracking through the UPS developer APIs.",
    fields: [url("spec_url", "OpenAPI file URL", "From the UPS developer kit"), url("base_url", "API address", ""), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer" }, notes: "Create an app on the UPS Developer Portal and use its token.", docs: "https://developer.ups.com/"
  },
  {
    id: "fedex", logo: "/static/logo-fedex.svg", name: "FedEx", vendor: "FedEx", category: "Logistics", status: "official", type: "openapi",
    summary: "Rates, ship and track through the FedEx developer APIs.",
    fields: [url("spec_url", "OpenAPI file URL", "From the FedEx Developer Portal"), url("base_url", "API address", ""), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "bearer" }, notes: "Create a project on the FedEx Developer Portal and use its token.", docs: "https://developer.fedex.com/"
  },
  {
    id: "vms-inbox", logo: "/static/logo-milestone.png", name: "Any VMS or camera AI (alert webhook)", vendor: "Milestone, Genetec, Hikvision, Axis, Frigate…", category: "Cameras", status: "generic", type: "inbox",
    summary: "Your VMS sends its events to a link here. Map its fields once; its alerts then start the workflows.",
    fields: [], defaults: {},
    notes: "Most VMSs can send an HTTP request on an event or rule. Paste one sample event to map the fields.",
    docs: null
  },
  {
    id: "mcp-http", logo: "/static/logo-modelcontextprotocol.svg", name: "Any MCP server (link)", vendor: "Any", category: "Generic", status: "generic", type: "mcp",
    summary: "Connect any MCP server that has a URL.",
    fields: [url("url", "MCP server URL", "https://…/mcp"), url("token", "Token", "Optional", { secret: true }), url("header_name", "Token header", "Authorization (default)")],
    defaults: { auth: "bearer" }, notes: "Changes made in outside systems always wait for a person to approve.", docs: "https://modelcontextprotocol.io/"
  },
  {
    id: "mcp-stdio", logo: "/static/logo-modelcontextprotocol.svg", name: "Any MCP server (command)", vendor: "Any", category: "Generic", status: "generic", type: "mcp_stdio",
    summary: "Run an MCP server as a command next to the worker engine.",
    fields: [url("command", "Command", "e.g. npx"), url("args", "Arguments", "e.g. -y @scope/server"), url("env", "Settings", "KEY=value, one per line")],
    defaults: {}, notes: "The command must exist inside the worker engine container (Node.js is there; Python is not).", docs: null
  },
  {
    id: "openapi", logo: "/static/logo-openapiinitiative.svg", name: "Any REST API (OpenAPI)", vendor: "Any", category: "Generic", status: "generic", type: "openapi",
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
