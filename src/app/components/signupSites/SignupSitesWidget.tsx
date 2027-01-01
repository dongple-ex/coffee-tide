"use client";

import { useEffect, useMemo, useState } from "react";
import { mergeSignupSites } from "@/lib/signupSites/collect";
import { SIGNUP_EVIDENCE_LABELS } from "@/lib/signupSites/rules";
import type { SignupMailProvider } from "@/lib/signupSites/types";
import { IMAP_MAIL_PROVIDERS } from "@/lib/mail/imapMailProviders";
import { UiIcon } from "../UiIcon";
import type { useSignupSites } from "./useSignupSites";
import styles from "./signupSitesWidget.module.css";

const PROVIDER_LABELS: Record<SignupMailProvider, string> = {
  google: "Gmail",
  outlook: "Outlook",
  naver: IMAP_MAIL_PROVIDERS.naver.label,
  kakao: IMAP_MAIL_PROVIDERS.kakao.label,
};

const formatDate = (iso: string) => new Date(iso).toLocaleDateString("ko-KR");

interface Props {
  view: ReturnType<typeof useSignupSites>;
  onOpenSettings: () => void;
}

export function SignupSitesWidget({ view, onOpenSettings }: Props) {
  const { saved, scanning, error, scan } = view;
  const [query, setQuery] = useState("");
  const sites = useMemo(() => mergeSignupSites(saved?.accounts ?? []), [saved]);
  const keyword = query.trim().toLowerCase();
  const visible = keyword ? sites.filter((site) => `${site.name} ${site.domain}`.toLowerCase().includes(keyword)) : sites;
  const accounts = saved?.accounts ?? [];
  const failed = accounts.filter((account) => account.status !== "ok");
  const truncated = accounts.filter((account) => account.truncated);

  useEffect(() => {
    const timer = window.setTimeout(() => void scan(), 0);
    return () => window.clearTimeout(timer);
  }, [scan]);

  return (
    <section className={styles.container} aria-label="가입한 사이트" aria-busy={scanning}>
      <div className={styles.header}>
        <div className={styles.title}>
          <UiIcon name="link" size={18} />
          <span>가입한 사이트</span>
          <span className={styles.count}>{sites.length}개</span>
        </div>
        <button type="button" className={styles.button} onClick={() => void scan(true)} disabled={scanning}>
          {scanning ? "메일 확인 중…" : "가져오기"}
        </button>
      </div>

      <p className={styles.hint}>
        연동한 메일의 가입·환영, 개인정보 안내, 방침·약관 변경 메일 제목을 근거로 찾은 목록입니다. 실제 가입 상태와 다를 수 있습니다.
      </p>

      {error && <div className={styles.error} role="alert">{error}</div>}
      {failed.map((account) => (
        <div key={account.provider} className={styles.error} role="status">
          <span>{PROVIDER_LABELS[account.provider]}: {account.reason}{account.sites.length > 0 && " 이전에 찾은 목록을 표시합니다."}</span>
          {account.status === "reconnect_required" && (
            <button type="button" className={styles.button} onClick={onOpenSettings}>연동 설정</button>
          )}
        </div>
      ))}

      {saved && accounts.length > 0 && (
        <p className={styles.hint}>
          {accounts.map((account) => PROVIDER_LABELS[account.provider]).join(", ")} · 마지막 확인 {new Date(saved.at).toLocaleString("ko-KR")}
          {truncated.length > 0 && ` · ${truncated.map((account) => PROVIDER_LABELS[account.provider]).join(", ")}은 메일이 많아 일부만 확인했습니다.`}
        </p>
      )}

      {sites.length > 0 && (
        <input
          type="search"
          className={styles.search}
          aria-label="가입한 사이트 검색"
          placeholder="사이트 이름이나 주소 찾기"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}

      {visible.length > 0 ? (
        <ul className={styles.list}>
          {visible.map((site) => (
            <li key={site.id} className={styles.site}>
              <span className={styles.mark} aria-hidden="true">{site.name.slice(0, 1).toUpperCase()}</span>
              <div className={styles.body}>
                <div className={styles.siteHead}>
                  <strong className={styles.name}>{site.name}</strong>
                  {site.url ? (
                    <a href={site.url} target="_blank" rel="noopener noreferrer" className={styles.domain}>{site.domain}</a>
                  ) : (
                    <span className={styles.hint}>발송 대행 메일</span>
                  )}
                </div>
                <ul className={styles.evidence}>
                  {site.evidence.map((item) => (
                    <li key={item.kind}>
                      <span className={styles.badge}>{SIGNUP_EVIDENCE_LABELS[item.kind]}</span>
                      {/^https:\/\//.test(item.url) ? (
                        <a href={item.url} target="_blank" rel="noopener noreferrer" className={styles.subject}>{item.subject}</a>
                      ) : (
                        <span className={styles.subject}>{item.subject}</span>
                      )}
                      <span className={styles.meta}>{PROVIDER_LABELS[item.provider]} · {formatDate(item.receivedAt)}</span>
                    </li>
                  ))}
                </ul>
                <span className={styles.meta}>관련 메일 {site.mailCount}건 · 처음 확인된 메일 {formatDate(site.firstAt)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>
          {keyword && sites.length > 0 ? "일치하는 사이트가 없습니다."
            : scanning ? "연동한 메일에서 가입한 사이트를 찾는 중입니다. 메일이 많으면 30초 정도 걸릴 수 있습니다."
            : !saved ? "가져오기를 누르면 연동한 메일에서 가입한 사이트를 찾습니다."
            : accounts.length === 0 ? (
              <>
                <p>연동한 메일이 없습니다. Gmail, Outlook, 네이버 메일, 카카오메일 중 하나를 연동해 주세요.</p>
                <button type="button" className={styles.button} onClick={onOpenSettings}>메일 연동하기</button>
              </>
            ) : failed.length === accounts.length ? "메일을 확인하지 못해 표시할 사이트가 없습니다."
            : "조건에 맞는 메일을 찾지 못했습니다."}
        </div>
      )}
    </section>
  );
}
