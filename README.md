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
  <a href="ONPREM.md">On-premise / air-gapped</a>
</p>

![Building a workflow by chat: the Manager drafts it, checks it, and asks for approval](docs/screenshots/workflow-by-chat.png)

AI Frontline Worker is a self-hosted platform for **persistent AI workers**. Each worker has its own job, model, tools, memory, schedule and channels. Workers act **through the enterprise's existing systems**: cameras and VMS, Home Assistant devices, ERP (SAP, Oracle, Dynamics 365), CRM (Zoho, Salesforce, HubSpot), fleet and shipping, the people roster, and Sumi calls and WhatsApp. People talk to them in the app, on WhatsApp or on Telegram. Other software talks to them over an OpenAI-compatible API or MCP.

Run it on a laptop with Docker, on your own servers (including fully offline), or on AWS. Use Claude or any OpenAI-compatible model, including a local one.

**Safety is enforced in code, not left to the model.** No worker can switch conveyors, cranes or power isolation (except a stop where the site allows it). Each worker may only switch its own devices, and risky actions wait for a person to approve them.

## Features

**Workers**
- As many workers as you need, each with its own model, instructions, tools, devices, zones, languages, channels, custom settings and approval rules.
- Memory per worker plus shared enterprise knowledge; routines on a schedule ("every weekday at 9:00, send me a shift briefing").
- Workers hand work to each other and keep chasing people until the job is done.

**A real agent, not a chatbot**
- **Claude capabilities** per worker: web search and reading pages (with sources), a Python and Bash sandbox (pandas, charts, files that persist through the conversation), and finished **Excel, Word, PowerPoint and PDF files** the person downloads from the chat. Switch them off for sites where no data may leave the premises.
- **Runs its own code**: a sandboxed JavaScript tool for sums, conversions, thresholds and data reshaping, on any model, including on-premise.
- **Skills** in the Agent Skills format: know-how a worker loads only when a task needs it. Ships with shift handover, incident investigation (5 whys), safety announcements, data reports and SOP writing; add your own, or let workers propose new ones for approval.
- **Guardrails enforced in code**: outside data can never give instructions (prompt-injection shield), messages per person per hour, blocked words, ID and card numbers hidden, daily model budget per worker, API calls only to allowed hosts, and every change to the outside world waits for a person.
- **Rules for every worker** (company tone, who decides what) on top of each worker's own instructions.

**Workflows**
- Alert → AI check → siren / PA → WhatsApp or call → wait for acknowledgement → work order → close with proof, run step by step in code.
- **Built and changed by chat.** Describe a workflow in your words. The worker drafts it, checks it (every path covered, required details, safety, roles), and posts it in the chat with what is added and changed. A person approves it, and it becomes the next version.
- Visual workflow panel inside each worker's chat; running jobs keep the version they started with.
- **Read value, Code and Custom steps**: read sensor values or any API, compute and decide in code (for example *add two temperatures and take the "above 150" path*), and build your own reusable steps (code or an API call) in a step library. Workers can design these steps in chat too.

**Learning with a person in charge**
- When the model is unsure, a person reviews the alert. Every answer goes back to model training, the threshold moves, and more alerts run automatically over time.

**People**
- One directory with phone, WhatsApp, Telegram, email, shift, language and preferred channels, and **which workers may reach each person**.

**Approvals and safety**
- Each action set to Automatic, Ask a person, or Never, enterprise-wide and per worker. Requests from WhatsApp or Telegram that change something always wait for a person.

**Integrations**
- Ready-made catalog with logos: Home Assistant, SAP, Oracle, Dynamics 365, OPC UA, Zoho CRM and Zoho apps, HubSpot, Salesforce, Samsara, Geotab, Shiprocket, DHL, UPS, FedEx, plus any MCP server, any OpenAPI file, and any VMS or camera AI through a webhook with field mapping.

**Show it**
- **Live view**: a full-screen picture of the workers and systems, moving as things happen. Show all workers or one; put it on a TV with a read-only link.
- Dashboards: control room per job, history, insights, follow-ups, modules.
- Light and dark mode.

**Deploy anywhere**
- Docker Compose on a Mac or Linux server, AWS in one script, or fully on-premise with no internet. Encrypted secrets, sign-in with admin and operator roles, audit trail of every step.

## Screens

| | |
|---|---|
| ![Control panel](docs/screenshots/control-panel.png) **Control panel**: what is running, what needs you, test alerts | ![Live view](docs/screenshots/live-view.png) **Live view**: the workers and systems at work, for clients and TVs |
| ![Approved workflow](docs/screenshots/workflow-approved.png) **Approve in the chat**: the change goes live as the next version | ![Control room](docs/screenshots/control-room.png) **Control room**: every step of one job, with timings and proof |
| ![Reviews](docs/screenshots/reviews-learning.png) **Reviews**: people's answers train the model and raise automation | ![People](docs/screenshots/people.png) **People**: how to reach everyone, and which workers may |
| ![Integrations](docs/screenshots/integrations.png) **Integrations**: ERP, CRM, fleet, shipping, MCP, OpenAPI | ![Approvals](docs/screenshots/safety-approvals.png) **Safety**: what runs automatically, what needs a person |
| ![Team live](docs/screenshots/team-live.png) **Team live**: the activity log, one worker at a time | ![One worker](docs/screenshots/live-one-worker.png) **Live view for one worker** |
| ![Excel in chat](docs/screenshots/excel-in-chat.png) **Files from the chat**: a worker makes an Excel report and you download it | ![Custom step](docs/screenshots/custom-step.png) **Custom steps**: your own code or API step, tested before saving |
| ![Agent settings](docs/screenshots/agent-guardrails.png) **Agent**: capabilities, rules for every worker, guardrails, model use | ![Skills](docs/screenshots/skills.png) **Skills**: know-how workers load when a task needs it |
| ![Dark mode](docs/screenshots/dark-chat.png) **Dark mode** | ![Live view dark](docs/screenshots/live-view-dark.png) **Live view, dark** |

