import { createHmac } from "node:crypto";
import { env } from "./config.js";

export function sign(body: string, secret: string, prefix = env.signaturePrefix): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex");
}

/** Posts a signed JSON body to the brain's webhook routine. Never throws. */
export async function wakeBrain(payload: unknown): Promise<{ sent: boolean; status?: number; error?: string }> {
  if (!env.brainWebhookUrl) return { sent: false, error: "BRAIN_WEBHOOK_URL not set" };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (env.brainWebhookSecret) headers[env.signatureHeader] = sign(body, env.brainWebhookSecret);
  try {
    const res = await fetch(env.brainWebhookUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(5000) });
    return { sent: res.ok, status: res.status };
  } catch (e: any) {
    return { sent: false, error: e.message };
  }
}
