<p align="center">
  <img src="config/brand/variphi-mark.svg" width="72" alt="VariPhi">
</p>
<h1 align="center">AI Frontline Worker</h1>
<p align="center"><b>by VariPhi</b> · AI teammates that work through the systems your enterprise already has</p>
<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#screens">Screens</a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="DEPLOY-AWS.md">Deploy on AWS</a> ·
  <a href="ONPREM.md">On-premise / air-gapped</a> ·
  <a href="CHANGELOG.md">What's in 1.0</a>
</p>

![The Desk: every case the workers are on, who they are waiting for, and what needs a person](docs/screenshots/desk.png)

AI Frontline Worker is a self-hosted platform for **persistent AI workers** that work like people at a desk: each one owns its cases, asks people what it needs on WhatsApp or by phone, moves on while it waits, and picks the work up again when the answer comes, minutes or days later. Each worker has its own job, model, tools, memory, schedule and channels. Workers act **through the enterprise's existing systems**: cameras and VMS, Home Assistant devices, ERP (SAP, Oracle, Dynamics 365), CRM (Zoho, Salesforce, HubSpot), fleet and shipping, the people roster, and SUMI calls and WhatsApp. People talk to them in the app, on WhatsApp or on Telegram. Other software talks to them over an OpenAI-compatible API or MCP.

Run it on a laptop with Docker, **on your own servers with local models and no internet**, or on AWS. Use VariPhi SLM (our small local model, run with Ollama or vLLM), Claude, or any OpenAI-compatible model. The model only reads and writes text: **all code, files and reports run on the platform itself.**

**Safety is enforced in code, not left to the model.** No worker can switch conveyors, cranes or power isolation (except a stop where the site allows it). Each worker may only switch its own devices, and risky actions wait for a person to approve them.

## Features

**The desk: workers work like people at a desk**
- **Every piece of work is a case**, from first signal to close: an alert, a chat request, a VIOT alarm, a question from a colleague. The **Desk** shows every worker's cases: working on, waiting on people, needs a person, done today.
- **Asking people, as long as it takes.** A workflow's *Ask* step (or a worker's `case_ask`) sends the question with **answer buttons** on WhatsApp or Telegram, or as a **SUMI call** in the person's language. The job pauses and is saved; the answer carries it on, minutes or days later, also after a restart. Plain replies ("haan", "all clear", "need help") are understood, only the people asked count, the first answer wins.
- **The ladder.** Nobody answers? WhatsApp → SUMI call → the person above, then the timeout path.
- **The work loop.** Each worker works its most urgent cases a few at a time and ends every session with a next step: done, ask and wait, look again later, hand over, or "needs a person". A case with no progress is marked blocked and the manager is told.
- **Colleagues and authority.** Workers ask colleagues for facts and hand cases over. Each worker's authority is set in plain words (does alone, does then tells, asks first, never) and checked in code. Approvals always come from a person, on WhatsApp, by call or in the app.
- **Shift handovers, daily stand-ups and weekly reports** on WhatsApp; **lessons** proposed by workers and approved by an admin.

**Voice: talk to the workers, hands-free**
- **One button.** Press **Voice** in the chat: the worker listens, notices when you stop speaking, answers aloud and listens again, until you press it again.
- **Free, on your own server:** Whisper speech to text and a local voice in a built-in voice service; AI4Bharat IndicConformer for all 22 Indian languages. Works offline once the models are downloaded.
- **Commands with no AI:** "status of conveyor 2", "acknowledge EV-0012", "who is on shift", "read my alerts", in English, Hinglish and Hindi, answered by rules in under a second.
- **Read-back before any action:** the platform repeats what it understood and waits for "yes" / "haan". Voice can never start equipment.
- **WhatsApp and Telegram voice notes**, and **PA announcements** in the site's language.

