# AI Frontline Worker: plan, end to end

VariPhi · status on 6 Dec 2026 · ProTecht 2.0 stall demo 14–15 Dec (build week 6–11 Dec)

## The idea

The idea is AI teammates for enterprises, built like Grok Bot. Each worker is a persistent bot with a job, a model, tools, memory and a schedule. Workers work **through the systems the enterprise already has**: cameras, sirens and PA, Home Assistant, ERP, the people roster, and Sumi for calls and WhatsApp. They also work through any other system that has an OpenAPI file or an MCP server. People talk to workers in our app, on WhatsApp or on Telegram. Other software talks to them through an OpenAI-compatible API or MCP.

## Status

| # | Capability | Status |
|---|---|---|
| 1 | **Worker engine**: local models (Ollama, vLLM), Claude (Sonnet/Opus/Haiku 5.5) or any OpenAI-compatible model (OpenAI, Gemini, Groq, DeepSeek, Mistral, OpenRouter, Azure); model chosen per worker | Built |
| 2 | **Settings page**: model profiles with a Test button, encrypted keys, channels, safety rules, connected systems, enterprise knowledge, users | Built |
| 3 | **Tools**: every module API becomes a tool automatically. Outside systems connect through `config/connectors.json` (OpenAPI or MCP) | Built |
| 4 | **Safety in code**: conveyor, crane and power isolation are blocked for every worker; each worker switches only its own devices; approvals for gates, changes and outside writes | Built and tested |
| 5 | **Alerts → workflows**: steps run directly in code (siren in under 1 s); the model only answers "decide" steps | Built and tested |
| 6 | **Follow-up Agent**: WhatsApp → call → email on a schedule, checks if the work order is closed, escalates to the operations head | Built and tested |
| 7 | **Memory**: per worker, plus shared enterprise knowledge (assets, people, SOPs, lessons) | Built |
| 8 | **Routines**: "every weekday 09:00 send a shift briefing" (set up by chat); delivered in the app, WhatsApp or Telegram | Built |
| 9 | **Team**: workers hand work to each other; Team live shows everything they do | Built |
| 10 | **Vision**: a worker takes a camera still and looks at it | Built (the sample camera sends a picture the model can't read; real JPEG cameras work) |
| 11 | **Learning with a person in charge**: after-action review, lesson, proposed workflow change for an admin to accept | Built |
| 12 | **Outside access**: `/v1/chat/completions`, `/mcp`, OpenAPI | Built and tested |
| 13 | **WhatsApp Cloud API and Telegram**: signed webhooks, allow-list, chosen worker per person | Built; needs your Meta/Telegram accounts to go live |
| 14 | **Sign-in**: admin and operator roles | Built |
| 15 | **AWS deploy**: one script, HTTPS, nightly backups | Built; needs a server and a domain |
| 16 | **Fully on-prem**: air-gapped check covering everything | Passed 33/33 |
| 17 | **VariPhi branding**: logo with the AI Frontline Worker tagline on the app, sign-in page, dashboards and Live view | Built |
| 18 | **Live view for clients**: workers and systems on one screen, moving with real events; TV link without sign-in | Built and tested |
| 19 | **Integrations catalog**: Home Assistant MCP, SAP (OData / MCP gateway), Oracle (ORDS / SQLcl), Dynamics 365 ERP, OPC UA, any MCP or OpenAPI; Test button | Built; tested with stand-in MCP and OpenAPI servers |
| 20 | **Any VMS via alert inbox**: paste a sample event, map fields, get a link; alerts start workflows | Built and tested (Milestone-style sample) |
| 21 | **Approvals per action**: Automatic / Ask a person / Never, enterprise-wide and per worker | Built and tested |
| 22 | **Conveyor stop by AI** (stop only, never start), on for conveyor.* | Built and tested |
| 23 | **Human feedback loop**: model check → person review → feedback to training → threshold adapts → more automatic | Built and tested (30 simulated alerts) |
| 24 | **People directory**: numbers, WhatsApp, Telegram, email, preferred channels, and which workers may reach each person | Built and tested |
| 26 | **Workflows by chat**: describe a workflow, the worker drafts, checks (safety, roles, paths) and proposes it; approve in the chat | Built and tested |
| 27 | **Capable agents**: skills, custom nodes, guardrails, rules for every worker; optional Claude web search | Built and tested |
| 28 | **Platform code sandbox** (on-prem, no internet): workflow code and custom nodes, workers' Python and files, Excel/Word/PDF/PowerPoint reports from a description; jobs run unprivileged with limits; the model never runs code | Built and tested |
| 30 | **Stress-tested and hardened**: 1,000-alert storms (unique job ids, all jobs close), sandbox abuse (fork bombs, escapes, disk, zombies), per-person chats, sign-in lockout, message size limit, Indian-script PDFs, site time zone | Built and tested |
| 29 | **Local small models**: tool routing per message, short prompt, low temperature, tool calls written as text are recovered; Qwen3/Llama presets, `pull-model.sh`; nodes needing internet marked and refused when air-gapped | Built and tested |
| 25 | **Sumi agents**: what each Sumi agent knows and answers, set per Sumi worker | Waiting for Sumi details |
| 25 | **Visual workflow builder** | Built |
| 26 | **Unlimited workers, each with custom settings and its own approval rules** | Built |

## Next (after the stall)

1. **Voice:** turn a WhatsApp voice note into text, and spoken replies on the PA. This needs a speech service (cloud, or local Whisper).
2. **PLC/SCADA tags:** connect an OPC UA MCP server from the Integrations catalog (read-only) at a pilot site and tune which tags the workers see.
3. **Trend warnings:** predict that a limit will be crossed before it is (today: threshold, rate and state rules).
4. **Shift handover pack:** a PDF in the morning briefing.
5. **Multi-site:** one server, several sites, each with its own workers and keys.

## Build week checklist (6–11 Dec)

- [ ] Add the Claude key in Settings, then test each worker by chat
- [ ] Put the Live view on the stall TV (Control panel → Copy TV link)
- [ ] Rehearse the stall script: conveyor alert → siren → WhatsApp → nobody acknowledges → follow-up call → escalation → after-action review
- [ ] Decide AWS or laptop for the stall; if AWS, launch m7g.large in Mumbai and point a domain at it
- [ ] Optional: connect a demo WhatsApp number (Meta test number) so visitors can message a worker
- [ ] Back-up plan without internet: switch the model to offline in Settings. Workflows still run.

## Where things are

- Code: github.com/VariPhiGen/ai-frontline-worker
- Run: `README.md` · AWS: `DEPLOY-AWS.md` · No internet: `ONPREM.md`
- How each worker behaves: `prompts/` · Workflows: `workflows/` · Enterprise setup: `config/site.json`
