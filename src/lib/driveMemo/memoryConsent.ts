import "server-only";

import { randomUUID } from "node:crypto";
import { decryptIntegrationCredentials as open, encryptIntegrationCredentials as seal } from "@/lib/auth/integrationCrypto";
import { MemoError } from "./common";
import { generationKey, getGrant, grantKey, memoKey, type MemoContext } from "./context";

const policy = "direct-preference-v1";
type Consent = { owner: string; enabled: boolean; epoch: string; policy: string; changedAt: number };
type Grant = NonNullable<Awaited<ReturnType<typeof getGrant>>>;
export type MemoryAccess = {
  epoch: string; raw: string; connection: string;
  authorizeRead?: () => Promise<void>;
};

const change = `
if (redis.call("GET",KEYS[1]) or "") ~= ARGV[1] then return 0 end
if ARGV[3] ~= "" then
  if redis.call("GET",KEYS[2]) ~= ARGV[3] then return -1 end
  if (redis.call("GET",KEYS[3]) or "") ~= ARGV[4] then return -1 end
end
redis.call("SET",KEYS[1],ARGV[2])
return 1`;

export function consentKey(ctx: MemoContext) {
  return memoKey(ctx, "memory:consent");
}

export async function memoryState(ctx: MemoContext) {
  const [stored, grant] = await Promise.all([ctx.store.get<string>(consentKey(ctx)), getGrant(ctx)]);
  const consent = stored === null ? null : open<Consent>(stored);
  if (stored !== null && (!consent || consent.owner !== ctx.owner || !consent.epoch ||
      typeof consent.enabled !== "boolean" || !Number.isSafeInteger(consent.changedAt))) {
    throw new MemoError("permission");
  }
  const status = {
    owner: ctx.owner, connected: !!grant, connection: grant?.connection ?? null,
    enabled: consent?.policy === policy && consent.enabled, epoch: consent?.epoch ?? "off",
  };
  return { status, grant, raw: stored ?? "" };
}

export async function changeConsent(ctx: MemoContext, previous: string, grant: Grant | null, enabled: boolean) {
  if (enabled && !grant) { throw new MemoError("expired"); }
  const epoch = randomUUID();
  const next = seal({ owner: ctx.owner, enabled, epoch, policy, changedAt: Date.now() } satisfies Consent);
  const proof = enabled && grant ? [grant.raw, grant.generation] : ["", ""];
  const result = await ctx.store.eval(change, [consentKey(ctx), grantKey(ctx), generationKey(ctx)],
    [previous, next, ...proof]);
  if (result === -1) { throw new MemoError("expired"); }
  if (result !== 1) { throw new MemoError("conflict"); }
  return { owner: ctx.owner, connected: !!grant, connection: grant?.connection ?? null, enabled, epoch };
}
