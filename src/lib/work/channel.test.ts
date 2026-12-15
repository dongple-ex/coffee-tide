import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("../telegram/store", () => ({ telegramDb: () => ({ rpc }) }));
vi.mock("../telegram/config", () => ({ telegramConfig: () => ({ token: randomUUID() }) }));
import { channelSettings, formatChannelReply, handleChannelDevice, parseChannelMessage } from "./channel";
import { sendChannelMessage } from "../telegram/sender";

const device = { owner: randomUUID(), deviceId: randomUUID(), generation: 1 };
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("Telegram rules-only work channel", () => {
  it("accepts only predefined queries and keeps unsupported commands out of general chat", () => {
    expect(parseChannelMessage("/pc 납품 남은 일")).toEqual({ plain: false, kind: "open", alias: "납품" });
    expect(parseChannelMessage("최종 변경 시각")).toEqual({ kind: "changed", plain: true });
    expect(parseChannelMessage("완료 건수")).toMatchObject({ kind: "done", plain: true });
    for (const input of ["/pcai 작성", "/pcok", "/pc 납품 다른 질문", "/pc 오늘\n남은 일"]) {
      expect(parseChannelMessage(input)).toMatchObject({ plain: false, kind: "help" });
    }
  });
  it("distinguishes a missing source and zero and never publishes a supplied path", () => {
    const result = formatChannelReply({ kind: "open", pcCount: null, serverCount: 0, pcAllowed: true, serverAllowed: true, path: "hidden" });
    expect(result).toContain("서버 0건 · PC 확인 불가");
    expect(result).not.toContain("hidden");
    expect(formatChannelReply({ kind: "done", pcAllowed: false, pcCount: 913 })).not.toContain("913");
  });
  it("does not accept a device-controlled recipient, preview, generation or raw content", async () => {
    for (const extra of [{ chat: "outside" }, { preview: "body" }, { generation: 2 }]) {
      await expect(handleChannelDevice("share", device, {
        revision: 1, runId: randomUUID(), shareId: randomUUID(), ...extra,
      })).rejects.toMatchObject({ status: 422 });
    }
    await expect(handleChannelDevice("result", device, { id: randomUUID(), count: 1, changedAt: null, revision: 1, raw: "text" }))
      .rejects.toMatchObject({ status: 422 });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("fails closed without a separately allowed account and a verified communication cap", async () => {
    for (const name of ["WORK_CLI_USERS", "WORK_CANVAS_USERS"]) { vi.stubEnv(name, device.owner); }
    vi.stubEnv("WORK_CHANNEL_USERS", "");
    vi.stubEnv("WORK_CHANNEL_MONTHLY_LIMIT", "");
    rpc.mockResolvedValue({ data: { mode: "server" } });
    await channelSettings(device.owner, { action: "status" });
    expect(rpc).toHaveBeenCalledWith("work_channel", { p_op: "status", p_data: expect.objectContaining({ monthlyLimit: 0, enabledUsers: [] }) });
  });
  it("requires a receipt in exactly the requested chat", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const result of [null, {}, { message_id: 1, chat: { id: 42 } }]) {
      fetcher.mockResolvedValueOnce(Response.json({ ok: true, result }));
      await expect(sendChannelMessage("15", "test")).rejects.toThrow();
    }
    fetcher.mockResolvedValueOnce(Response.json({ ok: true, result: { chat: { id: 15 }, message_id: 12 } }));
    await expect(sendChannelMessage("15", "test")).resolves.toBe(12);
  });
  it("defers only an explicit rate rejection until the server permits a retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      ok: false, error_code: 429, parameters: { retry_after: 15 },
    }, { status: 429 })));
    const input = { revision: 1, runId: randomUUID(), shareId: randomUUID() };
    rpc.mockResolvedValueOnce({ data: { state: "ready", id: input.shareId } })
      .mockResolvedValueOnce({ data: { state: "sending", acquired: true, kind: "share", chat: "15", preview: "test" } })
      .mockResolvedValueOnce({ data: { state: "ready" } });
    expect(await handleChannelDevice("share", device, input)).toEqual({ state: "ready" });
    expect(rpc).toHaveBeenCalledWith("work_channel", { p_op: "defer", p_data: expect.objectContaining({ seconds: 15 }) });
  });
  it("marks ambiguous sends unknown and never resends a claimed delivery", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("lost response"));
    vi.stubGlobal("fetch", fetcher);
    const input = { revision: 1, runId: randomUUID(), shareId: randomUUID() };
    const ready = { data: { state: "ready", id: input.shareId } };
    rpc.mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ data: { state: "sending", acquired: true, kind: "share", chat: "15", preview: "test" } })
      .mockResolvedValueOnce({ data: { ok: true } })
      .mockResolvedValueOnce(ready).mockResolvedValueOnce({ data: { state: "delivery_unknown" } });
    for (let n = 0; n < 2; n++) {
      expect(await handleChannelDevice("share", device, input)).toEqual({ state: "delivery_unknown" });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("work_channel", { p_op: "finish", p_data: expect.objectContaining({ state: "delivery_unknown" }) });
  });
});
