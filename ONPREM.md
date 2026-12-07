# Running fully on-premise

**Result (6 Dec 2026):** the whole stack runs with no internet. `scripts/onprem-check.sh --airgap` puts every service on a Docker network with no route out (`internal: true`), then runs 33 checks, and all of them passed:

- internet really is blocked
- jobs and both safety locks
- all five dashboards are self-contained
- MCP on both services
- follow-ups and telemetry rules
- sign-in
- the worker engine starting a workflow for an alert and sounding the siren through the module
- the workers' chat API and MCP

## What runs where

| Part | Runs on site | Needs internet |
|---|---|---|
| Worker engine, event log, app, Postgres | Yes | Never |
| Code sandbox (Python, workflow code nodes, Excel/Word/PDF/PowerPoint reports) | Yes, on an internal network with no route out | Never |
| HTTPS (Caddy) | Yes, `CADDY_TLS=internal` or your own certificate | Only for Let's Encrypt |
| Model | Local: Ollama (`--profile llm`) or any OpenAI-compatible server on site | Claude and other cloud models need internet |
| VMS, Home Assistant, ERP, People, training | Yours, on site | Depends on each module |
| Sumi calls | On site with a local SIP/GSM gateway | Cloud telephony needs internet |
| Voice: speech to text (Whisper, IndicConformer) and spoken replies (Piper) | Yes, the `voice` service | Only once, to download the models |
| WhatsApp, Telegram | — | Always (they are cloud services) |

On a site with no internet, choose **Settings → Model → Local model**, then under *Runs on* pick **Ollama container on this server** (Linux) or **Docker Desktop on this computer**. Workers keep every local tool: Python, files, reports and all workflow nodes. Only nodes that call an API outside the site network, and Claude's web search, need the internet; with `AIRGAP=1` the workflow check refuses such nodes. Also give the Follow-up Agent channels that stay on site: calls through a local gateway, job cards in the People module, the PA and beacons.

A site that has internet but must keep enterprise data on site can still use Claude: only the conversation text goes to the model. No code runs at the model provider. The event log, memory, files, reports and dashboards stay on the server.

## Internet is needed once, to prepare

On a machine **with** internet:

```bash
./scripts/setup.sh
LLM_MODELS="qwen3:8b" ./scripts/offline-bundle.sh
```

This saves every Docker image (ours, Postgres, Caddy, Ollama) to `offline/images.tar`, and the model to `offline/llm-models.tgz`. Copy the whole folder to the site server. Then, on the site server:

```bash
./scripts/offline-load.sh
COMPOSE_PROFILES=llm docker compose up -d --no-build
./scripts/onprem-check.sh --airgap
```

Then go to Settings → Model, choose **Local model**, set the model to `qwen3:8b`, **Test**, and **Save**.

## Model sizing

The siren, PA and messages don't wait for the model, because the workflow runner does those steps directly. The model is used for chat, decide steps and reviews.

- An 8B model on one 16 GB GPU is a reasonable start.
- CPU-only works for workflows and short questions, but replies are slow.
- Tool use (calling enterprise systems) needs a model that supports function calling. VariPhi SLM (all sizes) does.
- Small-model mode turns on by itself for a model server on the site network: fewer tools per message, shorter instructions, temperature 0.2, and tool calls written as text are still run. See the user guide.
- Pull models with `./scripts/pull-model.sh qwen3:8b` (or put them in the offline bundle with `LLM_MODELS`).

## Site appliance (one GPU server per large site)

For an air-gapped plant, or to bring the cost per message to zero, run the local model and voice on one GPU server:

```bash
docker compose -f docker-compose.yml -f docker-compose.appliance.yml --profile llm up -d --build
```

- Needs an NVIDIA GPU and the NVIDIA Container Toolkit. 16 GB holds an 8B model plus Whisper large-v3-turbo; 24 GB adds IndicConformer comfortably.
- The voice service runs Whisper on the GPU (`VOICE_DEVICE=cuda`) and installs IndicConformer (`VOICE_WITH_INDIC=1`, needs `HF_TOKEN` once to download the gated model).
- On site with no internet: MQTT, Modbus, OPC UA, BACnet, PI and InfluxDB on the site network, Maximo or SAP on premise, badge readers, location tags, gas detectors, mustering, incidents, checklists, photos, attendance webhooks, SMTP to an on-site mail server and Teams/Slack through a site proxy all work locally. Site weather (Open-Meteo), UpKeep, SOP sync from SharePoint or Google Drive, and the Google Calendar and Outlook Calendar integrations need the internet; leave them off there (iCal links from an on-site calendar server still work). Sites with internet use them as normal.
- `AIRGAP=1` keeps web search off. Choose **Local model** in Settings → Model and **Whisper** or **IndicConformer** in Settings → Voice.
- Voice models download into the `voice-models` volume on first use. For a site with no internet, start the stack once on a machine with internet, say one voice command, then copy the volume with the offline bundle.

## Fonts

Pages use Inter and JetBrains Mono when they're installed on the viewing PC. Otherwise they fall back to the system font. Nothing is downloaded.
