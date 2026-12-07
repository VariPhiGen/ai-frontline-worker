// Model providers. All speak the Claude Messages format internally:
//   messages: [{ role: "user"|"assistant", content: [blocks] }]
//   blocks:   text | image | tool_use | tool_result
// and return { content: [blocks], stop_reason, usage }.
import { env } from "./config.mjs";

/**
 * cfg = { provider: "anthropic"|"openai"|"offline", model, apiKey, baseUrl }
 * "openai" means any OpenAI-compatible chat endpoint: OpenAI, Gemini, Groq, DeepSeek,
 * Mistral, OpenRouter, Azure, or a local Ollama / vLLM server.
 */
import { isDmr, configure as configureDmr } from "./dmr.mjs";

/** Splits a worker's instructions into the part that stays the same (cached by the model provider, about
 *  10× cheaper to resend) and the part that changes every call (time, memories). */
/** List prices, US$ per million tokens: [match, input, output, cache-read multiplier] (Anthropic pricing page,
 *  Dec 2026). Cache writes cost 1.25x input. Used for the spending limits; the provider's bill is what counts. */
const PRICES = [
  [/haiku-5-5/i, 0.10, 0.50, 0.1], [/sonnet-5-5|vgi-slm/i, 2, 10, 0.05], [/opus-5-5/i, 4, 20, 0.05],
  [/sonnet-5(?!-)/i, 2, 10, 0.1], [/fable|mythos/i, 8, 40, 0.025], [/opus/i, 5, 25, 0.1], [/haiku/i, 1, 5, 0.1], [/sonnet|claude/i, 3, 15, 0.1],
  [/flash-lite|nano|mini/i, 0.25, 1.5, 0.1], [/gpt|gemini|mistral|deepseek|grok/i, 2.5, 10, 0.1]
];
export function costUsd(model, u = {}) {
  const p = PRICES.find(([re]) => re.test(String(model ?? ""))) ?? [null, 2, 10, 0.1];
  const inp = Number(u.input_tokens ?? 0), cr = Number(u.cache_read_input_tokens ?? 0), cw = Number(u.cache_creation_input_tokens ?? 0), out = Number(u.output_tokens ?? 0);
  // Haiku 5.5 costs 5x more when one request carries more than 100,000 input tokens.
  const k = /haiku-5-5/i.test(String(model ?? "")) && inp + cr + cw > 100000 ? 5 : 1;
  const search = Number(u.server_tool_use?.web_search_requests ?? 0) * 0.01;
  return k * (inp * p[1] + cr * p[1] * p[3] + cw * p[1] * 1.25 + out * p[2]) / 1e6 + search;
}

export const VOLATILE = "\n\u0000--changes-every-call--\u0000\n";
const stableOf = (system) => String(system ?? "").split(VOLATILE)[0];
const volatileOf = (system) => String(system ?? "").split(VOLATILE)[1] ?? "";
const joined = (system) => String(system ?? "").replace(VOLATILE, "\n");

// Tool Search (Claude): used when a worker has more tools than this; the core tools always stay loaded.
const TOOL_SEARCH_MIN = 15;
// Always loaded, never behind Tool Search: what a worker needs in almost every conversation, and what it must
// never think it lacks (making its own SUMI agent, reading a call result, raising a work order, reporting an incident).
const CORE_TOOLS = /^(case_|memory_|handoff$|page_link$|enterprise_status$|job_get$|send_message$|people_|desk_|channel_ensure$|channels_overview$|sumi_call$|sumi_result$|sumi_agent$|sumi_agent_create$|meter_record$|photo_attach$|plant_live$|checklist_send$|attendance_today$|weather_now$|workorder_create$|incident_report$|who_is_where$|muster_status$)/;
let toolSearchOff = process.env.TOOL_SEARCH === "off";
/** Requests Claude refused in full and answered in plain form (shown to admins in Settings → Model). */
export const plainRetries = [];
/** The conversation without any Claude-side tool blocks (for a retry with those tools switched off). */
const withoutServerBlocks = (messages) => messages.map((m) => (Array.isArray(m.content)
  ? { ...m, content: m.content.filter((b) => b.type !== "server_tool_use" && !(b.type !== "tool_result" && /_tool_result$/.test(b.type ?? ""))) } : m))
  .filter((m) => !Array.isArray(m.content) || m.content.length);

