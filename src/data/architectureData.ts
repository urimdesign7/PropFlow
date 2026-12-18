export type PipelineId = "pipeline1" | "pipeline2";

export type NodeCategory =
  | "trigger"
  | "api"
  | "ai"
  | "media"
  | "hitl"
  | "publish"
  | "error";

export interface ArchitectureNode {
  id: string;
  pipeline: PipelineId;
  step: string;
  title: string;
  subtitle: string;
  category: NodeCategory;
  pythonModule: string;
  runtimeComponent: string;
  costNote: string;
  description: string;
  inputContract: string;
  outputContract: string;
  errorHandling: string;
  requiredEnvVars: string[];
}

export interface ApiKeySpec {
  id: string;
  pipeline: "공통" | "파이프라인 1" | "파이프라인 2";
  service: string;
  envVars: string[];
  provider: string;
  authMethod: string;
  quotaNote: string;
  securityNote: string;
}

export interface ErrorHandlingCase {
  id: string;
  pipeline: "파이프라인 1" | "파이프라인 2" | "공통";
  errorType: string;
  triggerCondition: string;
  automatedRecovery: string;
  userOrAdminAction: string;
}

export interface SampleNewsArticle {
  id: string;
  keyword: "부동산 정책" | "아파트 분양" | "기준금리";
  title: string;
  description: string;
  pubDate: string;
  source: string;
  link: string;
}

