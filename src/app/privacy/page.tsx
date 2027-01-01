import Link from "next/link";
import styles from "./privacy.module.css";

export const metadata = {
  title: "개인정보처리방침 | coffeeTide",
};

const DEFAULT_CONTACT_NAME = "coffeeTide 개인정보 보호 담당자";
const DEFAULT_CONTACT_EMAIL = "help@dongple.kr";

const contactName =
  process.env.NEXT_PUBLIC_PRIVACY_CONTACT_NAME?.trim() || DEFAULT_CONTACT_NAME;
const contactEmail =
  process.env.NEXT_PUBLIC_PRIVACY_CONTACT_EMAIL?.trim() || DEFAULT_CONTACT_EMAIL;

export default function PrivacyPage() {
  return (
    <main className={styles.page}>
      <article className={styles.policy}>
        <header>
          <Link href="/" className={styles.back}>← coffeeTide</Link>
          <h1>개인정보처리방침</h1>
          <p>시행일: 2026년 8월 17일 · 최종 개정일: 2026년 12월 11일</p>
        </header>

        <section>
          <h2>1. 처리하는 정보와 목적</h2>
          <ul>
            <li>Google 로그인 식별자와 이메일: 로그인, 사용자 구분, 기기 간 동기화</li>
            <li>업무·메모·위젯·규칙·설정·Spark 브리핑: 업무 화면과 AI 브리핑 제공</li>
            <li>선택한 외부 서비스의 접근·갱신 토큰: Gmail, Calendar, Drive, Outlook, Notion 기능 수행</li>
            <li>
              연결한 네이버 메일·카카오메일의 주소와 앱 비밀번호(암호화 저장): 받은편지함 읽기 전용 조회
            </li>
            <li>
              페르소나·컴패니언 기억 및 상호작용 이력(선택 기능): 대화 맥락 유지, 호감도·성장
              분석 제공(설정에서 비활성화하거나 언제든 삭제 가능)
            </li>
            <li>
              경비 기록 및 Google Sheets 내보내기 정보(선택 기능): 지출 정리, 요약 및 스프레드시트
              내보내기
            </li>
            <li>
              음성·회의 녹음, 전사 텍스트, 회의 주제·목적, 화자·참석자 정보 및 사용자가
              선택한 참고자료: 음성 인식, 회의록·요약·결정사항·할 일 생성
            </li>
            <li>알림 구독 정보: 사용자가 켠 웹 푸시 브리핑 알림 발송</li>
            <li>
              Telegram 연동 정보(선택 기능): Telegram 사용자 ID, 채팅 ID, 연결된 대화 내용 및
              승인 대기 알림 수신 처리
            </li>
            <li>
              날씨·출퇴근 조회 정보(선택 기능): 날씨 조회 시 위치 좌표는 소수점 2자리(약 1km)로
              절삭해 외부 조회에만 사용하며 서버에 영구 저장하지 않습니다. 출퇴근 조회는 좌표가
              아닌 정류소 코드만 사용합니다.
            </li>
          </ul>
          <p>
            게스트 이용과 PC 폴더·IndexedDB 원문 보관 데이터는 원칙적으로 해당 브라우저나
            기기에 남으며, 사용자가 클라우드 기능을 선택한 경우에만 서버로 전송됩니다. 유료 AI
            기능과 PC 로컬 실행 기능은 로그인한 계정에 한해 제공되며, 게스트 모드에서는 로컬
            수집·요약 등 기본 기능 중심으로 동작합니다.
          </p>
          <p>
            Windows 바리스타 데스크톱 앱은 사용자 PC 내부(127.0.0.1)의 로컬 브리지로만 웹과
            통신합니다. 터미널 AI(Claude Code·Codex CLI) 연동은 사용자 PC에 이미 로그인된 로컬
            CLI를 직접 실행하며, 해당 CLI의 자격정보를 coffeeTide 서버로 전송하지 않습니다.
          </p>
        </section>

        <section>
          <h2>2. 외부 서비스 이용</h2>
          <p>
            사용자가 연동하거나 기능을 실행할 때 Google, Microsoft, 네이버, 카카오, Notion, Supabase 및 설정된
            AI 제공자에게 필요한 범위의 정보가 전송될 수 있습니다. 또한 사용자가 해당 선택 기능을
            사용하는 경우에 한해 아래 외부 서비스와 통신합니다.
          </p>
          <ul>
            <li>Telegram: Telegram 계정 연동 및 메시지·알림 송수신</li>
            <li>Upstash Redis: 승인 알림 중복 발송 방지 등 임시 상태 처리</li>
            <li>기상청·공공데이터포털(TAGO)·BigDataCloud: 절삭된 위치 좌표 또는 정류소 코드 기반 날씨·버스 도착정보 조회</li>
            <li>Microsoft Edge TTS: 사용자가 음성 재생을 요청한 텍스트의 음성 합성</li>
            <li>사용자가 직접 등록한 공개 웹사이트·RSS·YouTube URL: 최신 글·공개 영상 피드 수집</li>
            <li>
              YouTube Data API: Google 연동 시 구독 중인 채널 목록(채널 이름·채널 ID·프로필 이미지
              주소)을 읽기 전용으로 조회해 유튜브 번들의 내 구독 채널을 구성합니다. 가져온 목록은
              현재 브라우저에 CoffeeTide 로그인 계정과 연동한 Google 계정별로 저장됩니다.
            </li>
            <li>
              가입한 사이트 찾기(선택 기능): 사용자가 이 도구를 열면 연동한 Gmail·Outlook·네이버
              메일·카카오메일에서 받은 메일의 제목, 발신자, 받은 시각을 읽기 전용으로 확인합니다.
              메일 본문은 읽지 않으며 AI에 전송하지 않습니다. 찾은 사이트와 근거가 된 메일 제목은
              서버에 저장하지 않고 현재 브라우저에 저장하며, 메일 연동을 해제하면 해당 메일에서
              찾은 목록을 현재 브라우저에서 삭제합니다.
            </li>
          </ul>
          <p>
            Google 로그인과 Gmail·Calendar·Drive·YouTube 연동은 서로 별도이며, 외부 서비스 권한은
            설정에서 언제든 해제할 수 있습니다.
          </p>
        </section>

        <section>
          <h2>3. 음성·회의록 기능에 관한 안내</h2>
          <ul>
            <li>
              사용자가 음성 인식이나 회의록 분석을 실행하면 녹음 구간과 전사 텍스트가 Google
              Gemini API로 전송됩니다. 최종 회의록 정리 시에는 사용자가 입력한 회의 주제·목적,
              화자·참석자 정보, 고유명사와 직접 선택한 참고자료의 필요한 구간도 함께 전송될 수
              있습니다.
            </li>
            <li>
              무료 Gemini API를 사용하는 경우 전송한 콘텐츠가 Google의 정책에 따라 제품
              개선에 사용될 수 있습니다. 회사 기밀, 고객 정보, 인사·계약 정보 등 민감한
              내용을 전송하기 전에는 필요한 권한과 동의를 확인해야 합니다.
            </li>
            <li>
              회의를 녹음하거나 참석자의 발언·이름·역할을 분석하기 전에 사용자는 해당 녹음과
              분석에 필요한 권한 또는 참석자 동의를 직접 확인해야 합니다.
            </li>
            <li>
              Google Drive 저장형 회의록의 원본 음성, 구간별 전사, 전체 전사, 회의록,
              AI 요약 및 처리 상태는 사용자의 개인 Google Drive에 저장하며 Supabase에는
              저장하지 않습니다. Supabase에는 사용자 로그인 식별자와 암호화된 Drive 연결
              자격정보만 보관합니다.
            </li>
            <li>
              Drive 백업을 켠 상태에서 완료 처리한 캔버스 문서의 원문은 개인 Google Drive에
              마크다운 파일로 저장됩니다. 빠른 검색과 AI 근거 검색을 위해 제목, Drive 파일
              위치와 문서 청크는 사용자별 Supabase 저장소에 보관하며, 오프라인 재열기를 위한
              사본은 현재 기기의 IndexedDB에 캐시합니다.
            </li>
            <li>
              Drive 접근은 coffeeTide가 만들었거나 사용자가 선택한 파일에 한정되는 최소 권한을
              사용합니다. 분석 과정에서 Gemini의 임시 파일 저장 기능을 사용하는 경우 처리가
              끝난 뒤 삭제를 요청하며, Google 측 처리와 보관에는 Google의 정책이 적용됩니다.
            </li>
          </ul>
          <p>
            음성·회의록 분석은 선택 기능입니다. 분석 전에 Gemini로 전송되는 정보의 범위를
            확인하고 최종 분석 실행 여부를 선택할 수 있으며, 사용하지 않으면 녹음이나 전사
            텍스트를 Gemini에 전송하지 않습니다.
          </p>
        </section>

        <section>
          <h2>4. 보관과 삭제</h2>
          <p>
            계정 데이터는 서비스 이용 중 보관하고, 계정 삭제 시 Supabase의 사용자별 데이터,
            컴패니언 기억, Telegram 연결 정보 및 저장된 연동 자격정보를 함께 삭제합니다. 외부
            서비스 토큰은 연동 해제 시 서버에서 삭제합니다. 법령상 별도 보관 의무가 생기는
            경우에는 해당 기간만 분리 보관합니다.
          </p>
          <p>
            알림 중복 방지를 위한 임시 처리 키(Upstash Redis)는 최대 24시간 후 자동 만료되며,
            날씨·출퇴근·뉴스·유튜브 조회를 위한 서버 인메모리 캐시는 짧은 유효 시간(수십 초~20분)
            후 자동 삭제됩니다.
          </p>
          <p>
            개인 Google Drive에 저장된 회의 원본, 결과 파일과 완료 문서 아카이브는 사용자가 직접 관리하며,
            coffeeTide 계정을 삭제하거나 Drive 연동을 해제해도 자동으로 삭제되지 않습니다.
            해당 파일을 없애려면 Google Drive에서 직접 삭제해야 합니다.
          </p>
        </section>

        <section>
          <h2>5. 보호 조치</h2>
          <ul>
            <li>
              외부 서비스 자격정보와 세션 쿠키는 서버에서 AES-256-GCM으로 암호화하며, 세션
              쿠키에는 HttpOnly·SameSite=Lax 및 운영 환경 Secure 속성을 적용합니다.
            </li>
            <li>
              전송 구간은 HTTPS를 사용하며, 외부 웹훅 및 크론 요청은 HMAC-SHA256 서명 또는
              상수 시간 비교(timingSafeEqual)로 검증합니다.
            </li>
            <li>
              로컬 도구 실행은 1회용 승인 토큰(5분 만료)과 로그인 검증을 거치며, 서버 측 URL
              수집 기능은 내부망(SSRF) 주소 차단과 응답 크기 상한을 적용합니다.
            </li>
            <li>
              Windows 바리스타 로컬 브리지는 127.0.0.1 루프백 주소에만 바인딩되며, 6자리
              페어링 코드와 허용된 서비스 오리진 검증을 통과한 요청만 처리합니다.
            </li>
          </ul>
        </section>

        <section>
          <h2>6. 이용자의 권리</h2>
          <p>
            설정에서 외부 서비스 연동(Google·Outlook·네이버 메일·카카오메일·Notion·Telegram 등)을 해제하거나 계정을
            삭제할 수 있으며, 컴패니언 기억은 개별 수정·삭제 또는 전체 삭제할 수 있습니다.
            브라우저에 남은 게스트·로컬 데이터는 브라우저의 사이트 데이터 삭제 기능으로 제거할 수
            있습니다. Google Drive 연동을 해제하면 이후 회의 파일의 조회·저장과 분석 재개가
            중단됩니다.
          </p>
        </section>

        <section>
          <h2>7. 개인정보 문의</h2>
          <p className={styles.notice}>
            담당: {contactName}
            <br />
            이메일: <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
            <br />
            개인정보 열람·정정·삭제 및 처리 정지 요청은 위 이메일로 접수해 주시면 확인 후 신속히
            안내해 드립니다.
          </p>
        </section>
      </article>
    </main>
  );
}