function withCacheMark(messages) {
  if (!messages?.length) return messages;
  const out = messages.slice();
  const last = out[out.length - 1];
  if (!Array.isArray(last.content) || !last.content.length) return messages;
  const blocks = last.content.slice();
  const i = blocks.length - 1;
  if (!["text", "tool_result", "image", "document"].includes(blocks[i].type)) return messages;
  blocks[i] = { ...blocks[i], cache_control: { type: "ephemeral" } };
  out[out.length - 1] = { ...last, content: blocks };
  return out;
}

export function makeProvider(cfg = {}) {
  if (cfg.provider === "anthropic") return anthropicProvider(cfg);
  if (cfg.provider === "vgi") return vgiProvider(cfg);
  if (cfg.provider === "openai") return openaiProvider(cfg);
  return offlineProvider();
}

// Local models are shown under VariPhi names; the id is what the model server (Ollama) knows them by.
const LOCAL_LABELS = {
  "qwen3:8b": "VariPhi SLM 8B · recommended, works with tools (~5 GB)",
  "qwen3:4b": "VariPhi SLM 4B · for 8 GB laptops",
  "qwen3:14b": "VariPhi SLM 14B · stronger, needs 16 GB or more",
  "qwen2.5vl:7b": "VariPhi Vision 7B · can look at camera stills",
  // The same model in Docker Model Runner (Docker Desktop).
  "ai/qwen3:8B-Q4_K_M": "VariPhi SLM 8B · recommended, works with tools (~5 GB)"
};

/** The name the model server knows VariPhi SLM 8B by: Docker Desktop calls it ai/qwen3:8B-Q4_K_M,
 *  Ollama calls it qwen3:8b. A profile saved for one keeps working on the other. */
export function localId(baseUrl, model) {
  const m = String(model ?? "");
  if (isDmr(baseUrl ?? "")) return /^qwen3:8b(-.*)?$|^qwen3$|^variphi[-_ ]?slm[-_ ]?8b$/i.test(m) || !m ? "ai/qwen3:8B-Q4_K_M" : m;
  return /^ai\/qwen3:8B/i.test(m) ? "qwen3:8b" : m;
}

