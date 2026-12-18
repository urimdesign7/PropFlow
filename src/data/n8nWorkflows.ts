import type { CodeFileEntry } from "./pythonCodebase";

const n8nPipeline1 = {
  name: "[Pipeline 1] 일일 부동산 뉴스 브리핑 자동화 (Google 뉴스 RSS 1차 + Gemini 폴백 + HITL)",
  nodes: [
    {
      id: "1",
      name: "매일 오전 8시 Cron",
      type: "n8n-nodes-base.scheduleTrigger",
      typeVersion: 1.2,
      position: [140, 300],
      parameters: {
        rule: {
          interval: [{ field: "cronExpression", expression: "0 8 * * *" }],
        },
      },
    },
    {
      id: "2",
      name: "1차 Google 뉴스 RSS 수집 (키 불필요 · 무료)",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [360, 300],
      onError: "continueRegularOutput",
      parameters: {
        method: "GET",
        url: "https://news.google.com/rss/search",
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: "q", value: "부동산 정책 OR 아파트 분양 OR 기준금리" },
            { name: "hl", value: "ko" },
            { name: "gl", value: "KR" },
            { name: "ceid", value: "KR:ko" },
          ],
        },
      },
    },
    {
      id: "2b",
      name: "RSS XML 파싱",
      type: "n8n-nodes-base.xml",
      typeVersion: 1,
      position: [540, 300],
      parameters: {
        mode: "xmlToJson",
        dataPropertyName: "data",
      },
    },
    {
      id: "3",
      name: "RSS 수집 성공 여부 (실패 시 폴백)",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [720, 300],
      parameters: {
        conditions: {
          number: [{ value1: "={{ ($json.rss?.channel?.item || []).length }}", operation: "largerEqual", value2: 1 }],
        },
      },
    },
    {
      id: "4a",
      name: "Gemini HTML 구조화 (RSS 수집분 · 검색 미사용)",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [960, 180],
      parameters: {
        method: "POST",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "x-goog-api-key", value: "={{ $env.GEMINI_API_KEY }}" }],
        },
        sendBody: true,
        specifyBody: "json",
        jsonBody:
          '={"contents":[{"parts":[{"text":"아래 Google 뉴스 RSS 기사를 중복 제거하고 브리핑 발행용 JSON(seo_title, slug, meta_description, summary_3lines, html_content)으로 작성해줘: " + JSON.stringify(($json.rss?.channel?.item || []).slice(0, 10))}]}],"generationConfig":{"responseMimeType":"application/json"}}',
      },
    },
    {
      id: "4b",
      name: "2차 폴백 Gemini Google Search 수집",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [880, 420],
      parameters: {
        method: "POST",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "x-goog-api-key", value: "={{ $env.GEMINI_API_KEY }}" }],
        },
        sendBody: true,
        specifyBody: "json",
        jsonBody:
          '={"contents":[{"parts":[{"text":"오늘({{ $now.format(\'yyyy-MM-dd\') }}) 기준 최근 48시간 대한민국 부동산 정책, 아파트 분양, 기준금리 최신 뉴스 핵심 5건을 검색해 팩트와 수치 중심으로 요약해줘."}]}],"tools":[{"google_search":{}}]}',
      },
      retryOnFail: true,
      maxTries: 3,
    },
    {
      id: "4c",
      name: "폴백 결과 HTML 구조화",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1120, 420],
      parameters: {
        method: "POST",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "x-goog-api-key", value: "={{ $env.GEMINI_API_KEY }}" }],
        },
        sendBody: true,
        specifyBody: "json",
        jsonBody:
          '={"contents":[{"parts":[{"text":"아래 검색 브리프를 중복 제거하고 브리핑 발행용 JSON(seo_title, slug, meta_description, summary_3lines, html_content)으로 작성해줘: " + JSON.stringify($json.candidates[0].content.parts[0].text)}]}],"generationConfig":{"responseMimeType":"application/json"}}',
      },
    },
    {
      id: "5",
      name: "HITL 텔레그램 승인 대기 (출처 확인)",
      type: "n8n-nodes-base.telegram",
      typeVersion: 1.2,
      position: [1380, 300],
      parameters: {
        operation: "sendAndWait",
        chatId: "={{ $env.TELEGRAM_ADMIN_CHAT_ID }}",
        message:
          "📰 [일일 부동산 브리핑 승인 요청]\n제목: {{ JSON.parse($json.candidates[0].content.parts[0].text).seo_title }}\n요약: {{ JSON.parse($json.candidates[0].content.parts[0].text).summary_3lines }}",
        approvalOptions: {
          values: {
            approvalType: "double",
            approveLabel: "✅ 승인 후 브리핑 발송",
            disapproveLabel: "❌ 반려",
          },
        },
      },
    },
    {
      id: "6",
      name: "승인 여부 분기",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [1620, 300],
      parameters: {
        conditions: {
          boolean: [{ value1: "={{ $json.data.approved }}", value2: true }],
        },
      },
    },
    {
      id: "7",
      name: "텔레그램 최종 브리핑 발송 완료 알림",
      type: "n8n-nodes-base.telegram",
      typeVersion: 1.2,
      position: [1880, 220],
      parameters: {
        chatId: "={{ $env.TELEGRAM_ADMIN_CHAT_ID }}",
        text: "✅ 부동산 일일 브리핑 승인 및 발송 확정 완료",
      },
    },
  ],
  connections: {
    "매일 오전 8시 Cron": { main: [[{ node: "1차 Google 뉴스 RSS 수집 (키 불필요 · 무료)", type: "main", index: 0 }]] },
    "1차 Google 뉴스 RSS 수집 (키 불필요 · 무료)": { main: [[{ node: "RSS XML 파싱", type: "main", index: 0 }]] },
    "RSS XML 파싱": { main: [[{ node: "RSS 수집 성공 여부 (실패 시 폴백)", type: "main", index: 0 }]] },
    "RSS 수집 성공 여부 (실패 시 폴백)": {
      main: [
        [{ node: "Gemini HTML 구조화 (RSS 수집분 · 검색 미사용)", type: "main", index: 0 }],
        [{ node: "2차 폴백 Gemini Google Search 수집", type: "main", index: 0 }],
      ],
    },
    "Gemini HTML 구조화 (RSS 수집분 · 검색 미사용)": { main: [[{ node: "HITL 텔레그램 승인 대기 (출처 확인)", type: "main", index: 0 }]] },
    "2차 폴백 Gemini Google Search 수집": { main: [[{ node: "폴백 결과 HTML 구조화", type: "main", index: 0 }]] },
    "폴백 결과 HTML 구조화": { main: [[{ node: "HITL 텔레그램 승인 대기 (출처 확인)", type: "main", index: 0 }]] },
    "HITL 텔레그램 승인 대기 (출처 확인)": { main: [[{ node: "승인 여부 분기", type: "main", index: 0 }]] },
    "승인 여부 분기": { main: [[{ node: "텔레그램 최종 브리핑 발송 완료 알림", type: "main", index: 0 }], []] },
  },
};

