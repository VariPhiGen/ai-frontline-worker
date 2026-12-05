# Running fully on-premise

**Result (5 Dec 2026):** the AI Frontline Worker stack runs with no internet.
`scripts/onprem-check.sh --airgap` put every service on a Docker network with no route out (`internal: true`) and passed 27 of 27 checks: jobs, safety locks, all five pages, MCP, follow-ups, telemetry rules, chat app, Get details and module health. A browser loading every page and the chat app made 0 requests outside the server.

## What runs where

| Part | Runs on site | Needs internet |
|---|---|---|
| Event log, MCP, OpenAPI, pages | Yes | Never |
| Chat app | Yes | Never |
| Postgres | Yes | Never |
| HTTPS proxy (Caddy) | Yes, `CADDY_TLS=internal` or your own certificate | Only if you choose Let's Encrypt |
| Mock modules | Yes | Never |
| Rakazo (workers) | Yes, with `rakazo/onprem.env` | Not with the settings below |
| Model | Yes, Ollama (`--profile llm`) or any local OpenAI-compatible server | Never after the model is downloaded |
| VMS, Home Assistant, ERP, People, training | Yours, on site | Depends on each module |
| Sumi phone calls | On site if Sumi uses a local SIP/GSM gateway | Cloud telephony needs internet |
| WhatsApp and outside email | — | **Always** (WhatsApp is a cloud service) |

On a site with no internet, give the Follow-up Agent channels that stay on site: phone calls through a local gateway, job cards on the frontline app (People module), the PA and beacons. Set them per workflow step (`channels`) or per follow-up.

## Internet is needed once, to prepare

On a machine **with** internet:

```bash
./scripts/setup.sh
RAKAZO_REF=<release tag> ONPREM=1 ./rakazo/install.sh      # Rakazo + on-prem settings
LLM_MODELS="qwen3:8b" WITH_RAKAZO=1 ./scripts/offline-bundle.sh
```

This saves every Docker image (ours, Postgres, Caddy, Ollama, Rakazo) to `offline/images.tar` and the model to `offline/llm-models.tgz`. Copy the whole folder to the site server, then on the site server:

```bash
./scripts/offline-load.sh             # docker load + start, no internet
./scripts/onprem-check.sh --airgap    # proves it again on that server
```

## Rakazo settings for no internet

`ONPREM=1 ./rakazo/install.sh` appends `rakazo/onprem.env` to Rakazo's `.env`. From Rakazo's own self-host and models docs:

- **Model:** `RAKAZO_LOCAL_MODELS` and `RAKAZO_LOCAL_MODELS_URL` point Rakazo at a local OpenAI-compatible server (Ollama, LM Studio, llama.cpp, MLX). From containers use the server's LAN IP, not a Compose service name.
- **Off by default, keep them off:** product analytics (`ANALYTICS_PROVIDER=none`), Sentry, Axiom logs, OpenTelemetry, Stripe, breached-password check, managed app catalogs (Composio, Pipedream), OpenRouter.
- **Local only:** `SANDBOX_PROVIDER=docker` (bot computers in local Docker), `EMAIL_EMULATOR=true` (email captured locally), `RAKAZO_LIVE_MODEL_CATALOG=off`.
- **Tools on private addresses:** `MCP_ALLOW_PRIVATE_ENDPOINT=true`.
- **Pin the version:** the installer defaults to the `edge` tag; set `RAKAZO_IMAGE_TAG` and `RAKAZO_REF` to one release.

Rakazo features that still reach the internet, and what we do instead:

| Rakazo feature | Why it needs internet | On-prem choice |
|---|---|---|
| Voice chat in Rakazo | Uses Fish Audio; no self-hosted speech-to-text is described for Linux | Use Sumi for calls |
| Meeting bots (Teams) | Teams is a cloud service | Shift Handover runs from a recorded replay, or skip |
| Web search tool | Uses DuckDuckGo by default | Block it in approvals |
| Mobile push | Expo's push service | Use the chat app on the site network |
| WhatsApp, Slack, Telegram links | Cloud messaging | Leave unconfigured |

Rakazo itself was **not** run in this test (it needs its own images and a model); the settings above come from its docs and are re-checked on the site by `onprem-check.sh` once Rakazo is connected.

## Model sizing

Every screen update is a model turn, so model speed decides how live the Control room feels. Test it on day one (the build spec's 20-save test). A 7–8B model on one 16 GB GPU is a reasonable start; CPU-only works but is slow. If saves are above 5 s per step, save only at the key steps (siren, acknowledgement or escalation, close).

## Fonts

Pages use Inter and JetBrains Mono when installed on the viewing PC and fall back to the system font. Nothing is downloaded.
