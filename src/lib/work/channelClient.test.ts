import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTerminalAi } from "@/lib/ai/desktopAi";
import { channelSettings, enableTray, shareResult, type ChannelSettings } from "./channelClient";

const owner = crypto.randomUUID();
const device = { deviceId: crypto.randomUUID(), generation: 3 };
const share = { runId: crypto.randomUUID(), shareId: crypto.randomUUID(), preview: "완료" };
const saved: ChannelSettings = {
  mode: "pc", taskId: "task", alias: "납품", device, revision: 4, local: true, server: false, sharing: true,
  tasks: [], monthlyLimit: 20000, used: 7, lastSeen: null, share,
};
const signal = new AbortController().signal;
afterEach(() => { vi.unstubAllGlobals(); });

describe("work channel client", () => {
  it("sends only editable fields and the owner's revision to the server", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(saved));
    vi.stubGlobal("fetch", fetch);
    await channelSettings(owner, signal, saved);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/work-channel");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", headers: { "x-ct-owner": owner } });
    expect(JSON.parse(init.body)).toEqual({
      action: "save", revision: 4, mode: "pc", taskId: "task", alias: "납품", local: true, server: false, sharing: true,
    });
  });

  it("refuses to contact the tray without a known communication allowance", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const monthlyLimit of [0, 7, 1_000_001]) {
      await expect(enableTray(owner, { ...saved, monthlyLimit }, signal)).rejects.toThrow("한도");
    }
    await expect(enableTray(owner, { ...saved, used: saved.monthlyLimit }, signal)).rejects.toThrow("한도");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a different paired PC before sending the task alias", async () => {
    const unregister = registerTerminalAi(crypto.randomUUID(), true, 1);
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ device: { ...device, publicKey: "registered" } }))
      .mockResolvedValueOnce(Response.json({ publicKey: "different" }));
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(enableTray(owner, saved, signal)).rejects.toThrow("지정한 PC");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "identity" });
    } finally { unregister(); }
  });

  it("does not share another task, an older run or a revoked result", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const change of [{ taskId: "other" }, { share: { ...share, runId: crypto.randomUUID() } },
      { mode: "paused" }, { sharing: false }, { share: undefined }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...saved, ...change }));
      await expect(shareResult(owner, saved.taskId, share.runId, signal)).rejects.toThrow("최신 저장 결과");
    }
    expect(fetch.mock.calls.every(([url]) => url === "/api/work-channel")).toBe(true);
  });

  it("sends only share identifiers to the paired tray and never retries uncertain deliveries", async () => {
    const unregister = registerTerminalAi(crypto.randomUUID(), true, 1);
    const publicKey = crypto.randomUUID();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(Response.json({ device: { ...device, publicKey } }))
      .mockResolvedValueOnce(Response.json({ publicKey }))
      .mockResolvedValueOnce(Response.json({ state: "delivery_unknown" }));
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(shareResult(owner, saved.taskId, share.runId, signal)).resolves.toBe("delivery_unknown");
      expect(fetch).toHaveBeenCalledTimes(4);
      const [url, init] = fetch.mock.calls[3];
      expect(url).toMatch(/\/ai\/work-channel$/);
      expect(init).toMatchObject({ credentials: "omit", redirect: "error", method: "POST" });
      expect(JSON.parse(init.body)).toEqual({ action: "share", revision: 4, runId: share.runId, shareId: share.shareId });
    } finally { unregister(); }
  });
});
