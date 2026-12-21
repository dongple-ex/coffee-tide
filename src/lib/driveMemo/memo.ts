import "server-only";

import { randomUUID } from "node:crypto";
import { decryptIntegrationCredentials as open, encryptIntegrationCredentials as seal } from "@/lib/auth/integrationCrypto";
import { MemoError, signature } from "./common";
import { getGrant, grantKey, memoKey, type MemoContext } from "./context";
import { MemoDrive } from "./drive";

type Head = { owner: string; folder: string; id: string; version: string; operation: string };
type Ticket = { binding: string; version: string | null; operation: string };
type Reservation = { folder: string; id: string; request: string; recovered?: boolean };

const commit = `
if redis.call("GET",KEYS[1]) ~= ARGV[1] then return -1 end
if redis.call("GET",KEYS[2]) ~= ARGV[2] then return 0 end
if (redis.call("GET",KEYS[3]) or "") ~= ARGV[3] then return 0 end
redis.call("SET",KEYS[3],ARGV[4])
return 1`;
const unlock = `
if redis.call("GET",KEYS[1]) == ARGV[1] then return redis.call("DEL",KEYS[1]) end
return 0`;

async function current(ctx: MemoContext, drive?: MemoDrive) {
  const raw = await ctx.store.get<string>(memoKey(ctx, "head"));
  if (raw === null) {
    const pending = await drive?.pendingLocation();
    if (pending?.id && pending.version) {
      const { folder, id, version } = pending;
      const marker = signature("pending", ctx.owner, folder, id, version);
      const head: Head = { owner: ctx.owner, folder, id, version, operation: marker };
      return { raw: "", head, version: marker };
    }
    return { raw: "", head: null, version: null };
  }
  const head = open<Head>(raw);
  if (!head || head.owner !== ctx.owner || !head.folder || !head.id || !head.version || !head.operation) {
    throw new MemoError("permission");
  }
  return { raw, head, version: signature("version", ctx.owner, raw) };
}

type State = Awaited<ReturnType<typeof current>>;
type Grant = NonNullable<Awaited<ReturnType<typeof getGrant>>>;

function binding(ctx: MemoContext, grant: Grant) {
  return signature("ticket", ctx.owner, ctx.session, grant.raw);
}

async function readConfirmed(ctx: MemoContext, grant: Grant, drive: MemoDrive, state: State) {
  const { head, version } = state;
  const text = head ? (await drive.readCommitted(head.folder, head.id, head.version)).text : "";
  if (grant.expires <= Date.now() || await ctx.store.get(grantKey(ctx)) !== grant.raw) {
    throw new MemoError("expired");
  }
  if ((await current(ctx)).raw !== state.raw) {
    throw new MemoError("conflict");
  }
  const ticket = seal({ binding: binding(ctx, grant), version, operation: randomUUID() } satisfies Ticket);
  return { connected: true, owner: ctx.owner, text, version, ticket };
}

export async function readMemo(ctx: MemoContext) {
  const grant = await getGrant(ctx);
  if (!grant) {
    return { connected: false };
  }
  const drive = new MemoDrive(grant.token, ctx.owner);
  return readConfirmed(ctx, grant, drive, await current(ctx, drive));
}

async function reserve(ctx: MemoContext, drive: MemoDrive, state: State, operation: string, text: string) {
  const key = memoKey(ctx, "write:" + operation);
  const request = signature("request", ctx.owner, operation, text);
  let raw = await ctx.store.get<string>(key);
  if (!raw) {
    const existing = state.head?.folder ?? await drive.pendingFolder();
    const [id, folder] = await drive.allocate(existing ? 1 : 2);
    const candidate = seal({ id, folder: existing ?? folder, request, recovered: !!existing } satisfies Reservation);
    const created = await ctx.store.set(key, candidate, { nx: true, ex: 3700 });
    raw = created === "OK" ? candidate : await ctx.store.get<string>(key);
  }
  const reservation = raw && open<Reservation>(raw);
  if (!reservation || reservation.request !== request || !reservation.id || !reservation.folder) {
    throw new MemoError("conflict");
  }
  return reservation;
}

export async function saveMemo(ctx: MemoContext, input: unknown) {
  const body = input as { text?: unknown; version?: unknown; ticket?: unknown } | null;
  const text = body?.text;
  if (typeof text !== "string" || !text.trim() || text.length > 16000 ||
      Buffer.from(text).toString("utf8") !== text || typeof body?.ticket !== "string" || body.ticket.length > 1024) {
    throw new MemoError("invalid");
  }
  const grant = await getGrant(ctx);
  const ticket = open<Ticket>(body.ticket);
  if (!grant || !ticket?.operation || ticket.binding !== binding(ctx, grant)) {
    throw new MemoError("expired");
  }
  if (ticket.version !== body.version) {
    throw new MemoError("conflict");
  }
  const drive = new MemoDrive(grant.token, ctx.owner);
  const lock = memoKey(ctx, "lock");
  const lease = randomUUID();
  if (await ctx.store.set(lock, lease, { nx: true, ex: 90 }) !== "OK") {
    throw new MemoError("retry");
  }
  try {
    const state = await current(ctx, ticket.version ? drive : undefined);
    if (state.head?.operation === ticket.operation) {
      const saved = await readConfirmed(ctx, grant, drive, state);
      if (saved.text !== text) {
        throw new MemoError("conflict");
      }
      return saved;
    }
    if (state.version !== ticket.version) {
      throw new MemoError("conflict");
    }
    const { folder, id, recovered } = await reserve(ctx, drive, state, ticket.operation, text);
    if (state.head) {
      await drive.readCommitted(folder, state.head.id, state.head.version);
    } else if (!recovered) {
      await drive.ensureFolder(folder);
    }
    if (await ctx.store.get(grantKey(ctx)) !== grant.raw || grant.expires <= Date.now()) {
      throw new MemoError("expired");
    }
    const version = await drive.write(folder, id, text);
    const next = seal({ owner: ctx.owner, folder, id, version, operation: ticket.operation } satisfies Head);
    const result = await ctx.store.eval(commit, [grantKey(ctx), lock, memoKey(ctx, "head")],
      [grant.raw, lease, state.raw, next]);
    if (result === -1) {
      throw new MemoError("expired");
    }
    if (result !== 1) {
      throw new MemoError("conflict");
    }
    const confirmed = await current(ctx);
    if (confirmed.raw !== next) {
      throw new MemoError("conflict");
    }
    return await readConfirmed(ctx, grant, drive, confirmed);
  } finally {
    await ctx.store.eval(unlock, [lock], [lease]);
  }
}