**AI only where it is needed (accurate and cheap)**
- **Rules first:** workflows, the Desk check, stand-ups and reports never call the AI. **10 ready-made playbooks** (permit expiring, guard missing, PPE repeat offenders, sensor or camera offline, fire, overspeeding, high temperature, conveyor stopped, intrusion) ask, wait, escalate and record by rules; only two call the AI, and only when nobody answers.
- **A cheap background model** (Claude Haiku when workers run on Claude) for routine work nobody waits on, with automatic escalation to the worker's own model.
- **Prompt caching, history compaction, Tool Search, fresh Desk sessions and a 6-call cap** per task; answers marked final close a case with no further AI.
- **Second opinions from your own site models** (Foundry) instead of a general vision model.
- **SOPs and manuals** (PDF, Word, text) searched by keywords on the server, used only when a worker needs a procedure.
- **Spending limits** per day and per message, and **counters** for cost, cached share, background share and cases closed by rule.
- **Quality test:** 30 real tasks run as a test with nothing sent or changed, scored right-first-time with cost per task, so cheaper never quietly becomes worse.
- **Workers never name the model behind them;** they speak only as themselves.

**Field and plant: what a real frontline worker needs**
- **Live plant data:** MQTT topics and Modbus TCP points (PLCs, energy meters, DG controllers, RS485 devices through a gateway) stream into the platform, read-only. Workers see live values; **alert rules** ("DG1 oil above 95 for a minute") are added in Settings or by chat, work at once, and run a workflow or open a case.
- **Photos from the floor:** a photo sent on WhatsApp or Telegram is kept as proof and the worker looks at it: it **reads meters and gauges** into the readings stream, describes damage, and adds the photo to the case.
- **Checklists on a phone link:** inspections, permits and start-up checks with yes/no, numbers with limits and camera photos, sent to a person on any channel. A "no" or a number out of range becomes an alert (`field / checklist_finding`): a workflow or a case.
- **Weather and heat stress** (free, Open-Meteo): heat index with work/rest advice, thunderstorm and high-wind alerts that stop crane lifts and work at height, kept as readings of `site_weather`.
- **People systems:** attendance from any HRMS or biometric system (webhook or a report link, JSON or CSV), so "who is on shift" says who actually came in, and no-shows can raise an alert; **Google Calendar and Outlook Calendar** (sign in once, read-only, for sites with internet) and **iCal links** (any calendar server, also on site) for shutdowns, audits, leave and holidays.

**Plant systems, maintenance and emergencies**
- **Machines:** MQTT, Modbus TCP, **OPC UA** (Siemens, Rockwell via Kepware, Schneider, Ignition, most SCADA) and **BACnet/IP** (building systems, chillers, fire panels) read built in, plus VIOT. **Plant history** from **AVEVA PI** or **InfluxDB** ("was DG1 running hot last week?").
- **Maintenance work orders:** raised by workflows and workers on the platform, and in **IBM Maximo**, **UpKeep**, **SAP PM** or any REST system when connected; status is read back and a finished order is noted on its case. Workflows no longer skip the work order when no ERP is connected.
- **Who is where and emergency mustering:** badge readers (Matrix COSEC, ZKTeco, HID…) and location tags (UWB, Bluetooth) show who is on site and in which zone. A fire or gas alarm can start a **muster** by itself: the PA announces it, everyone on site is asked "Are you safe?" on WhatsApp and then by call, a badge at the assembly point marks them safe, and the roll call shows who is missing.
- **Gas detectors and lone-worker wearables:** gas alarms, man down and SOS become alerts naming the person; readings are kept.
- **Safety incidents:** near misses, unsafe acts and conditions, injuries and observations reported by chat or voice, with photos; serious ones open a case, go to the EHS system (Intelex, Sphera, Cority or your own) and tell the people set for them.
- **SOPs kept current** from a **SharePoint / OneDrive** or **Google Drive** folder.

**Integrations: connect once, channels set up automatically**
- **Channels:** WhatsApp (Meta Cloud or **Gupshup**), **SMS (Gupshup Enterprise)**, SUMI calls, **email (any SMTP server)**, **Slack**, **Microsoft Teams**, Telegram and PA. Each is connected once with its own short form; its channels are then routed with no tables to fill.
- Each integration (SUMI, WhatsApp, Telegram, platform voice, Slack, Teams, email, Gupshup) is connected once and brings its endpoints. Routes are made automatically; a workflow that needs a channel nothing carries yet gets its agent made through the integration when a person approves it.
- One router for every call and message: the most specific rule wins (worker, zone, purpose, language), and a refusing endpoint falls back to the next with the reason logged. Workers only carry an identity, sent as data, so one shared agent speaks as every worker.

