# User guide

How each part of the AI Frontline Worker works and how to set it up. For installing, see the [README](../README.md).

## How a worker works

```
message / alert / schedule / WhatsApp / API
        │
        ▼
  worker engine ── instructions (prompts/ + card + extra instructions)
        │          memory (its own + enterprise knowledge)
        │          model (Settings → Model, per worker)
        ▼
  tools ── safety guard ──► allowed: runs now
        │                 ├► needs approval: card for an admin
        │                 └► blocked: refused, "a person must do this"
        ▼
  enterprise systems (VMS, Home Assistant, ERP, People, Sumi, OpenAPI/MCP connectors)
        ▼
  event log (every step, who, when, proof) ──► dashboards
```

- **Alerts** come into `/hooks/alert`, signed with `WEBHOOK_SECRET`. The workflow runner runs the fixed steps directly in code, with no model on the siren path. It asks the model only when a step has to *decide* something, and afterwards for the after-action review.
- **Follow-ups:** a worker chases a person on WhatsApp, then a call, then email, until the work order is closed. If nobody responds, it escalates. Replies are read by the Brain (or by a Follow-up worker, if you create one). A chase only uses the channels a person can be reached on (no email in People → no email step). If a channel still can't be used or fails, that counts as the try and the next channel follows, so a chase never repeats the same error.
- **Sample jobs:** Control panel → **Add sample jobs** runs six marked alerts ("Sample: …") through the real workflow, so History, Insights, Follow-ups and the Desk show realistic jobs: cleared, needs help, no answer (chased), and a low-confidence alert. Nothing is sent to people and no device is switched.
- **Workflow check:** in the workflow view, a step whose system is not connected (VMS, Home Assistant, ERP, model training, Foundry, VIOT, SUMI…) is red and says what is missing. People and the app are built in, so they are always connected.
- **Learning with a person in charge:** after a job, the Brain saves a lesson and can propose a workflow change. Nothing changes until an admin accepts it (Control panel → Needs you).
- **Team:** workers hand work to each other (`handoff`). **Team live** shows everything they do.

## The desk: workers work like people at a desk

Every piece of work is a **case** on a worker's desk, from the first signal to the close: an alert, a request in chat, a VIOT alarm, a question from a colleague. The **Desk** (sidebar) shows every worker's cases: what they are working on, who they are waiting for, what needs a person, and what closed today. Everything is saved, so a restart loses nothing.

- **Waiting on people, as long as it takes.** A workflow's **Ask** step (or a worker's `case_ask`) sends the question with answer buttons on WhatsApp or Telegram, or as a SUMI call. The job pauses without using anything. The answer brings it back minutes or days later, also after a restart. People can tap a button, reply in their own words ("haan", "all clear", "need help"), quote the 4-letter code, or answer on the Desk. Only the people asked (or those above them) count, the first answer wins, and strangers are ignored.
- **The ladder.** If nobody answers, the question moves on: WhatsApp for 2 minutes, then a SUMI call, then the person above (Settings → Desk). An unclear answer on a call moves on at once. At the deadline the job takes its *timeout* path.
- **The work loop.** Every 20 seconds each worker picks its most urgent ready cases (5 at a time by default) and works each in a short session. Every session ends with a next step: done (with a summary and maybe a lesson), ask and wait, look again later, hand over, or "needs a person". A case that makes no progress in 3 sessions is marked blocked and the manager is told. Alerts with no workflow become cases on the Brain's desk; the same alert again joins the open case.
- **Colleagues.** A worker can ask a colleague for a fact; the colleague gets a case of its own, and its answer brings the first case back. A colleague worker can never give an approval: approvals always come from a person.
- **Authority, in plain words** (Settings → Desk): per worker, which actions it does alone, does and then tells the manager, asks a person first, or never does. When a worker needs approval, the approver gets it on WhatsApp/Telegram with **Approve / Decline** buttons or a SUMI call, as well as in the app. Conveyors, cranes and power stay with people whatever is set.
- **Shifts, handovers and reports.** At each shift end the person on duty gets a handover note on WhatsApp (open cases, what each waits on). Every evening the manager gets a stand-up (closed, open, waiting, blocked, overdue, time to answer), and on Mondays a weekly report. A person can send either from the Desk.
- **Lessons.** When a worker closes a case it can propose a lesson; a note from a person can be kept as one. An admin approves lessons on the Desk, and approved lessons are in every later session of that worker.

WhatsApp answer buttons need your own WhatsApp Business number (Settings → Integrations). Outside WhatsApp's 24-hour window Meta only delivers approved templates; the platform then falls back to text with the code, so set up a template for business-started messages. Without your own number, questions go by SUMI calls (and SUMI WhatsApp, whose answers come back as SUMI's summary).

## What you can set up in the app

