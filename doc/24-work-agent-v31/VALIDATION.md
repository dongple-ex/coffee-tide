# CoffeeTide 3.1판 · 검증 기록과 재현 방법

2026-12-15 · 구현 커밋 `3e48243cd2e4b30db15104c6b3018a3667b75271` · [Linux 인계](HANDOFF.md) · [확정 설계 3.1판](CoffeeTide-Work-Agent-v3.1-SPEC.md)

## 1. 인계 시점에 적용한 결정

| 항목 | 구현과 경계 | 근거 |
|---|---|---|
| 데스크톱 | Windows Tauri 0.1.3의 실행 파일을 유지하고 동봉하는 Node 보조 프로세스에 1A와 1B를 연결했다. Rust 호스트를 새로 빌드하지 않았다. | [준비 스크립트](../../desktop/prepare-tauri.cjs), [런타임](../../desktop/tauri-runtime.cjs), [설명서](../../desktop/README.md) |
| 개인 CLI | 기존 Codex와 Claude Max를 재사용한다. 구독과 허용 모델, 잔여량, 결제 경로 및 추가 사용 가능 여부를 검사한다. API 키 우선이나 유료 크레딧 전환 등 차단 조건은 직접 확인으로 풀 수 없다. | [과금 판정](../../desktop/cli-billing.cjs), [Claude Max 검사](../../desktop/claude-max.cjs) |
| PC 확인 | 다른 조건이 충족된 상태에서 자동 충전 여부만 `reload_unverified` 또는 `claude_reload_unverified`이면 본인이 해당 서비스에서 꺼짐을 확인하고 PC에서 그 요청 한 건만 승인한다. 등록은 작성 승인이 아니다. | [업무 CLI](../../desktop/work-cli.cjs), [승인창과 키 보호](../../desktop/tauri-work.ps1) |
| 기기 인증 | Windows 사용자의 DPAPI로 키를 보관한다. 기기 세대와 Ed25519 서명을 검증한다. 브라우저의 세션과 별도로 일회 난수와 기기 자격을 사용한다. | [PC 서명](../../desktop/work-device.cjs), [서버 인증](../../src/lib/work/deviceIdentity.ts), [실행권](../../src/lib/work/deviceRuns.ts) |
| 1B 조회 | 기본 업무 하나, 지정 PC 한 대, 직접 고른 UTF-8 Markdown 또는 TXT 파일 한 개를 사용한다. 서버는 설정 때 고른 업무의 허용된 외부 공유 가능 참고 자료를 최대 20개까지 다시 확인한다. | [수신기](../../desktop/work-channel.cjs), [채널 DB](../../supabase/migrations/20261222_work_channel.sql) |
| 회신 | 개인 채팅의 업데이트를 한 번만 접수한다. 조회는 미완료·완료 건수나 최종 변경 시각만 보낸다. 직접 공유는 이 PC가 작성해 보드에 연결한 최신 유효 초안의 저장 상태와 시각으로 한정한다. 본문과 링크를 제외한다. | [웹훅](../../src/app/api/telegram/webhook/route.ts), [채널 처리](../../src/lib/work/channel.ts), [발송](../../src/lib/telegram/sender.ts) |
| 조작 | 설정에서 기본 업무·별칭·범위를 지정한다. 직접 공유는 작업함과 보조 트레이에서 같은 PC 확인창을 거친다. | [Telegram 설정](../../src/app/components/settings/TelegramPcSettings.tsx), [공유](../../src/app/components/canvas/WorkChannelShare.tsx) |

## 2. 비용과 동작 조건

실제 환경의 설정값은 저장소에 포함하지 않는다. `WORK_CANVAS_USERS`, `WORK_CLI_USERS`에 이미 허용된 계정도 채널 수신에는 별도 `WORK_CHANNEL_USERS`와 유효한 `WORK_CHANNEL_MONTHLY_LIMIT`이 필요하다. 실제 Telegram 설정과 인증 비밀값은 기존 서버에서만 관리한다.

- 원격 수신은 기본으로 꺼져 있다. 추가 비용 없이 사용할 수 있는 범위를 확인하지 못하면 자동 통신 한도를 임의로 설정하지 않는다. 제한은 UTC 월 기준으로 관리한다.
- 30일 가상 시험에서 5분 주기 조회 8,640회와 인증 8,640회가 발생했다. 업무·회신·재접속 비용은 별도다. 이 시험은 서비스 제공자의 무료 허용량을 입증하지 않는다.
- `/pc 납품 남은 일`, `/pc 납품 완료 건수`, `/pc 납품 최종 변경 시각`에서 ‘납품’은 예시 별칭이다. 일반 질문과 기존 서버 대화는 사용자가 선택한 모드에서 구분한다. PC 모드를 중지해도 일반 AI로 전환하지 않는다.
- `/pcstatus`는 최근 응답을 보여 준다. `/pccancel`은 대기 중인 조회를 취소한다. 이미 발송한 메시지를 회수하지 않는다. PC 종료·절전 중에는 파일을 새로 읽을 수 없다.
- Telegram이 응답과 함께 전송을 명확히 거부한 429 오류에서만 지정된 대기 시간과 기한을 확인하고 한 번 더 시도한다. `delivery_unknown`은 자동 재전송하지 않는다. 조회와 공유에 모델을 사용하지 않는다.

## 3. 확인한 결과와 한계

