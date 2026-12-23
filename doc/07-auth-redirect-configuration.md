# CoffeeTide 인증 리디렉션 단일화 설정

운영 인증은 `https://coffee-tide.dongple.kr` 한 도메인에서만 시작하고 완료합니다.
Vercel Preview 주소로 접속한 경우 로그인·서비스 연동 시작점이 운영 도메인으로 이동합니다.
로컬 개발은 `http://localhost:3000`만 예외로 허용합니다.

## 1. Vercel 환경변수

Production 환경에 다음 값을 설정하고 재배포합니다.

```text
NEXT_PUBLIC_SITE_URL=https://coffee-tide.dongple.kr
```

기존 `NEXT_PUBLIC_GOOGLE_REDIRECT_URI`, `NEXT_PUBLIC_MS_REDIRECT_URI`는 더 이상 필요하지
않습니다. 콜백 주소는 `NEXT_PUBLIC_SITE_URL`에서 서버가 생성합니다.

## 2. Supabase URL Configuration

Authentication > URL Configuration에서 다음 값을 확인합니다.

```text
Site URL
https://coffee-tide.dongple.kr

Redirect URLs
https://coffee-tide.dongple.kr/auth/callback
http://localhost:3000/auth/callback
```

운영 환경에는 와일드카드 대신 정확한 URL을 사용합니다. Vercel Preview 주소는 로그인
허용 목록에 추가하지 않습니다.

## 3. Google Cloud OAuth 웹 클라이언트

승인된 JavaScript 원본:

```text
https://coffee-tide.dongple.kr
http://localhost:3000
```

승인된 리디렉션 URI:

```text
https://ihzsemilulwywjafnmfc.supabase.co/auth/v1/callback
https://coffee-tide.dongple.kr/api/auth/google/callback
http://localhost:3000/api/auth/google/callback
```

- 첫 번째 URI는 CoffeeTide 계정 로그인을 Supabase가 완료하는 주소입니다.
- 두 번째와 세 번째 URI는 Gmail·Calendar·Drive·YouTube 권한 연동을 CoffeeTide가 완료하는 주소입니다.
- 프로토콜, 호스트, 포트, 경로, 후행 슬래시가 등록값과 정확히 일치해야 합니다.

### YouTube 구독 동기화

1. CoffeeTide 통합 OAuth 웹 클라이언트가 등록된 Google Cloud 프로젝트에서 YouTube Data API v3를 사용 설정합니다.
2. Google Auth Platform의 데이터 액세스에 `https://www.googleapis.com/auth/youtube.readonly`를 추가합니다. 테스트 상태라면 연동할 Google 계정을 테스트 사용자에 포함합니다.
3. **설정 → 서비스 연동 → Google**에서 **YouTube 구독 채널 자동 동기화**를 체크하면 Google 연동 시 구독 목록을 가져옵니다. 이미 연동된 경우 체크하는 즉시 가져옵니다. 앱이 열려 있는 동안 30분마다 갱신합니다.
4. **휴식·도구 → 영상·채널 → 내 구독 채널**에서 **가져오기**를 누르면 자동 동기화가 꺼져 있어도 현재 구독 목록을 다시 읽습니다. 새로 확인한 채널이 목록 위에 표시됩니다.
5. 모아보기에서는 최대 8개 채널의 영상을 표시합니다. 구독 목록에서 채널을 하나 선택하면 해당 채널 영상만 볼 수 있습니다. YouTube 권한이 없으면 **Google 다시 연동**을 눌러 동의합니다.

가져온 채널은 CoffeeTide 로그인 계정과 연동한 Google 계정별로 현재 브라우저에 저장됩니다. 샘플 모드에서는 실데이터 동기화가 비활성화됩니다.

## 4. Microsoft Entra ID (Outlook 사용 시)

Outlook 연동은 Microsoft Entra 앱 등록 값이 서버에 설정되어 있을 때만 동작합니다.
값이 없는 서버에서 `연동하기`를 누르면 `/?error=outlook_not_configured`로 돌아와 안내 문구가 표시됩니다.

