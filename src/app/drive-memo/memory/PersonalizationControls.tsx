import { useEffect, useEffectEvent, useRef, useState } from "react";
import { choiceLabel, preferences } from "@/lib/driveMemo/memoryPolicy";
import { UiIcon } from "../../components/UiIcon";
import { BaristaPreview } from "./BaristaPreview";
import type { MemoryView } from "./memoryClient";
import { readPersonalization, setPersonalization } from "./personalizationClient";
import styles from "../page.module.css";
import local from "./memory.module.css";

type Consent = Awaited<ReturnType<typeof readPersonalization>>;
type Props = {
  status: NonNullable<MemoryView["status"]>;
  records?: MemoryView["records"];
  onChanged: () => void;
};

const progress = { read: "동의 확인 중", grant: "동의 변경 중", revoke: "철회 중" };

function sameItems(first: string[], second: string[]) {
  return first.length === second.length && first.every(id => second.includes(id));
}

export default function PersonalizationControls({ status, records, onChanged }: Props) {
  const [current, setCurrent] = useState<Consent>();
  const [draft, setDraft] = useState<string[]>();
  const [busy, setBusy] = useState<keyof typeof progress | undefined>("read");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const matches = status.enabled && status.connected && !!status.connection && !!records?.version &&
    current?.connection === status.connection && current.epoch === status.epoch && current.version === records.version;
  const items = matches ? records.items : [];
  const approved = items.filter(item => current?.ids.includes(item.id)).map(item => item.id);
  const hasConsent = !!current?.ids.length;
  const selected = draft ?? approved;
  const dirty = !sameItems(selected, approved);

  async function perform(ids?: string[]) {
    if (document.hidden || request.current) { return; }
    if (ids?.length && (!matches || !records.expires || records.expires <= Date.now() ||
        !ids.every(id => items.some(item => item.id === id)))) {
      setCurrent(undefined);
      setDraft(undefined);
      setError("현재 기억을 확인할 수 없습니다. 위에서 다시 열어 주세요.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(ids ? ids.length ? "grant" : "revoke" : "read");
    setError("");
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      const next = ids && current
        ? await setPersonalization(current, status.owner, ids, signal)
        : await readPersonalization(status.owner, signal);
      if (controller.signal.aborted || document.hidden) { return; }
      if (ids) { onChanged(); }
      if (ids || current?.revision !== next.revision || current.version !== next.version ||
          current.epoch !== next.epoch || current.connection !== next.connection || !sameItems(current.ids, next.ids)) {
        setDraft(undefined);
      }
      setCurrent(next);
    } catch {
      if (controller.signal.aborted) { return; }
      setCurrent(undefined);
      setDraft(undefined);
      setError(ids ? "개인화 변경 결과를 확인하지 못했습니다. 다시 확인해 주세요." :
        "개인화 동의 상태를 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(undefined);
      }
    }
  }

  const refresh = useEffectEvent(() => { void perform(); });
  useEffect(() => {
    let active = true;
    const check = () => { if (active) { refresh(); } };
    queueMicrotask(check);
    const timer = window.setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      request.current?.abort();
      request.current = null;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);

  return (
    <section className={`${styles.paper} ${local.personalization}`} aria-labelledby="barista-consent" aria-busy={!!busy}>
      <div className={styles.toolbar}>
        <h2 className={styles.status} id="barista-consent">
          <UiIcon name="coffee" />웹 바리스타 답변 개인화
        </h2>
        <span className={local.consentState} role="status">
          {busy ? progress[busy] : error ? "확인 필요" : approved.length ? `${approved.length}개 항목 동의함` :
            hasConsent ? "동의한 항목 확인 필요" : "개인화 꺼짐"}
        </span>
      </div>
      <div className={local.details}>
        <p>이 계정의 모든 기기에서 동의한 항목만 새 답변을 화면에 표시할 때 씁니다. 개인화 설정을 바꿔도 Drive 파일은 그대로입니다.</p>
        <p>답변 형식을 바꾸고 길이 설정에 따라 세부 내용을 접거나 펼칩니다. 말투는 도입 문구에만 반영합니다. 대화 기록과 음성 읽기, 복사에는 원문을 씁니다.</p>
        {error && <p className={styles.notice} role="alert">{error}</p>}
        {current && !items.length && (
          <p className={local.guidance}>{records?.items.length
            ? "동의 상태와 표시된 기억이 일치하지 않습니다. 위에서 다시 열어 주세요."
            : status.enabled && !records
              ? "Drive 기억을 읽을 수 없어 새 항목에 동의할 수 없습니다."
              : "위에서 기억을 승인하고 저장하면 여기에서 사용할 항목을 고를 수 있습니다."}</p>
        )}
        {!!items.length && (
          <fieldset disabled={!!busy}>
            <legend>답변에 사용할 기억 선택</legend>
            <div className={`${local.options} ${local.choices}`}>
              {items.map(item => (
                <label key={item.id}>
                  <input type="checkbox" autoComplete="off" checked={selected.includes(item.id)}
                    onChange={event => setDraft(event.target.checked
                      ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
                  {preferences[item.key].label} · {choiceLabel(item.key, item.value)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {(!!items.length || hasConsent) && (
          <p className={local.guidance}>만료된 기억은 사용하지 않습니다. 기억 추가·수정, Drive 연결 해제, 저장 동의 철회 후에는 개인화에 다시 동의해야 합니다.</p>
        )}
        {(error || hasConsent || !!items.length) && (
          <div className={styles.actions}>
            {error && <button type="button" onClick={() => void perform()}>동의 다시 확인</button>}
            {hasConsent && (
              <button type="button" disabled={!!busy} onClick={() => void perform([])}>개인화 동의 철회</button>
            )}
            {!!items.length && (!hasConsent || !!selected.length) && (
              <button type="button" className={styles.primary} disabled={!!busy || !dirty}
                onClick={() => void perform(selected)}>{hasConsent ? "개인화 동의 변경" : "선택 항목에 동의"}</button>
            )}
          </div>
        )}
        {current && !!approved.length && !dirty && (!busy || busy === "read") && (
          <BaristaPreview key={current.revision} owner={status.owner} revision={current.revision} />
        )}
      </div>
    </section>
  );
}
