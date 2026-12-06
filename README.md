# AI Frontline Worker

AI workers for plants, by VariPhi. Each worker is a persistent AI teammate with its own job, model, tools, memory and schedule. Workers act **through the plant's existing systems**: cameras (VMS), Home Assistant devices, ERP, the people roster, Sumi calls and WhatsApp, and any other system with an OpenAPI file or an MCP server. People talk to them in the app, on WhatsApp or on Telegram, and other software talks to them over an OpenAI-compatible API or MCP.

Safety is enforced in code, not left to the model. No worker can ever switch conveyors, cranes or power isolation. Each worker can only switch its own list of devices. Risky actions wait for a person to approve them.

## What's inside

| Part | What it does | Port |
|---|---|---|
| `services/brain` | **Worker engine.** Agent loop (Claude or any OpenAI-compatible model), tools, safety guard, approvals, memory, routines, follow-up chasing, workflow runner, WhatsApp/Telegram, OpenAI-compatible API, MCP | 8070 |
| `services/event-log` | Jobs and workflows (insert-only event log), dashboards (Control room, History, Insights, Modules, Follow-ups), telemetry rules, REST + MCP + OpenAPI | 8080 |
| `apps/chat-web` | The app: sign-in, live chat with workers, Control panel, Team live, Settings | 3000 |
| `services/mock-modules` | Sample plant (VMS, Home Assistant, ERP, People, Sumi, training) for demos | 8090 |
| `prompts/` | Each worker type's instructions (edit to change how workers behave) | |
| `workflows/` | Alert workflows (versioned; changed by chat, with approval) | |
| `tools/openapi/` | One OpenAPI file per plant module; the engine turns each operation into a tool | |
| `config/site.json` | Plant, branding, modules, blocked devices, telemetry rules, starting workers | |

## Run it (laptop or server)

You need Docker (Docker Desktop on a Mac).

```bash
./scripts/setup.sh                 # creates .env with random keys and an admin password (safe to re-run)
docker compose up -d --build
```

Open http://localhost:3000 and sign in as `admin` with the password that `setup.sh` printed. Then:

1. **Settings → Model:** choose Claude, paste your API key, press **Test**, then **Save**. Other providers work too: OpenAI, Gemini, Groq, DeepSeek, Mistral, OpenRouter, Azure, or a local model with Ollama. You can add several profiles and give each worker its own (for example `main:claude-opus-5-5` for the Brain).
2. **Control panel → Simulate the plant → Person in conveyor zone.** The Brain runs the workflow through the sample plant, and the Control room shows it live.
3. Chat with any worker: "plant status", "who is on shift?", "look at camera 14", "every weekday at 9:00 send me a shift briefing".

Without a model the app runs in **offline mode**. Workflows still run and simple questions are answered, but the workers can't reason.

## How a worker works

```
message / alert / schedule / WhatsApp / API
        │
        ▼
  worker engine ── instructions (prompts/ + card + extra instructions)
        │          memory (its own + plant knowledge)
        │          model (Settings → Model, per worker)
        ▼
  tools ── safety guard ──► allowed: runs now
        │                 ├► needs approval: card for an admin
        │                 └► blocked: refused, "a person must do this"
        ▼
  plant systems (VMS, Home Assistant, ERP, People, Sumi, OpenAPI/MCP connectors)
        ▼
  event log (every step, who, when, proof) ──► dashboards
```

- **Alerts** come into `/hooks/alert`, signed with `WEBHOOK_SECRET`. The workflow runner runs the fixed steps directly in code, with no model on the siren path. It asks the model only when a step has to *decide* something, and afterwards for the after-action review.
- **Follow-ups:** the Follow-up Agent chases a person on WhatsApp, then a call, then email, until the work order is closed. If nobody responds, it escalates.
- **Learning with a person in charge:** after a job, the Brain saves a lesson and can propose a workflow change. Nothing changes until an admin accepts it (Control panel → Needs you).
- **Team:** workers hand work to each other (`handoff`). **Team live** shows everything they do.

## Connect other systems

- **Plant modules:** set `VMS_URL`, `HOME_ASSISTANT_URL` (+ `HOME_ASSISTANT_TOKEN`), `ERP_URL`, `PEOPLE_URL`, `SUMI_URL` and `TRAINING_URL` in `.env`. The module APIs are described in `tools/openapi/`.
- **Any other system:** copy `config/connectors.example.json` to `config/connectors.json` and add OpenAPI services (SAP, Maximo, HRMS…) or MCP servers (for example a read-only SCADA gateway). Then go to **Settings → Connected systems → Reload**. Changes made in outside systems always need approval.
- **WhatsApp:** go to Settings → Channels and enter the Meta Cloud API token, phone number ID, app secret and verify token. The webhook is `https://<domain>/channels/whatsapp`.
- **Telegram:** go to Settings → Channels, enter the bot token from @BotFather, then press **Connect** (this needs https).

## Let other software talk to the workers

Use a key from `API_KEYS` in `.env`.

```bash
# OpenAI-compatible (any app or SDK that speaks OpenAI chat)
curl https://<domain>/v1/chat/completions -H "Authorization: Bearer <key>" \
  -d '{"model":"worker/brain","messages":[{"role":"user","content":"Open jobs today?"}]}'

# MCP (Claude, IDEs, other agents): https://<domain>/mcp  → list_workers, ask_worker, plant_activity
# REST: https://<domain>/v1/openapi.json (engine) · https://<domain>:8443/openapi.json (event log, dashboards)
```

## Deploy

- **AWS (Mumbai or any region):** see [DEPLOY-AWS.md](DEPLOY-AWS.md). One script sets up a fresh Ubuntu server with HTTPS.
- **Fully on-premise / no internet:** see [ONPREM.md](ONPREM.md). `./scripts/onprem-check.sh --airgap` proves it.

## Develop and test

```bash
cd services/event-log && TEST_DATABASE_URL=postgres://… npx vitest run   # 23 tests
cd services/brain && npm test                                           # guard, schedules, streaming, tools…
./scripts/onprem-check.sh                                               # 29 end-to-end checks in Docker
```

Backups: `./scripts/backup.sh` (the AWS setup schedules it nightly).
