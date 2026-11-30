import type { StoryEpisode } from "./baristaStory";

export const ETHAN_STORY_TITLE = "마지막 주문";

export const ETHAN_STORY_EPISODES: readonly StoryEpisode[] = [
  {
    id: "first-cup",
    required: 0,
    rank: "새내기 바리스타",
    title: "저울 위에 올라온 하루",
    summary: "카페 Tide의 첫 근무 날, 잔을 깨뜨린 에단이 동으로 만든 낡은 커피 저울에서 이상한 장면을 본다.",
    decision: {
      afterPanel: 2,
      prompt: "손님을 따뜻한 자리로 안내한 뒤, 에단은 어떻게 맞이할까요?",
      options: [
        {
          id: "ask-one-question",
          label: "부담 없는 질문을 한 번 건넨다",
          response: "에단: 어떤 하루였는지, 괜찮으시면 한 가지만 여쭤볼게요. 답은 천천히 하셔도 돼요.",
          scene: {
            episodeId: "unfinished-order",
            panelIndex: 1,
            caption: "마감 한 시간 전, 손님이 돌아왔다. 새 사원증에는 ‘{{material}}’ 표기가 보였다. 아까 질문을 건넸던 에단은 오늘 가장 마음에 걸렸던 일이 무엇인지 물었다. 손님은 맨 위의 메모부터 펼쳤다.",
            dialogue: "손님: 제가 보낼 답장을 기다리는 동료가 있어요. 그분 이야기부터 해도 될까요?",
          },
        },
        {
          id: "leave-room-for-silence",
          label: "물을 건네고 말을 꺼낼 때까지 기다린다",
          response: "에단: 물을 한 잔 두고 갈게요. 이야기하고 싶어지면 그때 불러 주세요.",
          scene: {
            episodeId: "unfinished-order",
            panelIndex: 1,
            caption: "마감 한 시간 전, 손님이 돌아왔다. 새 사원증에는 ‘{{material}}’ 표기가 보였다. 에단은 물을 내려놓고 카운터로 돌아가 잔을 닦았다. 손님은 메모를 모두 펼친 다음 먼저 에단을 불렀다.",
            dialogue: "손님: 잠깐 조용히 앉아 있으니 적어 둔 것부터 보이네요. 시간 되실 때 같이 봐 주실래요?",
          },
        },
      ],
    },
    panels: [
      {
        caption: "영업 시작까지 오 분. 신입 바리스타 에단은 카페 Tide의 카운터 앞에서 첫 주문에 쓸 잔을 몇 번이나 다시 셌다.",
        imageAlt: "영업 전 조용한 카페 Tide 카운터 앞에 긴장한 에단이 서 있다.",
        imageHeight: 445,
        dialogue: "에단: 원두, 물, 잔. 뭘 먼저 꺼내야 했더라?",
      },
      {
        caption: "서둘러 잔을 뒤집다 바닥에 떨어뜨렸다. 선배는 깨진 조각이 있는 곳을 손으로 가리키고, 에단에게 따뜻한 물에 적신 행주를 건넸다.",
        imageAlt: "깨진 잔 옆에서 선배가 당황한 에단에게 행주를 건넨다.",
        imageHeight: 445,
        dialogue: "선배: 손부터 봐. 손님이 와도 괜찮아. 잠깐 기다려 달라고 하면 돼.",
      },
      {
        caption: "첫 손님이 들어오자 에단은 낡은 동 저울 위에 새 잔을 올렸다. 김 속에 빗속 정류장과 읽다 만 수첩이 스쳤다. 손님이 조금 전까지 보내고 온 하루 같았다.",
        imageAlt: "낡은 동 저울에 놓인 커피잔의 김 사이로 낯선 사람의 하루가 어른거린다.",
        imageHeight: 450,
        dialogue: "에단: 비를 맞고 오셨어요? 괜찮으시면 따뜻한 자리로 안내할게요.",
      },
    ],
  },
  {
    id: "unfinished-order",
    required: 1,
    rank: "견습 바리스타",
    title: "식어 버린 커피 한 잔",
    summary: "퇴근 무렵 메모를 들고 돌아온 손님을 만난 에단은 상대의 말을 끝까지 듣고 함께 순서를 정하는 법을 배운다.",
    decision: {
      afterPanel: 2,
      prompt: "에단도 점심마다 주문이 쌓입니다. 방금 나눈 대화에서 무엇을 가져갈까요?",
      options: [
        {
          id: "order-the-tickets",
          label: "먼저 내보낼 주문을 두 장만 고른다",
          response: "에단: 주문표를 다 펼쳐 들고 고민하곤 했어요. 다음에는 먼저 나갈 두 장을 카운터 앞에 놓을게요.",
          scene: {
            episodeId: "second-pour",
            panelIndex: 1,
            caption: "점심 줄이 길어지자 에단은 가장 먼저 들어온 주문표 두 장을 카운터 앞으로 옮겼다. 동료가 먼저 나온 찬 음료를 쟁반에 올렸고 에단은 그 옆에서 따뜻한 주문을 내렸다.",
            dialogue: "에단: 여기 놓인 두 잔이 먼저예요. 찬 음료를 내보내 주시면 저는 드립을 이어갈게요.",
          },
        },
        {
          id: "ask-for-one-part",
          label: "동료에게 먼저 부탁할 일 한 가지를 정한다",
          response: "에단: ‘다 좀 도와줘요’ 하면 동료도 어디부터 볼지 헷갈리죠. 다음에는 맡길 한 가지를 말할게요.",
          scene: {
            episodeId: "second-pour",
            panelIndex: 1,
            caption: "점심 손님들이 들이닥치자 에단은 찬 음료 주문표를 따로 모아 동료 쪽에 뒀다. 동료가 쟁반 하나를 가져왔고 에단은 뜨거운 주전자 곁에 자리를 잡았다.",
            dialogue: "에단: 찬 음료 주문을 맡아 주실래요? 저는 드립을 맡고, 새 주문이 쌓이면 그때 다시 나눠요.",
          },
        },
      ],
    },
    panels: [
      {
        caption: "퇴근 시간의 카페 구석. 점심에 급히 나간 손님의 의자는 비었고, 한 모금도 마시지 못한 커피는 식어 있었다.",
        imageAlt: "퇴근 무렵 불빛 아래 비어 있는 의자와 식은 커피잔이 보인다.",
        imageHeight: 326,
        dialogue: "에단: 아까 다녀오시겠다고 하셨는데. 무슨 일이 있었나 봐요.",
      },
      {
        caption: "마감 한 시간 전, 그 손님이 돌아왔다. 새 사원증에는 ‘{{material}}’ 표기가 보였다. 손님이 크기가 다른 메모들을 펼치자 에단은 물을 건네고 이야기가 끝날 때까지 기다렸다.",
        imageAlt: "업무에 지친 신입 직원이 두 손으로 흩어진 업무 메모를 테이블에 내려놓는다.",
        imageHeight: 323,
        material: { kind: "person", fallback: "신입 직원" },
        dialogue: "손님: 답장도 보고서도 밀렸어요. 다 오늘 하라고 들었는데, 뭐부터 해야 할지 모르겠어요.",
      },
      {
        caption: "에단은 새로 내린 커피를 내려놓았다. 손님은 메모를 내려다보다가 누군가 자기 답장을 기다리고 있다는 걸 떠올렸다. 동 저울에 보이던 잿빛 김이 서서히 옅어졌다.",
        imageAlt: "에단이 따뜻한 커피를 건네고 손님이 여러 메모 중 첫 번째로 할 일을 고른다.",
        imageHeight: 327,
        dialogue: "에단: 오늘 한 가지만 같이 골라 볼까요? 이 중에서 누군가 답을 기다리는 일이 있나요?",
      },
    ],
  },
  {
    id: "second-pour",
    required: 3,
    rank: "담당 바리스타",
    title: "두 번째로 따르는 사람",
    summary: "혼자 익힌 추출법을 동료와 나누자, 점심의 긴 주문표가 조금씩 줄어든다.",
    panels: [
      {
        caption: "문을 열기 전 에단은 타이머를 켜고 작업대에 도구를 놓았다. 손에 먼저 잡힌 건 ‘{{material}}’. 같은 원두와 같은 물로 두 잔을 내리며 물줄기 굵기만 바꿨다.",
        imageAlt: "이른 아침 에단이 타이머 앞에서 연습한 두 잔의 추출 표본을 비교한다.",
        imageHeight: 473,
        material: { kind: "tool", fallback: "계량 스푼" },
        dialogue: "에단: 두 잔 다 적어 둬야 내일도 같은 맛을 낼 수 있겠어.",
      },
      {
        caption: "점심 손님이 한꺼번에 들이닥쳤다. 에단이 주문표를 한 손에 다 쥐자 동료가 빈 쟁반을 밀어 넣었다. 두 사람은 따뜻한 주문과 찬 주문을 나눴다.",
        imageAlt: "점심에 붐비는 카페에서 에단과 동료가 쌓인 주문표를 나눠 가진다.",
        imageHeight: 413,
        dialogue: "에단: 드립은 제가 맡을게요. 먼저 나갈 찬 음료를 골라 주실래요?",
      },
      {
        caption: "마지막 음료를 내보낸 뒤 동료가 동 저울에 빈 잔을 올렸다. 오전에는 바늘이 한참 떨리더니 이번에는 가볍게 움직였다. 둘은 잠시 잔을 바라보다 같이 웃었다.",
        imageAlt: "동 저울에 놓인 빈 잔을 보며 에단과 동료가 나란히 웃는다.",
        imageHeight: 454,
        dialogue: "동료: 이제 네가 물 한 잔 마실 차례야. 여기 정리는 내가 할게.",
      },
    ],
  },
  {
    id: "rush-hour",
    required: 6,
    rank: "교대 책임자",
    title: "비가 모든 불을 껐을 때",
    summary: "거리의 전기가 끊긴 저녁, 에단이 동료와 손님들에게 각각 할 수 있는 일을 부탁한다.",
    decision: {
      afterPanel: 2,
      prompt: "정전이 끝난 뒤, 그날 배운 걸 다음 교대조에 어떻게 건넬까요?",
      options: [
        {
          id: "talk-through-the-shift",
          label: "동료와 각자 본 일을 차례로 이야기한다",
          response: "에단: 저는 카운터밖에 못 봤어요. 줄 끝에 있던 분과 손전등을 든 동료가 본 것도 들어 둘게요.",
          scene: {
            episodeId: "house-blend",
            panelIndex: 0,
            caption: "몇 해 뒤, 새내기 바리스타가 추출 중 손을 멈췄다. 에단은 정전 날 동료에게 어디가 먼저 보였는지 물었던 일을 떠올렸다. 후배의 주전자를 받아 들기 전에 손을 멈춘 이유부터 물었다.",
            dialogue: "에단: 첫 잔을 내리면서 어디에서 망설였나요? 다음 잔을 내리기 전에 그 부분부터 같이 봐요.",
          },
        },
        {
          id: "leave-three-lines",
          label: "다음에도 쓸 수 있게 순서를 세 줄로 남긴다",
          response: "에단: 통로를 비우고, 바꿀 주문을 알리고, 맡은 사람을 확인하기. 다음 사람이 바로 찾을 수 있게 적어 둘게요.",
          scene: {
            episodeId: "house-blend",
            panelIndex: 0,
            caption: "몇 해 뒤, 새내기 바리스타가 첫 잔을 내리려 하자 에단은 정전 날 쓴 메모를 작업대에 놓았다. 후배는 그 메모처럼 자기 추출 순서를 짧게 적고, 순서를 바꿔 보고 싶은 곳에 동그라미를 쳤다.",
            dialogue: "에단: 바꾼 이유도 한 줄만 남겨 주세요. 다음 사람이 읽고 이어갈 수 있으면 그걸로 충분해요.",
          },
        },
      ],
    },
    panels: [
      {
        caption: "폭우가 쏟아지자 거리에 불이 하나둘 꺼졌다. 카페의 기계도 멈췄지만 비를 피하려는 손님들의 줄은 문밖까지 이어졌다.",
        imageAlt: "정전으로 어두워진 건물과 빗속 카페 줄이 보인다.",
        imageHeight: 447,
        dialogue: "동료: 기계가 멈췄어요. 이미 받은 주문은 어떡하죠?",
      },
      {
        caption: "에단은 주문표를 내려놓고 통로부터 비웠다. 동료는 손전등으로 카운터를 비췄다. 에단이 보온통의 물로 드립을 하는 동안 손님들은 서로의 잔을 받아 건넸다.",
        imageAlt: "손전등 아래에서 에단이 핸드드립을 하고 손님과 동료가 잔을 건넨다.",
        imageHeight: 449,
        dialogue: "에단: 기계는 아직 안 켜져요. 드립으로 바꿔도 괜찮은 분부터 따뜻한 잔을 드릴게요.",
      },
      {
        caption: "카운터의 작은 등불이 주전자와 잔에 반사되며 테이블을 하나씩 비췄다. 줄 끝에 있던 손님이 의자를 옮겨 처음 만난 사람 옆에 앉았다.",
        imageAlt: "따뜻한 카페 등불이 나란한 테이블과 서로 자리를 내어 주는 사람들을 비춘다.",
        imageHeight: 443,
        dialogue: "에단: 다친 분이 없는지 확인했어요. 잠깐 숨 돌리고, 빠진 주문을 같이 찾아봐요.",
      },
    ],
  },
  {
    id: "house-blend",
    required: 10,
    rank: "선임 바리스타",
    title: "낡은 레시피의 빈칸",
    summary: "수년 뒤, 에단은 처음 돌아왔던 손님과 새 원두를 시험하며 후배에게 자기 방식으로 판단할 자리를 내어 준다.",
    panels: [
      {
        caption: "몇 해가 지나 에단 곁에도 신입 바리스타가 섰다. 후배가 첫 잔을 내리고 물어볼 때마다 에단은 손을 뻗던 버릇을 고치고 잠깐 기다렸다.",
        imageAlt: "수년 뒤 에단이 추출을 연습하는 새내기 바리스타를 카운터 곁에서 지켜본다.",
        imageHeight: 447,
        dialogue: "에단: 제가 맛을 말하기 전에, 먼저 어떤 향이 났는지 들려줄래요?",
      },
      {
        caption: "오래전 식은 잔을 두고 갔던 손님이 이번엔 원두 봉지를 들고 찾아왔다. 손님은 ‘{{material}}’에 쓰던 표를 본떠 원두 배합 두 가지를 나란히 적었다. 에단은 후배가 고른 비율대로 새 원두를 섞었다.",
        imageAlt: "돌아온 손님과 에단이 오래된 레시피 옆에서 새 원두를 블렌딩한다.",
        imageHeight: 446,
        material: { kind: "document", fallback: "추출 기록" },
        dialogue: "손님: 예전엔 할 일을 고르는 것도 어려웠는데, 요즘은 팀원에게 먼저 뭐가 보이냐고 물어요.",
      },
      {
        caption: "사람들은 같은 식탁에 앉아 두 가지 커피를 맛봤다. 곁들임 메뉴는 ‘{{material}}’. 무엇이 좋아졌는지 한 사람씩 이야기했고 후배가 그날의 판단을 레시피 뒷장에 적었다.",
        imageAlt: "에단과 후배, 손님들이 같은 식탁에 둘러앉아 커피와 각자의 경험을 나눈다.",
        imageHeight: 446,
        material: { kind: "food", fallback: "버터 쿠키" },
        dialogue: "후배: 단골이 익숙한 맛은 살리고 싶대요. 내일은 새 원두를 조금만 덜 넣어 볼게요.",
      },
    ],
  },
  {
    id: "last-order",
    required: 16,
    rank: "카페 마스터",
    title: "오늘의 마지막 주문",
    summary: "십 년 차 에단이 마감 직전 마지막 커피를 내리고, 내일의 첫 잔을 후배에게 맡긴다.",
    panels: [
      {
        caption: "십 년 차가 된 에단은 마감 직전 문을 열고 들어온 손님의 마지막 주문을 받았다. 손님은 커피 이름을 말하고 나서 잠시 머뭇거렸다. 에단은 주문표를 덮고 들어 주었다.",
        imageAlt: "영업이 끝나가는 카페에서 십 년 차 에단이 오늘의 마지막 주문을 받는다.",
        imageHeight: 447,
        dialogue: "손님: 함께 일한 동료에게 오늘 고맙다는 말을 못 했어요. 한 잔 더 포장해도 될까요?",
      },
      {
        caption: "에단은 두 잔을 내보내고 조심스럽게 낡은 동 저울을 들어 후배 쪽으로 밀었다. 저울 아래에는 첫날 선배에게 받았던 행주처럼 따뜻한 행주가 한 장 놓여 있었다.",
        imageAlt: "에단이 낡은 동 저울을 두 손으로 받쳐 후배에게 건넨다.",
        imageHeight: 445,
        dialogue: "에단: 내일 첫 잔은 자네가 내려요. 어디서 막힐지 모르니 저는 옆에서 물을 끓일게요.",
      },
      {
        caption: "다음 날 아침, 에단은 Tide의 열린 문으로 들어오는 동료들을 맞았다. 후배가 첫 잔의 무게를 달았다. 에단은 그 옆에서 함께 손님이 앉을 자리를 닦았다.",
        imageAlt: "아침 햇살이 드는 Tide의 열린 문 앞에서 에단이 출근하는 동료들을 맞이한다.",
        imageHeight: 447,
        dialogue: "에단: 좋은 아침이에요. 오늘 첫 주문은 같이 받을까요?",
      },
    ],
  },
];

