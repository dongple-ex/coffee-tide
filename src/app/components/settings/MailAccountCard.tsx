"use client";

import React, { useState } from "react";
import { IMAP_MAIL_PROVIDERS, ImapMailProviderId } from "@/lib/mail/imapMailProviders";
import { KakaoMailIcon, NaverMailIcon } from "../brandIcons";
import styles from "../../page.module.css";

interface Props {
  provider: ImapMailProviderId;
  connected: boolean;
  mock?: boolean;
  /** 연결된 메일 주소 */
  email?: string;
  /** 수집 중 발생한 오류 문구 */
  error?: string;
  /** @returns 성공 여부 — 성공했을 때만 입력값을 비운다 */
  onConnect: (provider: ImapMailProviderId, email: string, password: string) => Promise<boolean>;
  onDisconnect: (provider: ImapMailProviderId) => void | Promise<void>;
}

const ICONS: Record<ImapMailProviderId, React.ReactNode> = {
  naver: <NaverMailIcon />,
  kakao: <KakaoMailIcon />,
};

/** 메일 주소와 앱 비밀번호로 연결하는 IMAP 메일 카드 (네이버·카카오 공용) */
export function MailAccountCard({ provider, connected, mock, email, error, onConnect, onDisconnect }: Props) {
  const preset = IMAP_MAIL_PROVIDERS[provider];
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const disconnect = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await onDisconnect(provider);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      const ok = await onConnect(provider, address, password);
      if (ok) {
        setAddress("");
        setPassword("");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.connCard}>
      <div className={styles.connHead}>
        {ICONS[provider]} {preset.label}
        <span
          className={`${styles.connStatus} ${mock ? "" : error ? styles.connErr : connected ? styles.connOn : ""}`}
        >
          {mock ? "샘플 데이터" : error ? "확인 필요" : connected ? "연동됨" : "미연동"}
        </span>
      </div>
      {!mock && error && <p className={styles.connNote}>{error}</p>}
      {!mock && (connected || email) && (
        <>
          {email && (
            <div className={styles.folderRow}>
              <span className={styles.folderPath} title={email}>
                {email}
              </span>
            </div>
          )}
          <button className={styles.btn} disabled={busy} onClick={() => void disconnect()}>
            해제
          </button>
        </>
      )}
      {!mock && !connected && (
        <form onSubmit={(event) => void submit(event)} style={{ display: "contents" }}>
          <input
            className={styles.input}
            placeholder={`아이디 또는 아이디@${preset.domain}`}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-label={`${preset.label} 주소`}
          />
          <div className={styles.connRow}>
            <input
              className={styles.input}
              type="password"
              placeholder="앱 비밀번호"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              aria-label={`${preset.label} 앱 비밀번호`}
            />
            <button className={styles.btn} type="submit" disabled={busy}>
              {busy ? "확인 중…" : email ? "재연동" : "연동"}
            </button>
          </div>
          <details className={styles.connDetails}>
            <summary>연결 전에 준비할 것</summary>
            <p className={styles.connNote}>{preset.setupNote}</p>
            <p className={styles.connNote}>
              받은편지함을 읽기 전용으로 가져오며, 앱 비밀번호는 암호화해서 저장합니다.
            </p>
          </details>
        </form>
      )}
    </div>
  );
}