export const PIPELINE_1_NODES: ArchitectureNode[] = [
  {
    id: "p1-cron",
    pipeline: "pipeline1",
    step: "01",
    title: "매일 오전 08:00 자체 스케줄 트리거",
    subtitle: "FastAPI 내장 APScheduler Cron (Asia/Seoul · 추가 스케줄러 비용 0원)",
    category: "trigger",
    pythonModule: "app/main.py → scheduler.add_job(..., hour=8, minute=0)",
    runtimeComponent: "Docker FastAPI Container (단일 VPS 내장)",
    costNote: "추가 비용 0원 (VPS 포함)",
    description:
      "외부 유료 스케줄러나 n8n Cloud 없이 FastAPI 컨테이너 내부 APScheduler로 매일 KST 오전 8시에 배치를 기동합니다. run_date 기반 멱등성 키를 기록해 중복 실행을 방지합니다.",
    inputContract: "{ run_date: 'YYYY-MM-DD', timezone: 'Asia/Seoul' }",
    outputContract: "{ job_id: 'blog-20261214', keywords: ['부동산 정책', '아파트 분양', '기준금리'] }",
    errorHandling: "컨테이너 재시작으로 08:00 실행을 놓친 경우 misfire_grace_time=1800(30분) 내 자동 보정 실행.",
    requiredEnvVars: ["TZ=Asia/Seoul"],
  },
  {
    id: "p1-gemini-search",
    pipeline: "pipeline1",
    step: "02",
    title: "하이브리드 뉴스 수집 (Google 뉴스 RSS 우선 → Gemini 그라운딩 폴백) · HTML 생성",
    subtitle: "1차 Google 뉴스 RSS(키 불필요·무료) → 수집 실패·0건 시 Gemini Google Search 자동 전환",
    category: "ai",
    pythonModule: "app/services/news_collector.py → collect_latest_news() + llm_engine.py",
    runtimeComponent: "Google News RSS (Primary, Keyless) → Gemini Search Grounding (Fallback)",
    costNote: "완전 무료 (키 불필요 RSS + Gemini 경량)",
    description:
      "1차로 별도 API 키가 필요 없는 Google 뉴스 RSS(hl=ko&gl=KR)로 최신 한국 부동산 기사를 수집한 뒤 Gemini에는 그라운딩 없이 중복 병합·SEO HTML 생성만 맡겨 Gemini 검색 할당량을 아낍니다. 만약 RSS 요청이 실패하거나 검색 결과가 0건이면 즉시 Gemini Google Search Grounding으로 자동 폴백합니다.",
    inputContract: "{ keywords: ['부동산 정책', '아파트 분양', '기준금리'], publish_date: str }",
    outputContract: "BlogDraft { collection_mode, fallback_reason?, seo_title, grounding_sources[], html_content }",
    errorHandling: "RSS 네트워크 오류 또는 결과 0건 시 RssCollectionFallbackError를 포착해 Gemini Google Search Grounding으로 무중단 전환합니다.",
    requiredEnvVars: ["GEMINI_API_KEY", "GEMINI_MODEL"],
  },
  {
    id: "p1-hitl",
    pipeline: "pipeline1",
    step: "03",
    title: "Telegram Bot Human-in-the-Loop 승인 (출처 팩트 체크)",
    subtitle: "Inline Keyboard 3버튼 검수 + 수집 경로(RSS/그라운딩) 및 출처 링크 첨부",
    category: "hitl",
    pythonModule: "app/services/hitl_notifier.py → send_blog_approval_request()",
    runtimeComponent: "FastAPI /webhooks/telegram (무료 Bot API)",
    costNote: "무료 (Telegram Bot API)",
    description:
      "최종 확정 전 담당자 텔레그램으로 제목, 3줄 요약, 수집 경로(Google 뉴스 RSS 1차 또는 그라운딩 폴백), 출처 URL 목록과 함께 [승인 · 브리핑 발송] / [초안 보관] / [반려] 인라인 버튼을 전송해 날짜·수치 오기를 최종 확인합니다.",
    inputContract: "{ job_id, draft: BlogDraft, grounding_sources[] }",
    outputContract: "{ decision: 'approve' | 'draft_only' | 'reject', reviewer, comment }",
    errorHandling: "승인 응답이 45분간 없으면 자동 배포 대신 로컬 초안(draft)으로 안전 전환 후 리마인더 발송.",
    requiredEnvVars: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ADMIN_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET"],
  },
  {
    id: "p1-dispatch",
    pipeline: "pipeline1",
    step: "04",
    title: "HTML 브리핑 아카이브 저장 & Telegram · Slack 최종 발송",
    subtitle: "로컬 HTML/JSON 아카이브 저장 및 Telegram·Slack 브리핑 배포",
    category: "publish",
    pythonModule: "app/services/publishers.py → save_approved_blog_archive()",
    runtimeComponent: "로컬 스토리지(./data/published_blogs) + Telegram/Slack Webhook",
    costNote: "추가 비용 0원",
    description:
      "승인된 시맨틱 HTML과 메타데이터 JSON을 컨테이너 영구 볼륨(./data/published_blogs)에 아카이빙하고, 텔레그램 및 슬랙 채널로 최종 승인 결과와 요약 브리핑을 즉시 발송합니다.",
    inputContract: "{ title, content, slug, tags, status: 'approved' | 'draft' }",
    outputContract: "{ html_path: './data/published_blogs/...html', status: 'approved' }",
    errorHandling: "디스크 저장 실패 시 SQLite/알림 채널로 원문 요약 긴급 백업 전송.",
    requiredEnvVars: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ADMIN_CHAT_ID", "SLACK_WEBHOOK_URL"],
  },
];

