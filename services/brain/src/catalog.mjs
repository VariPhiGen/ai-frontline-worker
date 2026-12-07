// Ready-made integrations for Settings → Integrations. Each becomes tools the workers can use.
// "official" = published by the vendor; "community" = open-source; "generic" = works with anything of that kind.
// app_id: "none" = sign in with no app ID (vendor registers apps itself); "required" = the vendor wants an app made once (app_steps say how);
// "https" = no app ID when this platform has a public https address. connect = ways offered, first is the default.
// Facts checked 7 Dec 2026; vendors change URLs and sign-in, so every card has a Test button.

const url = (key, label, placeholder, extra = {}) => ({ key, label, placeholder, ...extra });

/** Read-only description of the file APIs used for SOP sync. */
function docsSpec(kind) {
  return kind === "google" ? { openapi: "3.0.0", info: { title: "Google Drive (read)", version: "3" }, servers: [{ url: "https://www.googleapis.com/drive/v3" }],
    paths: { "/files": { get: { operationId: "files", summary: "Find files (q: Drive search, e.g. name contains 'SOP')", parameters: [{ name: "q", in: "query", schema: { type: "string" } }], responses: { 200: { description: "ok" } } } } } }
    : { openapi: "3.0.0", info: { title: "OneDrive and SharePoint (read)", version: "1" }, servers: [{ url: "https://graph.microsoft.com/v1.0" }],
      paths: { "/me/drive/root/children": { get: { operationId: "my_files", summary: "Files at the top of my OneDrive", responses: { 200: { description: "ok" } } } } } };
}

/** A small read-only OpenAPI description, so the cards connect and test like any REST integration. */
function calendarSpec(kind) {
  const q = (name, description, required = false) => ({ name, in: "query", required, description, schema: { type: "string" } });
  const p = (name, description) => ({ name, in: "path", required: true, description, schema: { type: "string" } });
  return kind === "google" ? {
    openapi: "3.0.0", info: { title: "Google Calendar (read)", version: "3" }, servers: [{ url: "https://www.googleapis.com/calendar/v3" }],
    paths: {
      "/users/me/calendarList": { get: { operationId: "calendars", summary: "Calendars this account can see", responses: { 200: { description: "ok" } } } },
      "/calendars/{calendarId}/events": { get: { operationId: "events", summary: "Events in a calendar between two times (RFC 3339)", parameters: [p("calendarId", "primary or a calendar ID"), q("timeMin", "start, e.g. 2026-12-08T00:00:00+05:30"), q("timeMax", "end"), q("q", "search text"), q("singleEvents", "true to expand repeats")], responses: { 200: { description: "ok" } } } }
    }
  } : {
    openapi: "3.0.0", info: { title: "Outlook Calendar (read)", version: "1" }, servers: [{ url: "https://graph.microsoft.com/v1.0" }],
    paths: {
      "/me/calendars": { get: { operationId: "calendars", summary: "Calendars of the signed-in account", responses: { 200: { description: "ok" } } } },
      "/me/calendarView": { get: { operationId: "my_events", summary: "Events between two times (ISO 8601), repeats expanded", parameters: [q("startDateTime", "start", true), q("endDateTime", "end", true)], responses: { 200: { description: "ok" } } } },
      "/users/{mailbox}/calendarView": { get: { operationId: "mailbox_events", summary: "Events of a shared mailbox or room between two times", parameters: [p("mailbox", "email of the mailbox"), q("startDateTime", "start", true), q("endDateTime", "end", true)], responses: { 200: { description: "ok" } } } }
    }
  };
}

