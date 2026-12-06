"""Builds report files from one JSON description, so any model (even a small local one) can make
a finished Excel, Word, PDF or PowerPoint file without writing code.

spec = {
  "format": "xlsx" | "docx" | "pdf" | "pptx",
  "filename": "weekly-safety-report",            # optional
  "title": "Weekly safety report", "subtitle": "Conveyor 2 · 30 Nov – 6 Dec",
  "company": "Demo Enterprise",                     # optional, shown in the header
  "sections": [
    {"heading": "Summary", "text": "…", "bullets": ["…"],
     "table": {"columns": ["Day", "Jobs"], "rows": [["Mon", 24], …], "totals": true},
     "chart": {"type": "bar" | "line" | "pie", "title": "…", "labels": ["Mon", …],
               "series": [{"name": "Jobs", "values": [24, …]}]}}
  ]
}
Prints one JSON line: {"file": "<name>", "format": "...", "sections": n}.
"""
import json, os, re, sys, datetime

ACCENT = "BE0FCD"
INK = "18181B"
MUTED = "62626B"
PALETTE = ["#BE0FCD", "#E8590C", "#2B8A3E", "#C2255C", "#8B5E34", "#495057"]


def meta(spec, date_fmt="%d %b %Y"):
    """Company · subtitle · date, without repeating a part."""
    parts = []
    for x in [spec.get("company"), spec.get("subtitle"), datetime.date.today().strftime(date_fmt)]:
        if x and not any(str(x).lower() in p.lower() for p in parts):
            parts = [p for p in parts if p.lower() not in str(x).lower()] + [str(x)]
    return " · ".join(parts)


def safe_name(s, ext):
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", str(s or "report")).strip("-")[:60] or "report"
    return f"{base}.{ext}"


def num(v):
    if isinstance(v, (int, float)): return v
    try:
        f = float(str(v).replace(",", ""))
        return int(f) if f.is_integer() else f
    except (TypeError, ValueError):
        return v


def rows_of(t):
    rows = [[num(c) for c in r] for r in (t.get("rows") or [])]
    cols = t.get("columns") or (["" for _ in rows[0]] if rows else [])
    if t.get("totals") and rows:
        tot = ["Total"] + [sum(r[i] for r in rows if isinstance(r[i], (int, float))) if any(isinstance(r[i], (int, float)) for r in rows) else "" for i in range(1, len(cols))]
        rows = rows + [tot]
    return cols, rows


