---
name: shift-handover
description: Writes the shift handover for the next shift in charge. Use when someone asks for a handover, a shift summary, "what happened this shift", or at the end of a shift routine.
---

# Shift handover

1. Collect facts with tools, never from memory:
   - enterprise_status and jobs_list for this shift's window (default: last 8 hours);
   - followup_list for anyone still being chased;
   - telemetry_get for any asset with an open job or a recent alarm;
   - memory_search for notes saved this shift.
2. Write it in this order, short lines, no filler:
   - **Safety first:** open jobs with people at risk, blocked actions a person must still do.
   - **Open work:** job id, zone, owner, what is left, due time.
   - **Being chased:** person, reason, tries so far.
   - **Machines:** anything abnormal (state, temperature, speed) with the reading and time.
   - **Watch next shift:** one or two concrete things.
3. Numbers: jobs opened, closed, closed with proof, median alert-to-warning time.
4. Offer to send it to the incoming shift in charge (people_contact) or post it on WhatsApp/Telegram. Send only when asked.
