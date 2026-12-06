// The agent loop: a worker reads the conversation, calls tools, and answers.
import { makeProvider, validBlock } from "./llm.mjs";
import { el } from "./clients.mjs";
import { checkTool } from "./guard.mjs";
import { shapeResult, searchMemory } from "./tools.mjs";
import { activity, nextId } from "./db.mjs";
import { systemOf } from "./live.mjs";

const workerCache = new Map();

export class Agent {
  constructor(ctx) { this.ctx = ctx; }

  async worker(id) {
    const hit = workerCache.get(id);
    if (hit && Date.now() - hit.at < 5000) return hit.w;
    let w;
    try { w = await el(`/api/workers/${encodeURIComponent(id)}`); }
    catch (err) {
      if (err.status === 404) throw Object.assign(new Error(`No worker called ${id}`), { status: 404 });
      w = (this.ctx.site.workers ?? []).find((x) => x.id === id);
      if (!w) throw err;
    }
    workerCache.set(id, { w, at: Date.now() });
    return w;
  }
  forget(id) { workerCache.delete(id); }

  async instructions(worker) {
    try {
      const t = await el(`/api/workers/${encodeURIComponent(worker.id)}/instructions`);
      return typeof t === "string" ? t : JSON.stringify(t);
    } catch { return worker.about ?? ""; }
  }

  async ensureThread({ threadId, workerId, channel = "app", externalId = null, author = null, title = null }) {
    const db = this.ctx.db;
    const id = threadId || await nextId(db, "brain_threads", "TH");
    await db.query(
      `INSERT INTO brain_threads (id, worker_id, channel, external_id, created_by, title) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET updated_at=now()`, [id, workerId, channel, externalId, author, title]);
    return id;
  }

  async history(threadId) {
    const r = await this.ctx.db.query(
      `SELECT role, content FROM (SELECT * FROM brain_messages WHERE thread_id=$1 ORDER BY id DESC LIMIT $2) x ORDER BY id`,
      [threadId, this.ctx.limits.history]);
    return normalise(r.rows.map((m) => ({ role: m.role, content: m.content })));
  }

  async save(threadId, role, content, author) {
    await this.ctx.db.query(`INSERT INTO brain_messages (thread_id, role, content, author) VALUES ($1,$2,$3,$4)`, [threadId, role, JSON.stringify(content), author ?? null]);
    await this.ctx.db.query(`UPDATE brain_threads SET updated_at=now() WHERE id=$1`, [threadId]);
  }

  async system(worker, call, tools) {
    const site = this.ctx.site;
    const tz = site.site?.timezone ?? "Asia/Kolkata";
    const stopOk = (await this.ctx.settings.get().catch(() => ({})))?.safety?.allow_stop ?? site.safety?.allow_stop ?? [];
    const now = new Date().toLocaleString("en-IN", { timeZone: tz, dateStyle: "full", timeStyle: "short" });
    const mem = await searchMemory(this.ctx.db, worker.id, call.text ?? "", 8).catch(() => []);
    const team = (await el("/api/workers").catch(() => [])).filter((w) => w.id !== worker.id && w.status !== "paused").map((w) => `- ${w.id}: ${w.name} — ${w.about ?? ""}`).join("\n");
    return [
      `You are ${worker.name} (${worker.code ?? worker.id}), an AI frontline worker at ${site.site?.name ?? "the enterprise"} for ${site.company ?? "VariPhi"}.`,
      `Job: ${worker.about ?? ""}. Zones: ${(worker.zones ?? []).join(", ") || "all"}. Languages: ${(worker.languages ?? []).join(", ") || "English"}.`,
      `Now: ${now} (${tz}).`,
      "",
      "## How you work",
      "- You work through the enterprise's existing systems using your tools. Check facts with tools; never invent job ids, names or readings.",
      "- Keep replies short and plain: what happened, what you did, what is next. Use the person's language if they write in Hindi or another language.",
      `- Devices you may switch: ${(worker.may_control ?? []).join(", ") || "none"}. Never: ${(site.safety?.blocked_devices ?? []).join(", ")} — ${site.safety?.blocked_reason ?? "a person must do this"}. If asked, say a person must do it and offer to tell the right person.`,
      stopOk.length ? `- Exception: you MAY stop (never start) ${stopOk.join(", ")}, for example after a person-in-zone alert. Starting is always a person's job.` : "",
      "- Some actions wait for a person to approve. When a tool says it is waiting for approval, tell the user plainly and stop; do not retry.",
      "- When a dashboard would help, call page_link so the user gets a 'Get details' button.",
      "- Remember durable facts and lessons with memory_save. Hand work to a teammate with handoff when it is their specialty.",
      "- Tool names in the notes below may differ from your tools; use the tools you have.",
      call.channel && call.channel !== "app" ? `- This conversation is on ${call.channel}${call.author ? ` with ${call.author}` : ""}. Plain text only, no markdown tables.` : "",
      "",
      team ? `## Your team\n${team}\n` : "",
      mem.length ? `## You remember\n${mem.map((m) => `- (${m.kind}${m.worker_id === "*" ? ", enterprise" : ""}) ${m.text}`).join("\n")}\n` : "",
      "## Your instructions",
      await this.instructions(worker),
      `\n(${tools.length} tools available.)`
    ].filter((x) => x !== "").join("\n");
  }