def chart_png(ch, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    labels = [str(x) for x in ch.get("labels") or []]
    series = ch.get("series") or []
    fig, ax = plt.subplots(figsize=(7.2, 3.6), dpi=150)
    kind = ch.get("type", "bar")
    if kind == "pie" and series:
        ax.pie([num(v) for v in series[0].get("values", [])], labels=labels, colors=PALETTE, autopct="%1.0f%%", textprops={"fontsize": 8})
        ax.axis("equal")
    else:
        n = max(len(series), 1)
        w = 0.8 / n
        for i, s in enumerate(series):
            vals = [num(v) if isinstance(num(v), (int, float)) else 0 for v in s.get("values", [])]
            xs = list(range(len(vals)))
            if kind == "line":
                ax.plot(xs, vals, marker="o", color=PALETTE[i % len(PALETTE)], label=s.get("name"), linewidth=2)
            else:
                ax.bar([x - 0.4 + w / 2 + i * w for x in xs], vals, width=w, color=PALETTE[i % len(PALETTE)], label=s.get("name"))
        ax.set_xticks(list(range(len(labels))))
        ax.set_xticklabels(labels, fontsize=8)
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(axis="y", alpha=0.25)
        if len(series) > 1: ax.legend(fontsize=8, frameon=False)
    if ch.get("title"): ax.set_title(ch["title"], fontsize=10, loc="left")
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def build_xlsx(spec, out):
    from openpyxl import Workbook
    from openpyxl.chart import BarChart, LineChart, PieChart, Reference
    from openpyxl.styles import Font, PatternFill, Alignment
    wb = Workbook()
    ws = wb.active
    ws.title = "Report"
    ws["A1"] = spec.get("title", "Report"); ws["A1"].font = Font(size=16, bold=True, color=INK)
    ws["A2"] = meta(spec, "%Y-%m-%d"); ws["A2"].font = Font(color=MUTED)
    r = 4
    for si, sec in enumerate(spec.get("sections") or []):
        target = ws
        if sec.get("table") and len(spec.get("sections")) > 1 and sec.get("sheet", True):
            target = wb.create_sheet((sec.get("heading") or f"Table {si + 1}")[:28].replace("/", "-"))
            rr = 1
        else:
            rr = r
        if sec.get("heading"):
            target.cell(rr, 1, sec["heading"]).font = Font(size=13, bold=True, color=ACCENT); rr += 1
        if sec.get("text"):
            target.cell(rr, 1, sec["text"]).alignment = Alignment(wrap_text=True, vertical="top"); rr += 1
        for b in sec.get("bullets") or []:
            target.cell(rr, 1, "• " + str(b)); rr += 1
        if sec.get("table"):
            cols, rows = rows_of(sec["table"])
            top = rr
            for ci, c in enumerate(cols, 1):
                cell = target.cell(rr, ci, c); cell.font = Font(bold=True, color="FFFFFF"); cell.fill = PatternFill("solid", fgColor=INK)
            rr += 1
            for row in rows:
                for ci, v in enumerate(row, 1): target.cell(rr, ci, v)
                rr += 1
            if sec["table"].get("totals") and rows:
                for ci in range(1, len(cols) + 1): target.cell(rr - 1, ci).font = Font(bold=True)
            for ci, c in enumerate(cols, 1):
                target.column_dimensions[chr(64 + ci) if ci <= 26 else "A"].width = max(12, min(40, len(str(c)) + 6))
            ch = sec.get("chart")
            if ch and len(cols) >= 2:
                kind = ch.get("type", "bar")
                C = {"bar": BarChart, "line": LineChart, "pie": PieChart}.get(kind, BarChart)()
                C.title = ch.get("title") or sec.get("heading")
                last = top + len(rows) - (1 if sec["table"].get("totals") else 0)
                data = Reference(target, min_col=2, max_col=len(cols) if kind != "pie" else 2, min_row=top, max_row=last)
                cats = Reference(target, min_col=1, min_row=top + 1, max_row=last)
                C.add_data(data, titles_from_data=True); C.set_categories(cats)
                C.height, C.width = 8, 16
                target.add_chart(C, f"{chr(64 + len(cols) + 2)}{top}")
            rr += 1
        elif sec.get("chart"):
            ch = sec["chart"]
            labels = ch.get("labels") or []
            series = ch.get("series") or []
            top = rr
            target.cell(rr, 1, "")
            for j, s in enumerate(series, 2): target.cell(rr, j, s.get("name") or f"Series {j - 1}").font = Font(bold=True)
            for i, lab in enumerate(labels, 1):
                target.cell(rr + i, 1, lab)
                for j, s in enumerate(series, 2):
                    vals = s.get("values") or []
                    target.cell(rr + i, j, num(vals[i - 1]) if i - 1 < len(vals) else None)
            rr += len(labels) + 2
            C = {"bar": BarChart, "line": LineChart, "pie": PieChart}.get(ch.get("type", "bar"), BarChart)()
            C.title = ch.get("title")
            C.add_data(Reference(target, min_col=2, max_col=1 + len(series), min_row=top, max_row=top + len(labels)), titles_from_data=True)
            C.set_categories(Reference(target, min_col=1, min_row=top + 1, max_row=top + len(labels)))
            C.height, C.width = 8, 16
            target.add_chart(C, f"{chr(64 + len(series) + 3)}{top}")
        if target is ws: r = rr + 1
    ws.column_dimensions["A"].width = 60
    wb.save(out)


def build_docx(spec, out):
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches
    doc = Document()
    st = doc.styles["Normal"]; st.font.name = "Calibri"; st.font.size = Pt(11)
    if spec.get("company"):
        doc.sections[0].header.paragraphs[0].text = spec["company"]
    h = doc.add_heading(spec.get("title", "Report"), 0)
    for run in h.runs: run.font.color.rgb = RGBColor.from_string(INK)
    sub = meta({**spec, "company": None})
    p = doc.add_paragraph(sub); p.runs[0].font.color.rgb = RGBColor.from_string(MUTED)
    for i, sec in enumerate(spec.get("sections") or []):
        if sec.get("heading"):
            hh = doc.add_heading(sec["heading"], 1)
            for run in hh.runs: run.font.color.rgb = RGBColor.from_string(ACCENT)
        if sec.get("text"):
            for para in str(sec["text"]).split("\n\n"): doc.add_paragraph(para)
        for b in sec.get("bullets") or []: doc.add_paragraph(str(b), style="List Bullet")
        if sec.get("table"):
            cols, rows = rows_of(sec["table"])
            t = doc.add_table(rows=1, cols=len(cols)); t.style = "Light Grid Accent 1"
            for ci, c in enumerate(cols): t.rows[0].cells[ci].text = str(c)
            for row in rows:
                cells = t.add_row().cells
                for ci, v in enumerate(row[:len(cols)]): cells[ci].text = "" if v is None else str(v)
            doc.add_paragraph()
        if sec.get("chart"):
            png = chart_png(sec["chart"], f"_chart_{i}.png")
            doc.add_picture(png, width=Inches(6.2)); os.remove(png)
    doc.save(out)


def build_pdf(spec, out):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image, ListFlowable, ListItem
    ss = getSampleStyleSheet()
    title = ParagraphStyle("t", parent=ss["Title"], alignment=0, textColor=colors.HexColor("#" + INK), fontSize=20)
    h1 = ParagraphStyle("h", parent=ss["Heading2"], textColor=colors.HexColor("#" + ACCENT))
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=10.5, leading=14)
    muted = ParagraphStyle("m", parent=body, textColor=colors.HexColor("#" + MUTED))
    esc = lambda s: str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    story = [Paragraph(esc(spec.get("title", "Report")), title),
             Paragraph(esc(meta(spec)), muted), Spacer(1, 12)]
    tmp = []
    for i, sec in enumerate(spec.get("sections") or []):
        if sec.get("heading"): story.append(Paragraph(esc(sec["heading"]), h1))
        if sec.get("text"):
            for para in str(sec["text"]).split("\n\n"): story.append(Paragraph(esc(para), body))
        if sec.get("bullets"):
            story.append(ListFlowable([ListItem(Paragraph(esc(b), body)) for b in sec["bullets"]], bulletType="bullet", start="•"))
        if sec.get("table"):
            cols, rows = rows_of(sec["table"])
            data = [cols] + [["" if v is None else v for v in r] for r in rows]
            t = Table(data, repeatRows=1, hAlign="LEFT")
            style = [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + INK)), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                     ("FONTSIZE", (0, 0), (-1, -1), 9), ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#D1D1D6")),
                     ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F7F7F8")]), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]
            if sec["table"].get("totals"): style.append(("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"))
            t.setStyle(TableStyle(style))
            story += [Spacer(1, 6), t]
        if sec.get("chart"):
            png = chart_png(sec["chart"], f"_chart_{i}.png"); tmp.append(png)
            story += [Spacer(1, 6), Image(png, width=16 * cm, height=8 * cm)]
        story.append(Spacer(1, 10))
    SimpleDocTemplate(out, pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm, topMargin=1.8 * cm, bottomMargin=1.8 * cm, title=spec.get("title", "Report")).build(story)
    for p in tmp: os.remove(p)