export const PIPELINE_2_NODES: ArchitectureNode[] = [
  {
    id: "p2-intake",
    pipeline: "pipeline2",
    step: "01",
    title: "매물 접수 (웹 폼 / 텔레그램 봇)",
    subtitle: "주소 · 매물가격 · 사진 3~5장 수신 및 Pillow 표준화",
    category: "trigger",
    pythonModule: "app/main.py → POST /api/v1/pipeline2/listings & /webhooks/telegram",
    runtimeComponent: "FastAPI Multipart Endpoint + Pillow 전처리",
    costNote: "추가 비용 0원 (VPS 내 처리)",
    description:
      "중개사가 웹 폼 또는 텔레그램 대화방에 [주소, 매물가격, 사진 3~5장]을 전송하면 로컬 임시 디스크(/tmp/propflow_renders)에 저장하고 Pillow로 EXIF 회전 보정 및 sRGB JPEG 리사이징을 수행합니다.",
    inputContract: "{ session_id, raw_address, asking_price, photos[3..5], highlight_note }",
    outputContract: "{ job_id, local_photo_paths[], raw_address, asking_price }",
    errorHandling: "사진이 3장 미만이거나 5장 초과 시 즉시 보완 안내 회신. HEIC/CMYK 등 비표준 포맷 자동 변환.",
    requiredEnvVars: ["TELEGRAM_BOT_TOKEN"],
  },
  {
    id: "p2-address-err",
    pipeline: "pipeline2",
    step: "02",
    title: "주소 정규화 & 오입력 예외 처리 루프",
    subtitle: "행안부 도로명주소 API 검증 → 실패 시 사진 세션 유지 & 재요청",
    category: "error",
    pythonModule: "app/services/molit_api.py → normalize_address()",
    runtimeComponent: "행안부 주소 API + FastAPI 세션 메모리/SQLite",
    costNote: "무료 (공공 주소 API)",
    description:
      "입력 주소에서 행정표준코드(sigunguCd, bjdongCd)와 본번·부번을 추출합니다. 오타·번지 누락·다중 검색 시 사진과 가격 세션을 보존한 채 후보 주소 버튼과 함께 텔레그램/웹으로 재입력을 요청합니다.",
    inputContract: "{ raw_address: '서초 반포' }",
    outputContract: "NormalizedAddress { sigungu_cd, bjdong_cd, bun, ji } | AddressValidationError(suggestions[])",
    errorHandling: "재입력 횟수 최대 3회까지 첨부 사진·가격 컨텍스트 보존. 후보 버튼 1회 클릭으로 즉시 재실행.",
    requiredEnvVars: ["JUSO_API_KEY"],
  },
  {
    id: "p2-molit",
    pipeline: "pipeline2",
    step: "03",
    title: "국토부 공공데이터 자동 매핑",
    subtitle: "건축물대장(총괄표제부) + 아파트 실거래가 상세 API 병렬 호출",
    category: "api",
    pythonModule: "app/services/molit_api.py → resolve_property_from_address()",
    runtimeComponent: "Asyncio.gather 병렬 호출 (apis.data.go.kr)",
    costNote: "무료 (일 10,000~100,000건)",
    description:
      "법정동코드와 지번으로 국토부 건축물대장 정보 서비스(건축년도, 총세대수, 주차대수)와 아파트 매매 실거래가 상세 자료(전용면적, 최근 거래가)를 병렬 호출해 단일 매물 스펙으로 매핑합니다.",
    inputContract: "{ sigunguCd, bjdongCd, bun, ji, dealYmd }",
    outputContract: "PropertySpec { buildYear, totalHouseholds, parkingCount, exclusiveAreaM2, recentTradePrice }",
    errorHandling: "당월 실거래 0건 시 최근 6개월 dealYmd 자동 순차 폴백 조회 및 3회 재시도. 누락 필드는 검수 경고 표기.",
    requiredEnvVars: ["DATA_GO_KR_SERVICE_KEY"],
  },
  {
    id: "p2-llm",
    pipeline: "pipeline2",
    step: "04",
    title: "경량 Gemini LLM 쇼츠 대본 & SNS 캡션 생성",
    subtitle: "컷별 자막(3~5컷) · 나레이션 · 릴스/쇼츠 해시태그",
    category: "ai",
    pythonModule: "app/services/llm_engine.py → generate_shorts_script()",
    runtimeComponent: "Gemini API (무료 티어 / 경량 Flash Structured JSON)",
    costNote: "무료 티어 또는 월 1,500~6,000원",
    description:
      "국토부 매핑 스펙과 호가를 비교 분석해 3초 훅(Hook) 자막, 사진별 20자 이내 자막, 인스타그램 릴스 캡션 및 유튜브 쇼츠 제목·설명을 한 번의 API 호출로 구조화 생성합니다.",
    inputContract: "{ property: PropertySpec, asking_price, photo_count }",
    outputContract: "ShortsScript { cuts[], instagram_caption, youtube_title, youtube_tags[] }",
    errorHandling: "허위·과장 부동산 광고 금지어 필터 적용. JSON 검증 실패 시 자동 재요청.",
    requiredEnvVars: ["GEMINI_API_KEY", "GEMINI_MODEL"],
  },
  {
    id: "p2-render",
    pipeline: "pipeline2",
    step: "05",
    title: "자체 FFmpeg 1080×1920 MP4 렌더링 & R2 호스팅",
    subtitle: "유료 렌더링 API 제거 · Docker 내 FFmpeg + Noto CJK + Cloudflare R2",
    category: "media",
    pythonModule: "app/services/video_renderer.py → render_vertical_shorts()",
    runtimeComponent: "로컬 FFmpeg (asyncio.Semaphore(2)) + Cloudflare R2",
    costNote: "렌더링 0원 · R2 무료 티어(10GB)",
    description:
      "Creatomate 등 유료 영상 API(월 6만원+) 대신 VPS 컨테이너 내부 FFmpeg로 Ken Burns 줌, NotoSansKR 한글 자막, 매물 스펙 바, 저작권 무료 BGM을 직접 합성합니다. 완성 MP4는 송신 트래픽이 무료인 Cloudflare R2에 업로드하고 7일 뒤 자동 수명주기 삭제합니다.",
    inputContract: "{ photo_paths[], cuts[], bgm_path, property_footer }",
    outputContract: "{ video_url: 'https://r2.example.com/shorts.mp4', duration_sec: 18, size_mb: 11.4 }",
    errorHandling: "저사양 VPS(2 vCPU / 4GB RAM) OOM 방지를 위해 FFmpeg 동시 실행을 세마포어 1~2개로 제한하고 `-preset medium -threads 2` 적용.",
    requiredEnvVars: ["FFMPEG_FONT_PATH", "S3_ENDPOINT_URL", "S3_ACCESS_KEY", "S3_SECRET_KEY", "S3_PUBLIC_BASE_URL"],
  },
  {
    id: "p2-hitl",
    pipeline: "pipeline2",
    step: "06",
    title: "게시 전 완성 영상 최종 승인 (HITL)",
    subtitle: "텔레그램으로 렌더링 MP4 전송 → [즉시 게시] / [초안] / [반려]",
    category: "hitl",
    pythonModule: "app/services/hitl_notifier.py → send_shorts_approval_request()",
    runtimeComponent: "Telegram sendVideo + Inline Keyboard Callback",
    costNote: "무료 (Telegram Bot API)",
    description:
      "렌더링된 1080×1920 MP4 영상과 생성된 인스타·유튜브 캡션을 담당자 텔레그램으로 전송합니다. 자막 오탈자·가격 표기·건축물대장 수치를 사람이 육안 검수한 뒤 승인해야만 SNS 배포가 진행됩니다.",
    inputContract: "{ job_id, video_url, instagram_caption, youtube_title }",
    outputContract: "{ decision: 'approve' | 'draft_only' | 'reject', reviewer_id }",
    errorHandling: "24시간 미응답 시 자동 공개를 차단하고 YouTube 비공개 초안(private)으로만 안전 보관.",
    requiredEnvVars: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ADMIN_CHAT_ID"],
  },
  {
    id: "p2-sns",
    pipeline: "pipeline2",
    step: "07",
    title: "Instagram Reels & YouTube Shorts 배포",
    subtitle: "Meta Graph API v21.0 + YouTube Data API v3 (무료 API)",
    category: "publish",
    pythonModule: "app/services/publishers.py → publish_instagram_reels() & upload_youtube_shorts()",
    runtimeComponent: "Meta Graph API + Google YouTube Resumable Upload",
    costNote: "무료 (YouTube 일 최대 6건)",
    description:
      "인스타그램은 R2 공개 MP4 URL로 컨테이너 생성 → FINISHED 폴링 → media_publish 2단계로 게시합니다. 유튜브는 로컬 MP4 파일을 직접 Resumable Upload하여 초안(private) 또는 즉시 공개(public)로 등록합니다.",
    inputContract: "{ video_url, local_video_path, caption, title, tags, publish_mode }",
    outputContract: "{ ig_media_id, ig_permalink, yt_video_id, yt_studio_url }",
    errorHandling: "YouTube 일일 쿼터(10,000 units = 약 6건) 초과 시 익일 자동 업로드 큐로 이관. 배포 완료 후 로컬 임시 MP4 삭제.",
    requiredEnvVars: ["META_IG_USER_ID", "META_PAGE_ACCESS_TOKEN", "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"],
  },
];

