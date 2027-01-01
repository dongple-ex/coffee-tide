# 네이버·카카오 메일 연동 (IMAP)

Google·Outlook은 OAuth로 연결하지만, 네이버 메일과 카카오메일은 개인 계정용 메일 조회 API를 제공하지 않는다. 그래서 두 서비스는 IMAP과 앱 비밀번호로 받은편지함을 읽는다.

## 동작 요약

| 항목 | 내용 |
|---|---|
| 연결 위치 | 설정 → 서비스 연동 → `네이버 메일`, `카카오메일` 카드 |
| 입력값 | 메일 주소(아이디만 입력해도 됨)와 앱 비밀번호 |
| 접속 서버 | `imap.naver.com:993`, `imap.kakao.com:993` (TLS) |
| 읽는 범위 | 받은편지함(INBOX)의 최근 14일 메일, 요청당 최대 50건. [가입한 사이트](./signup-sites.md) 도구는 받은편지함과 사용자 폴더의 메일 헤더를 폴더별 최대 5,000건까지 따로 읽는다 |
| 메일함 변경 | 없음. `EXAMINE`(읽기 전용)으로 열고 본문은 `BODY.PEEK`로 받아 읽음 표시도 바꾸지 않는다 |
| 원문 링크 | 각 서비스의 웹메일 첫 화면. IMAP은 메일별 웹 주소를 주지 않는다 |
| 답장 초안 | AI 초안 문구만 만든다. 메일 서비스의 임시보관함에는 저장하지 않는다 |

## 사용자가 먼저 해 둘 설정

- 네이버: 메일 환경설정 → POP3/IMAP 설정 → IMAP/SMTP `사용함`. 2단계 인증을 쓰면 네이버 보안설정에서 애플리케이션 비밀번호를 만든다.
- 카카오: 카카오메일 환경설정 → IMAP/POP3 → IMAP `사용`. 카카오계정의 2단계 인증 화면에서 앱 비밀번호를 만든다.

## 코드 구성

| 파일 | 역할 |
|---|---|
| `src/lib/mail/imapMailProviders.ts` | 서비스 기준표(서버 주소, 도메인, 로그인 아이디 형식, 안내 문구)와 주소 검사 |
| `src/lib/mail/imapMailSession.ts` | 서비스별 자격정보와 세션 필드의 대응 |
| `src/lib/adapters/imapMail.ts` | `imapflow`로 로그인 확인과 메일 수집 |
| `src/app/api/auth/mail/[provider]/route.ts` | 연결(`connect`)과 해제(`disconnect`) API |
| `src/app/components/settings/MailAccountCard.tsx` | 설정 화면의 연결 카드 |

- 접속할 서버는 기준표로 고정한다. 요청 본문으로 서버 주소를 받지 않으므로 임의의 서버로 접속시키는 요청은 만들 수 없다.
- 연결할 때 서버가 IMAP 로그인을 먼저 확인하고, 성공한 경우에만 저장한다.
- 로그인 아이디 형식(아이디만, 전체 주소)은 서비스마다 달라서 기준표의 `loginFormats` 순서대로 시도하고, 성공한 형식을 저장한다.
- 연결 시도는 사용자·IP별로 서비스마다 1분에 5회까지 허용한다.

## 자격정보 저장

- 로그인 사용자: `user_integrations` 테이블에 `provider = 'naver' | 'kakao'` 행으로 AES-256-GCM 암호문을 저장한다.
- 게스트·서버 저장소가 없는 환경: 암호화된 HttpOnly 세션 쿠키에 저장한다.
- 브라우저에는 메일 주소만 내려보내고 앱 비밀번호는 내려보내지 않는다.

## DB 마이그레이션

`user_integrations.provider`의 CHECK 제약에 `naver`, `kakao`를 추가해야 로그인 사용자가 연결할 수 있다.

- 적용: `supabase/migrations/20261219_user_integrations_mail_providers.sql`
- 되돌리기: `supabase/rollback/20261219_user_integrations_mail_providers.sql` (기본값은 점검만 하고, `naver`·`kakao` 행이 남아 있으면 거절한다)

마이그레이션을 적용하지 않은 서버에서는 로그인 사용자의 연결 요청이 503과 안내 문구로 끝나며, 자격정보는 어디에도 저장되지 않는다.

## 새 메일 서비스를 추가할 때

1. `IMAP_MAIL_PROVIDER_IDS`와 `IMAP_MAIL_PROVIDERS`에 행을 추가한다.
2. `SessionData`와 `imapMailSession.ts`의 필드 대응표에 필드를 추가한다.
3. `UnifiedSource`, `SOURCE_LABELS`, `ConnectionState`, `/api/mails`의 채널 목록, 배지 색상(`page.module.css`)을 추가한다.
4. `user_integrations.provider` CHECK 제약을 넓히는 마이그레이션과 롤백 파일을 만든다.