export const PRESETS = [
  { id: "claude", label: "Claude (Anthropic)", provider: "anthropic", base_url: "https://api.anthropic.com", models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
    labels: { "claude-sonnet-5-5": "Claude Sonnet 5.5 · balanced (recommended)", "claude-opus-5-5": "Claude Opus 5.5 · most capable, for the Brain", "claude-haiku-5-5": "Claude Haiku 5.5 · fast and low cost", "claude-fable-5-2": "Claude Fable 5.2 · top tier" }, needs_key: true },
  // VGI SLM 8B: for now served by a Claude model through the Anthropic API (VGI_SLM_API_KEY in .env).
  { id: "vgi", label: "VGI SLM", provider: "vgi", base_url: "", models: ["vgi-slm-8b"], labels: { "vgi-slm-8b": "VGI SLM 8B · works with tools" }, needs_key: false, cloud: true },
  { id: "openai", label: "OpenAI", provider: "openai", base_url: "https://api.openai.com/v1", models: [], needs_key: true },
  { id: "gemini", label: "Google Gemini", provider: "openai", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", models: [], needs_key: true },
  { id: "groq", label: "Groq", provider: "openai", base_url: "https://api.groq.com/openai/v1", models: [], needs_key: true },
  { id: "deepseek", label: "DeepSeek", provider: "openai", base_url: "https://api.deepseek.com/v1", models: [], needs_key: true },
  { id: "mistral", label: "Mistral", provider: "openai", base_url: "https://api.mistral.ai/v1", models: [], needs_key: true },
  { id: "openrouter", label: "OpenRouter (many models)", provider: "openai", base_url: "https://openrouter.ai/api/v1", models: [], needs_key: true },
  // One "Local model" entry; where it runs is picked inside it.
  { id: "local", label: "Local model", provider: "openai", base_url: "http://model-runner.docker.internal/engines/v1", models: ["ai/qwen3:8B-Q4_K_M"], small: true, labels: LOCAL_LABELS, needs_key: false,
    servers: [
      { id: "docker", label: "Docker Desktop on this computer (recommended)", base_url: "http://model-runner.docker.internal/engines/v1", models: ["ai/qwen3:8B-Q4_K_M"], download: true,
        hint: "Docker Desktop's model runner (Settings → AI → Enable Docker Model Runner). Press Download model once." },
      { id: "ollama-host", label: "Ollama app on this computer", base_url: "http://host.docker.internal:11434/v1", models: ["qwen3:8b", "qwen3:4b", "qwen3:14b"],
        hint: "Install the Ollama app from ollama.com and open it, then press Download model." },
      { id: "ollama", label: "Ollama container on this server (Linux)", base_url: "http://llm:11434/v1", models: ["qwen3:8b", "qwen3:4b", "qwen3:14b", "qwen2.5vl:7b"],
        hint: "Start it with: docker compose --profile llm up -d llm, then press Download model." },
      { id: "vllm", label: "Another model server on the network (vLLM, LM Studio)", base_url: "http://llm:8000/v1", models: [],
        hint: "Its OpenAI-compatible /v1 address." }
    ] },
  { id: "custom", label: "Other OpenAI-compatible", provider: "openai", base_url: "", models: [], needs_key: false },
  { id: "offline", label: "Offline (no model)", provider: "offline", base_url: "", models: [], needs_key: false }
];

/** Lists models the provider offers (used by Settings → Test). */
export async function listModels(cfg) {
  if (cfg.provider === "offline") return [];
  if (cfg.provider === "vgi") {
    // Checks the key behind it, then offers only the VGI model.
    await listModels({ provider: "anthropic", apiKey: cfg.apiKey || env.vgiKey }).catch((e) => { throw new Error(`VGI SLM is not reachable (${String(e.message).slice(0, 3) === "401" ? "the key in VGI_SLM_API_KEY was not accepted" : "check the internet and VGI_SLM_API_KEY in .env"})`); });
    return ["vgi-slm-8b"];
  }
  const anthropic = cfg.provider === "anthropic";
  const base = (cfg.baseUrl || (anthropic ? "https://api.anthropic.com" : "")).replace(/\/$/, "");
  const url = anthropic ? `${base}/v1/models?limit=100` : `${base}/models`;
  const headers = anthropic ? { "x-api-key": String(cfg.apiKey ?? "").trim(), "anthropic-version": "2023-06-01" } : (cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {});
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 200)}`);
  const d = await res.json();
  return (d.data ?? d.models ?? []).map((m) => m.id ?? m.name).filter(Boolean);
}

// ── Claude (Anthropic Messages API) ───────────────────────
/** VGI SLM: the VGI model names, served by a Claude model through the Anthropic API for now. */
function vgiProvider(cfg) {
  const key = String(cfg.apiKey || env.vgiKey || "").trim();
  const inner = anthropicProvider({ ...cfg, provider: "anthropic", baseUrl: "", apiKey: key, model: env.vgiBackend });
  return {
    name: "vgi",
    ready: !!key,
    async create(args) {
      if (!key) throw new Error("VGI SLM is not set up: add VGI_SLM_API_KEY to .env and restart.");
      try { return await inner.create({ ...args, model: env.vgiBackend }); }
      catch (err) { throw new Error(`VGI SLM: ${/credit/i.test(err.message) ? "the account behind VGI SLM has no credit left" : /\b401\b|not accepted|invalid x-api-key/i.test(err.message) ? "the key in VGI_SLM_API_KEY was not accepted" : /\b429\b|rate/i.test(err.message) ? "busy, try again in a minute" : "the model did not answer, try again"}`); }
    }
  };
}

function anthropicProvider(cfg) {
  cfg = { ...cfg, apiKey: String(cfg.apiKey ?? "").trim() };
  const base = (cfg.baseUrl || "https://api.anthropic.com").replace(/\/$/, "");
  return {
    name: "anthropic",
    ready: !!cfg.apiKey,
    async create({ system, messages, tools, model, maxTokens, onText, signal, server, container }) {
      if (!cfg.apiKey) throw new Error("No Claude API key. Add it in Settings → Model.");
      const body = {
        model: model || cfg.model || "claude-sonnet-5-5",
        max_tokens: maxTokens || env.maxTokens,
        system: [{ type: "text", text: stableOf(system), cache_control: { type: "ephemeral" } }, ...(volatileOf(system).trim() ? [{ type: "text", text: volatileOf(system) }] : [])],
        // The conversation so far is cached too: each step of a multi-step task resends it at the cached rate.
        messages: withCacheMark(messages),
        stream: true
      };
      if (tools?.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
      // Tool Search: with many tools, Claude sees only the core ones plus a search over the rest, and loads a
      // tool's full description only when it needs it. The list itself never changes, so caching still works.
      let searched = false;
      if (cfg.toolSearch !== false && !toolSearchOff && body.tools?.length > TOOL_SEARCH_MIN) {
        body.tools = body.tools.map((t) => (CORE_TOOLS.test(t.name) ? t : { ...t, defer_loading: true }));
        body.tools.push({ type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" });
        searched = true;
      }
      // Claude's own tools that run on Anthropic's side: web search, web fetch, code sandbox, document skills.
      if (server?.tools?.length && !cfg.noServerTools) body.tools = [...(body.tools ?? []), ...server.tools];
      if (server?.skills?.length) body.container = { ...(container ? { id: container } : {}), skills: server.skills };
      else if (container && server?.tools?.some((t) => String(t.type).startsWith("code_execution"))) body.container = container;
      const send = () => fetch(`${base}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json", ...(searched ? { "anthropic-beta": "advanced-tool-use-2025-11-20" } : {}) },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(180000)
      });
      let res = await send();
      if (!res.ok && searched && res.status === 400) {
        // The API did not take Tool Search (older account, model or API version): send all tools as before, and stop trying it.
        const t = await res.clone().text();
        if (/tool_search|defer_loading|beta|tool/i.test(t)) {
          toolSearchOff = true; console.warn(`Tool Search switched off: ${t.slice(0, 200)}`);
          body.tools = body.tools.filter((x) => x.type !== "tool_search_tool_bm25_20251119").map(({ defer_loading, ...x }) => x);
          body.messages = withCacheMark(withoutServerBlocks(messages));
          searched = false; res = await send();
        }
      }
      if (!res.ok && res.status === 400 && (body.container || body.tools?.some((x) => x.type) || JSON.stringify(body.system).includes("cache_control") || JSON.stringify(body.messages).includes("server_tool_use"))) {
        // A model or account that does not take one of the extras (Claude-side web tools, the code container, caching):
        // answer anyway with a plain request, and say what was left out so an admin can see it.
        const first = await res.clone().text();
        console.warn(`Claude refused the full request (${first.slice(0, 300)}); retrying without Claude-side tools and caching`);
        if (/server|web_search|web_fetch|code_execution|container|skill/i.test(first) || body.container) cfg.noServerTools = true;
        body.tools = body.tools?.filter((x) => !x.type).map(({ defer_loading, ...x }) => x);
        if (!body.tools?.length) delete body.tools;
        delete body.container;
        body.system = body.system.map(({ cache_control, ...x }) => x);
        body.messages = withoutServerBlocks(messages);
        searched = false;
        res = await send();
        if (res.ok) plainRetries.push({ at: Date.now(), model: body.model, why: first.slice(0, 300) });
      }
      if (!res.ok) {
        const t = await res.text();
        let msg = t;
        try { msg = JSON.parse(t).error?.message ?? t; } catch { /* text */ }
        const err = new Error(`Claude API ${res.status}: ${msg}${explain(res.status, msg)}`);
        err.status = res.status;
        throw err;
      }
      return readAnthropicStream(res.body, onText);
    },
    /** A file made in the code sandbox: { name, size, type } and its bytes. */
    async fileInfo(id) { return filesApi(base, cfg.apiKey, `/v1/files/${encodeURIComponent(id)}`, "json"); },
    async fileContent(id) { return filesApi(base, cfg.apiKey, `/v1/files/${encodeURIComponent(id)}/content`, "raw"); }
  };
}