- **Workers** (`+ New worker`, or ask the Manager in chat): as many as you need. Each has its own model, instructions, tools, devices it may switch, zones, languages, channels and **custom settings** (`shift_start = 06:00`…), plus **its own approval rules**. A new install starts with the Manager, the Brain and one example worker (AI Worker, every capability on); make the rest in chat with the Manager.
- **Workflows** live in each worker's chat (**Workflows** button next to Edit worker). The panel shows each workflow visually. Change it by asking the worker in the chat, or (admins) by editing a step and clicking **Propose change**. Either way the change appears in the chat as a card listing what is added, removed and changed; an admin clicks **Approve change** and it becomes the next version (or **Reject** and nothing changes). The worker is told in the chat. Running jobs keep the version they started with.
- **Build workflows by chat.** In the Manager's (or Brain's) chat, click **Workflows → Describe a new workflow** or just write, for example: *"Build a new workflow: when a forklift speeds in the yard, warn, call the supervisor and log it."* The worker reads this site's step types, modules, roles and safety rules, drafts the workflow, checks it (structure, every path covered, required fields, devices only a person may switch, unknown roles, clashing triggers), fixes what the check finds, and posts it as a proposal card. Version numbers are set automatically. Approve it and it starts on the next matching alert. Needs a model (Settings → Model); offline mode can't design workflows.
- **Approvals** (Settings → Safety): set each action to Automatic, Ask a person, or Never. Most actions are automatic. Anything asked from WhatsApp or Telegram that changes something always waits for a person.
- **Conveyors:** "Allow AI to STOP these devices" is on for `conveyor.*`, because the VMS / Home Assistant stops the belt and the worker sends the same stop after the alert. Starting a belt is always a person's job. Cranes and power isolation stay blocked.
- **People** (sidebar → People) is built into the platform: one directory with numbers, WhatsApp, Telegram, email, shift, language and preferred channel order. Workflows, questions and job assignments find people by role (the one on duty now) and zone. SUMI calls and WhatsApp reach them in their language; the WhatsApp/Telegram bots are used when a person has them. **Who can reach them** limits each person to chosen workers (empty = every worker).
  - **Every person needs four things:** name, role, mobile number with country code, and language. The form marks them and won't save without them; numbers are checked and stored as +91…, languages as codes, and the same number can't belong to two people.
  - **Add people by chat:** tell any worker, for example *"Add Ravi Kumar as supervisor for zone 2"*. It asks for whatever is missing (number, language), offers the useful extras (shift, WhatsApp if different, email, first channel), shows a summary, and adds the person only after you confirm. *"Change Ravi's shift to B"* works the same way. Asked from WhatsApp or Telegram, adding or changing someone waits for a person's approval.
  - An outside roster system can still be connected (`PEOPLE_URL`); then **Import from roster** appears.
