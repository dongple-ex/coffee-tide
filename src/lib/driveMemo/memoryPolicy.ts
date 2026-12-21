export const preferences = {
  format: { label: "답변 형식", choices: { bullets: "목록형", paragraph: "문단형", table: "표 형식" } },
  length: { label: "답변 길이", choices: { brief: "간결하게", detailed: "자세하게" } },
  tone: { label: "말투", choices: { formal: "정중하게", friendly: "친근하게" } },
} as const;

export const durations = [7, 30, 90] as const;
export type Preference = keyof typeof preferences;
export type Selection = { key: Preference; value: string; days: number };
export type MemoryItem = Selection & { id: string; revision: number; approvedAt: number; expiresAt: number };

export function choiceLabel(key: Preference, value: string): string {
  if (typeof key !== "string" || !Object.hasOwn(preferences, key) || typeof value !== "string") {
    return "";
  }
  const choices: Record<string, string> = preferences[key].choices;
  return Object.hasOwn(choices, value) ? choices[value] : "";
}