export const API_KEY_SPECS: ApiKeySpec[] = [
  {
    id: "google-news-rss",
    pipeline: "파이프라인 1",
    service: "Google 뉴스 RSS (한국어 뉴스 · 1차 수집용)",
    envVars: ["KEYLESS (환경변수 불필요)"],
    provider: "Google News RSS (news.google.com/rss/search?hl=ko&gl=KR&ceid=KR:ko)",
    authMethod: "인증 키 없음 (공개 RSS XML 피드)",
    quotaNote: "완전 무료 (별도 API 키 발급·등록 절차 없음)",
    securityNote: "유료 검색 API 없이 최신 한국어 기사를 수집하여 Gemini Google Search 할당량을 절약하고, 실패 시 자동 폴백합니다.",
  },
  {
    id: "llm",
    pipeline: "공통",
    service: "Gemini API (텍스트 구조화 + 2차 Google Search Grounding 폴백)",
    envVars: ["GEMINI_API_KEY", "GEMINI_MODEL"],
    provider: "Google AI Studio (aistudio.google.com)",
    authMethod: "x-goog-api-key / google-genai SDK",
    quotaNote: "무료 티어(일일 한도 내 0원) 또는 종량제 월 2,000~7,000원 수준",
    securityNote: "Google 뉴스 RSS 1차 수집 성공 시 그라운딩 없이 경량 텍스트 생성만 호출해 무료 할당량을 크게 절약합니다.",
  },
  {
    id: "hitl-notify",
    pipeline: "공통",
    service: "Telegram Bot API & Slack Incoming Webhook",
    envVars: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ADMIN_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET", "SLACK_WEBHOOK_URL"],
    provider: "Telegram @BotFather / Slack API Apps",
    authMethod: "Bot Token URL / Secret Token 헤더 검증",
    quotaNote: "무료 (초당 30건 메시지 제한)",
    securityNote: "Webhook 수신 시 Secret Token 헤더 및 관리자 Chat ID 화이트리스트 검증 필수",
  },
  {
    id: "juso",
    pipeline: "파이프라인 2",
    service: "행정안전부 도로명주소 검색 API",
    envVars: ["JUSO_API_KEY"],
    provider: "주소기반산업지원서비스 (business.juso.go.kr)",
    authMethod: "Query Param (confmKey)",
    quotaNote: "무료 (실시간 주소 정규화 및 법정동코드 추출)",
    securityNote: "국토부 API 호출 전 지번/법정동코드(admCd) 파싱의 정확도를 결정",
  },
  {
    id: "molit",
    pipeline: "파이프라인 2",
    service: "국토교통부 건축물대장 + 아파트 실거래가 API",
    envVars: ["DATA_GO_KR_SERVICE_KEY"],
    provider: "공공데이터포털 (data.go.kr)",
    authMethod: "Query Param (serviceKey, URL 인코딩 주의)",
    quotaNote: "개발계정 일 10,000건 / 운영계정 승격 시 일 100,000건 (무료)",
    securityNote: "Encoding/Decoding 키 혼동이 가장 흔한 장애 원인 — httpx params 전달 시 Decoding 키 사용",
  },
  {
    id: "render",
    pipeline: "파이프라인 2",
    service: "자체 FFmpeg 워커 + Cloudflare R2 (미디어 호스팅)",
    envVars: ["FFMPEG_FONT_PATH", "S3_ENDPOINT_URL", "S3_ACCESS_KEY", "S3_SECRET_KEY", "S3_PUBLIC_BASE_URL"],
    provider: "Docker 컨테이너 내장 FFmpeg + Cloudflare R2",
    authMethod: "S3 호환 SigV4 인증",
    quotaNote: "FFmpeg 0원 + R2 월 10GB 저장·송신 트래픽 무료 (7일 자동 만료 정책 권장)",
    securityNote: "Meta Graph API는 공개 HTTPS MP4 URL을 요구하므로 R2 퍼블릭 도메인 연동 필수",
  },
  {
    id: "meta",
    pipeline: "파이프라인 2",
    service: "Meta Graph API (Instagram Reels)",
    envVars: ["META_IG_USER_ID", "META_PAGE_ACCESS_TOKEN"],
    provider: "Meta for Developers (Instagram 프로페셔널 계정 연동)",
    authMethod: "Long-lived System User Access Token",
    quotaNote: "무료 (계정당 24시간 최대 50회 게시 API 제한)",
    securityNote: "60일 만료 토큰 대신 비즈니스 매니저 시스템 사용자 무기한 토큰 + instagram_content_publish 권한 필요",
  },
  {
    id: "youtube",
    pipeline: "파이프라인 2",
    service: "YouTube Data API v3 (Shorts)",
    envVars: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REFRESH_TOKEN"],
    provider: "Google Cloud Console (OAuth 2.0)",
    authMethod: "OAuth 2.0 Refresh Token → Access Token 자동 갱신",
    quotaNote: "무료 일 10,000 units (영상 업로드 1회 = 1,600 units, 일 최대 6건)",
    securityNote: "OAuth 앱 검수 전에는 비공개(private)로만 업로드되므로 초안 검토용으로 적합하며 공개 발행 시 앱 검수 필요",
  },
];

