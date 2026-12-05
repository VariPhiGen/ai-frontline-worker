# Routines

| Routine | Bot | Trigger | What it does |
|---|---|---|---|
| VMS alert | Brain | Webhook (signed). URL + key → our `.env` `BRAIN_WEBHOOK_URL`, `BRAIN_WEBHOOK_SECRET`, and the VMS alert webhook | Runs the matching workflow for the alert (see `workers/brain.md`) |
| Telemetry condition | Brain | Same webhook; payload `type: telemetry` | Starts the workflow on `phase: open`; notes `clear` |
| Follow-ups due | Follow-up Agent | Schedule, every 5 minutes | `followup_due` → contact, check ERP, escalate after max tries |
| Sumi results | Follow-up Agent | Webhook. URL + key → `.env` `FOLLOWUP_WEBHOOK_URL`, `FOLLOWUP_WEBHOOK_SECRET` | The event log logs each call/WhatsApp result, then forwards it here |
| Refresh History + Modules | Brain | Schedule, every 5 minutes | `page_render` history and modules → `save_page` |
| Refresh Insights + Follow-ups | Brain | Schedule, every 15 minutes | `page_render` insights and followups → `save_page` |
| Shift summary (optional) | Follow-up Agent | Schedule, 18:00 | Email the plant head open follow-ups and today's numbers |

Notes
- Webhook field conditions (e.g. `severity` is `high`) drop low-value deliveries before any model runs.
- Rakazo's fastest "watch" routine is every 5 minutes, too slow for safety: telemetry rules run in our event log, which only posts on open and clear.
- A routine pauses itself after five consecutive failures that need a person: check the Modules page and the routine's runs.
