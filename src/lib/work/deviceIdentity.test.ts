import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import proxy from "@/proxy";
import { GET, POST } from "@/app/api/work-devices/[...parts]/route";
import { POST as challenge } from "@/app/api/work-device/challenge/route";
import { POST as session } from "@/app/api/work-device/session/route";
import { authenticateDevice, deviceRoute, resolveIdentity } from "./deviceIdentity";
import { sha, type Data } from "./protocol";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), auth: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/config", () => ({ getSupabasePublicConfig: () => null }));
vi.mock("../supabase/server", () => ({ createAdminSupabaseClient: mocks.admin, requireSupabaseUser: mocks.auth }));

const base = "https://example.invalid/api/";
const owner = randomUUID();
const action = "work-device/runs/" + randomUUID() + "/attempts";
const runParts = action.split("/").slice(2);
const body = JSON.stringify({ seq: 1 });

function pair() {
  const keys = generateKeyPairSync("ed25519");
  return {
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    signature: (parts: unknown[]) => sign(null, Buffer.from(JSON.stringify(parts)), keys.privateKey).toString("base64url"),
  };
}

function store() {
  const devices: Data[] = [];
  const challenges = new Set<string>();
  const nonces = new Set<string>();
  function mutate(input: Data) {
    const { p_action, p_user, p_device, p_generation, p_public_key, p_digest } = input;
    if (p_action === "enroll") {
      return devices.push({ user_id: p_user, device_id: p_device, generation: devices.length + 1,
        status: "pending", public_key: p_public_key, digest: p_digest });
    }
    const row = devices.find(d => d.user_id === p_user && d.device_id === p_device && d.generation === p_generation);
    if (!row) { return 0; }
    if (p_action === "revoke") {
      row.status = "revoked";
      return p_generation;
    }
    if (p_public_key !== row.public_key) { return 0; }
    if (p_action === "confirm" && row.status === "pending" && row.digest === p_digest) {
      for (const current of devices) { current.status = "revoked"; }
      row.status = "active";
      return p_generation;
    }
    if (row.status !== "active") { return 0; }
    const key = String(p_digest);
    if (p_action === "challenge") { challenges.add(key); }
    if (p_action === "session" && !challenges.delete(key)) { return 0; }
    if (p_action === "nonce") {
      if (nonces.has(key)) { return 0; }
      nonces.add(key);
    }
    return p_generation;
  }
  const db = {
    from(table: string) {
      expect(table).toBe("work_agent_devices");
      let rows = [...devices];
      return {
        select() { return this; },
        eq(name: string, value: unknown) { rows = rows.filter(row => row[name] === value); return this; },
        limit(n: number) { return { data: rows.slice(0, n), error: null }; },
      };
    },
    rpc(name: string, data: Data) {
      expect(name).toBe("work_device_identity");
      return { data: mutate(data), error: null };
    },
  };
  return db;
}

function web(path: string, data?: Data, user = owner) {
  const headers = { "x-ct-owner": user, "Content-Type": "application/json" };
  const context = { params: Promise.resolve({ parts: path.split("/") }) };
  const url = base + "work-devices/" + path;
  return data ? POST(new Request(url, { method: "POST", body: JSON.stringify(data), headers }), context) :
    GET(new Request(url, { headers }), context);
}