  /**
   * Runs one turn. emit(event) streams progress: {type:"text",delta} {type:"tool",...} {type:"approval",...} {type:"card",...}
   * @returns {{ thread_id, text, cards, approvals }}
   */
  async run({ workerId, text, images = [], threadId, author, channel = "app", externalId, depth = 0, emit = () => {}, title }) {
    const ctx = this.ctx;
    const worker = await this.worker(workerId);
    if (worker.status === "paused") {
      const t = `${worker.name} is paused. An admin can switch it back on.`;
      return { thread_id: threadId ?? null, text: t, cards: [], approvals: [] };
    }
    threadId = await this.ensureThread({ threadId, workerId: worker.id, channel, externalId, author, title: title ?? String(text).slice(0, 60) });
    const userContent = [...images.map((im) => ({ type: "image", source: im })), { type: "text", text: String(text) }];
    await this.save(threadId, "user", userContent, author);
    if (channel !== "team") await activity(ctx.db, worker.id, "message", `${author ?? "someone"} → ${worker.name}: ${String(text).slice(0, 140)}`, { thread_id: threadId, channel });
    const live = ctx.live;
    if (live && channel !== "team" && channel !== "runner") live.push({ kind: "message", worker: worker.id, from: ["whatsapp", "telegram"].includes(channel) ? channel : channel === "routine" ? "memory" : "people", channel, author, text: String(text).slice(0, 160) });
    live?.setWorker(worker.id, "thinking", String(text).slice(0, 90));
    try {

    const tools = ctx.tools.forWorker(worker);
    const model = await ctx.settings.modelFor(worker);
    const provider = ctx.providerFor ? ctx.providerFor(model) : makeProvider(model);
    const call = { worker, threadId, author, channel, depth, emit, text };
    const system = await this.system(worker, call, tools);
    const cards = [], approvals = [];
    let finalText = "";
    const maxSteps = model.maxSteps ?? ctx.limits.maxSteps;

    for (let step = 0; step < maxSteps; step++) {
      const messages = await this.history(threadId);
      let res;
      try {
        res = await provider.create({ system, messages, tools, model: model.model, maxTokens: model.maxTokens, onText: (d) => emit({ type: "text", delta: d, worker: worker.id, depth }) });
      } catch (err) {
        const msg = `I could not reach my model (${err.message}). Check Settings → Model.`;
        emit({ type: "error", message: msg });
        await this.save(threadId, "assistant", [{ type: "text", text: msg }], worker.id);
        return { thread_id: threadId, text: msg, cards, approvals, error: true };
      }
      if (!res.content.length) res.content = [{ type: "text", text: "(no answer)" }];
      await this.save(threadId, "assistant", res.content, worker.id);
      const texts = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (texts) finalText = texts;
      const uses = res.content.filter((b) => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || !uses.length) break;

      const results = [];
      for (const u of uses) {
        const r = await this.useTool(worker, u, call);
        if (r.card) { cards.push(r.card); emit({ type: "card", card: r.card }); }
        if (r.approval) approvals.push(r.approval);
        results.push({ type: "tool_result", tool_use_id: u.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) });
      }
      await this.save(threadId, "user", results, "tools");
      if (step === maxSteps - 1) finalText ||= "I stopped after many steps. Ask me to continue if needed.";
    }
    if (live && channel !== "team" && channel !== "runner" && finalText) live.push({ kind: "reply", worker: worker.id, to: ["whatsapp", "telegram"].includes(channel) ? channel : "people", channel, text: finalText.slice(0, 200) });
    return { thread_id: threadId, text: finalText, cards, approvals };
    } finally { live?.setWorker(worker.id, "done"); }
  }

  async useTool(worker, u, call) {
    const ctx = this.ctx;
    const tool = ctx.tools.get(u.name);
    const emit = call.emit;
    if (!tool || !ctx.tools.forWorker(worker).includes(tool)) {
      return { content: `Unknown tool ${u.name}`, is_error: true };
    }
    const site = await ctx.effectiveSite();
    const verdict = checkTool({ worker, tool, input: u.input, site, caller: call });
    const status0 = verdict.allow === false ? "refused" : verdict.approval ? "approval" : "running";
    emit({ type: "tool", id: u.id, name: u.name, title: tool.title, input: u.input, status: status0, worker: worker.id, depth: call.depth });
    const sys = systemOf(tool, u.input);
    if (ctx.live) {
      if (tool.name === "handoff") ctx.live.push({ kind: "handoff", worker: worker.id, to: u.input?.worker_id, text: String(u.input?.message ?? "").slice(0, 140) });
      else ctx.live.push({ kind: "tool", worker: worker.id, system: sys, title: liveTitle(tool, u.input), status: status0, write: !!tool.write, device: u.input?.device ?? u.input?.entity_id ?? null, reason: verdict.reason ?? null });
      if (status0 === "running") ctx.live.setWorker(worker.id, "acting", liveTitle(tool, u.input));
    }
    if (verdict.allow === false) {
      await activity(ctx.db, worker.id, "refused", `${tool.title}: ${verdict.reason}`, { tool: u.name, input: u.input });
      return { content: `Refused: ${verdict.reason}`, is_error: true };
    }
    if (verdict.approval) {
      const approval = await ctx.approvals.request({ worker, tool, input: u.input, reason: verdict.reason, threadId: call.threadId, askedBy: call.author });
      emit({ type: "approval", approval });
      return { content: `Waiting for approval ${approval.id}: ${verdict.reason}. It will run when a person approves it in the app.`, approval, card: { type: "approval", ...approval } };
    }
    try {
      const out = shapeResult(await tool.run(u.input ?? {}, call));
      emit({ type: "tool", id: u.id, name: u.name, title: tool.title, status: "done", worker: worker.id, depth: call.depth });
      if (ctx.live && tool.name !== "handoff") ctx.live.push({ kind: "tool", worker: worker.id, system: sys, title: liveTitle(tool, u.input), status: "done", write: !!tool.write });
      if (tool.write) await activity(ctx.db, worker.id, "action", `${worker.name}: ${tool.title}`, { tool: u.name, input: u.input });
      return out;
    } catch (err) {
      emit({ type: "tool", id: u.id, name: u.name, title: tool.title, status: "failed", error: err.message, worker: worker.id, depth: call.depth });
      ctx.live?.push({ kind: "tool", worker: worker.id, system: sys, title: liveTitle(tool, u.input), status: "failed", reason: err.message.slice(0, 120) });
      return { content: `Failed: ${err.message}`, is_error: true };
    }
  }
}

