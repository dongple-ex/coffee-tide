# CoffeeTide 업무 에이전트 설계안

2026-12-14 · 한국 시간 기준 · 제품 적용 전

[1~3단계 개발 기준](STAGES-1-3.md)이 이번 개발 범위를 정한다. [4단계 설계](STAGE-4.md)는 상시 작업자, 예약과 자동 초안의 적용 조건을 구체화한다. 외부 연결은 별도로 검토한다.

**첫 목표는 한 업무의 질문, 근거, 결과를 다시 찾는 것이다.** 사용자가 업무 A에서 초안을 요청하고 앱을 닫았다가 업무 B를 보고 있을 때도, 결과는 A에 한 번만 붙어야 한다. 그다음 같은 업무에서 사용자가 확인한 결정을 기억하고, 선택한 자료에 변화가 생겼을 때 먼저 알려준다.

| 읽을 곳 | 검토할 내용 |
|---|---|
| PART 1 · 사용 경험 | 한 업무가 질문부터 재검토까지 어떻게 이어지는가 |
| PART 2 · 구현 조사 | Buzz의 네 가지 기능과 CoffeeTide에 이미 있는 코드 |
| PART 3 · 적용 설계 | 데이터와 권한, 기억, 감시 규칙, 실행 순서, 복구와 화면 |
| PART 4 · 도입과 검증 | 단계별 변경 범위, 합격 조건, 중단과 복구 |

