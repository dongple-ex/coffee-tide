import type { SignupEvidenceKind } from "./types";

export const SIGNUP_EVIDENCE_LABELS: Record<SignupEvidenceKind, string> = {
  welcome: "가입·환영",
  privacy_notice: "개인정보 안내",
  policy_update: "방침·약관 변경",
};

export type SignupMailKind = SignupEvidenceKind | "withdrawal";

interface SubjectRule {
  kind: SignupMailKind;
  patterns: RegExp[];
  except?: RegExp;
}

const WORK_CONTEXT = /교육|세미나|웨비나|설명회|컨퍼런스|설문|입사|채용|지원서|점검|컨설팅|\bwebinar\b|\bconference\b|\bmeetup\b|\btraining\b/i;

export const EXPLICIT_SUBJECT = /회원\s*가입\s*(을|이)?\s*(진심으로\s*|정상적으로\s*)?(환영|축하|완료|되었|됐)|개인\s*정보\s*이용\s*내역|(개인\s*정보\s*(처리|취급)\s*방침|이용\s*약관)\s*(변경|개정)\s*(안내|고지|공지)/;

export const SUBJECT_RULES: readonly SubjectRule[] = [
  {
    kind: "withdrawal",
    patterns: [
      /(회원|계정|서비스)\s*(탈퇴|삭제)(가|이)?\s*(정상적으로\s*)?(완료|처리|되었|됐)/,
      /탈퇴(가|이)?\s*(정상적으로\s*)?(완료|처리\s*(완료|되었|됐)|되었|됐)/,
      /\baccount (has been |was |is )?(now )?(deleted|closed)\b/i,
    ],
    except: /예정|방법|신청|휴면|\bwill be\b/i,
  },
  {
    kind: "policy_update",
    patterns: [
      /(개인\s*정보\s*(처리|취급|보호)\s*(방침|정책)|약관).{0,40}(변경|개정|갱신|업데이트|수정|시행|안내|고지|공지)/,
      /(변경|개정|갱신|업데이트).{0,20}(개인\s*정보\s*(처리|취급|보호)\s*(방침|정책)|약관)/,
      /(updat|chang|revis|improv|new|effective).{0,60}\b(privacy (policy|notice|statement)|terms (of (service|use)|and conditions|& conditions)|user agreement|legal terms|our (terms|policies))\b/i,
      /\b(privacy (policy|notice|statement)|terms (of (service|use)|and conditions|& conditions)|user agreement|legal terms|our (terms|policies))\b.{0,60}(updat|chang|revis|effective)/i,
    ],
    except: WORK_CONTEXT,
  },
  {
    kind: "privacy_notice",
    patterns: [
      /개인\s*정보.{0,30}(이용|수집|제공|위탁|내역|현황|통지|알림|안내|고지|동의|파기|분리|유효\s*기간|갱신|변경|업데이트|유출)/,
      /휴면\s*(계정|회원|상태|전환|예정)|장기\s*미\s*(이용|접속|사용)/,
      /\b(annual|yearly) privacy (notice|statement)\b|\b(inactive|dormant) account\b/i,
    ],
    except: WORK_CONTEXT,
  },
  {
    kind: "welcome",
    patterns: [
      /가입\s*(을|이|하신\s*것을|해\s*주셔서|에)?\s*(진심으로\s*|정말\s*|정상적으로\s*)?(환영|축하|감사|완료|되었|됐)/,
      /회원\s*가입\s*안내/,
      /오신\s*(것|걸)을?\s*(진심으로\s*)?환영/,
      /(회원|고객)?님[,!~\s]*환영(합니다|해요)/,
      /^\s*(\[[^\]]+\]\s*)?환영(합니다|해요)/,
      /계정(이|을)?\s*(생성|등록|개설)\s*(완료|되었|됐|했)/,
      /\bwelcome to\b(?!\s+(the|our) (team|company|meeting))/i,
      /^\W*welcome\b(?!\s+(back|to)\b)/i,
      /\bthank(s| you) for (signing up|joining|registering|creating (an|your)\b.{0,30}\baccount)/i,
      /\b(your|new)\b.{0,40}\baccount (has been |was |is )?(now )?(created|activated|ready)\b/i,
    ],
    except: WORK_CONTEXT,
  },
];

export const IGNORED_SUBJECT = /^\s*((re|fw|fwd|회신|전달)\s*:|[([<【]\s*광고)/i;

export const GMAIL_SEARCHES: readonly string[] = [
  [
    "가입", "회원가입", "\"회원 가입\"", "\"가입을\"", "\"가입이\"", "\"회원가입을\"", "\"회원가입이\"", "\"가입해 주셔서\"",
    "환영", "환영합니다", "환영해요", "\"계정이 생성\"", "탈퇴", "회원탈퇴", "\"회원 탈퇴\"",
    "welcome", "\"signing up\"", "\"for joining\"", "\"for registering\"", "\"account created\"", "\"account has been\"", "\"account is ready\"",
    "\"account was\"", "\"account is now\"", "\"account deleted\"", "\"account closed\"",
  ],
  [
    "개인정보", "\"개인 정보\"", "개인정보처리방침", "\"개인정보 처리방침\"", "개인정보취급방침", "\"개인정보 이용내역\"",
    "\"개인정보 이용\"", "약관", "이용약관", "서비스약관", "휴면", "휴면계정", "휴면회원", "\"장기 미이용\"", "\"장기 미접속\"",
    "privacy", "\"terms of service\"", "\"terms of use\"", "\"terms and conditions\"", "\"our terms\"", "\"user agreement\"",
    "\"legal terms\"", "\"our policies\"", "\"inactive account\"", "\"dormant account\"",
  ],
].map((terms) => `subject:(${terms.join(" OR ")}) -subject:광고 -in:sent -in:drafts -in:chats`);

export const AUTOMATED_LOCAL_PART = /(^|[._\-+])((do-?)?not?-?reply|notice|notify|notifications?|info|support|service|admin|account|accounts|help|master|webmaster|privacy|cs|member|members|welcome)(?=$|[._\-+\d])/i;

export const PERSONAL_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "naver.com", "hanmail.net", "daum.net", "kakao.com", "nate.com",
  "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "yahoo.com", "yahoo.co.kr",
  "proton.me", "protonmail.com",
]);

export const BULK_MAIL_DOMAINS = new Set([
  "stibee.com", "stibee.net", "sendgrid.net", "sendgrid.com", "mcsv.net", "mcdlv.net", "rsgsv.net", "mailchimpapp.net",
  "amazonses.com", "mailgun.org", "mailgun.net", "sparkpostmail.com", "hubspotemail.net", "sendinblue.com", "brevosend.com",
  "mailjet.com", "exacttarget.com", "createsend.com", "intercom-mail.com", "zendesk.com", "freshdesk.com", "shopifyemail.com",
]);

export const DOMAIN_ALIASES: Readonly<Record<string, string>> = {
  "facebookmail.com": "facebook.com",
  "navercorp.com": "naver.com",
  "kakaocorp.com": "kakao.com",
  "redditmail.com": "reddit.com",
  "discordapp.com": "discord.com",
  "makenotion.com": "notion.so",
};

export const SECOND_LEVEL_SUFFIXES = new Set([
  "co.kr", "or.kr", "go.kr", "ne.kr", "ac.kr", "re.kr", "pe.kr", "seoul.kr",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp", "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.au", "net.au", "org.au", "com.cn", "com.tw", "com.hk", "com.sg", "com.br", "co.in", "co.nz", "com.vn",
]);