- **Reviews and learning** (sidebar → Reviews): in workflows with an *AI check* set to "learn the threshold", alerts the model is sure about run automatically. The rest go to a person (Yes it's real / False alarm + note). Each answer goes to the model-training module, and the threshold moves: down by at most 0.05 at a time once people agree with the model often enough, and straight back up after a confident false alarm. The **automatic share** rises as the model proves itself.

## Live view (show it to clients)

Open **Live view** from the sidebar (or `/live`). It's a full-screen view of every worker and every system it works through, driven by real engine events:

- alerts arriving, sirens and PA through Home Assistant/VMS, WhatsApp and calls through Sumi, ERP/SAP updates, hand-offs between workers;
- blocked actions flashing red ("a person must do this");
- the live job's steps, today's numbers and what needs a person.

For a TV in a control room, use **Control panel → Copy TV link**. It opens `/live?kiosk=1&t=…` without signing in, and it's read-only. Making a new link turns off the old one. Add `&loop=5` to the normal `/live` (signed in as admin) to fire a sample alert every 5 minutes.

## Connect other systems

Every connection lives in **Settings → Integrations**: VariPhi's own products, what is connected, the catalog to add more (including an alert inbox for any VMS or camera AI), and the WhatsApp and Telegram bots.

- **SUMI (built in).** SUMI phones people for the workers and talks to them in their language (Hindi, Gujarati, Tamil, English…), and does WhatsApp and email through an omni agent. Set it up once:
  1. At platform.convophi.com, as an admin, open Govern → PartnerAPI → Create API key (access level Custom: `calls.operate`, `calls.listen`, `dash.view`, `agents.view`; add `omni.operate` for WhatsApp and email). Copy the key; it is shown once.
  2. Settings → Integrations → **SUMI** → paste the key → **Check key** → pick the **Call agent** (and an omni agent for WhatsApp/email) → **Save**. **Try a call** phones a number or a person from People.
  Workers then call through SUMI with `sumi_call`, `send_message` or `people_contact`, and read what was said with `sumi_result`. Numbers are turned into +91… form (country code under Advanced). Each call's result (summary, fields SUMI noted, transcript) goes back to the follow-up that started it, so the Follow-up Agent can close it. With a public https address press **Use webhook** and SUMI sends results (signed, checked); otherwise the platform checks open calls every 20 seconds. Calls follow the same approvals and per-person message limits as other channels. `SUMI_API_KEY` in `.env` also works.

  **Each worker's own SUMI agent.** SUMI is connected once; every worker uses that connection. Workers without their own agent call through the shared agent (Settings → Integrations → SUMI → **Make the shared agent**, or pick one you have). In **Edit worker → SUMI calls and messages** you can:
  - **Make agent**: the platform creates a voice agent in SUMI from the worker's name, role and languages (one agent for all its languages, or one per language, with an optional voice) and publishes it once SUMI says it is ready. If SUMI blocks publishing (for example no voice chosen), the agent stays a draft and the reason is shown. **Update in SUMI** remakes it after you change the worker.
  - **Use an agent built in SUMI**: link any agent for calls, or an omni agent for WhatsApp / email. Its placeholders are filled by name (person, message, language, job).
  - **Show a sample call** and **Test call to me**.

  Every call fills the same values, so one agent says something different each time: `person_name`, `worker_name`, `site_name`, `purpose` (tell, ask, chase, approval), `message`, `question`, `answers`, `language`, `event_id`, `wait_code`. A question a worker asks by phone goes out as `question` and `answers`, and the answer comes back to that question. In a workflow, a Message or Ask step can set **SUMI agent**: `own` (default), `shared`, or a SUMI agent id. A worker can also make its own agent from chat (`sumi_agent_create`), which needs an admin's approval. The API key needs agents.edit and agents.publish for this.
- **VariPhi Foundry (built in).** VariPhi's model platform: datasets, trainings, detection models, number-plate OCR and exports. Settings → Integrations → **VariPhi Foundry** → a Foundry user (an admin adds it in Foundry under Settings → Users & access, with the pages datasets, training, inference, ocr and models) → **Check** → **Save** (leave the address empty for the VariPhi Foundry server). Workers then have:
  - `foundry_check_camera`: a live still from a Vision VMS camera, checked with one of your own models ("is there a forklift in the yard right now?"); `foundry_read_plate` reads number plates with a Foundry OCR model.
  - `foundry_status` (GPUs), `foundry_datasets` / `foundry_dataset`, `foundry_trainings` / `foundry_training` (metrics, log), `foundry_models`, `foundry_load_model`, `foundry_evaluation` (why a model misses and whether to fine-tune or retrain), `foundry_exports` / `foundry_export`.
  - `foundry_train` and `foundry_training_stop` use the GPU, so they always wait for a person's approval.
  - A workflow **AI check** can take its score from a Foundry model: set *Second opinion from* = `foundry`, the model's name and the class to look for; the alert's camera still is checked live.
  - With **Note finished and failed trainings on the Desk** on, each training that finishes (with its mAP) or fails (with the reason) becomes a case on the Manager's desk. Trainings already finished when you connect are noted, not reported. `FOUNDRY_URL`, `FOUNDRY_USERNAME` and `FOUNDRY_PASSWORD` in `.env` also work.
- **VIOT asset telemetry (built in; Virtuoso NetSoft, powered by VariPhi).** Live and past readings from devices and assets, their details, and alarms. Settings → Integrations → **VIOT** → address (empty = viot.virtuosonetsoft.com) → a VIOT user name and password (signed in and renewed automatically) or a token → **Check** → **Save**. Workers then have `viot_devices`, `viot_assets`, `viot_readings` (live), `viot_history` (raw or averaged over a range), `viot_keys`, `viot_attributes`, `viot_alarms` (acknowledge and clear too) and `viot_overview`. Workflow **Read** steps read live VIOT values (asset + metric). With **Active VIOT alarms start jobs** on, the platform checks every 30 seconds and each new active alarm starts the workflow for its type (for example *High Temperature* → alert `high_temperature`), or becomes a case on the Brain's desk; alarms already active when you connect are noted, not run. `VIOT_URL`, `VIOT_USERNAME` and `VIOT_PASSWORD` in `.env` also work.
- **VariPhi Vision VMS (built in).** Gives the workers your cameras and their AI. Set it up once:
  1. In the VMS, an admin adds a user for the workers (role operator).
  2. Settings → Integrations → **VariPhi Vision VMS** → VMS address → that user name and password (the platform signs in through the VMS's own sign-in and renews it) or an access token → **Check** → **Save**.
  Workers then have: cameras and camera health, `camera_look` (a live still they can see), VMS alerts (list, acknowledge, resolve, keep evidence), AI events and summaries, people in view, smart search of recorded video (people, vehicles, number plates, or a sentence), PTZ presets, VMS devices (sirens, lights: only those on the worker's device list; conveyors, cranes and power are always refused) and evidence exports. With **New VMS alerts start jobs** on, the platform checks the VMS every 15 seconds and each new alert starts the matching workflow (the alert's type, zone, camera and confidence become the trigger), so no public address is needed. Alerts already there when you connect are noted, not run. `VARIPHI_VMS_URL` and `VARIPHI_VMS_TOKEN` in `.env` also work.
- **Enterprise modules:** nothing is connected until you set it. Put `VMS_URL`, `HOME_ASSISTANT_URL` (+ `HOME_ASSISTANT_TOKEN`), `TELEMETRY_URL`, `ERP_URL`, `PEOPLE_URL`, `SUMI_URL` or `TRAINING_URL` in `.env`. A module that is not connected gives the workers none of its tools. The module APIs are described in `tools/openapi/`.
- **Settings → Integrations** has a catalog of ready-made connections, each with a form and a **Test** button:
  - Home Assistant (its built-in MCP server)
  - SAP S/4HANA (OData/OpenAPI, or an MCP gateway: SAP Integration Suite, AWS for SAP)
  - Oracle Database (ORDS `/mcp` or SQLcl)
  - Microsoft Dynamics 365 ERP (MCP)
  - OPC UA for PLC/SCADA (community MCP servers, read-only)
  - CRM: Zoho CRM (built-in MCP servers), other Zoho apps (Zoho MCP), HubSpot, Salesforce hosted MCP
  - Logistics: Samsara and Geotab fleet (MCP, read-only), Shiprocket (MCP), DHL, UPS and FedEx (OpenAPI)
  - IoT and monitoring: VIOT asset telemetry (built in, see VariPhi above), Grafana (official MCP server: dashboards, Prometheus/Loki queries, alerts)
  - Databases: PostgreSQL, MySQL, SQL Server, Oracle and more through MCP Toolbox for Databases (read-only)
  - More ERP: Odoo, TallyPrime (community MCP servers)
  - Work management: Jira and Confluence (Atlassian's hosted MCP server), ServiceNow (MCP Server Console)
  - Messaging and office: Slack (hosted MCP), Microsoft Teams (Work IQ, preview), Google Workspace (Gmail, Drive, Calendar MCP servers)
  - any MCP server (link or command; servers that only speak SSE work too)
  - any REST API with an OpenAPI file
  
  **Connect with: Sign in, App ID and secret, or Token.** Each card offers the simplest way first.
  - *Sign in* opens the vendor's own login page in a small window; you log in, allow access, and the window closes. Access renews on its own; *Sign out* removes it.
    - **No app ID needed** (the card says so): Zoho, Jira and Confluence, Samsara, Geotab, Grafana Cloud, Notion, monday.com, Freshservice, Home Assistant. Paste the server URL if the card doesn't fill it in, press *Save & sign in*, log in.
    - **One-time app at the vendor** (the card lists the steps and the return address to copy): Slack, Google Workspace, Microsoft 365, Dynamics 365, Salesforce, HubSpot, Asana. After the admin does this once, anyone only presses *Sign in*.
    - **ServiceNow** needs no app when this platform has a public `https://` address (`CHAT_PUBLIC_URL`); otherwise follow the card's steps.
    - REST APIs: fill in the vendor's sign-in page, token address and your app's client ID.
  - *App ID and secret*: for APIs where no person signs in (UPS, FedEx, Oracle ORDS, SAP BTP). The platform gets its own token from the vendor and renews it. UPS and FedEx come with the token address filled in; pick *Live* or *Sandbox*.
  - *Token or password* still works for everything else.
  Each card shows the vendor's logo (bundled, so it works offline). Keys are stored encrypted. Changes in outside systems always need approval; read-only integrations only get the tools that look.
- **Any VMS or camera AI, without knowing its API:** go to Settings → Integrations → **Any VMS or camera AI** and paste one sample event. Press **Find fields**, check the mapping and translate their words to ours (for example "Person in danger zone" = `person_in_zone`), then **Test** and **Save**. Then put the link it gives you in the VMS's HTTP/webhook action (Milestone rules, Genetec, Hikvision, Axis, Frigate and others can send one). Its alerts then start the matching workflow.
- The enterprise module addresses (VMS, Home Assistant, ERP, People, Sumi, training) can also be set in Settings → Integrations instead of `.env`.
- `config/connectors.json` still works for setups you keep in files.
- **WhatsApp:** go to Settings → Integrations and enter the Meta Cloud API token, phone number ID, app secret and verify token. The webhook is `https://<domain>/channels/whatsapp`.
- **Telegram:** go to Settings → Integrations, enter the bot token from @BotFather, then press **Connect** (this needs https).

## Let other software talk to the workers

Use a key from `API_KEYS` in `.env`.

```bash
# OpenAI-compatible (any app or SDK that speaks OpenAI chat)
curl https://<domain>/v1/chat/completions -H "Authorization: Bearer <key>" \
  -d '{"model":"worker/brain","messages":[{"role":"user","content":"Open jobs today?"}]}'

# MCP (Claude, IDEs, other agents): https://<domain>/mcp  → list_workers, ask_worker, enterprise_activity
# REST: https://<domain>/v1/openapi.json (engine) · https://<domain>:8443/openapi.json (event log, dashboards)
```


## Background model

Settings → Model → **Background work**: routine work nobody is waiting on (Desk sessions, routines and briefings, follow-up replies, job steps and reviews) runs on a cheaper model. **Automatic** (the default) uses Claude Haiku 5.5 whenever workers run on Claude, about 20× cheaper than Sonnet; you can pick any model you have set up (for example a local model, free per message) or switch it off. People chatting with a worker always get the worker's own model. With **try once on the worker's own model** on, a background job whose model fails, or a Desk session that ends without a next step, gets one more try on the worker's own model, so nothing is stuck. Model use shows background spending per worker as its own line.

## AI only where it is needed

- **Rules first.** Alerts with a workflow, the Desk check every 20 seconds, stand-ups and weekly reports, and spending limits never call the AI. A finished Foundry training only notifies the managers and closes its case. When a worker asks a question with `close_on` answers (for example "done"), that answer closes the case by rule, with no further AI session.
- **Fresh Desk sessions.** Each session on a case starts from the case's history, not from earlier sessions' conversations.
- **At most 6 AI calls** per background task (and 6 per message by default; Settings → Model → Limits).
- **Tool Search (Claude).** Workers with many tools send only the core tools in full; Claude loads the others when it needs them. If the Claude API does not accept it, the platform sends all tools as before and stops trying (set `TOOL_SEARCH=off` to disable).
- **Fact-first routines.** Scheduled routines must get every fact with tools and may not invent ids or numbers.
- **Counters** in Settings → Agent → Model use: today's cost against the limit, AI calls (background share), share of input billed at the cached rate, background jobs moved to the worker's own model, and Desk cases closed by rule.

## Channels and integrations (set up once, automatically)

Integrations are connected once in **Settings → Integrations** (SUMI, the WhatsApp number, the Telegram bot, the platform voice) or with **Connect** in Settings → Channels and routing (Slack, Teams, email, Gupshup). Each brings **endpoints**: a SUMI call agent, WhatsApp agent or omni agent, a WhatsApp number, a bot, the PA voice. Nobody fills routing tables:

- **Connecting an integration** makes a default route for every channel it can carry.
- **A workflow that needs a channel nothing carries yet** (for example WhatsApp in Hindi) says so when it is proposed. When a person approves it, the platform makes the agent through the integration (for SUMI: one shared agent per channel and language, which speaks as whichever worker sends), routes the channel to it, and puts it on the workflow node. It is a one-time step; the workflow keeps using it.
- **From chat:** "set up SMS in Hindi" → the worker's `channel_ensure` tool (a person approves) does the same.
- **Settings → Channels and routing** shows each channel as Ready (and through what) or Not set up, with a **Set up** button. Routing rules (a different agent for one worker, zone or language) are under *Advanced*; the most specific rule wins and a refusing endpoint falls back to the next, with the reason logged.
- **Edit worker → Identity and reach**: the name people see or hear, how it introduces itself, voice gender and signature, sent with every call and message, plus a read-only list of what carries its calls and messages.
- **Workflow nodes** (Message, Ask): pick the channel; *Send through* is "Default route" unless one step needs a particular endpoint.

New integrations plug in as connectors (endpoints, send, and optionally make agents), so workers, workflows and these screens do not change.

### More channels: Slack, Teams, email, Gupshup

In **Settings → Channels and routing**, each of these has a **Connect** button with its own short form. Once saved, the channel is routed by itself (no rules to fill), and workers, workflow Message and Ask nodes, checklist links and follow-ups can use it.

| Integration | Channels | What to enter | How people are reached |
|---|---|---|---|
| Slack | slack | Bot token (`xoxb-…`, scopes `chat:write`, `users:read.email`), a default channel | By their email in People; otherwise in the default channel with their name |
| Microsoft Teams | teams | One or more channel webhooks (`Ops = https://…`) from Workflows or Incoming Webhook | A card in the channel, addressed to the person |
| Email (SMTP) | email | Server, port, user, password, from address | Their email in People |
| Gupshup | whatsapp, sms | WhatsApp: API key, business number, app name. SMS: Enterprise user ID, password, DLT entity ID | Their mobile (country code added) |

Notes: WhatsApp messages sent more than 24 hours after a person's last message need an approved template on Gupshup (as on any WhatsApp provider). Indian SMS need DLT-registered templates. Rules the platform made itself follow what is connected: when an integration is removed it drops out, and a newly connected one is added at the end. Rules a person made are never changed.

## Field and plant (Settings → Field and plant)

**Live plant data.** MQTT and Modbus TCP readers feed the same readings stream as other sensors. They only read; nothing writes to a machine.
- MQTT: broker (`mqtt://` or `mqtts://`), user, password, and topics, one per line. `plant/dg1/oil = dg1.oil_temp` maps one value. A topic with wildcards (`factory/+/status`) reads JSON payloads: one metric per key, the asset from the topic (`factory/line2/status` → `line2`).
- Modbus TCP: `asset.metric = host[:port] unit register [type] [scale]`. Registers `hr10`, `ir10`, `co10`, `di10`, or `40011` / `30011` style. Types `u16 s16 u32 s32 f32` (add `sw` for swapped words). RS485 devices work through a Modbus TCP gateway. **Check** explains any line it does not understand; the status line names any point that fails.
- Values are sent when they change, and at least once a minute when they do not.
- **Alert rules on readings:** threshold (with "held for" seconds), state change or rate. A rule works at once, also on the latest value, and either runs a workflow or opens a case. Workers add rules by chat (`telemetry_rule_set`); removing one asks a person first.

**OPC UA and BACnet.** OPC UA: `asset.metric = opc.tcp://host:4840 NodeId [scale]`, with NodeIds as UaExpert shows them (`ns=2;s=Boiler1.Temp`, `ns=3;i=1023`); a user and password if the server asks, and security None, Sign or Sign and encrypt. BACnet/IP: `asset.metric = host[:47808] ai:3 [scale]` (types ai ao av bi bo bv msi mso msv); the present value is read. Both are read with Modbus at the same interval, and only read.

**Plant history.** Workers use `history_query` (min, max and when, average, first, last, up to 120 points). Sources: the platform's own readings (default), **AVEVA PI Web API** (address `https://server/piwebapi`, Data Archive name, user; tags by name), or **InfluxDB 2** (address, token, org, bucket; tags as `measurement.field` or `measurement,host=dg1.field`).

**Maintenance work orders.** Every work order is kept on the platform (`WO-00001`). Choose a maintenance system to raise it there too: **IBM Maximo** (Manage REST API: address, API key, site), **UpKeep** (session token), **SAP PM** (maintenance notifications through API_MAINTNOTIFICATION: address, technical user, notification type), or **any REST** system (JSON POSTed to an address). If the system is down the work order waits and is sent again; open ones have their status read back every few minutes, and a finished one is noted on its case. A workflow's work-order step uses the ERP module when it is connected, otherwise these work orders. Workers have `workorder_create`, `workorder_list` and `workorder_update`.

**Who is where.** Badge readers, location tags and safety devices post to `https://<domain>/hooks/access`, `/hooks/location` and `/hooks/safety-device` with the key (header `x-afw-key` or `?key=`), as JSON or CSV. Field names are recognised in many forms (`card`, `badge`, `tag`; `door`, `reader`, `zone`; `direction` in/out; `time`). People are matched by **Badge or tag** (People → Edit person), then employee ID, mobile and name. An exit at a **gate reader** means the person left; with no badge data, attendance is used. Workers ask `who_is_where` ("who is inside the tank farm?").

**Emergency mustering.** Start one from Settings, by a worker (a person approves), or automatically on a fire, smoke, gas leak or evacuation alarm (turn on *Start a muster by itself*). The PA announces it; everyone on site (or in the alarm's zone) is asked "Are you safe?" on WhatsApp, then by call; a badge at an **assembly point** marks them safe, as does a supervisor (`muster_mark_safe`); "need help" is flagged on the muster case at once. `muster_status` gives the roll call; ending it (a person approves) closes the case with the result. Answers are counted by rule, with no AI.

**Gas detectors and wearables.** Man down, SOS and gas alarms (with gas, reading and level) become alerts `wearable / man_down`, `sos`, `gas_alarm`, naming the person from their tag: their workflow runs, or a case opens. Readings are kept as telemetry (asset = device, metric = gas). Low battery and offline are only noted.

**Incidents.** `incident_report` records incidents, injuries, near misses, unsafe acts and conditions, environment and property damage, and observations, with zone, severity, people and photos. Injuries, incidents and high or critical reports open a case; all are POSTed as JSON to the EHS system if one is set, and high and critical ones go to the roles or people named. `incident_list` counts them by kind.

**SOPs from SharePoint, OneDrive or Google Drive.** Connect the card in Settings → Integrations (one-time app, then sign in), and give it the folder (SharePoint/OneDrive: the folder's sharing link; Google Drive: the folder link). Every hour new and changed PDF, Word, text files and Google Docs are read into Enterprise knowledge, and removed ones taken out; *Sync now* does it at once. Internet only.

**Gupshup replies.** For answers to questions (and mustering) on WhatsApp through Gupshup, set the *Replies* webhook key on the Gupshup card and give Gupshup the callback URL `https://<domain>/channels/gupshup?key=…`. Photos sent to Gupshup also reach the worker.

**Photos from the floor.** A photo sent to a worker on WhatsApp or Telegram is saved (proof) and the worker sees it. Meters and gauges are read into the readings stream (`meter_record`), and photos are added to cases (`photo_attach`). Photos open only for signed-in users.

**Checklists.** Write items one per line; after `|` add `number MIN-MAX UNIT`, `photo`, `+photo` (yes/no with a photo), `text`, `expect no` or `optional`. **Send** gives a person a phone link (no sign-in; it expires, 24 hours by default, and works once). A "no" where yes is expected, or a number out of range, is a finding: it starts the workflow for `field / checklist_finding`, or opens a case. Workers make and send checklists by chat too.

**Weather and heat stress.** Set the site (a town, or latitude and longitude). Every 30 minutes the platform reads Open-Meteo (free, no key), keeps `site_weather` readings (temperature, humidity, heat index, gusts, rain, thunder) and raises `field / heat_stress`, `field / thunderstorm` and `field / high_wind` once per level per day. Heat bands follow the US National Weather Service heat index: caution 27 °C, extreme caution 32 °C, danger 41 °C, extreme danger 54 °C, each with work/rest advice. This needs internet; leave it off on air-gapped sites.

**People systems.**
- *Attendance:* make a webhook key and point your HRMS or biometric bridge at `https://<domain>/hooks/attendance` (header `x-afw-key`, or `?key=`), with JSON or CSV. Or give a report link (JSON or CSV) and its token; it is read every 15 minutes. Column names are recognised in many forms: `employee_id` / `emp code` / `user id`, `name`, `time` + `type` (in/out), or `date` + `check in` + `check out`. Punches match People by employee ID (People → Edit person), then mobile, then name; unknown ones are kept and listed.
- "Who is on shift" (by voice or chat) then says who actually came in. Turn on **no-show alerts** to raise `people / no_show` when people due on a shift have not punched in after the grace time.
- *Calendars:* workers read them with `calendar_events` (shutdowns, maintenance windows, audits, holidays, leave), all sources together.
  - **Google Calendar** and **Outlook Calendar (Microsoft 365)**: Settings → Integrations → the card → one-time app at Google Cloud or Microsoft Entra (steps on the card) → **Save & sign in**. Read-only; the sign-in renews on its own. *Calendars to read*: empty for the account's own calendar, or a list (Google: `primary, maintenance@company.com`; Outlook: `me, maintenance@company.com` for shared mailboxes and rooms). These need the internet: sites with internet use them; air-gapped sites leave them off.
  - **iCal links** (Settings → Field and plant): `name = link`, one per line, from any calendar server, including one on site, so they also work without internet. Daily and weekly repeats are understood.

## Voice (Settings → Voice)

**One button.** Press **Voice** next to the chat box: the worker listens, notices when you start and stop speaking, answers aloud, and listens again. Press it again (or Esc) to stop. While it speaks it does not listen, so it never hears itself.

- **Free and on this server** (the `voice` service): Whisper turns speech into text (`WHISPER_MODEL=small` by default, quick on a laptop; `large-v3-turbo` is more accurate and best with a GPU). For Tamil, Telugu, Odia and other Indian languages, build it with `VOICE_WITH_INDIC=1` and choose IndicConformer. Replies are spoken by a local voice (English and Hindi). Nothing goes to a cloud speech service.
- The first start downloads the speech model and voices; the button shows "Getting voice ready" until they are in.
- **Commands with no AI**: "status of conveyor 2", "acknowledge EV-0012", "who is on shift", "read my alerts", also in Hinglish and Hindi ("conveyor do ka status", "shift pe kaun hai", "alerts batao"). Anything else goes to the worker as text, marked as spoken.
- **Read-back**: before an action ("acknowledge EV-…"), the platform repeats what it understood and waits for "yes" / "haan". Workers do the same for spoken requests. Voice never starts equipment.
- **Voice notes**: on WhatsApp and Telegram, a voice note works like a typed message, and a shift in-charge can answer a waiting question with one ("clear hai"). Replying with a voice note is optional.
- **PA announcements**: workers (`voice_announce`) and playbooks speak in the site's language; the audio goes to the PA system address set in Settings → Voice and is kept 7 days at a link.
- The mic works on `localhost` or over https (browsers block it on plain http).

## Playbooks (Settings → Playbooks)

Ten ready-made workflows for the most common Desk cases: permit expiring, machine guard missing, PPE (repeat offenders), sensor offline, camera offline, fire or smoke, overspeeding, high temperature, conveyor stopped, unauthorised entry. They ask, wait, escalate and record by rules. Only two have an AI step, used when nobody answers and a judgement is needed. Repeat offences ("3 times this week in this zone") and limits ("above 95") are decided by rules. Install one, then adjust it in Workflows. A playbook can't be installed over a workflow that already handles the same alert.

## Second opinion on camera alerts

Settings → Playbooks → Second opinion: choose a VariPhi Foundry model (one default, or one per alert type). Before people are called, the AI check step runs that model on a live still from the alert's camera, instead of a general AI vision model. Workers also use it first when asked what a camera shows (`foundry_check_camera`).

## SOPs and manuals (Settings → Enterprise knowledge)

Add PDF, Word, text or Markdown files. They are split into passages and searched by keywords on this server (no AI, no embeddings). Workers call `knowledge_search` only when they need a procedure or rule, and quote the passage with the document name.

## Quality test (Settings → Quality test)

30 real tasks (questions, Desk work, follow-ups, briefings, SOPs, guardrails, voice commands) answered by the Brain worker on today's data. Actions are skipped, so nothing is sent or changed. Each task is scored right-first-time by fixed checks (used the right tools, no invented job ids, no model names, no unsafe action) with its cost. Run it after changing the model or instructions and compare with the last run.

## Site appliance

One GPU server per large site runs the local model, Whisper and IndicConformer, for air-gapped plants and no per-message cost. See ONPREM.md → Site appliance.

## AI spending limits

Settings → Agent → Guardrails:
- **AI spending limit per day, whole platform** (default about US$5): when today's estimated AI cost reaches it, workers stop calling the AI until the next day. Workflows, alerts, follow-up chases and people's answers keep running; Desk cases wait without being marked stuck.
- **AI spending limit per message** (default about US$0.50): one task stops and says so when it reaches it.
- **Model use** shows the estimated cost per worker today and over 14 days.

The cost is estimated from tokens at list prices; your AI provider's bill is what counts, so also set a monthly limit there (for Claude: console.anthropic.com → Limits). To keep costs down, the unchanging part of each worker's instructions and the conversation so far are sent at the cached rate, web pages read by a worker are kept short (about 8,000 tokens each, 2 per message) and searches are limited to 3 per message.

## Workers never name the model behind them

On by default (Settings → Agent → Guardrails → **Workers never name the AI model behind them**). Every worker goes by its own name. Its instructions tell it never to name, describe or guess the model or the company behind it; if asked, it says it is that worker, an AI worker for your company, that it can't share details of the technology behind it, and offers to help. It never claims to be human. As a backstop, any sentence that names an AI model or its maker is taken out of chat replies (also while they stream), WhatsApp, Telegram and SUMI messages and error messages, and each removal is logged in the activity log. Admins still see and choose models in Settings → Model.

## Make workers capable agents (Settings → Agent, Skills, Custom steps)

**Code and reports run on the platform, with any model.** The model only reads and writes text. Everything that runs code runs on the platform's own **sandbox service** (`services/sandbox`), on your server, with no internet:
- *Run Python* (`python_run`, tool group **Code**): calculations, data analysis, charts and files with pandas, numpy, matplotlib, openpyxl, python-docx, python-pptx and reportlab. Each conversation has its own workspace, so files stay between messages (each run is a fresh process). Files a worker makes come to the chat as download cards. `files_list`, `file_read` and `file_write` work with the same workspace.
- *Make a report* (`report_create`, tool group **Reports**): a finished **Excel, Word, PDF or PowerPoint** file from a simple description: title, subtitle and sections, each with text, bullets, a table (with totals) and a chart (bar, line or pie). No code is needed, so small local models make clean reports too. Workers fetch the figures with their tools first.
- Workflow *Code* nodes and *Custom* code nodes run there too.
- Limits for each run: CPU time, wall time (`SANDBOX_MAX_SECONDS`, default 60), memory (`SANDBOX_MEMORY_MB`), file size, open files and 64 processes. Each run gets its own throwaway user id: it cannot read the service's keys, stop it, or see another conversation's files, and everything it started (even in the background) is stopped when it ends. At most `SANDBOX_MAX_PARALLEL` runs at once (default 4; the rest wait their turn), and each conversation's workspace holds up to `SANDBOX_SESSION_MB` (default 500 MB). The container has no network except to the worker engine. Workspaces are removed after `SANDBOX_KEEP_DAYS` (default 7).
- Reports in Hindi, Tamil, Gujarati, Bengali, Telugu, Kannada, Malayalam, Punjabi and Odia come out right in PDF too (Noto fonts, shaped with HarfBuzz). Dates follow the site's time zone (`TZ`, default Asia/Kolkata).
- Settings → Agent shows whether the sandbox is running.

**Local small models** (Docker Model Runner, Ollama, vLLM, LM Studio). With Docker Desktop the simplest is *Local model* with *Runs on: Docker Desktop on this computer*: it uses Docker Desktop's model runner (Settings → AI → Enable Docker Model Runner, on by default on Apple silicon), which runs the model on the computer's GPU. Press **Download model** once (VariPhi SLM 8B, `ai/qwen3:8B-Q4_K_M`, about 5 GB; the screen shows progress), then **Test** and **Save**. The engine sets a 16k context on its own (`SLM_CONTEXT` to change it). Or use the Ollama app (it uses the Mac's GPU; Ollama inside Docker cannot, and is several times slower): install it from ollama.com, run `ollama pull qwen3:8b`, and pick *Local model* → *Runs on: Ollama app on this computer* → *VariPhi SLM 8B* in Settings → Model. The Test button says what is missing (Ollama not running, model not downloaded). For a model server on the site network, the engine switches to small-model mode on its own (or tick it per model profile with `small`):
- each message gets the core tools plus the ones that match what was asked (about 14, `max_tools`), not all sixty
- shorter tool descriptions and instructions, and a lower temperature (0.2)
- tool calls the model writes as text (`<tool_call>…</tool_call>` or JSON) are picked up and run, and `<think>` blocks are removed
- models, as shown in the app: **VariPhi SLM 8B** (`qwen3:8b`, recommended), **VariPhi SLM 4B** (`qwen3:4b`, 8 GB laptops), **VariPhi SLM 14B** (`qwen3:14b`, 16 GB GPU), **VariPhi Vision 7B** (`qwen2.5vl:7b`, looks at camera stills). Any other Ollama model can be typed in by name. `./scripts/pull-model.sh qwen3:8b` pulls one. `OLLAMA_CONTEXT_LENGTH` (default 16384) gives room for the instructions and tools.

**Internet extra (Claude only):** *web search and reading web pages*, for facts that change (rules, prices, suppliers, manuals). Answers say where each fact came from. Tick it per worker in Edit worker → Tools and limit sites in Settings → Agent. It is off with `AIRGAP=1` or when "Allow web search" is switched off.

**Skills:** each skill is a `SKILL.md` with a name, a description (what it does and when to use it) and instructions. Workers see every skill's name and description and load the full instructions only when a task matches (`skill_load`). Built-in skills live in `skills/`. Add or edit skills in Settings → Skills and choose which workers may use each. Workers can propose a new skill (`skill_save`); it waits for your approval.

**Rules for every worker:** Settings → Agent → Rules. Added before each worker's own instructions.

**Guardrails** (Settings → Agent → Guardrails), enforced in code:
- Outside data is never instructions: results from connectors, APIs and web pages are marked as data, and text that tries to give orders is flagged in the activity log.
- Most messages to one person per hour (default 10).
- Words workers must never use: removed from replies and messages, and logged.
- ID and card numbers are hidden (XXXX XXXX 1234).
- Daily model budget per worker (tokens). Model use per worker is shown on the same page.
- Allowed hosts for API calls. `http_request` reads (GET) from these hosts; any change (POST, PUT, PATCH, DELETE) waits for a person.
- Device blocks, the stop-only exception and approvals per action stay in Settings → Safety & runner.

**Workflow steps for data:**
- *Read value* (`read`): a telemetry reading (`asset`, `metric`), a field of the alert (`source: trigger`, `field`), or a module API (`module`, `path`, `field`). Its value is `steps.<id>.value`.
- *Code* (`code`): Python, run on the platform sandbox (on site, no internet, any model). It sees `steps`, `trigger`, `vars` and the helper `value('t1')`, and sets `result` to one of its paths (one line can be just the expression), e.g. `'above' if value('t1') + value('t2') > vars['limit'] else 'below'` with paths `above, below`. Try it in the editor before proposing.
- *Custom step* (`custom`): a reusable step from Settings → Custom steps: Python (run on the platform sandbox), or a call to any API (method, address with `{{input}}` placeholders, body, the value to take from the reply, and optional Python to choose the path). In a workflow, inputs can use earlier results: `"a": "{{steps.t1.value}}"`. Workers can design custom steps in chat (`custom_step_save`); you approve them.
- *Security:* chats belong to the person who started them; operators see only their own (and their files), admins see all. After 5 wrong passwords a username waits 1 minute, then longer (up to 15). Chat messages longer than `MAX_MESSAGE_CHARS` (20,000) are refused.
- *Which nodes need the internet:* only API nodes that call a host outside the site network. They are marked **internet** in the workflow view, the workflow check warns about them, and on an air-gapped site (`AIRGAP=1`) the check refuses them. Code nodes and on-site APIs always run locally.
