// Knowledge: the site's SOPs, manuals and rules, split into passages and searched with Postgres
// full-text search. No AI and no embeddings: a worker calls knowledge_search only when it needs a
// procedure, and gets back a few short passages with their document names to quote.
import { runCode, sessionOf } from "./sandbox.mjs";
import { env } from "./config.mjs";

const MAX_CHUNK = 1200;

/** Splits a document into passages: by headings first, then by paragraphs up to ~1,200 characters. */
export function chunk(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const sections = [];
  let cur = { heading: null, body: [] };
  const isHeading = (l) => /^#{1,6}\s+\S/.test(l) || (/^(\d+(\.\d+)*[.)]?\s+)?[A-Z][A-Z0-9 /&()-]{3,60}$/.test(l.trim()) && l.trim().split(" ").length <= 8);
  for (const l of lines) {
    if (isHeading(l)) { if (cur.body.join("").trim()) sections.push(cur); cur = { heading: l.replace(/^#+\s*/, "").trim(), body: [] }; }
    else cur.body.push(l);
  }
  if (cur.body.join("").trim() || cur.heading) sections.push(cur);
  const out = [];
  for (const s of sections) {
    const paras = s.body.join("\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    let buf = "";
    for (const p of paras) {
      if (buf && buf.length + p.length > MAX_CHUNK) { out.push({ heading: s.heading, text: buf }); buf = ""; }
      if (p.length > MAX_CHUNK) { for (let i = 0; i < p.length; i += MAX_CHUNK) out.push({ heading: s.heading, text: p.slice(i, i + MAX_CHUNK) }); continue; }
      buf = buf ? `${buf}\n\n${p}` : p;
    }
    if (buf) out.push({ heading: s.heading, text: buf });
  }
  return out;
}

/** Search words: letters and digits of any script, short stop words dropped. */
export function terms(q) {
  const stop = new Set(["the", "a", "an", "of", "to", "and", "or", "for", "in", "on", "is", "what", "how", "do", "i", "we", "with", "ka", "ki", "ke", "hai", "kya", "kaise"]);
  return [...new Set(String(q ?? "").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])].filter((w) => w.length > 1 && !stop.has(w)).slice(0, 12);
}

export class Knowledge {
  constructor(ctx) { this.ctx = ctx; }
  get db() { return this.ctx.db; }

  async list() {
    return (await this.db.query(`SELECT d.*, (SELECT count(*)::int FROM kb_chunks c WHERE c.doc_id=d.id) passages FROM kb_docs d ORDER BY created_at DESC`)).rows;
  }

  async add({ title, text, source, tags = [], by }) {
    title = String(title ?? "").trim().slice(0, 200);
    text = String(text ?? "");
    if (!title) throw Object.assign(new Error("give the document a title"), { status: 422 });
    if (text.trim().length < 20) throw Object.assign(new Error("the document has no readable text"), { status: 422 });
    const parts = chunk(text);
    const c = await this.db.connect();
    try {
      await c.query("BEGIN");
      // Same title again replaces the old version.
      await c.query(`DELETE FROM kb_docs WHERE lower(title)=lower($1)`, [title]);
      const d = (await c.query(`INSERT INTO kb_docs (title, source, tags, chars, added_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [title, source ?? null, tags, text.length, by ?? null])).rows[0];
      let n = 0;
      for (const p of parts) await c.query(`INSERT INTO kb_chunks (doc_id, n, heading, text) VALUES ($1,$2,$3,$4)`, [d.id, n++, p.heading, p.text]);
      await c.query("COMMIT");
      return { ...d, passages: parts.length };
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }

  async remove(id) { await this.db.query(`DELETE FROM kb_docs WHERE id=$1`, [id]); return { deleted: Number(id) }; }

  /** A PDF, Word or text file → text (PDF and Word are read in the platform sandbox). */
  async extract(name, buf) {
    const ext = String(name).split(".").pop().toLowerCase();
    if (["txt", "md", "csv"].includes(ext)) return buf.toString("utf8");
    if (!["pdf", "docx"].includes(ext)) throw Object.assign(new Error("use a PDF, Word (.docx), text or Markdown file"), { status: 422 });
    const session = sessionOf(`kb-${Date.now().toString(36)}`);
    const fname = `doc.${ext}`;
    const res = await fetch(`${env.sandboxUrl}/files/${session}/${fname}`, { method: "PUT", body: buf,
      headers: env.sandboxToken ? { authorization: `Bearer ${env.sandboxToken}` } : {}, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`could not hand the file to the sandbox (${res.status})`);
    const code = ext === "pdf"
      ? `from pypdf import PdfReader\nr = PdfReader("${fname}")\nresult = "\\n\\n".join((p.extract_text() or "") for p in r.pages)`
      : `import docx\nd = docx.Document("${fname}")\nout = []\nfor p in d.paragraphs:\n    t = p.text.strip()\n    if not t: out.append("")\n    elif p.style.name.lower().startswith("heading"): out.append("## " + t)\n    else: out.append(t)\nfor tb in d.tables:\n    for row in tb.rows: out.append(" | ".join(c.text.strip() for c in row.cells))\nresult = "\\n".join(out)`;
    const r = await runCode(code, {}, { session, timeoutS: 60 });
    if (!r.ok) throw Object.assign(new Error(`could not read the file: ${r.error ?? "unknown error"}`), { status: 422 });
    return String(r.value ?? "");
  }

  async search(q, { limit } = {}) {
    const cfg = (await this.ctx.settings.get()).knowledge ?? {};
    if (cfg.enabled === false) return { results: [], note: "Knowledge search is switched off (Settings → Knowledge)." };
    const ws = terms(q);
    if (!ws.length) return { results: [], note: "Say what to look for." };
    const n = Math.min(Number(limit ?? cfg.max_results ?? 4) || 4, 8);
    // Any of the words, ranked by how many and how close together they are.
    const tsq = ws.map((w) => `${w.replace(/[^\p{L}\p{M}\p{N}]/gu, "")}:*`).join(" | ");
    const r = await this.db.query(
      `SELECT d.title, c.heading, c.text, ts_rank_cd(c.tsv, to_tsquery('simple', $1)) score
       FROM kb_chunks c JOIN kb_docs d ON d.id=c.doc_id
       WHERE c.tsv @@ to_tsquery('simple', $1) ORDER BY score DESC, c.n LIMIT $2`, [tsq, n]);
    if (!r.rowCount) return { results: [], note: (await this.list()).length ? `Nothing in the site's documents matches "${q}".` : "No documents are loaded yet (Settings → Knowledge)." };
    return { results: r.rows.map((x) => ({ document: x.title, section: x.heading, text: x.text.length > 900 ? `${x.text.slice(0, 900)}…` : x.text, score: Math.round(x.score * 1000) / 1000 })) };
  }
}