def build_pptx(spec, out):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.dml.color import RGBColor
    prs = Presentation(); prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    s = prs.slides.add_slide(prs.slide_layouts[0])
    s.shapes.title.text = spec.get("title", "Report")
    s.placeholders[1].text = meta(spec)
    for i, sec in enumerate(spec.get("sections") or []):
        sl = prs.slides.add_slide(prs.slide_layouts[5])
        sl.shapes.title.text = sec.get("heading") or ""
        for p in sl.shapes.title.text_frame.paragraphs:
            for r in p.runs: r.font.color.rgb = RGBColor.from_string(ACCENT); r.font.size = Pt(30)
        left, top, width = Inches(0.6), Inches(1.5), Inches(12.1)
        has_visual = sec.get("chart") or sec.get("table")
        if sec.get("text") or sec.get("bullets"):
            box = sl.shapes.add_textbox(left, top, Inches(5.6) if has_visual else width, Inches(5.4)).text_frame
            box.word_wrap = True
            first = True
            for line in ([sec["text"]] if sec.get("text") else []) + ["• " + str(b) for b in sec.get("bullets") or []]:
                p = box.paragraphs[0] if first else box.add_paragraph(); first = False
                p.text = str(line); p.font.size = Pt(18)
            left, width = Inches(6.5), Inches(6.2)
        if sec.get("chart"):
            png = chart_png(sec["chart"], f"_chart_{i}.png")
            sl.shapes.add_picture(png, left, top, width=width); os.remove(png)
        elif sec.get("table"):
            cols, rows = rows_of(sec["table"])
            rows = rows[:14]
            t = sl.shapes.add_table(len(rows) + 1, len(cols), left, top, width, Inches(0.4) * (len(rows) + 1)).table
            for ci, c in enumerate(cols): t.cell(0, ci).text = str(c)
            for ri, row in enumerate(rows, 1):
                for ci, v in enumerate(row[:len(cols)]):
                    t.cell(ri, ci).text = "" if v is None else str(v)
                    t.cell(ri, ci).text_frame.paragraphs[0].font.size = Pt(12)
    prs.save(out)


BUILD = {"xlsx": build_xlsx, "docx": build_docx, "pdf": build_pdf, "pptx": build_pptx}

if __name__ == "__main__":
    spec = json.load(open(sys.argv[1], encoding="utf-8"))
    fmt = str(spec.get("format", "pdf")).lower().replace("excel", "xlsx").replace("word", "docx").replace("powerpoint", "pptx")
    if fmt not in BUILD: raise SystemExit(f"format must be one of {', '.join(BUILD)}")
    name = safe_name(spec.get("filename") or spec.get("title"), fmt)
    BUILD[fmt](spec, name)
    print(json.dumps({"file": name, "format": fmt, "sections": len(spec.get("sections") or [])}))
