---
name: data-report
description: Analyses operational data (jobs, alerts, telemetry, follow-ups) and produces a report with numbers, charts and an Excel or PDF file. Use for weekly/monthly reports, trends, comparisons, or "analyse", "chart", "how many", "report".
---

# Data report

1. Get the data with tools (jobs_list, telemetry_get, followup_list, enterprise_status). Never invent numbers; if data is missing, say so.
2. Calculate in code, not in your head: run_code for small sums, or the Python sandbox (pandas) for tables and charts.
3. Report shape:
   - headline: the one number that matters and how it moved;
   - 3–5 findings, each with the figure and the period;
   - what to do next.
4. Charts: one idea per chart, labelled axes and units, title says the finding.
5. Files: when asked, or when the table has more than 10 rows, make an Excel file (formulas for totals and percentages, one chart) and save it to $OUTPUT_DIR; for management, a 1–2 page PDF.
6. Mark any made-up or sample numbers clearly.
