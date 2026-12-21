"use client";

import React from "react";
import { parseProfile, profileLimits, serializeProfile, type PersonalProfile } from "@/lib/driveMemo/profile";
import styles from "./ProfileFields.module.css";

type Props = {
  text: string;
  readOnly?: boolean;
  disabled?: boolean;
  onChange?: (text: string) => void;
};

const fields = [
  { key: "displayName", label: "호칭", placeholder: "원하는 호칭", rows: 1 },
  { key: "role", label: "직무", placeholder: "맡은 역할이나 하는 일", rows: 1 },
  { key: "bio", label: "자기소개", placeholder: "관심사나 요즘 하는 일을 적어 보세요.", rows: 3 },
  { key: "customInstructions", label: "맞춤 지시", placeholder: "기억해 두고 싶은 답변 방식이나 말투를 적어 보세요.", rows: 4 },
] as const satisfies ReadonlyArray<{ key: keyof PersonalProfile; label: string; placeholder: string; rows: number }>;

export default function ProfileFields({ text, readOnly, disabled, onChange }: Props) {
  const prefix = React.useId();
  const profile = parseProfile(text);
  if (!profile) {
    return <p className={styles.invalid} role="alert">프로필 형식을 확인할 수 없습니다. 원본을 확인해 주세요.</p>;
  }

  if (readOnly) {
    return (
      <dl className={styles.fields}>
        {fields.map(({ key, label, rows }) => (
          <div key={key} className={rows > 1 ? styles.wide : undefined}>
            <dt>{label}</dt>
            <dd>{profile[key] || "입력하지 않음"}</dd>
          </div>
        ))}
      </dl>
    );
  }

  return (
    <div className={styles.fields} role="group" aria-label="개인 프로필 입력">
      {fields.map(({ key, label, placeholder, rows }) => {
        const id = prefix + "-" + key;
        const length = profile[key].length;
        const limit = profileLimits[key];
        const exceeded = length > limit;
        const control = {
          id,
          placeholder,
          value: profile[key],
          disabled: disabled || !onChange,
          autoComplete: "off",
          spellCheck: false,
          "aria-describedby": id + "-count",
          "aria-invalid": exceeded,
          onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (!disabled && onChange) {
              onChange(serializeProfile({ ...profile, [key]: event.target.value }));
            }
          },
        };
        return (
          <div key={key} className={rows > 1 ? styles.wide : undefined}>
            <div className={styles.caption}>
              <label htmlFor={id}>{label}</label>
              <span id={id + "-count"} className={exceeded ? styles.invalid : undefined}>
                {exceeded ? `${length - limit}자 초과` : `${length} / ${limit.toLocaleString("ko-KR")}자`}
              </span>
            </div>
            {rows === 1 ? <input type="text" {...control} /> : <textarea rows={rows} {...control} />}
          </div>
        );
      })}
      <p className={styles.hint}>이 프로필은 기존 설정을 바꾸지 않으며 AI에 전달되지 않습니다.</p>
    </div>
  );
}
