import "server-only";

import { randomUUID } from "node:crypto";
import { decryptIntegrationCredentials as open, encryptIntegrationCredentials as seal } from "@/lib/auth/integrationCrypto";
import { MemoError, signature } from "./common";
import { generationKey, getGrant, grantKey, memoKey, type MemoContext } from "./context";
import { documentOwner, MemoDrive, type DriveDocument } from "./drive";
import { isValidProfile, parseProfile, serializeProfile } from "./profile";

type Head = { owner: string; folder: string; id: string; version: string; operation: string; lease?: string };
type EmptyHead = { owner: string; folder: string; empty: true };
type Ticket = { binding: string; version: string | null; operation: string };
type Reservation = { folder: string; id: string; request: string; recovered?: boolean };

const commit = `
if redis.call("GET",KEYS[1]) ~= ARGV[1] then return -1 end
if (redis.call("GET",KEYS[4]) or "") ~= ARGV[5] then return -1 end
if redis.call("GET",KEYS[2]) ~= ARGV[2] then return 0 end
if (redis.call("GET",KEYS[3]) or "") ~= ARGV[3] then return 0 end
redis.call("SET",KEYS[3],ARGV[4])
return 1`;
const unlock = `
if redis.call("GET",KEYS[1]) == ARGV[1] then return redis.call("DEL",KEYS[1]) end
return 0`;
const restore = `
if redis.call("GET",KEYS[1]) ~= ARGV[1] then return 0 end
redis.call("SET",KEYS[1],ARGV[2])
return 1`;

function documentContext(ctx: MemoContext, kind: DriveDocument) {
  return {
    ...ctx,
    kind,
    storageOwner: documentOwner(ctx.owner, kind),
    key: (suffix: string) => memoKey(ctx, kind === "memo" ? suffix : `${kind}:${suffix}`),
  };
}

type DocumentContext = ReturnType<typeof documentContext>;

function validProfileText(text: string) {
  const profile = parseProfile(text);
  return profile && isValidProfile(profile) && serializeProfile(profile) === text;
}

async function current(ctx: DocumentContext, drive?: MemoDrive) {
  const raw = await ctx.store.get<string>(ctx.key("head"));
  if (raw === null) {
    const pending = await drive?.pendingLocation(false, true);
    if (pending?.id && pending.version) {
      const { folder, id, version } = pending;
      const marker = signature("pending", ctx.storageOwner, folder, id, version);
      const head: Head = { owner: ctx.storageOwner, folder, id, version, operation: marker };
      return { raw: "", head, version: marker };
    }
    return { raw: "", head: null, version: null };
  }
  const head = open<Head | EmptyHead>(raw);
  if (!head || head.owner !== ctx.storageOwner || !head.folder) {
    throw new MemoError("permission");
  }
  if ("empty" in head && head.empty === true) {
    return { raw, head: null, version: null, folder: head.folder };
  }
  if (!("id" in head) || !head.id || !head.version || !head.operation) {
    throw new MemoError("permission");
  }
  return { raw, head, version: signature("version", ctx.storageOwner, raw) };
}

type State = Awaited<ReturnType<typeof current>>;
type Grant = NonNullable<Awaited<ReturnType<typeof getGrant>>>;

function binding(ctx: DocumentContext, grant: Grant) {
  return signature("ticket", ctx.storageOwner, ctx.session, grant.raw);
}

async function checkAccess(ctx: DocumentContext, grant: Grant, lease?: string) {
  const [raw, generation, lock] = await Promise.all([
    ctx.store.get(grantKey(ctx)),
    ctx.store.get(generationKey(ctx)),
    lease && ctx.store.get(ctx.key("lock")),
  ]);
  if (grant.expires <= Date.now() || raw !== grant.raw || (generation ?? "") !== grant.generation) {
    throw new MemoError("expired");
  }
  if (lease && lock !== lease) {
    throw new MemoError("conflict");
  }
}

