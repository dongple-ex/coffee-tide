# CoffeeTide 업무 에이전트 3.1판 · Linux 개발 인계

2026-12-15 · Windows PC에서 Linux PC로 전달 · `dongple-ex/coffee-tide` · `feat/work-agent-v31`

**다음 작업은 1B의 실제 텔레그램 연동 검증이다.** 웹을 닫고 120초가 지난 뒤 Windows Tauri 0.1.3이 다음 5분 주기에 서명 회신하는 것을 로컬에서 확인했다. 실제 개인 채팅으로 보내는 단계는 남았다. 운영에 배포하지 않았다.

| 기준 | 읽을 자료 |
|---|---|
| 구현 | `3e48243cd2e4b30db15104c6b3018a3667b75271` · [PR #3](https://github.com/dongple-ex/coffee-tide/pull/3)의 `4220f7af4849aac586381d5ddb9b0c1ff2e2d463`에서 시작 |
| 현재 동작·검증 | [VALIDATION.md](VALIDATION.md) · 실행 결과, 비용 한도, 시험 방법, 남은 확인 |
| 확정 설계 | [CoffeeTide-Work-Agent-v3.1-SPEC.md](CoffeeTide-Work-Agent-v3.1-SPEC.md) · 3.9~3.12절, 3.15~3.17절, 4.1절, 4.3절, 4.5~4.6절 |
| UI 보충 | [3판 상세 설계](CoffeeTide-Work-Agent-v3-SPEC.md)와 [모의 화면](CoffeeTide-UI-v3.html) · 시안에는 미구현 단계도 포함 |

확정본의 판정표와 ‘기존 동작’은 PR #3을 조사한 시점의 기록이다. 이번 인계 시점의 구현 여부는 아래 표와 소스에서 확인한다. [이전 업무 캔버스 설계](../23-work-canvas-editor/STAGES-1-3.md)의 단계 번호와 통합 설계의 단계 번호가 다르다. 이번 기준은 통합 3.1판이다.

## 단계별 현황

| 단계 | 현재 상태 | 다음 확인 |
|---|---|---|
| 선행 검증 | 서버·기기 실행을 분리했다. | [기준 기록](../../workspace/2026-12/2026-12-15/work-agent-preflight/README.md)에서 4.5절 조건을 확인한다. |
| 0 · 단건 CLI | 업무 캔버스에서 기존 구독 CLI를 사용한다. 선택한 초안을 보존하고 수정본을 저장한다. | 계정 조회와 실제 모델 작성의 증거를 분리한다. |
| 1A · 등록 PC 실행 | PC 키, 등록 세대, 서명, 실행권, 작업함과 원래 보드 연결을 구현했다. | Linux에서는 공통 로직과 DB를 검증한다. 실제 PC 승인창은 Windows에서 확인한다. |
| 1B · 트레이 조회·회신 | 개인 채팅의 규칙 조회와 저장 상태 공유를 구현했다. 전송은 모의 검증했다. | 기존 연결을 유지한 실연동 검증이 우선이다. |
| 1C · 원격 작성 | 설계 단계다. `/pcai`와 `/pcok`로 작성할 수 없다. | 1B의 실연동을 확인한 뒤 사용자 승인 범위를 정한다. |
| 2·3 · 기억·검토·변경 통지 | PR #3의 기반을 보존했다. | PC 근거와 공개 권한 보강은 후속 작업이다. |
| 4와 선택 확장 | 예약·자동 작성은 보류했다. ACP·MCP·외부 명령도 선택 사항이다. | Buzz CLI와 추가 유료 API를 도입하지 않는다. |

## 개발 환경을 이어받는 방법

기존 저장소가 있으면 `git status --short --branch`와 원격을 먼저 확인한다. 변경이 있으면 그대로 보존한다. 깨끗한 새 디렉터리에서 시작할 경우의 명령은 다음과 같다.

```bash
git clone --single-branch --branch feat/work-agent-v31 https://github.com/dongple-ex/coffee-tide.git
cd coffee-tide
git merge-base --is-ancestor 3e48243cd2e4b30db15104c6b3018a3667b75271 HEAD
git status --short --branch
```

저장소의 [AGENTS.md](../../AGENTS.md)를 따른다. 루트 의존성 설치 후 코드 변경 전에 `node_modules/next/dist/docs/`에서 해당 Next.js 규칙을 읽는다. Linux에서는 루트 웹 프로젝트와 공통 Node 테스트부터 실행한다. `desktop/package.json`은 Windows x64용 Tauri CLI를 직접 요구하므로 Linux에서 `npm run desktop:install`을 기본 절차로 실행하지 않는다.

## 실연동 검증에서 지킬 경계

1. 기존 개인 봇의 연결 여부, 현재 요청 처리 환경과 별도 비용이 없는 시험 경로부터 확인한다. 운영에 설치된 버전은 이번 인계에서 확인하지 않았다. 토큰, 사용자 ID, 채팅 ID, 웹훅 주소와 응답 원문을 출력하지 않는다.
2. 기존 웹훅 교체·삭제, 다른 수신기의 업데이트 소비, 기존 채팅 해제, 운영 계정의 PC 재등록은 수행하지 않는다. 별도 시험 봇과 격리한 수신 환경이 이미 있는지 먼저 확인한다. 기존 봇의 운영 경로만 사용 가능하면 사용자에게 영향을 설명하고 기다린다.
3. 별도 비용이 없는 범위에서 모의 시험을 먼저 실행한다. 실제 개인 채팅 발송은 대상과 문구를 사용자와 확인한 뒤 진행한다. 실제 검증 시에는 한 번의 요청에 한 번만 회신하는지와 PC 중지·철회 시 차단을 점검한다. 전송 수락과 사용자 열람을 구분한다.
4. 운영 변경이 필요하면 대상 브랜치와 서버, 적용할 마이그레이션, 계정 허용 범위, 기존 봇과 비용에 미치는 영향, 검증·복구 방법을 먼저 설명한다. 운영 배포와 main 병합, 보안 설정 변경은 승인되지 않았다.

기존 CLI 경로, 추가 청구 차단과 PC 단건 승인을 유지한다. 계정 정보와 기기 키, Windows 프로필은 인계하지 않는다. Linux의 별도 기기를 사용자 PC로 등록하지 않는다.

## 전달 현황

| 순서 | 번호 | 보낼 곳 | 선행 조건 | 응답 처리 |
|---|---|---|---|---|
| 1 | CT31-P1 | Linux PC · Codex | `origin/feat/work-agent-v31` 확인 | Windows PC · Codex(지금 세션)에서 결과와 미확인 항목을 구분한다. |

#### CT31-P1 · Linux PC · Codex

```text
[CT31-P1 → Linux PC · Codex] 이 환경이 Linux PC · Codex가 아니면 실행하지 말고 멈춰줘.

dongple-ex/coffee-tide의 feat/work-agent-v31 브랜치를 받아줘. 기존 변경은 보존하고 구현 커밋 3e48243cd2e4이 포함됐는지 확인해줘.
doc/24-work-agent-v31/HANDOFF.md와 VALIDATION.md를 먼저 읽고 통합 설계 3.1판의 1B 텔레그램 실연동 검증을 이어가줘.
먼저 Linux에서 공통 시험과 임시 DB 검증을 실행해줘. 기존 봇 연결과 운영 웹훅을 보존하면서 추가 비용 없이 검증할 수 있는 범위를 확인해줘.
기존 CLI와 Claude Max·Codex의 구독 검사·단건 승인을 유지해줘. 운영 변경이 필요하면 범위·영향·검증·복구 방법을 먼저 보고해줘. 실제 메시지 발송, 모델 실행, 보안 설정 변경, 운영 반영과 main 병합은 진행하지 마.
실제 검증과 모의 시험을 구분하고 Windows에서 확인할 항목을 알려줘.

보고는 [CT31-P1 응답 · Linux PC · Codex]로 시작하고 [CT31-P1 응답 끝]으로 마쳐줘.
```
