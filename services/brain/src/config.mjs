// Settings for the worker engine. Everything comes from environment variables.
import { readFileSync, existsSync } from "node:fs";

const e = process.env;
const bool = (v, d = false) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v, d) => (v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v));

function pickProvider() {
  if (e.LLM_PROVIDER) return e.LLM_PROVIDER;
  if (e.ANTHROPIC_API_KEY) return "anthropic";
  if (e.OPENAI_BASE_URL) return "openai";
  return "offline";
}

export const env = {
  offlineOnly: /^(1|true|yes)$/i.test(e.AIRGAP ?? ""), // on-prem with no internet: Claude-side tools stay off
  port: num(e.PORT, 8070),
  host: e.HOST ?? "0.0.0.0",
  databaseUrl: e.DATABASE_URL ?? "postgres://afw:change-me@localhost:5433/afw",
  eventLogUrl: (e.EVENT_LOG_URL ?? "http://localhost:8080").replace(/\/$/, ""),
  eventLogToken: e.EVENT_LOG_TOKEN ?? "",
  publicUrl: (e.BRAIN_PUBLIC_URL ?? "").replace(/\/$/, ""),
  sumiApiKey: e.SUMI_API_KEY ?? "",
  visionVmsUrl: e.VARIPHI_VMS_URL ?? "",
  visionVmsToken: e.VARIPHI_VMS_TOKEN ?? "",
  viotUrl: e.VIOT_URL ?? "",
  foundryUrl: e.FOUNDRY_URL ?? "",
  foundryUser: e.FOUNDRY_USERNAME ?? "",
  foundryPassword: e.FOUNDRY_PASSWORD ?? "",
  viotUser: e.VIOT_USERNAME ?? "",
  viotPassword: e.VIOT_PASSWORD ?? "",
  chatPublicUrl: (e.CHAT_PUBLIC_URL ?? "").replace(/\/$/, ""),
  siteConfig: e.SITE_CONFIG ?? "/config/site.json",
  skillsDir: e.SKILLS_DIR ?? (existsSync("/skills") ? "/skills" : new URL("../../../skills", import.meta.url).pathname),
  connectorsFile: e.CONNECTORS_FILE ?? "/config/connectors.json",
  openapiDir: e.OPENAPI_DIR ?? "/tools/openapi",
  // The platform code sandbox (services/sandbox): workflow code, worker Python, report files.
  sarvamKey: e.SARVAM_API_KEY ?? "",
  sandboxUrl: (e.SANDBOX_URL ?? "http://localhost:8100").replace(/\/$/, ""),
  sandboxToken: e.SANDBOX_TOKEN ?? "",

  // Model
  provider: pickProvider(),
  anthropicKey: e.ANTHROPIC_API_KEY ?? "",
  anthropicBaseUrl: (e.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com").replace(/\/$/, ""),
  // VGI SLM: shown as its own model category; for now it is served by a Claude model through the
  // Anthropic API (key and model below, from .env only). It needs the internet; it is not on-premises.
  vgiKey: e.VGI_SLM_API_KEY ?? "",
  vgiBackend: e.VGI_SLM_BACKEND || "claude-sonnet-5-5",
  model: e.LLM_MODEL || (pickProvider() === "anthropic" ? "claude-sonnet-5-5" : pickProvider() === "openai" ? (e.OPENAI_MODEL || "") : ""),
  fastModel: e.LLM_FAST_MODEL || "",
  openaiBaseUrl: (e.OPENAI_BASE_URL ?? "").replace(/\/$/, ""),
  openaiKey: e.OPENAI_API_KEY ?? "",
  maxTokens: num(e.LLM_MAX_TOKENS, 4096),
  maxSteps: num(e.AGENT_MAX_STEPS, 6),
  historyMessages: num(e.AGENT_HISTORY, 24),

  // Webhooks in
  webhookSecret: e.BRAIN_WEBHOOK_SECRET ?? "",
  followupSecret: e.FOLLOWUP_WEBHOOK_SECRET ?? "",
  signatureHeader: (e.WEBHOOK_SIGNATURE_HEADER ?? "X-Signature-256").toLowerCase(),
  signaturePrefix: e.WEBHOOK_SIGNATURE_PREFIX ?? "sha256=",

  // Outside channels
  telegramToken: e.TELEGRAM_BOT_TOKEN ?? "",
  telegramSecret: e.TELEGRAM_WEBHOOK_SECRET ?? "",
  telegramWorker: e.TELEGRAM_DEFAULT_WORKER ?? "brain",
  waToken: e.WHATSAPP_ACCESS_TOKEN ?? "",
  waPhoneId: e.WHATSAPP_PHONE_NUMBER_ID ?? "",
  waAppSecret: e.WHATSAPP_APP_SECRET ?? "",
  waVerifyToken: e.WHATSAPP_VERIFY_TOKEN ?? "",
  waGraphVersion: e.WHATSAPP_GRAPH_VERSION ?? "v23.0",
  waWorker: e.WHATSAPP_DEFAULT_WORKER ?? "brain",
  openChannels: bool(e.CHANNELS_OPEN, false),

  // Loops
  autoRun: bool(e.AUTO_RUN_WORKFLOWS, true),
  followupEveryS: num(e.FOLLOWUP_LOOP_S, 20),
  schedulerEveryS: num(e.SCHEDULER_LOOP_S, 30),
  reviewAfterClose: bool(e.AFTER_ACTION_REVIEW, true),
  stepPauseMs: num(e.RUNNER_STEP_PAUSE_MS, 600)
};

export function loadSite() {
  const fallback = { site: { name: "Enterprise", timezone: "Asia/Kolkata" }, modules: [], safety: { blocked_devices: ["conveyor.*", "crane.*", "power.isolation.*"], blocked_reason: "A person must do this" }, workers: [], brain: {} };
  if (!existsSync(env.siteConfig)) return fallback;
  const s = JSON.parse(readFileSync(env.siteConfig, "utf8"));
  s.safety ??= fallback.safety;
  s.brain ??= {};
  return s;
}

export function loadConnectors() {
  if (!existsSync(env.connectorsFile)) return [];
  try {
    const c = JSON.parse(readFileSync(env.connectorsFile, "utf8"));
    return (Array.isArray(c) ? c : c.connectors ?? []).filter((x) => x.enabled !== false);
  } catch (err) {
    console.warn(`connectors file unreadable: ${err.message}`);
    return [];
  }
}

/** Values like "Bearer ${ERP_TOKEN}" in connector files are filled from the environment. */
export function fillEnv(value) {
  if (typeof value === "string") return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k) => e[k] ?? "");
  if (Array.isArray(value)) return value.map(fillEnv);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillEnv(v)]));
  return value;
}

export function loadKeys() {
  const keys = [];
  if (e.EVENT_LOG_TOKEN) keys.push({ name: "admin", key: e.EVENT_LOG_TOKEN, scope: "admin" });
  if (e.BRAIN_TOKEN) keys.push({ name: "brain-admin", key: e.BRAIN_TOKEN, scope: "admin" });
  for (const part of (e.API_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, key, scope = "write"] = part.split(":");
    if (name && key) keys.push({ name, key, scope });
  }
  return keys;
}