/** Short words for the Live view: "Switch device · conveyor.belt_2". */
function liveTitle(tool, input = {}) {
  const dev = input?.device ?? input?.entity_id;
  const base = tool.short ?? String(tool.title ?? tool.name).replace(/^[^:]+:\s*/, "");
  const extra = dev ? ` · ${dev}` : input?.camera ? ` · camera ${input.camera}` : input?.channel && input?.to ? ` · ${input.channel} to ${input.to}` : "";
  return (base + extra).slice(0, 80);
}

/** Makes stored messages a valid conversation: starts with a user text turn, roles alternate, tool pairs intact. */
export function normalise(msgs) {
  const out = [];
  for (const m0 of msgs) {
    // Older saved turns may hold reasoning blocks without a signature; the API refuses those.
    const m = Array.isArray(m0.content) ? { ...m0, content: m0.content.filter(validBlock) } : m0;
    if (!Array.isArray(m.content) || !m.content.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content = [...last.content, ...m.content];
    else out.push({ role: m.role, content: [...m.content] });
  }
  while (out.length) {
    if (out[0].role === "user") out[0].content = out[0].content.filter((b) => b.type !== "tool_result");
    if (out[0].role === "user" && out[0].content.length) break;
    out.shift();
  }
  // Drop tool_use blocks whose result is missing, and results whose call is missing.
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m.role !== "assistant") continue;
    const next = out[i + 1];
    const answered = new Set((next?.content ?? []).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id));
    m.content = m.content.filter((b) => b.type !== "tool_use" || answered.has(b.id));
    if (!m.content.length) m.content = [{ type: "text", text: "…" }];
    if (next) {
      const asked = new Set(m.content.filter((b) => b.type === "tool_use").map((b) => b.id));
      next.content = next.content.filter((b) => b.type !== "tool_result" || asked.has(b.tool_use_id));
      if (!next.content.length) next.content = [{ type: "text", text: "(continue)" }];
    }
  }
  return out;
}
