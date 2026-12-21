import "server-only";

import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import { requireSignedInUser, type SignedInUserContext } from "@/lib/auth/apiGuard";
import { isGoogleConfigured } from "@/lib/auth/google";
import { decryptIntegrationCredentials, encryptIntegrationCredentials } from "@/lib/auth/integrationCrypto";
import { MemoError, signature } from "./common";

export type MemoContext = {
  account: string;
  owner: string;
  subject: string;
  session: string;
  store: Redis;
};

type MemoGrant = { token: string; session: string; expires: number; generation?: string };
type AuthState = { generation: string; epoch: string };

const bindIdentity = `
local account = redis.call("GET",KEYS[1])
local subject = redis.call("GET",KEYS[2])
if (account and account ~= ARGV[1]) or (subject and subject ~= ARGV[1]) then return -1 end
if not account then redis.call("SET",KEYS[1],ARGV[1]) end
if not subject then redis.call("SET",KEYS[2],ARGV[1]) end`;

const verify = `
if redis.call("GET",KEYS[3]) ~= ARGV[2] then return 0 end
if (redis.call("GET",KEYS[4]) or "") ~= ARGV[3] then return 0 end
${bindIdentity}
return 1`;

const connect = `
if (redis.call("GET",KEYS[4]) or "") ~= ARGV[3] then return 0 end
if (redis.call("GET",KEYS[5]) or "") ~= ARGV[4] then return 0 end
${bindIdentity}
if ARGV[5] ~= ARGV[3] then redis.call("SET",KEYS[4],ARGV[5]) end
redis.call("SET",KEYS[5],ARGV[6],"EX",900)
redis.call("SET",KEYS[3],ARGV[2],"EX",ARGV[7])
return 1`;

const disconnect = `
if (redis.call("GET",KEYS[1]) or "") ~= ARGV[1] then return 0 end
if redis.call("GET",KEYS[2]) ~= ARGV[2] then return 0 end
redis.call("SET",KEYS[1],ARGV[3])
redis.call("DEL",KEYS[2])
return 1`;

const logout = `
redis.call("SET",KEYS[1],ARGV[1],"EX",900)
redis.call("DEL",KEYS[2])
return 1`;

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
    account: signature("account", id),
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

export function generationKey(ctx: MemoContext) {
  return memoKey(ctx, "generation");
}

function epochKey(ctx: MemoContext) {
  return memoKey(ctx, `epoch:${ctx.session}`);
}

function identityKeys(ctx: MemoContext) {
  const prefix = "ct:drive-memo:v1:{identity}:";
  return [
    prefix + "account:" + ctx.account, prefix + "subject:" + signature("subject", ctx.subject),
    grantKey(ctx), generationKey(ctx),
  ];
}

export async function authState(ctx: MemoContext): Promise<AuthState> {
  const [generation, epoch] = await Promise.all([
    ctx.store.get<string>(generationKey(ctx)), ctx.store.getex<string>(epochKey(ctx), { ex: 900 }),
  ]);
  return { generation: generation ?? "", epoch: epoch ?? "" };
}

export async function isMemoPaused(ctx: MemoContext) {
  return (await ctx.store.get<string>(generationKey(ctx)))?.startsWith("paused:") ?? false;
}

export async function storeGrant(ctx: MemoContext, state: AuthState, token: string, ttl: number) {
  const generation = state.generation.startsWith("paused:") ? randomUUID() : state.generation;
  const grant: MemoGrant = { token, generation, session: ctx.session, expires: Date.now() + ttl * 1000 };
  const result = await ctx.store.eval(connect, [...identityKeys(ctx), epochKey(ctx)],
    [ctx.owner, encryptIntegrationCredentials(grant), state.generation, state.epoch, generation, randomUUID(), ttl]);
  if (result === -1) {
    throw new MemoError("account");
  }
  if (result !== 1) {
    throw new MemoError("expired");
  }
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
  const generation = grant.generation ?? "";
  if (grant.expires <= Date.now() || generation.startsWith("paused:")) {
    return null;
  }
  const result = await ctx.store.eval(verify, identityKeys(ctx), [ctx.owner, raw, generation]);
  if (result === -1) {
    throw new MemoError("account");
  }
  if (result !== 1) {
    return null;
  }
  return { ...grant, raw, generation, connection: signature("connection", ctx.owner, ctx.session, raw) };
}

export async function disconnectMemo(ctx: MemoContext, owner: string, connection: string) {
  if (ctx.owner !== owner) {
    throw new MemoError("account");
  }
  const grant = await getGrant(ctx);
  if (!grant || grant.connection !== connection) {
    throw new MemoError("expired");
  }
  const result = await ctx.store.eval(disconnect, [generationKey(ctx), grantKey(ctx)],
    [grant.generation, grant.raw, "paused:" + randomUUID()]);
  if (result !== 1) {
    throw new MemoError("expired");
  }
}

export async function endMemoSession() {
  if (!pilotEnabled()) {
    return;
  }
  try {
    const ctx = await memoContext();
    await ctx.store.eval(logout, [epochKey(ctx), grantKey(ctx)], [randomUUID()]);
  } catch (error) {
    if (!(error instanceof MemoError && ["disabled", "account", "auth"].includes(error.code))) {
      console.warn("[drive-memo] session cleanup unavailable");
    }
  }
}