const n8nPipeline2 = {
  name: "[Pipeline 2] 주소 기반 매물 쇼츠 & SNS 자동 배포 (예외처리 + HITL)",
  nodes: [
    {
      id: "1",
      name: "매물 접수 Webhook / 폼",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2,
      position: [140, 320],
      parameters: {
        path: "property-shorts-intake",
        httpMethod: "POST",
        responseMode: "onReceived",
      },
    },
    {
      id: "2",
      name: "행안부 도로명주소 검증",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [380, 320],
      parameters: {
        url: "https://business.juso.go.kr/addrlink/addrLinkApi.do",
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: "confmKey", value: "={{ $env.JUSO_API_KEY }}" },
            { name: "keyword", value: "={{ $json.body.address }}" },
            { name: "resultType", value: "json" },
          ],
        },
      },
    },
    {
      id: "3",
      name: "주소 유효성 분기 (오입력 감지)",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [620, 320],
      parameters: {
        conditions: {
          number: [{ value1: "={{ ($json.results.juso || []).length }}", operation: "largerEqual", value2: 1 }],
        },
      },
    },
    {
      id: "3b",
      name: "주소 오입력 재요청 알림 (예외처리)",
      type: "n8n-nodes-base.telegram",
      typeVersion: 1.2,
      position: [860, 520],
      parameters: {
        chatId: "={{ $node['매물 접수 Webhook / 폼'].json.body.chat_id || $env.TELEGRAM_ADMIN_CHAT_ID }}",
        text: "⚠️ 입력하신 주소({{ $node['매물 접수 Webhook / 폼'].json.body.address }})를 찾을 수 없습니다.\n시/구/동 + 번지 또는 아파트 단지명을 포함해 다시 전송해 주세요.",
      },
    },
    {
      id: "4a",
      name: "국토부 건축물대장 총괄표제부 API",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [880, 180],
      parameters: {
        url: "https://apis.data.go.kr/1613000/BldRgstHubService/getBrRecapTitleInfo",
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: "serviceKey", value: "={{ $env.DATA_GO_KR_SERVICE_KEY }}" },
            { name: "sigunguCd", value: "={{ $json.results.juso[0].admCd.slice(0,5) }}" },
            { name: "bjdongCd", value: "={{ $json.results.juso[0].admCd.slice(5,10) }}" },
            { name: "bun", value: "={{ String($json.results.juso[0].lnbrMnnm).padStart(4,'0') }}" },
            { name: "ji", value: "={{ String($json.results.juso[0].lnbrSlno).padStart(4,'0') }}" },
            { name: "_type", value: "json" },
          ],
        },
      },
      retryOnFail: true,
      maxTries: 3,
    },
    {
      id: "4b",
      name: "국토부 아파트 실거래가 상세 API",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [880, 360],
      parameters: {
        url: "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev",
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: "serviceKey", value: "={{ $env.DATA_GO_KR_SERVICE_KEY }}" },
            { name: "LAWD_CD", value: "={{ $json.results.juso[0].admCd.slice(0,5) }}" },
            { name: "DEAL_YMD", value: "={{ $now.format('yyyyMM') }}" },
          ],
        },
      },
      retryOnFail: true,
      maxTries: 3,
    },
    {
      id: "5",
      name: "매물 스펙 병합 & LLM 쇼츠 대본 생성",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1140, 260],
      parameters: {
        method: "POST",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "x-goog-api-key", value: "={{ $env.LLM_API_KEY }}" }],
        },
        sendBody: true,
        specifyBody: "json",
        jsonBody:
          '={"contents":[{"parts":[{"text":"국토부 건축물대장/실거래가 데이터와 호가를 기반으로 1080x1920 쇼츠 컷별 자막과 릴스/유튜브 캡션을 JSON으로 생성해줘"}]}],"generationConfig":{"responseMimeType":"application/json"}}',
      },
    },
    {
      id: "6",
      name: "Creatomate 1080x1920 MP4 렌더링",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1380, 260],
      parameters: {
        method: "POST",
        url: "https://api.creatomate.com/v1/renders",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "Authorization", value: "=Bearer {{ $env.CREATOMATE_API_KEY }}" }],
        },
        sendBody: true,
        specifyBody: "json",
        jsonBody:
          '={"template_id":"{{ $env.CREATOMATE_TEMPLATE_ID }}","output_format":"mp4","width":1080,"height":1920,"modifications":{"Subtitle-1":"{{ $json.cuts[0].subtitle }}"}}',
      },
    },
    {
      id: "7",
      name: "HITL 쇼츠 영상 검수 & 승인 대기",
      type: "n8n-nodes-base.telegram",
      typeVersion: 1.2,
      position: [1620, 260],
      parameters: {
        operation: "sendAndWait",
        chatId: "={{ $env.TELEGRAM_ADMIN_CHAT_ID }}",
        message: "🎬 매물 쇼츠 렌더링 완료!\n영상 미리보기: {{ $json[0].url }}\n게시 승인 여부를 선택하세요.",
        approvalOptions: {
          values: {
            approvalType: "double",
            approveLabel: "🚀 릴스 + 쇼츠 게시",
            disapproveLabel: "❌ 반려",
          },
        },
      },
    },
    {
      id: "8a",
      name: "Meta Graph API (Instagram Reels)",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1880, 160],
      parameters: {
        method: "POST",
        url: "=https://graph.facebook.com/v21.0/{{ $env.META_IG_USER_ID }}/media",
        sendQuery: true,
        queryParameters: {
          parameters: [
            { name: "media_type", value: "REELS" },
            { name: "video_url", value: "={{ $node['Creatomate 1080x1920 MP4 렌더링'].json[0].url }}" },
            { name: "access_token", value: "={{ $env.META_PAGE_ACCESS_TOKEN }}" },
          ],
        },
      },
    },
    {
      id: "8b",
      name: "YouTube Data API v3 (Shorts 초안)",
      type: "n8n-nodes-base.youTube",
      typeVersion: 1,
      position: [1880, 360],
      parameters: {
        resource: "video",
        operation: "upload",
        title: "={{ $node['매물 스펙 병합 & LLM 쇼츠 대본 생성'].json.youtube_shorts_title }} #Shorts",
        options: {
          privacyStatus: "private",
        },
      },
    },
  ],
  connections: {
    "매물 접수 Webhook / 폼": { main: [[{ node: "행안부 도로명주소 검증", type: "main", index: 0 }]] },
    "행안부 도로명주소 검증": { main: [[{ node: "주소 유효성 분기 (오입력 감지)", type: "main", index: 0 }]] },
    "주소 유효성 분기 (오입력 감지)": {
      main: [
        [
          { node: "국토부 건축물대장 총괄표제부 API", type: "main", index: 0 },
          { node: "국토부 아파트 실거래가 상세 API", type: "main", index: 0 },
        ],
        [{ node: "주소 오입력 재요청 알림 (예외처리)", type: "main", index: 0 }],
      ],
    },
    "국토부 건축물대장 총괄표제부 API": {
      main: [[{ node: "매물 스펙 병합 & LLM 쇼츠 대본 생성", type: "main", index: 0 }]],
    },
    "국토부 아파트 실거래가 상세 API": {
      main: [[{ node: "매물 스펙 병합 & LLM 쇼츠 대본 생성", type: "main", index: 0 }]],
    },
    "매물 스펙 병합 & LLM 쇼츠 대본 생성": {
      main: [[{ node: "Creatomate 1080x1920 MP4 렌더링", type: "main", index: 0 }]],
    },
    "Creatomate 1080x1920 MP4 렌더링": {
      main: [[{ node: "HITL 쇼츠 영상 검수 & 승인 대기", type: "main", index: 0 }]],
    },
    "HITL 쇼츠 영상 검수 & 승인 대기": {
      main: [
        [
          { node: "Meta Graph API (Instagram Reels)", type: "main", index: 0 },
          { node: "YouTube Data API v3 (Shorts 초안)", type: "main", index: 0 },
        ],
      ],
    },
  },
};

export const N8N_WORKFLOW_FILES: CodeFileEntry[] = [
  {
    path: "n8n/pipeline1_daily_real_estate_blog.json",
    language: "json",
    summary: "n8n 바로 가져오기(Import) 가능한 파이프라인 1 전체 워크플로우 JSON",
    content: JSON.stringify(n8nPipeline1, null, 2),
  },
  {
    path: "n8n/pipeline2_property_shorts_sns.json",
    language: "json",
    summary: "주소 오입력 재요청 분기 및 HITL 승인 게이트가 포함된 파이프라인 2 n8n JSON",
    content: JSON.stringify(n8nPipeline2, null, 2),
  },
];