function handshake(name: "challenge" | "session", data: Data) {
  const request = new Request(base + "work-device/" + name,
    { method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" } });
  return name === "challenge" ? challenge(request) : session(request);
}

async function enroll() {
  const key = pair();
  const response = await web("enroll", { publicKey: key.publicKey });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { deviceId, generation, code, challenge } = await response.json();
  expect(/^\d{6}$/.test(code)).toBe(true);
  const proof = ["enroll", owner, deviceId, generation, challenge, code];
  return { key, ref: { deviceId, generation }, proof, confirm: { generation, code, signature: key.signature(proof) } };
}

async function connect() {
  const { ref, key, confirm } = await enroll();
  expect((await web(ref.deviceId + "/confirm", confirm)).status).toBe(200);
  const { challenge } = await (await handshake("challenge", ref)).json();
  const signature = key.signature(["session", ref.deviceId, ref.generation, challenge]);
  const exchange = { ...ref, challenge, signature };
  const response = await handshake("session", exchange);
  expect(response.status).toBe(200);
  const { token } = await response.json();
  const request = (nonce = randomUUID(), time = Date.now()) => {
    const signature = key.signature(["POST", "/api/" + action, sha(body), ref.deviceId, ref.generation, time, nonce, sha(token)]);
    return new Request(base + action, { method: "POST", body, headers: {
      authorization: "Bearer " + token, "x-ct-signature": signature, "x-ct-time": String(time),
      "x-ct-nonce": nonce, "content-type": "application/json",
    } });
  };
  return { ref, request, exchange };
}

beforeEach(() => {
  vi.stubEnv("WORK_CANVAS_USERS", owner);
  vi.stubEnv("WORK_CLI_USERS", owner);
  vi.stubEnv("SESSION_ENCRYPTION_SECRET", randomBytes(32).toString("hex"));
  mocks.auth.mockResolvedValue({ ok: true, user: { id: owner } });
  mocks.admin.mockReturnValue(store());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("업무 PC 등록과 서명", () => {
  it("소유자·공개키·번호가 일치하는 서명만 한 번 확인하고 개인키는 요구하지 않는다", async () => {
    expect((await web("enroll", { publicKey: pair().publicKey }, randomUUID())).status).toBe(401);
    expect((await web("enroll", { publicKey: randomUUID() })).status).toBe(422);
    const { key, ref, proof, confirm } = await enroll();
    const path = ref.deviceId + "/confirm";
    expect((await web(path, { ...confirm, signature: pair().signature(proof) })).status).toBe(401);
    expect((await web(path, { ...confirm, code: (Number(confirm.code) + 1).toString().padStart(6, "0").slice(-6) })).status).toBe(401);
    expect((await web("current")).status).toBe(200);
    expect(await (await web("current")).json()).toEqual({ device: null });
    expect((await handshake("challenge", ref)).status).toBe(401);
    expect((await web(path, confirm)).status).toBe(200);
    expect((await web(path, confirm)).status).toBe(401);
    expect(await (await web("current")).json()).toEqual({ device: { ...ref, publicKey: key.publicKey } });
  });

  it("세션 난수와 요청 난수는 각 한 번만 소비하고 검증된 본문만 처리한다", async () => {
    const { request, exchange, ref } = await connect();
    expect((await handshake("session", exchange)).status).toBe(401);
    const nonce = randomUUID();
    const handler = vi.fn(async () => ({ ok: true }));
    const responses = await Promise.all([deviceRoute(resolveIdentity(request(nonce), runParts), handler), deviceRoute(resolveIdentity(request(nonce), runParts), handler)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 401]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ owner, ...ref }, { seq: 1 });
  });

  it("경로·메서드·시각·세션·본문·서명 변경을 차단한다", async () => {
    const { request } = await connect();
    const original = request();
    const { headers } = original;
    await expect(authenticateDevice(original, body + " ")).rejects.toMatchObject({ status: 401 });
    await expect(authenticateDevice(new Request(original.url, { headers }), body)).rejects.toMatchObject({ status: 401 });
    for (const url of [original.url + "/events", original.url + "?extra=1"]) {
      await expect(authenticateDevice(new Request(url, { method: "POST", headers }), body)).rejects.toMatchObject({ status: 401 });
    }
    for (const name of ["x-ct-signature", "x-ct-nonce", "x-ct-time", "authorization"]) {
      const modified = request();
      modified.headers.set(name, randomUUID());
      await expect(authenticateDevice(modified, body)).rejects.toMatchObject({ status: 401 });
    }
    for (const time of [Date.now() - 61_000, Date.now() + 61_000]) {
      await expect(authenticateDevice(request(randomUUID(), time), body)).rejects.toMatchObject({ status: 401 });
    }
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 901_000);
    await expect(authenticateDevice(request(), body)).rejects.toMatchObject({ status: 401 });
  });

  it("기기 교체와 허용 철회 이후에는 남은 세션을 거절하고 소유자의 해제는 허용한다", async () => {
    const first = await connect();
    const second = await connect();
    expect(second.ref.generation).toBeGreaterThan(first.ref.generation);
    await expect(authenticateDevice(first.request(), body)).rejects.toMatchObject({ status: 401 });
    await expect(authenticateDevice(second.request(), body)).resolves.toEqual({ owner, ...second.ref });
    vi.stubEnv("WORK_CLI_USERS", "");
    await expect(authenticateDevice(second.request(), body)).rejects.toMatchObject({ status: 403 });
    expect((await web("enroll", { publicKey: pair().publicKey })).status).toBe(403);
    expect((await web(second.ref.deviceId + "/revoke", { generation: second.ref.generation })).status).toBe(200);
    vi.stubEnv("WORK_CLI_USERS", owner);
    await expect(authenticateDevice(second.request(), body)).rejects.toMatchObject({ status: 401 });
  });

  it("지정한 기기 POST만 전용 인증으로 보내고 다른 경로와 메서드는 웹 로그인을 요구한다", async () => {
    const check = async (path: string, method = "POST") => (await proxy(new NextRequest(base + path, { method }))).status;
    for (const path of ["work-device/challenge", "work-device/session", action, action + "/" + randomUUID() + "/events"]) {
      expect(await check(path)).toBe(200);
      expect(await check(path, "GET")).toBe(401);
      expect(await check(path + "?extra=1")).toBe(401);
      expect(await check(path + "/other")).toBe(401);
    }
    for (const path of ["work-devices/enroll", "work-devices/current", "work-runs", "work-device/runs/invalid/attempts"]) {
      expect(await check(path)).toBe(401);
    }
  });

  it("서명한 경로와 실제 처리하는 실행 번호가 다르면 난수를 쓰기 전에 거절한다", async () => {
    const { request } = await connect();
    const nonce = randomUUID();
    const handler = vi.fn().mockResolvedValue({ ok: true });
    const wrong = [randomUUID(), "attempts"];
    expect((await deviceRoute(resolveIdentity(request(nonce), wrong), handler)).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
    expect((await deviceRoute(resolveIdentity(request(nonce), runParts), handler)).status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("웹 세션만 있는 PC 요청과 초과 본문 및 불필요한 입력을 거절한다", async () => {
    const callback = vi.fn();
    const request = new Request(base + action, { method: "POST", body, headers: { "content-type": "application/json", "x-ct-owner": owner } });
    expect((await deviceRoute(resolveIdentity(request, runParts), callback)).status).toBe(401);
    expect(callback).not.toHaveBeenCalled();
    expect((await handshake("session", { signature: randomUUID().repeat(65) })).status).toBe(413);
    expect((await handshake("challenge", { deviceId: randomUUID(), generation: 1, owner })).status).toBe(422);
  });
});