### 4.1 앱 등록

[Microsoft Entra 관리 센터](https://entra.microsoft.com)의 `앱 등록 > 새 등록`에서 아래 값으로 등록합니다.

| 항목 | 값 |
|---|---|
| 지원되는 계정 유형 | 모든 조직 디렉터리의 계정 및 개인 Microsoft 계정 |
| 리디렉션 URI 플랫폼 | 웹 |
| 리디렉션 URI | 아래 두 주소 |
| API 권한 (Microsoft Graph, 위임된 권한) | `User.Read`, `Mail.Read`, `Mail.ReadWrite`, `offline_access` |
| 클라이언트 암호 | `인증서 및 암호 > 새 클라이언트 암호`에서 발급한 뒤 `값` 열을 복사 |

```text
https://coffee-tide.dongple.kr/api/auth/outlook/callback
http://localhost:3000/api/auth/outlook/callback
```

- 회사 테넌트 하나만 허용하려면 계정 유형을 단일 테넌트로 등록하고 `MS_TENANT_ID`에 그 테넌트 ID를 넣습니다.
- 조직 계정에서 관리자 동의를 요구하면 `API 권한` 화면에서 관리자 동의를 허용합니다.

### 4.2 환경 변수

| 변수 | 값 |
|---|---|
| `NEXT_PUBLIC_MS_CLIENT_ID` | 앱 등록 개요 화면의 애플리케이션(클라이언트) ID |
| `MS_CLIENT_SECRET` | 클라이언트 암호의 `값` (`비밀 ID`가 아님) |
| `MS_TENANT_ID` | 기본값 `common`. 단일 테넌트로 등록했다면 그 테넌트 ID |

- 로컬: `.env.local`에 넣고 개발 서버를 다시 시작합니다.
- 운영: Vercel Production 환경 변수에 넣고 재배포합니다.

⚠️ 클라이언트 암호에는 만료일이 있습니다. 만료되면 연동과 토큰 갱신이 모두 실패하므로 새 암호를 발급해 `MS_CLIENT_SECRET`을 교체해야 합니다.

### 4.3 연동 실패 시 돌아오는 오류 코드

| `/?error=` 값 | 뜻 | 확인할 곳 |
|---|---|---|
| `outlook_not_configured` | 서버에 `NEXT_PUBLIC_MS_CLIENT_ID` 또는 `MS_CLIENT_SECRET`이 없음 | 4.2 환경 변수 |
| `outlook_denied` | 사용자가 Microsoft 동의 화면에서 취소함 | 다시 연동 |
| `outlook_provider` | Microsoft 로그인 단계의 오류 | 서버 로그의 `Outlook 인증 오류` 줄, 4.1의 계정 유형·리디렉션 URI |
| `outlook_auth` | OAuth state 불일치 또는 10분 초과 | 다시 연동 |
| `outlook_token` | 인증 코드를 토큰으로 교환하지 못함 | 클라이언트 암호 값·만료일, 리디렉션 URI |

## 5. 동작 확인

1. 모바일 Safari/Chrome에서 CoffeeTide를 열면 풀너비 Google 리디렉션 버튼이 표시되는지 확인합니다.
2. 데스크톱에서는 Google GIS 버튼과 리디렉션 보조 링크가 표시되는지 확인합니다.
3. 카카오톡 또는 Instagram 내부 브라우저에서는 외부 브라우저 안내가 표시되는지 확인합니다.
4. 로그인 완료 후 주소가 `https://coffee-tide.dongple.kr`인지 확인합니다.
5. 설정에서 Google을 연동한 뒤 AI 바리스타에 `/connect`를 입력해 Gmail·Calendar·Drive를 검사합니다.
6. 설정에서 Outlook을 연동하면 카드에 연결된 계정 주소가 표시되는지 확인하고, `/connect`의 Outlook `메일 읽기` 줄이 `사용 가능`인지 확인합니다.
