// "Sign in with …" for integrations, instead of pasting tokens.
//
// MCP servers: the MCP authorization flow (OAuth 2.1 + PKCE). The server's sign-in service is found
// on its own, and the app registers itself there when the vendor allows it (dynamic client
// registration); otherwise the admin enters the client id/secret of an app made at the vendor.
// REST APIs (OpenAPI): the usual OAuth 2.0 authorization-code flow with PKCE, with the vendor's
// sign-in page and token address entered on the card.
// Tokens are kept encrypted in settings and renewed with the refresh token before they run out.
import { randomBytes, createHash } from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { env } from "./config.mjs";
import { CATALOG } from "./catalog.mjs";

const pending = new Map(); // state → { id, at }
const TTL = 15 * 60 * 1000;

const publicUrl = () => String(env.chatPublicUrl || "http://localhost:3000").replace(/\/+$/, "");
export const redirectUrl = () => `${publicUrl()}/oauth/callback`;
/** When this platform has a public HTTPS address, vendors that read a "client ID metadata document"
 *  (the newer way MCP sign-in identifies an app, e.g. ServiceNow, monday.com) need no app ID either. */
export const clientMetadataUrl = () => (/^https:\/\//.test(publicUrl()) ? `${publicUrl()}/oauth/client.json` : undefined);
export const clientMetadataDoc = () => ({
  client_id: clientMetadataUrl() ?? `${publicUrl()}/oauth/client.json`,
  client_name: "VariPhi AI Frontline Worker",
  client_uri: publicUrl(),
  redirect_uris: [redirectUrl()],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none"
});
const template = (c) => CATALOG.find((t) => t.id === c.template) ?? {};

function remember(id) {
  for (const [k, v] of pending) if (Date.now() - v.at > TTL) pending.delete(k);
  const state = randomBytes(18).toString("base64url");
  pending.set(state, { id, at: Date.now() });
  return state;
}
/** Which integration a returning sign-in belongs to (each state works once). */
export function takeState(state) {
  const p = pending.get(String(state ?? ""));
  pending.delete(String(state ?? ""));
  return p && Date.now() - p.at < TTL ? p.id : null;
}

async function load(ctx, id) { return { ...(((await ctx.settings.get()).oauth ?? {})[id] ?? {}) }; }
async function save(ctx, id, patch) {
  const all = { ...((await ctx.settings.get()).oauth ?? {}) };
  if (patch === null) delete all[id];
  else all[id] = { ...(all[id] ?? {}), ...patch };
  await ctx.settings.save("oauth", all, "sign-in");
}
export const signOut = (ctx, id) => save(ctx, id, null);

/** What the Integrations page shows: signed in or not, since when, until when. */
export async function status(ctx, id) {
  const s = await load(ctx, id);
  return { signed_in: !!s.tokens?.access_token, at: s.signed_in_at ?? null, expires_at: s.expires_at ?? null, can_renew: !!s.tokens?.refresh_token };
}

const expiry = (t) => (t?.expires_in ? Date.now() + Number(t.expires_in) * 1000 : null);

// ── MCP servers ──
export class McpSignIn {
  constructor(ctx, c) { this.ctx = ctx; this.c = c; this.authUrl = null; }
  get redirectUrl() { return redirectUrl(); }
  get clientMetadataUrl() { return this.c.client_id ? undefined : clientMetadataUrl(); }
  get clientMetadata() {
    return {
      client_name: "AI Frontline Worker",
      redirect_uris: [redirectUrl()],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: this.c.client_secret ? "client_secret_post" : "none",
      ...(this.c.scope ? { scope: this.c.scope } : {})
    };
  }
  state() { return remember(this.c.id); }
  async clientInformation() {
    if (this.c.client_id) return { client_id: this.c.client_id, ...(this.c.client_secret ? { client_secret: this.c.client_secret } : {}) };
    // Home Assistant names apps by their web address: this platform's own address is its app ID.
    if (template(this.c).client_id === "origin") return { client_id: `${publicUrl()}/` };
    return (await load(this.ctx, this.c.id)).client ?? undefined;
  }
  async saveClientInformation(info) { await save(this.ctx, this.c.id, { client: info }); }
  async tokens() { return (await load(this.ctx, this.c.id)).tokens ?? undefined; }
  async saveTokens(t) { await save(this.ctx, this.c.id, { tokens: t, signed_in_at: new Date().toISOString(), expires_at: expiry(t) }); }
  redirectToAuthorization(url) {
    const u = new URL(String(url));
    // Google only hands out a refresh token (so the sign-in lasts) when asked for offline access.
    if (/(^|\.)google\.com$/.test(u.hostname)) { u.searchParams.set("access_type", "offline"); u.searchParams.set("prompt", "consent"); }
    this.authUrl = String(u);
  }
  async saveCodeVerifier(v) { await save(this.ctx, this.c.id, { code_verifier: v }); }
  async codeVerifier() { return (await load(this.ctx, this.c.id)).code_verifier; }
  /** Which resource the token is for. Some servers (Zoho) give the same server two address forms,
   *  e.g. /mcp/message?key=K and /mcp/K/message; the same host is enough. */
  async validateResourceURL(serverUrl, resource) {
    if (!resource) return undefined;
    const r = new URL(resource), s = new URL(serverUrl);
    if (r.origin !== s.origin) throw new Error(`The server says its sign-in is for ${r.origin}, not ${s.origin}`);
    return r;
  }
  async invalidateCredentials(scope) {
    if (scope === "all" || scope === "tokens") await save(this.ctx, this.c.id, { tokens: null });
    if (scope === "all" || scope === "client") await save(this.ctx, this.c.id, { client: null });
    if (scope === "all" || scope === "verifier") await save(this.ctx, this.c.id, { code_verifier: null });
  }
}

// ── REST APIs (OAuth 2.0 authorization code + PKCE) ──
const b64url = (buf) => Buffer.from(buf).toString("base64url");

async function tokenCall(c, params) {
  // Most vendors take the app ID and secret in the form; some (UPS, Oracle ORDS) want them as a Basic header.
  const basic = (c.token_auth ?? template(c).defaults?.token_auth) === "basic" && c.client_secret;
  const body = new URLSearchParams({ ...(basic ? {} : { client_id: c.client_id, ...(c.client_secret ? { client_secret: c.client_secret } : {}) }), ...params });
  const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json",
    ...(basic ? { authorization: `Basic ${Buffer.from(`${c.client_id}:${c.client_secret}`).toString("base64")}` } : {}) };
  const res = await fetch(c.token_url, { method: "POST", headers, body, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { j = Object.fromEntries(new URLSearchParams(text)); }
  if (!res.ok || !j.access_token) throw new Error(`sign-in failed: ${j.error_description ?? j.error ?? `HTTP ${res.status}`}`);
  return j;
}

export const restSignIn = {
  check(c) {
    for (const k of ["authorize_url", "token_url", "client_id"]) if (!c[k]) throw Object.assign(new Error(`For sign-in, fill in: ${k.replace("_", " ")}`), { status: 422 });
  },
  async start(ctx, c) {
    this.check(c);
    const verifier = b64url(randomBytes(32));
    await save(ctx, c.id, { code_verifier: verifier });
    const u = new URL(c.authorize_url);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", c.client_id);
    u.searchParams.set("redirect_uri", redirectUrl());
    u.searchParams.set("state", remember(c.id));
    u.searchParams.set("code_challenge", b64url(createHash("sha256").update(verifier).digest()));
    u.searchParams.set("code_challenge_method", "S256");
    if (c.scope) u.searchParams.set("scope", c.scope);
    if (c.extra_params) for (const [k, v] of new URLSearchParams(c.extra_params)) u.searchParams.set(k, v);
    return String(u);
  },
  async finish(ctx, c, code) {
    const { code_verifier } = await load(ctx, c.id);
    const t = await tokenCall(c, { grant_type: "authorization_code", code, redirect_uri: redirectUrl(), code_verifier });
    await save(ctx, c.id, { tokens: t, signed_in_at: new Date().toISOString(), expires_at: expiry(t), code_verifier: null });
  },
  /** A valid access token, renewed with the refresh token when it has (almost) run out. */
  async accessToken(ctx, c) {
    const s = await load(ctx, c.id);
    if (!s.tokens?.access_token) throw new Error(`${c.name ?? c.id}: not signed in. An admin presses "Sign in" on its card.`);
    if (s.expires_at && s.expires_at - Date.now() < 60000 && s.tokens.refresh_token) {
      const t = await tokenCall(c, { grant_type: "refresh_token", refresh_token: s.tokens.refresh_token });
      const tokens = { ...t, refresh_token: t.refresh_token ?? s.tokens.refresh_token };
      await save(ctx, c.id, { tokens, expires_at: expiry(t) });
      return tokens.access_token;
    }
    return s.tokens.access_token;
  }
};

// ── App ID and secret only (OAuth client credentials): no person signs in, the app gets its own token ──
const ccCache = new Map(); // id → { token, until, key }
export async function appToken(c) {
  for (const k of ["token_url", "client_id", "client_secret"]) if (!c[k]) throw new Error(`${c.name ?? c.id}: fill in ${k.replace("_", " ")}`);
  const key = `${c.token_url}|${c.client_id}|${c.client_secret}|${c.scope ?? ""}`;
  const hit = ccCache.get(c.id);
  if (hit && hit.key === key && hit.until - Date.now() > 60000) return hit.token;
  const t = await tokenCall(c, { grant_type: "client_credentials", ...(c.scope ? { scope: c.scope } : {}) });
  ccCache.set(c.id, { key, token: t.access_token, until: Date.now() + Number(t.expires_in ?? 3600) * 1000 });
  return t.access_token;
}

/** Starts sign-in. Returns { url } to open, or { connected: true } when no sign-in page is needed. */
export async function startSignIn(ctx, c) {
  if (c.type === "openapi") return { url: await restSignIn.start(ctx, c) };
  if (c.type !== "mcp") throw Object.assign(new Error("Sign-in works for MCP links and REST APIs"), { status: 422 });
  // Pressing Sign in starts fresh: the vendor may have forgotten an earlier automatic registration,
  // and old tokens are replaced anyway.
  if (!c.client_id) await save(ctx, c.id, { client: null, tokens: null, code_verifier: null });
  else await save(ctx, c.id, { tokens: null, code_verifier: null });
  const p = new McpSignIn(ctx, c);
  let r;
  try { r = await auth(p, { serverUrl: c.url, ...(c.scope ? { scope: c.scope } : {}) }); }
  catch (e) {
    // A web page instead of the server's MCP address: the "sign-in" requests land on pages that don't exist.
    if (/Invalid OAuth error response|INVALID_URL_PATTERN|HTTP 404|HTTP 405/i.test(e?.message ?? "")) {
      const zoho = /zoho/.test(c.template ?? "");
      throw Object.assign(new Error(zoho && !/\.zohomcp\./.test(c.url ?? "")
        ? "That link is a page of the Zoho console, not your server's MCP URL. In mcp.zoho.in open your server → Connect and copy the MCP URL: it is on zohomcp.in (or zohomcp.com) and ends in /message."
        : "No sign-in was found at that address. Check that it is the server's MCP URL (from the vendor's Connect or setup page), not a web page."), { status: 422 });
    }
    if (/dynamic client registration|registration_endpoint/i.test(e?.message ?? "") && !c.client_id) {
      throw Object.assign(new Error("This vendor wants an app ID before you can sign in. Open \"App ID from the vendor\" on the card, follow its steps, then press Save & sign in again."), { status: 422 });
    }
    throw e;
  }
  return r === "REDIRECT" && p.authUrl ? { url: p.authUrl } : { connected: true };
}

/** Finishes sign-in when the vendor sends the person back with a code. */
export async function finishSignIn(ctx, c, code) {
  if (c.type === "openapi") return restSignIn.finish(ctx, c, code);
  const r = await auth(new McpSignIn(ctx, c), { serverUrl: c.url, authorizationCode: code });
  if (r !== "AUTHORIZED") throw new Error("the sign-in did not finish");
}
