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
- **Follow-ups:** the Follow-up Agent chases a person on WhatsApp, then a call, then email, until the work order is closed. If nobody responds, it escalates.
- **Learning with a person in charge:** after a job, the Brain saves a lesson and can propose a workflow change. Nothing changes until an admin accepts it (Control panel → Needs you).
- **Team:** workers hand work to each other (`handoff`). **Team live** shows everything they do.

## What you can set up in the app

- **Workers** (`+ New worker`, or ask the Manager in chat): as many as you need. Each has its own model, instructions, tools, devices it may switch, zones, languages, channels and **custom settings** (`shift_start = 06:00`…), plus **its own approval rules**. The Conveyor Worker is only an example.
- **Workflows** live in each worker's chat (**Workflows** button next to Edit worker). The panel shows each workflow visually. Change it by asking the worker in the chat, or (admins) by editing a step and clicking **Propose change**. Either way the change appears in the chat as a card listing what is added, removed and changed; an admin clicks **Approve change** and it becomes the next version (or **Reject** and nothing changes). The worker is told in the chat. Running jobs keep the version they started with.
- **Build workflows by chat.** In the Manager's (or Brain's) chat, click **Workflows → Describe a new workflow** or just write, for example: *"Build a new workflow: when a forklift speeds in the yard, warn, call the supervisor and log it."* The worker reads this site's step types, modules, roles and safety rules, drafts the workflow, checks it (structure, every path covered, required fields, devices only a person may switch, unknown roles, clashing triggers), fixes what the check finds, and posts it as a proposal card. Version numbers are set automatically. Approve it and it starts on the next matching alert. Needs a model (Settings → Model); offline mode can't design workflows.
- **Approvals** (Settings → Safety): set each action to Automatic, Ask a person, or Never. Most actions are automatic. Anything asked from WhatsApp or Telegram that changes something always waits for a person.
- **Conveyors:** "Allow AI to STOP these devices" is on for `conveyor.*`, because the VMS / Home Assistant stops the belt and the worker sends the same stop after the alert. Starting a belt is always a person's job. Cranes and power isolation stay blocked.
- **People** (sidebar → People): one directory with numbers, WhatsApp, Telegram, email, shift, language and preferred channel order. Workflows find people by role and zone. Sumi makes calls and sends WhatsApp in local languages; the WhatsApp/Telegram bots are used when a person has them. **Who can reach them** limits each person to chosen workers (empty = every worker); other workers can't find, message or call them, and workflows skip them. What each Sumi agent knows will be set per Sumi worker.
- **Reviews and learning** (sidebar → Reviews): in workflows with an *AI check* set to "learn the threshold", alerts the model is sure about run automatically. The rest go to a person (Yes it's real / False alarm + note). Each answer goes to the model-training module, and the threshold moves: down by at most 0.05 at a time once people agree with the model often enough, and straight back up after a confident false alarm. The **automatic share** rises as the model proves itself. The example workflow *Conveyor 1 · AI check with human feedback* shows the full loop: stop belt → model check → person review → feedback to training → PA, call supervisor, work order.

## Live view (show it to clients)

Open **Live view** from the sidebar (or `/live`). It's a full-screen view of every worker and every system it works through, driven by real engine events:

- alerts arriving, sirens and PA through Home Assistant/VMS, WhatsApp and calls through Sumi, ERP/SAP updates, hand-offs between workers;
- blocked actions flashing red ("a person must do this");
- the live job's steps, today's numbers and what needs a person.

For a TV at a stall or in a control room, use **Control panel → Copy TV link**. It opens `/live?kiosk=1&t=…` without signing in, and it's read-only. Making a new link turns off the old one. Add `&loop=5` to the normal `/live` (signed in as admin) to fire a sample alert every 5 minutes.

## Connect other systems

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

## Let other software talk to the workers

Use a key from `API_KEYS` in `.env`.

```bash
# OpenAI-compatible (any app or SDK that speaks OpenAI chat)
curl https://<domain>/v1/chat/completions -H "Authorization: Bearer <key>" \
  -d '{"model":"worker/brain","messages":[{"role":"user","content":"Open jobs today?"}]}'

# MCP (Claude, IDEs, other agents): https://<domain>/mcp  → list_workers, ask_worker, enterprise_activity
# REST: https://<domain>/v1/openapi.json (engine) · https://<domain>:8443/openapi.json (event log, dashboards)
```