| 검사 | Windows에서 확인한 결과 |
|---|---|
| 구독 정보 | 두 실제 CLI에서 로그인과 구독 경로, 잔여 사용량을 확인했다. 자동 충전 꺼짐을 추정하지 않았다. 실제 계정에 작성 승인을 내리거나 청구 내역을 확인하지 않았다. |
| 1A 저장과 복구 | 모의 CLI 2건과 임시 PostgreSQL을 사용했다. 저장 응답을 한 번 누락시켜도 원래 보드에 새 카드가 두 장만 연결됐다. |
| Tauri 앱 | 실제 Tauri 0.1.3 시험 프로필에서 브라우저를 종료하고 앱을 숨겼다. 종료 120초 이후 웹 인증은 401로 거절됐으며 다음 5분 주기에 별도 기기 서명으로 회신했다. 수신 서버는 로컬 모의 서버였다. |
| 파일 집계 | 직접 선택한 합성 파일에서 미완료 2건과 변경 시각을 확인했다. Git 인계 직전 소수 밀리초 처리 차이를 재현하고 열린 파일의 표준 시각을 사용하도록 보정했다. 수정 후 파일 선택과 집계를 재검증했다. 5분 대기 시험은 보정 전 기록이다. |
| 서버·채널 | 로컬 웹훅과 임시 PostgreSQL 19에서 중복 접수, 철회, 한도, 상태 요청이 몰린 뒤 취소, 전송 응답 유실, 정상 서버 답장 복귀, 롤백을 점검했다. 전송 API와 사용자 로그인은 모의 처리했다. |
| 자동 시험 | 커밋 직전 데스크톱 163건과 관련 Vitest 581건 통과. TypeScript 검사 통과. 1B 변경 TypeScript 파일의 ESLint 통과. |
| 전체 회귀 | `src` 범위 1,104건 중 1,103건 통과. [growthAnalyzer.test.ts](../../src/lib/companion/growthAnalyzer.test.ts) 97행에서 `AssertionError: expected false to be true // Object.is equality`가 발생했다. 표본은 고정 날짜이고 분석에는 최근 14일 조건이 있다. 시험과 분석기는 PR #3 기준과 같다. |
| 남은 확인 | Linux에서 실제 시험 실행, 실제 Telegram 메시지 왕복, 운영 서버의 적용 여부와 비용은 확인하지 않았다. Windows 개인 설정과 설치본, 시험용 DB는 이 저장소에 포함하지 않았다. |

## 4. Linux에서 재현할 공통 시험

아래 명령은 저장소 루트용이다. Windows에서 사용한 버전은 Node.js 24와 PostgreSQL 19다. 실제 서비스의 환경 파일이나 개인 계정은 복사하지 않는다. 루트에 의존성이 준비돼 있으면 설치는 생략할 수 있다.

```bash
npm ci
npm run typecheck
node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3 src/app/api/telegram src/lib/telegram src/lib/work/channel.test.ts src/lib/work/channelClient.test.ts src/lib/work/deviceIdentity.test.ts src/lib/auth/apiGuard.test.ts
node --test desktop/test/work-channel.node.cjs desktop/test/work-channel-traffic.node.cjs
```

위 목록은 Linux 인수에 필요한 선별 시험이다. 이전 Windows에서 수행한 581건 전체와 개수가 다르다. 전체 웹 회귀 검사에는 `node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3`을 사용한다.

[임시 DB 확인 스크립트](../../workspace/2026-12/2026-12-15/tauri-1b/verify_channel.py)는 [선행 검증 도구](../../workspace/2026-12/2026-12-15/work-agent-preflight/verify_postgres.py)를 불러온다. PostgreSQL 서버 실행 도구가 준비된 일반 사용자로 진행한다. 기본 실행은 점검할 범위만 출력한다. 실제 시험은 임시 디렉터리에 새 데이터베이스를 만들고 종료 후 정리한다.

```bash
check=workspace/2026-12/2026-12-15/tauri-1b/verify_channel.py
python3 "$check"
python3 "$check" --run --pg-bin "$(pg_config --bindir)"
```

## 5. DB 적용 순서와 복구 범위

기존 Telegram 연결 테이블과 업무 캔버스 마이그레이션이 선행되어야 한다. 다음은 파일 확인 순서이며 운영 적용 지시가 아니다.

| 순서 | 변경 | 역순 복구 |
|---|---|---|
| 1 | [20261218_work_execution_target.sql](../../supabase/migrations/20261218_work_execution_target.sql) | [복구 SQL](../../supabase/rollback/20261218_work_execution_target.sql) |
| 2 | [20261219_work_local_card.sql](../../supabase/migrations/20261219_work_local_card.sql) | [복구 SQL](../../supabase/rollback/20261219_work_local_card.sql) |
| 3 | [20261220_work_devices.sql](../../supabase/migrations/20261220_work_devices.sql) | [복구 SQL](../../supabase/rollback/20261220_work_devices.sql) |
| 4 | [20261221_work_device_runs.sql](../../supabase/migrations/20261221_work_device_runs.sql) | [복구 SQL](../../supabase/rollback/20261221_work_device_runs.sql) |
| 5 | [20261222_work_channel.sql](../../supabase/migrations/20261222_work_channel.sql) | [복구 SQL](../../supabase/rollback/20261222_work_channel.sql) |

새 설정, 영수증, 대기 데이터는 복구 때 삭제될 수 있다. 기존 앱과 DB의 실제 상태 및 백업을 먼저 점검한다. 운영에서 실행하지 않는다. [1B 시험 상세](../../workspace/2026-12/2026-12-15/tauri-1b/README.md)와 [1A 실행 시험](../../workspace/2026-12/2026-12-15/device-runs/README.md)을 함께 읽는다.
