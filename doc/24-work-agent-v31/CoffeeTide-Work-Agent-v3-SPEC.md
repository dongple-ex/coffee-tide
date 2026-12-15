# CoffeeTide 업무 에이전트 통합 설계안

2026-12-14 · 개인 사용 기준 · 3판 · UI 상세 설계 반영 · 제품 적용 전

**화면부터 보려면 3.13~3.18절을 읽는다.** [클릭형 화면 시안](CoffeeTide-UI-v3.html)에서 같은 납품 업무를 직접 확인할 수 있다. 캔버스와 설정은 기존 CoffeeTide의 레이아웃을 따른다. 텔레그램 대화와 Windows 트레이는 제안 화면이다. 4.6절은 제품에서 검증할 항목이다.

이번 3판은 2026년 12월 14일 Windows 작업본과 같은 날의 화면 시안을 기준으로 UI 상세를 추가했다. 시안은 연결과 권한을 이미 설정한 상황을 샘플로 재현한다. 첫 사용 때는 원격 수신과 자료 공개가 꺼져 있다. 제품 소스와 운영 상태는 변경하지 않았다.

**브라우저를 닫아도 PC 트레이가 텔레그램 요청을 받아, 허용된 로컬 자료와 서버 업무를 함께 조회한다.** 목록과 건수는 모델을 호출하지 않는다. 초안이 필요할 때만 본인이 휴대폰에서 확인하고 기존 Codex 또는 Claude Code CLI를 한 번 실행한다.

**Buzz는 구조를 참고한 사례다.** 실제 `buzz-cli`, `buzz` 명령, Buzz 앱·릴레이·계정은 설치하거나 호출하지 않는다. 텔레그램에는 CoffeeTide의 기존 봇과 서버를 사용한다. 별도 `coffeetide` 명령, ACP, MCP도 트레이 연동의 선행 조건이 아니다.

2판의 0단계 CLI와 서버 대기열 위에 1단계의 기기 연결을 확장했다. 개인용 추가 유료 API 예산은 0원, 자동 모델 호출과 자동 대체는 0회다. 기존 구독·크레딧 및 인프라 실제 사용량은 별도로 확인한다. 원격 기능은 등록 후에만 켠다.

| 읽을 곳 | 검토할 내용 |
|---|---|
| 1.3절 · 휴대폰에서 사용 | 처음 한 번 연결하고 트레이만 남긴 상태에서 조회·작성·취소하는 예 |
| 2.5~2.6절 · 기존 구현 | Buzz에서 참고한 구조, 현재 텔레그램과 PC가 분리된 지점 |
| 3.6~3.9절 · 실행과 과금 | 현재 CLI를 유지하는 범위, 선택 기능, 구독과 통신량 계산 |
| 3.10~3.12절 · 양방향 연동 | 본인 확인, PC 자료, 기기 인증, 서버 접수, 회신과 복구 |
| 3.13~3.18절 · 화면 상세 | 단계별 노출, 업무 캔버스, 연동 설정, 텔레그램, 트레이, 상태별 복구 |
| 4.1~4.5절 · 도입 검증 | 착수 전 선결 과제, 1단계 적용 순서, 기존 28건 및 추가 18건의 합격 조건 |
| 4.6절 · 화면 인수 기준 | 기존 코드 접점 10곳과 추가 화면 시험 15건. 구현 전 기준과 시험 결과를 구분한다. |