**Built in from VariPhi**
- **VariPhi Vision VMS:** cameras, live stills the worker can look at, AI events, alerts (acknowledge, resolve, keep evidence), smart search of recorded video (people, vehicles, number plates, or a sentence), PTZ presets, sirens and lights, evidence exports. New VMS alerts start jobs.
- **VariPhi Foundry:** your own AI models. Workers check a camera with a site model, read number plates, follow trainings (finished and failed ones land on the Desk), see why a model misses, export models, and start a training when a person approves. Workflow AI checks can score alerts with a Foundry model.
- **SUMI:** workers phone people and talk to them in Hindi, Gujarati, Tamil, English and more, or message them on WhatsApp and email, and get back what was said.
- **VIOT asset telemetry** (Virtuoso NetSoft, powered by VariPhi): devices and assets, live and past readings, details and alarms. Active alarms start jobs; workflows read live values.

**Workers**
- As many workers as you need, each with its own model, instructions, tools, devices, zones, languages, channels, custom settings and approval rules.
- Memory per worker plus shared enterprise knowledge; routines on a schedule ("every weekday at 9:00, send me a shift briefing").
- Workers hand work to each other and keep chasing people until the job is done.

**A real agent, not a chatbot**
- **Built-in code sandbox on the platform.** Every worker can run Python (pandas, numpy, matplotlib, openpyxl, python-docx, python-pptx, reportlab) on the platform's own sandbox service: on-prem, no internet, each run a separate locked-down process with time, memory and file limits. Files made in a conversation stay there and come to the chat as download cards.
- **Reports in any format.** `report_create` makes a finished **Excel, Word, PDF or PowerPoint** file with tables, totals and charts from a simple description, so even a small local model produces a clean report without writing code. Workers gather the facts with their tools first; figures are never invented.
- **Works with small local models.** For VariPhi SLM 8B and other small models the engine sends only the tools a message needs, shortens the instructions, lowers the temperature and picks up tool calls the model writes as text. Claude is optional; with Claude and internet, workers can also search the web.
- **Skills** in the Agent Skills format: know-how a worker loads only when a task needs it. Ships with shift handover, incident investigation (5 whys), safety announcements, data reports and SOP writing; add your own, or let workers propose new ones for approval.
- **Guardrails enforced in code**: outside data can never give instructions (prompt-injection shield), messages per person per hour, blocked words, ID and card numbers hidden, daily model budget per worker, API calls only to allowed hosts, and every change to the outside world waits for a person.
- **Rules for every worker** (company tone, who decides what) on top of each worker's own instructions.

**Workflows**
- Alert → AI check → siren / PA → **ask the shift in-charge** (buttons on WhatsApp, then a call, then the supervisor) → their answer picks the path → work order → close with proof, run step by step in code. Jobs are saved after every step.
- **Built and changed by chat.** Describe a workflow in your words. The worker drafts it, checks it (every path covered, required details, safety, roles), and posts it in the chat with what is added and changed. A person approves it, and it becomes the next version.
- Visual workflow panel inside each worker's chat; running jobs keep the version they started with.
- **Code nodes and custom nodes.** *Read value* reads a sensor or any API; a *Code* node runs Python on the platform sandbox and picks the path (for example `'above' if value('t1') + value('t2') > vars['limit'] else 'below'`); *Custom* nodes come from your step library: reusable Python or API calls with their own inputs and paths. Workers design new nodes in chat, test them, and a person approves them.
- **Internet only where you add it.** Code nodes and on-site APIs run locally. A node that calls an API outside the site network is marked **internet** in the workflow view and is refused on an air-gapped site (`AIRGAP=1`).