export const ERROR_HANDLING_CASES: ErrorHandlingCase[] = [
  {
    id: "err-rss-fallback",
    pipeline: "파이프라인 1",
    errorType: "Google 뉴스 RSS 일시 응답 지연 또는 검색 결과 0건",
    triggerCondition: "RSS 피드 타임아웃(8초 초과), HTTP 비정상 응답 또는 키워드별 결과 0건",
    automatedRecovery: "즉시 예외를 포착해 Gemini Google Search Grounding 수집 경로로 무중단 자동 폴백",
    userOrAdminAction: "별도 수동 개입 없이 발행 진행, 텔레그램 HITL 승인 카드에 폴백 수집 경로 표기",
  },
  {
    id: "err-addr-invalid",
    pipeline: "파이프라인 2",
    errorType: "주소 오입력 / 번지 누락 (AddressNotFoundError)",
    triggerCondition: "도로명주소 API 결과 0건 또는 아파트/지번 정보 불충분",
    automatedRecovery: "세션(사진·가격)을 Redis/DB에 30분 보존하고, 즉시 텔레그램/웹에 입력 예시와 함께 재요청 메시지 발송",
    userOrAdminAction: "중개사가 정확한 [구/동 + 번지 또는 단지명]만 다시 회신하면 사진 재업로드 없이 자동 이어서 실행",
  },
  {
    id: "err-addr-ambiguous",
    pipeline: "파이프라인 2",
    errorType: "다중 주소 매칭 (AmbiguousAddressError)",
    triggerCondition: "동일 단지명/도로명이 2개 이상 반환됨 (예: 대치동 래미안 1·2단지)",
    automatedRecovery: "상위 3개 후보 주소를 텔레그램 Inline Button으로 제시해 원클릭 선택 유도",
    userOrAdminAction: "사용자가 버튼 1회 클릭 시 해당 법정동코드로 즉시 국토부 API 재조회",
  },
  {
    id: "err-molit-timeout",
    pipeline: "파이프라인 2",
    errorType: "공공데이터포털 타임아웃 / 해당 월 실거래 0건",
    triggerCondition: "data.go.kr 응답 지연(10초 초과) 또는 당월 실거래 신고 건수 없음",
    automatedRecovery: "지수 백오프 3회 재시도 + 최근 1개월 → 3개월 → 6개월 순으로 dealYmd 자동 확장 조회",
    userOrAdminAction: "건축물대장 일부 필드 누락 시 HITL 승인 카드에 '수동 확인 필요' 경고를 표시해 검수자가 보정",
  },
  {
    id: "err-ffmpeg-fail",
    pipeline: "파이프라인 2",
    errorType: "FFmpeg 렌더링 실패 / 한글 폰트 누락",
    triggerCondition: "손상된 이미지(HEIC/CMYK) 또는 워커 메모리 초과(OOM)",
    automatedRecovery: "렌더링 전 Pillow로 모든 이미지를 sRGB JPEG(1080px)로 표준화. 실패 시 Creatomate API로 자동 페일오버",
    userOrAdminAction: "관리자 슬랙 채널에 실패 job_id 및 에러 로그 전송",
  },
  {
    id: "err-hitl-timeout",
    pipeline: "공통",
    errorType: "HITL 승인 미응답 타임아웃",
    triggerCondition: "승인 요청 발송 후 설정 시간(브리핑 45분 / 쇼츠 24시간) 내 무응답",
    automatedRecovery: "무단 외부 배포를 절대 금지하고 로컬 초안(./data/published_blogs) 및 유튜브 '비공개(private)'로 안전 저장",
    userOrAdminAction: "담당자가 추후 아카이브 파일 또는 YouTube Studio에서 직접 검수 후 배포 전환",
  },
  {
    id: "err-sns-token",
    pipeline: "파이프라인 2",
    errorType: "Meta / YouTube 토큰 만료 또는 API 쿼터 초과",
    triggerCondition: "HTTP 401/190(OAuthException) 또는 403 quotaExceeded",
    automatedRecovery: "생성된 MP4와 캡션을 S3에 영구 보존하고, 상태를 'PUBLISH_RETRY_QUEUED'로 전환",
    userOrAdminAction: "토큰 갱신 가이드와 함께 1-Click 재발행 링크를 운영자 텔레그램으로 전송",
  },
];

