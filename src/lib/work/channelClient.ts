import { terminalWorkChannel, terminalWorkDevice } from "@/lib/ai/desktopAi";
import { workRequest } from "./client";
import { isDeviceId, type RegisteredPc } from "./devicePlan";

export interface ChannelFields {
  taskId: string;
  alias: string;
  local: boolean;
  server: boolean;
  sharing: boolean;
}

export interface ChannelSettings extends ChannelFields {
  mode: "server" | "pc" | "paused";
  revision: number;
  device: RegisteredPc | null;
  tasks: { id: string; title: string }[];
  monthlyLimit: number;
  used: number;
  lastSeen: string | null;
  share?: { runId: string; shareId: string; preview: string };
  delivery?: string;
}

export interface TrayStatus {
  enabled: boolean;
  revision?: number;
  warning?: boolean;
  used?: number;
  lastSeen?: string;
}

export function channelFields({ taskId, alias, server, local, sharing }: ChannelFields) {
  return { taskId, alias, server, local, sharing };
}

export async function channelSettings(owner: string, signal: AbortSignal,
  change?: ChannelFields & Pick<ChannelSettings, "mode" | "revision">) {
  const body = change ? { action: "save", revision: change.revision, mode: change.mode, ...channelFields(change) } : { action: "status" };
  const data = await workRequest<ChannelSettings>(owner, "/api/work-channel", { method: "POST", body, signal });
  signal.throwIfAborted();
  if (!data || !["pc", "paused", "server"].includes(data.mode) || !Number.isSafeInteger(data.revision) ||
    !Number.isSafeInteger(data.monthlyLimit) || !Number.isSafeInteger(data.used) || !Array.isArray(data.tasks) ||
    typeof data.taskId !== "string" || typeof data.alias !== "string" ||
    ![data.local, data.server, data.sharing].every(flag => typeof flag === "boolean")) {
    throw new Error("Telegram 수신 설정을 확인할 수 없습니다.");
  }
  return data;
}

async function checkPc(owner: string, settings: ChannelSettings, signal: AbortSignal) {
  const { device } = settings;
  if (settings.mode !== "pc" || !device || !isDeviceId(device.deviceId) ||
    !Number.isSafeInteger(device.generation) || device.generation < 1 || settings.revision < 1 ||
    settings.monthlyLimit < 8 || settings.monthlyLimit > 1_000_000 || settings.used >= settings.monthlyLimit) {
    throw new Error("등록 PC와 Telegram 수신 한도를 확인해 주세요.");
  }
  const current = await workRequest<{ device: (RegisteredPc & { publicKey: string }) | null }>(owner,
    "/api/work-devices/current", { signal });
  signal.throwIfAborted();
  if (!current.device?.publicKey || current.device.deviceId !== device.deviceId || current.device.generation !== device.generation) {
    throw new Error("등록 PC가 바뀌었습니다. 수신 설정을 다시 확인해 주세요.");
  }
  const local = await terminalWorkDevice<{ publicKey: string }>({ action: "identity" }, signal);
  if (local.publicKey !== current.device.publicKey) { throw new Error("지정한 PC에서 데스크톱 앱을 연결해 주세요."); }
  return device;
}

export async function enableTray(owner: string, settings: ChannelSettings, signal: AbortSignal) {
  const { deviceId, generation } = await checkPc(owner, settings, signal);
  const { alias, revision, monthlyLimit, local } = settings;
  const result = await terminalWorkChannel<TrayStatus>({ action: "enable", deviceId, generation, alias, revision, monthlyLimit, local }, signal);
  if (!result?.enabled || result.revision !== revision) { throw new Error("트레이에서 수신을 승인했는지 확인해 주세요."); }
  return result;
}

export function canShare(settings: ChannelSettings, taskId: string, runId: string) {
  const { share } = settings;
  return settings.mode === "pc" && settings.sharing && settings.taskId === taskId && share?.runId === runId &&
    isDeviceId(share.shareId) && typeof share.preview === "string" && Boolean(share.preview.trim());
}

export const deliveryLabels: Record<string, string> = {
  ready: "전송 대기 중입니다. 다음 수신 때 기한과 권한을 다시 확인합니다.",
  sent: "Telegram이 메시지를 접수했습니다.",
  sending: "전송 중입니다. 상태를 다시 확인해 주세요.",
  failed: "전송하지 못했습니다. 개인 채팅 연결을 확인해 주세요.",
  cancelled: "공유를 취소했습니다.",
  delivery_unknown: "전달 미확인 · 중복을 막기 위해 자동으로 다시 보내지 않습니다.",
};

export async function shareResult(owner: string, taskId: string, runId: string, signal: AbortSignal) {
  const settings = await channelSettings(owner, signal);
  if (!settings.share || !canShare(settings, taskId, runId)) {
    throw new Error("Telegram에서 공유를 허용한 업무의 최신 저장 결과만 보낼 수 있습니다.");
  }
  await checkPc(owner, settings, signal);
  try {
    const reply = await terminalWorkChannel<{ state: string }>({
      action: "share", revision: settings.revision, runId, shareId: settings.share.shareId,
    }, signal);
    return reply && Object.hasOwn(deliveryLabels, reply.state) ? reply.state : "delivery_unknown";
  } catch (cause) {
    if (signal.aborted) { throw cause; }
    throw new Error((cause instanceof Error ? cause.message + " " : "") + deliveryLabels.delivery_unknown, { cause });
  }
}
