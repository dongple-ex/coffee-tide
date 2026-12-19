import { describe, expect, it } from "vitest";
import { modelReview, parseReviewResult, reviewEvidenceIds } from "./reviewResult";

const citation = new Map([["R1", "견적서"], ["D1", "납품일 결정"]]);
const finding = { text: "날짜가 일치합니다.", evidenceIds: ["D1", "R1"] };
const valid = { findings: [finding], insufficient_evidence: false };

describe("검토 의견의 구조와 인용", () => {
  it("허용된 인용만 실제 근거로 변환하고 여러 의견의 같은 근거는 한 번만 나열한다", () => {
    const result = { ...valid, findings: [finding, { text: "근거를 확인했습니다.", evidenceIds: ["D1"] }] };
    const model = modelReview(["```json", JSON.stringify(result), "```"].join("\n"), citation);
    expect(model).toEqual({ ...valid, findings: [
      { ...finding, evidenceIds: ["납품일 결정", "견적서"] },
      { text: "근거를 확인했습니다.", evidenceIds: ["납품일 결정"] },
    ] });
    const body = JSON.stringify(model);
    expect(parseReviewResult(body)).toEqual(model);
    expect(reviewEvidenceIds(body)).toEqual(["납품일 결정", "견적서"]);
  });

  it("모델이 근거 부족을 표시했거나 하나라도 인용이 빠진 의견이 있으면 그대로 표시한다", () => {
    for (const value of [{ ...valid, insufficient_evidence: true }, { ...valid, findings: [] },
      { ...valid, findings: [finding, { ...finding, evidenceIds: [] }] }]) {
      expect(parseReviewResult(JSON.stringify(value))?.insufficient_evidence).toBe(true);
    }
  });

  it("구조나 인용 형식이 잘못된 결과에서 인용 일부도 사용하지 않는다", () => {
    const badRows = [null, [], { ...finding, extra: "추가" }, { ...finding, text: " " }, { ...finding, text: "\ud800" },
      ...[null, {}, [" "], [2], ["원본\n이름"], ["a".repeat(241)], ["D1", "D1"], Array.from({ length: 19 }, (_, i) => "r" + i)]
        .map(evidenceIds => ({ ...finding, evidenceIds }))];
    for (const value of [false, 0, null, [], {}, { ...valid, extra: 1 }, { ...valid, insufficient_evidence: 1 },
      ...badRows.map(row => ({ ...valid, findings: [finding, row] }))]) {
      const body = JSON.stringify(value);
      expect(parseReviewResult(body)).toBeNull();
      expect(reviewEvidenceIds(body)).toEqual([]);
      expect(modelReview(body, citation)).toBeNull();
    }
  });

  it("평문 의견만 근거 불충분으로 변환하고 망가진 구조화 응답·위조 인용은 거부한다", () => {
    expect(modelReview("  원문을 확인해 주세요.  ", citation)).toEqual({
      findings: [{ text: "원문을 확인해 주세요.", evidenceIds: [] }], insufficient_evidence: true,
    });
    for (const answer of ["", "\udc00", "\u0000", "확인했습니다. {\"findings\":", "```json 오류", "12.5",
      JSON.stringify({ ...valid, findings: [{ ...finding, evidenceIds: ["D1", "다른 업무"] }] })]) {
      expect(modelReview(answer, citation)).toBeNull();
    }
  });
});

it("검토 문장 끝의 근거 번호를 검증하고, 필드만 나열한 답변과 위조 인용은 버린다", () => {
  expect(modelReview("원본과 일치합니다. [D1] [R1]", citation)).toEqual({
    findings: [{ text: "원본과 일치합니다.", evidenceIds: ["납품일 결정", "견적서"] }], insufficient_evidence: false,
  });
  expect(modelReview("자료에 없는 날짜입니다. [R2]", citation)).toBeNull();
  expect(modelReview("검토 의견  \nevidenceIds: []  \ninsufficient_evidence: true", citation)).toBeNull();
});

it("문장 중간의 실제 검토 인용도 허용 목록으로만 복원한다", () => {
  expect(modelReview("날짜가 일치합니다. [R1] 참조.", citation)).toEqual({
    findings: [{ text: "날짜가 일치합니다. 참조.", evidenceIds: ["견적서"] }], insufficient_evidence: false,
  });
  for (const text of ["근거 [R2] 확인", "자료 [R1] [R1] 재확인", "항목 [D1,R1] 확인", "항목 [D1 검토"]) {
    expect(modelReview(text, citation)).toBeNull();
  }
});