export const DEFAULT_SAMPLE_ARTICLES: SampleNewsArticle[] = [
  {
    id: "n1",
    keyword: "부동산 정책",
    title: "국토부, 1기 신도시 선도지구 특별정비계획 가이드라인 확정…용적률 최대 360% 적용",
    description:
      "국토교통부가 분당·일산·평촌 등 1기 신도시 선도지구의 재건축 인허가 기간을 단축하는 특별정비계획 수립 가이드라인을 발표했다. 기반시설 공공기여 비율과 이주단지 공급 로드맵이 포함됐다.",
    pubDate: "2026-12-14 07:12",
    source: "한국경제",
    link: "https://n.news.naver.com/article/015/0005012341",
  },
  {
    id: "n2",
    keyword: "부동산 정책",
    title: "1기 신도시 선도지구 용적률 상향 확정…재건축 인허가 속도 빨라진다",
    description:
      "정부가 1기 신도시 선도지구 정비계획 기준을 확정하며 용적률 인센티브를 최대 360%까지 허용한다. 통합 심의 절차 도입으로 사업 기간이 기존 대비 1년 이상 단축될 전망이다.",
    pubDate: "2026-12-14 07:28",
    source: "매일경제",
    link: "https://n.news.naver.com/article/009/0005398812",
  },
  {
    id: "n3",
    keyword: "아파트 분양",
    title: "12월 수도권 알짜 분양 1만 2천가구 쏟아진다…강남권 분양가상한제 단지 청약 임박",
    description:
      "연말 막바지 분양 물량이 서울 서초·송파와 경기 과천·광명 등 핵심 입지에 집중됐다. 분양가상한제가 적용되는 강남권 단지는 주변 시세 대비 3억원 이상 차익이 기대돼 높은 경쟁률이 예상된다.",
    pubDate: "2026-12-14 06:50",
    source: "서울경제",
    link: "https://n.news.naver.com/article/011/0004421903",
  },
  {
    id: "n4",
    keyword: "기준금리",
    title: "한은 금통위, 기준금리 2.75% 동결 가닥…가계부채·환율 변동성 주시",
    description:
      "한국은행 금융통화위원회가 수도권 주택담보대출 증가세와 외환시장 변동성을 고려해 기준금리 동결 기조를 이어갈 것이란 전망이 우세하다. 시중은행 주담대 혼합형 금리는 3%대 후반을 유지 중이다.",
    pubDate: "2026-12-14 07:41",
    source: "연합뉴스",
    link: "https://n.news.naver.com/article/001/0015098761",
  },
  {
    id: "n5",
    keyword: "아파트 분양",
    title: "수도권 연말 분양 대전 개막…분상제 적용 서울 핵심지 청약통장 대거 몰릴 듯",
    description:
      "12월 셋째 주 서울 및 수도권 주요 정비사업 일반분양 일정이 본격화된다. 실수요자들은 중도금 대출 조건과 전매제한 기간, 거주의무 기간을 사전에 점검해야 한다는 조언이 나온다.",
    pubDate: "2026-12-14 07:05",
    source: "이데일리",
    link: "https://n.news.naver.com/article/018/0005892210",
  },
];

