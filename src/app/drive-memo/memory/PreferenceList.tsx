import React, { useState } from "react";
import { choiceLabel, durations, preferences, type MemoryItem, type Preference, type Selection } from "@/lib/driveMemo/memoryPolicy";
import styles from "../page.module.css";
import local from "./memory.module.css";

type Props = {
  items: MemoryItem[];
  disabled: boolean;
  onApprove: (selection: Selection) => void;
};

function displayDate(time: number) {
  return new Date(time).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
}

function EditPreference({ field, item, disabled, onApprove, onCancel }: Omit<Props, "items"> & {
  field: Preference;
  item?: MemoryItem;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(item?.value ?? "");
  const [days, setDays] = useState(item?.days ?? 0);
  const [approved, setApproved] = useState(false);
  const preference = preferences[field];
  const ready = !!choiceLabel(field, value) && !!days;

  return (
    <div className={local.form}>
      <fieldset disabled={disabled}>
        <legend>{preference.label}</legend>
        <div className={local.options}>
          {Object.entries(preference.choices).map(([key, label]) => (
            <label key={key}>
              <input type="radio" name="preference" value={key} checked={value === key}
                autoComplete="off" onChange={() => { setValue(key); setApproved(false); }} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled}>
        <legend>승인일부터 유효한 기간</legend>
        <div className={local.options}>
          {durations.map(period => (
            <label key={period}>
              <input type="radio" name="duration" value={period} checked={days === period}
                autoComplete="off" onChange={() => { setDays(period); setApproved(false); }} />
              {period}일
            </label>
          ))}
        </div>
      </fieldset>
      <div className={styles.prompt}>
        <p aria-live="polite">{ready
          ? `본인이 직접 선택한 ‘${preference.label} · ${choiceLabel(field, value)}’ 항목을 내 Drive에 저장하고 ${days}일 동안 이 화면에서 조회합니다.`
          : "선호와 유효기간을 모두 선택해 주세요."}</p>
        <p>만료 후에는 표시하지 않습니다. 이전 버전은 Drive에 남습니다.</p>
        <label className={local.check}>
          <input type="checkbox" autoComplete="off" checked={approved} disabled={!ready || disabled}
            onChange={event => setApproved(event.target.checked)} />
          이 항목 승인
        </label>
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={disabled} onClick={onCancel}>취소</button>
        <button type="button" className={styles.primary} disabled={disabled || !ready || !approved}
          onClick={() => {
            if (approved && ready && !disabled) { onApprove({ key: field, value, days }); }
          }}>승인하고 저장</button>
      </div>
    </div>
  );
}

export default function PreferenceList({ items, disabled, onApprove }: Props) {
  const [editing, setEditing] = useState<Preference>();
  return (
    <ul className={local.list} aria-label="답변 선호 목록">
      {(Object.keys(preferences) as Preference[]).map(key => {
        const item = items.find(entry => entry.key === key);
        const { label } = preferences[key];
        const action = item ? "수정" : "등록";
        return (
          <li key={key}>
            {editing === key ? (
              <EditPreference field={key} item={item} disabled={disabled}
                onApprove={onApprove} onCancel={() => setEditing(undefined)} />
            ) : (
              <div className={local.row}>
                <div>
                  <h2>{label}</h2>
                  {item ? (
                    <>
                      <strong>{choiceLabel(key, item.value)}</strong>
                      <p>직접 선택 · {displayDate(item.approvedAt)} 승인</p>
                      <p>{displayDate(item.expiresAt)} 만료</p>
                    </>
                  ) : <p>등록된 선호 없음</p>}
                </div>
                <button type="button" disabled={disabled || !!editing} aria-label={`${label} ${action}`}
                  onClick={() => setEditing(key)}>{action}</button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
