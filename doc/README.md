# coffeeTide 문서 인덱스

**커피 한 잔 하면서 오늘을 정리하는 AI 개인 비서**

연동이 없어도 manual/paste로 바로 시작할 수 있는, 연결되면 더 강력해지는 시간 관리 비서입니다.

- **기본 서비스 주소**: `https://coffee-tide.dongple.kr`
- **현재 릴리스 (2026-10-01)**: 웹 **1.2.4** · Windows 바리스타 **0.1.1**. Claude Code·Codex CLI 대화 연결 및 버전별 다운로드를 제공한다. 상세 범위와 검증은 [22 구현서](./22-terminal-ai-connector-implementation.md) 참고.
- **문서 대조 기준 (2026-09-23)**: 로컬 소스 `ea4bcb5`, 당시 웹 앱 **1.2.2**. 대화형 업무 조작·지식 아카이브·서버 AI 작업 복원·웹 미니카드·Windows 보조 앱·검색/상태 필터·기본 테마 변경을 반영했다. 운영 배포와 실계정·실기기 동작은 별도 검증 대상이다.
- **UI 명칭**: 화면의 AI 도우미는 **"AI 바리스타"** 입니다 (코드·API는 `copilot`).

---

## 현재 상태를 읽는 기준

- **소스 구현**: 경로·동작이 현재 코드에 존재함. 실제 계정이나 기기에서 성공했다는 뜻은 아니다.
- **자동 검증**: 실행한 명령·날짜·결과 범위만 의미한다. Mock 테스트는 외부 연동 증거가 아니다.
- **운영/실기기 검증**: 배포 환경·계정·기기를 지정한 별도 확인이 필요하다.
- 단계별 설계와 과거 검증 로그는 당시 기록으로 보존하며 현재 상태는 01 문서와 최신 상태 주석을 우선한다.

## 📁 문서 구조

```
doc/
├── README.md                        문서 인덱스 (이 문서)
├── 00-product-spec.md               제품 정본 기획서
├── 01-as-built-reference.md         구현 기준 기술 레퍼런스
├── 02-backlog.md                    실행형 백로그 (A~M 항목)
├── 03-source-fix-plan.md            소스 점검 계획 (K 항목)
├── 04-mobile-strategy.md            모바일 전략
├── 05-hybrid-app-release-guide.md   하이브리드 앱 출시 가이드
├── 16-ai-character-productivity-companion-architecture.md AI 캐릭터 컴패니언 & 생산성 연동 관계성 아키텍처
├── 17-ai-companion-growth-memory-system-design.md AI 컴패니언 성장·기억·지속 사용 시스템 설계
├── 18-ai-companion-natural-conversation-orchestration-design.md 자연 대화·업무 의도 라우팅 및 오케스트레이션 설계
├── 19-ai-companion-advanced-evolution-architecture-strategy.md 차세대 AI 컴패니언 고도화 및 아키텍처 진화 전략 (R&D)
├── 20-desktop-barista-mini-card.md  웹 미니카드·Windows 보조 앱·단축키·창 제어
├── 21-conversational-task-actions.md 대화형 업무 조작 계약과 검증
├── 22-terminal-ai-connector-implementation.md Claude Code·Codex CLI 대화 연결 구현서
├── 23-work-canvas-editor/           업무 캔버스·문서 에디터 통합 설계와 개발 안내
├── ai-completion-notifications.md   서버 AI 작업 결과 저장·복귀·푸시 운영 조건
├── spec/                            단계별 기능 상세 스펙 (phaseN)
└── legacy_timepilot/                구 TimePilot 시절 역사 문서
```

**파일명 규칙**

- 정본 문서: `NN-kebab-case.md` — **번호 순서 = 읽기 순서**. 새 정본 문서는 다음 번호를 이어서 부여합니다.
- 기능 스펙: `spec/phaseN-topic.md` — 기능이 도입된 단계(phase) 번호 + 주제.
- 역사 문서: `legacy_timepilot/` 하위에 원본명 그대로 보존 (참고 전용, 수정하지 않음).

---

## 📚 정본 문서 읽기 순서 (신규 개발 필독)

1. [`00-product-spec.md`](./00-product-spec.md)
   - 제품 정본 기획서. 무연동 우선 철학, 데이터 허브, 사용자 흐름, 성공 기준, 필수 요구사항.