**Learning with a person in charge**
- When the model is unsure, a person reviews the alert. Every answer goes back to model training, the threshold moves, and more alerts run automatically over time.

**People**
- Built in: one directory with phone, WhatsApp, Telegram, email, shift, language and preferred channels, and **which workers may reach each person**. Questions, assignments and handovers go to whoever is on duty for the role.
- **Add people by chat:** "Add Ravi Kumar as supervisor for zone 2". The worker asks for anything required (mobile number, language), confirms the details, then adds them. Name, role, mobile number and language are required everywhere; numbers are checked and duplicates refused.

**Approvals and safety**
- Each action set to Automatic, Ask a person, or Never, enterprise-wide and per worker. Requests from WhatsApp or Telegram that change something always wait for a person.

**Integrations**
- Built in: VariPhi Vision VMS, VariPhi Foundry, SUMI and VIOT asset telemetry (above). Ready-made catalog of 40 integrations with logos: Home Assistant, SAP, Oracle, Dynamics 365, Odoo, TallyPrime, OPC UA, Grafana, databases (PostgreSQL, MySQL, SQL Server…), Zoho CRM and Zoho apps, HubSpot, Salesforce, Samsara, Geotab, Shiprocket, DHL, UPS, FedEx, Jira/Confluence, ServiceNow, Slack, Microsoft Teams, Google Workspace, Google Calendar, Outlook Calendar, SOPs from SharePoint and Google Drive, plus any MCP server, any OpenAPI file, and any VMS or camera AI through a webhook with field mapping.
- Nothing is connected by default: each module and integration is added when you need it.
- **Sign in instead of pasting tokens**: press *Sign in* on a card and log in at the vendor (OAuth with PKCE). Zoho, Jira, Samsara, Geotab, Grafana Cloud, Notion, monday.com, Freshservice and Home Assistant need no app ID at all; Slack, Google, Microsoft, Salesforce, HubSpot and Asana need a one-time app, and the card lists the steps. UPS and FedEx connect with just an app ID and secret, with no one signing in. Access renews on its own and is stored encrypted.

**Show it**
- **Live view**: a full-screen picture of the workers and systems, moving as things happen. Show all workers or one; put it on a TV with a read-only link.
- Dashboards: control room per job, history, insights, follow-ups, modules.
- Light and dark mode.

**Deploy anywhere**
- Docker Compose on a Mac or Linux server, AWS in one script, or fully on-premise with a local model and no internet (`./scripts/pull-model.sh`, then `AIRGAP=1`). Encrypted secrets, sign-in with admin and operator roles, audit trail of every step.
- **Site appliance:** one GPU server runs the local model, Whisper and IndicConformer (`docker-compose.appliance.yml`) for air-gapped plants with no per-message cost.

## Screens

