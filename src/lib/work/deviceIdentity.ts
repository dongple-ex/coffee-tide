import "server-only";
import { createPublicKey, randomBytes, randomInt, randomUUID, verify as verifySignature } from "node:crypto";
import { localDraftEnabled } from "./agents";
import { channelAuth } from "./channel";
import { isDevicePath } from "./devicePlan";
import { ensure, exact, integer, sha, signed, verify, WorkError, type Data } from "./protocol";
import { adminClient, available } from "./store";

export interface DeviceIdentity {
  owner: string;
  deviceId: string;
  generation: number;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const windowMs = 60_000;

function authenticated(ok: unknown): asserts ok {
  ensure(ok, 401, "DEVICE_AUTH_REQUIRED", "등록한 PC의 연결 상태와 시각을 확인해 주세요.");
}

function enabled(owner: string) {
  ensure(localDraftEnabled(owner), 403, "WORK_CLI_DISABLED", "이 계정에서는 업무용 PC 작성을 사용할 수 없습니다.");
}

function deviceRef(deviceId: unknown, revision: unknown) {
  ensure(typeof deviceId === "string" && uuid.test(deviceId));
  const generation = integer(revision);
  ensure(generation <= 2_147_483_647);
  return { deviceId, generation };
}

function readKey(value: unknown) {
  ensure(typeof value === "string" && /^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{43}$/.test(value));
  const der = Buffer.from(value, "base64url");
  ensure(der.toString("base64url") === value);
  try {
    return createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    throw new WorkError(422, "INVALID_PUBLIC_KEY", "등록할 PC의 공개키를 확인해 주세요.");
  }
}

function checkSignature(key: string, signature: unknown, message: unknown[]) {
  authenticated(typeof signature === "string" && /^[A-Za-z0-9_-]{86}$/.test(signature));
  const bytes = Buffer.from(signature, "base64url");
  authenticated(bytes.toString("base64url") === signature &&
    verifySignature(null, Buffer.from(JSON.stringify(message)), readKey(key), bytes));
}

type Action = "enroll" | "confirm" | "revoke" | "challenge" | "session" | "nonce";

async function change(action: Action, device: DeviceIdentity, publicKey: string | null, digest?: string, until?: number) {
  const generation = available(await adminClient().rpc("work_device_identity", {
    p_action: action, p_user: device.owner, p_device: device.deviceId, p_generation: device.generation,
    p_public_key: publicKey, p_digest: digest ?? null, p_until: until ? new Date(until).toISOString() : null,
  }));
  if (action === "challenge" && !generation) {
    throw new WorkError(429, "DEVICE_CHALLENGE_LIMIT", "PC 연결을 확인한 뒤 잠시 후 다시 시도해 주세요.");
  }
  authenticated(Number.isSafeInteger(generation) && generation > 0 && (action === "enroll" || generation === device.generation));
  return generation as number;
}

async function registered(deviceId: unknown, generation: unknown, pendingOwner?: string) {
  const ref = deviceRef(deviceId, generation);
  let query = adminClient().from("work_agent_devices").select("user_id,public_key")
    .eq("device_id", ref.deviceId).eq("generation", ref.generation).eq("status", pendingOwner ? "pending" : "active");
  if (pendingOwner) { query = query.eq("user_id", pendingOwner); }
  const [row] = available(await query.limit(1));
  authenticated(row && typeof row.user_id === "string" && typeof row.public_key === "string");
  enabled(row.user_id);
  return { ...ref, owner: row.user_id as string, publicKey: row.public_key as string };
}

function enrollment(owner: string, deviceId: string, code: string) {
  const digest = sha(signed(owner, "device-enrollment", { deviceId, code }));
  return { challenge: Buffer.from(digest, "hex").toString("base64url"), hash: sha(digest) };
}

export async function currentDevice(owner: string, input: Data) {
  exact(input, []);
  const [row] = available(await adminClient().from("work_agent_devices").select("device_id,generation,public_key")
    .eq("user_id", owner).eq("status", "active").limit(1));
  return { device: row ? { deviceId: row.device_id, generation: row.generation, publicKey: row.public_key } : null };
}

export async function manageDevice(owner: string, parts: string[], input: Data) {
  if (parts.length === 1 && parts[0] === "enroll") {
    enabled(owner);
    const { publicKey } = exact(input, ["publicKey"]);
    const key = readKey(publicKey).export({ type: "spki", format: "der" }).toString("base64url");
    const deviceId = randomUUID();
    const code = randomInt(1_000_000).toString().padStart(6, "0");
    const { challenge, hash } = enrollment(owner, deviceId, code);
    const generation = await change("enroll", { owner, deviceId, generation: 0 }, key, hash);
    return { deviceId, generation, challenge, code };
  }
  ensure(parts.length === 2 && ["revoke", "confirm"].includes(parts[1]), 404, "NOT_FOUND", "PC 관리 경로를 확인해 주세요.");
  if (parts[1] === "revoke") {
    exact(input, ["generation"]);
    await change("revoke", { ...deviceRef(parts[0], input.generation), owner }, null);
    return { revoked: true };
  }
  const { generation, code, signature } = exact(input, ["generation", "code", "signature"]);
  ensure(typeof code === "string" && /^\d{6}$/.test(code));
  const device = await registered(parts[0], generation, owner);
  const { challenge, hash } = enrollment(owner, device.deviceId, code);
  checkSignature(device.publicKey, signature, ["enroll", owner, device.deviceId, device.generation, challenge, code]);
  await change("confirm", device, device.publicKey, hash);
  return { deviceId: device.deviceId, generation: device.generation };
}

async function issue(action: "challenge" | "session", device: DeviceIdentity & { publicKey: string }, input: Data) {
  const { deviceId, generation } = device;
  const { challenge, signature } = input;
  if (action === "challenge") {
    const nonce = randomBytes(32).toString("base64url");
    await change(action, device, device.publicKey, sha(nonce));
    return { challenge: nonce };
  }
  authenticated(typeof challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(challenge));
  checkSignature(device.publicKey, signature, ["session", deviceId, generation, challenge]);
  const token = signed("work-device", "session", { deviceId, generation, expires: Date.now() + 15 * windowMs, id: randomUUID() });
  await change(action, device, device.publicKey, sha(challenge));
  return { token };
}

export async function authenticateDevice(request: Request, rawBody: string): Promise<DeviceIdentity> {
  const { pathname, search } = new URL(request.url);
  const headers = request.headers;
  const token = headers.get("authorization")?.match(/^Bearer ([\w.-]{1,1024})$/)?.[1];
  const stamp = headers.get("x-ct-time") ?? "";
  const time = Number(stamp);
  const nonce = headers.get("x-ct-nonce") ?? "";
  const now = Date.now();
  authenticated(request.method === "POST" && !search && pathname.startsWith("/api/work-device/") && token &&
    /^\d{13}$/.test(stamp) && Math.abs(time - now) < windowMs && uuid.test(nonce));
  let claims: Data;
  try {
    claims = verify("work-device", "session", token);
  } catch (error) {
    if (!(error instanceof WorkError) || error.status !== 403) { throw error; }
    throw new WorkError(401, "DEVICE_AUTH_REQUIRED", "등록한 PC로 다시 연결해 주세요.");
  }
  const { deviceId, generation, expires } = claims;
  authenticated(typeof expires === "number" && expires > now);
  const device = await registered(deviceId, generation);
  checkSignature(device.publicKey, headers.get("x-ct-signature"),
    ["POST", pathname, sha(rawBody), deviceId, generation, time, nonce, sha(token)]);
  await change("nonce", device, device.publicKey, sha(nonce), Math.min(time + windowMs, expires));
  return { owner: device.owner, deviceId: device.deviceId, generation: device.generation };
}

type Handler = (device: DeviceIdentity, body: Data) => Promise<unknown>;

export async function resolveIdentity(request: Request, target: "challenge" | "session" | string[] | { channel: "pull" | "result" | "share" }) {
  const limit = typeof target === "string" ? 2_048 : 262_144;
  const url = new URL(request.url);
  ensure(request.method === "POST" && !url.search && request.headers.get("content-type")?.split(";")[0] === "application/json" &&
    isDevicePath(url.pathname) && url.pathname === "/api/work-device/" +
      (typeof target === "string" ? target : Array.isArray(target) ? "runs/" + target.join("/") : target.channel), 400, "INVALID_BODY", "PC 요청 형식을 확인해 주세요.");
  const tooLarge = new WorkError(413, "INPUT_TOO_LARGE", "PC 요청 크기를 줄여 주세요.");
  if (Number(request.headers.get("content-length")) > limit) { throw tooLarge; }
  const reader = request.body?.getReader();
  ensure(reader);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) { break; }
    size += value.length;
    if (size > limit) { await reader.cancel(); throw tooLarge; }
    chunks.push(value);
  }
  let raw: string;
  let input: unknown;
  try {
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    input = JSON.parse(raw);
  } catch {
    throw new WorkError(400, "INVALID_BODY", "PC 요청 본문을 확인해 주세요.");
  }
  ensure(input && typeof input === "object" && !Array.isArray(input));
  const body = input as Data;
  if (typeof target === "string") {
    const fields = ["deviceId", "generation"];
    const { deviceId, generation } = exact(body, target === "challenge" ? fields : [...fields, "challenge", "signature"]);
    const device = await registered(deviceId, generation);
    if (request.headers.get("x-ct-channel") === "1") { await channelAuth(device); }
    return { kind: target, device, body };
  }
  return { kind: "run" as const, device: await authenticateDevice(request, raw), body };
}

export async function deviceRoute(identity: ReturnType<typeof resolveIdentity>, handler?: Handler) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const auth = await identity;
    if (auth.kind === "run") {
      ensure(handler, 404, "NOT_FOUND", "기기 요청 경로를 확인해 주세요.");
      return Response.json(await handler(auth.device, auth.body), { headers });
    }
    return Response.json(await issue(auth.kind, auth.device, auth.body), { headers });
  } catch (error) {
    const issue = error instanceof WorkError ? error : new WorkError(503, "UNAVAILABLE", "PC 연결을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.");
    return Response.json({ code: issue.code, error: issue.message, retryable: issue.retryable }, { status: issue.status, headers });
  }
}
