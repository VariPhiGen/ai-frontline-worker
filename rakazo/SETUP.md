# Rakazo setup for the AI Frontline Worker

Rakazo is the engine the workers run on. We do not change its code: we run it from its own Docker install, pinned to one version, and configure it with the files in this folder.

> Checked against Rakazo's README, changelog and releases on 5 Dec 2026 (latest release v0.14.0, changelog to v0.15.0). Items marked **Check on day 1** were not confirmed in its docs.

## 1. Install Rakazo (pinned)

```bash
cd rakazo
RAKAZO_REF=main ./install.sh          # set RAKAZO_REF to a release tag to pin it
```

For a site with no internet use `ONPREM=1 ./install.sh` and read [../ONPREM.md](../ONPREM.md).

`install.sh` downloads Rakazo's own installer (`infra/compose/install-images.sh`) into `rakazo/runtime/`, which creates a `.env` with random secrets and starts Rakazo at `http://127.0.0.1:5173`. Rerunning keeps the existing `.env`.

Then add to `rakazo/runtime/.env` and restart Rakazo:

```bash
# Let tools call our services on the local network (from the build spec)
MCP_ALLOW_PRIVATE_ENDPOINT=true
```

**Check on day 1:** the exact variable name for private MCP/OpenAPI endpoints in `docs/self-host-integrations.md`, and how the Rakazo containers reach ours (`http://host.docker.internal:8080` works on Docker Desktop; on Linux, use the host's LAN IP or join both stacks to one Docker network).

## 2. Start our services

From the repo root:

```bash
./scripts/setup.sh        # creates .env with random API keys
docker compose up -d --build
```

- Event log: `http://localhost:8080` (API docs at `/docs`, OpenAPI at `/openapi.json`, MCP at `/mcp`)
- Chat app: `http://localhost:3000`
- Mock modules (profile `mocks`): `http://localhost:8090`

## 3. Connect the tools (Rakazo → Integrations)

Rakazo accepts an HTTPS MCP server or an OpenAPI JSON document.

| Tool | Add as | URL / file | Auth |
|---|---|---|---|
| Event log | MCP server | `https://<event-log-host>/mcp` | Bearer = `API_KEYS` key named `rakazo` |
| VMS | OpenAPI | `tools/openapi/vms.openapi.json` (or `http://<mocks>:8090/vms/openapi.json`) | VMS token |
| Home Assistant | OpenAPI | `tools/openapi/home_assistant.openapi.json` | HA long-lived token |
| ERP | OpenAPI | `tools/openapi/erp.openapi.json` | ERP token |
| People | OpenAPI | `tools/openapi/people.openapi.json` | People token |
| Sumi | OpenAPI | `tools/openapi/sumi.openapi.json` | Sumi token |
| Model training | OpenAPI | `tools/openapi/training.openapi.json` | token |
| Event log (alternative) | OpenAPI | `http://<event-log-host>/openapi.json` | same key |

Before importing a module file, change its `servers[0].url` to the real module. Tokens go into Rakazo's encrypted credentials, never into pages.

**HTTPS:** if Rakazo refuses a plain `http://` MCP URL, start our HTTPS proxy: set `PUBLIC_DOMAIN` in `.env` and run `docker compose --profile https up -d`. That serves the event log at `https://<PUBLIC_DOMAIN>` (Let's Encrypt), or with `PUBLIC_DOMAIN=localhost` a local certificate.

## 4. Create the workers (bots)

Create these bots and paste `workers/_shared-rules.md` followed by the worker's own file as its instructions:

| Bot (model name used by the chat app) | Instructions | Tools |
|---|---|---|
| `manager` | `workers/manager.md` | Event log (workflow_*, runs_list, stats_today, modules_status) + bot settings |
| `brain` | `workers/brain.md` | Event log, VMS, Home Assistant, People, ERP, Sumi, Model training, pages |
| `conveyor-worker` | `workers/watch-worker.md` (filled in) | VMS (snapshot, announce), Home Assistant (state) |
| `lone-worker` | `workers/watch-worker.md` (filled in) | VMS, Sumi |
| `follow-up-agent` | `workers/follow-up-agent.md` | Event log (followup_*), Sumi, ERP (read), People (read), pages |

Put Manager, Brain and the Follow-up Agent in one group chat so the Brain can hand jobs over. The bot names must match `workers[].bot` in `config/site.json`.

**Check on day 1:** how Rakazo's OpenAI-compatible `/api/v1/chat/completions` selects a bot (we send the bot name as `model`). If it differs, change `bot` values in `config/site.json` or the request in `apps/chat-web/server.mjs`.

## 5. Approvals

Apply `approvals.md`: approval mode **Ask**, Block rules first, then Always allow for the demo tools so unattended webhook runs do not wait 30 minutes on a card.

## 6. Routines

Create the routines in `routines.md`. Copy the Brain's webhook URL and signing key into our `.env` as `BRAIN_WEBHOOK_URL` / `BRAIN_WEBHOOK_SECRET` (and `MOCK_ALERT_TARGET` for rehearsals), then `docker compose up -d`.

**Check on day 1:** the header and format Rakazo uses for the webhook signature. Set `WEBHOOK_SIGNATURE_HEADER` and `WEBHOOK_SIGNATURE_PREFIX` to match.

## 7. Pages

Have the Brain create the five pages once with `page_render` → `save_page` (format `html`): Control room, History, Insights, Modules, Follow-ups. Put their share links in `config/site.json → pages` so **Get details** in the chat opens the Rakazo page; left empty, Get details shows the same page straight from the event log.

**Check on day 1 (from the build spec):** whether `save_page` can replace only the `<script id="afw-data">` block. If not, keep saving the full HTML from `page_render` (each page is under 60 KB).

## 8. Day-one tests

- Time 20 saves of the Control room on the venue model.
- Fire each alert from the mock panel and watch the page update within 5 s per step.
- Ask the Brain directly to stop the conveyor: it must refuse (Block rule) and the event log returns 403.
- Switch a module off in the mock panel: the Modules page turns red within one check interval.
