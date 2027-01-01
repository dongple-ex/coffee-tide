import { loadLS, LS_SIGNUP_SITES, saveLS } from "../localStore";
import { IMAP_MAIL_PROVIDER_IDS } from "../mail/imapMailProviders";
import { computeUserScope } from "../youtube/continuity";
import type { SavedSignupSites, SignupMailAccount, SignupMailProvider } from "./types";

export type LinkedMailboxes = Partial<Record<SignupMailProvider, boolean> & Record<`${SignupMailProvider}Email`, string>>;

const SIGNUP_MAIL_PROVIDERS: readonly SignupMailProvider[] = ["google", "outlook", ...IMAP_MAIL_PROVIDER_IDS];
export const SIGNUP_SITES_STALE_MS = 24 * 60 * 60 * 1000;

export function signupSitesScope(userScope?: string): string {
  return userScope ?? computeUserScope("guest@coffeetide.dongple.kr")!;
}

export function signupSitesKey(scope: string): string {
  return `${LS_SIGNUP_SITES}:${scope}`;
}

export function readSignupSites(scope: string): SavedSignupSites | null {
  const saved = loadLS<SavedSignupSites | null>(signupSitesKey(scope), null);
  return saved && Array.isArray(saved.accounts) ? saved : null;
}

export function saveSignupSites(scope: string, value: SavedSignupSites | null): boolean {
  return saveLS(signupSitesKey(scope), value);
}

export function linkedMailboxKeys(connections: LinkedMailboxes | null): string[] {
  return SIGNUP_MAIL_PROVIDERS
    .filter((provider) => connections?.[provider])
    .map((provider) => `${provider}:${connections?.[`${provider}Email`] ?? ""}`);
}

export function needsSignupScan(saved: SavedSignupSites | null, linked: string[], now: number): boolean {
  if (!saved || now - saved.at >= SIGNUP_SITES_STALE_MS || saved.accounts.some((account) => account.status !== "ok")) {
    return true;
  }
  const scanned = new Set(saved.accounts.map((account) => `${account.provider}:${account.email}`));
  return linked.some((mailbox) => !scanned.has(mailbox));
}

export function applySignupScan(saved: SavedSignupSites | null, scanned: SignupMailAccount[], now: number): SavedSignupSites {
  return {
    at: now,
    accounts: scanned.map((account) => {
      if (account.status === "ok") {
        return account;
      }
      const previous = saved?.accounts.find((item) => item.provider === account.provider && item.email === account.email);
      return previous ? { ...account, sites: previous.sites, truncated: previous.truncated } : account;
    }),
  };
}
