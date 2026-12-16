# CT31-P1 · Linux에서 확인한 1B Telegram 연동

2026-12-15 KST · Ubuntu 26.04.1 aarch64 · Node.js 24.22.3 · Python 3.14.4 · PostgreSQL 19.0 · PostgREST 16.8

**1B의 로컬 통합 시험은 통과했다. 실제 개인 채팅, 운영 연결, 기기와 과금 검증은 남아 있다.** GitHub에 기록된 최근 Production 커밋에서는 `/pc`가 일반 대화 경로로 들어갈 수 있다. 기존 봇으로 시험 메시지를 보내지 않는다.

| 기준 | 경로와 읽을 부분 |
|---|---|
| 인계 | [HANDOFF.md](../../../../doc/24-work-agent-v31/HANDOFF.md) 중 실연동 검증에서 지킬 경계 |
| 검증 | [VALIDATION.md](../../../../doc/24-work-agent-v31/VALIDATION.md) 2절 비용과 동작 조건, 4절 Linux에서 재현할 공통 시험, 5절 DB 적용 순서와 복구 범위 |
| 설계 | [3.1판 확정 설계](../../../../doc/24-work-agent-v31/CoffeeTide-Work-Agent-v3.1-SPEC.md) 3.9~3.12절, 3.15~3.17절, 4.1절, 4.3절, 4.5~4.6절 |
| 증거 | [배포 커밋 대조](evidence/git.json) · [공통 시험과 임시 DB](evidence/checks.log) · [실시간 시험](evidence/roundtrip.log) |

## 1. 적용 상태와 판단 근거