async function filesApi(base, key, path, kind) {
  const go = (beta) => fetch(base + path, { headers: { "x-api-key": key, "anthropic-version": "2023-06-01", ...(beta ? { "anthropic-beta": "files-api-2025-04-14" } : {}) }, signal: AbortSignal.timeout(60000) });
  let r = await go(false);
  if (r.status === 400 || r.status === 404) { const r2 = await go(true); if (r2.ok) r = r2; }
  if (!r.ok) throw Object.assign(new Error(`Files API ${r.status}`), { status: r.status });
  return kind === "json" ? r.json() : r;
}

/** Server tool definitions for a worker's capabilities (Claude only). */
export function serverToolsFor(caps, opts = {}) {
  const tools = [], skills = [];
  const domains = (t) => {
    if (opts.allowed_domains?.length) t.allowed_domains = opts.allowed_domains;
    else if (opts.blocked_domains?.length) t.blocked_domains = opts.blocked_domains;
    return t;
  };
  if (caps.has("web")) {
    // Basic versions: no code runs on Claude's side (all code runs in the platform sandbox).
    tools.push(domains({ type: "web_search_20250305", name: "web_search", max_uses: opts.max_searches ?? 3 }));
    tools.push(domains({ type: "web_fetch_20250910", name: "web_fetch", max_uses: opts.max_fetches ?? 2, max_content_tokens: 8000 })); // a page is resent on every later step, so keep it short
  }
  return { tools, skills };
}

