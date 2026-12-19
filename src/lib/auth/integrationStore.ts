import "server-only";

import type { NextResponse } from "next/server";
import { readSession, writeSession } from "./cookies";
import type { SessionData } from "./session";
import {
  decryptIntegrationCredentials,
  encryptIntegrationCredentials,
} from "./integrationCrypto";
import {
  createAdminSupabaseClient,
  createServerSupabaseClient,
} from "@/lib/supabase/server";
import {
  IMAP_MAIL_PROVIDER_IDS,
  type ImapMailProviderId,
  isImapMailProviderId,
} from "@/lib/mail/imapMailProviders";
import {
  imapMailSessionFields,
  readImapMailCredentials,
  withoutImapMailCredentials,
} from "@/lib/mail/imapMailSession";

export type IntegrationProvider = "google" | "outlook" | "notion" | ImapMailProviderId;

// user_integrations.provider CHECK 제약과 같은 집합이어야 한다 (supabase/migrations 참조)
const INTEGRATION_PROVIDERS: readonly IntegrationProvider[] = [
  "google",
  "outlook",
  "notion",
  ...IMAP_MAIL_PROVIDER_IDS,
];

/** stored: 서버 저장소에 저장, unavailable: 서버 저장소 없음(쿠키 세션 사용), rejected: 저장소가 저장을 거절 */
export type IntegrationStoreStatus = "stored" | "unavailable" | "rejected";

type GoogleCredentials = Pick<
  SessionData,
  "googleToken" | "googleRefreshToken" | "googleTokenExpiry" | "googleEmail"
>;
type OutlookCredentials = Pick<
  SessionData,
  "outlookToken" | "outlookRefreshToken" | "outlookTokenExpiry" | "outlookEmail"
>;
type NotionCredentials = Pick<SessionData, "notionToken" | "notionDbId">;
type ImapMailStoredCredentials = ReturnType<typeof imapMailSessionFields>;
type IntegrationCredentials =
  | GoogleCredentials
  | OutlookCredentials
  | NotionCredentials
  | ImapMailStoredCredentials;

const TABLE = "user_integrations";
const integrationOwners = new WeakMap<SessionData, string>();

function credentialsFromSession(
  provider: IntegrationProvider,
  session: SessionData
): IntegrationCredentials | null {
  if (provider === "google" && session.googleToken) {
    return {
      googleToken: session.googleToken,
      googleRefreshToken: session.googleRefreshToken,
      googleTokenExpiry: session.googleTokenExpiry,
      googleEmail: session.googleEmail,
    };
  }
  if (provider === "outlook" && session.outlookToken) {
    return {
      outlookToken: session.outlookToken,
      outlookRefreshToken: session.outlookRefreshToken,
      outlookTokenExpiry: session.outlookTokenExpiry,
      outlookEmail: session.outlookEmail,
    };
  }
  if (provider === "notion" && session.notionToken && session.notionDbId) {
    return { notionToken: session.notionToken, notionDbId: session.notionDbId };
  }
  if (isImapMailProviderId(provider)) {
    const credentials = readImapMailCredentials(session, provider);
    return credentials ? imapMailSessionFields(provider, credentials) : null;
  }
  return null;
}

export function stripIntegrationCredentials(session: SessionData): SessionData {
  const next = IMAP_MAIL_PROVIDER_IDS.reduce(withoutImapMailCredentials, { ...session });
  delete next.googleToken;
  delete next.googleRefreshToken;
  delete next.googleTokenExpiry;
  delete next.googleEmail;
  delete next.outlookToken;
  delete next.outlookRefreshToken;
  delete next.outlookTokenExpiry;
  delete next.outlookEmail;
  delete next.notionToken;
  delete next.notionDbId;
  return next;
}

async function authenticatedUserId(): Promise<string | null> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) return null;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