| | |
|---|---|
| ![Desk](docs/screenshots/desk.png) **Desk**: every case, who each waits on, what needs you | ![A case](docs/screenshots/desk-case.png) **A case**: the question sent on WhatsApp, the ladder, the whole history; answer it here too |
| ![Built in](docs/screenshots/variphi-integrations.png) **Built in**: VariPhi Vision VMS, SUMI and VIOT asset telemetry | ![Settings → Desk](docs/screenshots/desk-settings.png) **Settings → Desk**: ladder, who is above whom, shifts, stand-ups, authority |
| ![Workflows by chat](docs/screenshots/workflow-by-chat.png) **Workflows by chat**: the Manager drafts, checks and asks for approval | ![Approve in the chat](docs/screenshots/workflow-approved.png) **Approve in the chat**: the change goes live as the next version |
| ![Control panel](docs/screenshots/control-panel.png) **Control panel**: what is running, what needs you, test alerts | ![Live view](docs/screenshots/live-view.png) **Live view**: the workers and systems at work, for clients and TVs |
| ![Control room](docs/screenshots/control-room.png) **Control room**: every step of one job, with timings and proof | ![Reviews](docs/screenshots/reviews-learning.png) **Reviews**: people's answers train the model and raise automation |
| ![People](docs/screenshots/people.png) **People**: how to reach everyone, and which workers may | ![Integrations](docs/screenshots/integrations.png) **Integrations**: ERP, CRM, fleet, shipping, MCP, OpenAPI |
| ![Safety](docs/screenshots/safety-approvals.png) **Safety**: what runs automatically, what needs a person | ![Team live](docs/screenshots/team-live.png) **Team live**: the activity log, one worker at a time |
| ![Reports from the chat](docs/screenshots/excel-in-chat.png) **Reports from the chat**: Excel, Word, PDF or PowerPoint, made on the platform | ![Custom nodes](docs/screenshots/custom-step.png) **Custom nodes**: your own Python or API node, tested on the sandbox before saving |
| ![Agent](docs/screenshots/agent-guardrails.png) **Agent**: sandbox status, rules for every worker, guardrails, model use | ![Skills](docs/screenshots/skills.png) **Skills**: know-how workers load when a task needs it |
| ![Worker tools](docs/screenshots/worker-tools.png) **Worker tools**: local tools on by default; internet extras only where you tick them | ![Sign in to integrations](docs/screenshots/integration-signin.png) **Sign in to integrations**: log in at the vendor instead of pasting tokens |
| ![Live view for one worker](docs/screenshots/live-one-worker.png) **Live view for one worker** | ![Dark mode](docs/screenshots/dark-chat.png) **Dark mode** |
| ![Live view, dark](docs/screenshots/live-view-dark.png) **Live view, dark** |  |

## Quick start

You need Docker (Docker Desktop on a Mac) and git.

```bash
git clone https://github.com/VariPhiGen/ai-frontline-worker.git
cd ai-frontline-worker
./scripts/setup.sh                 # creates .env with random keys and an admin password (safe to re-run)
docker compose up -d --build
```

Open http://localhost:3000 and sign in as `admin` with the password that `setup.sh` printed (`grep ADMIN_PASSWORD .env` shows it again). Then:

1. **Settings → Model**. With a local model and Docker Desktop (Mac or Windows): choose **Local model** (Runs on: **Docker Desktop on this computer**), press **Download model** (VariPhi SLM 8B, about 5 GB, once), **Test**, **Save**. It runs in Docker Desktop's model runner on the computer's GPU, so nothing else needs installing. Or install the Ollama app from ollama.com, run `ollama pull qwen3:8b` for **VariPhi SLM 8B** (or `ollama pull qwen3:4b` for VariPhi SLM 4B on an 8 GB laptop), then choose **Local model** (Runs on: **Ollama app on this computer**), pick the model, **Test**, **Save**. On a Linux server you can instead run `./scripts/pull-model.sh` (Ollama in Docker) and pick **Runs on: Ollama container on this server**. With Claude: paste an API key from console.anthropic.com, pick a model (**Load models** lists them), **Test**, **Save**. OpenAI, Gemini, Groq, DeepSeek, Mistral, OpenRouter, vLLM or LM Studio work too. Each worker can use its own model (Edit worker → Model).
2. **People**: add the people the workers may ask, with their roles (shift in-charge, supervisor, operations head), phone and WhatsApp numbers. Questions go to whoever is on duty for the role.
3. **Control panel → Send a test alert → Person in a danger zone**. The Brain runs the *Safety alert* workflow through whatever is connected and asks the shift in-charge; open the **Desk** to see the case wait for the answer, or answer it there.
4. Chat with the **AI Worker**: "enterprise status", "who is on shift?", "look at camera 1", *"Make a PDF report of today's jobs with a chart by status"*, or *"Build a new workflow: when a forklift speeds in the yard, warn, call the supervisor and log it."*

A new install has no systems connected, one example workflow (*Safety alert*) and three workers: the Manager, the Brain and the **AI Worker**, an example worker with every capability on. Ask the Manager in chat for more workers. Without a model the app runs in **offline mode**: workflows still run and simple questions are answered, but workers can't reason or design workflows.

### Where the controls are