/** Plain-language hint for the usual Claude API errors. */
/** Plain help when a local model server (Ollama, vLLM…) cannot be used. */
export function localHelp(cfg, err, models) {
  const base = String(cfg.baseUrl ?? "");
  const host = (() => { try { return new URL(base).hostname; } catch { return ""; } })();
  const m = String(err?.message ?? err ?? "").toLowerCase();
  const name = cfg.model || "qwen3:8b";
  if (/fetch failed|econnrefused|enotfound|eai_again|timeout|aborted|socket/.test(m)) {
    if (isDmr(base)) return `Docker Model Runner is off. In Docker Desktop open Settings → AI, tick "Enable Docker Model Runner", Apply, then Test again.`;
    if (host === "llm") return `No model server is running in Docker yet. On the server run: ./scripts/pull-model.sh ${name} — then Test again. (On a Mac, the Ollama app is faster: install it from ollama.com and pick "Ollama app on this computer".)`;
    if (host === "host.docker.internal" || host === "localhost" || host === "127.0.0.1") return `Ollama is not running on this computer. Install it from ollama.com and open it, then in Terminal run: ollama pull ${name} — then Test again.`;
    return `The model server at ${base} did not answer. Check the address, and that the server is running and reachable from this platform.`;
  }
  if (isDmr(base) && cfg.model && (/not found|404/.test(m) || (models && !models.some((x) => x === cfg.model || x.endsWith(cfg.model))))) {
    return `${modelName(cfg.model)} is not downloaded yet. Press "Download model" (about 5 GB, once), then Test again.`;
  }
  if (models?.length && cfg.model && !models.some((x) => x === cfg.model || x === `${cfg.model}:latest` || x.split(":")[0] === cfg.model)) {
    return `The model server is running, but ${modelName(cfg.model)} is not downloaded. Run: ${host === "llm" ? `./scripts/pull-model.sh ${cfg.model}` : `ollama pull ${cfg.model}`} (downloaded models: ${models.slice(0, 8).join(", ")}).`;
  }
  if (/not found|404/.test(m)) return `${modelName(name)} is not downloaded on the model server. Run: ${host === "llm" ? `./scripts/pull-model.sh ${name}` : `ollama pull ${name}`}`;
  return "";
}

export function explain(status, msg = "") {
  const m = String(msg).toLowerCase();
  if (status === 401) return " — the key was not accepted. Copy it again from console.anthropic.com → API keys (whole key, starts with sk-ant-), paste it, Save, then Test.";
  if (m.includes("credit balance")) return " — the key works, but the Anthropic account has no credit. Add credit in console.anthropic.com → Billing.";
  if (status === 403) return " — this key's organisation or workspace is not allowed to use this. Check the key's workspace in console.anthropic.com.";
  if (status === 404 || m.includes("model")) return " — this model name is not available to this key. Try claude-sonnet-5-5, or pick from the list after Test.";
  if (status === 429) return " — rate limit reached. Wait a minute or raise the limit in console.anthropic.com.";
  if (status === 529 || status >= 500) return " — Anthropic is busy right now. Try again shortly.";
  return "";
}

/** A content block that can be sent back to the Claude API as it is. */
export function validBlock(b) {
  if (!b || !b.type) return false;
  if (b.type === "text") { if (b.citations) delete b.citations; return !!b.text; }
  if (b.type === "thinking") return !!(b.thinking && b.signature);
  if (b.type === "redacted_thinking") return !!b.data;
  return true;
}

