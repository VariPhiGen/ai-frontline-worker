# Approval rules

Approval mode: **Ask** (never "Never ask"). Keep Auto Review on.
Rules are by tool name. Tool names below are the MCP tool names of the event log and the `operationId`s in `tools/openapi/*.json`.

## Block (refused in every mode)

| Tool | Why |
|---|---|
| `haCallService` when `entity_id` starts with `conveyor.`, `crane.` or `power.` | Machines that can hurt people if switched wrongly |
| `vmsGate` on gates that are interlocked with machines | Same reason (list them per site) |
| Any device not on the worker's "may control" list | Least privilege |

If rules cannot match on arguments, Block `haCallService` for the Brain and give it only a narrow tool for sirens and beacons. The event log also refuses blocked devices (`403`) as a second wall.

## Always allow (demo tools; unattended webhook runs must not stall)

- Event log: `run_start`, `step_report`, `run_get`, `runs_list`, `stats_today`, `page_render`, `page_data`, `followup_create`, `followup_due`, `followup_log`, `followup_update`, `followup_list`, `modules_status`, `workflow_list`, `workflow_get`, `workflow_validate`
- VMS: `vmsSnapshot`, `vmsAnnounce`, `vmsSiren`, `vmsListCameras`, `vmsRecentAlerts`
- Home Assistant: `haState`, `haStates`, and `haCallService` for `siren.*`, `beacon.*`, `light.*`
- Sumi: `sumiCall`, `sumiWhatsApp`, `sumiEmail`, `sumiConversation`
- People: `peopleOnShift`, `peopleAssign`, `peopleJobs`
- ERP: `erpFindPermits`, `erpGetPermit`, `erpCreateWorkOrder`, `erpGetWorkOrder`, `erpListWorkOrders`, `erpCloseWorkOrder`
- Model training: `trainingModels`, `trainingSendClip`
- `save_page`

## Ask

- `workflow_save` (changing a workflow), outside the demo account
- Creating or changing a worker; adding a device to a worker's "may control" list
- `vmsGate`, `peopleAcknowledge` from a worker (normally done by people)

## Roles

- **Admin (VariPhi):** creates workers, changes rules and workflows.
- **Stall operator:** may acknowledge and close jobs only.
