import "server-only";

import { Redis } from "@upstash/redis";
import { requireSignedInUser, type SignedInUserContext } from "@/lib/auth/apiGuard";
import { isGoogleConfigured } from "@/lib/auth/google";
import { decryptIntegrationCredentials } from "@/lib/auth/integrationCrypto";
import { MemoError, signature } from "./common";

export type MemoContext = {
  owner: string;
  subject: string;
  session: string;
  store: Redis;
};

export type MemoGrant = { token: string; session: string; expires: number };

export function pilotEnabled() {
  return Boolean(process.env.DRIVE_MEMO_PILOT_USER_IDS?.trim());
}

async function verifiedUser(user: SignedInUserContext) {
  if (!user.ok) {
    throw new MemoError("auth");
  }
  const { data, error } = await user.supabase.auth.getClaims();
  const sid = data?.claims.session_id;
  if (error || data?.claims.sub !== user.user.id || !sid || typeof sid !== "string") {
    throw new MemoError("auth");
  }
  const identities = user.user.identities?.filter(item => item.provider === "google");
  const subject = identities?.[0]?.identity_data?.sub;
  if (identities?.length !== 1 || typeof subject !== "string" || !subject) {
    throw new MemoError("account");
  }
  return { id: user.user.id, subject, sid };
}

export async function registrationId(user: SignedInUserContext) {
  const { id, subject } = await verifiedUser(user);
  return signature("pilot", id, subject);
}

export async function memoContext(user?: SignedInUserContext): Promise<MemoContext> {
  if (!pilotEnabled()) {
    throw new MemoError("disabled");
  }
  const { id, subject, sid } = await verifiedUser(user ?? await requireSignedInUser());
  const pilots = process.env.DRIVE_MEMO_PILOT_USER_IDS?.split(",").map(value => value.trim());
  if (!pilots?.includes(id) && !pilots?.includes(signature("pilot", id, subject))) {
    throw new MemoError("disabled");
  }
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token || !isGoogleConfigured()) {
    throw new MemoError("unavailable");
  }
  const owner = signature("owner", id, subject);
  return {
    owner,
    subject,
    session: signature("session", owner, sid),
    store: new Redis({ url, token, automaticDeserialization: false, retry: false }),
  };
}

export function memoKey(ctx: MemoContext, suffix: string) {
  return `ct:drive-memo:v1:{${ctx.owner}}:${suffix}`;
}

export function grantKey(ctx: MemoContext) {
  return memoKey(ctx, `grant:${ctx.session}`);
}

export async function getGrant(ctx: MemoContext) {
  const raw = await ctx.store.get<string>(grantKey(ctx));
  if (!raw) {
    return null;
  }
  const grant = decryptIntegrationCredentials<MemoGrant>(raw);
  if (!grant?.token || grant.session !== ctx.session || !Number.isFinite(grant.expires)) {
    throw new MemoError("expired");
  }
  if (grant.expires <= Date.now()) {
    return null;
  }
  return { ...grant, raw };
}

export async function endMemoSession() {
  if (!pilotEnabled()) {
    return;
  }
  try {
    const ctx = await memoContext();
    await ctx.store.del(grantKey(ctx));
  } catch (error) {
    if (!(error instanceof MemoError && ["disabled", "account", "auth"].includes(error.code))) {
      console.warn("[drive-memo] session cleanup unavailable");
    }
  }
}