2. [`01-as-built-reference.md`](./01-as-built-reference.md)
   - **현재 구현 코드 기준** 기술 레퍼런스(API 엔드포인트·환경변수·데이터모델·인증·코드 구조).
3. [`02-backlog.md`](./02-backlog.md)
   - 실행형 백로그. 정본 핵심 기능의 설계 기준과 작업 규약(검증 3종 세트·커밋 규칙).
4. [`03-source-fix-plan.md`](./03-source-fix-plan.md)
   - 소스 점검 결과(K1~K13)와 처리 상태 관리 문서. 처리 완료 항목은 `02-backlog.md`로 이관.
5. [`04-mobile-strategy.md`](./04-mobile-strategy.md)
   - 모바일 전략 (웹 우선, 하이브리드 앱 방향성).
6. [`05-hybrid-app-release-guide.md`](./05-hybrid-app-release-guide.md)
   - Capacitor 기반 하이브리드 앱 출시 가이드.
7. [`14-data-storage-ai-knowledge-architecture-plan.md`](./14-data-storage-ai-knowledge-architecture-plan.md)
   - Supabase·Google Drive·브라우저 저장소의 역할, 자료 관계, AI 파생 데이터와 단계별 전환 기준.
8. [`16-ai-character-productivity-companion-architecture.md`](./16-ai-character-productivity-companion-architecture.md)
   - 지능형 AI 캐릭터 컴패니언 & 생산성 연동 관계성 시스템(지문 분리 렌더러·5단계 호감도·티키타카 추천 칩·레벨별 보상).
9. [`17-ai-companion-growth-memory-system-design.md`](./17-ai-companion-growth-memory-system-design.md)
   - 성장·기억 기반 구현과 남은 제품 설계. 기본 off 및 킬스위치 조건을 확인하며 전체 설계를 구현 완료로 취급하지 않는다.
10. [`18-ai-companion-natural-conversation-orchestration-design.md`](./18-ai-companion-natural-conversation-orchestration-design.md)
   - 자연 대화·업무 의도 라우팅의 구현과 설계 계약. 대화형 업무 조작은 21 문서를 함께 읽는다.
11. [`19-ai-companion-advanced-evolution-architecture-strategy.md`](./19-ai-companion-advanced-evolution-architecture-strategy.md)
   - 인지 과학(수면 주기 기억 응고화) 및 최신 멀티에이전트·WebRTC 실시간 음성·Generative UI·프라이버시 라우터를 융합한 차세대 AI 컴패니언 고도화 및 R&D 전략 정본.

---

## 최근 기능·운영 문서

- [업무 캔버스 개발 인수인계](./23-work-canvas-editor/HANDOFF.md) · [개발 안내](./23-work-canvas-editor/README.md) · [1~3단계 개발 기준](./23-work-canvas-editor/STAGES-1-3.md) · [통합 설계](./23-work-canvas-editor/INTEGRATION.md) · [업무 에이전트 설계](./23-work-canvas-editor/SPEC.md) · [4단계 자동화 설계안](./23-work-canvas-editor/STAGE-4.md) · [HTML 시안](./23-work-canvas-editor/CoffeeTide-Canvas-Flow.html) (제품 적용 전)

- [웹 미니카드·데스크톱 연결·왼쪽 Shift 두 번](./20-desktop-barista-mini-card.md)
- [대화형 업무 조작·후보 선택·외부 저장 범위](./21-conversational-task-actions.md)
- [Claude Code·Codex CLI 연결 구현서](./22-terminal-ai-connector-implementation.md)
- [AI 작업 결과 저장·완료 알림·복귀 복원](./ai-completion-notifications.md)
- [모바일 세션 연속성](./12-mobile-session-continuity-plan.md), [하이브리드 컴팩트 모드](./13-hybrid-compact-mode-plan.md)
- [비용 관리·분석](./15-expense-management-analysis-plan.md)
- [OAuth 리다이렉트 설정](./07-auth-redirect-configuration.md), [로컬 AI 계획](./08-local-ai-enhancement-plan.md)
- [로컬 도구](./10-local-tools-document-agent-plan.md), [Cloud Tool Registry](./11-cloud-tool-registry-plan.md), [YouTube 뷰어](./11-youtube-viewer-recommendation-bundle-spec.md)

