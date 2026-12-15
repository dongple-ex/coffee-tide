export interface RegisteredPc { deviceId: string; generation: number }

export interface DeviceApproval {
  requestId: string;
  executionHash: string;
  provider: "codex_cli" | "claude_cli";
  model: string;
  accountGeneration: number;
  billingRevision: number;
  confirmUnknownRemaining: boolean;
  bytes: number;
}

export interface DeviceRunRef extends RegisteredPc { runId: string; approvalHash: string }

export function approvalText(owner: string, device: RegisteredPc, check: unknown, approval: DeviceApproval) {
  const { requestId, executionHash, provider, model, accountGeneration, billingRevision, confirmUnknownRemaining, bytes } = approval;
  return JSON.stringify(["create_document", "web", "subscription", owner, device.deviceId, device.generation,
    requestId, executionHash, provider, model, accountGeneration, billingRevision, confirmUnknownRemaining, bytes, check],
  (_, entry) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

export function isDevicePath(path: string) {
  const id = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
  return path === "/api/work-device/challenge" || path === "/api/work-device/session" ||
    ["/api/work-device/pull", "/api/work-device/result", "/api/work-device/share"].includes(path) ||
    new RegExp("^/api/work-device/runs/" + id + "/attempts(?:/" + id + "/events)?$").test(path);
}
