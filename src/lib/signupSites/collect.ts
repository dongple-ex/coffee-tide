import {
  AUTOMATED_LOCAL_PART,
  BULK_MAIL_DOMAINS,
  DOMAIN_ALIASES,
  EXPLICIT_SUBJECT,
  IGNORED_SUBJECT,
  PERSONAL_MAIL_DOMAINS,
  SECOND_LEVEL_SUFFIXES,
  SUBJECT_RULES,
  type SignupMailKind,
} from "./rules";
import type { MailHeader, SignupEvidence, SignupMailProvider, SignupSite } from "./types";

const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const LEADING_TAG_RE = /^\s*(\[[^\]]*\]\s*)+/;
const MAX_NAME_CHARS = 80;
const MAX_SUBJECT_CHARS = 200;

export function classifySubject(subject: string): SignupMailKind | null {
  if (IGNORED_SUBJECT.test(subject)) {
    return null;
  }
  const topic = subject.replace(LEADING_TAG_RE, "");
  for (const rule of SUBJECT_RULES) {
    const excluded = rule.kind !== "withdrawal" && EXPLICIT_SUBJECT.test(topic) ? false : rule.except?.test(topic);
    if (!excluded && rule.patterns.some((pattern) => pattern.test(subject))) {
      return rule.kind;
    }
  }
  return null;
}

export function registrableDomain(host: string): string | null {
  const value = host.trim().toLowerCase();
  if (!HOSTNAME_RE.test(value)) {
    return null;
  }
  const labels = value.split(".");
  const size = SECOND_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.length < size ? null : labels.slice(-size).join(".");
}

interface Sender {
  id: string;
  name: string;
  domain: string;
  url?: string;
}

function identifySender(header: MailHeader, mailboxEmail: string): Sender | null {
  const email = header.fromEmail.trim().toLowerCase();
  const mailbox = mailboxEmail.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1 || email === mailbox) {
    return null;
  }
  const localPart = email.slice(0, at);
  const host = email.slice(at + 1);
  const senderDomain = registrableDomain(host);
  if (!senderDomain) {
    return null;
  }
  const personal = PERSONAL_MAIL_DOMAINS.has(host) || host === mailbox.slice(mailbox.lastIndexOf("@") + 1);
  if (personal && !AUTOMATED_LOCAL_PART.test(localPart)) {
    return null;
  }

  const displayName = header.fromName.replace(/["']/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_CHARS);
  const name = !displayName || displayName.includes("@") || /^(do[\s-]?)?not?[\s-]?reply$/i.test(displayName) ? "" : displayName;
  if (BULK_MAIL_DOMAINS.has(senderDomain)) {
    return name ? { id: `${senderDomain}:${name.toLowerCase()}`, name, domain: senderDomain } : null;
  }
  const domain = DOMAIN_ALIASES[senderDomain] ?? senderDomain;
  return { id: domain, name, domain, url: `https://${domain}` };
}

function mostFrequent(names: Map<string, number>): string | undefined {
  let best: string | undefined;
  for (const [name, count] of names) {
    if (best === undefined || count > names.get(best)!) {
      best = name;
    }
  }
  return best;
}

export function collectSignupSites(headers: MailHeader[], provider: SignupMailProvider, mailboxEmail: string): SignupSite[] {
  const groups = new Map<string, { site: SignupSite; names: Map<string, number>; withdrawnAt: string; welcomeAt: string }>();
  const newestFirst = headers
    .filter((header) => Number.isFinite(Date.parse(header.receivedAt)))
    .map((header) => ({ ...header, receivedAt: new Date(header.receivedAt).toISOString() }))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

  for (const header of newestFirst) {
    const kind = classifySubject(header.subject);
    const sender = kind && identifySender(header, mailboxEmail);
    if (!kind || !sender) {
      continue;
    }
    let group = groups.get(sender.id);
    if (!group) {
      group = {
        site: {
          id: sender.id,
          name: sender.domain,
          domain: sender.domain,
          ...(sender.url ? { url: sender.url } : {}),
          mailCount: 0,
          firstAt: header.receivedAt,
          lastAt: header.receivedAt,
          evidence: [],
        },
        names: new Map(),
        withdrawnAt: "",
        welcomeAt: "",
      };
      groups.set(sender.id, group);
    }
    if (kind === "withdrawal") {
      group.withdrawnAt ||= header.receivedAt;
      continue;
    }
    const { site, names } = group;
    if (site.mailCount === 0) {
      site.lastAt = header.receivedAt;
    }
    site.mailCount += 1;
    site.firstAt = header.receivedAt;
    if (sender.name) {
      names.set(sender.name, (names.get(sender.name) ?? 0) + 1);
    }
    if (kind === "welcome") {
      group.welcomeAt ||= header.receivedAt;
    }
    if (!site.evidence.some((item) => item.kind === kind)) {
      site.evidence.push({
        kind,
        subject: header.subject.slice(0, MAX_SUBJECT_CHARS),
        receivedAt: header.receivedAt,
        url: header.url,
        provider,
      });
    }
  }

  return [...groups.values()]
    .filter((group) => group.site.mailCount > 0 && (!group.withdrawnAt || group.welcomeAt > group.withdrawnAt))
    .map((group) => ({ ...group.site, name: mostFrequent(group.names) ?? group.site.domain }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

export function mergeSignupSites(accounts: { sites: SignupSite[] }[]): SignupSite[] {
  const merged = new Map<string, SignupSite>();
  for (const site of accounts.flatMap((account) => account.sites)) {
    const current = merged.get(site.id);
    if (!current) {
      merged.set(site.id, site);
      continue;
    }
    const newer = site.lastAt > current.lastAt ? site : current;
    const evidence: SignupEvidence[] = [];
    for (const item of [...current.evidence, ...site.evidence].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))) {
      if (!evidence.some((kept) => kept.kind === item.kind)) {
        evidence.push(item);
      }
    }
    merged.set(site.id, {
      ...newer,
      mailCount: current.mailCount + site.mailCount,
      firstAt: current.firstAt < site.firstAt ? current.firstAt : site.firstAt,
      evidence,
    });
  }
  return [...merged.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}
