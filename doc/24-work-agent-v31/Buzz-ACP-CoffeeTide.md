# Buzz는 외부 AI 에이전트를 어떻게 연결하는가

2026-12-14 · Buzz 데스크톱 v1.0.17 · CoffeeTide Windows 로컬 작업본

**CoffeeTide가 Claude Code나 Codex를 실행하는 부분에 대응하는 것은 Buzz의 하네스다.** 하네스는 앱이 에이전트를 시작하고 요청과 응답을 주고받는 연결 코드다. Buzz는 에이전트가 대화를 이어가는 통로와 에이전트가 Buzz에 다시 접근하는 통로를 구분한다. [Buzz 기능표](https://github.com/block/buzz/blob/5414efb66c52207190a30f359cfc2a3b98f5c9f6/README.md#L110-L119)에서 한 줄로 소개한 두 기능의 호출 방향이 서로 다르다.

## 1. 한 번의 질문이 답변으로 돌아오기까지

가령 사용자가 스레드에 “지난 납품 일정 논의를 찾아 변경점만 답해 줘”라고 요청했다고 가정한다. 아래 그림은 범용 ACP 에이전트가 검색 후 답하는 경우다. 모델이 검색 도구를 선택하는지는 요청과 실행기에 따라 달라진다.

```mermaid
flowchart LR
    Chat(["<b>Buzz 스레드</b><br/><small>멘션과 답글</small>"])
    Host(["<b>데스크톱 앱</b><br/><small>요청 권한과 대화 선택</small>"])
    Agent(["<b>외부 에이전트</b><br/><small>예시 OpenCode</small>"])
    Llm(["<b>모델</b><br/><small>실행기에서 인증</small>"])
    Tools(["<b>Buzz MCP 도구</b><br/><small>검색과 게시</small>"])
    Relay(["<b>Buzz 릴레이</b><br/><small>이벤트 수신과 전달</small>"])
    Cli(["<b>별도 buzz CLI</b><br/><small>터미널과 자동화</small>"])
    Chat ==>|멘션 전달| Host
    Host ==>|ACP 세션과 질문| Agent
    Agent -->|추론 요청| Llm
    Llm -->|응답| Agent
    Agent ==>|HTTP MCP| Tools
    Tools ==>|앱에서 서명 후 게시| Relay
    Cli -->|서명한 이벤트| Relay
    Relay -.->|답글 전달| Chat
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Host,Agent core
    class Chat,Llm,Relay context
    class Tools point
    class Cli muted
```

| 구분 | 호출 방향 | 실제 동작 |
|---|---|---|
| 🔵 핵심 `ACP` | Buzz → 에이전트 | Agent Client Protocol로 대화 세션을 열고 질문을 보낸다. 진행 상황을 받고 취소할 수 있다. [표준의 요청과 알림](https://agentclientprotocol.com/protocol/v1/prompt-turn) |
| 🟡 분기 `MCP` | 에이전트 → Buzz | Model Context Protocol로 `read`, `search`, `send` 같은 도구를 부른다. [도구 목록](https://github.com/block/buzz-app/blob/v1.0.17/src/buzz-mcp/tools.ts#L258-L350) |
| ⚫ 참조 `relay` | 앱 → 릴레이 → 대화 | 앱이 에이전트의 키로 게시물에 서명한다. 릴레이에 전달한 결과가 대화에 표시된다. [앱의 서명과 전송](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/app_agents.rs#L1049-L1075) |
| ⚪ 별도 `buzz-cli` | 명령 실행자 → 릴레이 | 터미널이나 자동화 프로그램에서 Buzz를 조작한다. 에이전트도 실행 권한과 인증이 있으면 이 명령을 사용할 수 있다. [CLI 용도](https://github.com/block/buzz/blob/5414efb66c52207190a30f359cfc2a3b98f5c9f6/README.md#L176-L180) |

### 연결 방식이 실행기마다 다르다

서버 소개에서는 Goose·Codex·Claude Code를 함께 표시한다. 데스크톱 소스는 실행기별로 서로 다른 통신 코드를 둔다.

| Buzz에서 선택한 실행기 | 실제 연결 방식 | 근거 |
|---|---|---|
| 범용 ACP agent | 사용자가 확인한 실행 파일과 인자. 예시는 `opencode acp`다. | [시작](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/harness.ts#L52-L80) · [프리셋](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/presets.ts#L1-L88) |
| Goose | `goose-acp`에 Goose 전용 설정을 더해 공통 `AcpProcess`를 사용한다. | [goose.ts](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/goose/goose.ts#L460-L496) |
| Codex | `app-server`를 열고 `thread/start`, `thread/resume`, `turn/start`를 호출한다. | [rpc.ts](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/rpc.ts#L86-L95) · [대화 시작](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/runtime.ts#L3505-L3528) · [재개](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/codex/runtime.ts#L1236-L1250) |
| Claude Code | `claude`의 입력과 출력을 `stream-json`으로 연결한다. Buzz 도구는 SDK 방식으로 등록한다. | [claude.ts](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/claude-code/claude.ts#L397-L406) · [도구 등록](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/claude-code/claude.ts#L449-L467) |

## 2. 범용 ACP 하네스에서 처리하는 일

| 단계 | 확인한 구현 | 소스 |
|---|---|---|
| 1. 사용 설정 | 범용 ACP 플러그인은 기본값이 꺼짐이다. Tauri 데스크톱에서만 등록한다. 사용자가 외부 에이전트를 설치하고 로그인한다. | [기본값](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/index.ts#L282-L288) · [등록](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/index.ts#L21-L38) · [설정 순서](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/README.md#L5-L11) |
| 2. 명령 확인 | 실행 파일·인자·환경 변수·작업 폴더를 정해진 순서로 묶어 SHA-256 값을 계산한다. 확인한 값과 달라지면 실행을 거부한다. | [config.ts](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/config.ts#L151-L207) |
| 3. 실행 주체 확인 | 멘션이 소유자의 요청인지, 위임된 워크플로의 요청인지 판정한다. 허용된 대화에서 에이전트별 실행 프로세스를 재사용한다. | [멘션](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L473-L499) · [프로세스](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/harness.ts#L92-L150) |
| 4. 기능 협상 | 표준 입출력으로 줄 단위 JSON-RPC 2.0을 읽고 쓴다. `initialize`에서 HTTP MCP 지원을 확인한다. 지원하지 않으면 시작을 중단한다. | [초기화](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L249-L285) · [송수신](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L703-L755) |
| 5. 대화 선택 | 기본값은 스레드별 세션이다. 보통 채널 ID와 루트 메시지 ID를 함께 쓴다. 채널 단위 설정이나 DM은 채널 ID를 쓴다. 답글 위치는 별도로 정한다. | [기본값](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/config.ts#L32-L43) · [세션 키](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L184-L196) · [답글 위치](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L521-L544) |
| 6. 새 세션 또는 재개 | 새 세션에 작업 폴더·도구 주소·지침·핵심 기억을 제공한다. 저장된 상태가 맞고 실행기가 지원하면 `session/resume` 또는 `session/load`를 사용한다. | [시작 정보](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L1021-L1046) · [재개 판정](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/agent-sessions.ts#L1789-L1818) · [프로토콜 선택](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L346-L360) |
| 7. 질문 전달 | 현재 요청과 아직 보지 않은 대화 내용을 구성한다. `session/prompt`로 보내고 `session/update`를 받는다. 진행 중 추가 요청은 다음 차례로 넘긴다. | [대화 구성](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L906-L949) · [질문](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/session.ts#L737-L748) · [업데이트](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/session.ts#L372-L410) · [대기 동작](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/README.md#L22-L29) |
| 8. 결과 게시 | 에이전트가 `send`를 호출하면 앱이 기본 답글 위치를 채운다. 성공한 상위 세션의 `final: true` 게시를 완료 신호로 사용한다. | [게시 지침](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/sections/tools.md#L1) · [답글 처리](https://github.com/block/buzz-app/blob/v1.0.17/src/buzz-mcp/tools.ts#L852-L875) · [완료 판정](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L823-L839) |

세션 ID와 어디까지 대화를 전달했는지는 기기에 남는다. 다른 기기에서 같은 세션을 자동 재개한다고 가정할 수 없다. 지침이나 도구 구성이 달라져 저장 당시 조건과 맞지 않으면 새 세션을 연다. [저장 위치](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/sessions.ts#L1-L25) · [비교 대상](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L156-L182) · [재개 후 새 세션 처리](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/agent-sessions.ts#L1685-L1700)

### 실행 권한과 도구 권한

- Buzz는 범용 ACP 프로세스에서 Buzz 개인 키 관련 환경 변수를 제거한다. 대신 기기 내부에서만 접속할 수 있는 HTTP MCP 주소와 인증 정보를 세션에 전달한다. [환경 변수](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L57-L63) · [로컬 서버](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/host_mcp.rs#L1-L22) · [세션별 전달](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L369-L387)
- 범용 ACP의 실제 작업 중 권한 요청에는 `allow_once`를 우선 선택한다. 허용 선택지 중 `allow_always`만 있으면 그것을 자동 선택한다. 연결 점검과 이력 조회에서는 거절한다. [범용 설정](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/harness.ts#L38-L49) · [요청 처리](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/process.ts#L768-L792) · [선택 순서](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agent-harness/acp/steps.ts#L62-L77) · [검사 시나리오](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/harness.test.ts#L89-L125)
- 별도 보호 정책을 요구하는 에이전트는 범용 ACP가 그 정책을 지원하지 않아 실행을 막는다. [등록 정보](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/index.ts#L67-L78) · [실행 전 검사](https://github.com/block/buzz-app/blob/v1.0.17/src/features/agents/runner.ts#L1272-L1283)

따라서 실행 파일을 한 번 확인하는 절차만으로 메일 발송이나 일정 변경을 건별로 승인받을 수는 없다. CoffeeTide에 응용한다면 업무 변경 승인은 도구가 실제 작업을 수행하는 지점에서 따로 확인해야 한다.

## 3. buzz-cli가 맡는 일

Rust 패키지 이름은 `buzz-cli`이고 실행 명령은 `buzz`다. Windows용으로는 `buzz.exe`를 묶는다. [패키지 정의](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/Cargo.toml#L1-L23) · [빌드 스크립트](https://github.com/block/buzz-app/blob/v1.0.17/scripts/build-buzz-cli.mjs#L46-L89)

| 사례 | 실행 결과와 한계 |
|---|---|
| `buzz messages send` | 채널·스레드·멘션으로 메시지 이벤트를 만들고 서명해 릴레이의 `POST /events`로 보낸다. 반환값은 게시 결과다. [메시지 처리](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/src/commands/messages.rs#L1427-L1466) · [HTTP 전송](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/src/client.rs#L1321-L1350) |
| `buzz agents draft-update` | 실행기·제공자·모델을 포함한 설정 초안을 소유자에게 보낸다. 응답에는 `saved: false`가 들어간다. [소유자 검토](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/src/commands/agents.rs#L47-L87) |
| 범용 ACP의 `send` | 앱의 `respond`가 `tools/call`을 처리하고 `agent.publish`를 호출한다. 이 경로에는 `buzz.exe`를 실행하는 단계가 없다. [호출부](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L991-L1008) · [MCP 분기](https://github.com/block/buzz-app/blob/v1.0.17/src/buzz-mcp/rpc.ts#L56-L88) · [게시](https://github.com/block/buzz-app/blob/v1.0.17/src/buzz-mcp/app-client.ts#L79-L90) |

별도의 CLI는 실행 환경에 따라 직접 지정한 키 또는 데스크톱에 위임한 서명을 쓴다. 조사한 버전에서 데스크톱 서명 위임은 Unix 계열 경로다. Windows에도 CLI 파일이 포함된다는 사실만으로 같은 방식의 로그인 연동을 기대하기는 어렵다. [인증 선택](https://github.com/block/buzz/blob/1d7cca83ec9a47de980c213c23489cd999549769/crates/buzz-cli/src/credentials.rs#L70-L89) · [Windows 처리](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/src/credential_service/mod.rs#L252-L268)

## 4. CoffeeTide와 비교

아래 경로는 CoffeeTide 저장소 루트를 기준으로 한다. 바리스타의 일반 대화와 업무 캔버스의 AI 요청을 구분했다.

| 비교 항목 | CoffeeTide 로컬 코드 | Buzz에서 비교할 부분 |
|---|---|---|
| 바리스타 성격과 지침 | `src/lib/ai/harness.ts:312–360`에서 역할과 말투, 응답 모드를 문장으로 구성한다. | 새 세션의 시스템 지침과 핵심 기억 |
| 서버 기본 AI | `src/app/page.tsx:3145–3154`에서 업무와 대화를 보낸다. `src/app/api/copilot/route.ts:485–514`에서 근거를 선별하고 `src/lib/ai/copilotService.ts:7–20`에서 Gemini 또는 Kanana를 선택한다. | 실행기 안에서 모델을 선택하고 호출하는 부분 |
| 터미널 AI | `src/app/page.tsx:3045–3070`에서 별도로 분기한다. `src/lib/ai/desktopAi.ts:137–164`에서 질문과 최근 메시지 최대 8개를 구성해 `/ai/chat`으로 보낸다. | 앱이 로컬 실행기에 대화를 맡기는 부분 |
| 프로세스와 답변 | `desktop/bridge.cjs:95–113,149–158`에서 페어링을 검사한다. `desktop/cli-ai.cjs:67–103,181–204,271–283`에서 요청마다 CLI를 실행해 최종 답변을 추출한다. | Buzz는 세션과 진행 알림, 에이전트가 호출할 도구를 함께 관리한다. |
| 모델·계정 확인 | `desktop/cli-ai.cjs:208–246`의 Codex `app-server`와 Claude SDK는 메타데이터 조회에 쓰인다. | Buzz 내장 Codex는 대화 실행에도 `app-server`를 사용한다. |
| 실패 | 터미널 AI는 오류를 반환하고 종료한다. 서버 기본 AI만 별도 조건에 따라 브라우저 모델 보완을 시도한다. `src/app/page.tsx:3065–3070,3226–3243,3261–3273` | 범용 ACP는 로그인 오류가 나면 다음 메시지에서 새 프로세스를 사용한다. [인증 실패 처리](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.ts#L647-L666) |

CoffeeTide의 Claude Code는 `-p`와 `--no-session-persistence`를 사용하고 도구를 제한한다. Codex는 `exec --json`에 `--ephemeral`과 `--sandbox read-only`를 붙인다. 이 명령에서 CoffeeTide가 업무 조회 도구를 MCP로 전달하는 동작은 확인되지 않았다.

### 같은 업무에 두 번째 요청을 하면

합성 업무 A와 B를 만들었다. 로컬 `src/app/page.tsx`에서 `askCopilot`과 `requestWorkCanvasAi` 함수를 추출해 실행했다. 실제 프롬프트 생성 함수와 캔버스 카드 함수를 사용했다. 화면 상태는 메모리에서 흉내 냈고 HTTP 요청은 전송 전에 가로채 모의 응답을 반환했다.

| 관찰 항목 | 결과 |
|---|---|
| 일반 터미널 대화 | 준비한 메시지 12개 중 최근 8개를 보냈다. |
| 업무 A 첫 요청 | 업무 제목과 입력한 요청 문구를 포함했다. 대화 이력은 0개였다. |
| 업무 A 두 번째 요청 | 이력은 다시 0개였다. 첫 요청과 첫 초안, 업무 본문, 참조 카드 내용이 들어가지 않았다. |
| 모의 응답을 받은 뒤 | 업무 A에 결과 문서 2장이 추가됐다. 업무 B에 추가된 문서는 0장이었다. |

`src/app/page.tsx:3304–3324`는 `taskId`로 결과를 저장할 캔버스를 찾는다. `isolatedHistory: true`를 지정하고 별도 이력을 넘기지 않아 `src/app/page.tsx:3031–3039`에서 빈 이력을 쓴다. 터미널 경로는 `contextItems`를 전송하는 서버 호출 전에 반환한다. 따라서 “첫 초안에서 날짜만 바꿔 줘”라고 요청하면 이전 초안을 별도로 제공해야 하는 구조다.

**CoffeeTide에서 먼저 검토할 부분은 이전 초안을 어떻게 다시 전달할지다.** 사용자 식별자와 기존 `taskId`를 함께 사용해 대화를 구분하고, 사용자가 선택한 이전 초안만 다음 질문에 포함하면 단건 실행 방식으로도 이 사례를 처리할 수 있다. 대화 재개·실시간 진행·필요할 때 자료를 찾아보는 기능까지 필요할 때는 하네스와 읽기 전용 업무 도구를 함께 검토할 가치가 있다. 외부 프로그램에서도 CoffeeTide를 조작할 필요가 생기면 별도 CLI가 유용하다.

## 5. 확인 범위

| 대상 | 기준과 검증 수준 |
|---|---|
| Buzz 데스크톱 | [정식 릴리스 v1.0.17](https://github.com/block/buzz-app/releases/tag/v1.0.17)과 태그 커밋 `f8ef7bd`를 확인했다. [설정 파일](https://github.com/block/buzz-app/blob/v1.0.17/src-tauri/Cargo.toml#L48)에서 CLI 커밋 `1d7cca8`을 확인했다. 앞선 서버 조사 표본은 `5414efb`다. |
| ACP 호환성 | [프리셋 8개](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/presets.ts#L1-L88)가 모두 `verified: false`다. [연결 확인](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/harness.ts#L205-L239) 결과만으로 실제 모델 응답을 판정할 수 없다. [호출](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.test.ts#L321-L348), [재개](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.test.ts#L1255-L1264), [답글 위치](https://github.com/block/buzz-app/blob/v1.0.17/src/bundled/acp/runtime.test.ts#L1540-L1565) 테스트 정의를 읽었다. Buzz 자체 테스트와 설치본은 실행하지 않았다. |
| CoffeeTide | `fix/copilot-evidence-context`의 `a9cd73b`와 기존 미커밋 변경을 포함한다. 이 브랜치는 로컬 원격 추적 참조 `03a117e`보다 16커밋 뒤다. 저장된 `origin/main`에서도 단건 실행 옵션과 질문 호출부를 확인했다. |
| 로컬 검증 | Node 테스트 `bridge.node.cjs`·`cli-ai.node.cjs`·`cli-models.node.cjs` 29건과 Vitest `desktopAi.test.ts`·`harness.test.ts`·`copilotService.test.ts` 20건이 통과했다. 위 캔버스 모의 재현은 별도로 수행했다. |
| 미확인 | 실제 사용자 인증, 외부 모델 추론, Buzz 게시, 설치된 데스크톱과 웹 화면을 연결한 종단 간 실행, CoffeeTide 운영 배포본은 확인하지 않았다. 제품 코드를 바꾸거나 배포하지 않았다. |
