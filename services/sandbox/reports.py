"""Builds report files from one JSON description, so any model (even a small local one) can make
a finished Excel, Word, PDF or PowerPoint file without writing code.

spec = {
  "format": "xlsx" | "docx" | "pdf" | "pptx",
  "filename": "weekly-safety-report",            # optional
  "title": "Weekly safety report", "subtitle": "Conveyor 2 · 30 Nov – 6 Dec",
  "company": "Your company",                        # optional, shown in the header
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

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None

ACCENT = "BE0FCD"
INK = "18181B"
MUTED = "62626B"
PALETTE = ["#BE0FCD", "#E8590C", "#2B8A3E", "#C2255C", "#8B5E34", "#495057"]


def today(spec):
    """The site's date (Asia/Kolkata by default), not the server's UTC date."""
    tz = spec.get("tz") or os.environ.get("TZ") or "Asia/Kolkata"
    try: return datetime.datetime.now(ZoneInfo(tz)).date()
    except Exception: return datetime.date.today()


CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
LIMIT = 20000


def clean(v, limit=LIMIT):
    """Text a report can hold: no control characters, not endless."""
    if v is None: return ""
    t = CONTROL.sub("", str(v))
    return t if len(t) <= limit else t[:limit] + " …"


def normalize(spec):
    """Accepts what models actually send: sections as text, rows of uneven length, numbers as text."""
    if not isinstance(spec, dict): spec = {"title": clean(spec, 200)}
    out = {k: clean(spec.get(k), 300) for k in ("title", "subtitle", "company", "filename") if spec.get(k) is not None}
    out["title"] = out.get("title") or "Report"
    out["format"] = str(spec.get("format") or "pdf").lower().strip(". ")
    out["tz"] = spec.get("tz")
    secs = spec.get("sections")
    if isinstance(secs, dict): secs = [secs]
    if not isinstance(secs, list): secs = [{"text": secs}] if secs else []
    norm = []
    for sec in secs[:200]:
        if not isinstance(sec, dict): sec = {"text": sec}
        n = {}
        if sec.get("heading"): n["heading"] = clean(sec["heading"], 200)
        if sec.get("text"): n["text"] = clean(sec["text"])
        b = sec.get("bullets")
        if b:
            n["bullets"] = [clean(x, 2000) for x in (b if isinstance(b, list) else [b]) if x not in (None, "")][:200]
        t = sec.get("table")
        if isinstance(t, dict) and (t.get("rows") or t.get("columns")):
            rows = [r if isinstance(r, list) else [r] for r in (t.get("rows") or []) if r is not None]
            cols = t.get("columns") if isinstance(t.get("columns"), list) else []
            width = max([len(cols)] + [len(r) for r in rows]) if (cols or rows) else 0
            cols = [clean(c, 200) for c in cols] + [""] * (width - len(cols))
            rows = [[c if isinstance(c, (int, float)) else clean(c, 2000) for c in r][:width] + [""] * (width - len(r)) for r in rows]
            n["table"] = {"columns": cols, "rows": rows, "totals": bool(t.get("totals"))}
        c = sec.get("chart")
        if isinstance(c, dict) and c.get("series"):
            series = [x for x in (c["series"] if isinstance(c["series"], list) else [c["series"]]) if isinstance(x, dict)]
            labels = [clean(x, 100) for x in (c.get("labels") or [])]
            n_points = max([len(labels)] + [len(x.get("values") or []) for x in series]) if series else 0
            labels = labels + [""] * (n_points - len(labels))
            n["chart"] = {"type": c.get("type") if c.get("type") in ("bar", "line", "pie") else "bar", "title": clean(c.get("title"), 200),
                          "labels": labels[:200],
                          "series": [{"name": clean(x.get("name"), 100) or f"Series {i + 1}",
                                      "values": ([v if isinstance(num(v), (int, float)) else 0 for v in (x.get("values") or [])] + [0] * n_points)[:min(n_points, 200)]}
                                     for i, x in enumerate(series[:8])]}
        if n: norm.append(n)
    out["sections"] = norm
    return out


def meta(spec, date_fmt="%d %b %Y"):
    """Company · subtitle · date, without repeating a part."""
    parts = []
    for x in [spec.get("company"), spec.get("subtitle"), today(spec).strftime(date_fmt)]:
        if x and not any(str(x).lower() in p.lower() for p in parts):
            parts = [p for p in parts if p.lower() not in str(x).lower()] + [str(x)]
    return " · ".join(parts)


def safe_name(s, ext, day=None):
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", str(s or "")).strip("-")[:60]
    if len(base) < 3:  # e.g. a title in Hindi: keep a readable, dated name
        base = f"report-{(day or datetime.date.today()).isoformat()}"
    return f"{base}.{ext}"


def num(v):
    if isinstance(v, (int, float)): return v
    try:
        f = float(str(v).replace(",", ""))
        return int(f) if f.is_integer() else f
    except (TypeError, ValueError):
        return v


def rows_of(t, cap=None):
    """Columns and rows (numbers as numbers, Total row added). cap: most rows to show, with a note row."""
    rows = [[num(c) for c in r] for r in (t.get("rows") or [])]
    cols = list(t.get("columns") or [])
    if t.get("totals") and rows:
        tot = ["Total"] + [sum(r[i] for r in rows if isinstance(r[i], (int, float))) if any(isinstance(r[i], (int, float)) for r in rows) else "" for i in range(1, len(cols))]
    else:
        tot = None
    if cap and len(rows) > cap:
        more = len(rows) - cap
        rows = rows[:cap] + [[f"… {more} more rows (see the Excel version)"] + [""] * (len(cols) - 1)]
    if tot: rows = rows + [tot]
    return cols, rows


def sheet_title(name, used):
    """Excel sheet names: no : / \\ ? * [ ], at most 31 characters, no duplicates."""
    base = re.sub(r"[:/\\?*\[\]]", "-", name).strip("' ")[:28] or "Sheet"
    t, i = base, 2
    while t.lower() in used:
        t = f"{base[:26]} {i}"; i += 1
    used.add(t.lower())
    return t


def chart_png(ch, path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.family"] = ["Noto Sans", "Noto Sans Devanagari", "Noto Sans Tamil", "Noto Sans Bengali", "Noto Sans Gujarati",
                                   "Noto Sans Telugu", "Noto Sans Kannada", "Noto Sans Malayalam", "Noto Sans Gurmukhi", "DejaVu Sans"]
    import logging; logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)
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
    used = {"report"}
    for si, sec in enumerate(spec.get("sections") or []):
        target = ws
        if sec.get("table") and len(spec.get("sections")) > 1 and sec.get("sheet", True):
            target = wb.create_sheet(sheet_title(sec.get("heading") or f"Table {si + 1}", used))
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
            cols, rows = rows_of(sec["table"], cap=2000)
            t = doc.add_table(rows=1, cols=max(len(cols), 1)); t.style = "Light Grid Accent 1"
            for ci, c in enumerate(cols): t.rows[0].cells[ci].text = str(c)
            for row in rows:
                cells = t.add_row().cells
                for ci, v in enumerate(row[:len(cols)]): cells[ci].text = "" if v is None else str(v)
            doc.add_paragraph()
        if sec.get("chart"):
            png = chart_png(sec["chart"], f"_chart_{i}.png")
            doc.add_picture(png, width=Inches(6.2)); os.remove(png)
    doc.save(out)


# Fonts for PDFs: Latin plus the Indian scripts, each run of text in the font that has its letters,
# shaped with HarfBuzz so vowel signs and conjuncts join correctly.
FONT_DIRS = ["/usr/share/fonts/truetype/noto", "/usr/share/fonts/opentype/noto", "/usr/share/fonts/noto"]
SCRIPTS = [  # (name, unicode range, regular file, bold file)
    ("Deva", (0x0900, 0x097F), "NotoSansDevanagari-Regular.ttf", "NotoSansDevanagari-Bold.ttf"),
    ("Beng", (0x0980, 0x09FF), "NotoSansBengali-Regular.ttf", "NotoSansBengali-Bold.ttf"),
    ("Guru", (0x0A00, 0x0A7F), "NotoSansGurmukhi-Regular.ttf", "NotoSansGurmukhi-Bold.ttf"),
    ("Gujr", (0x0A80, 0x0AFF), "NotoSansGujarati-Regular.ttf", "NotoSansGujarati-Bold.ttf"),
    ("Orya", (0x0B00, 0x0B7F), "NotoSansOriya-Regular.ttf", "NotoSansOriya-Bold.ttf"),
    ("Taml", (0x0B80, 0x0BFF), "NotoSansTamil-Regular.ttf", "NotoSansTamil-Bold.ttf"),
    ("Telu", (0x0C00, 0x0C7F), "NotoSansTelugu-Regular.ttf", "NotoSansTelugu-Bold.ttf"),
    ("Knda", (0x0C80, 0x0CFF), "NotoSansKannada-Regular.ttf", "NotoSansKannada-Bold.ttf"),
    ("Mlym", (0x0D00, 0x0D7F), "NotoSansMalayalam-Regular.ttf", "NotoSansMalayalam-Bold.ttf"),
]


def pdf_fonts():
    """Registers the fonts that exist. Returns (latin, latin_bold, {script: (font, bold)}, shaping)."""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    def find(name):
        for d in FONT_DIRS:
            p = os.path.join(d, name)
            if os.path.isfile(p): return p
        return None

    def reg(alias, path):
        try: pdfmetrics.registerFont(TTFont(alias, path)); return alias
        except Exception: return None

    latin = reg("Noto", find("NotoSans-Regular.ttf")) if find("NotoSans-Regular.ttf") else None
    latin_b = reg("Noto-Bold", find("NotoSans-Bold.ttf")) if find("NotoSans-Bold.ttf") else None
    scripts = {}
    for name, rng, reg_file, bold_file in SCRIPTS:
        r = find(reg_file)
        if r:
            b = find(bold_file)
            scripts[name] = (reg(f"Noto{name}", r), reg(f"Noto{name}-Bold", b) if b else None)
    try:
        import uharfbuzz  # noqa: F401
        shaping = True
    except ImportError:
        shaping = False
    return latin or "Helvetica", latin_b or "Helvetica-Bold", scripts, shaping


def pdf_markup(text, latin, scripts, bold=False):
    """Escapes text and wraps each run of an Indian script in the font that has its letters."""
    esc = lambda x: x.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = str(text)
    if not scripts or not any(ord(ch) >= 0x0900 for ch in text):
        return esc(text)
    out, cur, buf = [], None, []

    def script_of(ch):
        o = ord(ch)
        for name, (lo, hi), *_ in SCRIPTS:
            if lo <= o <= hi and name in scripts: return name
        if o in (0x200C, 0x200D, 0x0964, 0x0965): return "keep"
        return None

    def flush():
        if not buf: return
        chunk = esc("".join(buf))
        if cur:
            f = scripts[cur][1] if bold and scripts[cur][1] else scripts[cur][0]
            out.append(f'<font name="{f}">{chunk}</font>')
        else:
            out.append(chunk)
    for ch in text:
        sc = script_of(ch)
        # Spaces, digits and common punctuation stay in the current script's run (its font has them):
        # switching fonts for one colon makes the shaper pick a glyph from the wrong font.
        if sc == "keep" or (sc is None and cur and (ch.isspace() or ch.isdigit() or ch in ",.-:;!?()%/'\"")):
            buf.append(ch); continue
        if sc != cur:
            flush(); buf, cur = [], sc
        buf.append(ch)
    flush()
    return "".join(out)


def build_pdf(spec, out):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image, ListFlowable, ListItem
    latin, latin_b, scripts, shaping = pdf_fonts()
    ss = getSampleStyleSheet()
    kw = {"shaping": 1} if shaping else {}
    title = ParagraphStyle("t", parent=ss["Title"], alignment=0, textColor=colors.HexColor("#" + INK), fontSize=20, fontName=latin_b, leading=26, **kw)
    h1 = ParagraphStyle("h", parent=ss["Heading2"], textColor=colors.HexColor("#" + ACCENT), fontName=latin_b, **kw)
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=10.5, leading=15, fontName=latin, **kw)
    muted = ParagraphStyle("m", parent=body, textColor=colors.HexColor("#" + MUTED))
    cell = ParagraphStyle("c", parent=body, fontSize=9, leading=11.5)
    head = ParagraphStyle("hc", parent=cell, textColor=colors.white, fontName=latin_b)
    total = ParagraphStyle("tc", parent=cell, fontName=latin_b)
    P = lambda t, st, bold=False: Paragraph(pdf_markup(t, latin, scripts, bold), st)
    story = [P(spec.get("title", "Report"), title, True), P(meta(spec), muted), Spacer(1, 12)]
    tmp = []
    for i, sec in enumerate(spec.get("sections") or []):
        if sec.get("heading"): story.append(P(sec["heading"], h1, True))
        if sec.get("text"):
            for para in str(sec["text"]).split("\n\n"):
                # Very long text is split into paragraphs of reasonable size so the layout stays fast.
                for k in range(0, len(para), 3000): story.append(P(para[k:k + 3000], body))
        if sec.get("bullets"):
            story.append(ListFlowable([ListItem(P(b, body)) for b in sec["bullets"]], bulletType="bullet", start="•"))
        if sec.get("table"):
            cols, rows = rows_of(sec["table"], cap=2000)
            has_total = bool(sec["table"].get("totals")) and rows
            data = [[P(c, head, True) for c in cols]] + [[P("" if v is None else v, total if (has_total and ri == len(rows) - 1) else cell)
                                                         for v in r] for ri, r in enumerate(rows)]
            t = Table(data, repeatRows=1, hAlign="LEFT")
            t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + INK)),
                                   ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#D1D1D6")),
                                   ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F7F7F8")]), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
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
            cols, rows = rows_of(sec["table"], cap=13)
            cols = cols or [""]
            t = sl.shapes.add_table(len(rows) + 1, len(cols), left, top, width, Inches(0.4) * (len(rows) + 1)).table
            for ci, c in enumerate(cols): t.cell(0, ci).text = str(c)
            for ri, row in enumerate(rows, 1):
                for ci, v in enumerate(row[:len(cols)]):
                    t.cell(ri, ci).text = "" if v is None else str(v)
                    t.cell(ri, ci).text_frame.paragraphs[0].font.size = Pt(12)
    prs.save(out)


BUILD = {"xlsx": build_xlsx, "docx": build_docx, "pdf": build_pdf, "pptx": build_pptx}

if __name__ == "__main__":
    spec = normalize(json.load(open(sys.argv[1], encoding="utf-8")))
    fmt = str(spec.get("format", "pdf")).lower().replace("excel", "xlsx").replace("word", "docx").replace("powerpoint", "pptx")
    if fmt not in BUILD: raise SystemExit(f"format must be one of {', '.join(BUILD)}")
    name = safe_name(spec.get("filename") or spec.get("title"), fmt, today(spec))
    BUILD[fmt](spec, name)
    print(json.dumps({"file": name, "format": fmt, "sections": len(spec.get("sections") or [])}))
