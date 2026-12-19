import { createHash } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import type { ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import { readImapMailCredentials } from "@/lib/mail/imapMailSession";
import { sessionCookieOptions, type SessionData } from "./session";

const RETRY_DELAY_SECONDS = 5 * 60;

function retryCookie(provider: ImapMailProviderId) {
  return `ct_imap_retry_${provider}`;
}

function accountKey(request: NextRequest, session: SessionData, provider: ImapMailProviderId) {
  const credentials = readImapMailCredentials(session, provider);
  if (!credentials) {
    return null;
  }
  const version = request.cookies.get(`ct_imap_${provider}.version`)?.value;
  return createHash("sha256")
    .update(JSON.stringify([session.createdAt, session.userEmail, provider, credentials.email, version]))
    .digest("base64url");
}

export function isImapRetryPaused(request: NextRequest, session: SessionData, provider: ImapMailProviderId) {
  const key = accountKey(request, session, provider);
  return key !== null && request.cookies.get(retryCookie(provider))?.value === key;
}

export function setImapRetryPaused(
  request: NextRequest,
  response: NextResponse,
  session: SessionData,
  provider: ImapMailProviderId,
  paused: boolean
) {
  const key = paused ? accountKey(request, session, provider) : null;
  response.cookies.set(retryCookie(provider), key ?? "", {
    ...sessionCookieOptions(),
    maxAge: key ? RETRY_DELAY_SECONDS : 0,
  });
}
