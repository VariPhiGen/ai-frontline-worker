import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Lane { id: string; name: string }
export interface ModuleDef {
  id: string; name: string; connection: string; role: string;
  base_url_env: string; health_path: string;
}
export interface TelemetryRule {
  id: string; asset: string; metric: string;
  kind: "threshold" | "state_change" | "rate";
  op?: ">" | "<" | ">=" | "<="; value?: number; for_s?: number;
  from?: string; to?: string; per_min?: number;
  cooldown_s?: number; severity?: string; workflow_id?: string;
}
export interface SiteConfig {
  product_name: string;
  company: string;
  site: { id: string; name: string; timezone: string };
  theme: Record<string, string>;
  lanes: Lane[];
  modules: ModuleDef[];
  safety: { blocked_devices: string[]; blocked_reason: string };
  telemetry_rules: TelemetryRule[];
  workers: { id: string; name: string; code: string; initials: string; bot: string; about: string; kind?: string; zones?: string[]; languages?: string[]; may_control?: string[]; learns_from?: string; tools?: string[]; instructions?: string }[];
  pages: Record<string, string>;
  brand?: { name?: string; tagline?: string; logo?: string; logo_svg?: string; colors?: Record<string, string> };
}

const DEFAULT_SITE: SiteConfig = {
  product_name: "AI Frontline Worker",
  company: "VariPhi",
  site: { id: "site_01", name: "Main site", timezone: "Asia/Kolkata" },
  theme: {},
  lanes: [
    { id: "vms", name: "VMS" }, { id: "home_assistant", name: "Home Assistant" },
    { id: "sumi", name: "Sumi" }, { id: "people", name: "People" },
    { id: "erp", name: "ERP" }, { id: "training", name: "Model training" }
  ],
  modules: [],
  safety: { blocked_devices: ["conveyor.*", "crane.*", "power.isolation.*"], blocked_reason: "A person must do this" },
  telemetry_rules: [],
  workers: [],
  pages: {}
};

export function loadSite(path = process.env.SITE_CONFIG ?? "../../config/site.json"): SiteConfig {
  if (!existsSync(path)) return DEFAULT_SITE;
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const site: SiteConfig = { ...DEFAULT_SITE, ...raw, safety: { ...DEFAULT_SITE.safety, ...(raw.safety ?? {}) } };
  // The logo is inlined into every page, so pages stay self-contained (nothing loaded from outside).
  if (site.brand?.logo) {
    const file = join(dirname(path), site.brand.logo);
    if (existsSync(file)) site.brand = { ...site.brand, logo_svg: readFileSync(file, "utf8").replace(/<\?xml[^>]*>/, "").trim() };
  }
  return site;
}

export const env = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://afw:afw@localhost:5432/afw",
  token: process.env.EVENT_LOG_TOKEN ?? "",
  publicUrl: process.env.EVENT_LOG_PUBLIC_URL ?? "http://localhost:8080",
  workflowsDir: process.env.WORKFLOWS_DIR ?? "../../workflows",
  moduleCheckIntervalS: Number(process.env.MODULE_CHECK_INTERVAL_S ?? 60),
  brainWebhookUrl: process.env.BRAIN_WEBHOOK_URL ?? "",
  brainWebhookSecret: process.env.BRAIN_WEBHOOK_SECRET ?? "",
  signatureHeader: process.env.WEBHOOK_SIGNATURE_HEADER ?? "X-Signature-256",
  signaturePrefix: process.env.WEBHOOK_SIGNATURE_PREFIX ?? "sha256="
};