## 🧩 기능 상세 스펙 (`doc/spec/`)

| 문서 | 내용 | 상태 |
| :--- | :--- | :--- |
| [`phase3-implementation-plan.md`](./spec/phase3-implementation-plan.md) | AI Action Engine & 독립 세션 개편 마스터 계획 | ✅ 구현 완료 |
| [`phase3-ai-flow.md`](./spec/phase3-ai-flow.md) | AI 처리 엔진(Gemini) 아키텍처·프롬프트 규격 | ✅ 구현 완료 |
| [`phase3-execution-plan.md`](./spec/phase3-execution-plan.md) | 독립 세션·커넥션 매니저 단계별 개발 계획 | ✅ 구현 완료 |
| [`phase3-validation-log.md`](./spec/phase3-validation-log.md) | AI 예외 처리·로컬 Fallback 검증 규격 | ✅ 구현 완료 |
| [`phase5-write-back.md`](./spec/phase5-write-back.md) | 양방향 쓰기(Notion 완료 처리·Outlook 답장 초안) | ✅ 구현 완료 |
| [`phase6-llm-artifacts.md`](./spec/phase6-llm-artifacts.md) | 로컬 LLM 도구 산출물 수집 + Obsidian 미러링 | ✅ 구현 완료 |
| [`phase7-copilot-briefing.md`](./spec/phase7-copilot-briefing.md) | 브리핑 고도화(상황 맞춤 그리팅·시간대별 제안) | ✅ 구현 완료 (2026-07-22) |
| [`phase14-00-execution-roadmap.md`](./spec/phase14-00-execution-roadmap.md) | 데이터·저장소·AI 지식 구조 단계별 실행 로드맵 | 🔎 검증 중 |
| [`phase14-01-storage-safety.md`](./spec/phase14-01-storage-safety.md) | Drive 옵션·저장 상태·회귀 테스트 기반 | 🔎 검증 중 |
| [`phase14-02-data-contract-schema.md`](./spec/phase14-02-data-contract-schema.md) | 공통 데이터 계약·Supabase 스키마·RLS | 🔎 검증 중 |
| [`phase14-03-sync-offline.md`](./spec/phase14-03-sync-offline.md) | 항목 단위 동기화·최초 병합·오프라인 | 🔎 검증 중 |
| [`phase14-04-assets-relations-ai-artifacts.md`](./spec/phase14-04-assets-relations-ai-artifacts.md) | 원문·첨부·자료 관계·AI 파생 결과 | 🔎 검증 중 |
| [`phase14-05-cost-voice-quick-capture.md`](./spec/phase14-05-cost-voice-quick-capture.md) | 비용·음성 빠른 추가와 모바일 입력 | 🔎 검증 중 |
| [`phase14-06-ai-knowledge-retrieval.md`](./spec/phase14-06-ai-knowledge-retrieval.md) | 관계·근거 기반 AI 지식 검색 | 🔎 검증 중 |
| [`phase16-ai-character-productivity-companion.md`](./spec/phase16-ai-character-productivity-companion.md) | AI 캐릭터 컴패니언 & 생산성 연동 관계성 시스템 상세 스펙 | ✅ 구현 완료 (2026-09-01) |

> 스펙 문서는 **당시 설계 의도**의 기록입니다. "지금 코드가 하는 일"의 정본은 항상 [`01-as-built-reference.md`](./01-as-built-reference.md)입니다.

---

## 🏛️ 과거 레거시 문서 (`doc/legacy_timepilot/`)

구 프로젝트 명칭("TimePilot") 시절의 초기 단일 채널(Phase 1, Phase 2) 설계 및 브레인스토밍 기록은 역사 참고용으로 [`legacy_timepilot/`](./legacy_timepilot/) 하위에 안전하게 격리 보존되어 있습니다:

- `legacy_timepilot/0-prerequisites.md` ~ `5-validation_log.md` : 초기 Microsoft Graph API 연동 명세
- `legacy_timepilot/phase2_*.md` : 초기 Notion 연동 스펙
- `legacy_timepilot/timepilot_ai_os_architecture.md` : 초창기 AI Work OS 브레인스토밍 장기 비전서