export async function readAnthropicStream(stream, onText) {
  const blocks = [];
  const partial = {};
  let stop_reason = null, container = null;
  let usage = {};
  const decoder = new TextDecoder();
  let buf = "";
  const handle = (ev) => {
    switch (ev.type) {
      case "message_start": usage = { ...ev.message?.usage }; if (ev.message?.container) container = ev.message.container; break;
      case "content_block_start":
        blocks[ev.index] = { ...ev.content_block };
        if (ev.content_block.type === "tool_use" || ev.content_block.type === "server_tool_use") { partial[ev.index] = ""; if (!blocks[ev.index].input || !Object.keys(blocks[ev.index].input).length) blocks[ev.index].input = {}; }
        if (ev.content_block.type === "text") blocks[ev.index].text = ev.content_block.text ?? "";
        // Newer models may reason before acting. Keep the reasoning and its signature exactly,
        // because the API needs them back unchanged in the same turn.
        if (ev.content_block.type === "thinking") { blocks[ev.index].thinking = ev.content_block.thinking ?? ""; blocks[ev.index].signature = ev.content_block.signature ?? ""; }
        break;
      case "content_block_delta":
        if (ev.delta.type === "text_delta") { blocks[ev.index].text += ev.delta.text; onText?.(ev.delta.text); }
        else if (ev.delta.type === "input_json_delta") partial[ev.index] += ev.delta.partial_json;
        else if (ev.delta.type === "thinking_delta") blocks[ev.index].thinking += ev.delta.thinking ?? "";
        else if (ev.delta.type === "signature_delta") blocks[ev.index].signature = (blocks[ev.index].signature ?? "") + (ev.delta.signature ?? "");
        break;
      case "content_block_stop":
        if (partial[ev.index] !== undefined) {
          try { blocks[ev.index].input = partial[ev.index] ? JSON.parse(partial[ev.index]) : {}; } catch { blocks[ev.index].input = {}; }
        }
        break;
      case "message_delta":
        stop_reason = ev.delta?.stop_reason ?? stop_reason;
        if (ev.delta?.container) container = ev.delta.container;
        if (ev.container) container = ev.container;
        // Later counts never wipe earlier ones (a field sent as null keeps its value).
        for (const [k, v] of Object.entries(ev.usage ?? {})) if (v !== null && v !== undefined) usage[k] = v;
        break;
      case "error": throw new Error(`Claude API stream error: ${ev.error?.message ?? "unknown"}`);
    }
  };
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (data) handle(JSON.parse(data));
    }
  }
  // Keep only blocks the API accepts back: no empty text, no reasoning without its signature.
  const content = blocks.filter(Boolean).filter(validBlock);
  return { content, stop_reason, usage, container: container?.id ?? (typeof container === "string" ? container : null) };
}