export const ETHAN_STORY_CUES: Readonly<Record<string, {
  panelIndex: number;
  keywords: readonly string[];
  before: string;
  after: string;
}>> = {
  "first-cup": {
    panelIndex: 0,
    keywords: ["준비", "점검", "체크리스트", "검토", "계획", "checklist", "plan"],
    before: "에단: 오늘 할 일에 ‘",
    after: "’ 항목이 있네요. 문을 열기 전처럼, 먼저 준비할 것부터 차분히 꺼내 볼까요?",
  },
  "unfinished-order": {
    panelIndex: 2,
    keywords: ["우선순위", "마감", "답장", "기한", "보고서", "deadline", "reply", "priority"],
    before: "에단: 오늘 제목에서 ‘",
    after: "’ 부분이 눈에 들어오네요. 한 잔 마시는 동안 이 일의 첫 단계를 골라 볼까요?",
  },
  "second-pour": {
    panelIndex: 1,
    keywords: ["협업", "분담", "비교", "실험", "재현", "테스트", "test", "review"],
    before: "에단: ‘",
    after: "’ 항목을 주문표 옆에 적었어요. 혼자 할 부분과 함께 확인할 부분을 나누면 어떨까요?",
  },
  "rush-hour": {
    panelIndex: 1,
    keywords: ["장애", "복구", "긴급", "대응", "대체", "연락", "incident", "recovery"],
    before: "에단: 할 일에 ‘",
    after: "’ 항목이 있네요. 카페의 불이 꺼졌을 때도 지금 가능한 일부터 하나씩 나눴어요.",
  },
  "house-blend": {
    panelIndex: 2,
    keywords: ["피드백", "리뷰", "개선", "회고", "교육", "온보딩", "feedback", "review", "onboarding"],
    before: "에단: 오늘 적어 둔 ‘",
    after: "’ 항목이 우리 레시피를 떠올리게 하네요. 누구의 의견을 먼저 들어 보면 좋을까요?",
  },
  "last-order": {
    panelIndex: 1,
    keywords: ["인수인계", "후배", "공유", "멘토링", "문서화", "handoff", "mentoring"],
    before: "에단: ‘",
    after: "’ 항목을 보니 방금 저울을 건네던 순간이 생각나요. 다음 사람이 곧바로 시작할 수 있게 한 줄 남겨 볼까요?",
  },
};
