"use client";

import { IMAP_MAIL_PROVIDER_IDS, IMAP_MAIL_PROVIDERS, type ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import type { ConnectionState, MailsResponse } from "@/lib/types/unified";
import { GoogleIcon, OutlookIcon } from "../brandIcons";
import { UiIcon } from "../UiIcon";
import { IMAP_ICONS } from "./MailAccountCard";
import styles from "../../page.module.css";

interface Props {
  connections: ConnectionState | null;
  loadingMails?: boolean;
  connectingMail?: ImapMailProviderId | null;
  disconnectingMail?: string | null;
  errors?: MailsResponse["errors"];
  onOpenImap: (provider: ImapMailProviderId) => void;
  onDisconnect: (route: string, method?: "POST" | "DELETE") => void | Promise<void>;
}

const MAILBOXES = [
  { id: "google", label: "구글 (Gmail)", Icon: GoogleIcon, hint: "Google 계정으로 로그인", route: "google/signin" },
  ...IMAP_MAIL_PROVIDER_IDS.map((id) => ({
    id, label: IMAP_MAIL_PROVIDERS[id].label, Icon: IMAP_ICONS[id], hint: `IMAP · @${IMAP_MAIL_PROVIDERS[id].domain}`,
  })),
  { id: "outlook", label: "아웃룩 (Outlook)", Icon: OutlookIcon, hint: "Microsoft 계정으로 로그인", route: "outlook" },
] as const;

export function MailboxSection({ connections, loadingMails, connectingMail, disconnectingMail, errors, onOpenImap, onDisconnect }: Props) {
  const busy = Boolean(connectingMail || disconnectingMail);

  if (!connections) {
    return (
      <p role="status" className={styles.mailboxNote}>
        {loadingMails ? "메일함 연결 상태를 확인하고 있어요." : "메일함 연결 상태를 확인하지 못했습니다. 대시보드에서 다시 시도해 주세요."}
      </p>
    );
  }

  return (
    <>
      <div className={styles.cardTitle}>메일 계정</div>
      <p className={styles.mailboxNote}>
        {connections.mock ? "샘플 모드에서는 실제 메일 계정을 추가하거나 해제할 수 없어요." : "서비스마다 계정을 하나씩 연결할 수 있어요."}
      </p>
      <ul className={styles.mailboxList}>
        {MAILBOXES.map((mailbox) => {
          const { id, label, Icon, hint } = mailbox;
          const error = errors?.[id];
          const connected = connections[id];
          const email = connections[`${id}Email`];
          const oauth = "route" in mailbox;
          const route = oauth ? mailbox.route : `mail/${id}`;
          const reconnect = (!connected && Boolean(error || email)) || (oauth && Boolean(error));
          const pending = connectingMail === id;
          const action = reconnect ? "재연동" : "추가";
          const status = reconnect ? "재연동 필요" : error ? "확인 필요" : connected ? "연동됨" : "미연동";
          const statusClass = reconnect || error ? styles.connErr : connected ? styles.connOn : "";
          return (
            <li key={id} data-mailbox={id}>
              <span className={styles.mailboxIcon} aria-hidden="true"><Icon size={24} /></span>
              <div className={styles.mailboxInfo}>
                <div className={styles.mailboxName}>
                  <strong>{label}</strong>
                  <span className={`${styles.connStatus} ${connections.mock || pending ? "" : statusClass}`}>
                    {connections.mock ? "샘플 데이터" : pending ? "확인 중" : status}
                  </span>
                </div>
                {!connections.mock && <p>{email || hint}</p>}
                {!connections.mock && error && <p className={styles.mailboxError}>{error}</p>}
              </div>
              {!connections.mock && (
                <div className={styles.mailboxActions}>
                  {oauth && (!connected || reconnect) && (
                    <a className={styles.btn} href={busy ? undefined : `/api/auth/${route}`}
                      aria-disabled={busy || undefined} aria-label={`${label} 계정 ${action}`}>
                      {action} <UiIcon name="external-link" size={14} />
                    </a>
                  )}
                  {!oauth && !connected && (
                    <button type="button" className={styles.btn} aria-label={`${label} 계정 ${action}`}
                      disabled={busy} onClick={() => onOpenImap(mailbox.id)}>
                      {action} <UiIcon name="plus" size={14} />
                    </button>
                  )}
                  {connected && (
                    <button type="button" className={`${styles.btn} ${styles.btnDanger}`} aria-label={`${label} 연결 해제`}
                      disabled={busy} onClick={() => void onDisconnect(route, oauth ? "DELETE" : "POST")}>
                      {disconnectingMail === route ? "해제 중…" : "해제"}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!connections.mock && (
        <p className={styles.mailboxNote}>구글 계정은 캘린더·Drive·YouTube와 함께 연결되고 해제됩니다.</p>
      )}
    </>
  );
}