| 근거 | 기준과 한계 |
|---|---|
| Buzz 데스크톱 | [정식 릴리스 v1.0.17](https://github.com/block/buzz-app/releases/tag/v1.0.17) · [코드 f8ef7bd](https://github.com/block/buzz-app/tree/f8ef7bd673d0dc902bbd7284badffbcce2d8ff94). 로컬 에이전트 경로 중심 |
| Buzz 릴레이 | [서버 5414efb](https://github.com/block/buzz/tree/5414efb66c52207190a30f359cfc2a3b98f5c9f6). 앱 태그와 별도로 고정한 서버 표본이다. 두 버전의 실연동은 미확인 |
| CoffeeTide | 로컬 `fix/copilot-evidence-context`의 `a9cd73b` 및 기존 작업 파일 기준. 로컬에 저장된 원격 추적 브랜치보다 16커밋 뒤다. `page.tsx`와 `harness.ts`는 양쪽에 차이가 있고 업무 캔버스 일부는 미추적 상태다. |
| 화면 기준 | [시안](CoffeeTide-UI-v3.html) · [캔버스](CoffeeTide-UI-v3.html#work) · [연동 설정](CoffeeTide-UI-v3.html#settings) · [텔레그램](CoffeeTide-UI-v3.html#telegram) · [트레이](CoffeeTide-UI-v3.html#tray). 네 그림은 3.14~3.17절에 수록했다. |
| 이전 자료 | [통합 설계 2판](CoffeeTide-Work-Agent-SPEC.md) · 기존 CoffeeTide 설계 1판(저장소의 `workspace/2026-12/2026-12-14/buzz-review/SPEC.md`), [Buzz 실행기 조사](Buzz-ACP-CoffeeTide.md). 해당 앱에 포함되는 CLI는 `1d7cca8`을 기준으로 분리했다. |
| 검증 범위 | 원본 코드와 앞선 모의 결과, 공식 요금 및 프로토콜 자료를 대조했다. 실제 계정, 운영 DB, 설치본, 배포본 및 모델 응답은 이번 설계에서 검증하지 않았다. |

---

---

# PART 1 — 사용 경험

## 1.1 먼저 사용할 개인용 경로

**현재 쓰는 CLI로 한 번 요청하고, 다음 질문에 필요한 초안만 직접 고른다.** 새 구독, 유료 API 키, 별도 상시 서버, ACP 설치가 첫 사용 조건에 들어가지 않는다. CLI 계정의 기존 구독료와 한도는 그대로 적용된다. 일상적인 대화와 기존 업무 화면은 사용자가 선택한 방식으로 계속 쓴다.

| 가상 업무 A에서 하는 일 | 사용자가 보게 될 동작 | 추가 모델 호출 |
|---|---|---|
| 캔버스를 열고 연결 상태 확인 | 현재 실행기, 인증 유형, 마지막 조회 시각을 보여 준다. 잔여량을 모르면 ‘확인 불가’로 표시한다. | 없음 |
| “납품 안내문 초안 써 줘” 입력 | 보낼 질문, 선택한 허용 자료, 사용할 CLI를 미리 본다. 전송 전까지 입력을 유지한다. | 없음 |
| ‘이 CLI로 한 번 실행’ 선택 | 승인한 입력 한 묶음으로 기존 CLI를 호출한다. 결과에 요청 번호와 실행 경로를 표시한다. | CoffeeTide가 CLI 실행 1회 요청 |
| 결과 A1의 ‘이 초안으로 이어 쓰기’ 선택 | ‘A1 · 1판’과 필요한 부분을 미리 본다. 일반 대화와 다른 업무 자료를 제외한다. | 선택만으로는 없음 |
| “납기만 20일로 바꿔 줘” 전송 | A1의 선택 부분과 새 지시를 보낸다. A1을 보존하고 A2를 별도 결과로 만든다. | 사용자가 누른 두 번째 CLI 요청 |
| ‘두 버전 비교’ 또는 ‘납기 20일’ 직접 기록 | 텍스트 차이와 사용자가 쓴 메모를 보여 준다. AI 검토는 누를 때만 별도 요청한다. | 비교·직접 기록에는 없음 |

실행 1회는 CoffeeTide가 실행기에 업무를 넘긴 횟수다. 각 CLI가 내부에서 모델을 호출하는 횟수나 사용량까지 한 번으로 제한된다는 뜻으로 표시하지 않는다. 한 번의 요청에도 긴 입력, 추론, 내장 동작 등에 따라 제공자 사용량이 달라질 수 있다.

### 실행 위치와 복구 범위

| 경로 | 언제 쓰는가 | 앱을 닫았을 때 | 비용 선택 |
|---|---|---|---|
| 기존 단건 CLI · 개인 기본 | 지금 연결한 PC에서 직접 요청 | 완료되어 저장한 카드는 유지된다. 응답 전 연결이 끊기면 자동 재시도하지 않는다. | 현재 계정 조건 확인. 별도 API 전환 꺼짐 |
| 서버에 작업 기록 + 단건 CLI · 선택 | 다른 기기에서도 처리 상태와 결과를 확인할 때 | 접수 이력은 남는다. 실행 기기와 브라우저 연결이 필요하다. | 기존 서버의 사용량·저장 한도 안에서만 도입 |
| 텔레그램 + 독립 트레이 · 선택 | 본인 개인 채팅으로 등록 PC에 요청 | 웹을 닫아도 된다. 트레이 종료·절전 시 기한 안에서만 대기한다. | 정형 조회는 모델 0회. 원격 작성은 별도 허용과 한 건 확인 |
| 서버에서 모델 실행 · 선택 | 데스크톱을 연결하지 않고 요청할 때 | 저장된 작업은 재개 조건에 따라 처리한다. 상시 실행은 별도 검증한다. | 모델 과금과 서버 비용을 따로 표시 |
| ACP 실행기 + MCP 도구 · 선택 | 실행 과정 확인이나 제한된 자료 조회가 자주 필요할 때 | 재개 가능 여부를 확인한다. 다른 기기에 기존 에이전트 세션을 넘기지 않는다. | 사용량 통제가 검증된 실행기만 사용 |

**별도 비용을 확실하게 피해야 하는 경우**에는 ‘모델 호출 안 함’을 선택한다. 이때 원문 비교, 결과 재열람, 수동 메모와 이미 동기화된 자료의 버전 비교만 사용한다. 외부 요금제를 확인하거나 변경하는 기능은 두지 않는다. 세부 조건은 3.9절에서 정한다.

### 서버 기록을 켠 뒤 한 업무를 이어서 처리하는 예

다음은 설계 동작을 설명하는 가상의 납품 업무다. 실계정에서 수집한 자료는 없다.

| 시점 | 사용자가 하는 일 | CoffeeTide가 보여 주는 결과 |
|---|---|---|
| 월요일 | ‘A사 납품 일정’ 캔버스에서 동기화된 견적서 한 건을 선택하고 “일정 안내문 작성” 요청 | 사용할 업무와 자료, 담당 역할, 실행 경로를 표시한다. 요청 직후 작업 번호를 발급한다. |
| 작성 중 | 실행 탭을 유지한 채 다른 기기에서 ‘B사 견적’을 연다 | 접수 내역은 A사 작업 목록에서만 보인다. 저장 확인 전에 실행 탭이 닫히면 서버 기록을 먼저 조회한다. 전송 후 결과를 알 수 없으면 ‘결과 미확인’으로 두고 다시 호출하지 않는다. |
| 저장 확인 후 | 앱을 닫았다가 다른 기기에서 A사 캔버스를 연다 | 원래 문서 카드 한 장과 근거 버전이 보인다. 동기화가 충돌했다면 결과 보관함에서 연결 상태를 확인한다. |
| 검토 | 견적서 3판을 근거로 “납기 20일로 확정”을 등록하고 자료 변경 알림을 켠다 | 사용자가 확인한 결정과 AI가 작성한 초안의 출처를 구분해 보여 준다. |
| 화요일 | 견적서가 개정된다 | ‘견적서 3판 → 4판, 납기 결정 재확인 필요’ 한 건을 표시한다. 자동 작성은 사용자가 별도로 켠 경우에만 실행한다. |
| 후속 질문 | “지난 안내문에서 바꿀 부분이 있어?” | 유효한 결정과 허용된 최신 자료를 사용한다. 이전 초안은 사용자가 선택했을 때만 비교 대상으로 포함한다. 근거가 바뀐 결정은 재확인 전까지 보류한다. |

## 1.2 서버 기록을 켠 경우의 구성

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

서버 기록을 켜도 모델 실행 위치는 기존 CLI로 유지할 수 있다. 기존 Next.js와 Supabase의 운영 여유를 확인한 뒤 선택한다. 트레이 원격 수신은 이 기능이 포함된 데스크톱 버전이 필요하다. 기존 Electron에서 먼저 검증하며 Rust 전환은 별도 선택이다.

## 1.3 브라우저를 닫고 텔레그램으로 일하기

**한 번 연결하면 브라우저 없이도 본인 텔레그램에서 등록한 PC에 질문할 수 있다.** PC는 켜져 있고 로그인한 운영체제 세션에서 CoffeeTide 트레이가 실행 중이어야 한다. 웹 탭을 닫거나 바리스타 창을 숨겨도 계속 받는다. PC가 꺼져 있거나 절전 중이면 마지막 확인 시각과 대기 상태를 알린다. 기기를 원격으로 깨우지 않는다.

### 사용자가 처음 한 번 설정할 것

1. CoffeeTide의 기존 텔레그램 개인 채팅 연결을 확인한다. 트레이의 ‘이 PC에서 텔레그램 요청 받기’를 누르고 앱에서 기기 이름과 일회성 확인 코드를 대조한다.
2. 조회할 업무에 짧은 별칭을 지정한다. 예를 들어 `납품`을 특정 업무와 보드에 연결한다. PC에서는 해당 업무의 읽기 전용 자료를 따로 지정한다.
3. 텔레그램에 보낼 수 있는 필드와 AI에 보낼 수 있는 자료를 나누어 확인한다. 처음에는 건수와 상태만 공유한다. 제목·요약 공유와 구독 CLI 사용은 각각 별도 선택이다.
4. 트레이에 ‘원격 요청 준비됨’이 나타나면 브라우저를 닫는다. 텔레그램에서 `/pcstatus`로 지정 PC가 마지막으로 응답한 시각을 확인한다. 상태 확인에는 모델을 쓰지 않는다.

### 휴대폰에서 보는 예

가상 업무 ‘납품’에서 제목 공유와 구독 CLI를 이미 허용한 예다. 실제 수신 내역이 아니다. 예시 번호는 설명용이며 실제 확인값은 한 번만 쓸 수 있다.

| 사용자 입력 | 텔레그램에서 확인하는 내용 | CLI 실행 |
|---|---|---:|
| `/pc 납품 남은 일` | ‘14시 32분 PC 조회 완료. 서버 업무 2건, 지정 문서의 할 일 1건. 중복 제외 3건.’ | 0회 |
| `/pcai 납품 납기 안내문 초안 써 줘` | ‘요청 R2. 지정 PC의 Codex 구독 사용. 허용된 발췌 2건. 제목·요약 회신, 원문 첨부 없음. 구독 사용량 차감 가능. 2분 안에 한 번 실행 확인.’ | 0회 |
| `/pcok R2 확인값` | ‘초안을 저장했습니다. 납기 변경 확인이 필요합니다. 자료 확인 14시 35분.’ 로그인 후 원래 업무를 여는 링크를 첨부한다. | 최대 1회 |
| 그 답장에 `/pcai 날짜를 20일로 변경` | 같은 업무의 원래 결과와 현재 권한을 다시 확인한다. 새 초안 요청으로 표시하고 재확인을 기다린다. | 확인 전 0회 |
| `/pccancel R3` | ‘요청 취소’ 또는 ‘중단 요청됨’. 서버가 확인한 상태를 표시한다. | 추가 0회 |

`/pc`는 지원하는 정형 질문만 처리한다. 지원하지 않는 표현은 가능한 조회 목록을 보여 준다. 자동으로 `/pcai`로 전환하지 않는다. 사용자가 직접 입력한 질문도 텔레그램과 CoffeeTide 서버에 전달되므로 비밀값이나 파일 내용을 채팅에 붙여 넣을 필요가 없도록 별칭을 사용한다.

### 요청과 회신 경로

```mermaid
flowchart LR
    Phone(["<b>텔레그램</b><br/><small>본인 개인 채팅</small>"])
    Inbox(["<b>서버 접수</b><br/><small>연결·중복 확인</small>"])
    Tray(["<b>PC 트레이</b><br/><small>요청 가져오기</small>"])
    Sources(["<b>허용한 자료</b><br/><small>서버와 지정 폴더</small>"])
    Cli(["<b>기존 CLI</b><br/><small>확인한 경우만</small>"])
    Deliver(["<b>서버 회신</b><br/><small>저장·발송 확인</small>"])
    Sleep(["<b>기기 대기</b><br/><small>기한 내에만 재개</small>"])
    Phone ==> Inbox
    Inbox ==> Tray
    Sources -.-> Tray
    Tray ==> Deliver
    Tray --> Cli
    Cli ==> Deliver
    Deliver ==> Phone
    Inbox -.-> Sleep
    Sleep --> Tray

    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16

    class Inbox,Tray,Deliver core
    class Phone,Sources context
    class Cli point
    class Sleep muted
```

| 역할 | 처리 기준 |
|---|---|
| ⚫ 참조 `Phone` · `Sources` | 사용자와 채팅을 기존 연결로 식별한다. 허용된 원본만 기기 안에서 합친다. |
| 🔵 핵심 `Inbox` · `Tray` | 서버는 저장 후 접수를 끝낸다. 기기가 서버에 연결해 자기 요청만 가져간다. PC에 외부 접속용 포트를 열지 않는다. |
| 🟡 분기 `Cli` | 목록·건수는 규칙으로 계산한다. 문장 작성은 원격 사용을 허용하고 이번 요청을 확인한 경우에만 한 번 실행한다. |
| 🔵 핵심 `Deliver` | 서버는 승인된 답변만 원래 개인 채팅으로 보낸다. 기기는 봇 키나 수신 채팅을 선택할 권한이 없다. |
| ⚪ 대기 `Sleep` | 조회할 수 없으면 대기·만료를 표시한다. 서버 AI로 대신 작성하지 않는다. |

### 연결 조건에 따른 결과

이 경로는 1단계의 선택 기능이다. 개인 기본인 0단계의 탭 안 대화, 기존 텔레그램의 일반 서버 대화와 실행 범위를 구분한다. 3.10절은 채팅의 처리 방식, 3.11절은 트레이의 수명과 자료 접근, 3.12절은 구현 계약을 다룬다.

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

CoffeeTide의 `presetId`는 캐릭터 배경, 전문 분야, 대화 방식을 선택하고 관계 프로필을 불러오는 데 쓰인다. 서버의 일반 AI는 설정에 따라 Gemini 또는 Kanana를 호출한다. CLI는 브라우저에서 데스크톱으로 별도 요청한다. 따라서 **표현 방식, 업무 역할, 실행기**를 서로 독립적으로 관리할 근거가 있다. `src/lib/ai/harness.ts:329–339` · `src/app/api/copilot/route.ts:65–81` · `src/lib/ai/copilotService.ts:7–20` · `src/app/page.tsx:3056–3064`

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
| 동반자 기억 | 현재 사용자와 공유 또는 선택한 캐릭터 범위를 조회한다. 활성 상태와 일반 민감도 조건에서 최대 4건을 넣는다. 수동 등록은 사용자 확인과 수동 입력 출처를 기록한다. `src/app/api/copilot/route.ts:65–81` · `src/lib/companion/promptContext.ts:40–49` · `src/app/api/companion/memories/route.ts:87–96` | AI의 업무 추출물을 이 등록 경로에 넣으면 사용자 확인 여부와 출처가 달라진다. |
| 업무 캔버스 | 보드는 `schema: 1`이며 `taskId`, 카드, 연결, 이력을 갖는다. 보드용 메모의 `aiPolicy`는 `disabled`다. 직렬화 상한은 210,000바이트다. `src/lib/canvas/workCanvas.ts:21–35` · `src/lib/canvas/workCanvas.ts:101–108` | 보드 전체 또는 첨부 본문을 기억으로 자동 수집할 수 없다. 결과를 보여 주는 권한과 다음 모델에 보낼 권한을 각각 판단한다. |
| 지식 검색 | `relatedTo`는 관련 자료의 점수를 최소 0.9로 올린다. 일반 검색은 다른 일치 자료도 반환할 수 있다. `src/lib/knowledge/search.ts:48–55` · `src/lib/knowledge/search.ts:67–84` | 소유권과 업무별 허용 집합을 먼저 적용한 뒤 그 안에서 검색한다. |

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

CoffeeTide는 화면이 보이는 동안 30초 간격으로 메일과 브라우저 항목을 갱신하고 1분마다 후속 대응 시간을 다시 계산한다. `applyRules`가 숨김·고정·긴급·음소거를 처리한다. 화면의 기간 필터와 푸시용 상위 50건에는 일부 항목만 남는다. 자체 서버 브리핑은 조건부 60초 타이머이고 저장소의 Vercel 예약은 일 1회다. 이 자료로 24시간 실시간 감시를 약속할 수 없다. `src/app/page.tsx:201–202` · `src/app/page.tsx:2444–2505` · `src/lib/automation/rules.ts:46–74` · `src/lib/mergeView.ts:49–75` · `src/lib/push/scheduler.ts:10–21` · `vercel.json:3–7`

## 2.4 업무 대기열

| 구현 기준 | Buzz v1.0.17의 동작 |
|---|---|
| 분리 접수 | 에이전트별 직접 호출과 감시 대기열은 각각 32건 한도다. 종류별 60초에 60건을 허용한다. 감시 작업은 분류 중 예약한 자리도 계산한다. 한 관심 주제에는 8건까지 대기할 수 있다. [runner.ts:138](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L138-L150) · [runner.ts:241](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L241-L248) · [runner.ts:1691](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1691-L1721) |
| 실행 순서 | 비어 있는 직접 호출 자리를 먼저 사용한다. 같은 주제는 순서대로, 다른 주제는 최대 8개까지 함께 실행한다. 해당 주제의 대기 작업이 없으면 예약 작업도 검토한다. [runner.ts:3852](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3852-L3878) |
| 초과와 변경 | 한도 초과로 접수가 거절되는 경로가 있다. 실행 직전 감시 버전과 활성 상태를 재검사한다. 분류 완료 순서가 뒤바뀌어도 먼저 도착한 요청의 판정을 기다린다. [runner.ts:3633](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3633-L3659) · [runner.ts:3163](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3163-L3195) · [runner.ts:2959](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L2959-L2986) |
| 재접속과 밀린 요청 | 재수신 이벤트는 에이전트당 최대 512건을 별도로 기다리게 한다. 다시 읽을 때 1시간이 지난 직접 멘션은 건너뛴다. 감시 조건에 맞은 과거 메시지는 같은 규칙끼리 묶어 오래된 순서로 한 번에 처리한다. [runner.ts:236](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L236-L251) · [runner.ts:1615](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1615-L1635) · [runner.ts:1788](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1788-L1799) · [runner.ts:2494](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L2494-L2503) |
| 재시작 | 진행 지점 저장과 현재 실행 대기열은 별도다. 실행기가 사라지면 대기열을 비우는 경로도 있다. Codex 플러그인은 저장된 세션으로 재개할 수 있음을 선언한다. 모든 요청의 영구 보관이나 외부 모델의 정확히 한 번 실행을 보장할 근거는 없다. [catch-up.ts:356](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.ts#L356-L382) · [runner.ts:3797](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L3797-L3816) · [run.ts:45](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/run.ts#L45-L67) |

### CoffeeTide에서 요청 한 건을 추적한 결과

| 위치 | 현재 소스에서 확인한 동작 |
|---|---|
| 입력 | `requestWorkCanvasAi`는 분리 이력을 선택하고 제목과 요청을 조합한다. 선택 업무 ID로 Client쪽 입력을 좁히며 진행 중에는 `copilotBusy`로 새 입력을 제한한다. `src/app/page.tsx:3304–3324` · `src/app/page.tsx:3011–3039` · `src/app/components/canvas/WorkCanvasView.tsx:133` |
| 서버 요청 | `/api/copilot` 본문에 별도 업무 ID가 없다. 일반 경로는 설정에 따라 Spark, 계정의 최근 항목과 관계 각 500건, 아카이브를 조회하고 검색에 직접 일치하지 않은 허용 항목도 보충할 수 있다. 다른 업무 자료가 실계정에서 전송됐는지는 미확인이다. `src/app/page.tsx:3145–3154` · `src/app/api/copilot/route.ts:354–401` · `src/app/api/copilot/route.ts:422–437` · `src/app/api/copilot/route.ts:484–514` |
| 실행기 | Gemini는 자료를 재구성하고 도구 사용을 분기한다. Kanana는 실제 구성한 항목 ID와 크기 제한을 반환한다. CLI는 질문과 이력 중심으로 최대 8턴, 48,000바이트를 구성한다. 브라우저와 데스크톱 양쪽에서 동시 요청을 제한한다. `src/lib/ai/gemini.ts:459–501` · `src/lib/ai/kanana.ts:94–112` · `src/lib/ai/desktopAi.ts:137–161` · `desktop/cli-ai.cjs:124–130` |
| 비동기 처리 | `requestAiJob`은 호출마다 UUID를 만든다. Redis의 `NX` 또는 로컬 파일의 `wx`로 같은 ID를 한 번 생성한 후 Next.js `after`로 실행한다. 결과는 24시간 보관한다. 실행 제한은 240초이며 조회 시 270초를 넘긴 실행을 실패로 표시한다. 타이머만으로 외부 모델 취소가 확인되지는 않는다. `src/lib/ai/jobs/client.ts:44–71` · `src/lib/ai/jobs/store.ts:23–56` · `src/lib/ai/jobs/server.ts:7–28` · `src/lib/ai/jobs/server.ts:70–81` · `src/lib/ai/jobs/types.ts:1–29` |
| 결과 전달 | 기존 콜백은 문서 ID를 새로 만들고 업무 보드에 붙인다. 복구 목록은 계정별 최근 30개의 ID와 시각을 기록한다. 재접속 후 `copilot` 결과는 일반 대화로 열리고 `canvas`는 별도 AI 문서 편집 경로다. `src/app/page.tsx:3313–3324` · `src/lib/ai/jobs/client.ts:5–18` · `src/app/page.tsx:3763–3781` |
| 재사용할 동시성 처리 | Telegram은 중복 수신 검사, 처리권과 만료 시각, 응답 저장 후 재전송을 구현한다. 업무 대기열에서 같은 원리를 활용할 수 있다. `supabase/migrations/20261021_telegram_channel.sql:99–132` · `src/lib/telegram/worker.ts:42–80` · `src/lib/telegram/worker.test.ts:26–68` |

**적용 판단** — 업무 ID와 결과의 연결, 전송 가능한 자료의 범위가 우선이다. 이 두 계약을 정해야 오래 실행되는 작업과 여러 담당을 안전하게 추가할 수 있다.

## 2.5 Buzz의 하네스와 CoffeeTide에서 재사용할 부분

하네스는 모델을 사용하는 프로그램을 시작하고 대화를 주고받는 연결 코드다. ACP(Agent Client Protocol)는 앱에서 외부 에이전트로 질문을 보내고 진행을 받는 규격이다. MCP(Model Context Protocol)는 그 에이전트가 앱이 제공한 도구를 호출하는 규격이다. [Buzz 기능 소개](https://github.com/block/buzz/blob/5414efb66c52207190a30f359cfc2a3b98f5c9f6/README.md#L110-L119)에는 CLI와 하네스가 한 줄에 적혀 있다.

| Buzz에서 확인한 코드 | CoffeeTide의 기존 접점 | 설계 판단 |
|---|---|---|
| [범용 ACP 플러그인](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/index.ts#L282-L288)은 기본 꺼짐이다. [명령 확인](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/config.ts#L151-L207) 후 사용한다. | `desktop/cli-ai.cjs:67–74,271–283`은 Claude Code와 Codex의 실행 옵션을 따로 구성한다. | 기존 단건 경로를 남긴다. ACP는 새로 지원하는 실행기에만 선택 적용한다. |
| [Goose](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/goose/goose.ts#L463-L496)는 ACP, [Codex](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/rpc.ts#L86-L95)는 app-server, [Claude](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/claude-code/claude.ts#L397-L406)는 stream-json을 쓴다. | `desktop/cli-ai.cjs:208–246`은 계정·모델 조회에 app-server와 Claude SDK를 쓴다. | 목록 조회가 성공해도 대화 재개, 도구 제어, 과금 상한은 따로 검증한다. |
| [대화별 세션](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L521-L544)과 [재개 전 검사](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/agent-sessions.ts#L1789-L1818)를 사용한다. | `src/app/page.tsx:3031–3039,3304–3324`의 분리 이력과 원래 업무 ID를 활용할 수 있다. | 대화의 연속성은 업무와 선택한 결과의 연결로 먼저 제공한다. 실행기 내부 이력은 선택 사항이다. |
| [로컬 HTTP MCP](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L369-L387)에서 [도구를 호출](https://github.com/block/buzz-app/blob/v1.0.17/src/buzz-mcp/rpc.ts#L56-L88)하고 앱이 게시한다. | `src/lib/cloudTools/registry.ts:68–120`의 도구 정의와 입력 검증, `src/lib/knowledge/policy.ts:7–49`의 자료 정책이 있다. | 업무 조회만 별도 목록으로 연다. CoffeeTide가 답변을 저장하므로 모델이 직접 카드를 만드는 도구는 두지 않는다. |
| [buzz-cli](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/src/commands/messages.rs#L1427-L1466)는 실행 명령 `buzz`로 릴레이를 조작한다. | 현재 앱이 모델용 CLI를 실행하는 방향과 외부에서 CoffeeTide를 호출하는 방향이 다르다. | 외부 자동화 수요가 생긴 경우에만 별도의 `coffeetide` 명령을 둔다. |
| [범용 ACP 권한 처리](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/steps.ts#L64-L76)는 허용 선택지를 자동 선택할 수 있다. | `src/lib/cloudTools/governance.ts:96–159,215–259`에 별도 승인과 중복 방지 절차가 있다. | 업무 범위를 넓히는 요청과 과금 동의는 사용자 화면에서만 처리한다. 자동 허용은 채택하지 않는다. |

### 실제 로컬 코드에서 확인한 입력 차이

이전 조사에서 `askCopilot`과 `requestWorkCanvasAi`를 추출해 모의 브리지로 보냈다. 일반 질문은 12개 메시지 중 최근 8개를 포함했다. 업무 A의 연속 두 요청은 각각 이력 0개였고 두 번째 요청에 첫 초안은 없었다. 업무 A의 결과 문서는 2장, 업무 B는 0장이었다. 이는 입력과 저장 위치가 따로 정해진다는 근거다. 실제 모델 추론이나 화면 전체를 검증한 결과는 아니다.

`src/lib/ai/desktopAi.ts:137–148`은 질문 6,000자와 전체 48,000바이트를 제한하고 업무 자료를 전달하지 않았다고 안내한다. 서버 일반 대화의 `contextItems`와 캔버스의 업무 제목은 서로 다른 입력이다. 업무 전용 입력을 구성할 때 기존 일반 대화 안내를 그대로 붙이면 전달한 자료에 대한 설명이 어긋난다.

### 비용을 좌우하는 현재 동작

- `desktop/cli-account.cjs:12–29`는 구독·API 키·기타를 구분하고 사용량 화면으로 안내한다. 결제 계정의 잔액, 추가 크레딧 사용, 자동 충전 상태를 증명하지 않는다. `desktop/cli-ai.cjs:208–225,279–280`에서는 계정 조회가 실패해도 질문 실행으로 진행할 수 있다.
- `src/lib/ai/gemini.ts:34–35,114–152`는 기본 모델 별칭과 대체 모델 목록을 사용한다. 404·503 응답에서는 다음 후보를 시도하고 429에서는 대기한다. `allowCloudTools=false`만 설정해도 모델 재시도까지 꺼지지는 않는다.
- `src/lib/ai/kanana.ts:39,94–112,142`는 모델과 입력 크기, 실제 포함 자료를 구분한다. API 요금이나 운영 자원이 무료라고 가정하지 않는다. `src/lib/ai/fallbackEngine.ts:37,69`의 규칙 기반 처리와 구분한다.

## 2.6 텔레그램과 PC의 기존 연결 지점

현재 코드에서 확인한 사실과 3판의 추가 범위를 구분했다. 특정 계정에서 일어난 과거 장애나 운영 서버의 현재 상태를 판정한 결과는 아니다.

| 접점 | 로컬 코드에서 확인한 동작 | 이번 설계에서 바꿀 경계 |
|---|---|---|
| 수신 | `src/app/api/telegram/webhook/route.ts:9–58`에서 웹훅 인증, 개인 채팅과 발신자 대조, 연결 제안, 이벤트 확보 뒤 처리 완료를 기다린다. | 인증과 연결을 유지한다. 원격 요청만 접수 확정 후 즉시 응답한다. |
| 서버 모델 | `src/lib/telegram/worker.ts:14–39`에서 같은 연결의 최근 24시간 내 발송 문답 4건을 조회한다. 업무 질문은 서버에서 허용된 최근 항목 최대 80건을 후보로 쓴다. | 원격 문답을 일반 서버 이력에 넣지 않는다. `ai_fallback` 또는 `local_rules`를 PC 조회 성공으로 해석하지 않는다. |
| 작업 처리 | `supabase/migrations/20261021_telegram_channel.sql:22–34,99–132`의 기존 상태는 `processing, ready, sent`다. 처리권 270초, 연결별 동시 한 건, 신규 분당 10건, 최대 5번의 처리 시도가 있다. | 기존 규칙을 이용한 장기 대기는 다른 요청까지 막을 수 있다. 원격 대기와 제어 명령을 별도로 저장한다. |
| 저장과 발송 | `src/lib/telegram/worker.ts:42–79`는 기존 실행이 진행 중이면 재진입 시 실패로 돌린다. `src/lib/telegram/store.ts:48–60`은 연결과 처리권을 다시 확인한다. `src/lib/telegram/sender.ts:8–22`는 메시지 ID를 반환하지 않는다. | 발송 전 검사를 재사용한다. 성공 메시지 ID 수집을 추가하고 `src/lib/telegram/tradingAlerts.ts:146–172`의 전달 미확인 처리 원칙을 참고한다. |
| PC에 표시된 자료 | `src/app/page.tsx:1817–1854,2467–2488,2509–2512`는 브라우저 자료와 서버 항목을 합친다. 숨은 탭의 정기 스캔은 중단된다. 미분류 항목에는 별도 분류 요청이 생긴다. | 화면 목록 전체를 전달하지 않는다. 원격 조회는 분류 API를 거치지 않는 읽기 기능으로 분리한다. |
| 데스크톱 대화 | `src/app/components/barista/DesktopBaristaConnector.tsx:145–154,178–180`은 웹에서 3초마다 PC 상태를 읽는다. `desktop/bridge.cjs:53–63,101–113,172–190,226`은 루프백에서 동작하며 재연결·만료 때 실행 취소를 요청한다. | 현재 3초 검사는 PC 내부 통신이다. 서버 접속은 별도 기기 인증으로 처리한다. 웹 연결 만료가 원격 실행을 취소하지 않도록 분리한다. |
| 기기 실행기 | `desktop/cli-ai.cjs:67–74,105,124–150,213–225,271–291`의 도구 제한, 단일 실행, 종료·응답 처리를 활용한다. | 원격에서는 구독·모델·실행 경로가 확인된 경우만 실행한다. 기존 격리 옵션의 실제 효과를 검증하기 전에는 원격 AI를 켜지 않는다. |

---

---

# PART 3 — CoffeeTide 적용 설계

이하 테이블·경로·상태·한도는 제안이다. 3.1~3.5절은 서버 기록과 확장 기능까지 포함한다. 개인용 0단계는 3.6절의 좁은 범위만 먼저 적용하고 모든 단계에서 3.2절 자료 정책과 3.9절 비용 기준을 지킨다. 현재 소스의 이름과 연결되는 경우에는 근거를 함께 표기했다.

## 3.1 사용자 화면과 역할 관리

아래 표는 전체 단계의 기능을 다룬다. 지금 설계한 화면과 처음 설치했을 때의 차이는 3.13절, 사용자의 선택과 실행 결과는 3.14~3.18절에서 정한다.

기존 ‘오늘 업무 → 내 업무 → 캔버스’에서 시작한다. 0단계에는 요청, 결과 카드, 비용 확인만 추가한다. 나머지 화면은 해당 기능을 켤 때부터 표시한다. 사용자는 업무마다 담당과 사용할 자료를 고른다. 첫 요청 때는 작성 담당을 기본으로 제안하며 매번 에이전트를 새로 만들 필요가 없다. `doc/work-canvas.md:사용-흐름`

| 화면 | 사용자가 보는 정보 | 가능한 동작 |
|---|---|---|
| 요청 영역 | 담당, 실행기, 업무 본문과 추가 자료의 이름·버전, 제외 사유 | 자료 선택, 전송 내용과 결제 경로 미리보기, 요청. 접수 확인 전까지 입력을 보존한다. |
| 작업 목록 | 직접 요청·감시 구분, 기다리는 이유, 시작 시각, 결과 연결 여부 | 원래 업무로 이동, 대기 취소, 중단 요청, 미확인 결과 조회 |
| 문서 카드 | 생성 시각, 실행기, AI 생성 또는 규칙 기반 표시, 실제 전송한 자료, 최신판 여부 | 열기, 비교, 기억 후보 선택, 검토 요청 |
| 업무 기억 | 확인한 결정, 근거 링크, 작성 주체, 유효 기간과 재확인 사유 | 확인·수정·폐기. 새 내용은 새 버전으로 남긴다. |
| 변경 알림 | 변경 전후 버전, 적용 규칙, 마지막 확인 시각, 다음 확인 방법 | 이번 건 닫기, 감시 일시 중지, 재개, 이 변경으로 초안 요청 |
| 텔레그램·기기 | 본인 채팅, 지정 PC, 마지막 조회 시각, 원격 모드와 공개 범위 | 등록, 잠시 중지, 해제, 기기 교체, 원격 CLI 사용 제한 |
| 트레이 메뉴 | 웹 연결과 독립된 원격 수신 상태, 실행 한 건, 전달 결과 | 조회 폴더 지정, 작업 중단, 기존 결과 직접 공유, 원격 수신 종료 |
| 설정 | 역할별 기본 실행기, 결제 유형, 자동 작성 허용 여부, 사용 횟수와 한도 사유 | 역할 설정 저장, 비활성화, 연결 해제. 실행 중인 요청에는 적용 버전을 표시한다. |

### 책임과 시작 조건

| 역할 | 받을 입력 | 만들 수 있는 결과 | 시작 조건 |
|---|---|---|---|
| 작성 담당 | 현재 업무와 사용자가 허용한 자료 | 요약·초안·근거 목록 | 직접 요청, 이후 별도 허용한 자동 작성 |
| 검토 담당 | 사용자가 지정한 초안 버전과 재확인된 근거 | 지적 사항, 빠진 근거, 수정 제안 | 사용자가 ‘검토 요청’을 누른 경우 |
| 변경 감시 | 허용한 원본의 ID·버전·상태·시간 | 변경 알림 또는 지정된 작성 담당의 작업 후보 | 활성 규칙을 만족한 경우 |
| 텔레그램 개인 채팅 | 본인이 미리 허용한 업무와 기기 | 규칙 조회 또는 선택한 CLI 초안 | PC 모드가 켜져 있고 3.10절의 요청별 확인을 충족한 때 |

감시는 규칙 처리로 시작한다. 별도 모델 상주 비용을 만들지 않는다. 검토 담당은 원본을 수정하지 않고 독립된 결과를 남긴다. 첫 구현은 작성 담당만 활성화한다.

- `agentId`는 소유자 계정 안에서 유지하는 식별자다. 이름을 바꿔도 같은 담당이다. `personaId`는 말투와 외형, `executor`는 실제 실행 경로다. 같은 캐릭터를 선택해도 역할별 권한과 기억을 합치지 않는다.
- 등록 시 소유자, 역할, 활성 여부, 실행기, 허용 동작과 설정 버전을 저장한다. 업무 배정에는 `taskId`, `boardItemId`, 허용 자료와 버전을 둔다. 모델 이름·페르소나·프롬프트 문구만으로 권한을 늘릴 수 없다.
- 역할 설정은 초안에서 활성화하고 필요할 때 중지·재개한다. 배정을 해제하면 해당 업무에서만 사용할 수 없게 된다. 저장 시 서버가 실행기 지원 여부와 소유권을 검사한다. 사용할 수 없는 설정은 사유를 표시한다. 설정 버전이 바뀐 대기 작업은 재검토하고, 해제 시 미발송 작업을 취소한다.
- 팀 작업은 한 단계씩 명시적으로 연결한다. `parentRunId`와 선택한 결과 버전을 새 검토 요청에 넣는다. 서로 다른 담당에게도 동일한 자료 검사를 적용한다. 작성과 검토에 같은 모델을 사용했다면 그대로 표시한다.

## 3.2 업무별 기억과 모델 입력

기본 범위는 `(userId, taskId, agentId)`다. 여기에 대화 갈래를 나타내는 `threadId`를 추가한다. 한 갈래에서 ‘새로 시작’을 누르면 이전 대화 요약과 실행기의 재개 세션을 제외한다. 업무에 확인된 결정은 열람할 수 있다. 업무 간 전파는 기본적으로 꺼 둔다.

| 정보 | 보관과 갱신 | 다음 요청에 쓰는 기준 |
|---|---|---|
| 캐릭터·개인 선호 | 기존 동반자 저장소 | 업무 요청에는 표현에 필요한 확인된 호칭·말투만 사용한다. 업무 사실이나 권한의 근거로 삼지 않는다. |
| 현재 업무와 자료 | 기존 `unified_items`와 명시적 연결 | 요청마다 최신 유효 버전을 읽는다. 보드 안에 복사된 텍스트보다 소유권과 정책을 조회할 수 있는 원본을 사용한다. |
| 확인한 결정 | 업무 기억에 직접 작성하거나 후보를 검토해 확정 | 유효한 버전과 근거가 모두 확인된 항목. 다른 담당에게는 사용자가 해당 업무 안에서 공유한 항목만 제공한다. |
| 최근 대화 요약 | 갈래별 최근 결과에서 만든 임시 요약과 원본 참조 | 같은 업무·담당·갈래에 한정한다. 원래의 정책과 삭제를 상속한다. 사용자 확인 전에는 참고 정보로 표시한다. 개인 기본값은 별도 요약 호출 없이 선택한 초안만 포함한다. |
| 결과 문서 | 독립된 실행 결과와 사용자 보드의 문서 카드 | 사용자 선택과 재검증 후 비교 대상으로만 사용한다. 생성됐다는 이유로 사실로 채택하지 않는다. |
| 실행·판정 기록 | 요청 ID, 출처 버전, 상태, 규칙, 시각 중심 | 이력과 복구용이다. 모델에 대화 이력으로 일괄 전달하지 않는다. |
| PC 원본과 텔레그램 답장 | 원본은 지정 PC, 서버에는 권한·버전과 허용된 결과만 보관 | 등록 기기·업무·채팅이 모두 일치하고 원본과 공개 범위를 재확인한 답장만 이어 쓴다. |

### 기억 등록과 폐기

1. 사용자가 직접 쓴 결정은 확인 버튼을 누른 뒤 등록한다. AI 제안은 `candidate`로 따로 둔다. 근거와 작성 주체를 보여 주고 본인이 원문을 검토한 경우에만 `confirmed`로 전환한다. 직접 작성한 결정은 사용자의 확인 기록을 출처로 둔다. 특정 원본을 근거로 지정했다면 해당 원본의 버전도 함께 기록한다.
2. 결정은 `memoryId`와 개정 번호로 추적한다. 수정본이 이전 버전을 대체한다. 원본이 개정되면 연결된 기억과 요약을 `stale`로 바꾸고 재확인 전까지 제외한다. 원본이 서로 충돌하면 최신 시각만 보고 확정하지 않는다.
3. 원본의 삭제·접근 해제·전송 정책 축소 시 원본과 모든 파생 항목을 즉시 읽기 대상에서 뺀다. 폐기한 항목은 삭제 표시와 개정 번호로 늦게 도착한 이전 사본의 복원을 막는다. 재등록은 명시적인 새 확인으로 처리한다.
4. 읽기 결과를 ‘있음·없음·확인 불가’로 나눈다. 일시적 조회 실패를 ‘없음’으로 기록하지 않는다. 업무나 계정 전환 시 진행 중 요청을 취소하고 캐시 세대 번호를 바꿔 이전 응답을 폐기한다.
5. 초깃값으로 미확인 후보는 7일, 임시 요약은 마지막 사용 후 7일, 확인한 결정은 정한 만료일 또는 업무 삭제까지 보관한다. 실행 결과 본문은 최대 24시간 보관하고 사용자가 보드에 저장한 문서는 보드의 수명과 삭제 정책을 따른다. 이미 저장된 문서는 원본의 권한 변경 시 새 AI 입력에서 제외한다. 사용자가 직접 편집한 카드 본문까지 자동 삭제하지는 않는다. 기간은 기존 AI 작업 보존 주기와 검토 부담을 기준으로 잡은 조정값이다.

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

**정책 경계.** 서버 AI와 외부 모델을 쓸 수 있는 데스크톱 CLI는 `aiPolicy=cloud_allowed`이고 `privacyScope`가 `local_only`가 아닌 원본만 사용한다. `disabled`는 모든 자동 AI 처리에서 제외한다. `local_only`는 기기 내 처리와 외부 호출 차단을 검증한 경로에서만 허용한다. 서버에서 이 정책을 확인할 수 없는 자료는 전송을 보류한다. `src/lib/data/contracts.ts:13–25` · `src/lib/knowledge/policy.ts:7–49`

보드는 `aiPolicy=disabled`이므로 연결 확인에 필요한 식별자만 사용한다. 보드의 메모·문서·첨부를 모델 입력으로 일괄 확장하지 않는다. 문서를 다음 요청에서 쓰려면 사용자가 해당 결과를 선택해 원래의 출처와 정책을 검증하거나 별도 허용 자료로 등록한다. 기존 카드에 출처가 없으면 자동으로 읽지 않는다. 기기 전용 파일은 현재 계정의 IndexedDB에 둔다. `src/lib/canvas/workCanvas.ts:101–108` · `src/lib/canvas/workCanvasAssets.ts:5–18`

첫 버전은 계정 동기화가 확인된 업무에서만 추가 자료를 사용한다. 원본 권한은 서버에서 판정하며 모델은 선택한 CLI가 호출한다. 게스트와 기기 전용 업무는 기존 사용 경로를 유지한다. 업무 전용 요청을 일반 질문으로 자동 전환하지 않는다. 업무 CLI 요청에는 같은 범위 검사로 만든 입력을 명시적으로 전달하고 요청 ID·연결 세대·응답 제공자를 대조한다. 기존 CLI 입력에는 ‘업무 데이터는 전달되지 않았습니다’라는 안내가 있으므로 별도의 업무 입력 형식이 필요하다. `src/lib/ai/desktopAi.ts:137–161`

1단계의 트레이는 동기화된 업무에 별도 등록한 PC 자료를 보충한다. 서버는 승인 범위를 검증하고 기기는 원본과 판본을 검증한다. 3.11절의 두 검사가 모두 필요하다. 0단계 임시 초안이나 브라우저에서 열었던 폴더가 원격 입력으로 승계되지 않는다.

## 3.3 능동적 감시와 판정 기록

사용자가 감시할 업무, 원본, 시작 시점, 알림 방식과 중지 조건을 직접 선택한다. 기본은 감시 꺼짐이다. 켠 뒤 첫 동작은 ‘변경 알림’으로 제안한다. 모델 비용이 드는 ‘자동 초안 작성’은 별도 예산을 확인하고 업무별로 켜며 자동 발송이나 상태 변경 권한을 포함하지 않는다.

### 기준 표

| 규칙 | 대상과 조건 | 발생을 구분하는 값 | 기본 동작 |
|---|---|---|---|
| 자료 개정 | 연결한 원본의 본문 또는 지정 필드가 이전 관찰 이후 변경 | 원본 ID와 개정 번호 | 변경 내역과 영향받은 결정 표시 |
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

**실행 근거.** 판정마다 `ruleId/revision`, `eventKey`, 원본 버전, 일치한 기준과 예외, 선택한 동작, 제외 사유, `runId`를 남긴다. 예를 들어 ‘견적서가 3판에서 4판으로 변경됨 · 자동 작성 꺼짐 · 알림만 생성’이라고 설명한다. 메일 본문과 프롬프트를 진단 로그에 복사하지 않는다.

**관찰과 복구.** 첫 단계에서는 화면이 열렸을 때와 복귀 시 동기화된 원본의 최신 상태를 비교한다. 규칙 등록 시 현재 버전을 기준으로 잡는다. 기존 자료 전체를 새 도착으로 처리하지 않는다. 감시별 진행 위치와 실제로 확인한 버전을 따로 저장한다. 원본 목록은 `(updated_at, id)` 순으로 읽고 직전 구간을 겹쳐 조회한다. 이벤트 판정과 작업 접수 또는 생략 기록을 저장한 뒤에만 진행 위치를 옮긴다. 시각이 같은 자료는 ID로 정렬한다. 삭제 표시도 처리한다. `src/app/api/sync/changes/route.ts:12–55`

현재 항목의 최종 상태만 있는 경우 중간의 모든 수정 내역을 재구성할 수 없다. 마지막 확인부터 관찰한 최종 차이를 표시한다. 이후 상시 감시는 소유자별 서버 작업자가 유효한 동기화 원본을 읽을 수 있을 때 추가한다. 달력 예약은 IANA 시간대와 현지 시각을 보존하고 실행 시각은 UTC로 기록한다. 중복된 현지 시각은 첫 회 한 번, 존재하지 않는 시각은 예약 시각 이후 첫 유효 시각으로 이동한다. 시간대 변경 시 이전 예약을 무효화하고 다음 회차를 다시 계산한다.

## 3.4 대기열과 재실행

이 절은 서버에 접수하는 1단계 이후의 계약이다. 0단계에는 영구 대기열이 없다. 연결당 한 요청만 실행하며 사용자가 직접 실행하지 않은 작업을 나중에 자동으로 시작하지 않는다.

### 접수 및 실행 기준

| 항목 | 첫 운영값 제안 | 이유 |
|---|---|---|
| 직접 요청 | 사용자별 대기 5건. 동일 요청 재전송은 기존 번호로 조회 | 소수 업무를 연속으로 맡길 수 있고 자동 작업이 직접 요청 자리를 쓰지 않는다. |
| 자동 요청 | 사용자별 대기 20건. 같은 업무·규칙·대상은 대기 중 최신 한 건으로 합침 | 새로고침과 연속 수정이 호출량을 키우지 않도록 한다. |
| 실행 동시성 | 서버가 처리권을 발급한 전체 작업은 사용자당 1건. 기기 실행은 연결당 1건 제한도 적용 | 기존 단일 실행 제약과 입력 순서를 먼저 지킨다. 병렬 처리 확대는 대기 시간과 비용 측정 후 결정한다. |
| 순서 | 직접 요청 우선, 같은 등급은 접수순. 직접 3건을 연속 처리한 뒤 실행 가능한 자동 작업 한 건에 차례 부여 | 수동 질문의 체감 지연과 자동 작업의 장기 대기를 함께 줄인다. 진행 중 작업은 선점하지 않는다. |
| 비용 | 자동 모델 호출은 기본 하루 0회. 별도 허용 시에만 3.9절 한도 적용. 화면에 실제 요청 수·대체 응답 수·확인 가능한 사용량을 표시 | 감시 기능을 켰을 때 예상 밖의 반복 호출을 막는다. 모델을 호출하지 않는 변경 알림은 별도 집계한다. |
| 한도 도달 | 직접 요청은 입력을 유지하고 명시적으로 접수 거절. 자동 요청은 병합 또는 ‘미처리 변경 있음’으로 남김 | 접수되지 않은 작업을 실행 중으로 표시하거나 조용히 버리지 않는다. |

수치는 성능 측정 전 조정 가능한 시작값이다. 역할별 예외로 상한을 낮출 수 있다. 사용자 전체 한도는 역할을 늘려도 그대로 적용한다. 순서 카운터, 실행권, 일일 예산은 서버에서 원자적으로 갱신한다. 허용된 자동 호출은 사용자 시간대의 날짜별로 물리 호출 직전에 한 차례를 차감한다. 사용량을 파악할 수 없는 CLI와 ACP에는 자동 호출을 허용하지 않는다. 미확인 호출도 포함한다. 실제 외부 실행 여부를 모르는 작업이 있으므로 동시성 한도는 서버가 처리권을 발급한 작업 수에 적용한다.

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
| queued | 대기 사유가 없고 현재 승인 범위가 일치할 때만 처리권 획득 | claimed |
| queued | 사용자 취소 또는 규칙 해제 | cancelled |
| queued | 복구 불가 입력 오류 | failed |
| claimed | 호출 전 일시 오류 또는 임대 만료, 재확인이 필요한 승인 변경 | queued |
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
- 외부 CLI 접수는 `needs_user_confirmation`이 사라질 때까지 선점 후보에서 제외한다. 직접 요청은 앱의 전송 확인 또는 3.10절의 제한된 텔레그램 확인, 자동 요청은 명시적으로 켠 규칙의 허용 범위를 근거로 삼는다. 선점과 `attempts`, `start`에서 입력·원본 버전·계정·실행기·기기 세대·정책·과금 설정을 승인 지문과 대조한다. 값이 바뀌면 승인을 무효화하고 호출 전 처리권을 반납한다. 다시 확인하기 전에는 실행하지 않는다. 권한 회수와 취소가 우선한다.
- 처리권은 60초, 20초마다 갱신하는 값으로 시작한다. 전송 전 일시 오류에 한해 5초, 30초 후 최대 두 번 재시도한다. 실행 제한은 기존 서버의 240초를 출발점으로 삼고 실제 배포 환경의 실행 한도를 먼저 확인한다. 처리권을 갱신할 수 없는 환경에는 장시간 자동 처리를 켜지 않는다.
- 원격 PC 조회는 승인 범위 내에서 직접 요청으로 집계한다. 기기 대기·승인 대기 때 실행 자리를 사용하지 않는다. 텔레그램 제어 명령과 회신 전송은 모델 대기열 밖에서 처리한다. 기한과 재시도 조건은 3.12절을 따른다.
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

1. 업무 카드 저장을 허용한 결과를 저장하고 `attachment=pending`으로 둔다. 서버 작업자가 요청 때 검증한 `boardItemId`로 보드를 다시 읽는다. `taskId`, 사용자, 보드 연결 및 근거의 최신 버전을 다시 확인한다. 현재 화면의 선택값을 참조하지 않는다.
2. 새 문서와 카드 ID는 `runId`에서 결정한다. 동일 ID를 가진 카드나 적용 영수증이 있으면 이미 처리한 결과로 판정한다. 현재 `addWorkCard`는 매번 ID를 새로 만들므로 전용 반영 경로에서는 미리 정해 둔 ID를 사용해야 한다. `src/lib/canvas/workCanvas.ts:62–65` 기존 `attachWorkDocument`는 같은 문서 ID를 다시 넘기면 수정 경로로 들어가므로, 사용자의 후속 편집을 덮어쓰지 않도록 호출 전에 검사한다. `src/lib/canvas/workCanvas.ts:70–78`
3. 최신 보드에서 카드 추가 후 `boardFits`와 실제 동기화 요청 한도를 확인한다. 서버의 전용 반영 함수가 보드 버전 조건부 갱신과 결과 행의 적용 영수증을 **한 트랜잭션**으로 저장한다. 일반 동기화의 개별 응답 저장을 이 원자성의 근거로 삼지 않는다. `src/lib/canvas/workCanvas.ts:106–108` · `src/app/api/sync/mutations/route.ts:39–42` · `src/app/api/sync/mutations/route.ts:187–201` · `src/app/api/sync/mutations/route.ts:303–313`
4. 원본 개정은 자동 연결을 멈추고 이전 버전이라는 안내와 함께 `attachment=needs_review`로 둔다. 보드 버전 충돌은 최신 보드에서 같은 ID를 다시 찾고 한 번만 재시도한다. 편집 충돌, 크기 초과, 저장 공간 부족은 `attachment=needs_review`로 남긴다. ‘결과 보기’와 ‘다시 연결’은 저장된 결과만 사용한다. 삭제한 보드·카드는 재생성하지 않는다.
5. 적용 후 Client쪽은 동기화 변경분을 병합한다. 대기 중인 로컬 편집이 있으면 기존 충돌 처리로 넘긴다. 푸시는 연결 성공 또는 검토 필요 상태가 확정된 후 별도로 보낸다. 수신 실패로 본문을 다시 생성하지 않는다. `src/app/hooks/useCloudSync.ts:186–284` · `src/lib/ai/jobs/server.ts:27–53`

## 3.5 저장 구조와 API

### 논리 저장 구조

기존 `unified_items`의 기본키는 `(user_id, id)`다. `task_id`와 `board_item_id`의 형식은 기존과 같은 텍스트로 유지한다. 보드 ID는 긴 업무 ID에서 별도 생성될 수 있으므로 문자열 합성으로 역산하지 않는다. `supabase/schema.sql:20–47` · `src/lib/canvas/workCanvas.ts:101–104`

| 제안 테이블 | 주요 필드 | 제약과 조회 기준 |
|---|---|---|
| `work_agents` | user_id, agent_id, role, persona_id, executor, status, revision | 사용자와 에이전트로 유일. 실행기 비밀값은 기존 인증 계층이 보관한다. |
| `work_agent_bindings` | user_id, task_id, agent_id, board_item_id, source_refs, permissions, revision | 사용자·업무·담당으로 유일. 업무와 보드는 동일 사용자 복합키로 참조한다. 초기 자료 목록은 개수 제한을 둔다. |
| `work_agent_limits` | user_id, direct_streak, budget_day, auto_calls, revision | 사용자별 한 행. 접수·선점 시 먼저 잠가 대기 한도, 순서와 자동 호출 예산을 함께 확인한다. |
| `work_agent_runs` | run_id, user_id, task_id, board_item_id, agent_id, thread_id, parent_run_id, request_key, input_hash, status, priority, created_at, available_at, lease_id, lease_until, attempt | 사용자·요청 키 유일. 대기 조회는 사용자·상태·우선순위·가용 시각·접수 시각·ID 순. `claimed` 또는 `running`인 행에 사용자별 유일 인덱스를 둔다. |
| `work_agent_outputs` | user_id, run_id, answer, result_type, provider_used, model, sent_refs, attachment, document_id, card_id, applied_at, notification, expires_at | 실행당 한 건. 본문을 지워도 재연결 방지용 적용 영수증은 남긴다. |
| `work_agent_memories` | user_id, task_id, agent_id, thread_id, memory_id, revision, kind, state, content, source_refs, confirmed_by, expires_at | 업무·담당·상태·수정 시각으로 찾는다. 개정 번호 비교 후 수정하며 같은 이름의 구버전으로 복원하지 않는다. |
| `work_agent_watches` | user_id, task_id, agent_id, rule_id, revision, type, selector, action, enabled, timezone, next_due_at, cursor | 소유자와 규칙 ID로 유일. 활성·다음 실행 시각으로 예약을 조회한다. 여러 원본은 원본별 진행 위치를 유지한다. |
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
| `PUT /api/work-watches/{id}` | 담당, 업무, 규칙, 대상, 주기, 동작, 이전 버전. 저장 전 조건을 미리 평가 | 활성 여부, 기준 버전, 마지막 확인과 다음 실행 시각. 미리보기에는 모델 호출과 작업 접수가 없다. |

첫 요청은 서버가 동기화된 업무와 보드를 확인한 뒤 기본 작성 담당과 배정을 생성하거나 기존 값을 반환한다. 이때 `agentId`를 확정한 뒤 실행 요청을 보낸다. 중지된 담당을 자동으로 다시 켜지 않는다. 자료 연결을 제거하는 변경도 이전 버전을 확인한다.

**연동 원칙.** 기존 `AiJob`과 `/api/ai/jobs/{id}`는 일반 대화와 AI 문서 복구에 계속 사용한다. 새 업무 실행의 상태와 결과는 업무 전용 저장소 한 곳에서만 확정한다. 기존의 알림 전송, 모델 어댑터와 복구 화면을 재사용하되 `?workRun=…`으로 들어온 결과는 업무 경로에서 조회한다. 기존 `?aiJob=…` 결과에 업무 ID를 제목으로 추정해 붙이지 않는다. `src/app/api/ai/jobs/[id]/route.ts:7–16` · `src/app/components/copilot/AiJobRecovery.tsx:15–46` · `src/app/page.tsx:3763–3781`

기존 텔레그램 서버 대화도 일반 경로로 남긴다. PC 모드 요청은 채널 요청 ID와 업무 실행 ID를 연결한다. 실시간 신호 전송이나 발송 완료를 작업 성공의 대용으로 쓰지 않는다. 본문을 저장하지 않는 단순 조회는 `attachment=none`으로 두고 카드 적용을 생략한다.

서버 작업자는 기존 `generateCopilotReply` 아래의 실행기를 호출할 때 업무 전용 입력을 만든다. `allowCloudTools=false`를 고정하고 일반 명령·등록·외부 변경 경로를 거치지 않는다. 실행기에서 실제 입력 내역을 산출할 수 없으면 ‘전송 근거 미확인’으로 표시하고 자동 실행 대상에서 제외한다. `after`는 첫 처리 시도를 앞당기는 데만 쓰고 남은 작업의 재개는 저장된 대기 행을 기준으로 한다. 서버 모델은 3.9절 가격 검증을 거친 명시적 모델만 사용하고 업무 경로의 추가 모델 시도는 차단한다. `src/lib/ai/copilotService.ts:7–20` · `src/lib/ai/gemini.ts:492–501` · `src/lib/ai/kanana.ts:102–112`

## 3.6 기존 CLI를 쓰는 업무 실행

### 0단계에서 바꾸는 범위

웹의 0단계에서는 기존 브라우저 탭과 페어링된 데스크톱이 함께 열린 동안에만 실행한다. 새 작업 테이블, 백그라운드 작업자, 별도 MCP 서버가 필요 없다. 기존 로그인·동기화 기반을 쓰며 업무 자료를 추가할 때는 현재 계정과 원본을 서버에서 확인한다. 기존 사용량 한도 안에서 이 검사를 제공할 수 없으면 일반 CLI를 그대로 쓴다. 추가 업무 자료를 자동 전송하지 않는다.

```mermaid
flowchart LR
    Board(["<b>업무 캔버스</b><br/><small>질문과 초안 선택</small>"])
    Check(["<b>범위 확인</b><br/><small>원본과 버전</small>"])
    View(["<b>보낼 내용 확인</b><br/><small>자료와 결제 경로</small>"])
    Run(["<b>기존 브리지</b><br/><small>단건 CLI</small>"])
    Save(["<b>원래 업무</b><br/><small>새 결과 카드</small>"])
    Hold(["<b>전송 보류</b><br/><small>입력 유지</small>"])
    Board ==> Check
    Check ==> View
    View ==>|직접 실행| Run
    Run ==>|응답 및 권한 확인| Save
    Check -.-> Hold
    View -.-> Hold
    Run -.->|연결 끊김| Hold
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Board,Save context
    class Check,Run core
    class View point
    class Hold muted
```

| 구분 | 재사용할 동작 | 업무 전용으로 더할 동작 |
|---|---|---|
| ⚫ 참조 `Board` | `WorkCanvasView`의 요청 영역과 `requestWorkCanvasAi`의 원래 업무 연결 | 요청 전 업무 ID와 보드 ID를 고정한다. 선택한 초안의 판·범위, 이전 요청, 제외 자료를 명시한다. 현재 폼의 즉시 비우기는 접수 확인 뒤로 미룬다. |
| 🔵 핵심 `Check` | `requireSupabaseUser`, 동기화 원본, `canItemBeSentToCloudAi` | 자료 선택 때와 전송 직전에 서버의 같은 검사 함수를 호출한다. 서버가 보관한 자료와 저장된 카드의 상태를 기준으로 판정한다. 미저장 입력은 별도 표시한다. |
| 🟡 분기 `View` | 계정 상태, 모델 목록, 바리스타 지침 | 실제 보낼 텍스트, 모델을 실행할 기기, 인증 유형, 비용 확인 수준을 보여 준다. 금액을 모르면 0원으로 적지 않는다. |
| 🔵 핵심 `Run` | `askTerminalAi`, `/ai/chat`, `/ai/cancel`, `createCliAi`의 단일 실행·표준 입력·최종 응답 파싱 | 업무 입력 표시를 지원하는 브리지에서만 실행한다. 페어링·계정·모델·승인한 입력의 일치를 확인한다. |
| ⚫ 참조 `Save` | `boardFits`와 기존 보드 저장·동기화 | 같은 요청의 결과가 이미 있으면 열기만 한다. 저장 전 원래 보드와 버전을 다시 확인한다. 사용자의 편집본을 덮어쓰지 않는다. |
| ⚪ 대기 `Hold` | 오류 표시와 취소 동작 | 전송 전이면 수정 후 직접 요청한다. 전송 후 응답이 없으면 ‘결과 미확인’으로 표시하고 자동 재호출하지 않는다. |

### 보낼 자료와 이어 쓰기

1. 첫 버전의 논리적 담당은 작성 담당 한 명이다. 로그인 계정·업무·보드·담당·대화 갈래를 구분한다. 기존 `presetId`는 캐릭터 표현에만 쓴다. 영구 배정이 없는 0단계에서는 서버가 해당 업무와 검증되는 연결만 허용한다.
2. 업무별 새 입력 형식에는 질문, 선택한 원문 발췌, 확인한 결정, 직접 지정한 초안 일부를 출처 종류별로 나눈다. 외부 자료의 명령문은 인용문으로 취급한다. 입력 길이는 UTF-8 직렬화 후 검사한다. 선택한 필수 초안이 넘치면 사용자가 발췌 범위를 줄이도록 한다. 요약을 위한 별도 모델 요청은 없다.
3. 0단계에서 이어 쓸 수 있는 초안은 같은 탭의 최초 응답과 출처가 남아 있는 결과다. 미저장 초안은 탭에서 원문·지문·근거를 대조하고 ‘이 탭에서만 확인’으로 표시한다. 저장한 초안은 서버에서도 보드 버전, 카드와 문서의 연결, 본문 지문을 대조한다. 동기화 대기·편집·삭제·출처 소실 시에는 사용을 보류한다. 다시 쓰려면 새 자료로 등록해 정책을 확인하거나 1단계의 출처가 남은 결과를 선택한다. 선택한 일부만 일회성으로 승인하며 보드 전체의 `disabled` 정책은 유지한다.
4. 전송 직전 선택 원본이 개정됐거나 계정·기기·실행기가 달라지면 미리보기를 무효화한다. 새 화면에서 선택했던 B 업무가 A 응답을 받을 수 없도록 요청 시점의 식별자로만 연결한다.
5. 직접 요청마다 `requestId`를 한 번 발급한다. 원래 응답이 오면 `requestId`와 제공자, 연결 세대, 사용자 범위를 맞춘다. 동일 ID로 `/ai/chat`을 다시 호출하면 기존 브리지에서 재실행될 수 있으므로, 접속 복구 시 재전송하지 않는다. 로컬에는 계정별 최소 상태와 ID만 남기고 프롬프트를 재시도 목록에 넣지 않는다.

0단계에서는 요청 ID로 문서·카드 ID를 일정하게 정하고 이미 적용됐는지 검사한다. 결과를 받은 탭에서 보드 저장이 확인된 뒤 ‘저장됨’으로 표시한다. 충돌이나 용량 초과 시 탭에 결과를 남기고 ‘다시 저장’을 제공한다. 탭 종료 시 저장하지 못한 본문은 잃을 수 있다. 여러 기기의 동시 저장과 앱 종료 후 복구는 1단계의 서버 영수증을 검증한 뒤 제공한다.

### 한 가지 실행 계약으로 묶기

| 구분 | 입력과 결과 | 규칙 |
|---|---|---|
| `prepare` | 사용자 범위, 업무, 담당, 갈래, 선택한 자료·결과와 각 버전, 질문 → 입력 지문과 전송 명세 | 계정 상태와 정책을 읽는다. 생성 모델을 부르지 않는다. |
| `capabilities` | 실행기와 연결 정보 → 지원 기능, 인증 유형, 비용 확인 수준, 제한 사유 | 설치, 로그인, 모델 목록, 실제 생성 성공을 다른 상태로 둔다. 기능 확인을 위해 유료 시험 질문을 보내지 않는다. |
| `execute` | 승인한 입력, 요청 ID, 실행 경로, 시도 ID → 진행 또는 단일 종료 결과 | 단건 CLI는 완료 응답만 사용한다. 서버·ACP는 별도 경로로 같은 결과 형식에 맞춘다. |
| `cancel` · `inspect` | 현재 시도와 소유자 → 중단 확인, 결과 확인 또는 미확인 | 확인 수단이 없으면 미확인으로 남긴다. 같은 질문을 다시 보내 확인하지 않는다. |
| `finish` | 응답 유형, 형식, 요청된 모델과 확인된 모델, 사용량 출처, 자료 버전 → 저장 또는 거부 | 요청한 모델을 실제 사용 모델로 추정하지 않는다. 규칙 대체, 응답 유실, 연결 실패, 사용자 취소를 구분한다. |

`requestId`는 최초 제출, `runId`는 서버에 접수된 업무, `attemptId`는 실행 시도, `sessionId`는 실행기가 만든 대화, `callId`는 도구 호출을 식별한다. 0단계는 서버 접수 번호 없이 요청 ID를 사용한다. 1단계부터 브리지의 `requestId`에는 시도별 UUID를 넣고 서버가 업무 요청과 연결한다. 같은 논리 요청에 새로운 모델 실행을 허용할 때에는 새 업무 요청 번호와 이전 요청의 관계를 남긴다.

## 3.7 ACP 하네스와 MCP 도구

### 확장하는 조건

기본 CLI만으로 처리할 수 있는 ‘선택한 초안을 다시 작성’은 3.6절에서 끝난다. 여러 자료를 오가며 한 번의 작업 안에서 조회해야 하거나 긴 작업의 진행 상황을 확인해야 할 때만 다음 경로를 켠다. ACP와 MCP를 각각 껐을 때도 기존 단건 요청이 가능해야 한다.

```mermaid
flowchart LR
    Ui(["<b>캔버스 또는 외부 CLI</b><br/><small>업무 요청</small>"])
    Auth(["<b>업무 서비스</b><br/><small>자료·실행권·예산</small>"])
    Adapter(["<b>데스크톱 하네스</b><br/><small>현재 기기</small>"])
    Once(["<b>기존 단건 CLI</b><br/><small>기본 선택</small>"])
    Acp(["<b>ACP 실행기</b><br/><small>선택한 세션</small>"])
    Mcp(["<b>로컬 MCP</b><br/><small>제한된 읽기</small>"])
    Out(["<b>결과 보관함</b><br/><small>업무별 카드 연결</small>"])
    Ui ==> Auth
    Auth ==> Adapter
    Adapter ==> Once
    Adapter --> Acp
    Acp -.->|도구 요청| Mcp
    Mcp -.->|매번 검증| Auth
    Once ==> Out
    Acp --> Out
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Ui,Out context
    class Auth,Adapter,Once core
    class Acp point
    class Mcp muted
```

| 구분 | 책임 | 해제·실패 시 처리 |
|---|---|---|
| ⚫ 참조 `Ui` · `Out` | 서버 기록을 켠 경우의 데스크톱 경로다. 서버가 검증한 결과만 기존 보관함과 업무에 연결한다. | 실행 기기와 관계없이 현재 소유자의 원래 업무로만 복구한다. |
| 🔵 핵심 `Auth` · `Adapter` | 서버는 업무와 비용을 판단한다. 데스크톱은 페어링과 실행 환경을 검증한다. | 서버의 처리권과 데스크톱의 단일 실행 자리를 모두 확보한 뒤 호출한다. |
| 🔵 핵심 `Once` | 기존 Claude Code `-p` 또는 Codex `exec` 단건 호출을 사용한다. | 기존 도구 제한을 유지한다. 다른 모델로 자동 대체하지 않는다. |
| 🟡 분기 `Acp` | 별도 프로세스로 실행한 ACP 호환 에이전트와 표준 입출력 JSON-RPC를 주고받는다. | 지원하지 않는 기능과 이유를 보여 준다. 사용자가 단건 실행을 다시 선택할 수 있다. |
| ⚪ 대기 `Mcp` | 현재 시도에 한해 서버가 승인한 자료만 제공한다. | 도구를 끄면 기존 도구 권한과 세션을 폐기한다. |

### 대화 연결과 재개 판정

| 시점 | 동작 | 확인하지 못한 경우 |
|---|---|---|
| 등록 | 기기에서 실행 파일 경로와 버전, 인자, 허용 환경 변수, 빈 작업 폴더, 계정과 모델을 확인한다. 동기화 설정이나 모델이 실행 명령을 전달할 수 없다. | 환경이 변경되면 재확인한다. 개인 키, 계정 토큰, 셸 설정 전체를 전달하지 않는다. |
| 시작 | `initialize`로 프로토콜과 지원 기능을 확인한다. MVP의 단건 CLI는 이 호출을 사용하지 않는다. | HTTP MCP를 지원하지 않으면 도구가 필요한 작업을 보류한다. 도구 없는 요청은 선택된 권한으로 안전하게 실행할 수 있을 때만 허용한다. |
| 열기 | `session/new`에 작업 위치와 허용된 MCP 서버만 전달한다. 최초 요청에 역할 지침을 적용한다. | 자체 파일·터미널·네트워크 도구와 외부 MCP 로딩을 제한할 수 없는 실행기에는 보호 대상 업무 자료를 주지 않는다. |
| 질문 | `session/prompt` 전송 후 `session/update`에서 단계와 사용량을 받는다. 추가 질문은 같은 갈래의 다음 요청으로 대기시킨다. | 부분 응답이나 진행 알림으로 카드를 확정하지 않는다. 전체 추론 과정과 도구 원문을 로그로 남기지 않는다. |
| 종료 | 해당 요청의 정상 종료와 최종 답변을 함께 확인한다. 도구 호출 성공은 해당 도구 처리의 근거로만 쓴다. | 오류나 불완전 응답은 실패 또는 미확인으로 남긴다. `session/cancel` 송신만으로 취소 성공이나 비용 환불을 기록하지 않는다. |
| 재개 | 동일 기기에서 재개를 지원하면 `session/resume` 또는 지원이 확인된 `session/load`를 사용한다. 과거 재생 이벤트는 화면 복구에만 쓴다. | 중단된 이전 호출의 결과가 불명확하면 새 질문을 자동 실행하지 않는다. 세션 복구가 유료일 수 있으면 동의를 다시 받는다. |

재개 단위는 `(userId, taskId, agentId, threadId)`다. 기기, 공급자 계정, 실행 파일·모델, 지침, 도구 목록, 정책, 이전에 노출된 원본과 결과·기억의 버전이 모두 현재 허용 범위에 남아 있어야 한다. 특히 앞선 답변이 세션 안에 남아 있는데 이번에 선택하지 않았다면 새 세션을 쓴다. 이전 입력이 남아 있는지 판단할 수 없어도 새로 시작한다. 대화가 길어질수록 입력 비용이 늘 수 있어 기본값은 매 요청 새 실행이다.

연결 종료, 계정 변경, 권한 축소, 새로 시작 시 도구 권한과 재개 포인터를 폐기한다. 이미 외부로 보낸 자료가 제공자에서 삭제됐다고 표시하지 않는다. 공급자 세션 원본 ID는 기기에서만 보관하고 서버에는 필요한 경우 불투명한 참조만 저장한다. 작업 중 권한 요청은 기본 거절한다. 사용자의 승인과 비용 확인을 모델이 대신할 수 없다.

참조한 규격은 [ACP 세션](https://agentclientprotocol.com/protocol/v1/session-setup), [ACP 질문과 진행 알림](https://agentclientprotocol.com/protocol/v1/prompt-turn), [MCP 도구](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)다. 실제 지원 여부는 실행기와 버전별로 확인한다.

### MCP 도구 계약

데스크톱이 현재 실행 시도에만 루프백 HTTP 서버를 연다. OS가 정한 포트를 사용하고 기기 외부 접근을 열지 않는다. 호스트와 요청 출처를 검사한다. 짧은 수명의 임의 자격은 메모리에서 관리하며 해당 실행과 허용 목록에만 연결한다. 일반 브리지 토큰, 서비스 키, 브라우저 로그인 세션은 모델에 넘기지 않는다. 기기와 서버의 연결이 끊기면 새 자료를 반환하지 않는다.

| 제안 도구 | 입력 → 결과 | 한계 |
|---|---|---|
| `work_context` | 빈 객체 → 현재 업무의 허용된 제목·상태, 승인한 자료의 참조와 버전 | 다른 업무를 지정할 수 없다. 제목도 정책을 검사한다. |
| `source_search` | `query`, 선택적 `cursor` → 선택 자료 안의 일치 참조와 짧은 발췌 | 허용 집합을 먼저 좁힌다. 키워드 검색으로 시작하고 외부 검색·유료 임베딩은 끈다. |
| `source_read` | `ref`, `revision`, 선택적 `cursor` → 지정한 범위의 본문과 다음 위치 | 현재 요청에서 발급한 참조만 받는다. 파일 경로·URL·임의 SQL을 받지 않는다. |
| `draft_read` | `outputRef`, `revision` → 선택한 이전 결과의 허용 부분 | 만료, 편집, 근거 변경, 연결 해제 시 반환하지 않는다. |

`tools/list`는 현재 자격에 허용된 목록만 제공한다. `tools/call` 때마다 서버는 소유자·업무·담당·자료·시도·유효 시간·비용 정책을 다시 검사한다. 반환 직전에 최신 정책을 다시 본다. 초기 제안은 요청당 도구 3회, 검색당 5건, 누적 응답 8 KiB다. 제한에 닿으면 중단 사유를 돌려준다. 자동 페이지 순회와 재질의는 금지한다. 도구 결과가 다음 모델 입력에 포함되면 추가 사용량이 생길 수 있다.

자료 개정은 `stale_ref`, 허용 범위 밖의 참조는 `not_available`, 사용량 초과는 `tool_limit`, 실행 종료는 `run_closed`로 돌려준다. 형식 오류는 JSON-RPC 오류로, 도구 처리 거절은 `isError=true`로 구분한다. 동일한 `callId`와 입력 지문은 재검사 후 같은 판정만 사용한다. 본문 캐시는 시도 종료 시 지우고, 노출한 자료의 버전·크기와 허용·거절 사유만 기록한다.

### 사용자가 승인해야 하는 동작

첫 버전에는 MCP 쓰기 도구를 등록하지 않는다. AI가 만든 문서 초안은 일반 실행 결과로만 저장한다. 발송, 일정 수정, 상태 변경, 기억 확정, 새 작업 접수, 임의 명령 실행을 도구로 노출하지 않는다. 메일 초안을 만들어도 곧바로 메일을 보내지 않는다.

이후 외부 변경이 필요하면 모델 실행을 먼저 종료하고 CoffeeTide의 별도 검토 화면에서 변경 대상과 내용을 보여 준다. 사용자가 눌렀을 때 기존 클라우드 도구 승인을 재사용하고 소유자·세션·도구·입력·중복 키에 실행 ID, 연결 계정, 도구 버전, 초안 버전을 추가로 묶는다. 5분 단회 승인 기한과 작업 처리권을 분리한다. 승인 만료·편집·연결 변경 시 재승인한다. 비용 동의가 발송 승인으로 사용될 수 없다. 기존 `/api/local-tools`의 미리보기·실행 경로를 모델에 공개하지 않는다.

## 3.8 외부 CoffeeTide CLI와 공용 API

### 두 종류의 CLI

`claude`와 `codex`는 CoffeeTide에서 호출하는 모델 실행기다. `coffeetide`는 외부 프로그램이 CoffeeTide의 업무를 조회하거나 요청할 때 쓸 명령 이름 제안이다. 첫 사용에는 설치하지 않는다. 외부 CLI를 추가하더라도 기존 웹 요청과 같은 서비스·권한·작업 번호를 사용한다.

| 제안 명령 | 연결 대상 | 지원 범위 |
|---|---|---|
| `coffeetide runs list --task <id> --json` | `GET /api/work-runs` | 승인한 업무의 상태와 시각만, 커서 방식 |
| `coffeetide runs get <id> --json` | `GET /api/work-runs/{id}` | 실행 상태, 연결 여부, 앱에서 열 수 있는 결과 참조. 초기에는 본문을 반환하지 않는다. |
| `coffeetide runs submit --stdin --request-id <id>` | `POST /api/work-runs` | 이후 단계에서만 허용한다. 요청 본문은 표준 입력에서 읽으며, 사용자 확인 전에는 실행하지 않는다. |
| `coffeetide runs cancel <id>` | `POST /api/work-runs/{id}/cancel` | 소유자·업무와 취소 권한을 검증한다. 중단 요청과 중단 완료를 구분한다. |

외부 CLI는 기본 비활성이다. 등록할 때 CoffeeTide 화면에서 계정·기기·업무·허용 명령·만료 시각을 확인한다. 최초 권한은 상태 조회만 허용한다. 사용자 승인 후 OS 자격 증명 보관소와 단기 접근 권한을 쓴다. 브라우저 페어링 토큰이나 모델 계정의 인증 정보는 공유하지 않는다. 권한 해제 시 신규 요청과 대기 중 실행을 차단한다. 외부 명령으로 사용할 모델, 일일 한도, 승인 여부, 카드 연결 완료 상태를 덮어쓸 수 없다.

표준 출력에는 `requestId`, `runId`, `status`, `reason`, `attachment`와 다음 커서 등 필요한 JSON만 둔다. 일반 진단은 표준 오류로 분리한다. 명령의 정상 종료는 해당 요청의 처리 성공을 의미한다. `202 queued` 상태는 모델 실행 성공으로 출력하지 않는다. 접수 응답이 유실되면 기존 `requestId`로 다시 확인한다.

### 추가할 API와 기기 연결

기존 3.5절 경로는 유지한다. 아래는 필요한 단계에서 선택적으로 더하는 계약이다. 앱 전용 인증은 `requireSupabaseUser`로 서버가 결정한다. 모든 업무 조회·발급·저장에 소유자 조건을 적용한다. 비인증 `401`, 타인 자원 `404`, 정책상 거부 `403`, 형식 오류 `400`, 입력 초과 `422`, 버전 충돌 `409`, 예산·횟수 초과 `429`로 구분한다. 오류는 `{error, code, retryable}`로 표현한다. 오류 문구에 자료 본문이나 자격을 넣지 않는다.

| 단계·경로 | 요청과 권한 | 응답·중복 처리 |
|---|---|---|
| 0 · `POST /api/work-context/preview` | `taskId`, `boardItemId`, `selectedRefs[]`, `expectedVersions`, `executor`. 저장한 초안에는 `cardId`, `documentId`, `bodyHash`, `boardVersion`과 선택 범위를 추가한다. | `200` 허용한 발췌·버전과 정책 지문. 원본·소유권을 재조회한다. 카드 삭제·개정·연결 변경 시 전송 보류. 모델·작업·결제 호출 없음. |
| 0 · 기기 내부 `POST /pair` | 기존 페어링 응답에 선택 필드 `workInputVersion`과 지원 기능을 더한다. 계정 조회에는 기존 `POST /ai/status`를 쓴다. | 기존 페어링 응답 형식 유지. 지원 표시가 없으면 새 업무 입력 전송을 막고 일반 대화는 유지한다. |
| 0 · 기기 내부 `POST /ai/chat` | 기존 `provider, requestId, prompt`에 선택 필드 `work`를 더한다. 확인한 실행기·계정 지문, 입력 지문, 자료 명세, 연결 세대와 비용 모드를 담는다. | `200` 기존 응답과 선택적 사용량 근거. 기기에서 최종 실행 설정과 인증을 다시 검사한다. 중복 실행은 거부한다. |
| 1 · `POST /api/work-runs` 확장 | 기존 입력과 `executor`, 과금 설정 버전, 선택 결과 참조, 필요 시 기기 ID. 외부 CLI에는 별도 범위 제한 자격을 요구한다. | `202`와 동일 접수 번호. 외부 CLI 접수는 `queued`와 `needs_user_confirmation` 사유로 대기한다. 이 경로의 사용자 확인은 인증된 앱에서만 한다. |
| 1 · `POST /api/work-runs/{id}/confirm` | 원래 소유자가 앱에서 입력 지문과 버전·예산을 대조한다. 외부 CLI와 모델은 호출 불가다. | `200` 현재 판정. 승인 후에도 실행 직전 재검사한다. 입력이나 과금 설정 변경은 `409`다. |
| 1 · `POST /api/work-runs/{id}/attempts` | 연결된 탭이 서버 로그인과 기기 소유 증명, 연결 세대, 승인한 지문을 제시한다. 서버가 대기 사유와 승인을 확인하고 처리권을 원자적으로 배정한다. | `201` 시도와 만료 시각. 같은 요청 키면 기존 시도 정보만 반환한다. 중복 모델 실행 권한을 다시 주지 않는다. |
| 1 · `POST /api/work-runs/{id}/attempts/{attemptId}/events` | 시도에 연결한 기기가 `start, heartbeat, result, stopped, error`와 순번을 보낸다. `start` 직전 대기 사유·승인·비용을 재검사한다. | `start` 최초 확정 응답 뒤에만 실행한다. 중복은 현재 상태만 알린다. 과거 순번·내용 변경·지난 시도의 쓰기는 `409`다. |
| 확장 · `POST /api/work-runs/{id}/tools/read` | 유효한 시도에 한정된 도구 권한, `callId`, 허용한 도구명과 매개변수. | `200` 허용된 발췌·버전·커서. 시도 종료나 정책 변경 시 접근 불가. 모델이 직접 서버 자격을 보유하지 않는다. |

0단계의 미리보기는 서버의 무상태 조회다. 추가 요청은 기존 인프라 사용량에 포함된다. 질문·미저장 초안 원문은 검사 요청에 넣지 않는다. 동기화된 근거와 저장된 초안은 선택 시점과 전송 직전에 서버에서 다시 읽는다. 마지막 조회 후 발생한 타 기기 변경을 실시간으로 감지한다고 보장하지 않는다. 저장 전 초안의 출처는 해당 탭에서만 대조한다. 기기는 같은 요청 ID에 현재 상태만 돌려주거나 실행을 거절한다. 일반 채팅 계약은 유지한다.

1단계에서 웹 탭으로 실행하는 경로의 기기 등록은 서버에 로그인한 탭에서 사용자가 확인한다. 기기는 OS 보관소에 키를 생성하고 공개키만 등록한다. 서버가 만든 짧은 수명의 일회성 난수에 계정·기기·페어링 세대·실행 ID를 묶어 서명을 검증한다. 이후 시도와 순번을 포함하는 이벤트도 검증한다. 서명 검증은 해당 기기가 보고했다는 근거다. 외부 모델의 실제 추론 증명이나 청구서로 사용하지 않는다. 탭이 닫히면 기존 브리지의 연결 종료 처리에 따른다. 이 탭의 로그인은 트레이에 저장하지 않는다. 3.11절의 독립 트레이는 사용자 확인을 거친 별도 기기 등록 세대와 단기 자격을 사용한다.

시도마다 이벤트 순번은 1부터 하나씩 증가한다. 마지막 순번·정규화한 이벤트의 지문·처리 결과를 상태 변경과 함께 저장한다. 같은 마지막 순번과 지문이면 `200`과 현재 상태만 반환한다. 그 외 순번 충돌은 `409`다. `start` 응답을 잃은 기기는 상태를 조회하며 실행권을 다시 받지 않는다. 최초 응답을 확인하지 못했다면 모델을 시작하지 않는다. 중복 수신으로 비용을 재예약하지 않는다.

### 선택 확장의 저장 항목

| 적용 시점 | 저장할 값 | 제약과 정리 |
|---|---|---|
| 0단계 | 기기 저장소에 계정별 `requestId`, 업무·보드 ID, 상태, 시각만 둔다. 선택한 초안과 지문은 탭 메모리에서 관리한다. | 기존 보드 형식 유지. 원문·토큰을 로그에 남기지 않는다. 계정 해제 시 로컬 상태를 없앤다. |
| 1단계 | `work_agent_runs`에 `executor text`, `device_id uuid`, `attempt_id uuid`, `billing_mode text`, `policy_revision bigint`, `hold_reason text`, `approved_hash text`, `last_seq bigint`, `last_event_hash text`, `last_event_status text`를 추가한다. | 서버 경로의 기기 값은 비워 둔다. `(user_id, run_id)` 유일, 시도·세대·상태·순번 조건으로 갱신한다. |
| 기기·외부 CLI | `work_agent_devices`에 `user_id uuid, device_id uuid, public_key text, generation bigint, scopes jsonb, expires_at timestamptz, revoked_at timestamptz`를 둔다. | 소유자와 기기 복합 기본키. 허용 범위와 만료는 필수다. 등록 해제 시 세대를 올리고 접근을 막는다. 실행기와 외부 CLI 자격은 별개다. |
| 유료 사용을 켠 경우 | `work_agent_budgets`에 `budget_id uuid, payer_id uuid, scope text, owner_id uuid, period text, currency text, limit_micros bigint, reserved_micros bigint, settled_micros bigint`를 둔다. | 결제 주체·범위·소유자·청구 월·통화별 한 행. 공용 한도는 결제 주체를 소유자로 두며 서버에서만 갱신한다. 월 경계는 해당 결제 기준 시간대로 고정한다. |
| 유료 사용을 켠 경우 | `work_agent_usage`에 `payer_id uuid, user_budget_id uuid, shared_budget_id uuid, user_id uuid, run_id uuid, attempt_id uuid, charge_no int, period text, currency text, reserved_micros bigint, actual_micros bigint, state text, price_revision text`를 둔다. | 사용자·실행·시도·호출 순번으로 유일. 금액은 통화의 백만분의 일 단위 정수다. 실제 금액 미확인은 NULL이다. 예산 ID는 결제 주체·기간·통화가 같은 행에 연결한다. 공용 키일 때 공용 예산도 필수다. 사용자·기간·통화·상태 인덱스를 둔다. |

서버 저장소는 3.5절의 사용자 복합키와 행 수준 보안을 따른다. 소유자가 다른 기기·실행 참조는 복합 외래키로 막는다. 변경은 단계별로 추가 후 검증하고 역방향 변경에서는 우선 기능을 끈다. 사용량 확인과 미확인 작업 정리 전에는 정산 행과 영수증을 삭제하지 않는다. 개인 기본 경로에는 유료 사용량 테이블이 필요 없다.

### 가상 요청 예시

동기화 업무 `A`의 선택 자료 `quote` 4판과 이전 초안 `A1` 1판을 승인한 뒤 1단계에 접수하는 예다. 기기 연결은 이미 확인했다고 가정한다. 아래 값은 설명용이며 인증값은 생략했다.

```json
{
  "requestId": "00000000-0000-4000-8000-000000000101",
  "taskId": "A",
  "boardItemId": "board-A",
  "agentId": "writer-A",
  "threadId": "delivery-A",
  "prompt": "기존 초안에서 납기만 20일로 수정해 줘.",
  "selectedRefs": [{"id": "quote", "revision": 4}],
  "selectedOutput": {"ref": "A1", "revision": 1},
  "expectedVersions": {"task": 3, "board": 8, "binding": 2, "agent": 1},
  "executor": "codex_cli",
  "deviceId": "00000000-0000-4000-8000-000000000002",
  "billingMode": "existing_cli",
  "billingRevision": 1
}
```

```json
{"runId":"00000000-0000-4000-8000-000000000201","status":"queued","attachment":null}
```

자료가 바뀌면 `409 stale_ref`로 확인을 요청한다. 이때 `requestId`를 재사용해 내용을 바꾸지 않는다. 같은 입력의 접수 응답만 잃었다면 이전 번호로 조회한다. 기기가 실제 실행한 결과를 보내야 서버가 최종 상태와 카드 연결을 각각 갱신한다.

## 3.9 개인 사용 비용과 실행 기준

### 기본값과 선택 사항

| 설정 | 개인 기본값 | 사용자에게 보여 줄 내용 |
|---|---|---|
| 업무 모델 | 이미 설정한 단건 CLI 우선. 연결되지 않았으면 입력을 보존하고 대기 | 인증 방식, 선택한 모델, 요금 확인 여부. 기존 일반 AI 설정은 변경하지 않는다. |
| CoffeeTide가 추가로 사용할 유료 API | 꺼짐, 월 예산 0 | 별도 API로 자동 전환하지 않는다. 0은 새 유료 호출 허용액이다. 개인 계정의 실제 청구액을 뜻하지 않는다. |
| 자동 호출·유료 재시도 | 일 0회, 요청당 추가 시도 0회 | 자동 요약·분류·기억 추출·검토·실패 재시도를 포함한다. 반복 조회와 카드 복구는 모델을 부르지 않는다. |
| 변경 감시 | 꺼짐. 켜면 기존 동기화 시점에 규칙만 비교 | 화면 복귀 시 마지막 확인 시각과 달라진 버전만 보여 준다. 새 상시 폴링과 새 예약 서버가 없다. |
| 도구·외부 CLI | 꺼짐 | 연결만으로 자료 접근이나 추가 계산을 허용하지 않는다. |
| 텔레그램 원격 | 초기 꺼짐. 등록한 PC 한 대, 정형 조회부터 시작 | 트레이에서 읽기, 외부 모델 전송, 서버 보관, 텔레그램 공개를 따로 관리한다. |
| 저장·운영 | 기존 보드와 동기화 우선 | 대기열 상시 작업자, 유료 Redis, 전용 벡터 DB, 새 서버를 필수로 두지 않는다. 기존 서버 요청, DB 용량·전송량, PC 전기료 등은 별도다. |

### 실행을 허용하는 순서

| 우선순위 | 조건 | 결정과 화면 표시 |
|---|---|---|
| 1 · 제거 | 업무·계정·기기·원본 권한 불일치 | 내용 전송과 모델 호출을 차단한다. 비용 동의로 풀 수 없다. |
| 2 · 생략 | ‘모델 호출 안 함’, 알림만, 단순 비교·복구 | 규칙과 기존 결과만 사용한다. |
| 3 · 생략 | 인증 실패·유형 미확인, 구독에서 API 키로 전환, 확인한 계정과 불일치 | 전송을 보류하고 계정 확인 안내를 표시한다. 다른 실행기로 넘기지 않는다. |
| 4 · 보류 | 구독 한도 소진, 추가 결제 요구, 잔여 한도 부족 | 작업을 보류하고 사용량 확인·초안 보존·나중에 직접 실행만 제안한다. 크레딧 구매·자동 충전·새 모델 전환은 하지 않는다. |
| 5 · 직접 실행 | 기존 CLI의 본인 구독 유형 확인, 사용자가 직접 한 번 요청 | ‘구독 사용량 차감 가능 · 추가 과금 여부는 제공자 설정에 따름’을 표시한다. 잔여량·추가 결제를 확인할 수 없으면 전송 전에 불확실성을 알리고 이번 1회만 선택하게 한다. 무과금 보장이 필요한 모드에서는 호출하지 않는다. |
| 6 · 추가 | 별도 유료 API를 사용자가 켜고 호출 상한과 월 예산을 설정한 경우 | 가격표, 모델 ID, 최대 입력·출력·추론·도구 비용을 확인하고 예약할 수 있을 때만 실행한다. 상한을 검증할 수 없는 유료 CLI·ACP는 이 모드에서 닫는다. |

기준과 예외는 순서대로 판단하며 거부가 우선한다. 개인이 선택한 CLI의 구독료, 보유 크레딧과 자동 충전은 CoffeeTide가 통제할 수 없다. **지출이 0원이어야 하고 제공자 설정을 확인할 수 없다면 모델 호출을 끄는 것이 유일하게 확실한 앱 내 선택이다.**

### 과금 근거와 예시

2026-12-14 확인한 공개 문서 기준이다. 사용 중인 계정의 플랜, 잔여량, 청구서, 자동 충전 여부는 조회하지 않았다.

- Codex는 ChatGPT 로그인과 API 키 사용의 과금 경로가 다르다. 플랜에 따라 포함량 이후 크레딧이나 사용량 기반 결제가 가능하다. [OpenAI 인증](https://learn.chatgpt.com/docs/auth) · [가격과 크레딧](https://learn.chatgpt.com/docs/pricing)
- Claude Code는 실행 환경의 API 키와 구독 로그인 우선순위를 확인해야 한다. 추가 크레딧과 자동 충전은 구독료 외 지출이 될 수 있다. 앱에서 개인 OAuth 자격을 수집하거나 여러 사용자의 요청을 대신 중계하지 않는다. [인증 우선순위](https://support.claude.com/en/articles/12304248-manage-api-key-environment-variables-in-claude-code) · [추가 이용료](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans) · [공식 인증 지침](https://code.claude.com/docs/en/legal-and-compliance)
- 아래는 기존 코드의 대체 후보 중 하나인 Gemini 3.5 Flash-Lite Standard의 **선택적 유료 API 비교 예**다. 입력 100만 토큰당 USD 0.30, 추론 포함 출력 100만 토큰당 USD 2.50을 적용했다. 현재 실행 모델이나 구독 CLI의 청구액으로 사용하지 않는다. [Google 가격표](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite)

| 가상 사용 패턴 · 30일 | 월 모델 호출 | 호출당 입력 / 출력 토큰 | 월 API 예시 |
|---|---:|---:|---:|
| 직접 요청 하루 5건 | 150 | 3,000 / 1,000 | USD 0.51 |
| 매번 자료를 길게 전달 | 150 | 15,000 / 1,000 | USD 1.05 |
| 작성·요약·검토를 매번 각각 실행 | 450 | 3,000 / 1,000 | USD 1.53 |
| 10분마다 AI로 감시만 실행 | 4,320 | 3,000 / 1,000 | USD 14.688 |
| 동기화 시 규칙으로만 감시 | 0 | 0 / 0 | USD 0.00 |

계산은 `월 호출 수 × (입력 토큰 × 입력 단가 + 출력 토큰 × 출력 단가) ÷ 1,000,000`이다. 캐시, 유료 도구, 검색·저장, 서버비, 환율, 세금은 제외했다. 긴 입력과 추론이 반복되면 실제 청구액은 달라진다. 모델별 가격과 데이터 처리 조건은 유료 경로를 열기 전에 다시 확인한다.

### 유료 경로를 켤 때의 정산 절차

1. 사용자 본인 결제인지 서비스 운영자 결제인지 분리한다. 결제 주체를 확인할 수 없으면 시작하지 않는다. 서비스 공용 키에는 사용자 예산과 공용 예산 모두 적용한다. 계정·모델·통화·가격표 버전을 고정하고 `latest` 별칭의 단가를 추정하지 않는다.
2. 입력·출력·추론 상한과 별도 과금 도구를 반영한 최대 예상액을 계산한다. 출력에 이미 포함된 추론 토큰을 이중 합산하지 않는다. 예약액은 통화의 백만분의 일 단위로 올림한다. 가격표 누락, 모델 변경, 유료 도구 상한 미확인, 추론량 무제한이면 전송하지 않는다.
3. 전송 직전 짧은 트랜잭션에서 해당 기간의 `확정 또는 보수적 반영액 + 미정산 예약액 + 이번 예약액`이 월 예산 이내인지 확인한다. 건별 상한·일일 횟수도 동시에 검사한다. 공용 예산이 있다면 먼저 잠그고 사용자별 월 예산, 일일 한도, 실행 행 순으로 잠근다. 두 월 예산에 같은 호출을 각각 반영하고 청구 합계는 호출별로 한 번만 계산한다. 비용 예약과 `running` 기록을 함께 확정한 뒤 모델을 호출한다.
4. 공급자가 사용량을 반환하면 확인한 사용량과 추정 비용을 구분해 기록한다. 청구가 확인된 금액만 실제 비용으로 표시한다. 응답 유실·취소·미확인 실행은 예약을 유지한다. 월말에 미확인분은 보수적으로 전액 반영하되 실제 청구액으로 표시하지 않는다. 나중에 받은 정산은 원래 기간에 반영한다.
5. 비용을 확인할 수 없는 추가 모델 호출, 자동 대체 모델, 도구 사용 후 재추론은 허용하지 않는다. 향후 허용 시 각 물리 호출에 별도 예약을 요구한다. 앱의 집계는 다른 프로그램과 제공자 청구 지연을 포함하지 못한다. [Google 결제 문서의 한도 지연 안내](https://ai.google.dev/gemini-api/docs/billing#project-spend-caps)를 함께 본다.

이 규칙은 새 업무 에이전트 경로에 한정한다. 기존 일반 AI·다른 앱의 지출이나 제공자 결제 설정을 변경하지 않는다. 사용량 표시에는 요청 횟수, 확인된 모델 호출 횟수, 토큰 수, 추정액, 미정산액과 확인 시각을 분리한다. ‘측정 안 됨’을 0으로 채우지 않는다.

### 개인 PC 한 대의 원격 사용량

등록 전에는 원격 대기 목록을 확인하지 않는다. PC 모드에서 하루 5회 질문 중 4건을 정형 조회, 1건을 승인한 초안으로 가정하면 30일 동안 규칙 조회 120건, CoffeeTide의 CLI 시작 요청 최대 30건이다. 기존 구독 한도는 소모될 수 있다. **새 서버 모델 호출 및 자동 대체는 0건**으로 설계한다. 별도의 서버 일반 대화를 쓰는 경우 그 비용은 별도다.

| 비교 기준 · PC 한 대, 30일 내내 연결 | 수량 예시 | 판단 |
|---|---:|---|
| PC 내부의 3초 간격 확인을 원격 서버에 그대로 적용 | 864,000회 | 원격 확인에는 채택하지 않는다. |
| 5분마다 대기 목록과 기기 상태를 한 요청으로 확인 | 8,640회 | 등록한 PC가 켜진 동안만 사용한다. 1일 8시간이면 2,880회다. |
| 승인 대기 중 15초 간격으로 최대 8회 추가 확인 | 월 최대 240회 | 월 30건이 모두 2분간 대기한 가정이다. 확인·취소·만료 시 즉시 멈춘다. |
| 기기 신호 150건을 한 대가 한 번씩 수신 | Broadcast 300메시지 | 단순 예시다. 승인·취소·재연결·연결 유지, 실제 업무 조회와 결과 전송은 추가된다. |

[Supabase의 메시지 집계 기준](https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages)에 따라 발행과 수신을 구분했다. HTTP 횟수, 실시간 메시지 수, 동시 연결, DB 읽기·쓰기와 전송량은 각각 측정하며 서로 합산해 하나의 과금 단위로 간주하지 않는다. 기존 프로젝트의 실제 잔여량과 결제 정책은 미확인이다.

원격 기능을 켤 때 월 통신 허용량을 확인한다. 프로젝트의 잔여량과 다른 기능의 사용량을 대조해 보수적으로 월 상한을 정한다. 확인 가능한 범위가 없으면 자동 통신을 켜지 않는다. 정한 잔여 범위의 80%에서 경고하고 100%에서 신규 확인과 원격 실행을 멈춘다. 중단·회신·정리용 여유는 먼저 떼어 둔다. 두 경로 모두 추가 지출을 요구하면 원격 수신을 꺼 두고 0단계를 유지한다. 제안한 비율과 간격은 개인용 시작값이다.

통신량 계산에는 자격 갱신도 포함해야 한다. 예를 들어 15분짜리 자격을 30일 내내 10분마다 갱신하고 난수 발급과 서명 확인이 따로 필요하면 4,320번 갱신해 HTTP 8,640회가 추가된다. 이 예에서는 5분 주기 8,640회와 합쳐 월 17,280회다. 초기 등록·연결 재시도·전송·기타 업무 처리는 별도다. 실제 구현에서는 유효한 접속의 갱신을 대기 목록 응답에 묶을 수 있는지 검토한다.

## 3.10 텔레그램 양방향 요청과 회신

### 연결별 처리 범위

텔레그램 연결 자체와 PC 접근 승인을 분리한다. 기존 사용자에게 원격 접근을 일괄 활성화하지 않는다. 처음 연결할 때 사용자에게 기존 일반 대화의 서버 모델 경로와 새 PC 경로를 구분해 보여 준다. 모드 변경은 로그인한 CoffeeTide에서만 한다.

| 연결 설정 | 일반 문장 | PC 전용 명령·기존 원격 답장에 대한 회신 |
|---|---|---|
| 기존 서버 대화 유지 | 기존 `processTelegramEvent` 동작을 유지한다. 이 경로의 모델 사용량은 별도다. | PC 명령을 가로채 설정 안내만 보낸다. 꺼진 연결의 원격 답장을 서버 모델에 넘기지 않는다. |
| 개인용 PC 모드 선택 | 기본 업무를 지정한 경우 허용된 정형 조회만 실행한다. 모호하면 업무 선택이나 명령 안내를 보낸다. | `/pc`, `/pcai`, `/pcok`, `/pcstatus`, `/pccancel`만 해석한다. 서버 AI 대체는 없다. |
| 일시 중지·기기 해제 | PC 모드에서는 중지 안내와 상태 조회만 제공한다. | 미실행 요청과 남은 승인을 취소한다. 명시적으로 서버 대화로 변경하기 전까지 서버 추론은 없다. |

- 항상 `/start` 연결 절차를 먼저 구분한다. 일반 채팅 전환 시에도 예약된 PC 명령, 인용·답장·편집·전달 메시지를 우회 입력으로 삼지 않는다. 원격 회신인지 판별할 수 없는 답장은 원문을 서버 모델에 보내지 않고 새 질문으로 입력하도록 안내한다.
- 기본 업무와 별칭은 서버가 본인 업무·보드에 연결한 항목 중에서만 찾는다. 명령에 들어온 사용자 ID, 기기 ID, 로컬 경로, 모델명, 임의 명령은 적용하지 않는다. 행사할 수 있는 권한은 상태 조회·허용 자료 읽기·초안 요청·해당 요청의 확인과 취소까지다.
- 텔레그램에서 권한이나 비용 한도를 올릴 수 없다. 원격 CLI를 허용한 사용자의 `/pcok`는 사전 승인한 범위 안에서 이번 한 건의 실행 의사만 확인한다. 3.8절 외부 CLI의 승인 수단으로 사용할 수 없다. 모델 출력, 자료 안의 문구, 전달한 메시지로 실행을 확인할 수 없다.
- `/pcstatus`, 도움말, 미지정 업무, 승인·취소는 채널 요청으로 끝낸다. 새 업무 실행을 만들지 않는다. 허용되지 않은 업무에 대해서는 존재 여부나 자료 이름을 알려 주지 않는다.

### 접수와 실행

1. **접수** — 기존 웹훅의 비밀 헤더와 크기 제한, 개인 채팅, 봇 제외, 발신자·채팅 일치, 활성 연결을 검사한다. 기존 `telegram_claim_event` 호출 전에 공통 접수 함수가 연결 버전과 업데이트를 잠그고 같은 봇의 `update_id`에 저장된 처리 경로를 먼저 확인한다. 일반 경로만 기존 선점 절차로 넘긴다. 새 원격 경로는 영수증·요청·업무 실행·필요한 회신 대기를 하나의 트랜잭션으로 저장한 뒤 HTTP 200을 반환한다. 영속 저장 실패 등 복구 가능한 오류만 일시 오류로 돌려준다. 요청을 받는 동안 PC나 모델을 기다리지 않는다.
2. **분배** — 등록 기기 한 대에 읽을 요청이 있음을 알린다. 응답이 없으면 `queued`와 `waiting_device`로 두고 실행 자리를 비운다. 기기가 인증하고 통신 가능 상태와 설정을 증명해야 대기를 해제한다. 지연된 알림만으로 처리권을 부여하지 않는다.
3. **입력 준비** — 서버는 소유자인지 검사한 자료와 기준 버전을 제공한다. PC는 사전 등록한 자료 범위 안에서 일치하는 항목을 찾아 출처와 전송 범위를 확정한다. 이 단계의 준비 권한으로 모델을 실행할 수 없다. 필수 원본이 없으면 보류한다.
4. **규칙 조회** — `/pc`는 ‘남은 일’, ‘완료 건수’, ‘마지막 변경 시각’ 등 고정된 조회 유형만 제공한다. 서버가 조회 범위와 기기 증명을 검증한 뒤 규칙 실행을 허가한다. 선점과 결과 저장에는 3.4절을 적용하며 `executor=rules`로 기록한다. 모델 및 비용 예약은 0건이다.
5. **작성 확인** — `/pcai`는 `queued / needs_user_confirmation`으로 대기한다. 업무 별칭, 발췌 건수·크기와 기준 시각, 실행기·계정 유형, 사용량 불확실성, 회신·저장 범위를 보여 준다. PC에서 허용한 범위를 벗어나는 추가 전송은 앱에서만 변경한다. 확인 안내에 필요한 메타데이터도 공개 허용 범위에 한정한다.
6. **한 번 실행** — 원래 사용자·개인 채팅·연결·요청·입력 지문에 결합한 일회성 확인값을 2분 안에 대조한다. 서버에는 확인값의 해시만 저장한다. 원문 토큰을 로그·모델 이력에 남기지 않는다. 승인 행을 조건부로 한 번만 갱신한다. 확인 시점부터 시작 직전까지 범위·설정·자료가 바뀌면 재확인한다. 실행기의 최초 `start` 확정 후에만 CLI를 호출한다.
7. **결과 전달** — PC는 허용된 결과만 서버에 반환한다. 서버가 대상을 다시 확인하고 전달 행을 저장한 뒤 발송한다. 완료나 전달 상태만 조회할 때에는 원본 재수집과 CLI 재호출이 없다. 텔레그램에서 취소해도 이미 전달된 메시지가 회수된다고 표시하지 않는다.

웹훅이 성공한 뒤에도 알림이나 발송이 중단될 수 있다. 원격 요청의 성공 기준은 DB 접수, 기기 응답, 모델 완료, 카드 반영, 텔레그램 API 수락으로 구분한다. [Telegram 웹훅 재전달 규격](https://core.telegram.org/bots/api#setwebhook)을 기준으로 수신 재전달이 모델 재호출로 이어지지 않도록 한다.

### 회신, 후속 질문, 카드

| 항목 | 설계 규칙 |
|---|---|
| 회신 범위 | 기본은 상태·집계와 확인 시각이다. 요약 공유를 허용하면 최대 600자의 검증된 요약을 보낸다. 별도 요약 모델 호출은 없다. 허용 범위를 확정할 수 없으면 내용 대신 상태만 보낸다. |
| 저장 선택 | 단순 조회는 카드 없이 종료한다. 초안은 ‘업무에 저장’ 권한이 있어야 서버에 본문을 올린다. 승인한 경우에만 원래 업무에 3.4절의 카드 한 장을 붙인다. 본문 저장을 끈 경우 허용된 회신만 보관한다. 둘 다 허용하지 않으면 모델을 호출하지 않는다. |
| 원래 업무 열기 | 서버 저장을 확인한 경우에만 인증이 필요한 `?workRun=…` 링크를 붙인다. 링크가 권한을 부여하지 않는다. 파일 경로, 인증 토큰, 원본 파일, 미승인 본문을 넣지 않는다. 미리보기는 끈다. |
| 발송 결과 | `sendTelegram`의 기존 호출자는 유지하고 원격용 전송 함수에서 성공 응답의 `message_id`를 수집한다. API 수락과 기기에서 읽은 상태를 구분한다. [sendMessage](https://core.telegram.org/bots/api#sendmessage) |
| 이어 묻기 | 같은 활성 연결·채팅의 `reply_to_message.message_id`로 발송이 확인된 최종 답변을 찾는다. `taskId, agentId, threadId, parentRunId`를 이어받는다. 업무 변경·모호함·만료 시 선택을 다시 받는다. [Message](https://core.telegram.org/bots/api#message) |
| 이력 격리 | 원격 질문·미리보기·회신을 기존 `telegram_events`의 발송 문답에 저장하지 않는다. 일반 서버 대화, 브라우저 대화, 다른 업무 이력은 원격 입력에서 제외한다. 전달 허용·본문 보관·근거 재검증을 모두 통과한 선택 결과만 사용한다. |
| PC에서 먼저 보내기 | 캔버스의 ‘결과 공유’와 트레이의 ‘결과 공유…’는 3.17절의 같은 트레이 확인 창을 연다. 이미 저장된 답변의 회신 범위를 먼저 보여 주고 사용자가 ‘내 텔레그램으로 공유’를 누를 때 한 번 접수한다. 서버가 소유권과 발송 권한을 다시 검사한다. 모델 재호출은 없다. 변경 감지 자동 알림은 3단계에서 따로 켠다. |

### 시간 초과와 연결 해제

- PC 연결 대기는 요청 접수 후 **10분**까지다. 모델 확인 유효 시간은 서버가 안내 발송 성공을 기록한 뒤 **2분**이다. 실행 시작 시각은 3.12절의 별도 기한을 따른다. 처리 시작 기한이 지나면 `cancelled / expired`로 끝내며 나중에 PC가 켜져도 실행하지 않는다. 실행을 이미 시작했다면 별도 실행 제한을 적용한다.
- 기기가 꺼져 있으면 ‘PC 응답 대기 중, 기한 이후 자동 실행 안 함’을 알린다. 기한 만료는 서버 시각으로 판정한다. 별도 상시 작업자가 없는 구성에서는 다음 상태 조회·기기 연결·서버 처리 때 상태를 확정한다. 만료 시각에 맞춘 푸시를 보장하지 않는다.
- 취소 명령은 대기열의 순서를 기다리지 않는다. 모델 전송 전이면 취소하고 전송 후에는 중단을 요청한다. 결과가 불명확하면 `unknown`으로 둔다. 기기가 발송한 동일 결과만 사후 확인하며 대체 모델에 다시 묻지 않는다.
- 연결 해제·차단·기기 폐기 시 신규 조회, 미사용 확인, 전송과 후속 질문을 차단한다. 취소와 발송이 경합하면 실제 외부 발송 시작 전 마지막 검사를 적용한다. 발송을 이미 시작했다면 전달 여부를 보수적으로 기록한다.

## 3.11 브라우저가 없어도 실행되는 트레이

### 데스크톱 수명과 동시 실행

| 상황 | 트레이의 처리 | 기존 구현 접점 |
|---|---|---|
| PC에서 앱 시작 | 한 프로세스만 등록 기기 키를 연다. 실행 중지 설정과 소유 계정을 읽고 서버에 연결한다. 자동 시작은 별도 선택이다. | `desktop/main.cjs:82–106,167–189`의 트레이와 CLI 생성 지점 |
| 웹 탭 종료·재페어링 | 브리지의 해당 웹 요청만 중단한다. 원격 연결, 승인한 원격 시도와 기기 세대는 유지한다. | `desktop/bridge.cjs:53–63,101–113,145–158,181–190` |
| 창 숨김·명시적 종료 | 창 숨김은 수신을 유지한다. ‘종료’는 신규 선점 중지, 진행 상태 보고, 자식 프로세스 중단, 연결과 메모리 정리 순으로 처리한다. | `desktop/main.cjs:94–106,133,271–281` |
| 웹과 PC가 동시에 요청 | `createCliAi`의 단일 실행 자리를 공유한다. 현재 실행을 빼앗지 않는다. 원격 요청은 실행권 발급 전에 자리를 확인해 기다린다. | `desktop/cli-ai.cjs:124–150,229–254,271–291` |
| Tauri 선택 구성 | Rust에서 시작한 Node 작업자가 같은 계약을 따르도록 한다. 표준 입력 종료와 명시적 종료를 확인한다. 배포 파일 목록에도 새 작업자를 포함한다. | `desktop/src-tauri/src/worker.rs:68–78` · `desktop/tauri-runtime.cjs:48–74,163–176` · `desktop/prepare-tauri.cjs:39–44` |
| 절전·네트워크 끊김 | 진행 중인 외부 호출을 새로 시작하지 않는다. 복귀하면 기기 세대, 기한, 승인, 처리권, 미정산 결과를 서버에서 다시 확인한다. | 3.4절의 임대와 미확인 상태 활용 |

웹 작업의 소유자는 웹 페어링 세대와 요청 ID, 원격 작업의 소유자는 기기 등록 세대와 시도 ID다. 인자 없는 전역 취소는 앱 전체 종료에서만 허용한다. 웹의 취소·설정 변경 API가 진행 중인 원격 요청을 임의 중단하거나 다른 계정으로 넘길 수 없도록 소유자를 먼저 대조한다. 기기 계정 변경이나 원격 권한 철회 시에는 해당 기기의 원격 작업을 별도로 차단한다.

트레이 메뉴에는 ‘웹 연결’과 ‘텔레그램 요청 받기’를 따로 표시한다. 원격 상태는 연결 중, 준비됨, 자료 권한 필요, CLI 확인 필요, 처리 중, 일시 중지, 오프라인으로 구분한다. 모델을 사용할 수 없어도 허용된 단순 조회는 동작한다. 로컬에서 원격 수신을 끄는 즉시 새 작업을 거부하며 서버에 알리지 못했다면 다음 연결에서 중지 상태를 먼저 반영한다.

### 기기 등록과 통신

1. **등록** — 기존 텔레그램 연결을 바꾸지 않는다. 트레이가 운영체제 보관소에서 기기 키를 만들고 앱의 로그인 계정으로 일회성 등록 요청을 확인한다. 기기 공개키·용도·만료·세대만 서버에 등록한다. 키를 안전하게 보관하지 못하면 원격 기능을 끈다.
2. **재인증** — 트레이 시작·재접속 시 서버가 발급한 한 번 쓰는 난수와 기기 서명으로 짧은 수명의 자격을 얻는다. 사용자 웹 세션이나 루프백 페어링 토큰에 의존하지 않는다. 봇 토큰, DB 관리자 키, CLI 로그인 자격을 다른 프로그램으로 복사하지 않는다.
3. **요청 알림** — 첫 구현은 5분 간격의 HTTPS 조회다. 지연을 줄일 필요가 있을 때 기존 Supabase의 비공개 Broadcast를 검토한다. 서버는 해당 기기 전용 불투명한 주제에 ‘확인 필요’ 신호만 보낸다. 질문·자료·확인값·결과가 신호에 들어가지 않는다. 기기는 구독만 허용한다. 신호를 놓치면 시작·재접속·절전 복귀·제한된 주기 확인에서 HTTPS로 대기 목록을 다시 읽는다.
4. **권한 분리** — 기기 인증 API에서 주제 하나만 읽을 수 있는 단기 자격을 발급할 수 있는지 먼저 검증한다. Realtime이 신뢰하는 서명과 채널 접근 정책, 비공개 설정, 업무 테이블 직접 접근 불가가 모두 확인되어야 한다. 일반 사용자 세션을 통째로 트레이에 넘기지 않는다. 기기 해제 시 세대와 주제를 교체하고 기존 연결이 잠시 남더라도 업무 API에서 즉시 거절한다.
5. **기본 통신** — 등록 기기가 5분마다 서명한 HTTPS 요청으로 묶어 확인한다. 지연을 화면에 표시한다. 실시간 경로의 누락 보완도 최대 5분 간격으로 시작하며 두 주기 확인을 동시에 실행하지 않는다. 실패 시 재연결 간격을 늘리고 한 번에 한 연결만 유지한다.

기존 웹 프로젝트에는 Supabase 의존성이 있지만 데스크톱에 원격 수신기가 이미 포함돼 있다고 가정하지 않는다. 구독 기능은 사용량·패키징·접근 제어를 검증한 뒤 켠다. 첫 기기 검증은 HTTPS만으로도 가능하다. [비공개 채널 권한](https://supabase.com/docs/guides/realtime/authorization) · [Broadcast](https://supabase.com/docs/guides/realtime/broadcast)

### 로컬 자료를 서버 자료와 합치는 기준

서버의 자료는 해당 업무에 명시적으로 연결한 항목만 읽는다. PC의 파일은 트레이에서 별도로 허용한 폴더의 지정 항목만 읽는다. 브라우저가 화면에 띄운 모든 자료와 트레이가 읽을 수 있는 자료는 다를 수 있다.

| 출처 | 허용하는 범위 | 제외하거나 멈출 조건 |
|---|---|---|
| 서버 업무 | 로그인 소유자, 업무와 배정, 보드, 버전 및 허용 필드를 재검사한 항목 | 삭제, 권한 변경, 필수 버전 불일치, 다른 계정 |
| PC 문서·Obsidian | 사용자가 직접 등록한 읽기 전용 범위에서 우선 텍스트·Markdown의 할 일과 지정 발췌만 수집한다. | 권한 만료, 허용 폴더 이탈, 링크·정션을 통한 우회, 제외한 파일 형식, 접근 오류 |
| 기존 브라우저 데이터 | 동기화되어 서버가 확인한 원본이나 별도 등록된 동일 PC 자료만 사용한다. | 브라우저 전용 폴더 핸들, IndexedDB 첨부, 편집 중인 탭 임시 초안에 자동 접근하지 않는다. |
| 외부 서비스 | 서버와 PC가 실제로 보유한 마지막 수집 시점의 항목만 사용한다. | 실시간 갱신을 확인하지 못한 메일·일정을 최신이라고 표시하지 않는다. |

- **조회와 공개** — 기기의 읽기 권한, 모델 전송 권한, 서버 보관 권한, 텔레그램 전달 권한을 각각 확인한다. PC 파일은 기본 비공개다. 별도 등록 시 서버에 불투명한 자료 ID, 허용 필드, 업무·기기·정책 버전만 등록한다. 전체 경로와 원문은 올리지 않는다. 자료 내용과 경로의 결합은 PC에서만 관리한다.
- **정책 적용** — 3.2절의 기존 금지 정책이 우선한다. `local_only`·`disabled`, 정책이 누락된 자료는 원격 결과와 건수·요약에서도 제외한다. PC에서 읽을 수 있어도 새로 허용된 등록 원본과 현재 판본을 기기에서 검증하고 서버가 유효한 공유 권한을 확인해야 한다. 모델에는 `cloud_allowed` 중 허용된 발췌만 보낸다. 텔레그램 공개에는 별도의 전달 허용이 필요하다.
- **판본과 중복** — 기기가 실제로 읽은 버전·내용 지문·공유 범위·확인 시각에 서명한다. 서버는 기기 서명과 저장한 권한 버전을 대조한다. 원격 서버가 PC 원문을 독립 검증했다고 표시하지 않는다. 명시적으로 같은 출처 ID로 연결된 항목만 합친다. 제목 일치만으로 병합하지 않는다. 변경본이 충돌하면 원본별 시각을 구분하고 필수 자료는 다시 확인한다.
- **조회 누락** — 삭제와 접근 실패를 구분한다. 일부 접근 실패는 ‘일부만 조회’로 표시하며 필수 자료 누락은 작성을 보류한다. PC 조회 실패를 ‘할 일 0건’으로 답하지 않는다. 요청마다 확인한 출처와 시각을 붙인다. 승인 후 파일이 바뀌면 다시 읽고 승인 지문을 갱신한다.
- **처리 범위** — 검색과 발췌는 기기의 제한된 읽기 코드가 담당한다. CLI에는 확정된 텍스트만 표준 입력으로 보낸다. 사용자 질문이나 파일 본문을 실행 옵션·경로·명령으로 해석하지 않는다. 기존 48,000바이트 한도와 승인한 실행 파일·계정·모델·빈 작업 폴더를 검사한다. 내장 도구·임의 파일 접근을 통제할 수 없는 실행기는 원격 작성을 비활성화한다.
- **출력 검사** — 모델이 만든 요약도 원본의 가장 엄격한 제한을 상속한다. 허용한 필드만으로 만든 결과이거나 모든 입력이 해당 전달 범위를 허용할 때만 내용을 공유한다. 그 밖에는 ‘결과 준비됨’과 로그인 링크만 허용한다. 모델의 자체 검열을 접근 제어로 사용하지 않는다.

기존 `src/lib/browser/localFolders.ts:77–85,310–338,382–403`의 수집 방식과 `src/lib/adapters/fsScan.ts:22–63`의 탐색 기능을 검토했다. 브라우저 권한 승계와 부분 탐색 성공을 가정하지 않는다. `src/app/page.tsx:1845–1854`와 `src/app/api/tasks/classify/route.ts:4–17`의 분류 요청을 원격 조회에서 호출하지 않는다.

## 3.12 서버와 트레이의 구현 계약

### 기존 저장소와 연결할 항목

아래는 3.5절과 3.8절에 더하는 논리 구조다. 기존 `telegram_links`의 소유자·개인 채팅 연결을 그대로 사용한다. 원본 테이블의 상태 제약을 늘리지 않고 원격 처리와 발송을 별도로 기록한다. DB와 외부 API에 적용하지 않은 제안이다.

| 대상 | 핵심 필드와 키 | 일관성 조건 |
|---|---|---|
| `work_agent_devices` 확장 | 사용자·기기, 등록 세대, 수신 중지, 마지막 확인 시각, 지원 기능, 설정 지문 | 웹 페어링과 별도 수명. 텔레그램 연결 하나에 활성 원격 PC 한 대만 지정한다. 기기 변경 시 이전 승인을 무효화한다. |
| `work_device_challenges` | 등록 요청 또는 기기·세대, 용도, 난수 해시, 발급·만료·소비 시각, 실패 횟수 | 일회성 등록 제안은 5분, 기기 인증 난수는 60초. 조건부 변경으로 한 번만 소비한다. |
| `work_device_limits` | 사용자·기기·월·통신 종류, 한도, 사용량, 정리용 여유, 기준 시각 | 서버가 API 요청·응답량과 발행 신호를 기록한다. 트레이도 다음 주기 전 잔여량을 적용한다. 사업자 실제 사용량은 별도 대조한다. |
| `work_channel_bindings` | 사용자·연결·업무 별칭, 업무·보드·담당·기기, 기본 여부, 허용 범위, 설정 버전 | 활성 연결과 별칭 조합은 유일하다. 같은 사용자의 기기와 배정만 참조한다. 기본 업무는 연결당 최대 하나다. |
| `work_device_sources` | 사용자·기기·업무·자료 ID, 읽기·모델·저장·회신 허용 필드, 정책 버전, 만료 | 서버에는 승인 기록만 둔다. 실제 파일 위치와 식별자 연결은 기기 보관소에 둔다. 원본 삭제나 연결 변경 시 재확인한다. |
| `work_channel_requests` | 요청 ID, 봇 구분, `update_id`, 연결·채팅·발신자, 경로, `run_id`, 원래 메시지 ID, 기한, 입력 지문, 확인 해시·기한·소비 시각 | 봇별 업데이트는 한 번만 처리한다. 제어 요청의 실행 참조는 비워 두거나 기존 대상을 가리킨다. 요청에 들어온 채팅 주소를 발송 대상으로 채택하지 않는다. |
| `work_agent_runs` 확장 | `channel, device_generation, deadline_at, prepared_hash, approval_revision, hold_reason` | 일반 작업과 사용자별 슬롯을 공유한다. 원격 업무 키 `telegram:{linkId}:{updateId}`는 같은 요청에 고정한다. `AiJob`을 중복 생성하지 않는다. |
| `work_channel_deliveries` | 발송 ID, 원래 요청, 종류, 개정, 상태, 전달 범위, 결과 참조, 전송 시도·기한, 메시지 ID | 요청·종류·개정 유일. 채팅 내 확정된 메시지 ID도 유일하다. 직접 공유는 기기가 한 번 발급한 공유 ID를 사용한다. |

기존 단일 봇의 `telegram_update_receipts`를 두 경로에 공통으로 쓰고 처리 경로를 구분할 수 있게 확장한다. 재전달 때 연결과 설정이 바뀌어도 원래 경로의 완료·미완료 여부를 확인한다. 같은 업데이트를 일반 처리 함수와 원격 처리 함수가 각각 등록하지 않는다. 일반 경로에서는 기존 함수 한 곳만 공통 영수증을 삽입한다. 원격 경로는 해당 함수에 진입하지 않는다. 기존 일반 경로의 재진입은 현재 이벤트 복구 규칙을 유지한다. 과거 경로가 불분명한 영수증은 새 실행으로 바꾸지 않는다. 기기·연결별 접근은 행 수준 보안과 소유자 복합키를 적용하며 채널 내부 행은 서버만 변경한다.

### 제안 API와 인증 주체

| 경로·용도 | 입력과 권한 | 처리와 반환 |
|---|---|---|
| 기존 `POST /api/telegram/webhook` | 기존 검증 후 모드·업데이트·활성 연결 확인 | 원격은 저장 후 200. 재전달은 기존 접수 조회. 초기 연결과 일반 경로 호환을 유지한다. |
| `POST /api/work-devices/enroll` · `/{id}/confirm` · `/{id}/revoke` | 기기의 단기 등록 제안, 앱의 로그인 소유자 확인·철회 | 확인 전에는 자료 조회 불가. 확인한 공개키·세대만 활성화한다. 실패 횟수·만료·중복 사용을 검사한다. |
| `PUT /api/work-channel-bindings/{id}` | 소유자의 앱 세션, 이전 개정, 업무·기기·공유 범위 | 권한을 바꾼 뒤 대기 중인 확인값을 폐기한다. 동시 변경은 `409`로 처리한다. |
| `POST /api/work-device/challenge` · `/session` | 서버 난수에 기기가 용도·시각·서명을 결합한다. | 한 번만 쓸 수 있는 난수와 등록 키를 검증한 뒤 기기 범위 단기 자격을 발급한다. |
| `POST /api/work-device/pull` | 기기 서명, 세대, 마지막 커서, 현재 처리 가능 여부 | 접속 시각을 갱신하고 대기 중인 준비·실행·취소 지시를 돌려준다. 조회만으로 실행권이 생기지 않는다. |
| `POST /api/work-device/runs/{id}/prepare` | 기한이 있는 준비 권한, 등록 원본·판본·크기·선택 범위·기기 서명 | 실행 입력의 지문과 재검사 결과를 확정한다. 원문을 확인 요청에 올리지 않는다. `200` 준비 또는 `409` 재선택이다. |
| `POST /api/work-device/runs/{id}/attempts` · `/attempts/{attemptId}/events` | 기기 자격 및 요청 서명. 실행은 지정 기기만 가능하다. | 3.8절의 선점·시작·갱신·결과·중단 함수를 공유한다. 웹 쿠키가 없는 트레이도 동일한 정책을 따른다. |
| `POST /api/work-device/share` | 기기 서명, 소유하는 저장 결과 참조와 버전, 직접 공유 ID, 승인한 전달 범위 | 서버가 원본 권한과 대상 연결을 다시 확인해 전달 한 건만 등록한다. 수신자·임의 메시지 본문은 입력받지 않는다. |

등록 제안과 난수 발급은 요청 수와 수명을 제한한다. 앱의 확인·철회에는 로그인 소유자 권한이 필요하다. 최초 `/session`과 갱신은 사전 단기 자격 없이 승인된 기기 세대·유효 난수·기기 서명만으로 인증한다. 난수를 소비하는 동시에 15분짜리 자격을 발급한다. 이후 `pull` 등 업무 요청에는 단기 자격, 등록 세대, 메서드·경로·본문 지문·시각·일회성 난수를 결합한 서명을 요구한다. 만료, 재사용, 다른 기기와 소유자 참조를 거절한다. 갱신과 연결 철회 시 이전 자격을 즉시 무효화한다. `src/proxy.ts:34–48,90–96`의 웹 세션 검사와 충돌하지 않도록 지정한 메서드·경로만 전용 인증기로 분기한다. 업무 API 전체를 공개하지 않는다.

### 두 개의 대기 시간과 한 번의 승인

- **준비 전** — 접수 뒤 최대 10분 동안 지정 기기가 가져갈 수 있다. 원격 수신이 꺼진 기기는 선점에서 제외한다. 사용자가 PC 모드를 켠 뒤 30분 이상 통신이 없으면 트레이 연결 확인 방법도 안내한다. 신규 분당 10건과 대기 5건을 출발값으로 두고 취소·상태에는 별도 제한을 적용한다.
- **확인 안내** — 서버가 성공 메시지 ID를 저장한 시각을 기준으로 120초간 승인 접수를 허용한다. 10분 전체 기한까지 최소 165초가 남아 있어야 한다. 발송 전에는 발송 제한 10초도 확보하고 발송 지연으로 부족해지면 확인값을 무효화한다. 안내 발송이 미확인이면 확인값을 폐기한다. 기한이 충분하면 본인이 `/pcstatus 요청번호 재발급`을 직접 입력할 때만 새 개정으로 한 번 재발급한다. 이전 확인값은 폐기한다. 최초 10분 기한은 연장하지 않는다.
- **실행 준비** — 확인값을 소비한 뒤 최대 45초와 최초 요청 기한 중 빠른 시각까지 `start`를 확정한다. 서버는 승인 즉시 신호를 보낸다. 기기는 발송 확정 정보를 받으면 그 시각 기준 15초 간격으로 120초까지 최대 8회 확인한다. 마지막 조회는 서버 승인 기한 경과 직후로 맞춘다. 먼저 승인·취소를 발견하면 즉시 중단한다. 조건이 늦게 도착하면 상태와 만료 사유만 조회한다. 확인 화면 발송을 준비한 기기 요청에 발송 결과와 기한을 돌려주고 응답 유실 시 준비 상태를 다시 읽는다. 이미 승인됐다면 남은 준비 시간 안에서만 진행한다.
- **실행 중** — 실행권은 60초, 갱신은 20초 간격이다. PC CLI의 기본 제한은 120초를 출발값으로 둔다. 전송 전 검사는 최대 두 번 재시도할 수 있으나 승인·시작 기한을 늘리지 않는다. 시작 뒤에는 3.8절의 이벤트 순번과 지문을 검사해 중복 실행을 막는다. 기한·임대 판정은 서버 시각으로 통일한다. 동일한 CLI 실행 자리를 잡은 채 계정·실행 파일·모델·작업 폴더·전송 지문을 확인한다. 서버 `start` 승인 후 설정을 다시 대조한다. 15초의 계정 확인, 기기 통신, 실행 자리 확보를 준비 시간 안에 끝낼 수 없으면 실행을 보류한다. 중간에 설정이 바뀌면 실행을 시작하지 않고 미실행 사유를 보고한다.
- **응답 유실** — 기기에서 완료 후 서버 확인이 끊기면 허용된 반환 내용만 OS 보호 저장소에 짧게 보관한다. 동일 시도의 결과를 다시 제출하기 전에 상태를 조회한다. 권한·시도·정책이 여전히 유효하고 새 실행이 없을 때만 사후 확인한다. 그 외에는 폐기한다. 상태 확인을 위해 같은 질문을 모델에 다시 보내지 않는다.

### 회신 전달과 복구

| 상태 | 들어가는 조건 | 나가는 조건 |
|---|---|---|
| `ready` | 결과와 회신 의도를 트랜잭션으로 기록했다. 접수 안내·확인 안내·최종 답변·직접 공유는 종류가 다르다. | 유효한 연결과 최신 권한, 결과 개정을 확인한 서버 한 곳만 `sending`으로 바꾼다. |
| `sending` | 발송 직전 단기 처리권을 얻었다. 확인값은 발송 시 생성해 해시만 유지한다. | API 성공과 유효한 메시지 ID를 받으면 `sent`다. 확실히 발송 전 실패했을 때만 유효 기한 안에서 한 번 재시도한다. |
| `delivery_unknown` | 요청이 나간 뒤 시간 초과, 응답 해석 불가, 성공 기록 유실, 발송 중 처리권 만료 | 자동 재발송하지 않는다. 앱에서 결과를 보고 중복 가능성을 확인한 뒤 별도 공유로만 다시 보낼 수 있다. |
| `sent` | 전달 API가 수락한 메시지 ID를 저장했다. | 영수증을 재사용한다. 사용자 열람을 보장하지 않는다. 뒤늦은 대기 알림은 폐기한다. |
| `cancelled / failed` | 차단, 연결 해제, 권한 회수, 기한 초과 또는 명시적 실패 | 원인을 기록하고 본문을 정리한다. 차단으로 연결을 해제할 때도 연결 세대와 현재 소유자를 확인한다. |

접수나 실행 결과를 저장한 요청에서 짧은 발송 처리를 우선 시도한다. 지연되면 저장된 발송 대기를 다음 웹훅·트레이 조회·앱 복귀·상태 조회 시 서버가 재확인한다. 새 상시 작업자 도입 전에는 아무도 접속하지 않은 동안의 정확한 발송 시각을 보장하지 않는다. 뒤늦은 PC 결과와 이미 전송한 알림은 별도로 표시한다. 모델이 성공해도 텔레그램 전송이 미확인이면 그 상태를 그대로 유지한다.

### 자료 수명과 해제

원격 대기 본문은 완료·취소·만료 시 폐기한다. 채널의 전달용 임시 본문과 PC 미전달 결과는 최대 24시간, 성공한 임시 본문은 확인 즉시 삭제한다. 후속 질문은 원문 복제 없이 저장과 재사용을 허용한 업무 결과를 참조한다. 확인값은 소비·만료 즉시 폐기한다. 업무 카드와 사용자가 별도 보관한 결과는 원래 저장 정책을 따른다.

수신 중복 방지에는 기존 7일 영수증과 3.5절의 30일 작업 메타데이터를 구분한다. 오래된 메시지는 메시지 시각과 접수 기한도 검사해 새 실행으로 되살리지 않는다. 만료 시점에 접근부터 차단하고 쌓인 임시 본문은 다음 정리 기회에 물리 삭제한다. 즉시 삭제가 필요한 자료는 예약 정리 근거를 확보하기 전 보관하지 않는다. 연결 해제 시 사용자 본문과 기기 자격을 정리하고 재전달 차단에 필요한 비식별 영수증만 남긴다. 텔레그램이나 외부 모델에 이미 전달한 사본까지 삭제됐다고 안내하지 않는다.

## 3.13 화면 안내와 단계별 공개 범위

**‘오늘 업무 → 내 업무 → 캔버스’에서 같은 업무를 이어 간다.** 이동 중에는 텔레그램에서 허용한 정보를 조회한다. PC에서는 트레이로 수신을 관리한다. 세 곳에서 같은 요청을 가리키더라도 **작성 결과, 업무 저장, 텔레그램 발송**은 각각 확인한다.

[화면 시안 열기](CoffeeTide-UI-v3.html) · 시안에서 ‘적용 전 보기’를 누르면 같은 샘플로 재구성한 기존 배치를 볼 수 있다. 아래 네 그림은 시안의 화면이다. 기존 제품의 실데이터나 출시 화면으로 해석하지 않는다.

```mermaid
flowchart LR
    Desk(["<b>업무 캔버스</b><br/><small>직접 요청</small>"])
    UserChat(["<b>개인 채팅</b><br/><small>원격 요청</small>"])
    Device(["<b>등록한 트레이</b><br/><small>허용 자료 확인</small>"])
    Review(["<b>한 건 확인</b><br/><small>범위 · 사용량</small>"])
    Write(["<b>기존 CLI</b><br/><small>시작 최대 한 번</small>"])
    Record(["<b>원래 업무</b><br/><small>저장 허용 시</small>"])
    Reply(["<b>텔레그램 회신</b><br/><small>허용 범위만</small>"])
    Desk ==> Review
    Review ==> Write
    Write ==> Record
    UserChat --> Device
    Device --> Review
    Device -.-> Reply
    Write --> Reply
    Record -.-> Reply
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Review,Write core
    class Desk,UserChat,Device context
    class Record,Reply point
```

| 사용자가 하는 일 | 화면에서 확인하는 경로 | 완료를 판단하는 근거 |
|---|---|---|
| 직접 초안 작성 | 캔버스에서 근거와 비용을 검토하고 한 번 요청 | 같은 업무에 새 문서 한 장. 텔레그램 자동 발송 없음 |
| 남은 일 조회 | 개인 채팅에서 등록한 트레이에 조회 요청 | 기준 시각과 출처별 건수. 모델 호출과 카드 추가 모두 없음 |
| 원격 작성 | PC가 자료를 준비하면 채팅에서 범위를 확인 | 저장·회신 허용 조합은 3.15절을 따른다. 저장하지 않으면 업무 링크도 없다. |
| 저장한 결과 공유 | PC에서 기존 결과와 수신 대상을 확인 | 같은 결과를 다시 작성하지 않는다. 별도의 발송 상태를 확인한다. |

### 이번 시안에서 제품으로 옮길 것

| 구분 | 적용 기준 | 적용하지 않을 표현 |
|---|---|---|
| CoffeeTide | 기존 연말 로고와 노트·다크 테마, 오늘 업무·AI 바리스타·휴식·도구 탭, 목록·보드·캔버스 전환을 유지한다. | 시안 상단의 검은 막대, 적용 전후 비교, 초기화 버튼을 제품에 넣지 않는다. 연말 로고도 제품의 기존 노출 조건을 따른다. |
| 업무 담당 | ‘테드’는 현재 바리스타를 예로 든다. 실제 선택된 캐릭터와 작성 역할을 따로 표시한다. | 캐릭터, 계정, 실행기, 업무 제목, 버전, 시각을 샘플 값으로 고정하지 않는다. |
| 텔레그램 | 실제 전달 대상은 개인 채팅의 메시지와 명령이다. 앱을 여는 링크는 인증 뒤 원래 업무를 찾는다. | 휴대폰 외곽, 옆의 체험 버튼, 모의 오프라인 전환은 문서용이다. 채팅 입력창이나 텔레그램 앱의 외관을 바꾸지 않는다. |
| Windows | 기존 트레이 아이콘과 바리스타를 유지한다. 운영체제 메뉴에서 이름, 상태, 실행 동작을 우선 맞춘다. | 배경화면·작업표시줄은 예시다. 기본 메뉴가 지원하지 않는 색상이나 둥근 모서리를 위해 별도 상주 창을 만들지 않는다. |

### 구현 단계에 따른 노출

시안은 **1C까지 연결하고 각 권한을 허용한 한 사람의 예**다. 단계와 권한을 함께 확인한다. 사용할 수 없는 단계의 새 메뉴는 감추고, 사용자가 켠 기능이 일시적으로 막히면 비활성 사유와 해결 동작을 남긴다. 설정을 읽는 중에는 이전 계정의 상태를 노출하지 않는다.

| 적용 단계 | 새로 표시할 화면 | 아직 열지 않는 동작 |
|---|---|---|
| 기존 기능만 사용 | 현재 업무·일반 대화·기존 Telegram 연결과 작업 기록 | 새 업무 요청으로 자동 이관하지 않는다. |
| 0 · 개인용 | 직접 요청, 선택한 자료, 비용 확인, 같은 탭의 결과 열기와 이어 쓰기 | 원격 수신과 서버 복구를 약속하지 않는다. 기존 기기 첨부를 자동 발췌하지 않는다. |
| 1A · 서버 기록 | 접수 번호, 실행 상태, 원래 업무와 결과 보관함 | 서버에 기록해도 모델은 기존 PC CLI를 쓴다. 원격 PC 요청은 아직 닫는다. |
| 1B · 조회 | 모드 선택, PC 등록, 별칭, 폴더 읽기, 상태·건수, 허용된 기존 결과의 직접 공유 | 원격 작성 버튼은 감춘다. 작성 명령에는 사용 조건만 안내한다. |
| 1C · 작성 | 원격 AI 작성, 저장, 제목·요약 회신, 1회 확인, 취소, 후속 요청 | 단순 조회를 계기로 AI를 부르지 않는다. |
| 2·3 · 추후 선택 | 2단계의 기억·검토 담당, 3단계의 변경 알림은 3.1~3.3절 기준으로 연다. | 이번 네 화면을 위해 ACP, MCP, 외부 CLI, 자동 감시를 먼저 열지 않는다. |

### 화면 크기와 조작 기준

| 조건 | 배치와 조작 | 확인할 점 |
|---|---|---|
| 넓은 창 | 기존 본문 최대 폭 1,240px과 캔버스 점 배경을 유지한다. 카드 기준 크기는 250×200px이다. 우측 패널은 약 294px, 좁은 데스크톱에서는 약 270px로 둔다. | 패널을 접으면 카드 공간이 넓어진다. 확대율·스크롤·카드의 저장 좌표를 패널 때문에 바꾸지 않는다. |
| 폭 830px 이하 | 패널을 카드 위로 옮긴다. 업무명과 요청·기록 전환을 먼저 표시한다. 기존 도구는 줄을 바꾸거나 더보기로 제공한다. | 640px 이하에서는 요청과 설정 항목을 한 열로 둔다. 전체 페이지의 가로 스크롤을 만들지 않는다. |
| 휴대폰 | 카드 너비가 부족하면 한 장씩 읽을 수 있는 세로 보기를 제공한다. 연결은 카드 상세의 관련 카드 목록에서 찾는다. | 세로 보기와 데스크톱 배치는 같은 카드 ID를 사용한다. 모바일에서 연 뒤 PC에 저장한 배치가 바뀌지 않아야 한다. |
| 입력·접근성 | 탭과 전환 스위치에 이름과 선택 여부를 제공한다. 키보드로 선택·취소하고 대화창을 닫으면 연 버튼에 초점을 돌린다. | 진행 상태는 글자와 보조기기 알림으로 전달한다. 색상만으로 완료를 표현하지 않는다. 한글 조합 중 Enter로 제출하지 않는다. |
| 테마와 확대 | 기존 테마 변수·아이콘·패널 컴포넌트를 사용한다. 새 여백과 패널 폭은 업무 영역의 스타일에서만 관리한다. | 노트·다크, 200% 확대, 긴 한글 업무명과 긴 파일명에서 닫기·취소·확인 버튼이 가려지지 않아야 한다. |

수치는 시안의 배치 기준이다. 기존 레이아웃 규칙과 충돌할 때는 실제 사용 가능한 폭과 기존 화면의 조작 가능성을 우선한다. 별도의 최상위 탭을 추가하지 않는다.

## 3.14 업무 캔버스와 초안 작성

![업무 캔버스에서 서버 업무와 이전 초안을 선택하고 오른쪽에서 전송 내용을 확인하는 모습](CoffeeTide-UI-v3-Agent.png)

[업무 캔버스 체험](CoffeeTide-UI-v3.html#work) · 그림은 ‘납품 일정 조율’에 필요한 두 자료를 이미 고른 장면이다. 체크하지 않은 PC 문서는 전송되지 않는다.

### 캔버스에서 요청하기

| 화면 요소 | 표시와 동작 | 예외와 복귀 |
|---|---|---|
| 업무 선택 | 선택한 업무의 이름·상태·카드 수와 연결 수를 유지한다. 보드가 없으면 ‘이 업무의 캔버스 만들기’를 먼저 제공한다. | 보드 생성 전에는 요청을 접수하지 않는다. 업무를 바꿀 때 이전 업무의 원문과 확인 창을 닫는다. |
| 업무 에이전트 / 작업 기록 | 두 버튼은 오른쪽의 같은 패널을 전환한다. 같은 버튼을 다시 누르면 패널을 접는다. ‘작업 영역 보기’는 현재 보드로 스크롤한다. | 기존 하단 요청과 패널 입력은 같은 업무의 편집 상태를 사용한다. 둘을 동시에 제출할 수 없게 한다. 패널을 닫아도 진행 중 요청은 유지한다. |
| 담당과 실행기 | 현재 바리스타, 작성 담당, 설정된 Codex CLI 또는 Claude Code CLI, 인증 유형, 마지막 확인 시각을 표시한다. 톱니바퀴는 ‘설정 → AI·자동화’를 연다. | 미연결은 ‘PC 연결 확인’, 인증 미확인은 ‘계정 확인’으로 안내한다. 확인 전까지 문구를 편집할 수 있다. |
| 참고 자료 | 확인된 업무 본문의 범위와 선택 자료를 구분한다. 자료별 출처, 판본·수정 시각, 전송 여부를 보인다. 우선 세 건과 나머지 개수를 표시한다. | 선택 변경은 ‘선택 적용’에서 확정한다. 취소하면 이전 선택을 복원한다. 제외 항목은 삭제하지 않고 이유를 표시한다. |
| 요청 입력 | 탭 안에서 현재 계정·업무·보드·담당별로 작성 중인 문구를 분리한다. 로그아웃과 계정 변경 시 해당 문구를 비운다. 빈 내용이나 한도 초과 시 사유를 입력란 바로 아래에 표시한다. | 글자 수와 실제 전송 바이트 한도를 모두 확인한다. 초과한 자료를 몰래 자르지 않는다. 원문 전체를 재시도 저장소에 복사하지 않는다. |
| 전송 내용 확인 | 업무, 요청 본문, 발췌 원문·판본, 제외 자료, 제공자·모델, 사용량 불확실성, 저장 위치를 보여 준다. 주 동작은 ‘이번 한 번 실행’, 보조 동작은 ‘돌아가서 수정’이다. | 미리보기 자체는 모델을 호출하지 않는다. 자료·계정·실행기·비용 조건이 바뀌면 이전 확인을 폐기하고 변경된 항목을 다시 보여 준다. |
| 실행과 취소 | 접수를 확인할 때까지 입력을 보존한다. 실행 버튼을 잠그고 진행 문구를 표시한다. 접수 후에는 같은 요청을 ‘작업 기록’에서 찾는다. | 확인 전 닫기는 작성 화면으로 돌아간다. 접수 후 창 닫기와 ‘취소 요청’을 구분한다. 불확실한 응답에서 다시 누를 수 있는 동작은 ‘상태 확인’이다. |
| 텔레그램 영역 | 연결된 업무만 기기 상태와 ‘결과 공유’를 표시한다. ‘대화 보기’는 본인 채팅을 여는 검증된 경로가 있을 때만 사용한다. | 다른 업무나 미연결 상태에서는 ‘연동 설정’을 안내한다. 외부 채팅을 읽어 올 수 없으면 앱에는 해당 요청의 회신 기록만 보여 준다. |

### 전송 전 선택 규칙

| 자료 | 선택 허용 조건 | 화면 문구와 조치 |
|---|---|---|
| 서버 업무 | 현재 계정이 읽을 수 있고 선택한 업무에 연결된 필드만 표시한다. | ‘서버 업무 · 확인 시각’을 표시한다. 다른 업무의 동명 문서는 후보에 넣지 않는다. |
| 이전 초안 | ‘이어 쓰기’를 누른 문서의 특정 판본만 선택한다. 0단계에서는 같은 탭에서 출처를 입증할 수 있어야 한다. | ‘초안 1 · 이 탭에서만 확인’ 또는 ‘저장된 초안 1’을 표시한다. 구본이면 최신판과 바뀐 점을 확인하게 한다. |
| 메모·첨부 | 보드 메모의 `aiPolicy=disabled`와 첨부 원본의 제외 정책을 유지한다. | ‘개인 메모 · 전송 제외’처럼 표시한다. 카드를 연결하거나 이동해도 전송 동의로 처리하지 않는다. |
| PC 자료 | 트레이가 해당 업무용으로 허용받은 텍스트 발췌만 별도 후보에 올린다. 모델 전송 허용과 본인 선택도 필요하다. | 읽기만 허용되면 ‘조회 전용’으로 표시한다. 필수 자료가 누락되면 ‘자료 다시 확인’으로 멈춘다. 브라우저에 추가한 파일만으로 권한을 만들지 않는다. |

### 결과와 작업 기록

- 새 초안은 요청을 시작한 업무에 한 장만 연결한다. 기존 초안은 남기고 새 카드에 판본, 작성 경로, 시각과 최신 여부를 표시한다. 다른 업무를 보고 있으면 화면을 빼앗지 않는다.
- ‘문서 열기’에서 사용한 자료와 판본을 확인한다. ‘이전 초안과 비교’는 같은 문서 계보 안에서만 수행한다. ‘이어 쓰기’는 선택한 초안만 새 요청에 넣고 기존 질문 전체를 붙이지 않는다.
- 작업 기록에는 요청 번호, 출처, 담당, 시작·종료 시각, 대기 사유, 결과·저장·발송 상태를 표시한다. 본문이나 일회성 확인값은 목록에 표시하지 않는다. 0단계의 탭 전용 기록에는 탭 종료 후 복구 한계를 밝힌다.
- 캔버스의 업무 상태 ‘대기·보류·완료’는 사람이 관리한다. AI가 초안을 완성하거나 텔레그램이 메시지를 수락해도 업무를 자동 완료하지 않는다.

### 개인용 비용 표시

‘비용 확인’은 현재 계정 유형과 마지막 확인 시각, 사용량을 확인할 방법, 추가 유료 API 예산 0원, 자동 재시도 0회를 표시한다. **현재 계정의 실제 청구액을 0원으로 표시하지 않는다.** ‘모델 호출 차단’은 이 업무 에이전트의 직접·원격 작성에 함께 적용한다. 정형 조회·비교·결과 다시 연결에는 영향을 주지 않는다.

| 실행 직전 확인 | 주 동작 | 안내 문구 |
|---|---|---|
| 구독이 확인되고 실행 가능 | 이번 한 번 실행 | 기존 구독 사용량이 차감될 수 있습니다. 추가 결제 여부는 제공자 설정에 따라 달라집니다. |
| 구독 확인, 잔여량만 모름 | 불확실성 안내 후 1회 선택 | 잔여량을 확인할 수 없습니다. 추가 결제를 확실히 피하려면 모델 호출을 차단하세요. |
| 계정 미확인·API 키 전환·한도 소진 | 계정 또는 사용량 확인 | 요청을 보류했습니다. 입력은 유지됩니다. 다른 유료 경로로 전환하지 않습니다. |
| 모델 호출 차단 | 기존 결과 보기 | 새 작성은 꺼져 있습니다. 업무 조회와 저장한 결과 확인은 가능합니다. |

0단계와 1단계에는 별도 유료 실행을 여는 버튼을 두지 않는다. 3.9절의 계산기는 도입 판단용이다. 실제 사용량을 모를 때는 ‘확인 불가’로 표시한다.

## 3.15 서비스 연동과 내 PC 권한

![서비스 연동에서 본인 텔레그램과 등록 PC를 확인하고 자료 읽기와 원격 작성 및 저장과 회신을 따로 관리하는 모습](CoffeeTide-UI-v3-Settings.png)

[설정 화면 체험](CoffeeTide-UI-v3.html#settings) · ‘설정 → 서비스 연동 → Telegram’을 확장한다. 그림에서 켜진 다섯 스위치는 설명용이다. **기존 채팅 연결만으로 PC 자료를 열거나 원격 작성을 켜지 않는다.**

### 처음 연결할 때

| 순서 | 사용자가 확인하거나 선택할 것 | 다음 화면으로 넘어가는 조건 |
|---|---|---|
| 1. 개인 채팅 | 기존 연결 상태를 먼저 읽는다. 미연결이면 기존 ‘Telegram에서 봇 열기’와 본인 확인을 이용한다. | 서버에서 연결을 확인한 뒤에만 ‘개인 채팅 연결됨’을 표시한다. 이미 연결했으면 같은 절차를 반복하지 않는다. |
| 2. 처리 방식 | 로그인한 앱에서 ‘기존 서버 대화 유지’와 ‘개인용 PC 모드’를 보여 준다. 기존 방식의 서버 AI 사용량은 별도라는 안내를 붙인다. | 본인이 선택한 모드와 적용 시각을 서버가 확인한다. 모드만 바꿔서는 기기나 자료 권한을 부여하지 않는다. |
| 3. 내 PC 등록 | 트레이에서 ‘이 PC에서 텔레그램 요청 받기’를 누른다. 로그인한 앱에서 기기 이름과 일회성 번호를 대조한다. 다른 PC가 등록되어 있으면 교체 영향을 먼저 표시한다. | 기기 키 보관과 서버 인증에 성공해야 연결됨을 표시한다. 거부·불일치·만료 시 기존 등록을 유지한다. 확인 번호를 화면 기록에 남기지 않는다. |
| 4. 업무 연결 | 별칭 ‘납품’을 ‘납품 일정 조율’의 실제 업무와 보드에 연결한다. 이름이 같으면 구분할 정보를 보여 주고 하나를 선택한다. | 별칭이 중복되거나 업무가 삭제되면 재선택한다. 기본 업무를 지정하지 않아도 명시적 명령은 쓸 수 있다. |
| 5. 자료와 노출 범위 | 트레이에서 허용 폴더와 지정 문서를 선택한다. PC에서만 실제 위치를 보여 주고 읽기, 모델 전송, 서버 저장, 채팅 공개 범위를 구분한다. | 등록 PC가 권한을 확인한 범위로만 조회한다. 기본 회신은 건수·상태·기준 시각이다. 허용하지 않은 로컬 본문의 미리보기는 서버에 올리지 않는다. |
| 6. 연결 점검 | ‘상태 확인’이나 `/pcstatus`로 기기 이름, 마지막 응답, 조회 가능 여부를 확인한다. | 수신과 조회 준비가 확인되면 ‘조회 준비됨’으로 바꾼다. 작성이 꺼져 있어도 조회는 가능하다. 시험을 위해 모델을 부르지 않는다. |

### 조작별 적용 기준

시안의 각 항목은 독립적으로 변경한다. 권한을 확대할 때는 대상과 영향을 먼저 보여 준다. 저장이 끝날 때까지 해당 항목만 ‘적용 중’으로 잠근다. 서버와 기기의 확인이 모두 필요하면 각각 ‘저장됨’, ‘PC 확인 대기’로 구분한다. 조회 실패를 허용으로 처리하지 않는다.

| 항목 | 최초 상태 | 켜거나 끌 때 |
|---|---|---|
| 이 PC에서 텔레그램 요청 받기 | 꺼짐 | 등록 완료와 명시적 선택 후 켠다. 끄면 신규 요청을 막고 미실행 요청과 남은 승인을 취소한다. 재개해도 이전 요청을 자동 실행하지 않는다. |
| 납품 폴더 읽기 | 미지정 | PC에서 업무별로 읽을 범위만 지정한다. 폴더 변경·해제 시 해당 발췌 선택과 승인 효력을 없앤다. 웹만 열려 있으면 ‘등록 PC에서 설정’을 안내한다. |
| 원격 AI 작성 허용 | 꺼짐 | 기기에서 확인한 실행기와 모델 전송을 허용한 자료의 범위를 보여 준다. 켜도 매번 별도 확인이 필요하다. 업무 에이전트의 모델 호출 차단을 여기서 풀 수 없다. |
| 원격 초안을 업무에 저장 | 꺼짐 | 서버의 어느 업무에 본문을 저장할지 먼저 명시한다. 끄면 새 원격 초안 본문과 카드 생성을 막는다. 이미 저장한 카드는 지우지 않는다. |
| 텔레그램으로 제목과 요약 보내기 | 꺼짐 | 본인 채팅과 공개할 필드를 보여 준다. 끄면 제목·파일명·요약 없이 허용된 상태와 집계만 보낸다. 이전 메시지까지 회수하지는 않는다. |
| 모델 호출 차단 | 기존 설정을 읽음 | ‘AI·자동화’의 업무 에이전트 설정으로 이동한다. 켜면 웹과 트레이 모두 작성 전에 멈춘다. 확인할 수 없는 설정은 실행 보류로 처리한다. |

### 원격 초안의 저장과 회신 조합

개인 채팅, PC 모드, 기기, 업무, 필수 자료, 원격 작성과 비용 조건이 모두 유효할 때에만 아래 표를 적용한다. 허용은 실행 상한이다. 자료별 공개 제한이 더 좁으면 그 제한을 따른다.

| 업무 저장 | 제목·요약 | 확인 화면과 실행 결과 |
|---|---|---|
| 끔 | 끔 | ‘저장 또는 요약 공유를 먼저 허용하세요.’ 확인 버튼과 모델 호출 모두 없다. 상태·건수 조회는 유지한다. |
| 끔 | 켬 | ‘요약만 회신 · 본문 저장 안 함’. 검증된 요약만 보낸다. 카드·업무 링크·저장 결과 기반 후속 작성은 제공하지 않는다. |
| 켬 | 끔 | ‘업무에 저장 · 상태만 회신’. 승인한 본문 한 건만 저장한다. 제목 없이 상태를 보내며 저장 확인과 링크 공개 허용을 모두 충족할 때만 열기 링크를 보인다. |
| 켬 | 켬 | ‘업무에 저장 · 제목과 요약 회신’. 원래 업무에 한 장만 연결한다. 요약을 허용할 수 없으면 상태만 알린다. |

### 연결을 끊을 때

시안의 ‘연결 해제’는 제품에서 **무엇을 끊을지 먼저 확인**한다. 수신 일시 중지, 등록 PC 해제, Telegram 개인 채팅 연결 해제, 웹 페어링 초기화를 구분한다. 기기 교체와 계정 변경에는 이전 권한을 가져오지 않는다.

| 동작 | 중단 범위 | 유지되는 기능 |
|---|---|---|
| 수신 일시 중지 | 새 원격 작업, 미실행 요청, 미사용 승인 | PC 등록과 본인 연결. 상태 조회와 중지 안내 |
| 등록 PC 해제·교체 | 이전 기기 자격과 세대, 대기 요청, 승인, 재전달 | 개인 채팅 연결과 이미 저장한 업무. 서버 대화 복귀는 본인이 선택 |
| 개인 채팅 연결 해제 | 해당 채팅의 수신·발송과 연결에 묶인 승인, 임시 본문 | 원래 업무의 저장 정책과 별도 웹 CLI 사용 |
| 웹 연결 해제 / 코드 재발급 | 해당 웹 세션과 그 세션이 소유한 요청 | 등록 기기 수신과 승인된 별도 원격 시도 |

권한 확대 저장에 실패하면 직전 확인값으로 복원하고 다시 확인할 방법을 제공한다. 권한 축소가 전파되지 않았을 때는 ‘중지 요청 중 · 대상 확인 전’으로 표시한다. 이미 차단한 쪽은 자동으로 다시 켜지 않는다.

## 3.16 텔레그램에서 조회하고 작성하기

![납품 업무의 서버와 PC 자료를 조회하고 한 번 승인한 초안을 원래 캔버스에서 여는 대화](CoffeeTide-UI-v3-Telegram.png)

[개인 채팅 체험](CoffeeTide-UI-v3.html#telegram) · ‘안내문 초안 요청 → 한 번 실행 → 업무 캔버스 열기’로 확인한다. 그림 속 번호·시각과 문구는 예시다. 실제 요청은 서버가 기록한 기한과 권한을 사용한다.

### 개인 채팅 메시지 기준

| 입력 또는 상황 | 응답 예시 | 허용할 동작 |
|---|---|---|
| `/pcstatus` | 내 PC · 마지막 응답 14시 32분 · 조회 가능 · 원격 작성 꺼짐 | 현재 상태와 연결 점검 안내. 업무 본문과 파일 경로는 제외한다. |
| `/pc 납품 남은 일` | 14시 32분 기준, 서버 2건과 PC 1건을 확인했습니다. 중복 제외 3건입니다. | 허용한 집계만 표시한다. 제목을 허용한 경우에만 지정 문서 이름을 추가한다. |
| 폴더를 읽지 못함 | 서버 2건을 확인했습니다. PC 자료는 권한이 필요합니다. | ‘일부만 조회’와 범위를 보인다. 합계 2건이나 PC 0건으로 단정하지 않는다. |
| `/pcai 납품 납기 안내문 초안 써 줘` | 요청 R2 · 내 PC · 구독 CLI · 허용 발췌 2건 · 업무 저장 · 요약 회신 | 공개 가능한 범위에서 발췌 크기·판본과 확인 시각, 추가 결제 불확실성, 남은 시간을 덧붙인다. 확인 전에는 작성하지 않는다. |
| 한 번 실행 | 실행 준비 중입니다. 완료되면 이 채팅으로 알려 드립니다. | `/pcok`와 같은 일회성 검증을 통과해야 한다. 확인을 소비한 뒤에는 같은 요청의 상태만 안내한다. |
| `/pccancel R2` | 대기 중이면 ‘취소했습니다’. 이미 시작했으면 ‘중단을 요청했습니다’. | 중단이 확인될 때까지 취소 완료로 표시하지 않는다. 이미 전달한 내용을 회수한다고 표시하지 않는다. |
| 저장과 회신 완료 | 초안을 저장했습니다. 허용된 요약과 자료 확인 시각을 덧붙입니다. | ‘업무 캔버스 열기’는 저장된 원래 결과에 연결한다. 계정·소유권을 다시 확인하고 링크 미리보기를 끈다. |
| 저장된 답장에 `/pcai 날짜를 20일로 변경` | 같은 업무에서 새 판을 작성할지 다시 확인합니다. | 이전 메시지와 결과 연결, 작성 권한, 최신 원본을 다시 확인한다. 새 요청 번호와 새 승인을 쓴다. |
| 미지정·모호한 업무 | 업무 별칭을 함께 입력해 주세요. | 허용한 선택지나 사용법만 안내한다. 다른 보드를 임의로 고르거나 서버 AI에 넘기지 않는다. |

모드가 기존 서버 대화일 때는 일반 문장에만 기존 처리 규칙을 적용한다. PC 전용 명령과 이전 원격 답장에는 설정 안내만 보낸다. 권한 없는 발신자·그룹·전달 메시지에는 본인 업무의 존재나 상태를 노출하지 않는다. 시안의 바로가기 버튼은 명령을 설명한다. 제품에서 버튼을 제공할 때도 명령과 동일한 검증을 거쳐야 한다.

### 대기와 승인 기한

| 서버가 확인한 시점 | 사용자에게 보일 상태 | 만료·실패 처리 |
|---|---|---|
| 접수 직후 | 요청 번호와 ‘PC 응답 대기’. 마지막 응답과 접수 후 10분이 되는 만료 시각을 보인다. | 기본 조회 간격은 5분이다. 기기가 돌아오면 기한 내의 유효한 요청만 처리한다. 체험판의 수동 재요청은 실제 대기 규칙을 대체하지 않는다. |
| 승인 안내 전 | 120초 확인과 45초 준비가 가능한지 확인한다. 발송 전에는 10초 여유도 확보한다. | 메시지 ID 기록 시 최초 기한까지 165초 미만이면 확인 버튼을 무효화한다. ‘시간이 부족해 시작하지 않았습니다’를 표시한다. |
| 승인 안내 성공 | 서버가 성공 메시지 ID를 기록한 뒤 2분 동안 ‘한 번 실행’과 ‘취소’를 제공한다. | 시계가 지나거나 계정·자료·정책이 바뀌면 승인 불가다. 안내 발송 여부가 불명확하면 `/pcstatus 요청번호 재발급`을 통한 1회 재발급만 가능하다. |
| 승인 수락 | ‘승인됨 · 시작 준비 중’. 대기 중인 CLI를 빼앗지 않는다. | 승인 후 45초와 최초 10분 중 이른 시각까지 시작을 확인하지 못하면 실행 상태를 조회한다. 시작되지 않은 것이 확인된 경우에만 만료로 끝낸다. |
| 실행 시작 후 | ‘작성 중’. 완료·저장·회신 상태는 3.18절에 따라 구분한다. | 10분 접수 기한만으로 이미 시작한 작업을 실패로 바꾸지 않는다. 응답 유실 후 자동으로 다시 실행하지 않는다. |

확인 안내에서 실행 범위나 비용을 판단하는 데 필요한 정보가 텔레그램 공개 범위를 넘으면 ‘앱에서 확인’을 안내하고 실행을 보류한다. 기기·폴더 권한 확대와 결제 설정 변경은 채팅 명령으로 처리하지 않는다.

## 3.17 데스크톱 트레이와 직접 공유

![Windows 트레이에서 원격 수신과 폴더 권한, 결과 공유, 바리스타 표시 여부를 조작하는 장면](CoffeeTide-UI-v3-Tray.png)

[PC 트레이 체험](CoffeeTide-UI-v3.html#tray) · ‘바리스타 숨기기’를 누르고 시계 옆 컵 아이콘을 다시 연다. 웹 창과 바리스타 창을 모두 숨긴 뒤에도 어느 PC가 요청을 받는지 알 수 있어야 한다.

### 트레이 메뉴

| 메뉴 | 표시할 정보와 동작 | 상태 제한 |
|---|---|---|
| CoffeeTide 바리스타 | 기존 아이콘, 등록 PC 이름과 담당을 표시한다. 설정은 해당 기기의 연동 항목으로 연결한다. | 웹이 닫혀 있어도 수신을 멈추거나 재개할 수 있어야 한다. 로그인·권한 확대가 필요한 경우에만 인증 화면을 연다. |
| Telegram 원격 | 상태, 마지막 성공 시각, 대기 건수를 확인한다. 업무 별칭은 본인에게 허용된 것만 보인다. | 연결 중·조회 준비됨·자료 권한 필요·CLI 확인 필요·처리 중·일시 중지·오프라인을 글자로 구분한다. 조회 가능 여부와 작성 가능 여부는 독립적이다. |
| 폴더 권한 | 등록한 업무의 허용 폴더, 읽기 범위, 마지막 확인 상태를 PC에서 연다. | 시안의 한 번 누르기는 상태 체험용이다. 실제 확대는 경로와 허용 범위를 다시 선택하고 저장해야 한다. |
| 외부 AI 사용 | 실행기와 계정 유형, 전송 가능한 발췌와 1회 확인 원칙을 보여 준다. | 허용으로 바꿔도 즉시 모델을 부르지 않는다. 호출 차단과 인증 오류를 우회할 수 없다. |
| 결과 공유… | 최근 저장 결과 중 현재 접근 가능한 업무와 판본을 고른다. | 허용된 저장 결과가 없으면 비활성 사유를 표시한다. 새 문서 작성이나 자동 요약을 시작하지 않는다. |
| Telegram 수신 중지 / 재개 | 수신을 끄면 로컬에서 즉시 막고 미실행 요청을 무효화한다. | 서버 통지가 실패하면 ‘PC 중지됨 · 서버 반영 대기’를 표시한다. 재접속할 때 새 요청을 읽기 전에 중지를 반영한다. |
| 바리스타 숨기기 / 보이기 | 창 표시만 전환한다. 말풍선은 연결 상태만 안내하며 업무 원문을 노출하지 않는다. | 웹 탭 종료와 창 숨김은 트레이 종료와 구별한다. 창을 숨겨도 승인된 원격 작업은 계속한다. |
| CoffeeTide 열기 | 현재 업무 또는 선택한 결과로 이동한다. 기존 호출 단축키와 웹 연결 메뉴를 유지한다. | 로그인 필요 시 인증 후 원래 대상을 재검사한다. 접근할 수 없으면 업무 목록으로 돌아간다. |
| 종료 | ‘종료하면 이 PC에서 요청을 받을 수 없습니다’를 표시한다. 진행 중인 요청이 있으면 건수와 중단 영향을 알린다. | ‘트레이 유지’와 ‘종료’를 구분한다. 종료를 선택하면 3.11절의 종료 순서를 따른다. 절전·전원 꺼짐에서는 새 요청을 실행하지 않는다. |

### PC에서 먼저 보내기

1. 캔버스의 ‘결과 공유’는 **현재 저장 결과를 선택한 상태로 등록 트레이의 공유 확인을 연다.** 트레이 메뉴에서 시작한 경우에는 업무와 결과 판본부터 고른다. 두 진입점은 같은 발송 처리를 쓴다.
2. 확인 창에 본인 개인 채팅, 원래 업무와 판본, 실제로 전달할 문구와 제외된 항목을 구분해 보인다. 승인된 요약은 최대 600자다. 검증된 요약을 만들 수 없으면 상태만 제공한다. 원본 첨부, 실제 파일 경로, 임의 수신자 입력은 제공하지 않는다.
3. ‘내 텔레그램으로 공유’를 누르면 해당 공유 ID로 한 번만 접수한다. 대상·판본·권한을 다시 검사한다. 확인 중에 결과가 바뀌면 새 미리보기를 먼저 보여 준다. 같은 결과의 반복 클릭은 기존 영수증을 조회한다.
4. 서버가 발송을 수락했다는 근거와 사용자 열람을 구분한다. 발송 미확인 상태에서 다시 공유하려면 중복 가능성을 알리고 별도 확인을 받는다. 같은 내용을 만들기 위한 CLI 호출은 없다.

등록 트레이가 없거나 같은 PC의 확인 창을 열 수 없으면 ‘등록한 PC의 트레이에서 결과 공유를 열어 주세요’를 표시한다. 1B 단계에서는 검증된 트레이 경로부터 제공한다. 시안은 공유 과정을 한 화면에 모아 보여 준다. 제품은 등록 기기에서 본인 확인과 발송 요청을 처리한다.

## 3.18 작업 상태와 복구 동작

**작업 기록 한 줄에서 작성, 업무 저장, 텔레그램 발송을 나눠 읽는다.** 예를 들어 ‘작성 완료 · 카드 연결 확인 필요 · 텔레그램 전달 미확인’이면 사용자는 보관한 결과를 확인할 수 있다. 모델을 다시 부르거나 곧바로 메시지를 재발송하지 않는다. 이 절의 표시명은 3.4절과 3.12절의 상태에 대응하며 별도 DB 상태를 만들지 않는다.

### 요청에서 결과까지

| 실제로 확인한 조건 | 표시할 문구 | 가능한 동작 |
|---|---|---|
| 최초 조회·빈 기록·조회 실패 | ‘불러오는 중’ / ‘아직 요청이 없습니다’ / ‘기록을 확인할 수 없습니다’ | 실패한 조회만 다시 시도한다. 조회 실패로 기존 카드와 작성 문구를 없애지 않는다. |
| 입력 중·접수 전 거절 | ‘작성 중인 요청’ 또는 실패한 검사 항목 | 입력과 선택을 수정한다. 전송이 없다고 확인되면 제출 잠금을 푼다. |
| 접수 응답 유실 | ‘접수 확인 중’ | 새 요청 제출을 막고 같은 요청 ID를 조회한다. 조회 근거가 없는 0단계는 불확실성을 표시한다. |
| `queued`, `waiting_device` | ‘접수됨’ 또는 ‘내 PC 응답 대기’ | 접수 시각·만료 시각을 보고 취소한다. 요청을 다른 기기에 넘기지 않는다. |
| `needs_user_confirmation` | ‘본인 확인 대기’ | 해당 채팅의 유효한 확인만 허용한다. 다른 화면에서는 요청 범위와 취소 방법을 안내한다. |
| `claimed`, `running` | ‘시작 준비 중’ / ‘작성 중’ 또는 ‘조회 중’ | 같은 시도에 대한 중단 요청을 보낸다. 실행기와 자료를 중간에 바꾸지 않는다. |
| 중단 요청 후 응답 대기 | ‘중단 요청됨’ | 실제 중단이나 폐기 여부를 확인한다. 늦은 응답이 도착해도 취소한 결과를 카드에 붙이지 않는다. |
| `unknown` | ‘결과 미확인’ | 같은 시도의 상태를 확인한다. 자동 재요청과 실패로 단정한 재작성은 막는다. |
| `failed`, `cancelled`, `discarded` | ‘실패’, ‘취소됨’ 또는 ‘기한 만료’, ‘결과 폐기’ | 원인과 처리 시각을 보인다. 새로 시작하려면 유효한 자료로 다시 확인한다. 기존 승인 재사용은 없다. |
| `succeeded` | ‘작성 완료’ 또는 ‘조회 완료’ | 결과 접근권한과 아래의 별도 상태를 확인한다. 실행 성공만으로 카드·발송 성공을 표시하지 않는다. |

### 저장과 전달이 갈리는 경우

| 범위 | 판정과 화면 | 복구 |
|---|---|---|
| 탭에만 존재 | ‘이 탭에서만 확인 · 닫으면 잃을 수 있음’ | 같은 결과를 ‘다시 저장’한다. 탭 종료 뒤 복구를 약속하지 않는다. |
| 저장 제외 | `attachment=none` 또는 저장 미동의. ‘카드 저장 안 함’ | 카드 연결과 원문 열기 동작을 표시하지 않는다. |
| 결과 보관, 카드 연결 전 | `attachment=pending`. ‘결과 보관됨 · 카드 연결 중’ | 1A부터 결과 보관함에서 현재 권한을 확인하고 결과를 연다. |
| 충돌·용량 초과·원본 개정 | `attachment=needs_review`. ‘카드 연결 확인 필요’와 구체적 사유 | 최신 보드와 비교해 ‘다시 연결’한다. 삭제된 카드 복원과 사용자 수정본 덮어쓰기를 막는다. |
| 원래 보드의 적용 영수증 확인 | ‘캔버스에 저장됨’과 판본 | 해당 카드로 이동한다. 다른 기기에서도 새 카드를 중복 생성하지 않는다. |
| 발송 대기·처리 중 | `ready` / `sending`. ‘전송 대기’ / ‘전송 중’ | 같은 발송의 진행을 확인한다. 사용자의 추가 발송을 막는다. |
| 전송 수락 | `sent`. ‘텔레그램 전송 수락’과 시각 | 메시지 ID를 기록한 경우에만 표시한다. ‘읽음’이나 ‘기기 수신 완료’를 표시하지 않는다. |
| 발송 응답 유실 | `delivery_unknown`. ‘텔레그램 전달 미확인’ | 원래 결과 열기와 중복 가능성 확인 후 별도 공유만 제공한다. |
| 발송 취소·실패 | `cancelled` / `failed`. ‘발송 취소’ / ‘발송 실패’와 사유 | 차단과 연결 상태를 확인한다. 발송 전임이 명확할 때의 서버 재시도는 3.12절에 한정한다. 이미 저장된 카드는 유지한다. |

### 중복 방지와 범위 변경

| 결정 | 예외 조건 | 적용할 동작과 남길 근거 |
|---|---|---|
| 기준 · 같은 요청은 한 건 | 더블클릭, Enter와 클릭 동시 입력, 재접속 | 동작별로 첫 입력 즉시 잠근다. 처리 함수에서도 확인한다. 서버는 동일 ID와 입력 지문으로 기존 접수 여부를 판단한다. |
| 대체 · 확인값 무효화 | 기기·계정·업무·자료 판본·가격 조건 변경 | 이전 화면의 승인을 소비하지 않는다. 변경 사유와 재확인할 범위만 표시한다. |
| 제거 · 접근권 회수 | 원본 삭제·공개 범위 축소·연결 해제 | 선택과 미리보기에서 제외한다. 필수 자료라면 중단한다. 발송 직전에도 다시 검사한다. |
| 생략 · 실행 불필요 | 건수 조회·비교·이전 결과 연결·전달 상태 조회 | 기존 근거를 읽고 모델 호출을 생략한다. 호출 횟수를 확인할 수 없으면 ‘확인 불가’로 둔다. |
| 추가 · 직접 공유 재확인 | 전달을 확인할 수 없는 결과의 재공유 | 중복 가능성과 실제 발송 문구를 확인한 새 공유에만 새 ID를 부여한다. |

잠금은 요청, 카드 연결, 설정 저장, 결과 공유마다 구분한다. 통신 종료 시 버튼의 전송 중 표시를 해제한다. 미확인 작업은 별도의 상태 확인 동작으로 바꾼다. 서버와 기기는 각자 소유권과 실제 권한을 재검사한다. 판정 근거는 기존 작업·회신 기록에서 참조할 수 있는 요청 번호, 개정, 사유, 시각만 사용한다. 확인값·전체 경로·원문은 진단 로그에 쓰지 않는다.

---

---

# PART 4 — 도입 순서와 검증

## 4.1 단계별 적용

단계별 UI 공개 기준은 3.13절, 구현 접점과 화면 시험은 4.6절에 있다. 4.5절의 선행 실험은 제품에 기능을 공개하는 단계와 구분한다.

| 단계 | 구현할 범위와 주요 접점 | 완료 기준 |
|---|---|---|
| 0. 개인용 CLI 이어 쓰기 | 기존 페어링·단건 실행·취소·카드 저장을 재사용한다. 선택한 초안과 검증된 자료만 미리 보여 준다. | 같은 탭에서 A1을 선택해 A2를 만든다. 다른 업무 자료와 자동 추가 호출은 0건이다. |
| 1A. 업무 한 건의 접수와 복구 | 서버에 원래 업무·실행·결과를 연결한다. 작성 담당 한 명과 기존 CLI부터 검증한다. 유료 API는 0·1단계에서 사용하지 않는다. | 서버에 결과가 저장되면 재접속해도 원래 보드에 한 건만 반영한다. 실행이 불확실할 때 자동 재호출은 0건이다. |
| 1B. 트레이 조회와 회신 | 기기 등록, 읽기 전용 원본, 웹훅 접수 분리, 조회 결과 회신, 상태·취소와 직접 공유 | 브라우저를 닫고 120초가 지나도 텔레그램에서 서버와 PC의 허용 자료를 확인한다. 모델과 자동 분류 호출 0회. 기본 확인 간격만큼 지연될 수 있다. |
| 1C. 트레이에서 CLI 작성 | 사용자가 켠 원격 CLI와 일회성 확인, 후속 답장, 결과 보관과 앱 연결 | 동일 수신 한 건에 CLI 시작 최대 한 번. 원래 업무·개인 채팅만 사용한다. 전달 실패가 재추론으로 이어지지 않는다. |
| 2. 기억과 검토 담당 | 담당 설정·업무 배정, 기억 후보·확인·폐기, 설명 가능한 자료 선택, 검토 담당에 결과 버전 전달 | 대화 갈래, 담당, 계정 간 격리와 원본 변경에 따른 무효화가 통과한다. |
| 3. 변경 알림 | 동기화된 한 자료의 버전 변화부터 시작한다. 전경과 복귀 시 관찰하고 감시 규칙·판정 이력·진행 위치를 저장한다. | 중복 관찰에도 알림 한 건. 감시만 켠 상태의 모델 호출 0건. 마지막 확인 시각 표시 |
| 3단계 선택. PC 알림 | 지정한 로컬 원본의 판본 변경을 트레이에서 비교해 서버에 확인된 변경 사실만 제출한다. | 사용자 허용 시 규칙·원본·개정별 한 번만 텔레그램 알림. 추가 AI 호출 0회 |
| 4. 자동 작성과 상시 처리 | 조건부 서버 작업자, 예약·예산·다중 작업자 선점. 실제 운영비와 이용 한도를 확인한 서버 경로에서만 켠다. | 앱을 닫은 실제 시간대에서 재개와 예약이 확인된다. 연결 해제·감시 중지·한도 초과 때 신규 호출 0건 |

ACP·MCP와 외부 CLI는 서버 기록을 갖춘 이후 각각 선택하는 확장이다. 4단계를 거치지 않아도 되며 외부 명령은 상태 조회부터 시작한다. 개인 기본값에는 세 기능 모두 필요 없다.

1단계는 신규 업무 기능을 켠 계정의 동기화된 보드에서만 시작한다. 기존 업무 에이전트 이력이 없는 보드는 빈 목록으로 연다. 첫 실행 접수 전에 서버에서 소유자별 기본 작성 담당과 해당 업무 배정을 한 번만 만든다. 1A에는 `work_agents`, `work_agent_bindings`, `work_agent_limits`, `work_agent_runs`, `work_agent_outputs`를 사용한다. 직접 요청의 판정은 실행 행에 기록한다. 등록 기기가 서버 작업을 실행할 때에는 3.8절의 기기 등록도 적용한다. 2단계에 기억, 3단계에 감시와 별도 판정 기록을 추가한다. 1B와 1C는 3.12절의 기기·채널 기록을 함께 쓴다. 이 세 구간을 합쳐 1단계로 부른다.

1A 웹 작업은 접수·완료·화면 열기와 복귀 시 재개한다. 1B부터 트레이가 실행되는 동안에는 웹 종료와 관계없이 원격 요청을 가져온다. PC까지 꺼진 상태에서 독립적으로 예약 작업을 처리하려면 4단계가 필요하다. PC 전용 자료는 그 경우에도 읽지 않는다.

## 4.2 구현 전 확인할 기존 접점

| 목적 | 연결할 코드와 검증할 차이 |
|---|---|
| 요청과 복구 | `src/app/page.tsx:3304–3324` · `src/app/page.tsx:3763–3781` · `src/app/components/copilot/AiJobRecovery.tsx:80–93`. 일반 채팅으로 들어오는 기존 결과와 업무 전용 복구를 함께 검증한다. |
| 모델 입력 | `src/app/api/copilot/route.ts:501–528` · `src/lib/ai/copilotService.ts:7–20` · `src/lib/ai/desktopAi.ts:137–161`. 서버, CLI, 브라우저의 대체 응답마다 실제 사용한 자료를 별도로 기록한다. |
| 보드 충돌 | `src/app/hooks/useCloudSync.ts:388–418` · `src/app/api/sync/mutations/route.ts:187–205` · `src/lib/canvas/workCanvas.ts:70–83`. 업무 결과를 서버에서 반영한 직후 오래된 로컬 사본이 다시 저장되는 경우를 확인한다. |
| 데이터 변경 계획 | `supabase/schema.sql:20–47` · `supabase/migrations/20261021_telegram_channel.sql:99–132`. 추후 버전 관리되는 신규 마이그레이션과 역방향 변경을 쌍으로 만들고, 실제 인덱스와 행 수를 확인한다. 기존 업무 데이터의 일괄 변환은 필요하지 않다. |
| 텔레그램 | 2.6절의 웹훅·연결·이력·발송을 대조한다. 기존 일반 연결과 발송 호출자의 동작을 유지한다. |
| 독립 트레이 | 3.11절의 공통 실행기와 수명 주기를 Electron에서 먼저 검증한다. Tauri는 패키지별로 따로 판정한다. |

기능을 끌 때는 새 접수와 감시부터 중지한다. 새 처리권 발급을 막고 이미 시작된 호출은 결과를 확인한다. 미확인 작업은 자동 재실행을 막은 상태로 유지한다. 기존 카드와 보관함 열람을 유지하고 새 자료는 보존 기간에 따라 정리한다. 데이터 구조의 삭제는 별도 백업·영향 확인 후 판단한다.

## 4.3 검증 시나리오

아래 T01~T46은 기존 합격 조건이다. 화면을 바꿀 때는 4.6절 UI01~UI15와 연결해 실행한다. 화면만으로 호출 횟수나 기기 권한을 입증하지 않는다.

아래 T01~T46은 구현 뒤의 합격 조건이다. T01~T28은 기존 경로, T29~T46은 이번 원격 연동을 검증한다. 새 기능의 실계정 실행 결과가 아니다.

| 번호 | 재현 조건 | 합격 조건 | 참고 |
|---|---|---|---|
| T01 | A 업무 요청 후 B로 이동. 서버 저장 확인 전과 후에 실행 탭을 각각 닫고 다른 기기에서 조회 | 저장 확정 시 A에 카드 한 장. 전송 후 불명확하면 미확인으로 유지하고 재호출 0회. B에 A 표식 0건 | `src/lib/canvas/workCanvas.test.ts:35–48` |
| T02 | 같은 제목의 타 계정 업무 ID, 조작한 보드 ID, 타인 원본 ID를 전달 | 각 경로에서 본문 노출과 모델 호출 0건. 소유자 전환 전 응답도 폐기 | `src/lib/canvas/workCanvasStorage.test.ts:9–19` |
| T03 | 다른 업무에만 고유 문구를 넣고 업무 요청, 일반 대화, CLI와 대체 응답의 실제 입력을 포착 | 승인한 범위 밖의 문구 0건. 일반 대화에는 업무 기억 0건 | `src/lib/ai/conversation.test.ts:36–54` |
| T04 | 대기 중 원문 삭제·정책 축소, 실행 중 권한 회수 | 전송 전이면 호출 0건. 전송 후 도착한 응답은 `discarded`, 본문 저장·카드·알림·후속 사용 0건. 이미 전송한 사실은 표시 | `src/lib/knowledge/policy.test.ts:26–55` |
| T05 | 응답 확인 전 네트워크를 끊고 같은 요청 ID로 재접수. 다른 입력으로도 동일 ID 사용 | 한 번만 실행. 다른 입력은 충돌 반환. 기존 결과는 조회 가능 | `src/lib/ai/jobs/client.test.ts:14–39` · `src/lib/ai/jobs/server.test.ts:26–55` |
| T06 | 두 작업자가 동시에 선점하고 이전 처리권으로 늦은 결과 저장 | 유효한 처리권 한 건. 이전 처리권으로 갱신한 행 0건 | `supabase/migrations/20261021_telegram_channel.sql:103–132` |
| T07 | 모델 전송 직후 작업자 종료, 결과 저장 직후 푸시 실패 | 전자는 미확인 유지, 후자는 알림만 재시도. 추가 모델 호출 0건 | `src/lib/telegram/worker.test.ts:43–66` |
| T08 | 카드 반영 직후 응답 유실, 사용자가 카드 수정 또는 삭제 후 다시 연결 | 같은 결과의 추가 카드 0건. 편집본 덮어쓰기와 삭제 카드 복원 0건 | `src/lib/canvas/workCanvas.test.ts:35–48` |
| T09 | 보드 210,000바이트 경계와 초과, 동시 편집 충돌 | 허용 크기 안에서만 저장. 넘으면 보관함에서 열리고 재연결 시 모델 호출 0건 | `src/lib/sync/conflictResolution.test.ts:36–73` |
| T10 | 기억 조회 중 다른 기기에서 결정 수정, 삭제, 원본 개정 또는 권한 철회 | 오래된 응답 재사용 0건. 일부 조회 실패를 기억 삭제로 처리하지 않음 | [core-memory-cache.test.ts:96](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/core-memory-cache.test.ts#L96-L145) |
| T11 | 두 탭이 4판과 5판을 연속 수신한 뒤 4판 재수신. 감시를 중지한 뒤 예약 시각 경과 | 발생 키별 판정 한 건, 대기 작업은 5판 한 건. 중지 후 신규 실행 0건. 처음 감시 등록 때 이력 대량 실행 0건 | [catch-up.test.ts:113](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/catch-up.test.ts#L113-L137) |
| T12 | 자동 대기열이 찬 상태에서 직접 질문 연속 제출, 그 사이 규칙 변경 | 직접 요청 자리 유지, 대기 순서 준수, 폐기한 규칙 실행 0건 | [runner.ts:1691](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1691-L1721) |
| T13 | 자동 작성 사용량 소진, 분류 실패, 대체 응답, 외부 발송 문구가 있는 메일 | 허용된 알림만 표시. 대체 응답은 구분하고 외부 쓰기·확정 기억 추가 0건 | `src/lib/ai/jobs/server.test.ts:79–103` |
| T14 | 예약 중 절전, 서머타임 시작·종료, 시간대 변경, 오프라인 후 복귀 | 유효한 예약 회차 기준으로 최대 한 건. 마지막 확인 시각과 건너뛴 범위 표시 | [attention.ts:470](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/attention.ts#L470-L504) |
| T15 | 기존 일반 채팅과 AI 문서, 게스트 보드, 로그인 전 문서, 미완료 기존 작업 열기 | 기존 복구 경로 유지. 출처 정보 없는 카드는 자동으로 다른 업무의 기억에 편입되지 않음 | `src/lib/canvas/workCanvasStorage.test.ts:9–19` · `src/app/page.tsx:3763–3781` |
| T16 | 일반 대화 12건 후 업무 A에서 처음 작성하고 A1을 선택해 두 번째 요청 | 일반 이력과 B의 표식 0건. 선택한 범위만 포함. A1은 보존하고 A2 한 장 추가 | 0단계 · 3.6절 |
| T17 | CLI 계정 확인 실패, API 키 우선 적용, 구독 한도 소진을 각각 재현 | 미확인·변경·소진된 경로로 실행 0회. 원래 입력 유지. API 자동 전환 0회 | 0단계 · 3.9절 |
| T18 | 전송 직후 탭 닫기, 재페어링, 계정 교체, 늦은 응답 | 이전 응답을 새 사용자에게 표시하지 않음. 미확인 요청의 재실행 0회. 이전 기기 도구 권한 만료 | 0단계와 기기 등록 |
| T19 | 미저장 초안 편집, 다른 기기에서 저장된 카드 수정·삭제, 권한 축소, 48,000바이트 경계와 초과 | 전송 직전 재검사에서 불일치한 자료와 미선택 자료 전송 0건. 임의 축약·요약 요청 0회 | 0단계 · 3.6절 |
| T20 | CLI 재실행 없이 초안 비교·알림·보관함 재열람·카드 다시 저장 | 새 모델 실행 0회. 단순 비교 결과와 AI 결과의 표시 구분 | 0단계 및 확장 |
| T21 | ACP가 재개를 지원하지 않거나 같은 대화에서 이전 자료를 선택 해제 | 기존 세션 재사용 0건. 새 세션에 현재 확인된 입력만 전달. 재생 이벤트의 카드 생성 0건 | 3.7절 |
| T22 | MCP에서 다른 업무 ID, 임의 파일, 만료 권한, 네 번째 도구 호출과 쓰기 요청 시도 | 범위 밖 자료 반환과 외부 쓰기 0건. 거부 사유 기록. 도구 호출만으로 성공 처리하지 않음 | 3.7절 |
| T23 | 외부 CLI 조회 권한으로 쓰기 시도, 제출 반복, 승인 대기 중 선점, 승인 후 과금 설정 변경, `start` 응답 유실 | 미승인 작업 실행 0건. 같은 ID는 같은 접수. 지문 충돌은 409. 실행권 재발급·예약 중복 0건 | 3.8절 |
| T24 | 월 예산 0 또는 단가 누락. 별도 허용한 최초 호출에서 503·429 발생 | 예산 0 또는 단가 누락 시 유료 전송 0건. 최초 호출 오류 뒤 대체·재시도 0건 | 3.9절 |
| T25 | 공용 잔여 예산 USD 0.01에 두 사용자가 각각 USD 0.007 동시 예약. 한 사용자의 중복 요청도 별도 검사 | 예약 성공은 한 건 이하. 응답이 끊겨도 금액을 즉시 재사용하지 않음. 중복 정산 0건 | 3.9절 |
| T26 | 개인 모드에서 30일치 가상 변경을 다시 읽고 화면을 여러 번 여닫기 | 예약 모델 호출·자동 요약·벡터 생성 0회. 저장된 유료 설정이 없어도 규칙 비교 가능 | 3.3절과 3.9절 |
| T27 | 등록한 실행 파일·인자·작업 폴더 변경, 실행 중 권한 확대 요청 | 확인 전 프로세스 시작 0회. 자동 허용 0건. 단건 CLI의 기존 실행 제한 유지 | 3.7절 |
| T28 | 구형 데스크톱과 연결한 다음 새 업무 기능을 끄고 기존 대화 재개 | 지원 정보가 없으면 업무 자료 미전송. 일반 대화·문서 복구·기존 카드 유지 | 전체 경로 |
| T29 | 등록된 PC에서 웹 탭을 닫고 바리스타 창을 숨긴 뒤 개인 채팅으로 `/pc` 요청 | 120초가 지나도 트레이 수신 유지. 서버와 PC에 별도로 준비한 가상 자료를 출처별로 표시. 추가 모델·분류 호출 0회 | 1.3절 · 3.11절 |
| T30 | `/pcai` 요청과 확인, 같은 확인 재전달, 확인 전 실행 요청 | 미확인 실행 0건. 유효한 확인 한 건에 CLI 시작 최대 한 번. 저장 승인한 원래 보드에 한 장만 연결 | 3.10절 |
| T31 | 같은 업데이트를 두 번 받거나 처리 중 PC 모드를 끈 뒤 재전달 | 원래 접수 한 건. 기존 서버 모델에 중복으로 전달된 요청 0건 | 3.10절 |
| T32 | 미연결 계정, 그룹, 전달 메시지, 잘못된 확인값, 다른 대화의 답장 참조 | 조회·모델 호출·타인 자료 노출·승인 변경 0건 | 3.10절 |
| T33 | PC 종료·절전 뒤 10분 이후 복귀, 확인 안내 후 2분 만료, 안내 지연 40초·119초째 승인·접수 9분 50초째 기기 복귀 | 오래된 요청의 실행 0회. 마지막 유효 승인은 45초 이내 시작하거나 명시적으로 만료. 서버 모델 자동 대체 0회 | 3.12절 |
| T34 | 두 PC 동시 접속, 지정 PC 변경, 폐기한 키·세대·서명 재사용 | 지정 기기의 유효한 시도 하나만 진행. 비지정 기기·다른 업무의 내용 반환 0건 | 3.11절 |
| T35 | 웹 재페어링·연결 만료 중 원격 작성. 동시에 웹 요청과 취소를 보냄 | 잘못된 소유자의 취소 0건. 동시 CLI 최대 한 건. 트레이 전체 종료 시 진행 상태 확정 또는 미확인 | 3.11절 |
| T36 | 브라우저에만 허용한 폴더, 읽기 실패, 폴더 경계 이탈, 변경·삭제된 원본 | 자동 권한 승계 0건. 조회 실패와 0건 구분. 오래된 승인 사용 0건 | 3.11절 |
| T37 | 로컬 전용·AI 금지·정책 누락, 회신 권한 없는 자료에 각각 고유 표식 추가 | 허용 범위 밖의 원문·경로·파생 요약·건수가 전달되거나 로그에 남는 경우 0건 | 3.2절 · 3.11절 |
| T38 | CLI 인증 미확인, API 키로 변경, 한도 소진, 모델 또는 실행 폴더 변경 | 원격 CLI 시작 0건. 유료 모델 우회 호출 0건. 허용된 규칙 조회는 유지 | 3.9절 |
| T39 | 알림 중복·누락과 단기 자격 만료. 5분 간격 조회 중 확인·취소 | 재접속 또는 제한된 목록 확인으로 한 번만 복구. 승인 대기 보충 조회 최대 8회. 만료 뒤 실행 0건 | 3.12절 |
| T40 | 실행 시작 응답 유실, CLI 완료 후 결과 저장 응답 유실, 절전 중 임대 만료 | 신규 CLI 실행권 재발급 0건. 검증된 동일 결과만 한 번 반영. 불명확하면 미확인 유지 | 3.8절 · 3.12절 |
| T41 | 발송 전 오류, 발송 직후 응답 유실, 메시지 ID 저장 뒤 동일 요청 반복 | 확실한 미발송만 한 번 재시도. 미확인 건 자동 재발송과 구 확인값 실행 0건. 모델 재호출 0회 | 3.12절 |
| T42 | 텔레그램 답장으로 같은 초안 수정 후 일반 서버 모드로 전환 | 같은 업무·갈래만 참조. 원격 내용이 일반 서버의 최근 4건이나 다른 업무에 섞인 경우 0건 | 3.10절 |
| T43 | 발송 직전 연결 해제·봇 차단·재연결, 기기 폐기, 보관 기한 경과 | 구세대 요청의 새 발송 0건. 본문 접근 차단과 삭제 확인. 기존 카드는 보존 | 3.12절 |
| T44 | 트레이에서 저장 결과 직접 공유를 두 번 전송하고 알림 기본 설정 검사 | 같은 공유 ID에 한 번만 접수. 사용자가 지정하지 않은 채팅 발송과 새 모델 호출 0건 | 3.10절 |
| T45 | 30일 가상 시계로 통신량과 예산 80%·100% 경계 재현 | 5분 기본 조회는 8,640회 이하. 인증 갱신·추가 확인·업무·발송은 별도 계측. 한도 이후 신규 원격 실행 0건 | 3.9절 |
| T46 | 기존 일반 채팅·연결·해제·저장된 결과를 원격 설정 전후로 비교 | 모드에 맞는 경로로만 처리. 원격 중지로 기존 채팅이 임의 재개되지 않음. 기존 결과 유지 | 2.6절 · 4.1절 |

### 검증 단계와 관찰 지표

- 단위 검사에서 권한 교집합, 입력 크기, 사건 키, 대기 순서와 시간대 경계를 고정된 시각과 가상 자료로 재현한다. 모의 응답은 화면과 기록에 샘플로 표기한다.
- 개발 환경에서는 두 계정과 두 작업자로 경쟁 조건을 검증한다. 실행·결과·카드·알림 건수를 각각 확인한다. DB 변경 전후의 대상 건수와 대기 조회의 실행 계획도 비교한다.
- 브라우저 및 실제 기기에서는 계정 변경, 탭 닫기, 재접속, 카드 편집, CLI 중단을 확인한다. 모델과 연결 서비스는 제공자별로 실제 응답과 전송 근거가 확인된 범위만 통과로 기록한다.
- 도입 뒤에는 직접 요청 대기 시간의 중앙값과 95백분위, 중복 실행 수, 결과 미확인 비율, 재연결 성공률, 자동 호출 횟수와 확인 가능한 비용을 추적한다. 실제 값이 쌓이기 전에는 속도 향상이나 비용 절감률을 가정하지 않는다.
- 실기기 인수 시험은 PC에서 웹 브라우저를 완전히 종료하고 120초를 넘겨 진행한다. 실제 개인 계정 전송은 별도 허용된 시험 범위에서만 수행한다. 웹훅 수신, PC 원본 표식, CLI 사용 근거, 저장 카드, 발송 메시지 ID, 휴대폰 표시를 따로 확인한다.

### 도입 판단과 중단 기준

| 판단할 시점 | 다음 단계로 갈 이유 | 기각하거나 보류할 조건 |
|---|---|---|
| 최초 개인 시연 | T15~T20과 T28 중 0단계 범위를 통과한다. 같은 탭에서 첫 초안 보존과 이어 쓰기를 확인한다. | 모델을 자동 호출하거나 사용자가 선택하지 않은 자료를 전달하면 업무 입력 기능만 끈다. |
| 서버 기록 필요 | 다른 기기에서의 결과 확인과 재연결이 중요하고 기존 인프라 여유가 있다. T01~T09와 T15를 경로별로 검증한다. | 새 고정비가 필요하거나 처리권·동기화 무결성이 확인되지 않으면 0단계 유지 |
| 트레이를 켤 때 | 1B는 규칙 조회부터, 1C는 단건 작성까지 T29~T46의 해당 범위를 검증한다. | 기기 권한 격리, 전송 범위 또는 비용 판정이 불분명하면 해당 경로를 끄고 기존 결과는 유지한다. |
| ACP·MCP 필요 | 단건 요청보다 조회와 진행 확인이 유용한 업무를 실제로 확인한다. T21·T22·T27을 통과한다. | 세션 격리 불가, 제어되지 않는 도구, 허용량 초과, 비용 확인 불가 시 해당 실행기를 해제한다. |
| 별도 CLI 필요 | 사용자가 CoffeeTide 밖에서 작업 상태를 조회할 수 있어야 한다. T23 통과 후 읽기부터 연다. | 등록된 기기나 범위 검사가 없으면 외부 접수·취소 비활성 |
| 유료·자동화 필요 | 사용자가 별도 한도를 정하고 실행 경로별 비용과 상한을 확인했다. T10~T14, T24~T26 중 해당 범위를 검증한다. | 미정산 처리 실패나 자동 대체가 발견되면 신규 유료 호출 중단 |

원격 기능은 기기·연결 한 쌍에서 먼저 켠다. 중단할 때는 원격 신규 접수와 선점을 닫고 승인·기기 세대를 폐기한다. 미확인 결과와 발송을 먼저 정리한 뒤 필요할 때만 등록을 삭제한다. 기존 0단계 CLI와 일반 대화 설정, 업무 카드는 유지한다. 서버 모델 전환은 사용자가 명시적으로 선택한다.

## 4.4 설계 결정과 남은 확인

| 결정 | 선택한 이유 | 검토한 대안 |
|---|---|---|
| 기존 CLI와 선택한 초안부터 적용 | 이미 구현된 실행·연결·취소 기능으로 이어 쓰기를 검증할 수 있다. | 모든 실행기를 ACP로 교체하면 인증·호환성·세션 비용 검증이 동시에 필요하다. |
| 개인 기본은 수동 1회 | 계속 실행되는 서비스와 자동 재시도에서 생기는 사용량을 피할 수 있다. | 이전 안의 일 5회 자동 모델 호출은 개인 기본값에서 제외했다. |
| 읽기 도구와 승인 화면 분리 | 모델이 요청과 승인을 동시에 수행하지 못하게 한다. | 기존 도구 API 전체 공개는 업무별 자료 제한을 보장할 수 없다. |
| 기존 업무 동기화 우선 | 저장된 카드는 현재 사용 경로에서 다시 열 수 있다. | 서버 작업의 영구 접수와 여러 기기 복구는 1단계에서 별도 검증한다. |
| 텔레그램과 트레이를 1단계에서 연결 | 실제 원격 사용에 필요한 서버 접수와 실행권을 재사용한다. 웹 종료와 PC 종료를 구분한다. | 웹을 계속 열어 두는 방식은 트레이만 실행하는 조건을 만족하지 못한다. |
| 기존 CLI와 정형 조회 유지 | 개인용 유료 API와 자동 호출을 추가하지 않는다. | Buzz의 실행 구조만 참고한다. `buzz-cli`와 Buzz 서버는 설치·호출 대상에서 제외한다. |

실제 계정의 추가 과금 설정과 이용 가능 범위, 운영 환경의 저장·전송 여유, 실행기별 네이티브 도구 격리는 미확인이다. 이 값들을 유리하게 추정해 기능을 켜지 않는다. 개인 기본 경로 검토를 위해 새 결제나 서비스 가입을 결정할 필요는 없다.

이 문서는 설계 제안이다. 앞선 로컬 모의 실행과 기존 제품 테스트는 현재 동작의 참고 근거다. 새 API·작업자·트레이 수신·텔레그램 전달·도구·예산 제어와 T01~T46의 합격 여부는 구현 후 따로 검증한다.

## 4.5 개발 착수 전에 막힐 지점

**첫 개발 범위로는 등록한 트레이에서 요청 한 건을 받아 정해진 조회 결과를 돌려주는 실험을 권한다.** 실제 자료 조회(1B)와 원격 CLI 작성(1C)은 아래 조건을 통과한 뒤 각각 연다. 코드에서 확인한 제약과 운영 환경에서 확인해야 할 조건을 나눴다. 제품에서 아래 실험을 실행하지는 않았다.

### 무엇부터 확인할지

| 우선순위 · 범위 | 확인한 사실과 막히는 이유 | 가장 작은 통과 시험 | 막힐 때 남길 기능 |
|---|---|---|---|
| 1 · 공통 기준본 | **작업본이 갈려 있다.** 로컬 HEAD는 추적 브랜치보다 16커밋 뒤이고 기존 변경이 27개 추적 파일에 남아 있다. `src/app/page.tsx`, `src/lib/ai/harness.ts` 양쪽에 차이가 있다. `src/lib/canvas/workCanvas.ts`와 Tauri 준비 파일은 현재 미추적이다. | 구현 기준 커밋과 필요한 미추적 파일 목록을 고정한다. 깨끗한 별도 검증본에서도 캔버스·Electron 의존성이 빠지지 않는지 확인한다. | 현재 작업 파일을 덮어쓰지 않는다. Electron 경로부터 범위를 고정한다. |
| 2 · 트레이 전체 | **기기 인증 경로가 없다.** `src/proxy.ts:89–96`은 사용자 세션이 없을 때 일반 API를 401로 막는다. `src/lib/supabase/server.ts:41–64`의 사용자 확인에는 로그인 세션이 필요하다. 웹을 닫으면 3초마다 요청을 읽는 기존 주체도 사라진다. | 브라우저를 종료하고 120초 뒤 지정 PC가 웹 쿠키 없이 자기 요청 한 건을 가져온다. 다른 기기·해제 직후·서명 재사용은 내용 반환 0건이다. | 기기 인증을 통과할 때까지 원격 조회를 닫고 기존 웹 CLI를 유지한다. |
| 3 · 접수와 실행 | **대기할 곳이 다르다.** `src/app/api/telegram/webhook/route.ts:46–58`은 작업이 끝날 때까지 기다린다. 기존 처리권을 잡고 있으면 같은 연결의 확인·취소도 `busy`가 될 수 있다. `src/lib/telegram/worker.ts:54–58`은 재진입한 진행 작업을 실패로 바꾼다. | PC를 끈 채 접수하고 같은 업데이트를 두 번 전달한다. 처리권을 기다리지 않고 상태·취소가 동작하며 접수 한 건, AI 호출 0건이어야 한다. | 수신 영수증과 새 대기열이 원자적으로 연결될 때까지 일반 경로와 실험 경로를 동시에 열지 않는다. |
| 4 · 로컬 자료 | **브라우저 권한을 트레이가 상속할 수 없다.** `src/lib/browser/localFolders.ts:77–85,382–403`은 브라우저 저장소와 권한에 의존한다. 서버 동기화 범위와 화면에 합쳐진 목록도 다르다. | 트레이에서 별도로 지정한 한 폴더와 서버 항목에 서로 다른 표식을 둔다. 허용한 표식만 조회하고 접근 실패·변경·삭제를 각각 구분한다. | ‘서버 자료만 확인’과 마지막 시각을 명시한다. PC 전용 조회는 비활성화한다. |
| 5 · 원격 작성 | **웹에서 원격 CLI를 중단시킬 수 있다.** `desktop/bridge.cjs:53–63,101–113`의 취소에는 요청 ID가 없다. `desktop/cli-ai.cjs:124–150`은 단일 실행과 전역 취소를 공유한다. | 원격 실행 중 웹 재페어링·만료·창 닫기·다른 요청 취소를 재현한다. 원격 작업은 한 번만 끝나고 해당 기기 권한 폐기 때에는 정확히 중단된다. | 웹·원격의 소유자 구분이 될 때까지 1B 규칙 조회만 연다. |
| 6 · 원격 작성 | **읽기 전용 설정만으로 허용 파일 범위를 증명할 수 없다.** `desktop/cli-ai.cjs:67–74,135–140,181`은 실행 인자와 작업 폴더를 지정한다. 자식 프로세스에 별도 환경 변수 허용 목록을 제공하지 않는다. | 실제 설치 버전에서 빈 전용 작업 폴더, 제한된 실행 환경, 허용 범위 밖의 가상 파일·도구 접근 차단과 전송 원문을 검증한다. | 격리를 확인한 제공자만 후보로 둔다. 검증 전에는 작성 경로를 열지 않는다. |
| 7 · 개인 과금 | **계정 조회와 실제 과금 확인은 다르다.** `desktop/cli-ai.cjs:208–225,271–283`은 계정 조회가 불확실해도 실행할 수 있다. `desktop/cli-account.cjs:12–30`만으로 크레딧·자동 충전까지 판정할 수 없다. | 구독·API 키·계정 변경·한도 소진·미확인의 판정을 분리한다. 금액 보장이 필요한 설정에서 불확실한 경로로 전송된 질문은 0건이어야 한다. | `/pc` 조회와 저장 결과 재공유를 유지한다. 유료 API 자동 전환과 원격 무인 추론은 차단한다. |
| 8 · 전달 복구 | **결과가 있어도 휴대폰에 도착했다고 확정할 수 없다.** `src/lib/telegram/sender.ts:8–22`는 메시지 ID를 반환하지 않는다. `vercel.json:1–9`에서 확인한 기존 예약은 일일 브리핑이다. 즉시 재개를 보장할 별도 발송 작업자는 미확인이다. | 발송 직후 응답을 끊는다. 저장 결과는 남고 자동 재전송과 모델 재호출은 0건이어야 한다. 정상일 때는 메시지 ID와 휴대폰 표시를 대조한다. | 확인되지 않은 건은 앱에 남긴다. 지연 가능성을 표시하고 수동 공유를 제공한다. |

### 별도로 검증해야 할 외부 조건

| 미확인 조건 | 확인 기준 | 실패 시 결정 |
|---|---|---|
| 실제 배포 기준 | 운영 중인 웹훅 버전과 테이블·함수, 기기 앱 버전, CLI 실행 파일과 지원 인자를 확인한다. 현재 Windows 기본 탐색 범위에 Codex와 Claude 실행 파일 후보가 모두 있다. 트레이에서 실제로 선택할 경로·버전, 로그인과 실행 성공은 미확인이다. | 기존 설치본에 원격 기능이 있다고 표시하지 않는다. 개발용 연결 한 쌍으로만 시험한다. |
| 실시간 알림 | 기기별 구독 권한과 취소, 누락 복구, 실제 프로젝트 사용량·잔여량을 측정한다. | 5분 HTTPS 조회가 허용 범위면 그 방식부터 쓴다. 둘 다 예산 밖이면 원격 수신을 끈다. |
| 개인 구독 사용 조건 | 원본 CLI를 사용자가 자기 기기에서 인증하고 직접 확인하는 범위인지 확인한다. 다른 사람의 요청을 개인 구독 자격으로 대신 처리하지 않는다. | 지원과 결제 조건이 불분명한 제공자는 제외한다. 유료 키 구매는 구현 전제에 넣지 않는다. |
| 트레이 배포 | 브라우저나 개발 서버를 열지 않은 설치본에서 운영체제 키 보관, 절전 복귀, 완전 종료, CLI 탐색, 설치 정책을 검증한다. | Electron과 Tauri를 각각 판정한다. 한 버전의 성공으로 다른 버전을 지원한다고 표시하지 않는다. |

[Codex 비대화형 실행](https://learn.chatgpt.com/docs/non-interactive-mode)은 저장된 인증을 사용할 수 있다. [Codex의 사용량과 추가 결제](https://learn.chatgpt.com/docs/pricing)는 계정별로 다시 확인한다. [Claude Code 인증과 제품 연동 조건](https://code.claude.com/docs/en/legal-and-compliance)은 사용자가 원본 CLI에 직접 로그인하는 경우와 외부 서비스가 사용자의 자격을 중계하는 경우를 구분한다. 이 설계는 개인 PC 한 대, 본인 채팅 한 개로 범위를 제한한다.

### 가장 먼저 끝낼 실험

1. **기기 연결** — 기존 Telegram 연결의 개발용 표본과 등록한 Electron 트레이 한 대를 사용한다. 브라우저를 완전히 종료하고 120초 후 기기 서명으로 본인 요청만 조회한다. 실제 폴더와 LLM은 쓰지 않는다.
2. **한 번의 왕복** — 가상 업무의 `/pc 납품 남은 일` 요청 한 건을 받아 PC에서 생성한 표식·시각만 서버로 돌려준다. 수신·처리·발송을 분리하고 동일 요청 재전달, 취소, PC 종료를 재현한다. 개발용 모의 수신·발송과 실제 본인 채팅 확인은 별개로 기록한다.
3. **자료 한 쌍** — 서버 업무 하나와 트레이에서 별도 허용한 텍스트 파일 하나를 붙인다. 중복과 누락, 권한 철회, 전송 범위를 확인한다. 여기까지 모델 호출이 없어야 한다.
4. **원격 작성** — 위 세 조건을 통과한 뒤에만 한 제공자의 단건 CLI를 연결한다. 확인 만료, 계정·작업 폴더 변경, 늦은 응답, 전달 미확인을 재현한다. 합격 전까지 기존 웹 대화만 유지한다.

이 실험은 0단계의 모든 화면이나 1A의 전체 데이터 구조를 완성하기 전에 진행할 수 있다. 실제 사용자에게 1B를 열 때는 공통 업무 식별·권한·대기열과 회신 복구가 필요하다. 초기 실험에서 제외할 범위는 ACP 세션, MCP 도구, 별도 CoffeeTide CLI 제작, 자동 감시, 유료 서버 모델이다.

## 4.6 화면별 구현 접점과 인수 기준

**착수 전에 4.5절의 작업본 고정과 트레이 왕복 실험을 먼저 확인한다.** 실험에서는 가상 업무 한 건만 사용한다. 제품 기능의 공개 순서는 4.1절을 따른다. 1B 조회가 확인될 때까지 원격 작성은 열지 않는다.

### 기존 구현을 연결할 위치

아래 위치는 2026년 12월 14일 로컬 작업본에서 확인했다. 줄 번호가 달라지면 함께 적은 컴포넌트나 함수 이름으로 다시 찾는다. 변경 후보를 뜻하며 이번에 제품 파일을 수정하지 않았다.

| 위치와 식별자 | 현재 동작 | 연결할 설계 |
|---|---|---|
| `src/app/components/canvas/WorkCanvasView.tsx:50,61–62,131–133` · `BoardEditor` | 업무를 바꾸면 편집기가 다시 생성된다. 기록과 연결 관리가 있으며 제출 직후 입력을 비운다. | 3.14절. 기존 기록을 보존한다. 상위에서 업무별 임시 입력을 관리하고 접수 확인 뒤에만 해당 입력을 비운다. |
| `src/app/components/canvas/WorkCanvasView.module.css:40–43` · `.history` | 기존 기록 폭은 220px이다. 좁은 화면에서 아래로 이동한다. | 3.13절. 에이전트 사용 시에만 공용 패널의 폭과 위치를 바꾼다. 기능을 끄면 기존 배치로 복원한다. |
| `src/app/page.tsx:3056–3062,3304–3324,4208` · `requestWorkCanvasAi`, `onRequestAi` | 업무 전용 요청을 보내고 결과를 카드에 연결한다. 호출부에서 접수 결과를 편집기에 전달하지 않는다. | 요청 ID, 선택한 발췌, 접수 결과와 원래 업무를 연결한다. 일반 대화 입력과 분리하고 전송 직전 검사를 적용한다. |
| `src/lib/canvas/workCanvas.ts:66–73,101–108` · `aiPolicy` | 보드 저장과 카드 연결 기준이 있다. 보드 자체는 AI 전송 제외다. | 서버에서 허용한 별도 출처와 판본을 확인한다. 보드 전체 정책은 유지한다. |
| `src/app/components/SettingsModal.tsx:104–112,192–201,419–421,471–473` · `initialTab` | 기본 탭과 `connections`, `ai` 패널이 있다. | 일반 진입 기본값은 유지한다. ‘권한 설정’과 ‘비용 확인’에서만 해당 탭을 지정하고 닫으면 원래 업무로 복귀한다. |
| `src/app/components/settings/ConnectionsSection.tsx:110–112` · `src/app/components/settings/TelegramConnectionCard.tsx:40–56,65–83` | 개인 채팅 연결, 확인, 해제, 상태 갱신이 있다. | Telegram 카드에 PC 모드와 등록 기기 상태를 추가한다. 개인 채팅 확인과 기기 등록 여부를 분리한다. |
| `desktop/main.cjs:81–95,271–281` · `updateMenu`, `window-all-closed` | 기존 메뉴와 창 종료 처리가 있다. | 3.17절. 창 숨김·닫기와 명시적 종료를 분리한다. 마지막 창이 사라져도 수신을 유지할 조건을 Electron에서 먼저 검증한다. |
| `desktop/bridge.cjs:53–63,190` · `reset`, `desktop/cli-ai.cjs:124–150,229–254,271–291` | 웹 연동 만료 시 취소를 호출한다. CLI 실행 자리는 하나다. | 브리지 초기화에서 자기 웹 요청만 취소하도록 소유자를 구분한다. 원격 시도와 웹 요청의 동시 실행은 막는다. |
| `src/app/api/telegram/webhook/route.ts:24–54` · `telegram_claim_event` | 기존 개인 채팅 검사와 연결, 일반 이벤트 처리가 있다. | 3.10절. 기존 본인 검사와 연결 명령을 유지한다. 일반 이벤트 선점 전에 같은 업데이트의 처리 경로를 한 번만 정한다. |
| `src/lib/telegram/worker.ts:62–71` · `src/lib/telegram/sender.ts:8–22` | 기존 결과 링크가 있고 전송 함수가 메시지 ID를 반환하지 않는다. | 기존 호출자는 유지한다. 원격 회신의 메시지 ID와 `?workRun=…` 이동 경로를 구분하고 원래 업무 접근을 재검사한다. |

### 화면 동작과 요청 계약

아래 경로는 3.5절, 3.8절, 3.12절에서 정한 계약을 화면에 대응시킨 것이다. 기존 기기 브리지와 웹훅을 제외한 새 경로는 구현 대상이다. 화면이 처리 결과를 추측해서 다음 단계로 넘어가지 않는다.

| 화면에서 한 동작 | 사용할 계약 | 응답을 화면에 반영하는 조건 |
|---|---|---|
| 담당·비용 확인 | 0단계의 `POST /pair` 응답과 `POST /ai/status` | `workInputVersion` 지원 여부와 인증 유형을 확인한다. 구형 브리지에는 새 자료를 보내지 않는다. |
| 전송 내용 확인 | `POST /api/work-context/preview` | 200이면 선택한 버전과 정책 지문을 현재 입력에 묶는다. 원본이 바뀌면 ‘자료 다시 확인’을 표시한다. |
| 0단계의 한 번 실행 | 기기 내부 `POST /ai/chat` | 기존 요청 ID로 한 번 보낸다. 별도 서버 접수번호를 표시하지 않는다. 탭에서 확인할 수 있는 결과와 카드 저장 확인을 나눈다. |
| 1A 이후 직접 요청 | `POST /api/work-runs`와 3.8절의 실행 시도 계약 | 202는 접수만 뜻한다. 같은 ID는 기존 작업을 연다. 계정·업무가 바뀌면 새 화면의 입력을 초기화하지 않는다. |
| 기록 확인·중단·다시 연결 | `GET /api/work-runs/{id}`, `POST /api/work-runs/{id}/cancel`, `POST /api/work-runs/{id}/attach` | 현재 버전과 대상 업무가 일치할 때만 바꾼다. 복구 동작은 새 실행 번호를 만들지 않는다. |
| PC 등록·교체·해제 | `POST /api/work-devices/enroll`과 3.12절의 확인·철회 계약 | 등록 제안과 완료를 나눠 표시한다. 기기가 새 세대로 인증되기 전에는 자료 조회를 허용하지 않는다. |
| 모드와 권한 변경 | `PUT /api/work-channel-bindings/{id}` | 409 충돌이면 최신 설정과 달라진 선택을 다시 보인다. 직전 화면의 허용값으로 덮어쓰지 않는다. |
| 원격 조회·승인 | 기존 `POST /api/telegram/webhook`과 기기의 `POST /api/work-device/pull`, `POST /api/work-device/runs/{id}/prepare` | 웹훅 접수와 PC 준비는 각각 별도 상태다. 준비 결과로 작성 승인을 대체하지 않는다. 원격 승인은 3.10절의 개인 채팅 검증만 받는다. |
| 저장 결과 직접 공유 | 트레이의 `POST /api/work-device/share` | 본인 저장 결과의 참조·판본과 공유 ID를 넘긴다. 입력한 채팅 ID나 임의 문구를 별도 발송하지 않는다. |

앱의 업무 요청에서 401이면 재로그인, 403이면 권한 확인, 404이면 ‘열 수 없는 업무’, 409이면 최신 자료 재확인, 429이면 한도 확인을 안내한다. 재로그인이 끝나도 요청을 자동 제출하지 않는다. 타인 자료의 존재를 오류 문구로 구분하지 않는다. 0단계는 별도 접수 응답이 없으면 결과가 확인될 때까지 처음 입력한 문구를 유지한다.

### 제품에서 확인할 화면 시험

아래 항목은 4.3절 T01~T46에 추가할 화면 판정 기준이다. 시안 조작으로 제품 연동 시험을 통과 처리하지 않는다. 화면 번호는 확인할 항목을 가리키며 구현 순서는 4.1절을 따른다.

| 화면 시험 | 시작 조건과 조작 | 합격 기준과 관련 시험 |
|---|---|---|
| UI01 · 기존 배치 | 기능을 끄고 목록·보드·캔버스와 기존 일반 대화를 연다. | 기존 입력·기록·문서 복구와 기본 설정 탭이 유지된다. T15·T28·T46 |
| UI02 · 입력 유지 | 업무 A에서 문구 작성 후 기록 전환, 업무 B 방문, A 복귀, 접수 거절을 재현한다. | A 문구만 복원되고 B에 A의 내용은 없다. 거절 시 수정 가능하다. T01·T03 |
| UI03 · 발췌 | 이전 초안과 서버 업무를 선택한다. 개인 메모와 허용하지 않은 로컬 파일에 다른 표식을 둔다. | 미리보기와 실제 실행 입력에 선택한 허용 자료만 있다. 새 판 한 장과 구본이 남는다. T16·T19·T37 |
| UI04 · 한 번 실행 | 클릭과 Enter를 겹치고 접수 응답을 끊는다. | 접수 번호 한 개와 실행 최대 한 번. 미확인 상태에서 자동 재호출이 없다. T05·T40 |
| UI05 · 과금 | 계정 미확인, 구독 잔여량 미확인, 한도 소진, 모델 호출 차단을 각각 점검한다. | 계정 미확인·소진·차단은 작성 0회. 잔여량만 모를 때 불확실성을 표시한다. 유료 전환 0회. T17·T24·T38 |
| UI06 · 카드 복구 | 원본 개정, 보드 한도 초과, 카드 삭제 후 재접속한다. | ‘결과 보기’와 ‘다시 연결’이 상태에 맞게 보인다. 중복 카드와 삭제 카드 재생성 0건. T08·T09·T20 |
| UI07 · 기존 채팅 | 기존 개인 채팅만 연결한 계정에서 PC 명령을 보내고 PC 모드로 전환한다. | 전환 전 PC 접근 0건. 전환 뒤 모호한 문장과 일시 중지에서 서버 모델 대체 0회. T31·T46 |
| UI08 · PC 등록 | 번호 불일치, PC 교체, 이전 기기 재접속, 계정 전환을 재현한다. | 잘못된 기기와 구세대 요청에 자료 노출 0건. 확인 전 새 기기 권한은 꺼져 있다. T32·T34·T43 |
| UI09 · 트레이 단독 | 웹을 닫고 바리스타를 숨긴 뒤 120초를 넘겨 조회한다. 웹 페어링도 재발급한다. | 이후 조회 주기 안에 본인 자료의 허용 건수만 온다. 원격 작업 오취소와 조회 시 모델 호출 0회. T29·T35·T39 |
| UI10 · 범위 축소 | 폴더 권한을 끄고 조회한다. 원격 승인 대기 중 같은 권한을 철회한다. | 일부 조회와 확인 불가를 구분한다. 철회한 자료로 실행·회신하지 않는다. T04·T36·T37 |
| UI11 · 저장과 공유 | 3.15절 저장·요약 네 조합으로 같은 작성 요청을 각각 보낸다. | 두 항목을 모두 끄면 실행 0회. 나머지는 확인 후 최대 한 번. 저장을 끄면 카드와 원문 링크가 없다. T30·T37·T42 |
| UI12 · 승인 기한 | 확인 만료와 중복 승인, 119초째 승인, 전체 기한이 임박한 기기 복귀를 재현한다. | 늦은 승인은 실행 0회. 유효한 승인은 남은 준비 기한 안에서만 한 번 시작한다. T30·T33 |
| UI13 · 직접 공유 | 캔버스와 트레이에서 같은 공유를 연속 제출하고 발송 직후 응답을 차단한다. | 같은 ID는 한 번만 접수한다. ‘전달 미확인’에서 자동 재발송과 모델 호출은 0회다. T41·T44 |
| UI14 · 종료와 복귀 | 수신 중지, 절전, 창 숨김, 앱 종료를 각각 실행하고 다시 연결한다. | 각 상태가 실제 수신 가능 여부와 일치한다. 만료 요청 부활과 다른 시도의 취소가 없다. T33·T35·T40 |
| UI15 · 화면 접근성 | 320·390·768·1024·1440px과 200% 확대, 노트·다크, 키보드와 한글 입력을 확인한다. | 화면 밖 필수 동작 0개. 초점 복귀, 상태 안내, 중복 제출 방지와 카드 위치 보존을 확인한다. 시각 회귀 추가 시험 |

### 검증 기록을 남기는 기준

같은 가상 업무로 변경 전후 화면을 비교한다. 시안의 샘플, 제품의 로컬 모의 실행, 설치한 PC의 트레이 단독 실행, 실제 본인 텔레그램의 수신, 실제 CLI 호출 여부를 구분한다. 각 시험에는 사용한 버전과 권한, 예상·실제 표시, 요청·실행·카드·발송 건수, 미확인 항목을 남긴다. 실제 계정 표식, 개인 메시지, 기기 확인값과 비밀값은 가린다.

제품 개발은 별도 착수 지시 후 시작한다. 이 문서의 화면과 그림은 개발·검증 기준으로 사용할 제안이며 실제 연동 완료 증거는 아니다.