export const CATALOG = [
  {
    id: "home-assistant-mcp", logo: "/static/logo-homeassistant.svg", name: "Home Assistant", vendor: "Home Assistant", category: "Devices", status: "official", type: "mcp",
    summary: "Sirens, beacons, lights, relays and sensors through Home Assistant's built-in MCP server.",
    fields: [url("url", "MCP server URL", "http://homeassistant.local:8123/api/mcp"), url("token", "Access token", "Long-lived token (Profile → Security)", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer" }, app_id: "none", client_id: "origin",
    notes: "In Home Assistant add the Model Context Protocol Server integration (Settings → Devices & services → Add integration). Paste http://<your Home Assistant>:8123/api/mcp, press Save & sign in and log in with a Home Assistant user: no token or app ID needed. Safety still applies: conveyor, crane and power isolation stay blocked.",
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
    defaults: { auth: "bearer" }, connect: ["token", "app", "oauth"],
    app_steps: ["In SAP BTP open the service key of the gateway's OAuth client (XSUAA).", "Copy its token URL (url + /oauth/token), client ID and client secret here.", "Press Test: the platform fetches its own token and renews it."],
    notes: "Use the URL your SAP BTP or AWS team gives you. Agents see the SAP OData services the gateway exposes.",
    docs: "https://aws.amazon.com/about-aws/whats-new/2026/05/aws-sap-mcp-amazon-bedrock/"
  },
  {
    id: "oracle-ords-mcp", logo: "/static/logo-oracle.png", name: "Oracle Database (ORDS)", vendor: "Oracle", category: "Database", status: "official", type: "mcp",
    summary: "Query Oracle Database through the /mcp endpoint built into Oracle REST Data Services.",
    fields: [url("url", "ORDS MCP URL", "https://ords.example.com/ords/…/mcp"), url("token", "Access token", "OAuth token for a least-privilege database user", { secret: true })],
    defaults: { auth: "bearer", read_only: true, token_auth: "basic" }, connect: ["token", "app", "oauth"],
    app_steps: ["In ORDS, create an OAuth client for a least-privilege schema (OAUTH.CREATE_CLIENT with grant type client_credentials).", "Token URL is https://<ords host>/ords/<schema>/oauth/token.", "Copy the client ID and secret here and press Test."],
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
    defaults: { auth: "oauth", auth_token: "bearer" }, app_id: "required",
    app_steps: ["Microsoft Entra admin center → App registrations → New registration. Under Redirect URI choose Web and paste the return address below.", "Certificates & secrets → New client secret. Copy the secret and the Application (client) ID.", "In Dynamics 365 open Allowed MCP clients, add that client ID and set Allowed to Yes.", "Paste the client ID and secret below, then Save & sign in with a Dynamics user."],
    notes: "Microsoft does not let apps register themselves, so an Entra app is needed once. The agent works with the same rights as the Dynamics user who signs in.",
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
    defaults: { auth: "oauth", auth_token: "bearer" }, app_id: "none",
    notes: "In Zoho CRM open Setup → Developer Hub → MCP, pick a server (data, insights, customization or automation) and copy its URL here. Then press Save & sign in and log in with your Zoho account: no app ID or secret needed. Workers get the same rights as that Zoho user.",
    docs: "https://www.zoho.com/crm/developer/docs/mcp/overview.html"
  },
  {
    id: "zoho-mcp", logo: "/static/logo-zoho.svg", name: "Zoho apps (Books, Desk, Cliq…)", vendor: "Zoho", category: "CRM", status: "official", type: "mcp",
    summary: "One MCP server across Zoho apps such as Books, Desk, Mail, Projects and Cliq, built in the Zoho MCP console.",
    fields: [url("url", "MCP server URL", "From mcp.zoho.in (India) or mcp.zoho.com: your server → Connect → MCP URL"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer" }, app_id: "none",
    notes: "Go to mcp.zoho.in (or mcp.zoho.com for US accounts), sign in, create an MCP server and add the tools you want (Books, Desk, Mail, Cliq…). Copy its MCP URL from Connect, paste it here, press Save & sign in and allow access on the Zoho page: no app ID or secret needed. Keep the URL private.", docs: "https://help.zoho.com/portal/en/kb/mcp/getting-started/articles/zoho-mcp-help-documentation"
  },
  {
    id: "hubspot", logo: "/static/logo-hubspot.svg", name: "HubSpot", vendor: "HubSpot", category: "CRM", status: "official", type: "mcp",
    summary: "Read and update contacts, companies, deals and tickets through HubSpot's remote MCP server.",
    fields: [url("url", "MCP server URL", "https://mcp.hubspot.com"), url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.hubspot.com" }, app_id: "required",
    app_steps: ["In HubSpot go to Development → MCP Auth Apps and create an app. HubSpot makes its client ID and secret for you.", "Add the return address below as the app's redirect URL.", "Paste the client ID and secret below, then Save & sign in with your HubSpot user."],
    notes: "HubSpot wants its own small app once per account (about two minutes). After that, each person only presses Sign in.",
    docs: "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server"
  },
  {
    id: "salesforce", logo: "/static/logo-salesforce.png", name: "Salesforce", vendor: "Salesforce", category: "CRM", status: "official", type: "mcp",
    summary: "Salesforce-hosted MCP servers: records, flows, Apex actions and queries, with Salesforce permissions applied.",
    fields: [url("url", "MCP server URL", "https://api.salesforce.com/platform/mcp/v1/platform/sobject-all", { presets: [
      { label: "Records (read and change)", value: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-all" },
      { label: "Records (read only)", value: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-reads" },
      { label: "Sandbox org", value: "https://api.salesforce.com/platform/mcp/v1/sandbox/platform/sobject-all" }] }),
      url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-all", scope: "mcp_api refresh_token" }, app_id: "required",
    app_steps: ["In Salesforce Setup search MCP Servers and activate the server you want.", "Setup → External Client App Manager → New External Client App. Turn on OAuth, paste the return address below as the callback URL, and add the scopes mcp_api and refresh_token.", "Copy the consumer key and consumer secret into the fields below, then Save & sign in with a Salesforce user."],
    notes: "Salesforce needs an External Client App once per org. The worker acts with the rights of the Salesforce user who signs in.",
    docs: "https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/client-connection-overview.html"
  },
  {
    id: "samsara", logo: "/static/logo-samsara.png", name: "Samsara (fleet)", vendor: "Samsara", category: "Logistics", status: "official", type: "mcp",
    summary: "Live fleet data: vehicles, locations, drivers, safety events, through Samsara's hosted MCP server.",
    fields: [url("url", "MCP server URL", "https://mcp.samsara.com/v2/mcp", { presets: [
      { label: "US", value: "https://mcp.samsara.com/v2/mcp" }, { label: "Europe / UK", value: "https://mcp.eu.samsara.com/v2/mcp" }, { label: "Canada", value: "https://mcp.ca.samsara.com/v2/mcp" }] }),
      url("token", "Access token", "Samsara sign-in token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.samsara.com/v2/mcp", read_only: true }, app_id: "none",
    notes: "Pick the region of your Samsara dashboard, press Save & sign in and log in with your Samsara account: no app ID needed. A Samsara admin must allow MCP access. Read-only fleet data.",
    docs: "https://developers.samsara.com/docs/mcp"
  },
  {
    id: "geotab", logo: "/static/logo-geotab.png", name: "Geotab (fleet)", vendor: "Geotab", category: "Logistics", status: "official", type: "mcp",
    summary: "MyGeotab fleet telematics: trips, locations, faults and driver data, read live.",
    fields: [url("url", "MCP server URL", "https://mcp.geotab.com/mygeotab"), url("token", "Access token", "", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.geotab.com/mygeotab", read_only: true }, app_id: "none",
    notes: "Press Save & sign in and log in with your MyGeotab account (Geotab Unified Login): no app ID needed. SAML single sign-on accounts cannot connect yet. Fleet data is read live; nothing is copied.",
    docs: "https://developers.geotab.com/ai/mcp/mygeotab"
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
    fields: [url("spec_url", "OpenAPI file URL", "From the UPS developer kit"), url("base_url", "API address", "https://onlinetools.ups.com/api", { presets: [
      { label: "Live", value: "https://onlinetools.ups.com/api", token_url: "https://onlinetools.ups.com/security/v1/oauth/token" },
      { label: "Sandbox", value: "https://wwwcie.ups.com/api", token_url: "https://wwwcie.ups.com/security/v1/oauth/token" }] }),
      url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "client_credentials", base_url: "https://onlinetools.ups.com/api", token_url: "https://onlinetools.ups.com/security/v1/oauth/token", token_auth: "basic" }, connect: ["app", "token"],
    app_steps: ["On developer.ups.com sign in, open Apps → Add apps and pick the APIs you need (Rating, Shipping, Tracking).", "Copy the app's Client ID and Client Secret into the fields below.", "Press Test. The platform gets its own token from UPS and renews it every few hours."],
    notes: "No one has to sign in: the app ID and secret are enough, and tokens renew on their own.", docs: "https://developer.ups.com/"
  },
  {
    id: "fedex", logo: "/static/logo-fedex.svg", name: "FedEx", vendor: "FedEx", category: "Logistics", status: "official", type: "openapi",
    summary: "Rates, ship and track through the FedEx developer APIs.",
    fields: [url("spec_url", "OpenAPI file URL", "From the FedEx Developer Portal"), url("base_url", "API address", "https://apis.fedex.com", { presets: [
      { label: "Live", value: "https://apis.fedex.com", token_url: "https://apis.fedex.com/oauth/token" },
      { label: "Sandbox", value: "https://apis-sandbox.fedex.com", token_url: "https://apis-sandbox.fedex.com/oauth/token" }] }),
      url("token", "Access token", "OAuth access token", { secret: true })],
    defaults: { auth: "client_credentials", base_url: "https://apis.fedex.com", token_url: "https://apis.fedex.com/oauth/token", token_auth: "post" }, connect: ["app", "token"],
    app_steps: ["On developer.fedex.com create a project and pick the APIs you need (Rates, Ship, Track).", "Copy the project's API key (client ID) and secret key into the fields below.", "Press Test. The platform gets its own token from FedEx and renews it every hour."],
    notes: "No one has to sign in: the API key and secret are enough, and tokens renew on their own.", docs: "https://developer.fedex.com/"
  },
  {
    id: "grafana", logo: "/static/logo-grafana.svg", name: "Grafana (self-hosted)", vendor: "Grafana Labs", category: "Monitoring", status: "official", type: "mcp",
    summary: "Search dashboards, query Prometheus, Loki and other data sources, read alert rules and on-call schedules on your own Grafana.",
    fields: [url("url", "MCP server URL", "http://grafana-mcp:8000/mcp"), url("token", "Token", "Optional, if the MCP server is behind a proxy with a token", { secret: true })],
    defaults: { auth: "bearer", read_only: true }, connect: ["token"],
    notes: "Run Grafana's MCP server next to this platform: docker run -p 8000:8000 -e GRAFANA_URL=… -e GRAFANA_SERVICE_ACCOUNT_TOKEN=… mcp/grafana -t streamable-http, then use http://<host>:8000/mcp. Give the service account Viewer rights. On Grafana Cloud use the Grafana Cloud card instead.",
    docs: "https://github.com/grafana/mcp-grafana"
  },
  {
    id: "grafana-cloud", logo: "/static/logo-grafana.svg", name: "Grafana Cloud", vendor: "Grafana Labs", category: "Monitoring", status: "official", type: "mcp",
    summary: "Dashboards, metrics, logs and alerts on Grafana Cloud through Grafana's hosted MCP server.",
    fields: [url("url", "MCP server URL", "https://mcp.grafana.com/mcp"), url("grafana_url", "Your Grafana Cloud address", "https://<your-stack>.grafana.net", { header: "X-Grafana-URL" }), url("token", "Token", "", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.grafana.com/mcp", read_only: true }, connect: ["oauth"], app_id: "none",
    notes: "Type your stack address, press Save & sign in and log in to Grafana Cloud: no token or app ID needed. Grafana Assistant must be turned on for the stack.",
    docs: "https://grafana.com/docs/grafana-cloud/ai-tools/mcp-servers/cloud-mcp/"
  },
  {
    id: "databases", logo: "/static/logo-postgresql.svg", name: "Databases (PostgreSQL, MySQL, SQL Server…)", vendor: "Google (open source)", category: "Database", status: "official", type: "mcp_stdio",
    summary: "Ask questions of a plant or business database: list tables, read the schema, run SQL. Works with PostgreSQL, MySQL, SQL Server, Oracle and more.",
    fields: [url("command", "Command", "npx"), url("args", "Arguments", "-y @toolbox-sdk/server --prebuilt=postgres --stdio"), url("env", "Settings", "POSTGRES_HOST=…\nPOSTGRES_PORT=5432\nPOSTGRES_DATABASE=…\nPOSTGRES_USER=…\nPOSTGRES_PASSWORD=…")],
    defaults: { read_only: true },
    notes: "MCP Toolbox for Databases. Change --prebuilt to mysql, mssql or oracle for other databases. Use a database user that can only read the tables the workers need. npx downloads it once, so the first start needs internet (or a local npm mirror).",
    docs: "https://github.com/googleapis/mcp-toolbox"
  },
  {
    id: "odoo", logo: "/static/logo-odoo.svg", name: "Odoo ERP", vendor: "Community", category: "ERP", status: "community", type: "mcp",
    summary: "Contacts, sales, purchase, inventory, maintenance and projects in Odoo.",
    fields: [url("url", "MCP server URL", "https://your-odoo.example.com/mcp  or  http://odoo-mcp:8000/mcp/"), url("token", "Token", "Odoo API key, if your server asks for one", { secret: true })],
    defaults: { auth: "bearer" },
    notes: "Either install the MCP Server app in Odoo (Odoo then answers at /mcp), or run the open-source mcp-server-odoo in HTTP mode next to this platform. Give it a user with only the rights the workers need.",
    docs: "https://github.com/ivnvxd/mcp-server-odoo"
  },
  {
    id: "tally", logo: null, name: "TallyPrime (accounts)", vendor: "Community", category: "ERP", status: "community", type: "mcp",
    summary: "Ledgers, outstanding receivables and payables, stock items and vouchers from TallyPrime.",
    fields: [url("url", "MCP server URL", "http://tally-pc:3000/mcp"), url("token", "Token", "Optional", { secret: true })],
    defaults: { auth: "bearer", read_only: true },
    notes: "Turn on TallyPrime's XML port (F1 → Settings → Connectivity: act as Server, port 9000) and run the open-source Tally MCP server in web-server mode on the Tally PC. Keep it read-only: workers should not post vouchers.",
    docs: "https://github.com/dhananjay1405/tally-mcp-server"
  },
  {
    id: "atlassian", logo: "/static/logo-atlassian.svg", name: "Jira and Confluence", vendor: "Atlassian", category: "Work management", status: "official", type: "mcp",
    summary: "Create and update Jira issues for incidents and maintenance, and read SOPs and manuals from Confluence.",
    fields: [url("url", "MCP server URL", "https://mcp.atlassian.com/v1/mcp/authv2"), url("token", "API token", "Atlassian API token (your admin must allow API-token sign-in)", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.atlassian.com/v1/mcp/authv2" }, app_id: "none",
    notes: "Atlassian's hosted Rovo MCP server for Atlassian Cloud. Press Save & sign in and log in with your Atlassian account: no app ID needed. If your Atlassian admin blocks new apps, use an API token instead. Workers can only see and change what that user can.",
    docs: "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/"
  },
  {
    id: "servicenow", logo: null, name: "ServiceNow", vendor: "ServiceNow", category: "Work management", status: "official", type: "mcp",
    summary: "Raise and follow incidents, requests and approvals in ServiceNow.",
    fields: [url("url", "MCP server URL", "https://<instance>.service-now.com/sncapps/mcp-server/mcp/<server>"), url("token", "Token", "OAuth token for an integration user", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer" }, app_id: "https",
    app_steps: ["In ServiceNow open System OAuth → Inbound integrations → New, and pick OAuth authorization code grant.", "Paste the return address below as its redirect URL and give it the scope mcp_server.", "Copy its client ID and secret into the fields below, then Save & sign in with a ServiceNow user."],
    notes: "Your ServiceNow admin publishes an MCP server in the instance (MCP Server Console) and gives you its URL. When this platform has a public https address, ServiceNow accepts it without an app ID: just press Save & sign in.",
    docs: "https://www.servicenow.com/docs/r/platform-security/authentication/cimd-inbound.html"
  },
  {
    id: "slack", logo: null, name: "Slack", vendor: "Slack", category: "Messaging", status: "official", type: "mcp",
    summary: "Post alerts and shift summaries to channels, search messages and threads.",
    fields: [url("url", "MCP server URL", "https://mcp.slack.com/mcp"), url("token", "Token", "OAuth token of a Slack app your workspace admin approved for MCP", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.slack.com/mcp" }, app_id: "required",
    app_steps: ["On api.slack.com/apps press Create New App → From scratch and pick your workspace.", "Under Agents & AI Apps turn on the Slack MCP server. Under OAuth & Permissions add the return address below as a redirect URL.", "From Basic Information copy the Client ID and Client Secret into the fields below. Your Slack admin approves the app once.", "Save & sign in with your Slack account."],
    notes: "Slack only lets approved apps use its MCP server, so one small internal app is needed. Messages sent by workers still follow the approval rules.",
    docs: "https://docs.slack.dev/ai/slack-mcp-server/"
  },
  {
    id: "teams", logo: "/static/logo-microsoft.png", name: "Microsoft 365 (Teams, Outlook, SharePoint)", vendor: "Microsoft", category: "Messaging", status: "official", type: "mcp",
    summary: "Teams chats and channels, Outlook mail and calendar, SharePoint and OneDrive files through Microsoft's Work IQ MCP server.",
    fields: [url("url", "MCP server URL", "https://workiq.svc.cloud.microsoft/mcp"), url("token", "Token", "Microsoft Entra token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://workiq.svc.cloud.microsoft/mcp" }, app_id: "required",
    app_steps: ["Microsoft Entra admin center → App registrations → New registration (this organization only). Under Redirect URI choose Web and paste the return address below.", "API permissions → Add → APIs my organization uses → Work IQ, add the delegated permissions you need, then Grant admin consent.", "Certificates & secrets → New client secret. Copy the secret and the Application (client) ID into the fields below.", "Save & sign in with a Microsoft 365 user."],
    notes: "Microsoft does not let apps register themselves, so an Entra app is needed once per tenant. Your Microsoft 365 admin has to allow Work IQ for the tenant.",
    docs: "https://learn.microsoft.com/microsoft-365/copilot/extensibility/"
  },
  {
    id: "google-calendar", logo: "/static/logo-google.svg", name: "Google Calendar", vendor: "Google", category: "Office", status: "official", type: "openapi", internet: true,
    summary: "Shutdowns, maintenance windows, audits, leave and holidays from Google calendars. Workers read them with calendar_events, together with any iCal links.",
    fields: [url("calendars", "Calendars to read", "empty = primary; or e.g. primary, maintenance@company.com")],
    defaults: { auth: "oauth", base_url: "https://www.googleapis.com/calendar/v3", authorize_url: "https://accounts.google.com/o/oauth2/v2/auth", token_url: "https://oauth2.googleapis.com/token",
      scope: "https://www.googleapis.com/auth/calendar.readonly", extra_params: "access_type=offline&prompt=consent", read_only: true, spec: calendarSpec("google") }, connect: ["oauth"], app_id: "required",
    app_steps: ["In a Google Cloud project turn on the Google Calendar API.", "Google Auth Platform → Data Access: add the scope https://www.googleapis.com/auth/calendar.readonly.", "Clients → Create client → Web application. Add the return address below as an authorized redirect URI, then copy the client ID and secret into the fields below.", "Save & sign in with the Google account that can see the calendars (a shared plant account is best)."],
    notes: "Needs the internet: leave it off on air-gapped sites (use iCal links from an on-site calendar there). Read-only. The sign-in renews on its own.",
    docs: "https://developers.google.com/workspace/calendar/api/v3/reference/events/list"
  },
  {
    id: "outlook-calendar", logo: "/static/logo-microsoft.png", name: "Outlook Calendar (Microsoft 365)", vendor: "Microsoft", category: "Office", status: "official", type: "openapi", internet: true,
    summary: "Shutdowns, maintenance windows, audits, leave and room bookings from Outlook calendars, including shared mailboxes. Workers read them with calendar_events.",
    fields: [url("calendars", "Calendars to read", "empty = my calendar; or e.g. me, maintenance@company.com, crane-room@company.com")],
    defaults: { auth: "oauth", base_url: "https://graph.microsoft.com/v1.0", authorize_url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", token_url: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      scope: "offline_access Calendars.Read Calendars.Read.Shared", read_only: true, spec: calendarSpec("outlook") }, connect: ["oauth"], app_id: "required",
    app_steps: ["In the Microsoft Entra admin centre → App registrations → New registration (Web). Add the return address below as a redirect URI.", "API permissions → Microsoft Graph → Delegated: Calendars.Read, Calendars.Read.Shared, offline_access. Grant admin consent if your tenant asks for it.", "Certificates & secrets → New client secret. Copy the Application (client) ID and the secret value into the fields below. For a single company, replace 'common' in both URLs with your tenant ID.", "Save & sign in with the account that can see the calendars. Shared mailboxes it can open are read by their email."],
    notes: "Needs the internet: leave it off on air-gapped sites. Read-only. The sign-in renews on its own.",
    docs: "https://learn.microsoft.com/graph/api/user-list-calendarview"
  },
  {
    id: "sharepoint-sops", logo: "/static/logo-microsoft.png", name: "SOPs from SharePoint or OneDrive", vendor: "Microsoft", category: "Office", status: "official", type: "openapi", internet: true,
    summary: "Keeps Enterprise knowledge in step with a SharePoint or OneDrive folder of SOPs and manuals (PDF, Word, text): new and changed files are read in every hour, removed ones taken out.",
    fields: [url("folder", "Folder", "the folder's sharing link (Copy link), or a path in your OneDrive, e.g. SOPs/Plant")],
    defaults: { auth: "oauth", base_url: "https://graph.microsoft.com/v1.0", authorize_url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", token_url: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      scope: "offline_access Files.Read.All Sites.Read.All", read_only: true, spec: docsSpec("microsoft") }, connect: ["oauth"], app_id: "required",
    app_steps: ["In the Microsoft Entra admin centre → App registrations → New registration (Web). Add the return address below as a redirect URI.", "API permissions → Microsoft Graph → Delegated: Files.Read.All, Sites.Read.All, offline_access. Grant admin consent if asked.", "Certificates & secrets → New client secret. Copy the client ID and secret below. For one company, put your tenant ID in place of 'common' in both URLs.", "Save & sign in with an account that can open the folder, then paste the folder's sharing link above and Save again."],
    notes: "Needs the internet: leave it off on air-gapped sites (upload SOPs in Settings → Enterprise knowledge there). Read-only.",
    docs: "https://learn.microsoft.com/graph/api/shares-get"
  },
  {
    id: "google-drive-sops", logo: "/static/logo-google.svg", name: "SOPs from Google Drive", vendor: "Google", category: "Office", status: "official", type: "openapi", internet: true,
    summary: "Keeps Enterprise knowledge in step with a Google Drive folder of SOPs and manuals (PDF, Word, Google Docs, text), every hour.",
    fields: [url("folder", "Folder", "the folder's link, or its ID")],
    defaults: { auth: "oauth", base_url: "https://www.googleapis.com/drive/v3", authorize_url: "https://accounts.google.com/o/oauth2/v2/auth", token_url: "https://oauth2.googleapis.com/token",
      scope: "https://www.googleapis.com/auth/drive.readonly", extra_params: "access_type=offline&prompt=consent", read_only: true, spec: docsSpec("google") }, connect: ["oauth"], app_id: "required",
    app_steps: ["In a Google Cloud project turn on the Google Drive API.", "Google Auth Platform → Data Access: add the scope https://www.googleapis.com/auth/drive.readonly.", "Clients → Create client → Web application. Add the return address below as an authorized redirect URI and copy the client ID and secret below.", "Save & sign in with an account that can open the folder; paste the folder link above and Save again."],
    notes: "Needs the internet: leave it off on air-gapped sites. Read-only. Google Docs are read as text.",
    docs: "https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list"
  },
  {
    id: "google-workspace", logo: "/static/logo-google.svg", name: "Google Workspace (Gmail, Drive, Calendar…)", vendor: "Google", category: "Office", status: "official", type: "mcp",
    summary: "Read and draft emails, find files in Drive, check calendars. Each product has its own server: add one card per product.",
    fields: [url("url", "MCP server URL", "https://gmailmcp.googleapis.com/mcp/v1", { presets: [
      { label: "Gmail", value: "https://gmailmcp.googleapis.com/mcp/v1", scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose" },
      { label: "Drive", value: "https://drivemcp.googleapis.com/mcp/v1", scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file" },
      { label: "Calendar", value: "https://calendarmcp.googleapis.com/mcp/v1", scope: "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar.events.readonly" }] }),
      url("token", "Token", "OAuth access token from your Google Cloud project", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://gmailmcp.googleapis.com/mcp/v1", scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose" }, app_id: "required",
    app_steps: ["In a Google Cloud project turn on the product's API and its MCP API (for example Gmail API and Gmail MCP API).", "Google Auth Platform → Branding: fill in the app name. Data Access: add the scopes shown in the Scopes field.", "Clients → Create client → Web application. Add the return address below as an authorized redirect URI, then copy the client ID and secret into the fields below.", "Pick the product above and Save & sign in with a Google account. One Google client works for every product card."],
    notes: "Google needs one OAuth client per company, made once in Google Cloud. The sign-in renews on its own.",
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers"
  },
  {
    id: "notion", logo: null, name: "Notion", vendor: "Notion", category: "Office", status: "official", type: "mcp",
    summary: "Search and read SOPs, manuals and meeting notes in Notion; create and update pages and databases.",
    fields: [url("url", "MCP server URL", "https://mcp.notion.com/mcp"), url("token", "Token", "", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.notion.com/mcp" }, connect: ["oauth"], app_id: "none",
    notes: "Press Save & sign in, log in to Notion and pick the pages workers may use: no app ID needed. Workers see only what that Notion user can.",
    docs: "https://developers.notion.com/guides/mcp/build-mcp-client"
  },
  {
    id: "monday", logo: null, name: "monday.com", vendor: "monday.com", category: "Work management", status: "official", type: "mcp",
    summary: "Boards, items and updates: track maintenance jobs, incidents and follow-ups on monday.com.",
    fields: [url("url", "MCP server URL", "https://mcp.monday.com/mcp"), url("token", "API token", "monday.com personal API token", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.monday.com/mcp" }, app_id: "none",
    notes: "Press Save & sign in and log in to monday.com: no app ID needed. The first time, a monday.com admin approves the connection under Administration → Connectors → Dynamic connectors. Or paste a personal API token instead.",
    docs: "https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp"
  },
  {
    id: "asana", logo: null, name: "Asana", vendor: "Asana", category: "Work management", status: "official", type: "mcp",
    summary: "Create and update Asana tasks and projects for maintenance and follow-ups.",
    fields: [url("url", "MCP server URL", "https://mcp.asana.com/v2/mcp"), url("token", "Token", "", { secret: true })],
    defaults: { auth: "oauth", auth_token: "bearer", url: "https://mcp.asana.com/v2/mcp" }, connect: ["oauth"], app_id: "required",
    app_steps: ["On app.asana.com/0/my-apps press Create new app and choose MCP app.", "Under OAuth add the return address below as a redirect URL.", "Copy the Client ID and Client secret into the fields below, then Save & sign in with your Asana account."],
    notes: "Asana's MCP server needs an MCP app made once in Asana's developer console.",
    docs: "https://developers.asana.com/docs/integrating-with-asanas-mcp-server"
  },
  {
    id: "freshservice", logo: null, name: "Freshservice", vendor: "Freshworks", category: "Work management", status: "official", type: "mcp",
    summary: "Raise and follow IT and facilities tickets, assets and changes in Freshservice.",
    fields: [url("url", "MCP server URL", "https://<your-subdomain>.freshservice.com/mcp"), url("token", "API key", "Your Freshservice API key", { secret: true })],
    defaults: { auth: "oauth", auth_token: "raw" }, app_id: "none",
    notes: "Use your Freshservice address (not a custom domain) with /mcp at the end, press Save & sign in and log in: no app ID needed. Or paste your API key instead.",
    docs: "https://support.freshservice.com/support/solutions/articles/50000012678"
  },
  {
    id: "freshdesk", logo: null, name: "Freshdesk", vendor: "Freshworks", category: "Work management", status: "official", type: "mcp",
    summary: "Customer support tickets and contacts in Freshdesk.",
    fields: [url("url", "MCP server URL", "https://<your-subdomain>.freshdesk.com/mcp"), url("token", "API key", "From Admin → Apps & Integrations → MCP, or your profile", { secret: true })],
    defaults: { auth: "raw" }, connect: ["token"],
    notes: "Freshdesk's MCP server uses an API key: in Freshdesk open Admin settings → Apps & Integrations → MCP, copy the server URL and generate a key.",
    docs: "https://support.freshdesk.com/support/solutions/articles/50000014407"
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
    if (/^authorization$/i.test(name) && c.auth === "raw") h.authorization = c.token; // the key as is (Freshdesk)
    else if (/^authorization$/i.test(name)) h.authorization = c.auth === "basic" ? (c.token.startsWith("Basic ") ? c.token : `Basic ${Buffer.from(c.token).toString("base64")}`) : (/^(Bearer|Basic) /.test(c.token) ? c.token : `Bearer ${c.token}`);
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