| Control | Where |
|---|---|
| Integrations (connect once) and channels: Ready / Set up, advanced routing rules | Settings → Integrations; Settings → Channels and routing |
| How a worker presents itself (name, intro, voice, signature) | Edit worker → Identity and reach |
| Model per worker, background model, spending limits | Settings → Model; Settings → Agent → Model use (cost, cached share, rule closes) |
| Voice engine (Whisper or IndicConformer), speech model, language, read-back, voice-note replies, PA system | Settings → Voice |
| Playbooks and camera second opinions (Foundry model per alert type) | Settings → Playbooks |
| SOPs and manuals | Settings → Enterprise knowledge |
| Quality test (30 tasks, score and cost per run) | Settings → Quality test |
| Guardrails (messages per person, blocked words, model names hidden) | Settings → Agent → Guardrails |
| Who works when, authority, ladders, managers | Settings → Desk |
| Hands-free voice on and off | **Voice** button next to the chat box (Esc stops) |
| Slack, Teams, email (SMTP), Gupshup WhatsApp and SMS | Settings → Channels and routing → **Connect** on the integration |
| MQTT, Modbus, OPC UA, BACnet, alert rules on readings, checklists, weather and heat stress, attendance and calendars | Settings → Field and plant |
| Maintenance system (Maximo, UpKeep, SAP PM, REST), mustering, badge and device webhooks, incidents, plant history | Settings → Field and plant |
| Google Calendar, Outlook Calendar, SOPs from SharePoint or Google Drive | Settings → Integrations (sign in once) |
| Employee ID for attendance | People → Edit person |

Voice settings in `.env`: `WHISPER_MODEL` (`small` by default; `large-v3-turbo` for best accuracy, ideally with a GPU), `VOICE_WITH_INDIC=1` with `HF_TOKEN` for IndicConformer. The first start downloads the speech model (about 500 MB for small). The mic works on `localhost` or over https.

To update later: `git pull && docker compose up -d --build`.

## Connect your systems

- **Built in from VariPhi** (Settings → Integrations, top):
  - **VariPhi Vision VMS:** the VMS address and a VMS user (or a token) → **Check** → **Save**. New VMS alerts start jobs; workers get cameras, stills, search, PTZ and devices.
  - **VariPhi Foundry:** a Foundry user → **Check** → **Save**. Workers get your models, trainings and plate reading.
  - **SUMI:** paste the API key from platform.convophi.com, **Check key**, pick the call agent → **Save**.
  - **VIOT asset telemetry:** a VIOT user (or a token) → **Check** → **Save**. Active alarms start jobs; workers get devices, readings and alarms.
- **Enterprise modules:** nothing is connected until you set it. Put `VMS_URL`, `HOME_ASSISTANT_URL` (+ `HOME_ASSISTANT_TOKEN`), `TELEMETRY_URL`, `ERP_URL`, `PEOPLE_URL` or `TRAINING_URL` in `.env`. A module that is not connected gives the workers none of its tools. The module APIs are described in `tools/openapi/`.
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
  
  Each card shows the vendor's logo (bundled, so it works offline). Keys are stored encrypted. Changes in outside systems always need approval; read-only integrations only get the tools that look.
- **Any VMS or camera AI, without knowing its API:** go to Settings → Integrations → **Any VMS or camera AI** and paste one sample event. Press **Find fields**, check the mapping and translate their words to ours (for example "Person in danger zone" = `person_in_zone`), then **Test** and **Save**. Then put the link it gives you in the VMS's HTTP/webhook action (Milestone rules, Genetec, Hikvision, Axis, Frigate and others can send one). Its alerts then start the matching workflow.
- The enterprise module addresses (VMS, Home Assistant, ERP, People, Sumi, training) can also be set in Settings → Integrations instead of `.env`.
- `config/connectors.json` still works for setups you keep in files.
- **WhatsApp:** go to Settings → Integrations and enter the Meta Cloud API token, phone number ID, app secret and verify token. The webhook is `https://<domain>/channels/whatsapp`.
- **Telegram:** go to Settings → Integrations, enter the bot token from @BotFather, then press **Connect** (this needs https).
- **Slack, Microsoft Teams, email, Gupshup:** Settings → Channels and routing → **Connect** on the card. Slack: a bot token (scopes `chat:write`, `users:read.email`); Teams: a channel's Workflows or Incoming Webhook link; email: any SMTP server (Microsoft 365, Google Workspace, Zoho, your own); Gupshup: the WhatsApp API key, number and app name, and/or the Enterprise SMS user and password (DLT templates apply).
- **PLCs and meters:** Settings → Field and plant → MQTT broker and topics, or Modbus TCP points (`dg1.oil_temp = 192.168.1.20:502 1 hr40 u16 0.1`). Press **Check**, then **Save**.
- **Attendance:** point your HRMS or biometric bridge at `https://<domain>/hooks/attendance` with the webhook key, or give a report link. Calendars: paste iCal links.