async function storeForUser(
  userId: string,
  provider: IntegrationProvider,
  credentials: IntegrationCredentials
): Promise<IntegrationStoreStatus> {
  const admin = createAdminSupabaseClient();
  if (!admin) return "unavailable";
  const { error } = await admin.from(TABLE).upsert(
    {
      user_id: userId,
      provider,
      credentials_ciphertext: encryptIntegrationCredentials(credentials),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,provider" }
  );
  if (error) {
    console.error(`[integrationStore] ${provider} 저장 실패`, error.code, error.message);
    // 테이블이 아직 없는 환경(SQL 미적용)만 쿠키 세션으로 대체할 수 있다
    return error.code === "42P01" || error.code === "PGRST205" ? "unavailable" : "rejected";
  }
  return "stored";
}

export async function storeIntegrationWithStatus(
  provider: IntegrationProvider,
  credentials: IntegrationCredentials
): Promise<IntegrationStoreStatus> {
  const userId = await authenticatedUserId();
  return userId ? storeForUser(userId, provider, credentials) : "unavailable";
}

export async function storeIntegrationForCurrentUser(
  provider: IntegrationProvider,
  credentials: IntegrationCredentials
): Promise<boolean> {
  return (await storeIntegrationWithStatus(provider, credentials)) === "stored";
}

export async function deleteIntegrationWithStatus(
  provider: IntegrationProvider,
  session?: SessionData
): Promise<"deleted" | "unavailable" | "rejected"> {
  const owner = session && integrationOwners.get(session);
  const unavailable = owner ? "rejected" : "unavailable";
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return unavailable;
  }
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if ((owner && user?.id !== owner) || (authError && authError.name !== "AuthSessionMissingError")) {
    return "rejected";
  }
  const admin = createAdminSupabaseClient();
  if (!user || !admin) {
    return unavailable;
  }
  const userId = user.id;
  const { error } = await admin
    .from(TABLE)
    .delete()
    .eq("user_id", userId)
    .eq("provider", provider);
  if (error) {
    console.error(`[integrationStore] ${provider} 삭제 실패`, error.code);
    return error.code === "42P01" || error.code === "PGRST205" ? unavailable : "rejected";
  }
  return "deleted";
}

export async function deleteIntegrationForCurrentUser(
  provider: IntegrationProvider
): Promise<boolean> {
  return (await deleteIntegrationWithStatus(provider)) === "deleted";
}

export async function readSessionWithIntegrations(): Promise<SessionData | null> {
  const session = await readSession();
  const supabase = await createServerSupabaseClient();
  if (!supabase) return session;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return session;

  const base: SessionData = {
    ...(session ?? {}),
    userEmail: user.email ?? session?.userEmail ?? "",
    createdAt: session?.createdAt ?? new Date().toISOString(),
  };
  const admin = createAdminSupabaseClient();
  if (!admin) return base;
  const { data, error } = await admin
    .from(TABLE)
    .select("provider,credentials_ciphertext")
    .eq("user_id", user.id);
  if (error) {
    // Supabase SQL을 아직 적용하지 않은 환경은 기존 암호화 쿠키를 계속 사용한다.
    console.warn("[integrationStore] 서버 연동 저장소를 사용할 수 없어 쿠키로 폴백합니다.");
    return base;
  }

  let merged = stripIntegrationCredentials(base);
  for (const row of data ?? []) {
    const credentials = decryptIntegrationCredentials<IntegrationCredentials>(
      row.credentials_ciphertext
    );
    if (credentials) merged = { ...merged, ...credentials };
  }
  integrationOwners.set(merged, user.id);
  return merged;
}

export async function migrateLegacyIntegrations(session: SessionData): Promise<boolean> {
  const userId = await authenticatedUserId();
  if (!userId) return false;
  for (const provider of INTEGRATION_PROVIDERS) {
    const credentials = credentialsFromSession(provider, session);
    if (!credentials) continue;
    if ((await storeForUser(userId, provider, credentials)) !== "stored") return false;
  }
  return true;
}

export async function persistRefreshedIntegration(
  provider: IntegrationProvider,
  session: SessionData
): Promise<boolean> {
  const credentials = credentialsFromSession(provider, session);
  return credentials ? storeIntegrationForCurrentUser(provider, credentials) : false;
}

export async function writeSessionForCurrentUser<T extends NextResponse>(
  response: T,
  session: SessionData,
  preserveIntegrations = false
): Promise<T> {
  const userId = await authenticatedUserId();
  if (!userId || preserveIntegrations) return writeSession(response, session);

  const admin = createAdminSupabaseClient();
  if (!admin) return writeSession(response, session);
  const { error } = await admin.from(TABLE).select("provider").eq("user_id", userId).limit(1);
  return writeSession(response, error ? session : stripIntegrationCredentials(session));
}

export async function listIntegrationsForCurrentUser(): Promise<
  Array<{ provider: IntegrationProvider; credentials: IntegrationCredentials }>
> {
  const userId = await authenticatedUserId();
  const admin = createAdminSupabaseClient();
  if (!userId || !admin) return [];
  const { data, error } = await admin
    .from(TABLE)
    .select("provider,credentials_ciphertext")
    .eq("user_id", userId);
  if (error) return [];
  return (data ?? []).flatMap((row) => {
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(row.provider)) return [];
    const credentials = decryptIntegrationCredentials<IntegrationCredentials>(
      row.credentials_ciphertext
    );
    return credentials
      ? [{ provider: row.provider as IntegrationProvider, credentials }]
      : [];
  });
}
