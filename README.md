# AI Frontline Worker

VariPhi's AI Frontline Worker: chat-first AI workers that watch the plant, warn people, chase open work and record every step, running on [Rakazo](https://github.com/elie222/rakazo). Screens always say **AI Frontline Worker**.

```
 VMS / telemetry ──alert──▶ Rakazo workers (Brain, Follow-up Agent, …)
                                 │  MCP / OpenAPI tools
        ┌────────────────────────┼─────────────────────────────┐
        ▼                        ▼                             ▼
  Event log (this repo)    Plant modules                 Pages (save_page)
  workflows · jobs ·       VMS · Home Assistant ·        Control room · History ·
  follow-ups · rules       ERP · People · Sumi · …       Insights · Modules · Follow-ups
        ▲
        └── Chat app (this repo): one chat per worker, cards with "Get details"
```

## What is in the repo

| Path | What |
|---|---|
| `services/event-log` | REST API + **MCP server** + **OpenAPI**; Postgres event log (insert-only), workflow engine, follow-ups, telemetry rules, module health, page renderer |
| `services/event-log/templates` | The five dashboard pages (self-contained HTML, one data block) and the layout routine |
| `services/mock-modules` | Fake VMS, Home Assistant, telemetry, ERP, People, Sumi, model training + a rehearsal panel |
| `apps/chat-web` | Chat front end: workers in the sidebar, cards, Get details, Rakazo API proxy |
| `workflows/` | Demo workflow specs (conveyor v3 and v4, lone worker, permit zone, motor overheat) |
| `tools/openapi/` | OpenAPI JSON connectors for every module and the event log (import into Rakazo) |
| `rakazo/` | How to run and configure Rakazo: worker instructions, approvals, routines, `install.sh` |
| `config/site.json` | Site, branding colours, lanes, modules, blocked devices, telemetry rules, workers |
| `scripts/` | `setup.sh` (creates `.env` with keys), `demo-run.mjs` (scripted job, also the stall fallback), `onprem-check.sh`, `offline-bundle.sh`, `offline-load.sh` |

## Run it

Needs Docker with the Compose plugin.

```bash
./scripts/setup.sh                 # .env with random passwords and API keys
docker compose up -d --build       # db, event-log, chat-web (+ mocks by default)
```

| Open | URL |
|---|---|
| Chat app + **Control panel** (status, simulate the plant, demo jobs, modules on/off, connections) | http://localhost:3000 |
| API docs | http://localhost:8080/docs |
| OpenAPI | http://localhost:8080/openapi.json |
| MCP | `POST http://localhost:8080/mcp` (streamable HTTP, Bearer key) |
| A page | http://localhost:8080/pages/control_room?key=&lt;read key&gt; |
| Mock modules (used by the Control panel; Rakazo imports their OpenAPI from here) | http://localhost:8090 |

Play a whole job without Rakazo: **Control panel → Run a demo job**, or from a terminal:

```bash
EVENT_LOG_KEY=<write key> node scripts/demo-run.mjs conveyor        # timeout branch
EVENT_LOG_KEY=<write key> node scripts/demo-run.mjs conveyor --ack  # acknowledged branch
EVENT_LOG_KEY=<write key> node scripts/demo-run.mjs lone-worker
EVENT_LOG_KEY=<write key> node scripts/demo-run.mjs permit
```

Then connect Rakazo: **[rakazo/SETUP.md](rakazo/SETUP.md)**.

### Fully on-premise

Runs with no internet once the images are on the server: see **[ONPREM.md](ONPREM.md)**.

```bash
./scripts/onprem-check.sh            # checks the running stack from inside its network
./scripts/onprem-check.sh --airgap   # restarts it with no route to the internet and checks again
```

## Configure

Everything is set in two places, no code changes:

- **`.env`** – ports, passwords, API keys, Rakazo URLs, module URLs, which optional services run (`COMPOSE_PROFILES=mocks,https,llm`), TLS mode. See `.env.example`.
- **`config/site.json`** – product name, site, colours and fonts, module lanes, modules to health-check, blocked device patterns, telemetry rules, the workers listed in the chat, and links to Rakazo pages for Get details.

Switch from mocks to real modules: set `VMS_URL`, `HOME_ASSISTANT_URL`, `ERP_URL`, … in `.env`, remove `mocks` from `COMPOSE_PROFILES`, and change `servers[0].url` in the module files under `tools/openapi/` before importing them into Rakazo.

## API access

- **Keys:** `EVENT_LOG_TOKEN` (admin) and `API_KEYS=name:key:scope,…` with scope `read`, `write` or `admin`. Send `Authorization: Bearer <key>` or `X-API-Key: <key>`; pages also take `?key=`. With no keys set the API is open (development only; it logs a warning).
- **MCP tools:** `run_start`, `step_report`, `run_get`, `runs_list`, `stats_today`, `workflow_list|get|validate|save`, `page_render`, `page_data`, `followup_create|due|log|update|list`, `modules_status`.
- **OpenAPI:** `/openapi.json` (also exported to `tools/openapi/event-log.openapi.json`).
- **Webhooks out:** telemetry conditions post to `BRAIN_WEBHOOK_URL`; Sumi results are forwarded to `FOLLOWUP_WEBHOOK_URL`. Both are signed with HMAC-SHA256 (`WEBHOOK_SIGNATURE_HEADER`).

### How a worker runs a job

```
run_start(trigger)            → { event_id, next: [steps with instructions] }
  do each step with the module tools
step_report(event_id, step)   → { next, blocked, skipped, closed }
  … repeat until closed
page_render("control_room")   → HTML for save_page, after each step
```

Branches are decided by the event log from the workflow spec (confidence thresholds, timeouts, options), never by the model. Steps that would touch a blocked device (`conveyor.*`, `crane.*`, `power.isolation.*`) are recorded as **locked** and refused with `403`, even when asked directly.

## Develop

```bash
cd services/event-log && npm ci
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/throwaway npm test   # wipes that database
npm run dev                         # tsx watch; needs DATABASE_URL
npm run export-openapi              # refresh tools/openapi/event-log.openapi.json
cd ../mock-modules && npm ci && npm run export-openapi   # refresh module connectors
```

## Safety rules (from the build spec)

- The first alarm stays local: the VMS or Home Assistant sounds the first siren on its own rule. If Rakazo or the model is down, the siren still sounds.
- Workers warn, inform, record and chase; they never control machines that can hurt people.
- Event rows are insert-only; a correction is a new row.
- No camera frames are stored at the venue; proof is still images only.