export const DEFAULT_PROPERTY_PHOTOS = [
  {
    id: "banpo-photo-1",
    label: "거실 · 한강 파노라마 뷰",
    url: "/src/assets/images/apt_living_room_1797221121462.jpg",
  },
  {
    id: "banpo-photo-2",
    label: "주방 · 아일랜드 다이닝",
    url: "/src/assets/images/apt_kitchen_dining_1797221120665.jpg",
  },
  {
    id: "banpo-photo-3",
    label: "단지 외관 · 중앙 조경",
    url: "/src/assets/images/apt_exterior_view_1797221121401.jpg",
  },
];

export function getPhotosForProperty(
  complexName: string,
  normalizedAddress = ""
): Array<{ id: string; label: string; url: string }> {
  const combined = `${complexName} ${normalizedAddress}`;

  if (combined.includes("반포") || combined.includes("원베일리")) {
    return DEFAULT_PROPERTY_PHOTOS;
  }

  if (combined.includes("잠실") || combined.includes("송파")) {
    return [
      {
        id: "jamsil-photo-1",
        label: "거실 · 롯데타워 리버뷰",
        url: "/src/assets/images/jamsil_living_view_1797500836512.jpg",
      },
      {
        id: "jamsil-photo-2",
        label: "주방 · 월넛 아일랜드 다이닝",
        url: "/src/assets/images/jamsil_kitchen_wood_1797500832545.jpg",
      },
      {
        id: "jamsil-photo-3",
        label: "단지 외관 · 소나무 산책로",
        url: "/src/assets/images/jamsil_complex_park_1797500833968.jpg",
      },
    ];
  }

  const labelPrefix = complexName || "단지";
  return [
    {
      id: `metro-photo-1-${labelPrefix}`,
      label: `거실 · ${labelPrefix} 남향 채광`,
      url: "/src/assets/images/metro_living_sunlit_1797500835369.jpg",
    },
    {
      id: `metro-photo-2-${labelPrefix}`,
      label: "주방 · 마블 아일랜드 다이닝",
      url: "/src/assets/images/metro_kitchen_marble_1797500834821.jpg",
    },
    {
      id: `metro-photo-3-${labelPrefix}`,
      label: "단지 외관 · 수변 중앙 정원",
      url: "/src/assets/images/metro_exterior_courtyard_1797500837285.jpg",
    },
  ];
}

