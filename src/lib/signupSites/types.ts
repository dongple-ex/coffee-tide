import type { ImapMailProviderId } from "../mail/imapMailProviders";

export type SignupMailProvider = "google" | "outlook" | ImapMailProviderId;
export type SignupEvidenceKind = "welcome" | "privacy_notice" | "policy_update";

export interface MailHeader {
  subject: string;
  fromName: string;
  fromEmail: string;
  receivedAt: string;
  url: string;
}

export interface MailHeaderScan {
  headers: MailHeader[];
  truncated: boolean;
}

export interface SignupEvidence {
  kind: SignupEvidenceKind;
  subject: string;
  receivedAt: string;
  url: string;
  provider: SignupMailProvider;
}

export interface SignupSite {
  id: string;
  name: string;
  domain: string;
  url?: string;
  mailCount: number;
  firstAt: string;
  lastAt: string;
  evidence: SignupEvidence[];
}

export interface SignupMailAccount {
  provider: SignupMailProvider;
  email: string;
  status: "ok" | "reconnect_required" | "error";
  sites: SignupSite[];
  truncated: boolean;
  reason?: string;
}

export interface SignupSitesApiResponse {
  success: boolean;
  accounts: SignupMailAccount[];
  reason?: string;
}

export interface SavedSignupSites {
  at: number;
  accounts: SignupMailAccount[];
}
