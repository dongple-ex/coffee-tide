import { randomUUID } from "node:crypto";
import type { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { IMAP_MAIL_PROVIDER_IDS, type ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import {
  imapMailSessionFields,
  readImapMailCredentials,
  withoutImapMailCredentials,
  type ImapMailCredentials,
} from "@/lib/mail/imapMailSession";
import { decryptIntegrationCredentials, encryptIntegrationCredentials } from "./integrationCrypto";
import { sessionCookieOptions, type SessionData } from "./session";

const VERSION_MAX_AGE = 365 * 24 * 3600;
const LEGACY = "legacy";
const generations = Symbol("imapCookieGenerations");
type CookieSession = SessionData & {
  [generations]?: Partial<Record<ImapMailProviderId, string>>;
};
type ImapCookie = Pick<SessionData, "userEmail" | "createdAt"> & {
  provider: ImapMailProviderId;
  generation: string;
  credentials: ImapMailCredentials;
};

function cookieName(provider: ImapMailProviderId, generation: string) {
  return `ct_imap_${provider}.${generation}`;
}

export function restoreImapCookies(
  jar: Awaited<ReturnType<typeof cookies>>,
  session: SessionData
): SessionData {
  const current: CookieSession = IMAP_MAIL_PROVIDER_IDS.reduce(withoutImapMailCredentials, session);
  for (const provider of IMAP_MAIL_PROVIDER_IDS) {
    const version = jar.get(cookieName(provider, "version"))?.value;
    if (version !== undefined && !/^[0-9a-f-]{36}$/.test(version)) {
      continue;
    }
    const generation = version ?? LEGACY;
    const raw = jar.get(cookieName(provider, generation))?.value;
    let credentials = version ? null : readImapMailCredentials(session, provider);
    if (raw) {
      const saved = decryptIntegrationCredentials<ImapCookie>(raw);
      if (!saved || saved.provider !== provider || saved.generation !== generation ||
          saved.userEmail !== session.userEmail || saved.createdAt !== session.createdAt) {
        continue;
      }
      credentials = saved.credentials;
    }
    if (credentials) {
      Object.assign(current, imapMailSessionFields(provider, credentials));
      (current[generations] ??= {})[provider] = generation;
    }
  }
  return current;
}

function writeCredentials(
  response: NextResponse,
  session: SessionData,
  provider: ImapMailProviderId,
  generation: string,
  credentials: ImapMailCredentials
) {
  const { userEmail, createdAt } = session;
  const value: ImapCookie = { userEmail, createdAt, provider, generation, credentials };
  response.cookies.set(
    cookieName(provider, generation),
    encryptIntegrationCredentials(value),
    sessionCookieOptions()
  );
}

export function rollImapCookies(response: NextResponse, session: CookieSession): SessionData {
  for (const provider of IMAP_MAIL_PROVIDER_IDS) {
    const generation = session[generations]?.[provider];
    if (!generation) {
      continue;
    }
    const credentials = readImapMailCredentials(session, provider);
    if (credentials) {
      writeCredentials(response, session, provider, generation, credentials);
    } else {
      response.cookies.delete(cookieName(provider, generation));
    }
  }
  return IMAP_MAIL_PROVIDER_IDS.reduce(withoutImapMailCredentials, session);
}

export function setImapConnection<T extends NextResponse>(
  response: T,
  session: CookieSession,
  provider: ImapMailProviderId,
  action: "connect" | "disconnect" | "stored"
): T {
  const previous = session[generations]?.[provider];
  if (previous) {
    response.cookies.delete(cookieName(provider, previous));
  }
  const generation = randomUUID();
  response.cookies.set(cookieName(provider, "version"), generation, {
    ...sessionCookieOptions(),
    maxAge: VERSION_MAX_AGE,
  });
  if (action === "connect") {
    const credentials = readImapMailCredentials(session, provider);
    if (!credentials) {
      throw new Error("확인한 IMAP 연결 정보가 없습니다");
    }
    writeCredentials(response, session, provider, generation, credentials);
  }
  return response;
}
