# coffeeTide

**커피 한 잔과 함께 오늘의 업무를 정리하고 실행하는 AI 업무 비서**

coffeeTide는 직접 입력과 붙여넣기만으로 바로 시작할 수 있고, 필요할 때 Google·Outlook·Notion·Obsidian 같은 외부 서비스를 연결해 확장하는 Next.js 기반 업무 대시보드입니다.

- 기본 운영 도메인: `https://coffee-tide.dongple.kr`
- 앱 버전: `1.2.10` · Windows 바리스타 다운로드: `0.1.1`
- 문서 대조 기준: 2026-09-23, 로컬 `ea4bcb5` (당시 앱 1.2.2)
- 기술 스택: Next.js 16.3 · React 19 · TypeScript · Supabase · Vitest

## 핵심 기능

- **무연동 우선 업무 관리**: manual/paste 입력, 파일 업로드, 빠른 캡처, 워크노트와 하위작업
- **AI 바리스타**: 오늘의 브리핑, 답변 근거, 예상 소요시간, 사용자 지정 호칭·말투·지침
- **페르소나 경험**: 카리나·AI 바리스타·김부장·칼퇴봇·채린이·베아트리체 공녀 프리셋과 사용자 지정 모드
- **자연 대화 시험 운영**: 일상 대화에는 업무 브리핑 형식을 강제하지 않고, 실제 업무 요청에만 업무 맥락과 도구를 연결
- **대화형 업무 조작**: 제목 기반 완료·메모 추가·검색·답장 초안, 모호한 대상은 후보 선택
- **작은 대화창**: 웹 미니카드와 선택적 Windows 보조 앱, 연결 조건에 따른 본체 최소화·복원
- **터미널 AI 대화**: Windows 바리스타 v0.1.1에서 Claude Code·Codex CLI의 기존 로그인으로 대화. 연결 설정과 검증 범위는 [구현서](doc/22-terminal-ai-connector-implementation.md) 참고
- **서버 AI 작업 복원**: 결과 저장·복귀 조회·조건부 완료 알림
- **AI 캔버스**: 답변을 별도 작업 공간에서 다듬고 팝업 창이나 분할 레이아웃으로 사용
- **생산성 도구**: 자동화 규칙, 팔로업, 퇴근 핸드오프, 타이머, 계산기, 날씨, 출퇴근, 바로가기
- **휴식·소식 번들**: 폴더별 도구 탐색과 X·Instagram·Threads·사이트 소식 모아보기. 인증 설정과 지원 범위는 [소식 번들 안내](doc/social-news-bundles.md) 참고
- **영상 보기 모드**: 듣기·축소·PiP·전체 보기, 재생 위치의 YouTube 원본 이동. 모바일 축소 보기와 PiP 실패 복원 지원
- **데이터 확장**: Google·Outlook·네이버 메일·카카오메일·Notion·Obsidian·로컬 문서·LLM 산출물, Supabase 기반 동기화와 지식 검색. 네이버·카카오 메일 연결 조건은 [네이버·카카오 메일 연동](doc/mail-imap-integration.md) 참고

## 데이터 표시 원칙

- Mock 모드에서는 외부 서비스의 실제 데이터가 아니라 **Mock/샘플 데이터**를 표시합니다.
- 클라우드 AI가 비활성화되어 있거나 호출에 실패하면 규칙 기반 로컬 엔진을 사용합니다. 이 결과는 Gemini가 생성한 답변이 아닙니다.
- Google·Outlook·Notion 등의 데이터는 해당 계정 인증과 연동이 완료된 경우에만 실데이터로 간주합니다.
- 출퇴근 API는 설정된 TAGO 정류소의 버스 도착정보를 조회합니다. 키·정류소 누락 또는 실패 시 안내하며, 자차 소요시간을 임의 생성하지 않습니다. 실제 키·기기 검증은 별도입니다.

## 문서

- [문서 인덱스](./doc/README.md)
- [제품 정본](./doc/00-product-spec.md)
- [구현 기술 레퍼런스](./doc/01-as-built-reference.md)
- [백로그](./doc/02-backlog.md)
- [모바일 전략](./doc/04-mobile-strategy.md)
- [데이터·저장소·AI 지식 아키텍처](./doc/14-data-storage-ai-knowledge-architecture-plan.md)

설계 문서는 목표와 의사결정을 설명하며, 실제 동작 여부는 현재 `main`의 코드와 검증 결과를 기준으로 판단합니다.

현재 구현·자동 검증·운영 검증의 구분은 [기술 레퍼런스](./doc/01-as-built-reference.md), 최근 기능은 [웹 미니카드·데스크톱](./doc/20-desktop-barista-mini-card.md)과 [대화형 업무 조작](./doc/21-conversational-task-actions.md)을 참고하세요.
