import "server-only";

import { randomUUID } from "node:crypto";
import { decryptIntegrationCredentials as open, encryptIntegrationCredentials as seal } from "@/lib/auth/integrationCrypto";
import { MemoError, signature } from "./common";
import { generationKey, grantKey, memoKey, type MemoContext } from "./context";
import { memoryPointer, readMemo } from "./memo";
import { consentKey, memoryState } from "./memoryConsent";
import { visibleMemories } from "./memoryDocument";
import type { MemoryItem } from "./memoryPolicy";

const purpose = "barista-web-display-v1";
type Approval = {
  purpose: string; owner: string; epoch: string; generation: string; revision: string;
  version: string | null; changedAt: number; items: { id: string; proof: string; expiresAt: number }[];
};

const change = `
if (redis.call("GET",KEYS[1]) or "") ~= ARGV[1] then return 0 end
if ARGV[3] ~= "" then
  if redis.call("GET",KEYS[2]) ~= ARGV[3] then return 0 end
  if (redis.call("GET",KEYS[3]) or "") ~= ARGV[4] then return 0 end
  if redis.call("GET",KEYS[4]) ~= ARGV[5] then return 0 end
  if redis.call("GET",KEYS[5]) ~= ARGV[6] then return 0 end
end
redis.call("SET",KEYS[1],ARGV[2])
return 1`;

function key(ctx: MemoContext) {
  return memoKey(ctx, "memory:personalization");
}

function proof(ctx: MemoContext, version: string, item: MemoryItem) {
  return signature(purpose, ctx.owner, version, JSON.stringify(item));
}

async function snapshot(ctx: MemoContext) {
  const [memory, stored, currentGeneration] = await Promise.all([
    memoryState(ctx), ctx.store.get<string>(key(ctx)), ctx.store.get<string>(generationKey(ctx)),
  ]);
  const { status, grant, raw } = memory;
  const generation = currentGeneration ?? "";
  const { owner, epoch, connection } = status;
  const approval = stored === null ? null : open<Approval>(stored);
  if (stored !== null && (!approval || approval.owner !== owner || !approval.revision || !Array.isArray(approval.items))) {
    throw new MemoError("permission");
  }
  let access = status.enabled && grant && grant.generation === generation
    ? { epoch, raw, connection: grant.connection } : null;
  let pointer;
  if (access) {
    try {
      pointer = await memoryPointer(ctx, access);
    } catch (error) {
      if (!(error instanceof MemoError && error.code === "permission")) { throw error; }
      access = null;
    }
  }
  const version = pointer?.version ?? null;
  const now = Date.now();
  const items = status.enabled && approval?.purpose === purpose && approval.epoch === epoch &&
    approval.generation === generation && (!access || (version && approval.version === version))
    ? approval.items.filter(item => item.expiresAt > now) : [];
  const revision = approval?.revision ?? "off";
  const ids = items.map(item => item.id);
  const permit = access && version && ids.length
    ? signature(purpose, ctx.session, access.connection, epoch, version, revision, ...ids) : null;
  return {
    info: { revision, version, connection, epoch, ids, external: false }, access, grant, generation,
    permit, items, stored: stored ?? "", head: pointer?.raw ?? "",
  };
}

type State = Awaited<ReturnType<typeof snapshot>>;

async function checkedItems(ctx: MemoContext, state: State) {
  const { access, info, head, stored } = state;
  if (!access || !info.version) { throw new MemoError("permission"); }
  const authorizeRead = async () => {
    const [current, pointer] = await Promise.all([
      ctx.store.get(key(ctx)), ctx.store.get(memoKey(ctx, "memory:head")),
    ]);
    if ((current ?? "") !== stored || pointer !== head || state.items.some(item => Date.now() >= item.expiresAt)) {
      throw new MemoError("conflict");
    }
  };
  const result = await readMemo(ctx, { ...access, authorizeRead });
  if (!result.connected || result.version !== info.version) { throw new MemoError("conflict"); }
  return visibleMemories(result.text, access.epoch, Date.now());
}

export async function personalizationInfo(ctx: MemoContext) {
  return (await snapshot(ctx)).info;
}

export async function configurePersonalization(ctx: MemoContext, input: {
  revision: string; epoch: string; version: string | null; connection: string | null; ids: string[];
}) {
  const state = await snapshot(ctx);
  const { info, grant, access, generation } = state;
  if (info.revision !== input.revision) { throw new MemoError("conflict"); }
  const items: Approval["items"] = [];
  if (input.ids.length) {
    if (!grant || !access || !info.version || info.connection !== input.connection ||
        info.epoch !== input.epoch || info.version !== input.version) {
      throw new MemoError("conflict");
    }
    const active = await checkedItems(ctx, state);
    for (const id of input.ids) {
      const item = active.find(row => row.id === id);
      if (!item) { throw new MemoError("permission"); }
      items.push({ id, proof: proof(ctx, info.version, item), expiresAt: item.expiresAt });
    }
  }
  const revision = randomUUID();
  const next = seal({
    purpose, owner: ctx.owner, generation, epoch: info.epoch, revision, changedAt: Date.now(), items,
    version: items.length ? info.version : null,
  } satisfies Approval);
  const changed = await ctx.store.eval(change, [
    key(ctx), grantKey(ctx), generationKey(ctx), consentKey(ctx), memoKey(ctx, "memory:head"),
  ], [state.stored, next, items.length && grant ? grant.raw : "", generation, access?.raw ?? "", state.head]);
  if (changed !== 1) { throw new MemoError("conflict"); }
  const result = await personalizationInfo(ctx);
  if (result.revision !== revision || result.ids.length !== items.length) { throw new MemoError("conflict"); }
  return result;
}

export async function beginPersonalization(ctx: MemoContext) {
  const { permit, info } = await snapshot(ctx);
  return { permit, revision: info.revision, external: false };
}

export async function applyPersonalization(ctx: MemoContext, permit: string) {
  const state = await snapshot(ctx);
  if (!permit || permit !== state.permit || !state.info.version || !state.grant) {
    throw new MemoError("permission");
  }
  const active = await checkedItems(ctx, state);
  const preferences = [];
  for (const approved of state.items) {
    const item = active.find(row => row.id === approved.id);
    if (!item || proof(ctx, state.info.version, item) !== approved.proof) {
      throw new MemoError("permission");
    }
    preferences.push({ key: item.key, value: item.value });
  }
  const current = await snapshot(ctx);
  const now = Date.now();
  const expiresAt = Math.min(state.grant.expires, ...state.items.map(item => item.expiresAt));
  if (current.permit !== permit || now >= expiresAt) { throw new MemoError("permission"); }
  return { preferences, now, expiresAt, external: false };
}