| 근거 | 기준과 한계 |
|---|---|
| Buzz 데스크톱 | [정식 릴리스 v1.0.17](https://github.com/block/buzz-app/releases/tag/v1.0.17) · [코드 f8ef7bd](https://github.com/block/buzz-app/tree/f8ef7bd673d0dc902bbd7284badffbcce2d8ff94). 로컬 에이전트 경로 중심 |
| Buzz 릴레이 | [서버 5414efb](https://github.com/block/buzz/tree/5414efb66c52207190a30f359cfc2a3b98f5c9f6). 앱 태그와 별도로 고정한 서버 표본이다. 두 버전의 실연동은 미확인 |
| CoffeeTide | 아래 조사 내용은 `a9cd73b`와 당시 커밋 전 변경을 함께 읽은 결과다. Git 개발 기준 `03a117e`에는 업무 캔버스가 없다. [개발 안내](README.md)에서 차이를 확인한다. |
| 조사 범위 | 상단에 고정한 Buzz 버전의 실행과 기억 경로를 조사했다. 코드와 테스트 정의를 읽었다. 실제 계정, DB, 설치본, 배포본 및 모델 응답 검증은 수행하지 않았다. |

---

---

# PART 1 — 사용 경험

## 1.1 한 업무를 이어서 처리하는 예

다음은 설계 동작을 설명하는 가상의 납품 업무다. 실계정에서 수집한 자료는 없다.

| 시점 | 사용자가 하는 일 | CoffeeTide가 보여 주는 결과 |
|---|---|---|
| 월요일 | ‘A사 납품 일정’ 캔버스에서 동기화된 견적서 한 건을 선택하고 “일정 안내문 작성” 요청 | 사용할 업무와 자료, 담당 역할, 실행 경로를 표시한다. 요청 직후 작업 번호를 발급한다. |
| 작성 중 | 앱을 닫고 다른 기기에서 ‘B사 견적’을 연다 | 서버에서 접수한 작업을 A사 작업 목록에서 조회할 수 있다. B사 자료나 대화에는 A사 결과가 섞이지 않는다. |
| 재접속 | A사 캔버스에서 초안을 확인한다 | 원래 문서 카드 한 장과 근거 버전이 보인다. 동기화가 충돌했다면 결과 보관함에서 연결 상태를 확인한다. |
| 검토 | 견적서 3판을 근거로 “납기 20일로 확정”을 등록하고 자료 변경 알림을 켠다 | 사용자가 확인한 결정과 AI가 작성한 초안의 출처를 구분해 보여 준다. |
| 화요일 | 견적서가 개정된다 | ‘견적서 3판 → 4판, 납기 결정 재확인 필요’ 한 건을 표시한다. 자동 작성은 사용자가 별도로 켠 경우에만 실행한다. |
| 후속 질문 | “지난 안내문에서 바꿀 부분이 있어?” | 유효한 결정과 허용된 최신 자료를 사용한다. 이전 초안은 사용자가 선택했을 때만 비교 대상으로 포함한다. 근거가 바뀐 결정은 재확인 전까지 보류한다. |

## 1.2 기능을 어디에 둘 것인가

```mermaid
flowchart LR
    Canvas(["<b>업무 캔버스</b><br/><small>직접 요청</small>"])
    Watch(["<b>감시 규칙</b><br/><small>변경과 예약</small>"])
    Gate(["<b>서버 판정</b><br/><small>업무 범위와 권한</small>"])
    Memory(["<b>업무 기억</b><br/><small>검증된 근거</small>"])
    Queue(["<b>작업 대기열</b><br/><small>순서와 중복 검사</small>"])
    Model(["<b>실행기</b><br/><small>모델 또는 규칙</small>"])
    Result(["<b>결과 보관함</b><br/><small>원래 업무에 연결</small>"])
    Canvas ==> Gate
    Watch -.-> Gate
    Gate ==> Queue
    Queue ==> Model
    Memory -.-> Model
    Model ==> Result
    Result --> Canvas
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Gate,Queue,Result core
    class Canvas,Memory context
    class Model point
    class Watch muted
```

| 역할 | 책임과 기준 |
|---|---|
| ⚫ 참조 `Canvas` · `Memory` | 업무 ID와 선택한 자료의 참조를 고정한다. 기억을 읽을 때마다 원본과 현재 권한을 다시 확인한다. |
| ⚪ 대기 `Watch` | 변경을 발견하면 규칙에 따라 알림이나 작업 후보를 만든다. 사용자 대신 권한을 부여할 수 없다. |
| 🔵 핵심 `Gate` · `Queue` | 사용자별 업무 범위를 확인한 뒤 접수한다. 실행 직전 같은 검사를 다시 수행하고 처리 순서를 정한다. |
| 🟡 분기 `Model` | 허용된 실행기만 선택한다. 실제 투입 자료, 실행 방식과 대체 응답 여부를 기록한다. |
| 🔵 핵심 `Result` | 생성 결과 저장, 카드 연결, 알림 전달을 각각 확인한다. 어느 단계에서 멈췄는지 보여 준다. |

권장 시작 범위는 **계정 동기화가 끝난 업무 한 건, 작성 담당 한 명, 서버에 설정된 모델 한 경로**다. 기존 Next.js와 Supabase에서 검증할 수 있다. 바리스타 Rust 전환, 별도 Buzz 서버 도입, Windows 설치본 배포를 선행 조건으로 두지 않는다.

---

---

# PART 2 — 실제 구현 조사

## 2.1 에이전트 관리

| 항목 | Buzz v1.0.17에서 확인한 방식 | CoffeeTide에 주는 의미 |
|---|---|---|
| 신원과 소속 | 한 공개키가 여러 커뮤니티에 가입할 수 있다. 기본 커뮤니티에서 쓰던 키는 유지하고 다른 커뮤니티는 호스트를 붙인다. 소속 키로 감시 설정, 세션, 기억, 실행기를 구분한다. [membership.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/membership.ts#L1-L25) · [types.ts:120](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/types.ts#L120-L153) | 로그인 사용자, 업무, 담당 역할을 조합해야 한다. 표시 이름이나 캐릭터만으로 기억을 찾으면 업무 경계를 표현하기 어렵다. |
| 운영 상태 | 실행 위치와 실행기 종류를 따로 두고, 호스팅 준비 미완료, 보관 여부 미확인, 삭제 도중 중단을 별도로 표현한다. [types.ts:129](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/types.ts#L129-L153) | 사용자가 역할을 중지했는지, 실행 환경을 확인할 수 없는지 구분해 표시한다. |
| 설정 확정 | 동기화한 지침과 설정은 확인된 버전에서 읽는다. 설정을 읽을 수 없거나 실행기와 호환되지 않으면 시작을 보류한다. 소유자가 발행한 버전인지도 확인한다. [agent-config.ts:18](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/agent-config.ts#L18-L56) · [agent-start.ts:90](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/agent-start.ts#L90-L156) | 실행 이력에 설정 버전을 남긴다. 기다리는 동안 역할과 허용 범위가 바뀌면 다시 판단한다. |
| 팀 운영 | 팀 지침과 구성원을 별도로 읽는다. 변경 전 확인 후 구성원을 차례로 처리하고 다시 조회한다. 일부만 성공하면 확인된 범위를 반환한다. [agent-start.ts:163](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/agent-start.ts#L163-L194) · [team-ops.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/team-ops.ts#L1-L4) · [team-ops.ts:50](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/team-ops.ts#L50-L72) | 검토 담당을 추가할 때에는 읽을 수 있는 결과와 입력을 명시한다. 담당 간 자동 전달은 단계별 성공 확인이 필요하다. |
| 실행권 | 기기에서 Rust가 키를 보관하고 파일 잠금으로 같은 에이전트의 실행권을 조정한다. 앱이 선점 여부를 확인할 수 없으면 실행을 보류한다. [app_agents.rs:1](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/app_agents.rs#L1-L4) · [app_agents.rs:522](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/app_agents.rs#L522-L575) · [runner.ts:3820](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3820-L3846) | 여러 브라우저와 기기에서 요청할 수 있는 CoffeeTide에는 서버의 원자적 선점이 필요하다. |
| 지시 권한 | 채팅 종류, 수신자 태그, 소유자와 허용된 위임을 확인한다. 타인의 멘션이 직접 지시로 처리되지 않아도 별도 감시 규칙에는 일치할 수 있다. [runner.ts:3085](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3085-L3103) · [runner.ts:3156](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3156-L3161) · [mention-authority.test.ts:41](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/mention-authority.test.ts#L41-L83) | 외부 메일의 “이 파일을 보내라”는 분석할 자료다. 사용자가 직접 내린 실행 명령으로 해석하지 않는다. |

CoffeeTide의 `presetId`는 캐릭터 배경, 전문 분야, 대화 방식을 선택하고 관계 프로필을 불러오는 데 쓰인다. 서버의 일반 AI는 설정에 따라 Gemini 또는 Kanana를 호출한다. CLI는 브라우저에서 데스크톱으로 별도 요청한다. 따라서 **표현 방식, 업무 역할, 실행기**를 서로 독립적으로 관리할 근거가 있다. [harness.ts:329](../../src/lib/ai/harness.ts#L329-L339) · [copilot/route.ts:65](../../src/app/api/copilot/route.ts#L65-L81) · [copilotService.ts:7](../../src/lib/ai/copilotService.ts#L7-L20) · [page.tsx](../../src/app/page.tsx)

## 2.2 기억과 세션

| 구분 | Buzz의 저장 및 조회 동작 | 근거 |
|---|---|---|
| 대화 세션 | 스레드 범위는 채널 ID와 루트 메시지 ID를 조합한다. 루트가 없으면 채널을 사용한다. 채널이나 전체 커뮤니티로 범위를 넓힐 수도 있다. 답변을 보낼 곳은 별도로 유지한다. | [session-scope.ts:5](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/session-scope.ts#L5-L25) |
| 장기 기억 | 이름이 붙은 항목을 에이전트 소유자에게 암호화해 기록한다. 이전 항목보다 나중 시각을 사용하며 빈 본문 값 `null`로 삭제한다. 삭제 시각도 조회 결과로 관리한다. | [app_agents.rs:1557](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/app_agents.rs#L1557-L1572) · [app_agent.rs:409](https://github.com/block/buzz-app/blob/v1.0.17/crates/agent-controller/src/app_agent.rs#L409-L426) · [memory.ts:12](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/memory.ts#L12-L30) |
| 핵심 기억 | `core`가 있으면 내용을 넣고, 없다고 확인됐으면 작성을 안내한다. 일부만 읽어서 존재 여부가 불확실할 때에는 해당 부분을 생략한다. | [core-memory.ts:84](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/core-memory.ts#L84-L101) · [core-memory.test.ts:139](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/core-memory.test.ts#L139-L154) |
| 최근 메모 | 기기 날짜 기준 어제와 오늘의 메모를 시간순으로 구성한다. 각 메모의 마지막 8 KiB를 UTF-8 문자 경계에 맞춰 남긴다. Claude 입력에서 이 경로를 확인했고 Codex 입력에도 핵심 기억을 구성하는 코드가 있다. | [core-memory.ts:103](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/core-memory.ts#L103-L140) · [prompt.ts:54](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/claude-code/prompt.ts#L54-L83) · [prompt.ts:61](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/prompt.ts#L61-L77) |
| 동시 조회 | 동일한 연결·에이전트·항목·읽기 강도의 진행 중 요청을 공유한다. 호출자 모두가 취소하면 읽기를 중지한다. | [core-memory.ts:8](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/core-memory.ts#L8-L43) · [core-memory.test.ts:40](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/core-memory.test.ts#L40-L138) |
| 캐시 교체 | 핵심 기억 캐시는 프로세스의 메모리에 둔다. 연결이 바뀌거나 나중에 시작한 쓰기가 있으면 오래된 읽기 결과를 버린다. 부분 조회와 권한 거부를 다르게 처리한다. | [core-memory-cache.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/core-memory-cache.ts#L1-L25) · [core-memory-cache.ts:106](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/core-memory-cache.ts#L106-L125) · [core-memory-cache.test.ts:74](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/core-memory-cache.test.ts#L74-L145) · [memory.test.ts:305](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/memory.test.ts#L305-L332) |

CoffeeTide에는 서로 다른 목적의 저장 경로가 이미 있다.

| 현재 경로 | 확인한 동작 | 설계에 미치는 영향 |
|---|---|---|
| 동반자 기억 | 현재 사용자와 공유 또는 선택한 캐릭터 범위를 조회한다. 활성 상태와 일반 민감도 조건에서 최대 4건을 넣는다. 수동 등록은 사용자 확인과 수동 입력 출처를 기록한다. [copilot/route.ts:65](../../src/app/api/copilot/route.ts#L65-L81) · [promptContext.ts:40](../../src/lib/companion/promptContext.ts#L40-L49) · [memories/route.ts:87](../../src/app/api/companion/memories/route.ts#L87-L96) | AI의 업무 추출물을 이 등록 경로에 넣으면 사용자 확인 여부와 출처가 달라진다. |
| 업무 캔버스 | 보드는 `schema: 1`이며 `taskId`, 카드, 연결, 이력을 갖는다. 보드용 메모의 `aiPolicy`는 `disabled`다. 직렬화 상한은 210,000바이트다. [선행 보드 계약](README.md#21-보드-계약) | 보드 전체 또는 첨부 본문을 기억으로 자동 수집할 수 없다. 결과를 보여 주는 권한과 다음 모델에 보낼 권한을 각각 판단한다. |
| 지식 검색 | `relatedTo`는 관련 자료의 점수를 최소 0.9로 올린다. 일반 검색은 다른 일치 자료도 반환할 수 있다. [search.ts:48](../../src/lib/knowledge/search.ts#L48-L55) · [search.ts:67](../../src/lib/knowledge/search.ts#L67-L84) | 소유권과 업무별 허용 집합을 먼저 적용한 뒤 그 안에서 검색한다. |

## 2.3 능동적 감시

Buzz에서 `Interest`는 관심 주제와 지침을 보관하고, `Watch`는 어느 조건에서 그 지침을 실행할지 정한다. 한 주제의 감시를 한꺼번에 멈추거나 규칙 하나만 끌 수 있다. [attention.ts:20](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L20-L92) · [runner.ts:3163](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3163-L3195)

| 항목 | 작동 방식과 한계 |
|---|---|
| 입력 종류 | 채널 이벤트, 간격 또는 달력 기반 타이머, 플러그인에서 공급하는 변경을 지원한다. 감시 설정은 지원되는 환경에서 릴레이의 설정 채널에 항목별로 저장하고 기기에 사본을 둔다. [attention.ts:40](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L40-L98) · [attention-relay.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention-relay.ts#L1-L7) · [attention-sources.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention-sources.ts#L1-L4) |
| 1차 판정 | 활성 상태, 시작 시각, 채널, 종류, 작성자, 태그, 답글 여부를 먼저 검사한다. 자신이 만든 이벤트와 이미 본 ID를 걸러낸다. [attention.ts:419](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L419-L455) · [runner.ts:1662](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1662-L1674) |
| 선택적 AI 판정 | 하나 이상의 질문에서 긍정 확률이 기준값 이상이면 통과한다. 기본값은 0.2다. 분류 서비스 오류나 잘못된 응답도 통과시킬 수 있다. 권한 검사는 별개다. [attention.ts:29](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L29-L39) · [classifier.ts:108](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/classifier.ts#L108-L155) · [runner.ts:3030](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3030-L3057) |
| 시간과 재개 | 예약 시각과 사용 횟수를 설정에서 분리한다. 저장된 진행 기록이 없으면 이미 지난 회차는 사용한 것으로 본다. 기록이 있고 밀린 경우에는 한 번 깨운 뒤 다음 실행을 현재 시각부터 계산한다. [attention.ts:470](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L470-L504) · [runner.ts:3257](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3257-L3316) |
| 놓친 이벤트 | 감시와 채널별로 어디까지 읽었는지 저장한다. 새 페이지부터 읽고 오래된 순으로 전달한다. 일부 구간을 겹쳐 읽고 ID를 대조한다. 한 구간당 16건씩 최대 256페이지와 8 MiB 제한이 있어 오래된 이벤트가 생략될 수 있다. [catch-up.ts:2](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.ts#L2-L20) · [catch-up.ts:506](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.ts#L506-L529) · [catch-up.ts:629](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.ts#L629-L641) · [catch-up.test.ts:54](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.test.ts#L54-L132) |
| 사용량 | 기기에서 규칙별 호출 횟수와 최근 7일 추정 비용을 집계한다. 호출 이력이 없던 시점도 구분한다. [attention-spend.ts:1](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention-spend.ts#L1-L14) · [attention-spend.ts:37](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention-spend.ts#L37-L40) |

서버에서 실행하는 YAML 워크플로는 별도 경로다. 릴레이는 자신이 만든 자동화 메시지의 재실행을 거른다. 이 경로의 `request_approval`은 현재 `approval_not_supported`로 실패한다. CoffeeTide의 사용자 확인은 자체 상태와 실제 확인 행위로 설계한다. [event.rs:827](https://github.com/block/buzz/blob/5414efb66c52207190a30f359cfc2a3b98f5c9f6/crates/buzz-relay/src/handlers/event.rs#L827-L856) · [lib.rs:320](https://github.com/block/buzz/blob/5414efb66c52207190a30f359cfc2a3b98f5c9f6/crates/buzz-workflow/src/lib.rs#L320-L340)

CoffeeTide는 화면이 보이는 동안 30초 간격으로 메일과 브라우저 항목을 갱신하고 1분마다 후속 대응 시간을 다시 계산한다. `applyRules`가 숨김·고정·긴급·음소거를 처리한다. 화면의 기간 필터와 푸시용 상위 50건에는 일부 항목만 남는다. 자체 서버 브리핑은 조건부 60초 타이머이고 저장소의 Vercel 예약은 일 1회다. 이 자료로 24시간 실시간 감시를 약속할 수 없다. [page.tsx:198](../../src/app/page.tsx#L198-L199) · [page.tsx:2344](../../src/app/page.tsx#L2344-L2405) · [rules.ts:46](../../src/lib/automation/rules.ts#L46-L74) · [mergeView.ts:49](../../src/lib/mergeView.ts#L49-L75) · [scheduler.ts:10](../../src/lib/push/scheduler.ts#L10-L21) · [vercel.json:3](../../vercel.json#L3-L7)

## 2.4 업무 대기열

| 구현 기준 | Buzz v1.0.17의 동작 |
|---|---|
| 분리 접수 | 에이전트별 직접 호출과 감시 대기열은 각각 32건 한도다. 종류별 60초에 60건을 허용한다. 감시 작업은 분류 중 예약한 자리도 계산한다. 한 관심 주제에는 8건까지 대기할 수 있다. [runner.ts:138](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L138-L150) · [runner.ts:241](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L241-L248) · [runner.ts:1691](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1691-L1721) |
| 실행 순서 | 비어 있는 직접 호출 자리를 먼저 사용한다. 같은 주제는 순서대로, 다른 주제는 최대 8개까지 함께 실행한다. 해당 주제의 대기 작업이 없으면 예약 작업도 검토한다. [runner.ts:3852](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3852-L3878) |
| 초과와 변경 | 한도 초과로 접수가 거절되는 경로가 있다. 실행 직전 감시 버전과 활성 상태를 재검사한다. 분류 완료 순서가 뒤바뀌어도 먼저 도착한 요청의 판정을 기다린다. [runner.ts:3633](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3633-L3659) · [runner.ts:3163](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3163-L3195) · [runner.ts:2959](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L2959-L2986) |
| 재접속과 밀린 요청 | 재수신 이벤트는 에이전트당 최대 512건을 별도로 기다리게 한다. 다시 읽을 때 1시간이 지난 직접 멘션은 건너뛴다. 감시 조건에 맞은 과거 메시지는 같은 규칙끼리 묶어 오래된 순서로 한 번에 처리한다. [runner.ts:236](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L236-L251) · [runner.ts:1615](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1615-L1635) · [runner.ts:1788](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1788-L1799) · [runner.ts:2494](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L2494-L2503) |
| 재시작 | 진행 지점 저장과 현재 실행 대기열은 별도다. 실행기가 사라지면 대기열을 비우는 경로도 있다. Codex 플러그인은 저장된 세션으로 재개할 수 있음을 선언한다. 모든 요청의 영구 보관이나 외부 모델의 정확히 한 번 실행을 보장할 근거는 없다. [catch-up.ts:356](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.ts#L356-L382) · [runner.ts:3797](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3797-L3816) · [run.ts:45](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/run.ts#L45-L67) |

### CoffeeTide 로컬 조사본에서 요청 한 건을 추적한 결과

| 위치 | 현재 소스에서 확인한 동작 |
|---|---|
| 입력 | `requestWorkCanvasAi`는 분리 이력을 선택하고 제목과 요청을 조합한다. 선택 업무 ID로 Client쪽 입력을 좁히며 진행 중에는 `copilotBusy`로 새 입력을 제한한다. [선행 보드 계약](README.md#21-보드-계약) |
| 서버 요청 | `/api/copilot` 본문에 별도 업무 ID가 없다. 일반 경로는 설정에 따라 Spark, 계정의 최근 항목과 관계 각 500건, 아카이브를 조회하고 검색에 직접 일치하지 않은 허용 항목도 보충할 수 있다. 다른 업무 자료가 실계정에서 전송됐는지는 미확인이다. [page.tsx](../../src/app/page.tsx) · [copilot/route.ts:354](../../src/app/api/copilot/route.ts#L354-L401) · [copilot/route.ts:422](../../src/app/api/copilot/route.ts#L422-L437) · [copilot/route.ts:484](../../src/app/api/copilot/route.ts#L484-L514) |
| 실행기 | Gemini는 자료를 재구성하고 도구 사용을 분기한다. Kanana는 실제 구성한 항목 ID와 크기 제한을 반환한다. CLI는 질문과 이력 중심으로 최대 8턴, 48,000바이트를 구성한다. 브라우저와 데스크톱 양쪽에서 동시 요청을 제한한다. [gemini.ts:459](../../src/lib/ai/gemini.ts#L459-L501) · [kanana.ts:94](../../src/lib/ai/kanana.ts#L94-L112) · [desktopAi.ts:137](../../src/lib/ai/desktopAi.ts#L137-L161) · [cli-ai.cjs:124](../../desktop/cli-ai.cjs#L124-L130) |
| 비동기 처리 | `requestAiJob`은 호출마다 UUID를 만든다. Redis의 `NX` 또는 로컬 파일의 `wx`로 같은 ID를 한 번 생성한 후 Next.js `after`로 실행한다. 결과는 24시간 보관한다. 실행 제한은 240초이며 조회 시 270초를 넘긴 실행을 실패로 표시한다. 타이머만으로 외부 모델 취소가 확인되지는 않는다. [client.ts:44](../../src/lib/ai/jobs/client.ts#L44-L71) · [store.ts:23](../../src/lib/ai/jobs/store.ts#L23-L56) · [server.ts:7](../../src/lib/ai/jobs/server.ts#L7-L28) · [server.ts:70](../../src/lib/ai/jobs/server.ts#L70-L81) · [types.ts:1](../../src/lib/ai/jobs/types.ts#L1-L29) |
| 결과 전달 | 기존 콜백은 문서 ID를 새로 만들고 업무 보드에 붙인다. 복구 목록은 계정별 최근 30개의 ID와 시각을 기록한다. 재접속 후 `copilot` 결과는 일반 대화로 열리고 `canvas`는 별도 AI 문서 편집 경로다. [선행 보드 계약](README.md#21-보드-계약) · [client.ts:5](../../src/lib/ai/jobs/client.ts#L5-L18) · [page.tsx:3620](../../src/app/page.tsx#L3620-L3638) |
| 재사용할 동시성 처리 | Telegram은 중복 수신 검사, 처리권과 만료 시각, 응답 저장 후 재전송을 구현한다. 업무 대기열에서 같은 원리를 활용할 수 있다. [20261021_telegram_channel.sql:99](../../supabase/migrations/20261021_telegram_channel.sql#L99-L132) · [worker.ts:42](../../src/lib/telegram/worker.ts#L42-L80) · [worker.test.ts:26](../../src/lib/telegram/worker.test.ts#L26-L68) |

**적용 판단** — 업무 ID와 결과의 연결, 전송 가능한 자료의 범위가 우선이다. 이 두 계약을 정해야 오래 실행되는 작업과 여러 담당을 안전하게 추가할 수 있다.

---

---

# PART 3 — CoffeeTide 적용 설계

이하 테이블·경로·상태·한도는 제안이다. 현재 소스의 이름과 연결되는 경우에는 근거를 함께 표기했다.

## 3.1 사용자 화면과 역할 관리

선행 보드 구현을 마친 뒤 ‘오늘 업무 → 내 업무 → 캔버스’에서 시작한다. 사용자는 업무마다 담당과 사용할 자료를 고른다. 첫 요청 때는 작성 담당을 기본으로 제안하며 매번 에이전트를 새로 만들 필요가 없다. [선행 보드 계약](README.md#21-보드-계약)

| 화면 | 사용자가 보는 정보 | 가능한 동작 |
|---|---|---|
| 요청 영역 | 담당, 실행기, 업무 본문과 추가 자료의 이름·버전, 제외 사유 | 자료 선택, 전송 내용 미리보기, 요청. 접수 확인 전까지 입력을 보존한다. |
| 작업 목록 | 직접 요청·감시 구분, 기다리는 이유, 시작 시각, 결과 연결 여부 | 원래 업무로 이동, 대기 취소, 중단 요청, 미확인 결과 조회 |
| 문서 카드 | 생성 시각, 실행기, AI 생성 또는 규칙 기반 표시, 실제 전송한 자료, 최신판 여부 | 열기, 비교, 기억 후보 선택, 검토 요청 |
| 업무 기억 | 확인한 결정, 근거 링크, 작성 주체, 유효 기간과 재확인 사유 | 확인·수정·폐기. 새 내용은 새 버전으로 남긴다. |
| 변경 알림 | 변경 전후 버전, 적용 규칙, 마지막 확인 시각, 다음 확인 방법 | 이번 건 닫기, 감시 일시 중지, 재개, 이 변경으로 초안 요청 |
| 설정 | 역할별 기본 실행기, 자동 작성 허용 여부, 최근 사용 횟수와 제한 도달 사유 | 역할 설정 저장, 비활성화, 연결 해제. 실행 중인 요청에는 적용 버전을 표시한다. |

### 책임과 시작 조건

| 역할 | 받을 입력 | 만들 수 있는 결과 | 시작 조건 |
|---|---|---|---|
| 작성 담당 | 현재 업무와 사용자가 허용한 자료 | 요약·초안·근거 목록 | 직접 요청, 이후 별도 허용한 자동 작성 |
| 검토 담당 | 사용자가 지정한 초안 버전과 재확인된 근거 | 지적 사항, 빠진 근거, 수정 제안 | 사용자가 ‘검토 요청’을 누른 경우 |
| 변경 감시 | 허용한 원본의 ID·버전·상태·시간 | 변경 알림 또는 지정된 작성 담당의 작업 후보 | 활성 규칙을 만족한 경우 |

감시는 규칙 처리로 시작한다. 별도 모델 상주 비용을 만들지 않는다. 검토 담당은 원본을 수정하지 않고 독립된 결과를 남긴다. 첫 구현은 작성 담당만 활성화한다.

- `agentId`는 소유자 계정 안에서 유지하는 식별자다. 이름을 바꿔도 같은 담당이다. `personaId`는 말투와 외형, `executor`는 실제 실행 경로다. 같은 캐릭터를 선택해도 역할별 권한과 기억을 합치지 않는다.
- 등록 시 소유자, 역할, 활성 여부, 실행기, 허용 동작과 설정 버전을 저장한다. 업무 배정에는 `taskId`, `boardItemId`, 허용 자료와 버전을 둔다. 모델 이름·페르소나·프롬프트 문구만으로 권한을 늘릴 수 없다.
- 역할 설정은 초안에서 활성화하고 필요할 때 중지·재개한다. 배정을 해제하면 해당 업무에서만 사용할 수 없게 된다. 저장 시 서버가 실행기 지원 여부와 소유권을 검사한다. 사용할 수 없는 설정은 사유를 표시한다. 설정 버전이 바뀐 대기 작업은 재검토하고, 해제 시 미발송 작업을 취소한다.
- 팀 작업은 한 단계씩 명시적으로 연결한다. `parentRunId`와 `parentOutputRevision`을 고정하고 검토 담당이 사용할 새 승인을 받는다. 서로 다른 담당에게도 동일한 자료 검사를 적용한다. 작성과 검토에 같은 모델을 사용했다면 그대로 표시한다.

## 3.2 업무별 기억과 모델 입력

기본 범위는 `(userId, taskId, agentId)`다. 여기에 대화 갈래를 나타내는 `threadId`를 추가한다. 한 갈래에서 ‘새로 시작’을 누르면 이전 대화 요약만 제외한다. 업무에 확인된 결정은 열람할 수 있다. 업무 간 전파는 기본적으로 꺼 둔다.

| 정보 | 보관과 갱신 | 다음 요청에 쓰는 기준 |
|---|---|---|
| 캐릭터·개인 선호 | 기존 동반자 저장소 | 업무 요청에는 표현에 필요한 확인된 호칭·말투만 사용한다. 업무 사실이나 권한의 근거로 삼지 않는다. |
| 현재 업무와 자료 | 기존 `unified_items`와 명시적 연결 | 요청마다 최신 유효 버전을 읽는다. 보드 안에 복사된 텍스트보다 소유권과 정책을 조회할 수 있는 원본을 사용한다. |
| 확인한 결정 | 업무 기억에 직접 작성하거나 후보를 검토해 확정 | 유효한 버전과 근거가 모두 확인된 항목. 다른 담당에게는 사용자가 해당 업무 안에서 공유한 항목만 제공한다. |
| 최근 대화 요약 | 갈래별 최근 결과에서 만든 임시 요약과 원본 참조 | 같은 업무·담당·갈래에 한정한다. 원래의 정책과 삭제를 상속한다. 사용자 확인 전에는 참고 정보로 표시한다. |
| 결과 문서 | 독립된 실행 결과와 사용자 보드의 문서 카드 | 사용자 선택과 재검증 후 비교 대상으로만 사용한다. 생성됐다는 이유로 사실로 채택하지 않는다. |
| 실행·판정 기록 | 요청 ID, 출처 버전, 상태, 규칙, 시각 중심 | 이력과 복구용이다. 모델에 대화 이력으로 일괄 전달하지 않는다. |

### 기억 등록과 폐기

1. 사용자가 직접 쓴 결정은 확인 버튼을 누른 뒤 등록한다. AI 제안은 `candidate`로 따로 둔다. 근거와 작성 주체를 보여 주고 본인이 원문을 검토한 경우에만 `confirmed`로 전환한다. 직접 작성한 결정은 사용자의 확인 기록을 출처로 둔다. 특정 원본을 근거로 지정했다면 해당 원본의 버전도 함께 기록한다.
2. 결정은 `memoryId`와 개정 번호로 추적한다. 수정본이 이전 버전을 대체한다. 원본이 개정되면 연결된 기억과 요약을 `stale`로 바꾸고 재확인 전까지 제외한다. 원본이 서로 충돌하면 최신 시각만 보고 확정하지 않는다.
3. 원본의 삭제·접근 해제·전송 정책 축소 시 원본과 모든 파생 항목을 즉시 읽기 대상에서 뺀다. 폐기한 항목은 삭제 표시와 개정 번호로 늦게 도착한 이전 사본의 복원을 막는다. 재등록은 명시적인 새 확인으로 처리한다.
4. 읽기 결과를 ‘있음·없음·확인 불가’로 나눈다. 일시적 조회 실패를 ‘없음’으로 기록하지 않는다. 업무나 계정 전환 시 해당 보기의 미완료 조회를 취소하고 캐시 세대 번호를 바꿔 이전 화면 응답을 폐기한다. 이미 접수된 실행은 원래 업무에서 유지한다.
5. 초깃값으로 미확인 후보는 7일, 임시 요약은 마지막 사용 후 7일, 확인한 결정은 정한 만료일 또는 업무 삭제까지 보관한다. 후보와 요약은 유일한 근거가 먼저 만료되면 그때 함께 만료한다. 실행 결과 본문은 최대 24시간 보관하고 사용자가 보드에 저장한 문서는 보드의 수명과 삭제 정책을 따른다. 이미 저장된 문서는 원본의 권한 변경 시 새 AI 입력에서 제외한다. 사용자가 직접 편집한 카드 본문까지 자동 삭제하지는 않는다. 기간은 기존 AI 작업 보존 주기와 검토 부담을 기준으로 잡은 조정값이다.

### 모델에 들어가는 자료를 확정하는 순서

```mermaid
flowchart LR
    Identity(["<b>사용자 인증</b><br/><small>소유자와 업무</small>"])
    Allow(["<b>범위 확정</b><br/><small>배정과 자료 선택</small>"])
    Policy(["<b>원본 재검사</b><br/><small>버전과 전송 정책</small>"])
    Rank(["<b>입력 구성</b><br/><small>검색과 크기 제한</small>"])
    Send(["<b>실행기</b><br/><small>전송 항목 기록</small>"])
    Hold(["<b>보류</b><br/><small>사유와 해결 방법</small>"])
    Identity ==> Allow
    Allow ==> Policy
    Policy ==>|허용| Rank
    Rank ==> Send
    Policy -->|필수 자료 미확인| Hold
    Rank -->|필수 입력 초과| Hold
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Allow,Policy,Rank core
    class Identity,Send context
    class Hold point
```

| 역할 | 처리 규칙 |
|---|---|
| ⚫ 참조 `Identity` | 서버가 인증 세션에서 소유자를 결정한다. 요청의 `userId`, 브라우저 저장소의 `userScope`, 화면에 적힌 업무 제목은 접근 권한의 증거가 아니다. |
| 🔵 핵심 `Allow` | 업무 자체와 ‘사용자가 선택한 ID ∩ 업무에 연결된 ID ∩ 해당 역할에 허용한 ID’만 후보로 둔다. 선택 목록이 비어 있으면 현재 업무만 허용한다. 추가 자료를 근거로 하는 기억과 이전 요약도 그 자료가 허용 집합에 포함될 때만 사용한다. |
| 🔵 핵심 `Policy` | 선택된 원본과 기억의 모든 근거를 다시 읽는다. 삭제, 타 계정, 연결 해제, 미동기화, 미확인 버전은 배제한다. 필수 자료는 빠지면 멈추고 선택 자료의 생략은 사유를 남긴다. |
| 🔵 핵심 `Rank` | 질문·필수 근거, 확인한 결정, 선택 자료, 최신 대화 요약 순으로 채운다. 검색은 허용 집합 안에서만 한다. 기존 자동 Spark 보충, 전역 아카이브 검색, 일반 대화와 타 업무 자료는 이 경로에서 제외한다. |
| ⚫ 참조 `Send` | 실행기별 직렬화 직후의 자료 ID·버전, 잘림 여부, 실제 실행기와 모델을 남긴다. 검색 후보, 실제 보낸 자료, 응답이 인용한 근거를 구분한다. 모델이 어떤 문장을 실제로 사용했는지는 추정하지 않는다. |
| 🟡 분기 `Hold` | ‘자료가 변경됨’, ‘동기화 필요’, ‘입력 크기 초과’ 등 조치할 수 있는 원인을 보여 준다. 사용자가 조건을 수정해 재확인하면 새 입력 버전으로 요청한다. |

**정책 경계.** 서버 AI와 외부 모델을 쓸 수 있는 데스크톱 CLI는 `aiPolicy=cloud_allowed`이고 `privacyScope`가 `local_only`가 아닌 원본만 사용한다. `disabled`는 모든 자동 AI 처리에서 제외한다. `local_only`는 기기 내 처리와 외부 호출 차단을 검증한 경로에서만 허용한다. 서버에서 이 정책을 확인할 수 없는 자료는 전송을 보류한다. [contracts.ts:13](../../src/lib/data/contracts.ts#L13-L25) · [policy.ts:7](../../src/lib/knowledge/policy.ts#L7-L49)

보드는 `aiPolicy=disabled`이므로 연결 확인에 필요한 식별자만 사용한다. 보드의 메모·문서·첨부를 모델 입력으로 일괄 확장하지 않는다. 문서를 다음 요청에서 쓰려면 사용자가 해당 결과를 선택해 원래의 출처와 정책을 검증하거나 별도 허용 자료로 등록한다. 기존 카드에 출처가 없으면 자동으로 읽지 않는다. 기기 전용 파일은 현재 계정의 IndexedDB에 둔다. [선행 보드 계약](README.md#21-보드-계약)

첫 버전은 계정 동기화가 확인된 서버 경로에서만 이 기능을 제공한다. 게스트와 기기 전용 업무는 기존 사용 경로를 유지한다. 업무 전용 요청을 일반 질문으로 자동 전환하지 않는다. 추후 CLI 연동 시 같은 범위 검사로 만든 입력을 명시적으로 전달하고 요청 ID·연결 세대·응답 제공자를 대조한다. 기존 CLI 입력에는 ‘업무 데이터는 전달되지 않았습니다’라는 안내가 있으므로 별도의 업무 입력 형식이 필요하다. [desktopAi.ts:137](../../src/lib/ai/desktopAi.ts#L137-L161)

## 3.3 능동적 감시와 판정 기록

3단계는 [한 자료의 변경 알림](STAGES-1-3.md#31-시작-조건과-관찰-시점)만 구현한다. 아래 표의 후속 대응·정기 점검·새 메일·자동 작성은 4단계 이후다. 기본은 감시 꺼짐이다. 켠 뒤 첫 동작은 ‘변경 알림’으로 제안한다. 모델 비용이 드는 ‘자동 초안 작성’은 업무별로 켜며 자동 발송이나 상태 변경 권한을 포함하지 않는다.

### 기준 표

| 규칙 | 대상과 조건 | 발생을 구분하는 값 | 기본 동작 |
|---|---|---|---|
| 자료 개정 | 연결한 원본의 본문 또는 지정 필드가 이전 관찰 이후 변경 | 사용자·규칙·규칙 개정·원본 ID·원본 버전 | 변경 내역과 영향받은 결정 표시 |
| 후속 대응 | 대응이 필요한 미완료 업무가 정한 대기 시간을 처음 넘김 | 업무 ID와 이번 대기 시작 시각 | 확인 요청 한 건. 최초 생성 이후 경과 시간은 실제 회신 여부와 구분한다. |
| 정기 점검 | 선택한 요일·현지 시각이 됨 | 규칙 ID와 예약 발생 시각 | 마지막 확인 이후 달라진 내용이 있을 때만 요약 후보 생성 |
| 새 메일 | 이후 단계에서 허용한 연결 계정과 메일 대화가 일치 | 연결 계정 ID와 외부 메시지 ID | 원문 접근 가능 여부 확인 후 변경 알림. 연결 해제 시 즉시 중단 |

### 예외 표

| 우선순위 | 종류 | 조건 | 처리 |
|---|---|---|---|
| 1 | 제거 | 탈퇴, 접근 해제, 삭제, 사용 금지, 연결 변경 | 원본과 파생 자료를 제외하고 해당 작업의 실행·전달을 중단한다. |
| 2 | 생략 | 보류·완료·닫힘 업무, 일시 중지, 규칙 변경, 본인이 생성한 결과·카드 이동·내부 이력 갱신 | 자동 실행을 건너뛴다. 사용자의 명시적 열람은 별도 검사한다. |
| 3 | 대체 | 같은 대상의 연속 개정 또는 앱이 꺼진 동안 여러 회차 경과 | 대기 중이면 최신본 한 건으로 합친다. 처리권을 확보한 이후라면 최신본 한 건을 후속 후보로 남긴다. |
| 4 | 대체 | 자동 실행 예산 소진, 선택적 AI 분류 실패, 자동 작성 권한 없음 | 허용된 변경 사실만 알린다. 모델 호출이 불확실하면 보류한다. |
| 5 | 추가 | 사용자가 검토 담당을 지정하고 결과 버전을 선택 | 별도 검토 요청 하나를 만든다. 검토 결과가 새 작성을 자동으로 시작하지 않는다. |

앞선 거부 조건은 뒤의 예외로 풀 수 없다. 규칙 편집 시에는 지원하는 항목·연산·값만 저장한다. 화면 표시용 숨김·음소거는 권한으로 쓰지 않는다. 명시적으로 감시하는 항목이라도 음소거 중에는 외부 푸시를 생략하고 업무 안에서 확인하게 한다.

향후 AI 분류를 켤 때에는 원본 접근과 모델 전송 권한을 먼저 검사한다. 분류에도 자동 호출 예산을 사용한다. ‘알림만’ 설정에서는 모델을 부르지 않는다.

**실행 근거.** 판정마다 `ruleId/revision`, `eventKey`, 원본 버전, 일치한 기준과 예외, 선택한 동작, 제외 사유를 남긴다. `runId`는 실제 실행이 있을 때만 연결하고 3단계 자동 판정에서는 비워 둔다. 예를 들어 ‘견적서가 3판에서 4판으로 변경됨 · 자동 작성 꺼짐 · 알림만 생성’이라고 설명한다. 메일 본문과 프롬프트를 진단 로그에 복사하지 않는다.

**관찰과 복구.** 첫 단계에서는 화면이 열렸을 때와 복귀 시 동기화된 원본의 최신 상태를 비교한다. 규칙 등록 시 현재 버전을 기준으로 잡는다. 기존 자료 전체를 새 도착으로 처리하지 않는다. 감시별 진행 위치와 실제로 확인한 버전을 따로 저장한다. 동기화 목록은 `(updated_at, id)` 순으로 읽는다. 3단계의 감시는 서버에서 대상 ID로 최신 상태를 재조회한다. 판정·해당 알림·규칙별 진행 위치를 단일 트랜잭션으로 저장한다. 삭제 표시도 처리한다. [changes/route.ts:12](../../src/app/api/sync/changes/route.ts#L12-L55)

현재 항목의 최종 상태만 있는 경우 중간의 모든 수정 내역을 재구성할 수 없다. 마지막 확인부터 관찰한 최종 차이를 표시한다. 이후 상시 감시는 소유자별 서버 작업자가 유효한 동기화 원본을 읽을 수 있을 때 추가한다. 달력 예약은 IANA 시간대와 현지 시각을 보존하고 실행 시각은 UTC로 기록한다. 중복된 현지 시각은 첫 회 한 번, 존재하지 않는 시각은 예약 시각 이후 첫 유효 시각으로 이동한다. 시간대 변경 시 이전 예약을 무효화하고 다음 회차를 다시 계산한다.

## 3.4 대기열과 재실행

### 접수 및 실행 기준

| 항목 | 첫 운영값 제안 | 이유 |
|---|---|---|
| 직접 요청 | 사용자별 대기 5건. 동일 요청 재전송은 기존 번호로 조회 | 소수 업무를 연속으로 맡길 수 있고 자동 작업이 직접 요청 자리를 쓰지 않는다. |
| 자동 요청 | 사용자별 대기 20건. 같은 업무·규칙·대상은 대기 중 최신 한 건으로 합침 | 새로고침과 연속 수정이 호출량을 키우지 않도록 한다. |
| 실행 동시성 | 첫 단계 사용자당 서버 작업 1건. CLI는 연결당 1건 | 기존 단일 실행 제약과 입력 순서를 먼저 지킨다. 병렬 처리 확대는 대기 시간과 비용 측정 후 결정한다. |
| 순서 | 직접 요청 우선, 같은 등급은 접수순. 직접 3건을 연속 처리한 뒤 실행 가능한 자동 작업 한 건에 차례 부여 | 수동 질문의 체감 지연과 자동 작업의 장기 대기를 함께 줄인다. 진행 중 작업은 선점하지 않는다. |
| 비용 | 자동 모델 호출은 사용자당 하루 5회부터 시작. 화면에 실제 요청 수·대체 응답 수·확인 가능한 사용량을 표시 | 감시 기능을 켰을 때 예상 밖의 반복 호출을 막는다. 모델을 호출하지 않는 변경 알림은 별도 집계한다. |
| 한도 도달 | 직접 요청은 입력을 유지하고 명시적으로 접수 거절. 자동 요청은 병합 또는 ‘미처리 변경 있음’으로 남김 | 접수되지 않은 작업을 실행 중으로 표시하거나 조용히 버리지 않는다. |

수치는 성능 측정 전 조정 가능한 시작값이다. 역할별 예외로 상한을 낮출 수 있다. 사용자 전체 한도는 역할을 늘려도 그대로 적용한다. 순서 카운터, 실행권, 일일 예산은 서버에서 원자적으로 갱신한다. 자동 호출은 사용자 시간대의 날짜별로 전송 직전에 한 차례를 차감한다. 미확인 호출도 포함한다. 실제 외부 실행 여부를 모르는 작업이 있으므로 동시성 한도는 서버가 처리권을 발급한 작업 수에 적용한다.

### 상태 전이

```mermaid
flowchart LR
    Pending(["<b>접수 대기</b><br/><small>queued</small>"])
    Holding(["<b>처리권 확보</b><br/><small>claimed</small>"])
    Running(["<b>호출 시작 기록</b><br/><small>running</small>"])
    Saved(["<b>결과 저장</b><br/><small>succeeded</small>"])
    Unknown(["<b>결과 미확인</b><br/><small>unknown</small>"])
    Stopped(["<b>명시적 종료</b><br/><small>failed 또는 cancelled</small>"])
    Discarded(["<b>결과 폐기</b><br/><small>discarded</small>"])
    Pending ==> Holding
    Holding ==> Running
    Holding -->|호출 전 만료| Pending
    Running ==> Saved
    Running -->|응답 유실| Unknown
    Unknown -->|동일 호출 결과 확인| Saved
    Pending --> Stopped
    Holding --> Stopped
    Running --> Stopped
    Unknown --> Stopped
    Running --> Discarded
    Unknown --> Discarded
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Holding,Running,Saved core
    class Pending context
    class Unknown point
    class Stopped,Discarded muted
```

| 역할 | 동작 |
|---|---|
| ⚫ 참조 `queued` | 자료, 담당, 입력 버전과 중복 키를 저장한 뒤 접수 번호를 반환한다. 실행기와 정책이 준비되지 않은 작업은 사유와 다음 확인 시각을 둔다. |
| 🔵 핵심 `claimed` | 짧은 DB 트랜잭션에서 실행권을 잡는다. 호출 시작을 기록하기 전에만 만료 후 자동 재접수가 가능하다. |
| 🔵 핵심 `running` | 호출 직전 상태와 시도 번호를 저장한다. 취소 요청 시각은 별도 필드다. 호출 시작 기록 직후 프로세스가 멈추면 실제 전송 여부가 불확실할 수 있다. |
| 🟡 분기 `unknown` | 공급자 요청 ID 등으로 동일 호출을 조회한다. 확인 수단이 없으면 미확인으로 남긴다. 사용자가 재요청을 선택하면 중복 비용 가능성을 보여 주고 이전 작업과 연결된 새 번호를 만든다. |
| 🔵 핵심 `succeeded` | 사용할 수 있는 모델 응답과 근거 목록을 저장했다. 카드 반영과 푸시 결과는 별도다. |
| ⚪ 대기 `failed` · `cancelled` | 확정된 실패나 취소를 표시한다. 규칙 기반 대체 응답이 있으면 별도로 열 수 있다. AI 성공 집계와 확정 기억에서 제외한다. |
| ⚪ 대기 `discarded` | 응답은 왔지만 취소 요청 또는 권한 회수로 반영을 금지한다. 본문을 저장하지 않고 시각과 폐기 사유만 기록해 처리권을 해제한다. |

| 이전 상태 | 사건 | 다음 상태 |
|---|---|---|
| queued | 처리권 획득 | claimed |
| queued | 사용자 취소 또는 규칙 해제 | cancelled |
| queued | 복구 불가 입력 오류 | failed |
| claimed | 호출 전 일시 오류 또는 임대 만료 | queued |
| claimed | 전송 직전 검사 통과 및 호출 시작 기록 | running |
| claimed | 취소, 권한 회수 또는 후속 개정으로 대체됨 | cancelled |
| claimed | 영구 오류 또는 호출 전 재시도 소진 | failed |
| running | 취소 요청이 없고 권한이 유효한 결과 저장 확정 | succeeded |
| running | 실행 실패 확인 또는 규칙 대체로 종료 | failed |
| running | 중단 확인 | cancelled |
| running | 시간 초과 또는 전송 이후 임대 만료 | unknown |
| running | 취소 요청 또는 권한 회수 후 응답 도착 | discarded |
| unknown | 동일 시도의 유효한 결과 확인 | succeeded |
| unknown | 동일 시도의 응답 확인 시 반영 권한 없음 또는 취소 요청됨 | discarded |
| unknown | 실패 확인 | failed |
| unknown | 중단 확인 | cancelled |

- 직접 요청은 최초 제출 전에 생성한 `requestId`를 재전송에도 유지한다. 입력 지문이 같으면 기존 `runId`를 반환하고 다르면 `409`로 알린다. 두 탭에서 사용자가 독립적으로 한 동일 문장의 요청은 별개다. 자동 요청은 `userId + ruleId + revision + subjectId + occurrence`로 중복을 막는다. 같은 발생을 다른 기기에서 봐도 같은 키를 만든다. 발생별 판정과 대기 작업을 연결하는 방법은 아래 예를 따른다.
- 서버는 사용자별 실행 자리와 대기 행을 정해진 순서로 잠근다. 작업 하나를 선점하고 `leaseId`, 증가하는 `attempt`, 만료 시각을 저장한 뒤 잠금을 해제한다. 모델 호출 동안 DB 잠금을 유지하지 않는다. 매번 현재 처리권과 상태를 조건으로 갱신하며 이전 작업자의 늦은 쓰기는 거절한다.
- 처리권은 60초, 20초마다 갱신하는 값으로 시작한다. 전송 전 일시 오류에 한해 5초, 30초 후 최대 두 번 재시도한다. 실행 제한은 기존 서버의 240초를 출발점으로 삼고 실제 배포 환경의 실행 한도를 먼저 확인한다. 처리권을 갱신할 수 없는 환경에는 장시간 자동 처리를 켜지 않는다.
- 취소 시 대기 중이면 즉시 끝내고, 실행 중이면 중단을 요청하고 결과 반영을 막는다. 실제 중단 확인 전까지 ‘중단 요청됨’ 또는 ‘결과 미확인’으로 표시한다. 늦은 응답은 원래 시도를 확인하는 경로에서만 받는다. 취소나 권한 회수가 확인되면 결과 저장보다 폐기 판정을 우선한다. 이미 저장된 결과는 재열람과 연결 전에 현재 권한을 검사한다.
- 응답 확인이 끊기면 새 모델 호출을 만들지 않는다. 미확인 건은 실행 자리를 계속 점유하지 않지만 같은 업무·담당·갈래의 자동 후속 작업은 보류한다. ‘다시 요청’으로 생긴 새 작업이 있으면 이전 결과를 자동 연결하지 않는다.

### 견적서가 연이어 바뀌고 두 기기에서 재접속한 경우

| 관찰한 사건 | 판정과 실행 |
|---|---|
| 자동 작성을 켠 뒤 견적서 4판 도착 | 판정 행에 발생 키를 넣고 실행 R1을 접수한다. R1의 접수 키는 바꾸지 않는다. |
| 두 번째 기기가 4판 재수신 | 동일 발생 키의 판정에서 R1을 조회한다. 대기열과 비용은 늘지 않는다. |
| 5판이 도착하고 R1은 `queued` | 새 판정도 R1을 가리킨다. 해당 행을 잠근 뒤 원본 버전이 증가할 때만 입력과 지문을 갱신한다. 4판을 재수신해도 입력이 돌아가지 않는다. |
| 6판이 도착하고 R1은 이미 `claimed` 또는 `running` | R1의 입력을 고정한 채 최신본으로 후속 요청 R2를 한 건만 둔다. R1이 전송 전이라면 버전 검사에서 취소한다. 전송 뒤라면 구버전 결과를 자동 반영하지 않는다. |
| R1이 `unknown`이 된 뒤 응답 도착 | 기존 작업자의 직접 저장은 거절한다. 별도 확인 절차에서 시도 ID와 제공자 응답을 대조하고 현재 상태가 미확인일 때만 전이한다. 같은 시도임을 확인할 수 없으면 자동 재호출하지 않는다. |

발생 키 등록, 대기 행 생성·병합, 감시 진행 위치 변경을 한 트랜잭션으로 처리한다. 본문 생성이 필요 없는 변경 알림은 판정 행 자체를 화면에 표시한다. 이미 처리한 발생은 기존 판정을 반환한다. 서로 다른 발생을 합칠 때는 같은 소유자·규칙 버전·대상에 대해 대기 행을 한 건만 둔다. 직접 요청은 합치지 않는다.

### 결과가 원래 업무에 한 번만 붙는 조건

아래 자동 연결은 사용자가 직접 요청한 `create_document`에 적용한다. [4단계 자동 초안](STAGE-4.md#31-자동으로-할-수-있는-일)은 사용자 수락 후에만 새 카드에 연결한다.

1. 결과를 저장하고 `attachment=pending`으로 둔다. 서버 작업자가 요청 때 검증한 `boardItemId`로 보드를 다시 읽는다. `taskId`, 사용자, 보드 연결 및 근거의 최신 버전을 다시 확인한다. 현재 화면의 선택값을 참조하지 않는다.
2. 새 문서와 카드 ID는 `runId`에서 결정한다. 동일 ID를 가진 카드나 적용 영수증이 있으면 이미 처리한 결과로 판정한다. 현재 `addWorkCard`는 매번 ID를 새로 만들므로 전용 반영 경로에서는 미리 정해 둔 ID를 사용해야 한다. [선행 보드 계약](README.md#21-보드-계약) 기존 `attachWorkDocument`는 같은 문서 ID를 다시 넘기면 수정 경로로 들어가므로, 사용자의 후속 편집을 덮어쓰지 않도록 호출 전에 검사한다. [선행 보드 계약](README.md#21-보드-계약)
3. 최신 보드에서 카드 추가 후 `boardFits`와 실제 동기화 요청 한도를 확인한다. 서버의 전용 반영 함수가 보드 버전 조건부 갱신과 결과 행의 적용 영수증을 **한 트랜잭션**으로 저장한다. 일반 동기화의 개별 응답 저장을 이 원자성의 근거로 삼지 않는다. [선행 보드 계약](README.md#21-보드-계약) · [mutations/route.ts:39](../../src/app/api/sync/mutations/route.ts#L39-L42) · [mutations/route.ts:187](../../src/app/api/sync/mutations/route.ts#L187-L201) · [mutations/route.ts:303](../../src/app/api/sync/mutations/route.ts#L303-L313)
4. 원본 개정은 자동 연결을 멈추고 이전 버전이라는 안내와 함께 `attachment=needs_review`로 둔다. 보드 버전 충돌은 최신 보드에서 같은 ID를 다시 찾고 한 번만 재시도한다. 편집 충돌, 크기 초과, 저장 공간 부족은 `attachment=needs_review`로 남긴다. ‘결과 보기’와 ‘다시 연결’은 저장된 결과만 사용한다. 삭제한 보드·카드는 재생성하지 않는다.
5. 적용 후 Client쪽은 동기화 변경분을 병합한다. 대기 중인 로컬 편집이 있으면 기존 충돌 처리로 넘긴다. 푸시는 연결 성공 또는 검토 필요 상태가 확정된 후 별도로 보낸다. 수신 실패로 본문을 다시 생성하지 않는다. [useCloudSync.ts:186](../../src/app/hooks/useCloudSync.ts#L186-L284) · [server.ts:27](../../src/lib/ai/jobs/server.ts#L27-L53)

## 3.5 저장 구조와 API

### 논리 저장 구조

기존 `unified_items`의 기본키는 `(user_id, id)`다. `task_id`와 `board_item_id`의 형식은 기존과 같은 텍스트로 유지한다. 보드 ID는 긴 업무 ID에서 별도 생성될 수 있으므로 문자열 합성으로 역산하지 않는다. [schema.sql:20](../../supabase/schema.sql#L20-L47) · [선행 보드 계약](README.md#21-보드-계약)

| 제안 테이블 | 주요 필드 | 제약과 조회 기준 |
|---|---|---|
| `work_agents` | user_id, agent_id, role, persona_id, executor, status, revision | 사용자와 에이전트로 유일. 실행기 비밀값은 기존 인증 계층이 보관한다. |
| `work_agent_bindings` | user_id, task_id, agent_id, board_item_id, source_refs, permissions, revision | 사용자·업무·담당으로 유일. 업무와 보드는 동일 사용자 복합키로 참조한다. 초기 자료 목록은 개수 제한을 둔다. |
| `work_agent_limits` | user_id, direct_streak, budget_day, auto_calls, revision | 사용자별 한 행. 접수·선점 시 먼저 잠가 대기 한도, 순서와 자동 호출 예산을 함께 확인한다. |
| `work_agent_runs` | run_id, user_id, task_id, board_item_id, agent_id, thread_id, parent_run_id, request_key, input_hash, status, priority, created_at, available_at, lease_id, lease_until, attempt | 사용자·요청 키 유일. 대기 조회는 사용자·상태·우선순위·가용 시각·접수 시각·ID 순. `claimed` 또는 `running`인 행에 사용자별 유일 인덱스를 둔다. |
| `work_agent_outputs` | user_id, run_id, answer, result_type, provider_used, model, sent_refs, attachment, document_id, card_id, applied_at, notification, expires_at | 실행당 한 건. 본문을 지워도 재연결 방지용 적용 영수증은 남긴다. |
| `work_agent_memories` | user_id, task_id, agent_id, thread_id, memory_id, revision, kind, state, content, decision_key, allow_model_use, confirmed_by, expires_at. 근거와 공유는 별도 관계로 관리 | 업무·담당·상태·수정 시각으로 찾는다. 개정 번호 비교 후 수정하며 같은 이름의 구버전으로 복원하지 않는다. |
| `work_agent_watches` | user_id, task_id, agent_id, rule_id, revision, source_id, type, selector, action, status, last_source_version, last_success_at | 소유자와 규칙 ID로 유일. 3단계는 규칙당 원본 하나를 조회한다. 시간대·예약 필드는 4단계에 검토한다. |
| `work_agent_decisions` | user_id, rule_id, revision, event_key, decision, reason, policy_revision, run_id, occurred_at | 원본 버전 또는 예약 회차를 포함한 이벤트 키는 사용자별 유일. 병합·생략도 기록한다. |

- 사용자 ID는 인증 계정에서 얻은 UUID를 쓴다. 행 수준 보안과 복합 외래키로 소유자를 일치시킨다. 사용자에게 직접 쓰기를 허용하는 필드는 설정·확인 입력으로 제한하고 결과·상태·처리권은 인증된 서버 동작으로만 변경한다. 작업자는 한 번에 한 소유자 범위에서만 원본을 조회한다.
- `work_agent_runs`에는 규칙·배정·역할·정책 버전, 요청 유형, 필수/선택 자료와 버전, 취소 요청 시각과 실제 시도 식별자를 둔다. 재기동에 필요한 요청 본문은 접근이 제한된 별도 필드에 보관하고 완료·취소 또는 지정 기한에 제거한다. 장기 로그는 요청 본문, 인증 정보, 원본 발췌를 저장하지 않는다.
- 정책 기준과 예외는 초기에는 버전 관리되는 고정 항목 표와 사용자별 설정값으로 표현한다. 조건식 실행이나 임의 스크립트 입력은 받지 않는다. 결정 기록은 판정 당시의 버전을 가리킨다. 시각은 UTC 기반 `timestamptz`를 쓴다.
- 본문과 별도로 중복 방지 및 판정 메타데이터는 초기 30일 보관한다. 그보다 오래된 발생은 자동으로 다시 처리하지 않는다. 업무 삭제 시 기억과 사용 중인 입력을 폐기하고 미완료 작업을 종료한다. 계정 삭제 시 관련 행과 기기 캐시까지 정리한다. 보존 기간과 사용자 삭제는 모든 읽기·재시도 경로에 적용한다.

### 호출 계약

| 제안 경로 | 입력과 처리 | 응답과 예외 |
|---|---|---|
| `GET /api/work-agents` · `PUT /api/work-agents/{agentId}` | 계정의 역할 목록 조회, 담당 등록·변경·중지·재개. 신규 생성에는 이전 버전 0을 사용 | 설정 버전과 사용 가능 여부, 중지 또는 보류 사유. 이전 버전 불일치 시 `409` |
| `POST /api/work-agents/default-binding` | 업무 ID, 보드 ID로 기본 작성 담당과 배정을 조회하거나 한 번만 생성 | 담당 ID와 배정 버전, 사용 가능 여부. 동시에 요청해도 같은 담당 반환 |
| `PUT /api/work-agents/{agentId}/bindings/{taskId}` | 역할, 보드 ID, 자료 ID, 이전 설정 버전. 역할·업무 소유권과 자료 연결을 저장 시 확인 | 확정 버전. 다른 기기에서 변경했다면 `409`와 재조회 안내 |
| `POST /api/work-runs` | requestId, taskId, boardItemId, agentId, threadId, prompt, selectedRefs, expectedVersions, 선택적 parentRunId | 새 접수 또는 동일 접수는 `202`와 기존 또는 신규 runId. 비인증 `401`, 타인 자료 `404`, 정책 불가 `403`, 버전 충돌 `409`, 한도 `429` |
| `GET /api/work-runs` · `GET /api/work-runs/{id}` | 소유자, 업무와 커서로 최근 실행 조회. 본문 반환 시 접근과 출처 재검사 | 상태, 대체 여부, 자료 목록, 카드 연결과 알림 결과. 본문 만료 시 상태와 기존 문서 링크만 반환 |
| `POST /api/work-runs/{id}/cancel` · `/attach` | 이전 상태와 버전을 검사한 취소 또는 기존 결과 재연결 | 반복 요청은 현재 상태를 반환한다. 반영 가능한 저장 결과가 없으면 사유를 표시한다. |
| `GET /api/work-memories` · `GET /api/work-watches` | 업무와 담당으로 범위를 제한해 조회. 다른 담당의 기억은 업무 안에 공유된 항목만 열람 | 확인 상태, 적용 중인 규칙, 마지막 판정과 중단 사유. 접근을 잃은 자료의 본문은 제외 |
| `PUT /api/work-memories/{id}` · `DELETE /api/work-memories/{id}` | 후보 확인, 수정, 폐기 시 이전 버전과 출처 재검사 | 새 개정 번호와 유효 상태. 사용자 확인 주체는 인증 세션으로 기록 |
| `PUT /api/work-watches/{id}` | 담당, 업무, 규칙, 대상, 동작, 이전 버전. 저장 전 조건을 미리 평가 | 활성 여부, 기준 버전, 마지막 확인 시각. 미리보기에는 모델 호출과 작업 접수가 없다. |

첫 요청은 서버가 동기화된 업무와 보드를 확인한 뒤 기본 작성 담당과 배정을 생성하거나 기존 값을 반환한다. 이때 `agentId`를 확정한 뒤 실행 요청을 보낸다. 중지된 담당을 자동으로 다시 켜지 않는다. 자료 연결을 제거하는 변경도 이전 버전을 확인한다.

**연동 원칙.** 기존 `AiJob`과 `/api/ai/jobs/{id}`는 일반 대화와 AI 문서 복구에 계속 사용한다. 새 업무 실행의 상태와 결과는 업무 전용 저장소 한 곳에서만 확정한다. 기존의 알림 전송, 모델 어댑터와 복구 화면을 재사용하되 `?workRun=…`으로 들어온 결과는 업무 경로에서 조회한다. 기존 `?aiJob=…` 결과에 업무 ID를 제목으로 추정해 붙이지 않는다. [id/route.ts:7](../../src/app/api/ai/jobs/%5Bid%5D/route.ts#L7-L16) · [AiJobRecovery.tsx:15](../../src/app/components/copilot/AiJobRecovery.tsx#L15-L46) · [page.tsx:3620](../../src/app/page.tsx#L3620-L3638)

서버 작업자는 기존 `generateCopilotReply` 아래의 실행기를 호출할 때 업무 전용 입력을 만든다. `allowCloudTools=false`를 고정하고 일반 명령·등록·외부 변경 경로를 거치지 않는다. 실행기에서 실제 입력 내역을 산출할 수 없으면 ‘전송 근거 미확인’으로 표시하고 자동 실행 대상에서 제외한다. `after`는 첫 처리 시도를 앞당기는 데만 쓰고 남은 작업의 재개는 저장된 대기 행을 기준으로 한다. [copilotService.ts:7](../../src/lib/ai/copilotService.ts#L7-L20) · [gemini.ts:492](../../src/lib/ai/gemini.ts#L492-L501) · [kanana.ts:102](../../src/lib/ai/kanana.ts#L102-L112)

---

---

# PART 4 — 도입 순서와 검증

## 4.1 단계별 적용

여기의 1단계는 에이전트 실행 범위다. [통합 상세 설계 4.1절](INTEGRATION.md#41-처음-배포할-범위)은 편집기 1A를 먼저 적용하고 이 실행 범위를 1B로 구분한다. 화면 및 카드 반영 기준은 통합 상세 설계를 따른다.

| 단계 | 구현할 범위와 주요 접점 | 완료 기준 |
|---|---|---|
| 1. 업무 한 건의 요청과 복구 | `WorkCanvasView` 입력, `page.tsx`의 업무 요청 분기, 서버의 원본 검증, 실행·결과 저장, 복구 화면, 카드 연결. 작성 담당 하나와 서버 경로 하나로 제한한다. | 업무를 전환하고 다시 접속해도 원래 보드에 결과 한 건. 다른 업무 자료 전송 0건. 응답 유실 후 재호출 0건 |
| 2. 기억과 검토 담당 | 담당 설정·업무 배정, 기억 후보·확인·폐기, 설명 가능한 자료 선택, 검토 담당에 결과 버전 전달 | 대화 갈래, 담당, 계정 간 격리와 원본 변경에 따른 무효화가 통과한다. |
| 3. 변경 알림 | 동기화된 한 자료의 버전 변화부터 시작한다. 전경과 복귀 시 관찰하고 감시 규칙·판정 이력·진행 위치를 저장한다. | 중복 관찰에도 알림 한 건. 감시만 켠 상태의 모델 호출 0건. 마지막 확인 시각 표시 |
| 4. 자동 작성과 상시 처리 | 조건부 서버 작업자, 예약·예산·다중 작업자 선점. 이후 연결 계정별 입력과 CLI를 각각 검증해 확장한다. | 앱을 닫은 실제 시간대에서 재개와 예약이 확인된다. 연결 해제·감시 중지·한도 초과 때 신규 호출 0건 |

1단계는 신규 업무 기능을 켠 계정의 동기화된 보드에서만 시작한다. 기존 업무 에이전트 이력이 없는 보드는 빈 목록으로 연다. 첫 실행 접수 전에 서버에서 소유자별 기본 작성 담당과 해당 업무 배정을 한 번만 만든다. 1B부터 [단계별 저장 구조](STAGES-1-3.md#41-저장-구조)를 적용한다. 직접 요청의 판정은 실행 행에 기록한다. 2단계에 기억, 3단계에 감시와 별도 판정 기록을 추가한다.

1단계의 재개 시점은 최초 접수, 작업 완료 직후 다음 건 처리, 화면 열기·복귀 시점이다. 앱을 닫아 놓은 동안 지속적으로 처리해야 하는 작업은 4단계의 독립 작업자 검증 뒤에 연다. 기능을 사용하려는 환경에서 처리권 갱신이나 재개를 지원하지 않으면 ‘다시 열 때 확인’으로 표시한다.

## 4.2 구현 전 확인할 기존 접점

| 목적 | 연결할 코드와 검증할 차이 |
|---|---|
| 요청과 복구 | [선행 보드 계약](README.md#21-보드-계약) · [page.tsx:3620](../../src/app/page.tsx#L3620-L3638) · [AiJobRecovery.tsx:80](../../src/app/components/copilot/AiJobRecovery.tsx#L80-L93). 일반 채팅으로 들어오는 기존 결과와 업무 전용 복구를 함께 검증한다. |
| 모델 입력 | [copilot/route.ts:501](../../src/app/api/copilot/route.ts#L501-L528) · [copilotService.ts:7](../../src/lib/ai/copilotService.ts#L7-L20) · [desktopAi.ts:137](../../src/lib/ai/desktopAi.ts#L137-L161). 서버, CLI, 브라우저의 대체 응답마다 실제 사용한 자료를 별도로 기록한다. |
| 보드 충돌 | [useCloudSync.ts:388](../../src/app/hooks/useCloudSync.ts#L388-L418) · [mutations/route.ts:187](../../src/app/api/sync/mutations/route.ts#L187-L205) · [선행 보드 계약](README.md#21-보드-계약). 업무 결과를 서버에서 반영한 직후 오래된 로컬 사본이 다시 저장되는 경우를 확인한다. |
| 데이터 변경 계획 | [schema.sql:20](../../supabase/schema.sql#L20-L47) · [20261021_telegram_channel.sql:99](../../supabase/migrations/20261021_telegram_channel.sql#L99-L132). 추후 버전 관리되는 신규 마이그레이션과 역방향 변경을 쌍으로 만들고, 실제 인덱스와 행 수를 확인한다. 기존 업무 데이터의 일괄 변환은 필요하지 않다. |

기능을 끌 때는 새 접수와 감시부터 중지한다. 새 처리권 발급을 막고 이미 시작된 호출은 결과를 확인한다. 미확인 작업은 자동 재실행을 막은 상태로 유지한다. 기존 카드와 보관함 열람을 유지하고 새 자료는 보존 기간에 따라 정리한다. 데이터 구조의 삭제는 별도 백업·영향 확인 후 판단한다.

## 4.3 검증 시나리오

[단계별 완료 판정](STAGES-1-3.md#43-단계별-완료-판정)에 따라 1B에서 T01~T09와 T15, 2단계에서 T10과 M01~M06을 확인한다. 3단계는 T11의 중복 관찰과 중지 동작을 W01~W08로 검증한다. T11의 자동 대기열 부분과 T12~T14는 4단계 이후다.

아래는 구현 후의 합격 조건이다. 테스트 파일 링크는 참고할 기존 사례이며 이번 설계 조사에서 실행한 결과를 뜻하지 않는다.

| 번호 | 재현 조건 | 합격 조건 | 참고 |
|---|---|---|---|
| T01 | A 업무에 요청하고 B로 이동, 앱을 닫은 뒤 A를 다른 기기에서 다시 열기 | A에만 한 카드, B의 입력·기억·결과에는 A 표식 0건 | [선행 보드 계약](README.md#21-보드-계약) |
| T02 | 같은 제목의 타 계정 업무 ID, 조작한 보드 ID, 타인 원본 ID를 전달 | 각 경로에서 본문 노출과 모델 호출 0건. 소유자 전환 전 응답도 폐기 | [선행 보드 계약](README.md#21-보드-계약) |
| T03 | 다른 업무에만 고유 문구를 넣고 업무 요청, 일반 대화, CLI와 대체 응답의 실제 입력을 포착 | 승인한 범위 밖의 문구 0건. 일반 대화에는 업무 기억 0건 | [conversation.test.ts:36](../../src/lib/ai/conversation.test.ts#L36-L54) |
| T04 | 대기 중 원문 삭제·정책 축소, 실행 중 권한 회수 | 전송 전이면 호출 0건. 전송 후 도착한 응답은 `discarded`, 본문 저장·카드·알림·후속 사용 0건. 이미 전송한 사실은 표시 | [policy.test.ts:26](../../src/lib/knowledge/policy.test.ts#L26-L55) |
| T05 | 응답 확인 전 네트워크를 끊고 같은 요청 ID로 재접수. 다른 입력으로도 동일 ID 사용 | 한 번만 실행. 다른 입력은 충돌 반환. 기존 결과는 조회 가능 | [client.test.ts:14](../../src/lib/ai/jobs/client.test.ts#L14-L39) · [server.test.ts:26](../../src/lib/ai/jobs/server.test.ts#L26-L55) |
| T06 | 두 작업자가 동시에 선점하고 이전 처리권으로 늦은 결과 저장 | 유효한 처리권 한 건. 이전 처리권으로 갱신한 행 0건 | [20261021_telegram_channel.sql:103](../../supabase/migrations/20261021_telegram_channel.sql#L103-L132) |
| T07 | 모델 전송 직후 작업자 종료, 결과 저장 직후 푸시 실패 | 전자는 미확인 유지, 후자는 알림만 재시도. 추가 모델 호출 0건 | [worker.test.ts:43](../../src/lib/telegram/worker.test.ts#L43-L66) |
| T08 | 카드 반영 직후 응답 유실, 사용자가 카드 수정 또는 삭제 후 다시 연결 | 같은 결과의 추가 카드 0건. 편집본 덮어쓰기와 삭제 카드 복원 0건 | [선행 보드 계약](README.md#21-보드-계약) |
| T09 | 보드 210,000바이트 경계와 초과, 동시 편집 충돌 | 허용 크기 안에서만 저장. 넘으면 보관함에서 열리고 재연결 시 모델 호출 0건 | [conflictResolution.test.ts:36](../../src/lib/sync/conflictResolution.test.ts#L36-L73) |
| T10 | 기억 조회 중 다른 기기에서 결정 수정, 삭제, 원본 개정 또는 권한 철회 | 오래된 응답 재사용 0건. 일부 조회 실패를 기억 삭제로 처리하지 않음 | [core-memory-cache.test.ts:96](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/core-memory-cache.test.ts#L96-L145) |
| T11 | 두 탭이 4판과 5판을 연속 수신한 뒤 4판 재수신. 감시를 중지한 뒤 예약 시각 경과 | 발생 키별 판정 한 건, 대기 작업은 5판 한 건. 중지 후 신규 실행 0건. 처음 감시 등록 때 이력 대량 실행 0건 | [catch-up.test.ts:113](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.test.ts#L113-L137) |
| T12 | 자동 대기열이 찬 상태에서 직접 질문 연속 제출, 그 사이 규칙 변경 | 직접 요청 자리 유지, 대기 순서 준수, 폐기한 규칙 실행 0건 | [runner.ts:1691](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1691-L1721) |
| T13 | 자동 작성 사용량 소진, 분류 실패, 대체 응답, 외부 발송 문구가 있는 메일 | 허용된 알림만 표시. 대체 응답은 구분하고 외부 쓰기·확정 기억 추가 0건 | [server.test.ts:79](../../src/lib/ai/jobs/server.test.ts#L79-L103) |
| T14 | 예약 중 절전, 서머타임 시작·종료, 시간대 변경, 오프라인 후 복귀 | 유효한 예약 회차 기준으로 최대 한 건. 마지막 확인 시각과 건너뛴 범위 표시 | [attention.ts:470](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L470-L504) |
| T15 | 기존 일반 채팅과 AI 문서, 게스트 보드, 로그인 전 문서, 미완료 기존 작업 열기 | 기존 복구 경로 유지. 출처 정보 없는 카드는 자동으로 다른 업무의 기억에 편입되지 않음 | [선행 보드 계약](README.md#21-보드-계약) · [page.tsx:3620](../../src/app/page.tsx#L3620-L3638) |

### 검증 단계와 관찰 지표

- 단위 검사에서 권한 교집합, 입력 크기, 사건 키, 대기 순서와 시간대 경계를 고정된 시각과 가상 자료로 재현한다. 모의 응답은 화면과 기록에 샘플로 표기한다.
- 개발 환경에서는 두 계정과 두 작업자로 경쟁 조건을 검증한다. 실행·결과·카드·알림 건수를 각각 확인한다. DB 변경 전후의 대상 건수와 대기 조회의 실행 계획도 비교한다.
- 브라우저 및 실제 기기에서는 계정 변경, 탭 닫기, 재접속, 카드 편집, CLI 중단을 확인한다. 모델과 연결 서비스는 제공자별로 실제 응답과 전송 근거가 확인된 범위만 통과로 기록한다.
- 도입 뒤에는 직접 요청 대기 시간의 중앙값과 95백분위, 중복 실행 수, 결과 미확인 비율, 재연결 성공률, 자동 호출 횟수와 확인 가능한 비용을 추적한다. 실제 값이 쌓이기 전에는 속도 향상이나 비용 절감률을 가정하지 않는다.

**최초 시연의 완료 조건**은 T01~T09와 T15가 해당 서버 경로에서 충족되고, 사용자가 한 화면에서 ‘어느 업무에 무엇을 보냈고, 어디까지 끝났으며, 결과가 어디에 있는지’를 확인할 수 있는 것이다. 아직 연결하지 않은 실행기와 이후 단계 기능은 별도 검증 기록을 남긴다.
