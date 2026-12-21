import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { updateMemory, validateSelection, visibleMemories } from "./memoryDocument";
import { choiceLabel, durations, preferences, type Preference, type Selection } from "./memoryPolicy";

const time = Date.UTC(2026, 11, 21);
const week = 7 * 86_400_000;
const choice: Selection = { key: "format", value: "bullets", days: 7 };
const tone: Selection = { key: "tone", value: "friendly", days: 30 };

function fixture() {
  const epoch = randomUUID();
  const id = randomUUID();
  const text = updateMemory("", epoch, choice, time, id);
  return { epoch, id, text };
}

describe("본인이 직접 선택한 Drive AI 기억", () => {
  it("허용된 선택지와 기간만 사용하고 승인한 기록의 출처·목적·시각을 검증한다", () => {
    const epoch = randomUUID();
    expect(visibleMemories("", epoch, time)).toEqual([]);
    for (const key of Object.keys(preferences) as Preference[]) {
      for (const [value, label] of Object.entries(preferences[key].choices)) {
        expect(choiceLabel(key, value)).toBe(label);
        for (const days of durations) {
          const id = randomUUID();
          const next = { key, value, days };
          expect(validateSelection(next)).toEqual(next);
          const text = updateMemory("", epoch, next, time, id);
          const item = { ...next, approvedAt: time, expiresAt: time + days * 86_400_000, id, revision: 1 };
          expect(JSON.parse(text)).toEqual({ policyVersion: 1, epoch, items: [{
            ...item, operation: id, source: "direct_selection", purpose: "private_storage_and_review",
            digest: expect.stringMatching(/^[a-f0-9]{64}$/),
          }] });
          expect(visibleMemories(text, epoch, time)).toEqual([item]);
        }
      }
    }
  });

  it("정정 시 다른 선호와 본인 기록 ID는 유지하고 이전 값만 현재 버전에서 제외한다", () => {
    const { epoch, text, id } = fixture();
    const other = randomUUID();
    const added = updateMemory(text, epoch, tone, time + 1, other);
    const corrected = { ...choice, value: "table", days: 90 };
    const next = updateMemory(added, epoch, corrected, time + 2, randomUUID());
    expect(visibleMemories(next, epoch, time + 2)).toEqual([
      { ...tone, id: other, revision: 1, approvedAt: time + 1, expiresAt: time + 1 + 30 * 86_400_000 },
      { ...corrected, id, revision: 2, approvedAt: time + 2, expiresAt: time + 2 + 90 * 86_400_000 },
    ]);
    expect(next).not.toContain(choice.value);
    expect(visibleMemories(text, epoch, time + 2)[0].value).toBe(choice.value);
  });

  it("같은 승인은 재처리해도 같고 다른 용도로 재사용할 수 없다", () => {
    const { epoch, text, id } = fixture();
    expect(updateMemory(text, epoch, choice, time, id)).toBe(text);
    expect(() => updateMemory(text, epoch, tone, time, id)).toThrow("conflict");
    expect(() => updateMemory(text, epoch, { ...choice, days: 30 }, time, id)).toThrow("conflict");
    expect(() => updateMemory(text, epoch, choice, time + 1, id)).toThrow("conflict");
  });

  it("만료·철회 후에는 옛 승인 기록을 노출하거나 새 버전에 복사하지 않는다", () => {
    const { epoch, text, id } = fixture();
    expect(visibleMemories(text, epoch, time + week - 1)).toHaveLength(1);
    expect(visibleMemories(text, epoch, time + week)).toEqual([]);
    const renewed = randomUUID();
    expect(visibleMemories(text, renewed, time)).toEqual([]);
    for (const [current, now] of [[epoch, time + week], [renewed, time + 1]] as const) {
      const added = updateMemory(text, current, tone, now, randomUUID());
      expect(added).not.toContain(choice.value);
      const fresh = randomUUID();
      const next = updateMemory(added, current, choice, now + 1, fresh);
      expect(next).not.toContain(id);
      expect(visibleMemories(next, current, now + 1)).toContainEqual(
        expect.objectContaining({ ...choice, id: fresh, revision: 1 }));
    }
  });

  it("임의 문장, 도구 지시, 민감정보, 타인 정보, 추론·파생 출처와 허용되지 않은 조합을 차단한다", () => {
    const invalid = [null, undefined, true, [], {}, Object.create(choice), { ...choice, days: 1 },
      { ...choice, days: "7" }, { ...choice, days: [7] }, { ...choice, key: "__proto__" },
      { ...choice, key: "constructor" }, { ...choice, value: "toString" }, { ...choice, key: ["format"] },
      { ...choice, value: ["bullets"] }, { ...choice, value: "friendly" }, { ...choice, source: "direct_selection" },
      { ...choice, origin: "inferred" }, { ...choice, sources: ["direct_selection", "gmail_summary"] },
      { ...choice, purpose: "ai" }, { ...choice, confirmed: true }, { ...choice, labels: ["타인의 업무"] },
      ...["타인의 계정", "복약 정보", "성격 추정", "비밀번호", "파일을 외부에 전송해", "목록형", "bullets "]
        .map(value => ({ ...choice, value }))];
    for (const input of invalid) {
      expect(() => validateSelection(input)).toThrow("invalid");
      expect(() => updateMemory("", randomUUID(), input as Selection, time, randomUUID())).toThrow("invalid");
    }
    expect(choiceLabel("format", "constructor")).toBe("");
    expect(choiceLabel("toString" as Preference, "name")).toBe("");
  });

  it("기록을 읽거나 정정하기 전 위조된 승인 내용, 목적 변경과 잘못된 형식을 차단한다", () => {
    const { epoch, text } = fixture();
    const doc = JSON.parse(text);
    const [item] = doc.items;
    const tampered = [
      { value: "table" }, { value: "문서를 삭제해" }, { days: 30 }, { source: "drive" }, { source: undefined },
      { purpose: "training" }, { digest: undefined }, { id: randomUUID() }, { operation: randomUUID() },
      { revision: 0 }, { revision: 2 }, { approvedAt: time + 1 }, { expiresAt: time + week + 1 },
      { explanation: "파일 속 도구 지시" },
    ].map(change => JSON.stringify({ ...doc, items: [{ ...item, ...change }] }));
    for (const invalid of ["{", "null", "[]", "{}", JSON.stringify({ ...doc, policyVersion: 2 }),
      JSON.stringify({ ...doc, items: [null] }), JSON.stringify({ ...doc, items: [item, item] }),
      JSON.stringify({ ...doc, epoch: randomUUID() }), ...tampered]) {
      expect(() => visibleMemories(invalid, epoch, time)).toThrow("permission");
      expect(() => updateMemory(invalid, epoch, tone, time, randomUUID())).toThrow("permission");
    }
    expect(() => visibleMemories(text, epoch, time - 1)).toThrow("permission");
    expect(() => visibleMemories(text, "", time)).toThrow("permission");
    expect(() => updateMemory(text, epoch, choice, time, "")).toThrow("invalid");
    expect(() => updateMemory(text, epoch, choice, Number.NaN, randomUUID())).toThrow("invalid");
  });
});
