import "server-only";
import { decryptIntegrationCredentials, encryptIntegrationCredentials } from "../auth/integrationCrypto";
import { isPushConfigured, sendPush } from "../push/sender";
import { getProfile } from "../push/store";
import { ensure, literal, sha, workEnabled } from "./protocol";
import type { Run } from "./records";

interface Destination {
  owner: string;
  requestId: string;
  endpoint: string;
  registeredAt: string;
}

export async function workDestination(owner: string, requestId: string, value: unknown) {
  if (value === undefined) { return undefined; }
  const endpoint = literal(value, 4096);
  ensure(/^https:\/\/[^\s]+$/.test(endpoint) && isPushConfigured() && (process.env.SESSION_ENCRYPTION_SECRET?.length ?? 0) >= 24,
    422, "NOTIFICATION_DISABLED", "완료 알림을 해제하거나 이 기기의 알림 설정을 확인해 주세요.");
  const profile = await getProfile(endpoint);
  ensure(profile && profile.endpoint === endpoint && profile.subscription.endpoint === endpoint,
    403, "SUBSCRIPTION_CHANGED", "이 기기의 알림 등록 상태를 확인해 주세요.");
  return encryptIntegrationCredentials({ owner, requestId, endpoint, registeredAt: profile.createdAt });
}

export async function notifyWork(owner: string, run: Run, visible: () => Promise<boolean>) {
  if (!run.scope.notification || !isPushConfigured()) { return; }
  const destination = decryptIntegrationCredentials<Destination>(run.scope.notification);
  if (!destination || destination.owner !== owner || destination.requestId !== run.request_id) { return; }
  const { endpoint, registeredAt } = destination;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const profile = await getProfile(endpoint);
      if (!profile || profile.createdAt !== registeredAt || profile.endpoint !== endpoint ||
          profile.subscription.endpoint !== endpoint || !workEnabled(owner) || !await visible()) { return; }
      const result = await sendPush(profile, {
        title: "CoffeeTide", body: "요청한 결과를 앱에서 확인해 주세요.", url: "/",
        tag: "work-" + sha(run.run_id).slice(0, 24),
      });
      if (result === "sent" || result === "gone") { return; }
      if (result === "permanent") { break; }
    } catch {
      if (attempt === 1) { break; }
    }
  }
  console.warn("[work] notification failed");
}
