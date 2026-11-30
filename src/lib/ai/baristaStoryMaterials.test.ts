import { describe, expect, it } from "vitest";
import { pickStoryMaterial } from "./baristaStoryMaterials";

describe("스토리 소재 추출", () => {
  it("카테고리별 허용 소재만 돌려주고 개인 이름과 업무 제목은 노출하지 않는다", () => {
    const titles = ["김서현 디자이너에게 엑셀로 정리한 회의록을 보내고 김밥을 주문"];
    expect(pickStoryMaterial("tool", titles)).toBe("엑셀");
    expect(pickStoryMaterial("person", titles)).toBe("디자이너");
    expect(pickStoryMaterial("document", titles)).toBe("회의록");
    expect(pickStoryMaterial("food", titles)).toBe("김밥");
    expect(pickStoryMaterial("person", ["김서현에게 전달"])).toBeNull();
    expect(pickStoryMaterial("tool", ["회의록 작성"])).toBeNull();
  });

  it("최신 완료 제목부터 보고 같은 제목에서는 더 긴 허용어를 고른다", () => {
    expect(pickStoryMaterial("tool", ["시안 전달", "엑셀로 정리", "스프레드시트 작성"])).toBe("엑셀");
    expect(pickStoryMaterial("document", ["보고서와 주간보고서를 비교"])).toBe("주간 보고서");
    expect(pickStoryMaterial("person", ["담당자와 운영 담당자에게 전달"])).toBe("운영 담당자");
  });

  it("자연스러운 한국어 조사와 합성 명사를 인식하고 다른 단어의 일부는 무시한다", () => {
    expect(pickStoryMaterial("person", ["운영담당자님에게 문의"])).toBe("운영 담당자");
    expect(pickStoryMaterial("document", ["주간   보고서에는 검토 의견 추가"])).toBe("주간 보고서");
    expect(pickStoryMaterial("document", ["가이드라인 확정"])).toBeNull();
    expect(pickStoryMaterial("food", ["쿠키런 실행"])).toBeNull();
    expect(pickStoryMaterial("tool", ["새엑셀파일 작성"])).toBeNull();
  });

  it("링크, 이메일, 파일 경로와 마크업 속에서만 나온 허용어는 쓰지 않는다", () => {
    expect(pickStoryMaterial("tool", ["링크 https://example.invalid/엑셀", "www.example.invalid/타이머"])).toBeNull();
    expect(pickStoryMaterial("person", ["디자이너@example.invalid에게 전송", "D:\\운영담당자\\공유"])).toBeNull();
    expect(pickStoryMaterial("document", ['파일 "C:\\팀 자료\\주간 보고서.docx" 열기', "docs/회의록.md 확인"])).toBeNull();
    expect(pickStoryMaterial("document", ["docs/(회의록).md", "https://example.invalid/docs/(주간보고서)"])).toBeNull();
    expect(pickStoryMaterial("document", ['<img alt="> 회의록" src=x> 작업', "[가이드](javascript:alert(0)) 수정"])).toBeNull();
    expect(pickStoryMaterial("food", ["&lt;script&gt;라떼&lt;/script&gt;", "<!-- 김밥 --> 주문"])).toBeNull();
  });

  it("참조 범위를 제외하고 제목의 설명에 있는 허용어를 사용한다", () => {
    expect(pickStoryMaterial("tool", ['엑셀(https://example.invalid/스프레드시트)로 작업', "타이머 설정"])).toBe("엑셀");
    expect(pickStoryMaterial("document", ["[인수인계서](https://example.invalid/file) 공유", "회의록 작성"])).toBe("회의록");
    expect(pickStoryMaterial("food", ["<img alt='샌드위치' src=x> 쿠키 가져오기"])).toBe("쿠키");
    expect(pickStoryMaterial("document", ["주간 <script>무관</script> 보고서 작성"])).toBe("보고서");
  });
});