- 개발 브랜치는 `feat/work-agent-v31`이다. `git merge-base --is-ancestor 3e48243cd2e4b30db15104c6b3018a3667b75271 HEAD`가 종료 코드 0을 반환했다. 구현 이후 HEAD `aa445b6b69882511467b162054071153cb986d13`까지의 추가 변경은 설계·인계 자료다.
- 원래 `main`의 `src/lib/telegram/tradingAlerts.ts`와 추적 전 `src/lib/telegram/advisoryAlerts.ts`는 작업 전후 SHA-256이 일치했다. 검증 전용 작업 트리 `coffee-tide-ct31-p1`을 사용했다. 제품 코드, 마이그레이션, 기존 시험에는 변경이 없다. 커밋·push·병합·배포를 하지 않았다.
- GitHub Deployments에서 Preview `aa445b6b6988`과 가장 최근 Production `4c8efbcd27a2`의 상태는 각각 `success`였다. 이 기록만으로 실제 도메인의 배포본, 연결된 봇이나 DB 적용 상태를 확정할 수 없다. Preview가 격리됐다는 증거도 없다.
- 운영 기록에 해당하는 `4c8efbcd27a2`의 `src/app/api/telegram/webhook/route.ts:35-55`는 연결 요청을 제외한 유효한 개인 메시지를 `telegram_claim_event`에 보낸다. 선점한 일반 이벤트는 같은 커밋의 `src/lib/telegram/worker.ts:33,42-57`에서 `generateCopilotReply`까지 갈 수 있다.
- 개발본은 [웹훅 처리](../../../../src/app/api/telegram/webhook/route.ts#L55)에서 [채널 분기](../../../../src/lib/work/channel.ts#L31)를 먼저 호출한다. 채널 설정을 켜지 않은 계정의 일반 채팅도 새 DB 함수에 의존한다.
- 임시 DB에서 기존 [telegram_claim_event](../../../../supabase/migrations/20261021_telegram_channel.sql#L99)는 합성 `/pc`를 일반 대화로 접수해 `claimed`를 반환했다. 해당 트랜잭션은 즉시 되돌렸다. 이 SQL 파일은 최근 Production 기록과 개발본에서 동일하다.
- PostgreSQL 18.7과 19.0 각각에 `20261221_work_device_runs.sql`까지만 적용한 후 개발본을 연결했다. PC 허용 목록과 한도를 설정하지 않은 상태에서 일반 대화와 `/pc` 모두 PostgREST가 `PGRST202`를 반환했다. 웹훅의 HTTP 응답은 503이었고 영수증과 일반 대화는 모두 0건이었다. 실제 운영에서 이 현상이 발생했는지는 확인하지 못했다.
- Linux 현 세션에서 [연결 점검 도구](../../../2026-11/2026-11-03/integration-readiness/telegram-setup.mjs)를 기본 모드로 실행했다. `ready=false`, `networkRequests=0`, 종료 코드 2였다. 로컬에 필요한 설정이 없었다. GitHub 저장소와 Production·Preview의 Actions 설정 이름에서도 전용 시험 봇을 확인하지 못했다. 운영 설정이 없다는 뜻은 아니다.

⚠️ 만료된 Vercel CLI 인증으로 프로젝트 메타데이터를 GET 조회했으나 인증에 실패했다. 실행 전 존재한 Linux의 Vercel `auth.json`이 실행 직후 없어졌다. CLI 60.1.3의 `chunk-MDZ2JJP3.js`는 갱신 오류 때 설정을 비운 뒤 저장하며 `@vercel/cli-auth/credentials-store.ts:535-580`은 쓸 수 있는 토큰이 없으면 로컬 자격 증명을 정리한다. 기존 캐시를 복원하지 못했다. 이 PC에서 Vercel CLI를 다시 쓰려면 소유자가 공식 로그인 경로에서 재인증해야 한다. 새 로그인, 권한 변경, 비밀값 내려받기를 하지 않았다.

## 2. 실제 실행과 모의 처리

```mermaid
flowchart LR
    Input(["<b>합성 업데이트</b><br/><small>동일 요청 4회</small>"])
    Web(["<b>Next.js</b><br/><small>실제 로컬 HTTP 처리</small>"])
    Db(["<b>PostgREST와 PostgreSQL</b><br/><small>임시 DB와 실제 마이그레이션</small>"])
    Device(["<b>Node 수신기</b><br/><small>기기 서명과 파일 집계</small>"])
    Output(["<b>모의 Telegram</b><br/><small>외부 전송 없음</small>"])
    Input --> Web
    Web ==> Db
    Device ==> Web
    Web -.-> Output
    classDef core fill:#e0f2fe,stroke:#0284c7,stroke-width:2.5px,color:#0c4a6e,rx:16,ry:16
    classDef context fill:#f3f4f6,stroke:#4b5563,stroke-width:2px,color:#1f2937,rx:16,ry:16
    classDef point fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f,rx:16,ry:16
    classDef muted fill:#fafafa,stroke:#e5e7eb,stroke-width:1.5px,color:#9ca3af,rx:16,ry:16
    class Web,Db core
    class Input context
    class Device point
    class Output muted
```

| 구분 | 독립적으로 확인한 내용 |
|---|---|
| ⚫ 참조 `context` | 합성 개인 채팅과 체크리스트, 모의 로그인·승인창·트레이·키 저장소를 사용했다. Linux 기기를 실제 계정에 등록하지 않았다. |
| 🔵 핵심 `core` | 실제 Next.js 빌드, Supabase SDK, 루프백 PostgREST와 새 PostgreSQL 클러스터를 연결했다. 서버의 원래 합성 연결 한 건은 마이그레이션과 채널 롤백 후에도 건수와 내용 해시가 같았다. |
| 🟡 분기 `point` | 두 번의 실시간 시험에서 웹 페어링은 각각 123.083초와 123.026초 뒤 HTTP 401이었다. 최초 조회에서 각각 300.134초와 300.210초 뒤 PC 서명과 합성 자료 집계를 확인했다. 웹 브라우저와 Windows 앱은 실행하지 않았다. |
| ⚪ 대기 `muted` | 테스트가 발송 직전 `fetch`를 가로챘다. 같은 업데이트 4건의 모의 회신은 서버 2건과 PC 1건을 구분한 한 건이었다. 실제 전송 수락·도착·열람은 모두 미확인이다. |

| 시험 | 결과 |
|---|---|
| 인계 선별 | 웹 10파일 44건과 데스크톱 10건 통과 |
| 확장 | 웹 33파일 383건 통과. 선별 시험과 중복되며 Windows의 581건과 범위가 다르다. |
| 데스크톱 전체 | 163건 중 161건 통과. `desktop/test/hotkey.node.cjs`의 Windows 키 감지와 네이티브 후크 2건은 플랫폼 조건으로 건너뛰었다. |
| 타입·ESLint·빌드 | 최초 타입 검사에서 WebP 선언 2건이 누락됐다. 두 파일은 존재했다. `next typegen`으로 `next-env.d.ts`를 생성한 뒤 `npm run typecheck`가 통과했다. 변경 TypeScript 62개 ESLint 통과. 빌드 110개 정적 페이지 생성. `src/lib/adapters/obsidian.ts:94,99`의 동적 파일 경로 추적 경고 2건이 있다. |
| 임시 DB 검증 5종 | `verify_postgres.py`, `verify_local_card.py`, `verify_devices.py`, `verify_device_runs.py`, `verify_channel.py` 통과. 기존 DB 대상 0건. 소규모 합성 자료에서 1B 대기 조회는 Index Scan 0.029ms였다. 운영 성능은 측정하지 않았다. |
| 접수·발송 | 잘못된 비밀 헤더, 그룹, 전달, 오래된 요청, 서명 재사용을 거절했다. 모의 429는 한 번 재시도했으며 응답 유실은 `delivery_unknown` 한 건으로 남고 재전송되지 않았다. 전체 시나리오의 `sent` 6건은 여러 명령의 모의 영수증이다. |
| 직접 공유 | [verify_share.py](verify_share.py)는 1A 합성 초안 한 건을 재사용한다. 같은 공유 4건에서 영수증 한 건과 선점 한 건을 확인했다. 본문과 링크는 제외됐다. 발송 전 중지와 응답 유실을 검사했다. 기존 결과·보드·실행·채팅 연결의 해시를 대조했다. |
| 비용·승인 | 30일 가상 시계에서 `pull` 8,640회, `challenge`와 `session` 각 4,320회였다. 실행 0회. Claude Max와 Codex의 API 키 우선·추가 결제·잔량·계정 변경 차단 및 PC 단건 승인 검사는 합성 자료로 확인했다. 실제 구독, 잔액과 자동 충전 설정을 조회하지 않았다. |
| 웹 전체 | 두 번 모두 1,104건 중 1,102건 통과. 같은 두 파일을 이전 `4220f7af` 사본에서도 실행해 같은 위치와 출력을 확인했다. 원래 단언문은 유지했다. |

두 빌드의 `.next/**/*.nft.json`에서 중복을 제외한 참조 경로를 비교했다. 기준 작업 트리에서는 2,362개 중 시험 파일이 151개였고 `workspace/` 파일 20개에 이 작업의 `README.md`도 포함됐다. 이 수치는 로컬 빌드의 참조 경로 수다. 실제 Vercel 배포 파일이나 외부 공개 여부는 확인하지 않았다.

비교용 사본은 같은 HEAD에서 `src/`의 웹 실행 코드, `public/`, `package.json`, `package-lock.json`, `next.config.ts`, `tsconfig.json`만 분리하고 같은 의존성을 사용했다. 이 사본의 2,009개 참조 중 작업 기록과 시험 파일은 0개였다. 두 빌드 모두 정적 페이지 110개를 생성했고 같은 Obsidian 경고 2건이 있었다. 비교용 사본에서는 상위 폴더의 잠금 파일을 무시했다는 안내가 추가됐다. 이 빌드에 시험 도구를 연결해 DB 함수 누락과 정상 적용 여부를 다시 확인했다. 제품 설정은 변경하지 않았다.

[기존 Kanana 시험](../../../../src/lib/ai/kanana.test.ts#L144)은 로컬 모의 HTTP 서버를 사용한다. 두 커밋 모두 리다이렉트 시험 하나만 실행하면 통과했다. 개발본에서 Node.js `diagnostics_channel`로 루프백 요청의 순서와 상태만 확인했다. 파일 전체를 실행하면 시간 초과 시험 직후 13번째 요청이 `UND_ERR_SOCKET`으로 실패했고, 단독 실행에서는 HTTP 307을 받았다. 소켓이 닫힌 원인은 확정하지 않았다.

```text
AssertionError: expected [] to have a length of 1 but got +0
```

[기존 성장 분석 시험](../../../../src/lib/companion/growthAnalyzer.test.ts#L97)은 2026년 9월 25일 자료를 사용한다. [분석 함수](../../../../src/lib/companion/growthAnalyzer.ts#L26)는 12월 15일 실행 시점에서 최근 14일만 집계한다.

```text
AssertionError: expected false to be true // Object.is equality
```

## 3. Linux 재현

실제 계정의 환경 파일이 없는 별도 작업 트리를 사용한다. 루트 의존성만 준비한다. Windows 전용 `desktop:install`은 실행하지 않았다. PostgreSQL은 서명된 저장소의 패키지 해시를 대조해 작업 폴더에만 풀었다. PostgREST 16.8은 공식 Linux ARM64 배포 파일의 SHA-256을 GitHub 릴리스 값과 대조했다. 시스템 서비스나 운영 DB에는 설치하지 않았다.

```bash
npm ci --no-audit --no-fund --ignore-scripts --prefer-offline
node node_modules/next/dist/bin/next typegen
npm run typecheck
node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3 src/app/api/telegram src/lib/telegram src/lib/work/channel.test.ts src/lib/work/channelClient.test.ts src/lib/work/deviceIdentity.test.ts src/lib/auth/apiGuard.test.ts
node --test desktop/test/work-channel.node.cjs desktop/test/work-channel-traffic.node.cjs
node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3 src/lib/work/ src/app/api/work- src/app/api/telegram/ src/lib/telegram/ src/lib/auth/apiGuard.test.ts src/lib/ai/desktopAi src/app/components/canvas/
node --test --test-concurrency=2 desktop/test/*.node.cjs
node desktop/test/tray-smoke.cjs
git diff --name-only -z --diff-filter=ACM 4220f7af..HEAD -- 'src/**/*.ts' 'src/**/*.tsx' | xargs -0 node node_modules/eslint/bin/eslint.js
NEXT_TELEMETRY_DISABLED=1 npm run build
node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3
```

`PG_BIN`은 `initdb`, `pg_ctl`, `psql`, `postgres`를 포함한 전용 실행 파일 디렉터리다. `POSTGREST_BIN`은 실행 파일 경로다. 이 Linux의 기본 PostgreSQL 소켓 폴더가 없어 임시 `pg_ctl` 실행기에서 시작할 때만 `-o "-k ."`를 추가했다. 소켓은 임시 클러스터 안에만 두었다. 기존 5432 포트는 사용하지 않았다. 각 검사는 원래 [임시 DB 실행기](../work-agent-preflight/verify_postgres.py)가 만든 데이터 경로를 먼저 대조한다. 프로세스별로 격리한 HOME과 TMPDIR를 사용했다.

```bash
d=workspace/2026-12/2026-12-15
lab="$d/ct31-p1-linux"
python3 -B "$d/tauri-1b/verify_channel.py"
python3 -B "$lab/verify_share.py"
python3 -B "$lab/verify_roundtrip.py"
```

기본 실행은 시험 범위만 출력한다. 아래 명령은 임시 DB만 쓴다. 실시간 시험은 약 5분이 걸린다. `--realtime`을 생략하면 수신기를 다시 열어 즉시 조회한다.

```bash
for trial in work-agent-preflight/verify_postgres confirmed-card/verify_local_card work-device-identity/verify_devices device-runs/verify_device_runs tauri-1b/verify_channel ct31-p1-linux/verify_share
do
  python3 -B "$d/$trial.py" --run --pg-bin "$PG_BIN" || break
done
python3 -B "$lab/verify_roundtrip.py" --run --pg-bin "$PG_BIN" --postgrest "$POSTGREST_BIN" --before-channel
python3 -B "$lab/verify_roundtrip.py" --run --pg-bin "$PG_BIN" --postgrest "$POSTGREST_BIN" --realtime
```

- [verify_roundtrip.py](verify_roundtrip.py)는 임시 역할, 테스트 계정과 체크리스트를 만들고 PostgREST를 구동한다. [roundtrip.cjs](roundtrip.cjs)는 Next.js와 데스크톱 브리지를 임의 루프백 포트로 실행한다. 실제 Telegram API 대신 메모리 안에서 응답한다.
- 합성 기기는 일회성 Ed25519 키를 사용한다. 재사용한 서명은 401로 거절된다. 브라우저 사용 중단은 브리지에 추가 요청을 하지 않는 방법으로 재현했다. OS 트레이, DPAPI와 물리적 절전 복귀는 모의 범위다.
- `--before-channel`은 1B DB 함수가 없을 때 개발본의 동작을 확인한다. `--realtime`과 함께 쓰지 않는다. PostgreSQL 18.7에서도 같은 `verify_channel.py`, 함수 누락 시험과 빠른 통합 시험을 통과했다. 운영 DB의 버전은 확인하지 못했다.

## 4. 추가 비용과 운영 변경 검토

1. Linux 세션에서는 기존 시험 봇과 별도 수신 환경의 연결을 입증하지 못했다. 실제 설정이 이미 있는 관리 환경에서만 기존 `telegram-setup.mjs --check`로 [getMe](https://core.telegram.org/bots/api#getme)와 [getWebhookInfo](https://core.telegram.org/bots/api#getwebhookinfo)를 조회할 수 있다. 이 조회로 개인 연결의 DB 행, 비밀 헤더의 실제 수신, 최종 발송과 열람을 판정할 수 없다. 값·주소·응답 원문을 전달하지 않는다.
2. `getUpdates`, 웹훅 등록·삭제, 개인 채팅 변경, 실제 메시지, 모델, 운영 PC 재등록을 실행하지 않았다. 기존 Trading 알림 서비스가 실행 중이라는 사실만으로 개인 챗봇의 수신 상태를 판정하지 않았다.
3. 통신량 17,280회에는 업무 요청·제출·회신·재연결이 빠져 있다. [Vercel 사용량 기준](https://vercel.com/docs/pricing)과 [Supabase 사용량 기준](https://supabase.com/docs/guides/platform/manage-your-usage)에 따라 현재 플랜, 사용량, 잔여량과 추가 과금 조건을 따로 검토한다. 무료 잔여량을 확인하기 전에는 `WORK_CHANNEL_MONTHLY_LIMIT`을 지정하지 않는다. 시험 전용 한도는 운영 권장값이 아니다.

| 검토 대상 | 사용자가 운영 반영을 별도로 결정할 때의 범위 |
|---|---|
| 대상·영향 | Vercel CoffeeTide와 연결된 Supabase. GitHub의 최근 Production부터 개발 브랜치까지 파일 292개가 달라 PR #3 선행 기능까지 검토해야 한다. 기존 봇과 웹훅은 유지한다. |
| 선행 확인 | 도메인에 실제 연결된 배포본과 복구 대상을 고정한다. 배포 후보의 파일 목록에 작업 기록이 없는지 대조한다. 기존 Telegram 연결·대기·실행 건수, DB 스키마·권한과 백업을 확인한다. `20261021_telegram_channel.sql`과 `20261214_work_agents.sql`부터 `20261217_work_watches.sql`까지의 선행 상태를 대조한다. |
| 적용 순서 | 검증 기록 5절의 `20261218_work_execution_target.sql`, `20261219_work_local_card.sql`, `20261220_work_devices.sql`, `20261221_work_device_runs.sql`, `20261222_work_channel.sql` 중 미적용 항목만 순서대로 검토한다. 호환 앱을 검증한 다음 기기 접수를 가장 늦게 연다. |
| 계정·비용 | `WORK_CANVAS_USERS`, `WORK_CLI_USERS`, `WORK_CHANNEL_USERS`에 모두 허용한 시험 계정 한 개만 고려한다. 추가 비용이 없는 통신 한도가 확인되기 전에는 활성화하지 않는다. |
| 검증 | 기존 연결 보존, 일반 대화 분기, 중복 접수, 중지·철회, 단건 승인, 전송 미확인 시 재시도 차단을 점검한다. 실제 왕복은 별도 시험 봇과 격리된 수신기가 확인되고 발송 대상·문구가 별도 승인된 경우에만 판단한다. |
| 복구 | 신규 수신과 선점을 멈추고 대기·실행을 확인한다. 전송 미확인 건은 재실행하지 않는다. 구버전이 가져갈 기기 대기가 0건일 때 기존 호환 앱으로 복귀한다. DB 복구가 필요하면 백업을 먼저 검증하고 `supabase/rollback/`의 대응 파일을 22→18 역순으로 검토한다. 활성·등록 대기 기기와 기기 실행에 대한 복구 차단 조건을 유지한다. |

⚠️ 채널 롤백은 새 연결 설정·통신 집계·요청·발송 영수증을 삭제한다. 이전 앱과 DB 상태를 확인하기 전에는 적용하지 않는다.

## 5. Windows에 남긴 확인 항목

| 확인할 범위 | 완료 기준 |
|---|---|
| 실행본 | Tauri 0.1.3에 동봉한 Node 보조 프로세스가 `3e48243cd2e4`의 파일 시각 보정을 포함하는지 대조한다. 설치본을 덮어쓰지 않고 시험 프로필을 쓴다. |
| 키와 승인 | DPAPI 키의 재시작 후 복구, 등록 번호 대조와 취소를 확인한다. Claude Max·Codex의 계정 변경과 추가 결제 위험을 차단하고 PC 단건 승인 없는 시작은 0회여야 한다. 모델은 실행하지 않는다. |
| 트레이와 파일 | 시각 보정 후 웹 종료·창 숨김·120초 만료·5분 재조회, 절전 복귀, 중지·종료를 모의 수신기로 확인한다. 파일 교체·접근 실패와 실제 0건을 구분한다. Windows 키 감지와 후크 2건도 확인한다. |
| 공유 | 같은 시험 계정으로 작업함과 트레이에서 같은 공유를 요청할 때 문구가 같고 최초 한 건만 모의 처리해야 한다. 본문·경로·링크는 제외한다. 응답 유실 때 자동으로 다시 보내지 않는다. |

계획·시험 설계·구현·검토는 Linux PC의 Codex가 수행했다. 외부 모델 실행 금지에 따라 Grok 리뷰와 Gemini 조사·감사는 실행하지 않았다. 이 구현 커밋의 별도 검토 결과를 저장소와 GitHub 기록에서 확인하지 못했다. 독립 검토 시에는 일반 대화의 DB 의존성과 중복 접수·철회 경계를 코드에서 대조하고, 감사 시에는 검증 로그에서 모의 범위와 미검증 항목을 대조한다.

| 순서 | 번호 | 보낼 곳 | 선행 조건 | 응답 처리 |
|---|---|---|---|---|
| 1 | CT31-P1-W1 | Windows PC · Codex | Linux PC · Codex(지금 세션)의 CT31-P1 응답과 `aa445b6b6988` 확인 | Windows 기준 세션에서 실기·모의·미확인을 구분한다. |