## Quick start

You need Docker (Docker Desktop on a Mac) and git.

```bash
git clone https://github.com/VariPhiGen/ai-frontline-worker.git
cd ai-frontline-worker
./scripts/setup.sh                 # creates .env with random keys and an admin password (safe to re-run)
docker compose --profile mocks up -d --build
```

Open http://localhost:3000 and sign in as `admin` with the password that `setup.sh` printed (`grep ADMIN_PASSWORD .env` shows it again). Then:

1. **Settings → Model**: choose Claude, paste an API key from console.anthropic.com (it starts with `sk-ant-api03-`), pick a model from the list (**Load models** shows every model your key can use), press **Test**, then **Save**. Each worker can use a different model (Edit worker → Model). OpenAI, Gemini, Groq, DeepSeek, Mistral, OpenRouter, Azure or a local model with Ollama work too, and each worker can use its own.
2. **Control panel → Simulate an alert → Person in conveyor zone**. The Brain runs the workflow through the sample enterprise; open **Live view** to watch it.
3. Chat with a worker: "enterprise status", "who is on shift?", "look at camera 14", or *"Build a new workflow: when a forklift speeds in the yard, warn, call the supervisor and log it."*

The `mocks` profile starts a sample enterprise (VMS, Home Assistant, ERP, People, Sumi, model training) for demos. Leave it out when real systems are connected. Without a model the app runs in **offline mode**: workflows still run and simple questions are answered, but workers can't reason or design workflows.

To update later: `git pull && docker compose up -d --build`.

## Connect your systems

- **Enterprise modules:** set `VMS_URL`, `HOME_ASSISTANT_URL` (+ `HOME_ASSISTANT_TOKEN`), `ERP_URL`, `PEOPLE_URL`, `SUMI_URL` and `TRAINING_URL` in `.env`. The module APIs are described in `tools/openapi/`.
- **Settings → Integrations** has a catalog of ready-made connections, each with a form and a **Test** button:
  - Home Assistant (its built-in MCP server)
  - SAP S/4HANA (OData/OpenAPI, or an MCP gateway: SAP Integration Suite, AWS for SAP)
  - Oracle Database (ORDS `/mcp` or SQLcl)
  - Microsoft Dynamics 365 ERP (MCP)
  - OPC UA for PLC/SCADA (community MCP servers, read-only)
  - CRM: Zoho CRM (built-in MCP servers), other Zoho apps (Zoho MCP), HubSpot, Salesforce hosted MCP
  - Logistics: Samsara and Geotab fleet (MCP, read-only), Shiprocket (MCP), DHL, UPS and FedEx (OpenAPI)
  - any MCP server (link or command)
  - any REST API with an OpenAPI file
  
  Each card shows the vendor's logo (bundled, so it works offline). Keys are stored encrypted. Changes in outside systems always need approval; read-only integrations only get the tools that look.
- **Any VMS or camera AI, without knowing its API:** go to Settings → Integrations → **Any VMS or camera AI** and paste one sample event. Press **Find fields**, check the mapping and translate their words to ours (for example "Person in danger zone" = `person_in_zone`), then **Test** and **Save**. Then put the link it gives you in the VMS's HTTP/webhook action (Milestone rules, Genetec, Hikvision, Axis, Frigate and others can send one). Its alerts then start the matching workflow.
- The enterprise module addresses (VMS, Home Assistant, ERP, People, Sumi, training) can also be set in Settings → Integrations instead of `.env`.
- `config/connectors.json` still works for setups you keep in files.
- **WhatsApp:** go to Settings → Channels and enter the Meta Cloud API token, phone number ID, app secret and verify token. The webhook is `https://<domain>/channels/whatsapp`.
- **Telegram:** go to Settings → Channels, enter the bot token from @BotFather, then press **Connect** (this needs https).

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
| `apps/chat-web` | The app: sign-in, chat with workers, workflows panel, Control panel, Team live, Live view, Reviews, People, Settings | 3000 |
| `services/brain` | **Worker engine.** Agent loop (Claude or any OpenAI-compatible model), tools, safety guard, approvals, memory, routines, follow-ups, workflow runner and workflow kit, WhatsApp/Telegram, OpenAI-compatible API, MCP | 8070 |
| `services/event-log` | Jobs and workflows (insert-only event log), dashboards, telemetry rules, REST + MCP + OpenAPI | 8080 |
| `services/mock-modules` | Sample enterprise for demos | 8090 |
| `prompts/` | Each worker type's instructions | |
| `skills/` | Built-in skills (SKILL.md each); more can be added in Settings → Skills | |
| `workflows/` | Starting workflows (later versions are made in the app, with approval) | |
| `tools/openapi/` | One OpenAPI file per enterprise module; each operation becomes a tool | |
| `config/site.json` | Enterprise name, branding, modules, blocked devices, telemetry rules, starting workers | |
| `docs/` | [User guide](docs/GUIDE.md) and screenshots | |

Plan and status: [PLAN.md](PLAN.md).
