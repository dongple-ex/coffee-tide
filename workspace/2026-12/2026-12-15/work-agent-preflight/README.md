# CoffeeTide 업무 에이전트 3.1판 개발 착수와 선행 검증

2026-12-15 · Windows · 통합 설계 3.1판 확정 · 로컬 개발 브랜치 `feat/work-agent-v31`

| 기준 | 범위 |
|---|---|
| 개발 시작점 | [PR #3](https://github.com/dongple-ex/coffee-tide/pull/3) `4220f7af4849aac586381d5ddb9b0c1ff2e2d463` |
| 확정 설계서 | `CoffeeTide-Work-Agent-v3.1-SPEC.md` · SHA-256 `0448E9B34011E60E1BE2FE20064E25A7195B9BE31C9AF61CFC4B6FA3D8F8144B` |
| 첫 범위 | 4.5절의 실행 분리·저장·트레이·중복·비용 선행 검증. 권한을 갖춘 계정으로 기능을 공개하는 작업은 포함하지 않는다. |
| 유지 조건 | 과금 상한 추가 유료 API 0원, 자동 모델 호출·자동 전환 0회. 실제 봇·모델·운영 DB를 사용하지 않고 배포하지 않는다. |

## 1. 4.5절 판정

| 검증 | 결과 | 확인한 범위 |
|---|---|---|
| 1. 선점 분리 | 로컬 통과 | 변경 전 가상 PC 대기가 서버에서 선점됐다. 변경 후 서버 대기만 선점한다. 활성 처리권 만료, 갱신·완료도 해당 실행 주체인지 검사한다. |
| 2. 권한과 저장 | 임시 PostgreSQL 19 통과 | 기존 업무 마이그레이션 4개와 신규 1개를 적용했다. 복구·재적용, 동시 선점, 다른 사용자·세대의 쓰기 거부, 대기 5건·활성 1건, 모의 회신 영수증을 검사했다. |
| 3. 트레이 단독 | 부분 검증 | Node에서 실제 루프백 웹 페어링 후 124초를 기다려 만료를 확인했다. 가상 업무를 중복 등록하고 모의 절전·복귀 뒤 한 번만 회신했다. 실제 Electron은 Windows에서 실행이 차단됐다. |
| 4. 중복과 유실 | 모의 전이 및 영수증 경합 통과 | 승인 전 실행, 시작 응답 유실, 결과와 발송 중복, 승인 시간 초과와 1회 재발급을 검사했다. 발송 수락을 확인할 수 없으면 자동 재전송하지 않는다. |
| 5. 개인 비용 | 가상 계정·시계 통과 | 승인 직후에도 본인 구독, 계정 세대, 결제 방법·설정, 실행 지문, 추가 결제 차단 근거와 통신 한도를 다시 검사한다. |

## 2. 코드에서 달라진 동작

- 기존 업무 입력과 서버 실행은 유지한다. `GET /api/work-runs/{id}/status`는 인증 소유자와 업무·보드를 확인한 뒤 실행 ID, 요청 ID, 상태, 개정, 실행 주체와 취소 요청 시각만 반환한다. 본문 조회·카드 복구·후속 실행 예약은 하지 않는다.
- 실행 주체를 명시하지 않은 기존 행은 서버 경로를 따른다. 저장할 때는 기존 `scope`를 사용한다. `execution_target`은 여기에서 계산되는 DB 열이다. 공용 저장 함수의 필드 목록은 바꾸지 않는다. 기존 스키마에서도 조회할 수 있게 서버는 `scope`의 실행 주체 조건을 조회 단계에서 적용한다.
- 기기 행은 후속 인증·승인 구현 전까지 본문이 없는 승인 대기와 취소만 가능하다. 기존 서버가 기기 행을 실행하거나 기기 세대·업무를 바꾸는 것을 DB도 거부한다. 활성 기기 요청이 남아 있으면 되돌리기를 중지한다.
- 기존 웹 연결이 풀릴 때는 해당 페어링이 소유한 CLI만 중단한다. 120초가 지난 웹 연결은 `/state`가 다시 살리지 못한다. 기기 수신기가 활성화돼 있고 트레이가 남아 있을 때만 마지막 창 종료 후 수신을 유지할 수 있다.
- 웹훅·기기 인증·실제 CLI와 실사용자 비용 정보는 아직 새 경로에 연결하지 않았다. 향후 연결 시에는 첫 저장에 성공한 처리자만 실행·카드·발송을 수행하도록 제한해야 한다. 새 코드의 `launch` 등은 다음에 수행할 동작을 나타내며 외부 호출 자체를 수행하지 않는다.
- 비용 확인에 필요한 값은 실제 기기에서 재검증해야 한다. 구독 중이어도 초과 결제 차단 여부를 모르면 허용하지 않는다. 잔여량만 모를 때에는 정책과 이번 1회 확인을 모두 요구한다. 실제 구독·서버 요금이 무료임을 입증한 것은 아니다.

## 3. 검증 증거

| 실행 | 결과 |
|---|---|
| `node node_modules/vitest/vitest.mjs run --dir src`에서 관련 파일 지정 | 38파일 386건 통과. 기존 관련 353건과 신규 33건이다. |
| `node --test test/*.node.cjs` · desktop에서 실행 | 46건 통과 |
| `node desktop/test/tray-smoke.cjs` | 약 124초 후 웹 만료, 모의 결과 서버 2건·PC 1건, 회신 1건. 실제 외부 발송·PC 문서 읽기·추론은 0건이다. |
| `npm run typecheck` 및 변경 TypeScript·시험 파일 ESLint | 통과 |
| `npm run build` | 로컬 정적 페이지 103개 생성. 기존 `src/lib/adapters/obsidian.ts`의 동적 파일 접근 관련 빌드 경고 2건이 있다. |
| `node node_modules/vitest/vitest.mjs run --dir src --maxWorkers=3` | 921건 중 920건 통과. 관련 386건은 여기에 포함된다. |
| `git diff --check` | 추적 파일의 공백 오류 없음 |

기존 실패는 `src/lib/companion/growthAnalyzer.test.ts:97`의 `AssertionError: expected false to be true // Object.is equality`다. PR #3 원본 사본에서 같은 실패를 재현했다. 시험은 2026년 9월 25일을 사용하고 `growthAnalyzer.ts:26–32`는 현재 시각부터 최근 14일만 표본으로 집계한다. 해당 코드와 단언문은 바꾸지 않았다.

실제 Electron 실행 실패 메시지는 `애플리케이션 제어 정책에서 이 파일을 차단했습니다.`이다. 보안 설정을 변경하지 않았다. Node 모의 실험에는 실제 OS 트레이와 창, Telegram 계정, 로컬 파일 내용이 포함되지 않는다.

### 임시 DB에서 재현하는 방법

저장소 루트에서 다음 명령을 사용한다. `--pg-bin`에는 설치한 PostgreSQL 실행 파일 폴더를 지정한다. `--run`을 생략하면 DB 없이 미리보기만 한다.

```powershell
python workspace/2026-12/2026-12-15/work-agent-preflight/verify_postgres.py --pg-bin 'C:\Program Files\PostgreSQL\19\bin' --run
```

실행기는 외부 연결 설정을 상속하지 않는다. 루프백의 임의 포트에 새 임시 클러스터를 만들고 해당 데이터 경로를 대조한 뒤 합성 자료만 쓴다. 인증 사용자 테이블과 역할은 시험용으로 구성한다. `unified_items`와 `item_relations`는 저장소의 스키마를 읽는다. 실행을 마치면 클러스터를 종료하고 임시 디렉터리를 정리한다.

기존 업무 항목 3건, 결과·기억·알림·배정 각 1건의 전후 건수와 내용 해시가 일치했다. 서버와 기기에 각각 두 개의 경쟁 요청을 보내 서버 한 건만 선점했다. 두 영수증 저장 시도 중 한 건만 성공했다. 본문과 카드는 생성되지 않았다. 실제 Supabase 인증·PostgREST 전송 또는 원격 사용자 데이터로 진행한 시험은 아니다.

## 4. 변경 파일

| 구분 | 경로 |
|---|---|
| 변경 | `desktop/bridge.cjs` |
| 변경 | `desktop/cli-ai.cjs` |
| 변경 | `desktop/main.cjs` |
| 변경 | `desktop/test/bridge.node.cjs` |
| 변경 | `desktop/test/cli-ai.node.cjs` |
| 변경 | `src/app/api/work-runs/[...parts]/route.ts` |
| 변경 | `src/lib/work/executor.ts` |
| 변경 | `src/lib/work/http.ts` |
| 변경 | `src/lib/work/records.ts` |
| 변경 | `src/lib/work/runs.ts` |
| 변경 | `src/lib/work/store.ts` |
| 추가 | `desktop/test/tray-lifecycle.node.cjs` |
| 추가 | `desktop/test/tray-smoke.cjs` |
| 추가 | `desktop/tray-lifecycle.cjs` |
| 추가 | `src/lib/work/deviceEvents.test.ts` |
| 추가 | `src/lib/work/deviceEvents.ts` |
| 추가 | `src/lib/work/executionTarget.test.ts` |
| 추가 | `src/lib/work/personalPolicy.test.ts` |
| 추가 | `src/lib/work/personalPolicy.ts` |
| 추가 | `supabase/migrations/20261218_work_execution_target.sql` |
| 추가 | `supabase/rollback/20261218_work_execution_target.sql` |
| 추가 | `workspace/2026-12/2026-12-15/work-agent-preflight/README.md` |
| 추가 | `workspace/2026-12/2026-12-15/work-agent-preflight/verify_postgres.py` |

## 5. 공개 전 남은 확인

1. Windows가 허용하는 Electron 실행 환경에서 숨김 창 종료 후 실제 트레이 수신 시험을 완료한다. 기존 보안 정책은 유지한다.
2. 서버가 검증한 기기 자격·세대와 허용된 경로를 사용해 가상 원격 요청을 연결한다. 현행 상태 전이와 영수증을 묶어 최초 저장에서만 외부 처리를 시작하는지 확인한다.
3. 0단계의 기기 지원 버전과 업무 발췌 입력 계약을 검증한다. 조회, 승인, 1회 실행, 결과 저장·공유를 단계별로 공개한다. 이번 변경으로 원격 수신과 모델 실행을 기본 활성화하지 않는다.