More detail on every setting: [docs/GUIDE.md](docs/GUIDE.md).

## Let other software talk to the workers

Use a key from `API_KEYS` in `.env`.

```bash
# OpenAI-compatible (any app or SDK that speaks OpenAI chat)
curl https://<domain>/v1/chat/completions -H "Authorization: Bearer <key>" \
  -d '{"model":"worker/brain","messages":[{"role":"user","content":"Open jobs today?"}]}'

# MCP (Claude, IDEs, other agents): https://<domain>/mcp  → list_workers, ask_worker, enterprise_activity
# REST: https://<domain>/v1/openapi.json (engine) · https://<domain>:8443/openapi.json (event log, dashboards)
```

## Deploy

- **AWS (Mumbai or any region):** see [DEPLOY-AWS.md](DEPLOY-AWS.md). One script sets up a fresh Ubuntu server with HTTPS.
- **Fully on-premise / no internet:** see [ONPREM.md](ONPREM.md). `./scripts/onprem-check.sh --airgap` proves it.

## Develop and test

```bash
cd services/brain && npm test                                            # engine: guard, schedules, streaming, tools, people access…
cd services/event-log && TEST_DATABASE_URL=postgres://… npx vitest run    # event log and workflow engine (use a throwaway database)
./scripts/onprem-check.sh                                                # 29 end-to-end checks in Docker
```

Backups: `./scripts/backup.sh` (the AWS setup schedules it nightly).

## What's inside

| Part | What it does | Port |
|---|---|---|
| `apps/chat-web` | The app: sign-in, chat with workers, workflows panel, Control panel, Desk, Team live, Live view, Reviews, People, Settings | 3000 |
| `services/brain` | **Worker engine.** Agent loop (local model, Claude or any OpenAI-compatible model), tools, safety guard, approvals, memory, routines, follow-ups, the desk (cases, saved waits, ladders, work loop, handovers, stand-ups), workflow runner and workflow kit, Vision VMS, Foundry, SUMI and VIOT, WhatsApp/Telegram, OpenAI-compatible API, MCP | 8070 |
| `services/voice` | **Voice service** (Python): Whisper speech to text, optional IndicConformer, local Piper voice, audio conversion for voice notes.  | 8110 (internal) |
| `services/brain/playbooks/` | 10 rule-driven playbooks, installed from Settings → Playbooks | |
| `services/brain/eval/` | The 30-task quality test set | |
| `services/sandbox` | **Code sandbox** (Python): workflow code and custom nodes, the workers' Python, report files. No internet, runs each job as an unprivileged user with limits | 8100 (internal) |
| `services/event-log` | Jobs and workflows (insert-only event log), dashboards, telemetry rules, REST + MCP + OpenAPI | 8080 |
| `prompts/` | Each worker type's instructions | |
| `skills/` | Built-in skills (SKILL.md each); more can be added in Settings → Skills | |
| `workflows/` | The starting workflow, *Safety alert* (v2 asks the shift in-charge; more are made in the app, with approval) | |
| `tools/openapi/` | One OpenAPI file per enterprise module; each operation becomes a tool | |
| `config/site.json` | Enterprise name, branding, modules, blocked devices, telemetry rules, starting workers | |
| `docs/` | [User guide](docs/GUIDE.md) and screenshots | |

Plan and status: [PLAN.md](PLAN.md).