// ── OpenAI-compatible (Ollama, vLLM, LM Studio, any gateway) ──
function openaiProvider(cfg) {
  const base = (cfg.baseUrl || "").replace(/\/$/, "");
  return {
    name: "openai",
    ready: !!base,
    async create({ system, messages, tools, model, maxTokens, onText, signal }) {
      const out = [{ role: "system", content: joined(system) }];
      for (const m of messages) {
        if (m.role === "assistant") {
          const text = m.content.filter((b) => b.type === "text").map((b) => b.text).join("");
          const calls = m.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
          out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
        } else {
          for (const b of m.content.filter((x) => x.type === "tool_result")) {
            out.push({ role: "tool", tool_call_id: b.tool_use_id, content: typeof b.content === "string" ? b.content : b.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") });
          }
          const parts = m.content.filter((b) => b.type === "text" || b.type === "image");
          if (parts.length) {
            out.push({
              role: "user",
              content: parts.map((b) => b.type === "text" ? { type: "text", text: b.text } : { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } })
            });
          }
        }
      }
      if (!base) throw new Error("No model server URL. Set it in Settings → Model.");
      const useModel = localId(base, model || cfg.model);
      if (isDmr(base)) await configureDmr(base, useModel).catch(() => {});
      const body = { model: useModel, max_tokens: maxTokens || env.maxTokens, messages: out };
      // Small local models follow tools better when they are less creative.
      const temp = cfg.temperature ?? (cfg.small ? 0.2 : undefined);
      if (temp !== undefined && temp !== null && temp !== "") body.temperature = Number(temp);
      if (tools?.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: cfg.small ? shortDesc(t.description) : t.description, parameters: t.input_schema } }));
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(300000)
      });
      if (!res.ok) throw new Error(`model server ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = await res.json();
      const msg = data.choices?.[0]?.message ?? {};
      const names = new Set((tools ?? []).map((t) => t.name));
      let text = stripThinking(msg.content ?? "");
      let calls = (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function?.name, input: parseArgs(c.function?.arguments) }));
      // Small models often write the tool call as text instead of using the tool interface.
      if (!calls.length && text && names.size) { const found = toolCallsInText(text, names); if (found.calls.length) { calls = found.calls; text = found.rest; } }
      const content = [];
      if (text) { content.push({ type: "text", text }); onText?.(text); }
      let k = 0;
      for (const c of calls.filter((c) => c.name)) content.push({ type: "tool_use", id: c.id || `call_${Date.now().toString(36)}_${k++}`, name: c.name, input: c.input ?? {} });
      return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage: data.usage ?? {} };
    }
  };
}

// ── Helpers for small local models ──
/** Removes <think>…</think> reasoning that some local models print. */
export function stripThinking(t) { return String(t ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^[\s\S]*?<\/think>/, "").trim(); }

/** Tool arguments as an object, forgiving the usual small-model mistakes. */
export function parseArgs(a) {
  if (a && typeof a === "object") return a;
  const s = String(a ?? "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (!s) return {};
  for (const t of [s, s.replace(/,\s*([}\]])/g, "$1"), s.replace(/'/g, '"')]) { try { const v = JSON.parse(t); return typeof v === "string" ? parseArgs(v) : v; } catch { /* next */ } }
  return {};
}

/** Finds tool calls a model wrote as text: <tool_call>{…}</tool_call>, ```json {…}```, or a bare {"name":…,"arguments":…}. */
export function toolCallsInText(text, names) {
  const calls = [];
  let rest = String(text);
  const take = (raw, whole) => {
    const o = parseArgs(raw);
    const list = Array.isArray(o) ? o : [o];
    let ok = false;
    for (const x of list) {
      const name = x?.name ?? x?.tool ?? x?.function?.name ?? x?.tool_name;
      if (!name || !names.has(name)) continue;
      calls.push({ name, input: parseArgs(x.arguments ?? x.parameters ?? x.input ?? x.args ?? x.function?.arguments ?? {}) });
      ok = true;
    }
    if (ok) rest = rest.replace(whole, "");
  };
  for (const m of [...rest.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)]) take(m[1], m[0]);
  if (!calls.length) for (const m of [...rest.matchAll(/```(?:json|tool_call)?\s*([\[{][\s\S]*?[}\]])\s*```/g)]) take(m[1], m[0]);
  if (!calls.length) { const m = rest.match(/^\s*([\[{][\s\S]*[}\]])\s*$/); if (m) take(m[1], m[0]); }
  return { calls, rest: rest.trim() };
}

/** First sentence or two of a tool description, so small models see the point, not the essay. */
export function shortDesc(d) {
  const s = String(d ?? "");
  if (s.length <= 220) return s;
  const cut = s.slice(0, 220);
  const i = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"));
  return (i > 80 ? cut.slice(0, i + 1) : cut + "…");
}

// ── Offline: no model. Understands a few plain requests and calls the right tools. ──
const OFFLINE_NOTE = "\n\n_Running without a model. Add a Claude API key for full answers._";

export function offlineProvider() {
  let n = 0;
  return {
    name: "offline",
    ready: true,
    async create({ messages, tools, onText }) {
      const has = (name) => tools.some((t) => t.name === name);
      const last = messages[messages.length - 1];
      const results = last.content.filter((b) => b.type === "tool_result");
      const say = (text) => { onText?.(text); return { content: [{ type: "text", text }], stop_reason: "end_turn", usage: {} }; };
      if (results.length) {
        const prev = messages[messages.length - 2];
        const names = Object.fromEntries((prev?.content ?? []).filter((b) => b.type === "tool_use").map((b) => [b.id, b.name]));
        return say(results.map((r) => summarise(names[r.tool_use_id], r)).join("\n\n") + OFFLINE_NOTE);
      }
      const text = last.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
      const t = text.toLowerCase();
      const call = (name, input = {}) => ({ content: [{ type: "tool_use", id: `toolu_offline_${++n}`, name, input }], stop_reason: "tool_use", usage: {} });
      let m;
      if ((m = text.match(/^(?:please\s+)?remember(?: that)?[:\s]+(.+)/i)) && has("memory_save")) return call("memory_save", { text: m[1] });
      if ((m = t.match(/\b(?:turn|switch) (on|off)\s+([a-z_]+\.[a-z0-9_.]+)/)) && has("home_assistant__haCallService")) {
        return call("home_assistant__haCallService", { domain: m[2].split(".")[0], service: `turn_${m[1]}`, entity_id: m[2] });
      }
      if ((m = t.match(/\b(?:camera|cam)\s*(\d+)/)) && has("camera_look")) return call("camera_look", { camera: m[1], question: text });
      if (/follow[- ]?up|chasing|chase/.test(t) && has("followup_list")) return call("followup_list", {});
      if (/on shift|who is (on|working)|roster/.test(t) && has("people__peopleOnShift")) return call("people__peopleOnShift", {});
      if (/work ?orders?/.test(t) && has("erp__erpListWorkOrders")) return call("erp__erpListWorkOrders", {});
      if (/routine|schedule/.test(t) && has("routine_list")) return call("routine_list", {});
      if (/workflow/.test(t) && has("workflow_list")) return call("workflow_list", {});
      if (/recall|what do you (know|remember)|memory/.test(t) && has("memory_search")) return call("memory_search", { query: text.replace(/.*(about|on)\s+/i, "") });
      if (/history|details|dashboard|report/.test(t) && has("page_link")) return call("page_link", { page: /insight|trend/.test(t) ? "insights" : "history" });
      if (/job|alert|today|status|open|brief|summary|how (is|are)|enterprise/.test(t) && has("enterprise_status")) return call("enterprise_status", {});
      return say("I can show today's jobs, follow-ups, who is on shift, work orders, camera stills, routines, and remember things you tell me. Try “open jobs today” or “who is on shift”." + OFFLINE_NOTE);
    }
  };
}

function summarise(name, r) {
  const raw = typeof r.content === "string" ? r.content : (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (r.is_error) return `I could not do that: ${raw}`;
  let d;
  try { d = JSON.parse(raw); } catch { return raw.slice(0, 1200); }
  const list = (arr, fmt, empty) => (arr?.length ? arr.slice(0, 8).map((x) => `- ${fmt(x)}`).join("\n") : empty);
  switch (name) {
    case "enterprise_status": {
      const s = d.today ?? {};
      const mins = (x) => (x == null ? "–" : x < 90 ? `${Math.round(x)} s` : `${Math.round(x / 60)} min`);
      return `**Today:** ${s.jobs_today ?? 0} jobs, ${s.open_jobs ?? 0} open · warn in ${mins(s.median_warn_s)} · close in ${mins(s.median_close_s)}.\n` +
        list(d.recent_jobs, (j) => `${j.event_id} · ${j.name} · ${j.status}${j.owner ? " · " + j.owner : ""}`, "No jobs yet today.");
    }
    case "followup_list": return list(d, (f) => `${f.followup_id} · ${f.person} · ${f.reason} · ${f.status} (${f.tries}/${f.max_tries} tries)`, "No follow-ups.");
    case "people__peopleOnShift": return "**On shift:**\n" + list(d, (p) => `${p.name} · ${p.role.replace(/_/g, " ")} · ${p.zone}`, "Nobody listed.");
    case "erp__erpListWorkOrders": return "**Work orders:**\n" + list(d, (w) => `${w.id} · ${w.title} · ${w.status}`, "No work orders.");
    case "routine_list": return "**Routines:**\n" + list(d, (x) => `${x.name} · ${x.schedule} · ${x.enabled ? "on" : "off"}`, "No routines yet.");
    case "workflow_list": return "**Workflows:**\n" + list(d, (w) => `${w.name} · v${w.version}`, "No workflows.");
    case "memory_save": return `Saved to memory: “${d.text}”.`;
    case "memory_search": return "**I remember:**\n" + list(d, (x) => x.text, "Nothing yet.");
    case "page_link": return `Here are the details: ${d.title}.`;
    case "camera_look": return d.note ?? `Still taken from camera ${d.camera}.`;
    case "home_assistant__haCallService": return `Done: ${JSON.stringify(d).slice(0, 200)}`;
    default: return "```\n" + JSON.stringify(d, null, 1).slice(0, 1200) + "\n```";
  }
}

/** The short name people see for a model id ("qwen3:8b" → "VariPhi SLM 8B"). */
export function modelName(id) {
  if (!id) return id;
  const bare = String(id).replace(/:latest$/, "");
  for (const p of PRESETS) { const l = p.labels?.[id] ?? p.labels?.[bare]; if (l) return l.split(" · ")[0]; }
  return id;
}
/** All short names, for the screens. */
export function modelNames() {
  const out = {};
  for (const p of PRESETS) for (const [k, v] of Object.entries(p.labels ?? {})) out[k] = v.split(" · ")[0];
  return out;
}
