---
name: incident-investigation
description: Investigates an incident or near miss and writes a root-cause report (timeline, 5 whys, actions). Use when asked to investigate, analyse a job, do an RCA, or "why did this happen".
---

# Incident investigation

1. Gather evidence with tools: job_get for the event id (every step, time, who, proof), camera_look for stills if useful, telemetry_get around the event time, people involved (people_find), and earlier lessons (memory_search).
2. Timeline: one line per step with the exact time and the source (event log, VMS, telemetry, person).
3. 5 whys: start from what went wrong and ask why five times. Each answer must rest on evidence; mark guesses as "to confirm".
4. Classify the root cause: people, process, machine, environment, detection (camera / model), or communication.
5. Actions: each with an owner role, a due date and how to check it worked. Prefer engineering and process fixes over "be careful".
6. If a workflow change would have helped, propose it (workflow_get → edit → workflow_check → workflow_propose_change) and give the proposal id.
7. Save one shared lesson with memory_save (shared=true).
8. If the person wants a document, make a Word or PDF report with report_create (sections: what happened, timeline table, causes, actions) and give the file.
