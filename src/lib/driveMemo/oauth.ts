import "server-only";

import { randomBytes, createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import { getAuthSiteOrigin, getGoogleIntegrationCallbackUrl } from "@/lib/auth/siteOrigin";
import { encryptIntegrationCredentials, decryptIntegrationCredentials } from "@/lib/auth/integrationCrypto";
import { MemoError } from "./common";
import { authState, memoContext, memoKey, storeGrant, type MemoContext } from "./context";

const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const driveFile = "https://www.googleapis.com/auth/drive.file";
const random = () => randomBytes(32).toString("base64url");
const clientId = () => process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID!;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
export type MemoSection = "memo" | "profile" | "memory";
type Flow = Awaited<ReturnType<typeof authState>> & {
  profile?: boolean;
  section?: MemoSection;
  nonce: string;
  verifier: string;
  session: string;
  expires: number;
};

function redirect(url: URL) {
  return NextResponse.redirect(url, { status: 303, headers });
}

export function checkOrigin(req: NextRequest) {
  if (req.headers.get("origin") !== getAuthSiteOrigin(req.nextUrl.origin) ||
      req.nextUrl.origin !== getAuthSiteOrigin(req.nextUrl.origin)) {
    throw new MemoError("permission");
  }
}

export async function startMemoAuth(req: NextRequest, ctx: MemoContext, section: MemoSection = "memo") {
  const state = "memo." + random();
  const nonce = random();
  const verifier = random();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const flow: Flow = { nonce, verifier, section, session: ctx.session, expires: Date.now() + 300000, ...await authState(ctx) };
  const result = await ctx.store.set(memoKey(ctx, `flow:${ctx.session}:${state}`),
    encryptIntegrationCredentials(flow), { nx: true, ex: 300 });
  if (result !== "OK") {
    throw new MemoError("retry");
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: getGoogleIntegrationCallbackUrl(req.nextUrl.origin),
    response_type: "code",
    scope: "openid " + driveFile,
    include_granted_scopes: "false",
    access_type: "online",
    login_hint: ctx.subject,
    prompt: "consent",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return redirect(url);
}

async function exchange(ctx: MemoContext, code: string, origin: string, flow: Flow) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId(),
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      grant_type: "authorization_code",
      redirect_uri: getGoogleIntegrationCallbackUrl(origin),
      code_verifier: flow.verifier,
      code,
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    throw new MemoError("expired");
  }
  const data = await response.json();
  const scopes = new Set(String(data.scope ?? "").trim().split(/\s+/));
  if (scopes.size !== 2 || !scopes.has("openid") || !scopes.has(driveFile)) {
    throw new MemoError("scope");
  }
  if (typeof data.access_token !== "string" || !data.access_token || typeof data.id_token !== "string" ||
      !Number.isSafeInteger(data.expires_in) || data.expires_in <= 30) {
    throw new MemoError("expired");
  }
  const { payload } = await jwtVerify(data.id_token, keys, {
    algorithms: ["RS256"],
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: clientId(),
    requiredClaims: ["exp", "sub", "iat", "nonce"],
    maxTokenAge: 300,
    clockTolerance: 10,
  });
  if (payload.nonce !== flow.nonce || payload.sub !== ctx.subject ||
      (payload.azp !== undefined && payload.azp !== clientId()) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId())) {
    throw new MemoError("account");
  }
  const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${data.access_token}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!info.ok || (await info.json()).sub !== ctx.subject) {
    throw new MemoError("account");
  }
  if (flow.expires <= Date.now()) {
    throw new MemoError("expired");
  }
  await storeGrant(ctx, flow, data.access_token, Math.min(data.expires_in - 30, 3600));
}

function sectionUrl(section: MemoSection, origin: string) {
  const path = section === "memory" ? "/drive-memo/memory" : section === "profile" ? "/drive-memo/profile" : "/drive-memo";
  return new URL(path, origin);
}

export function authFailure(req: NextRequest, error: unknown, section: MemoSection = "memo") {
  const url = sectionUrl(section, getAuthSiteOrigin(req.nextUrl.origin));
  const code = error instanceof MemoError ? error.code : "unavailable";
  url.searchParams.set("error", code === "permission" ? "denied" : code);
  return redirect(url);
}

export async function finishMemoAuth(req: NextRequest) {
  let section: MemoSection = "memo";
  try {
    const { origin, searchParams } = req.nextUrl;
    const state = searchParams.get("state");
    if (origin !== getAuthSiteOrigin(origin) || !state || !/^memo\.[a-zA-Z0-9_-]{43}$/.test(state)) {
      throw new MemoError("expired");
    }
    const ctx = await memoContext();
    const raw = await ctx.store.getdel<string>(memoKey(ctx, `flow:${ctx.session}:${state}`));
    const flow = raw && decryptIntegrationCredentials<Flow>(raw);
    if (!flow || !flow.nonce || !flow.verifier || flow.session !== ctx.session || flow.expires <= Date.now()) {
      throw new MemoError("expired");
    }
    section = flow.section ?? (flow.profile === true ? "profile" : "memo");
    const current = await authState(ctx);
    if (flow.generation !== current.generation || flow.epoch !== current.epoch) {
      throw new MemoError("expired");
    }
    const code = searchParams.get("code");
    if (!code || searchParams.has("error")) {
      throw new MemoError("permission");
    }
    await exchange(ctx, code, origin, flow);
    return redirect(sectionUrl(section, origin));
  } catch (error) {
    return authFailure(req, error, section);
  }
}
