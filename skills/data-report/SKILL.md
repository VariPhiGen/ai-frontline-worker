---
name: data-report
description: Analyses operational data (jobs, alerts, telemetry, follow-ups) and produces a report with numbers, charts and an Excel, Word, PDF or PowerPoint file. Use for daily/weekly/monthly reports, trends, comparisons, or "analyse", "chart", "how many", "report".
---

# Data report

1. Get the data with tools (jobs_list, job_get, telemetry_get, followup_list, enterprise_status). Never invent numbers; if data is missing, say so.
2. Calculate with python_run (pandas for tables), never in your head. Print the figures you will use.
3. Report shape:
   - headline: the one number that matters and how it moved;
   - 3–5 findings, each with the figure and the period;
   - what to do next.
4. Make the file with report_create:
   - format: xlsx for tables people will sort or reuse, pdf or docx for management, pptx for a meeting;
   - title and subtitle (period and area);
   - one section per finding: heading, short text, and a table {columns, rows, totals} or a chart {type: bar|line|pie, labels, series}.
   - One idea per chart; the chart title says the finding.
5. For a layout report_create cannot do (several charts on one page, a custom template), write the file with python_run (openpyxl, python-docx, python-pptx, reportlab, matplotlib) in the current folder; it is offered for download.
6. Tell the person the file name and the headline in two or three sentences. Mark any sample numbers clearly.