async function updateHead(ctx: DocumentContext, grant: Grant, lease: string, expected: string, next: string) {
  const result = await ctx.store.eval(commit,
    [grantKey(ctx), ctx.key("lock"), ctx.key("head"), generationKey(ctx)],
    [grant.raw, lease, expected, next, grant.generation]);
  if (result === -1) {
    throw new MemoError("expired");
  }
  if (result !== 1) {
    throw new MemoError("conflict");
  }
}

async function readText(ctx: DocumentContext, drive: MemoDrive, head: Head) {
  const { text } = await drive.readCommitted(head.folder, head.id, head.version);
  if (ctx.kind === "profile" && !validProfileText(text)) {
    throw new MemoError("conflict");
  }
  return text;
}

async function readConfirmed(ctx: DocumentContext, grant: Grant, drive: MemoDrive, state: State) {
  const { head, version } = state;
  const text = head ? await readText(ctx, drive, head) : "";
  if ((await current(ctx)).raw !== state.raw) {
    throw new MemoError("conflict");
  }
  await checkAccess(ctx, grant);
  const ticket = seal({ binding: binding(ctx, grant), version, operation: randomUUID() } satisfies Ticket);
  return { connected: true, connection: grant.connection, owner: ctx.owner, text, version, ticket };
}

export async function readMemo(session: MemoContext, kind: DriveDocument = "memo") {
  const ctx = documentContext(session, kind);
  const grant = await getGrant(ctx);
  if (!grant) {
    return { connected: false };
  }
  const drive = new MemoDrive(grant.token, ctx.owner, () => checkAccess(ctx, grant), kind);
  const state = await current(ctx, drive);
  if (state.head?.lease && await ctx.store.get(ctx.key("lock")) === state.head.lease) {
    throw new MemoError("retry");
  }
  return readConfirmed(ctx, grant, drive, state);
}

async function reserve(ctx: DocumentContext, drive: MemoDrive, state: State, operation: string, text: string) {
  const key = ctx.key("write:" + operation);
  const request = signature("request", ctx.storageOwner, operation, text);
  let raw = await ctx.store.get<string>(key);
  if (!raw) {
    const existing = state.head?.folder ?? state.folder ?? await drive.pendingFolder();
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

export async function saveMemo(session: MemoContext, input: unknown, kind: DriveDocument = "memo") {
  const ctx = documentContext(session, kind);
  const body = input as { text?: unknown; version?: unknown; ticket?: unknown } | null;
  const text = body?.text;
  if (typeof text !== "string" || !text.trim() ||
      (kind === "profile" ? text.length > 64000 || !validProfileText(text) : text.length > 16000) ||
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
  const lock = ctx.key("lock");
  const lease = randomUUID();
  const drive = new MemoDrive(grant.token, ctx.owner, () => checkAccess(ctx, grant, lease), kind);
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
    const expectedFolder = state.head?.folder ?? state.folder;
    if (expectedFolder && folder !== expectedFolder) {
      throw new MemoError("conflict");
    }
    await checkAccess(ctx, grant, lease);
    if (state.head) {
      await readText(ctx, drive, state.head);
    } else if (!recovered) {
      await drive.ensureFolder(folder);
    }
    let expected = state.raw;
    if (!state.head && !state.raw) {
      const empty = seal({ owner: ctx.storageOwner, folder, empty: true } satisfies EmptyHead);
      await updateHead(ctx, grant, lease, expected, empty);
      expected = empty;
    }
    await checkAccess(ctx, grant, lease);
    const version = await drive.write(folder, id, text);
    const next = seal({ owner: ctx.storageOwner, folder, id, version, operation: ticket.operation, lease } satisfies Head);
    await updateHead(ctx, grant, lease, expected, next);
    const confirmed = await current(ctx);
    if (confirmed.raw !== next) {
      throw new MemoError("conflict");
    }
    try {
      return await readConfirmed(ctx, grant, drive, confirmed);
    } catch (error) {
      if (error instanceof MemoError && ["permission", "conflict", "account"].includes(error.code)) {
        const previous = expected || seal(state.head);
        await ctx.store.eval(restore, [ctx.key("head")], [next, previous]);
      }
      throw error;
    }
  } finally {
    await ctx.store.eval(unlock, [lock], [lease]);
  }
}
