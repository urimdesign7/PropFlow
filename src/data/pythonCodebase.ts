export interface CodeFileEntry {
  path: string;
  language: "python" | "yaml" | "bash" | "text" | "json";
  summary: string;
  content: string;
}

export const PYTHON_FASTAPI_FILES: CodeFileEntry[] = [
  {
    path: "app/main.py",
    language: "python",
    summary: "FastAPI 진입점, APScheduler 매일 08:00 KST Cron, 매물 접수 폼, 텔레그램 Webhook & HITL 승인 콜백",
    content: `import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from typing import List
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
import httpx
from fastapi import BackgroundTasks, FastAPI, File, Form, Header, HTTPException, Request, UploadFile

from app.config import settings
from app.schemas import (
    ApprovalDecisionRequest,
    ApprovalState,
    ListingSubmissionResponse,
    PipelineStatusResponse,
)
from app.services.hitl_notifier import HITLNotifier, job_store, telegram_sessions
from app.services.idempotency import IdempotencyStore
from app.services.llm_engine import LLMEngine
from app.services.molit_api import AddressValidationError, MolitService
from app.services.news_collector import (
    GoogleNewsRssCollector,
    RssCollectionFallbackError,
)
from app.services.publishers import PublisherService
from app.services.video_renderer import VideoRendererService

KST = ZoneInfo("Asia/Seoul")
scheduler = AsyncIOScheduler(timezone=KST)

idempotency_store = IdempotencyStore(settings.STATE_DB_PATH)
news_collector = GoogleNewsRssCollector()
molit_service = MolitService()
llm_engine = LLMEngine()
video_renderer = VideoRendererService()
publishers = PublisherService()
hitl = HITLNotifier()


# ==============================================================================
# 파이프라인 1: 매일 08:00 KST Gemini Google Search 수집+HTML 생성 -> HITL 승인 요청
# ==============================================================================
async def run_daily_news_blog_pipeline(
    run_date: str | None = None,
    force: bool = False,
) -> str:
    target_date = run_date or datetime.now(KST).strftime("%Y-%m-%d")
    idempotency_key = f"blog-{target_date}"
    new_job_id = f"{idempotency_key}-{uuid.uuid4().hex[:6]}"

    # 0) SQLite 영구 저장소 기반 run_date 멱등성 락 확인 (서버 재시작 후에도 중복 실행 차단)
    if not force:
        acquired, existing_job_id = idempotency_store.acquire_daily_lock(
            idempotency_key=idempotency_key,
            job_id=new_job_id,
            run_date=target_date,
        )
        if not acquired:
            print(f"[SKIP] 이미 실행된 날짜입니다: {idempotency_key} (job_id={existing_job_id})")
            return existing_job_id
    else:
        idempotency_store.upsert_lock(
            idempotency_key=idempotency_key,
            job_id=new_job_id,
            run_date=target_date,
            status="RUNNING",
        )

    try:
        # 1) 1차 Google 뉴스 RSS(키 불필요·무료) 수집 -> 실패/0건 시 Gemini Google Search 폴백
        keywords = ["부동산 정책", "아파트 분양", "기준금리"]
        try:
            articles = await news_collector.collect_latest_news(keywords=keywords, per_keyword=5)
            blog_draft = await llm_engine.generate_daily_blog_from_articles(
                articles=articles,
                keywords=keywords,
                publish_date=target_date,
            )
        except (RssCollectionFallbackError, httpx.HTTPError) as fallback_err:
            print(f"[FALLBACK] Gemini Google Search 그라운딩 전환: {fallback_err}")
            blog_draft = await llm_engine.search_and_generate_daily_blog(
                keywords=keywords,
                publish_date=target_date,
                fallback_reason=str(fallback_err),
            )

        # 2) HITL 승인 대기 상태 저장 및 텔레그램(출처 링크 포함) 승인 카드 발송
        job_store[new_job_id] = {
            "job_id": new_job_id,
            "pipeline": "pipeline1_blog",
            "status": ApprovalState.PENDING_APPROVAL,
            "payload": blog_draft.model_dump(),
            "scheduled_at": f"{target_date}T08:30:00+09:00",
            "created_at": datetime.now(KST).isoformat(),
        }
        await hitl.send_blog_approval_request(job_id=new_job_id, draft=blog_draft)
        idempotency_store.mark_completed(idempotency_key, status=ApprovalState.PENDING_APPROVAL.value)
        return new_job_id
    except Exception:
        # 초안 생성 전 실패한 경우에만 락을 해제해 재시도를 허용
        idempotency_store.release_lock(idempotency_key, job_id=new_job_id)
        raise


# ==============================================================================
# 파이프라인 2: 주소 검증 -> 국토부 매핑 -> 쇼츠 대본 -> 영상 렌더링 -> HITL 승인
# ==============================================================================
async def run_property_shorts_pipeline(
    job_id: str,
    raw_address: str,
    asking_price: str,
    photo_paths: List[str],
    highlight_note: str = "",
    reply_chat_id: str | None = None,
) -> None:
    try:
        # 1) 주소 정규화 및 국토부 건축물대장 + 실거래가 매핑
        property_spec = await molit_service.resolve_property_from_address(raw_address)

        # 2) LLM 쇼츠 컷별 대본 및 SNS 캡션 생성
        shorts_script = await llm_engine.generate_shorts_script(
            property_spec=property_spec,
            asking_price=asking_price,
            photo_count=len(photo_paths),
            highlight_note=highlight_note,
        )

        # 3) 1080x1920 MP4 렌더링 (FFmpeg 기본, 실패 시 Creatomate 폴백)
        render_result = await video_renderer.render_vertical_shorts(
            job_id=job_id,
            photo_paths=photo_paths,
            script=shorts_script,
            property_spec=property_spec,
            asking_price=asking_price,
        )

        # 4) 게시 전 Human-in-the-Loop 최종 승인 요청
        job_store[job_id] = {
            "job_id": job_id,
            "pipeline": "pipeline2_shorts",
            "status": ApprovalState.PENDING_APPROVAL,
            "property": property_spec.model_dump(),
            "script": shorts_script.model_dump(),
            "video_url": render_result.public_video_url,
            "local_video_path": render_result.local_file_path,
            "reply_chat_id": reply_chat_id,
            "created_at": datetime.now(KST).isoformat(),
        }
        await hitl.send_shorts_approval_request(
            job_id=job_id,
            video_url=render_result.public_video_url,
            script=shorts_script,
            property_spec=property_spec,
            chat_id=reply_chat_id,
        )

    except AddressValidationError as addr_err:
        # 예외 처리: 주소 오입력 시 사진/가격 세션을 보존하고 재입력 요청
        job_store[job_id] = {
            "job_id": job_id,
            "pipeline": "pipeline2_shorts",
            "status": ApprovalState.NEEDS_ADDRESS_RETRY,
            "error_code": addr_err.error_code,
            "suggestions": addr_err.suggestions,
            "asking_price": asking_price,
            "photo_paths": photo_paths,
            "highlight_note": highlight_note,
        }
        if reply_chat_id:
            telegram_sessions[reply_chat_id] = {
                "pending_job_id": job_id,
                "asking_price": asking_price,
                "photo_paths": photo_paths,
                "highlight_note": highlight_note,
                "retry_count": 1,
            }
            await hitl.send_address_retry_prompt(
                chat_id=reply_chat_id,
                error_message=addr_err.message,
                suggestions=addr_err.suggestions,
            )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # 매일 오전 08:00 KST 실행 Cron 등록
    scheduler.add_job(
        run_daily_news_blog_pipeline,
        trigger=CronTrigger(hour=8, minute=0, timezone=KST),
        id="daily_real_estate_blog",
        replace_existing=True,
        misfire_grace_time=1800,
    )
    scheduler.start()
    yield
    scheduler.shutdown()


app = FastAPI(
    title="PropFlow Real Estate Automation API",
    version="1.0.0",
    lifespan=lifespan,
)


@app.post("/api/v1/pipeline1/trigger", response_model=PipelineStatusResponse)
async def trigger_pipeline1_manually(force: bool = False):
    """수동 테스트용 파이프라인 1 즉시 실행 엔드포인트 (force=True 시 당일 멱등성 락 무시)"""
    job_id = await run_daily_news_blog_pipeline(force=force)
    status = job_store.get(job_id, {}).get("status", ApprovalState.PENDING_APPROVAL)
    return PipelineStatusResponse(job_id=job_id, status=status)


@app.post("/api/v1/pipeline2/listings", response_model=ListingSubmissionResponse)
async def submit_property_listing(
    background_tasks: BackgroundTasks,
    address: str = Form(..., description="도로명 또는 지번 주소"),
    asking_price: str = Form(..., description="매물 호가 (예: 36억 5,000만원)"),
    highlight_note: str = Form("", description="중개사 강조 포인트"),
    photos: List[UploadFile] = File(..., description="매물 사진 3~5장"),
):
    """웹 폼 기반 매물 접수 + 즉시 주소 유효성 1차 검증"""
    if not (3 <= len(photos) <= 5):
        raise HTTPException(
            status_code=400,
            detail="매물 사진은 최소 3장, 최대 5장까지 업로드해야 합니다.",
        )

    # 1차 주소 검증을 동기 수행하여 오입력 시 프론트엔드에 즉시 재요청/후보 반환
    try:
        await molit_service.normalize_address(address)
    except AddressValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "error_code": exc.error_code,
                "message": exc.message,
                "suggestions": exc.suggestions,
            },
        )

    job_id = f"shorts-{uuid.uuid4().hex[:8]}"
    saved_paths = await video_renderer.save_and_standardize_uploads(job_id, photos)

    background_tasks.add_task(
        run_property_shorts_pipeline,
        job_id=job_id,
        raw_address=address,
        asking_price=asking_price,
        photo_paths=saved_paths,
        highlight_note=highlight_note,
    )
    return ListingSubmissionResponse(
        job_id=job_id,
        status=ApprovalState.PROCESSING,
        message="주소가 검증되었습니다. 국토부 데이터 매핑 및 쇼츠 렌더링을 시작합니다.",
    )


@app.post("/api/v1/hitl/approve/{job_id}")
async def handle_hitl_decision(job_id: str, body: ApprovalDecisionRequest):
    """사람의 최종 승인(Human-in-the-loop) 처리 후 HTML 아카이브 저장 / Telegram·Slack 발송 / IG Reels / YouTube 배포"""
    job = job_store.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="해당 승인 대기 작업을 찾을 수 없습니다.")

    if body.decision == "reject":
        job["status"] = ApprovalState.REJECTED
        job["reviewer_comment"] = body.comment
        await hitl.notify_admin_alert(f"[반려 완료] {job_id} - 사유: {body.comment or '미기재'}")
        return {"job_id": job_id, "status": job["status"]}

    if job["pipeline"] == "pipeline1_blog":
        archive_status = "approved" if body.decision == "approve" else "draft"
        result = await publishers.save_approved_blog_archive(
            draft_dict=job["payload"],
            status=archive_status,
            scheduled_iso=job["scheduled_at"],
        )
        job["status"] = ApprovalState.PUBLISHED if archive_status == "approved" else ApprovalState.APPROVED
        bullets = "\\n".join(f"• {b}" for b in job["payload"].get("slack_summary_bullets", []))
        await hitl.notify_admin_alert(
            f"[일일 브리핑 {archive_status.upper()}] {job['payload']['seo_title']}\\n"
            f"파일: {result['html_path']}\\n{bullets}"
        )
        return {"job_id": job_id, "archive": result}

    if job["pipeline"] == "pipeline2_shorts":
        publish_mode = "public" if body.decision == "approve" else "draft"
        ig_res = await publishers.publish_instagram_reels(
            video_url=job["video_url"],
            caption=job["script"]["instagram_reels_caption"],
            hashtags=job["script"]["instagram_hashtags"],
            draft_only=(publish_mode == "draft"),
        )
        yt_res = await publishers.upload_youtube_shorts(
            video_path=job["local_video_path"],
            title=job["script"]["youtube_shorts_title"],
            description=job["script"]["youtube_shorts_description"],
            tags=job["script"]["youtube_tags"],
            privacy_status="public" if publish_mode == "public" else "private",
        )
        job["status"] = ApprovalState.PUBLISHED
        await hitl.notify_admin_alert(
            f"[SNS 배포 완료] job={job_id} | IG={ig_res.get('permalink', '초안')} | YT={yt_res['studio_url']}"
        )
        return {"job_id": job_id, "instagram": ig_res, "youtube": yt_res}

    raise HTTPException(status_code=400, detail="지원하지 않는 파이프라인 유형입니다.")


@app.post("/webhooks/telegram")
async def telegram_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_telegram_bot_api_secret_token: str | None = Header(default=None),
):
    """텔레그램 봇 매물 접수, 주소 재입력 회신, Inline Keyboard 승인 콜백 통합 처리"""
    if x_telegram_bot_api_secret_token != settings.TELEGRAM_WEBHOOK_SECRET:
        raise HTTPException(status_code=403, detail="Invalid Telegram webhook secret")

    update = await request.json()
    return await hitl.handle_telegram_update(
        update=update,
        background_tasks=background_tasks,
        on_listing_ready=run_property_shorts_pipeline,
        on_approval_decision=handle_hitl_decision,
    )
`,
  },
  {
    path: "app/config.py",
    language: "python",
    summary: "Pydantic BaseSettings 기반 전체 API 키 및 환경변수 검증",
    content: `from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Runtime & Timezone
    TZ: str = "Asia/Seoul"
    APP_BASE_URL: str = "https://automation.example.com"
    STATE_DB_PATH: str = "./data/propflow_state.db"

    # Pipeline 1: Google 뉴스 RSS (키 불필요 · 무료) + 로컬 HTML 아카이브 경로
    # RSS 실패 또는 결과 0건 시 Gemini Google Search Grounding으로 자동 폴백
    BLOG_ARCHIVE_DIR: str = "./data/published_blogs"

    # Shared: Gemini API (텍스트 구조화 + 2차 Google Search Grounding 폴백)
    GEMINI_API_KEY: str
    GEMINI_MODEL: str = "gemini-2.5-flash"

    # Shared: HITL Notifications (Telegram & Slack)
    TELEGRAM_BOT_TOKEN: str
    TELEGRAM_ADMIN_CHAT_ID: str
    TELEGRAM_WEBHOOK_SECRET: str
    SLACK_WEBHOOK_URL: str = ""

    # Pipeline 2: Address & MOLIT Public Data
    JUSO_API_KEY: str
    DATA_GO_KR_SERVICE_KEY: str  # Decoding Key 권장

    # Pipeline 2: Video Rendering & Public Storage
    VIDEO_ENGINE: str = "ffmpeg"  # "ffmpeg" | "creatomate"
    CREATOMATE_API_KEY: str = ""
    CREATOMATE_TEMPLATE_ID: str = ""
    FFMPEG_FONT_PATH: str = "/usr/share/fonts/noto/NotoSansKR-Bold.ttf"
    BGM_DEFAULT_PATH: str = "./assets/bgm_lounge.mp3"
    S3_ENDPOINT_URL: str = ""
    S3_BUCKET_NAME: str = "propflow-media"
    S3_ACCESS_KEY: str = ""
    S3_SECRET_KEY: str = ""
    S3_PUBLIC_BASE_URL: str = "https://cdn.example.com"

    # Pipeline 2: Meta Graph API (Instagram Reels) & YouTube Data API v3
    META_IG_USER_ID: str = ""
    META_PAGE_ACCESS_TOKEN: str = ""
    YOUTUBE_CLIENT_ID: str = ""
    YOUTUBE_CLIENT_SECRET: str = ""
    YOUTUBE_REFRESH_TOKEN: str = ""


settings = Settings()
`,
  },
  {
    path: "app/schemas.py",
    language: "python",
    summary: "파이프라인 1·2 입출력, 건축물대장 매핑, 쇼츠 컷 대본 및 HITL 상태 스키마",
    content: `from enum import Enum
from typing import List, Literal, Optional
from pydantic import BaseModel, Field


class ApprovalState(str, Enum):
    PROCESSING = "PROCESSING"
    NEEDS_ADDRESS_RETRY = "NEEDS_ADDRESS_RETRY"
    PENDING_APPROVAL = "PENDING_APPROVAL"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    PUBLISHED = "PUBLISHED"


class NewsArticle(BaseModel):
    keyword: str
    title: str
    description: str
    link: str
    pub_date: str


class GroundingSource(BaseModel):
    title: str
    uri: str


class DeduplicationReport(BaseModel):
    input_count: int
    unique_topic_count: int
    merged_notes: List[str]


class BlogDraft(BaseModel):
    seo_title: str = Field(..., max_length=70)
    slug: str
    meta_description: str = Field(..., max_length=160)
    tags: List[str]
    deduplication_report: DeduplicationReport
    slack_summary_bullets: List[str]
    html_content: str
    grounding_sources: List[GroundingSource] = Field(default_factory=list)
    collection_mode: Literal["rss_primary", "gemini_grounding_fallback"] = "rss_primary"
    fallback_reason: Optional[str] = None


class NormalizedAddress(BaseModel):
    road_addr: str
    jibun_addr: str
    adm_cd: str       # 법정동코드 10자리
    sigungu_cd: str   # 앞 5자리 (LAWD_CD)
    bjdong_cd: str    # 뒤 5자리
    bun: str          # 본번 4자리 zero-pad
    ji: str           # 부번 4자리 zero-pad
    building_name: str = ""


class PropertySpec(BaseModel):
    normalized_address: str
    complex_name: str
    build_year: int
    total_households: int
    parking_count: int
    parking_ratio: str
    exclusive_area_m2: float
    recent_trade_price: str
    recent_trade_date: str
    data_warnings: List[str] = Field(default_factory=list)


class ShortsCut(BaseModel):
    cut_index: int
    duration_sec: int = Field(ge=3, le=6)
    overlay_label: str
    subtitle: str = Field(..., max_length=26)
    narration: str
    motion_effect: Literal["zoom-in", "zoom-out", "pan-left", "pan-right"] = "zoom-in"


class ShortsScript(BaseModel):
    video_title: str
    hook_line: str
    bgm_mood: str
    cuts: List[ShortsCut]
    instagram_reels_caption: str
    instagram_hashtags: List[str]
    youtube_shorts_title: str
    youtube_shorts_description: str
    youtube_tags: List[str]


class RenderResult(BaseModel):
    local_file_path: str
    public_video_url: str
    duration_sec: int
    engine: Literal["ffmpeg", "creatomate"]


class PipelineStatusResponse(BaseModel):
    job_id: str
    status: ApprovalState


class ListingSubmissionResponse(BaseModel):
    job_id: str
    status: ApprovalState
    message: str


class ApprovalDecisionRequest(BaseModel):
    decision: Literal["approve", "draft_only", "reject"]
    reviewer: str = "admin"
    comment: Optional[str] = None
`,
  },
  {
    path: "app/services/molit_api.py",
    language: "python",
    summary: "주소 유효성 검사(오입력/모호 주소 예외 처리) + 국토부 건축물대장·실거래가 병렬 호출",
    content: `import asyncio
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import List

import httpx
from dateutil.relativedelta import relativedelta
from tenacity import retry, stop_after_attempt, wait_exponential

from app.config import settings
from app.schemas import NormalizedAddress, PropertySpec


class AddressValidationError(Exception):
    """주소 오입력, 번지 누락, 다중 매칭 시 재요청 플로우를 트리거하는 도메인 예외"""

    def __init__(self, error_code: str, message: str, suggestions: List[str] | None = None):
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.suggestions = suggestions or []


class MolitService:
    JUSO_URL = "https://business.juso.go.kr/addrlink/addrLinkApi.do"
    BLD_RECAP_URL = "https://apis.data.go.kr/1613000/BldRgstHubService/getBrRecapTitleInfo"
    APT_TRADE_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev"

    async def normalize_address(self, raw_address: str) -> NormalizedAddress:
        keyword = raw_address.strip()
        if len(keyword) < 4:
            raise AddressValidationError(
                error_code="ADDRESS_TOO_SHORT",
                message="주소가 너무 짧습니다. 시/구/동과 번지 또는 단지명을 함께 입력해 주세요.",
            )

        params = {
            "confmKey": settings.JUSO_API_KEY,
            "currentPage": 1,
            "countPerPage": 5,
            "keyword": keyword,
            "resultType": "json",
        }
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(self.JUSO_URL, params=params)
            resp.raise_for_status()
            results = resp.json().get("results", {})
            common = results.get("common", {})
            if common.get("errorCode") != "0":
                raise AddressValidationError(
                    error_code="JUSO_API_ERROR",
                    message=f"주소 검색 오류: {common.get('errorMessage', '알 수 없는 오류')}",
                )

            juso_list = results.get("juso") or []
            if not juso_list:
                raise AddressValidationError(
                    error_code="ADDRESS_NOT_FOUND",
                    message=f"'{raw_address}'에 해당하는 도로명/지번 주소를 찾을 수 없습니다. 오타를 확인해 주세요.",
                )

            # 복수 단지가 모호하게 매칭되고 입력에 번지가 없으면 후보 목록을 반환해 재요청
            if len(juso_list) > 1 and not any(ch.isdigit() for ch in keyword):
                candidates = [
                    f"{j['roadAddr']} ({j.get('bdNm') or j['jibunAddr']})"
                    for j in juso_list[:4]
                ]
                raise AddressValidationError(
                    error_code="AMBIGUOUS_ADDRESS",
                    message="일치하는 주소가 여러 건 검색되었습니다. 아래 후보 중 정확한 주소를 선택해 주세요.",
                    suggestions=candidates,
                )

            top = juso_list[0]
            adm_cd = top["admCd"]
            return NormalizedAddress(
                road_addr=top["roadAddr"],
                jibun_addr=top["jibunAddr"],
                adm_cd=adm_cd,
                sigungu_cd=adm_cd[:5],
                bjdong_cd=adm_cd[5:10],
                bun=str(top.get("lnbrMnnm", "0")).zfill(4),
                ji=str(top.get("lnbrSlno", "0")).zfill(4),
                building_name=top.get("bdNm", ""),
            )

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(min=1, max=6), reraise=True)
    async def _fetch_building_ledger(self, client: httpx.AsyncClient, addr: NormalizedAddress) -> dict:
        params = {
            "serviceKey": settings.DATA_GO_KR_SERVICE_KEY,
            "sigunguCd": addr.sigungu_cd,
            "bjdongCd": addr.bjdong_cd,
            "bun": addr.bun,
            "ji": addr.ji,
            "numOfRows": 5,
            "pageNo": 1,
            "_type": "json",
        }
        resp = await client.get(self.BLD_RECAP_URL, params=params, timeout=12.0)
        resp.raise_for_status()
        items = resp.json().get("response", {}).get("body", {}).get("items", {}).get("item", [])
        if isinstance(items, dict):
            return items
        return items[0] if items else {}

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(min=1, max=6), reraise=True)
    async def _fetch_recent_trade(self, client: httpx.AsyncClient, addr: NormalizedAddress) -> dict:
        """당월 실거래가 없을 경우 최근 6개월까지 순차 폴백 조회"""
        now = datetime.now()
        for months_ago in range(0, 6):
            deal_ymd = (now - relativedelta(months=months_ago)).strftime("%Y%m")
            params = {
                "serviceKey": settings.DATA_GO_KR_SERVICE_KEY,
                "LAWD_CD": addr.sigungu_cd,
                "DEAL_YMD": deal_ymd,
                "numOfRows": 100,
                "pageNo": 1,
            }
            resp = await client.get(self.APT_TRADE_URL, params=params, timeout=12.0)
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
            for item in root.findall(".//item"):
                apt_nm = (item.findtext("aptNm") or "").strip()
                jibun = (item.findtext("jibun") or "").strip()
                target_jibun = f"{int(addr.bun)}" + (f"-{int(addr.ji)}" if int(addr.ji) > 0 else "")
                if (addr.building_name and addr.building_name in apt_nm) or jibun == target_jibun:
                    return {
                        "aptNm": apt_nm,
                        "excluUseAr": float(item.findtext("excluUseAr") or 84.0),
                        "dealAmount": (item.findtext("dealAmount") or "").strip(),
                        "buildYear": int(item.findtext("buildYear") or 0),
                        "dealDate": f"{item.findtext('dealYear')}-{str(item.findtext('dealMonth')).zfill(2)}-{str(item.findtext('dealDay')).zfill(2)}",
                    }
        return {}

    async def resolve_property_from_address(self, raw_address: str) -> PropertySpec:
        addr = await self.normalize_address(raw_address)
        warnings: List[str] = []

        async with httpx.AsyncClient() as client:
            ledger, trade = await asyncio.gather(
                self._fetch_building_ledger(client, addr),
                self._fetch_recent_trade(client, addr),
            )

        use_apr_day = str(ledger.get("useAprDay") or "")
        build_year = int(use_apr_day[:4]) if len(use_apr_day) >= 4 else trade.get("buildYear", 0)
        households = int(ledger.get("hhldCnt") or 0)
        parking_total = int(ledger.get("indrMechUtcnt") or 0) + int(ledger.get("indrAutoUtcnt") or 0) + int(ledger.get("oudrAutoUtcnt") or 0)

        if households == 0:
            warnings.append("건축물대장 총세대수 미기재 — 중개사 수동 확인 필요")
        if not trade:
            warnings.append("최근 6개월 실거래 신고 이력 없음")

        ratio = f"{parking_total / households:.2f}대" if households > 0 and parking_total > 0 else "확인 필요"
        deal_amount_raw = trade.get("dealAmount", "").replace(",", "")
        formatted_price = f"{int(deal_amount_raw) / 10000:.2f}억원" if deal_amount_raw.isdigit() else "최근 거래 없음"

        return PropertySpec(
            normalized_address=f"{addr.road_addr} ({addr.building_name})".strip(),
            complex_name=addr.building_name or trade.get("aptNm") or addr.jibun_addr,
            build_year=build_year,
            total_households=households,
            parking_count=parking_total,
            parking_ratio=ratio,
            exclusive_area_m2=trade.get("excluUseAr", 84.0),
            recent_trade_price=formatted_price,
            recent_trade_date=trade.get("dealDate", "-"),
            data_warnings=warnings,
        )
`,
  },
  {
    path: "app/services/news_collector.py",
    language: "python",
    summary: "1차 Google 뉴스 RSS(키 불필요·무료) 수집기 · 실패 또는 0건 시 즉시 폴백 예외 발생",
    content: `import html
import re
import xml.etree.ElementTree as ET
from typing import List
from urllib.parse import quote_plus

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from app.schemas import NewsArticle

HTML_TAG_RE = re.compile(r"<[^>]+>")


class RssCollectionFallbackError(Exception):
    """Google 뉴스 RSS 실패 또는 결과 0건 시 Gemini 그라운딩 폴백을 유도합니다."""


class GoogleNewsRssCollector:
    RSS_BASE_URL = "https://news.google.com/rss/search"

    @staticmethod
    def _clean_text(raw: str) -> str:
        return html.unescape(HTML_TAG_RE.sub(" ", raw or "")).strip()

    @retry(
        retry=retry_if_exception_type(httpx.TimeoutException),
        stop=stop_after_attempt(2),
        wait=wait_exponential(min=1, max=3),
        reraise=True,
    )
    async def _fetch_keyword(self, client: httpx.AsyncClient, keyword: str, limit: int) -> List[NewsArticle]:
        url = f"{self.RSS_BASE_URL}?q={quote_plus(keyword)}&hl=ko&gl=KR&ceid=KR:ko"
        resp = await client.get(
            url,
            headers={"User-Agent": "Mozilla/5.0 (compatible; PropFlowBot/1.0)"},
            timeout=10.0,
        )
        resp.raise_for_status()

        root = ET.fromstring(resp.text)
        items: List[NewsArticle] = []
        for item_el in root.findall("./channel/item")[:limit]:
            link = (item_el.findtext("link") or "").strip()
            if not link.startswith(("https://", "http://")):
                continue
            title = self._clean_text(item_el.findtext("title") or "")
            description = self._clean_text(item_el.findtext("description") or "") or title
            pub_date = (item_el.findtext("pubDate") or "").strip()
            items.append(
                NewsArticle(
                    keyword=keyword,
                    title=title,
                    description=description,
                    link=link,
                    pub_date=pub_date,
                )
            )
        return items

    async def collect_latest_news(self, keywords: List[str], per_keyword: int = 5) -> List[NewsArticle]:
        articles: List[NewsArticle] = []
        seen_links: set[str] = set()

        async with httpx.AsyncClient() as client:
            for kw in keywords:
                try:
                    items = await self._fetch_keyword(client, kw, per_keyword)
                except (httpx.HTTPError, ET.ParseError):
                    continue
                for item in items:
                    if item.link in seen_links:
                        continue
                    seen_links.add(item.link)
                    articles.append(item)

        if not articles:
            raise RssCollectionFallbackError("Google 뉴스 RSS 수집 결과가 0건이어서 그라운딩으로 폴백합니다.")
        return articles
`,
  },
  {
    path: "app/services/llm_engine.py",
    language: "python",
    summary: "Google 뉴스 RSS 1차 수집 기사 기반 HTML 생성(그라운딩 미사용) + 실패 시 Gemini Google Search 폴백",
    content: `from typing import List

import bleach
from google import genai
from google.genai import types

from app.config import settings
from app.schemas import BlogDraft, GroundingSource, NewsArticle, PropertySpec, ShortsScript

ALLOWED_HTML_TAGS = [
    "h2", "h3", "p", "ul", "ol", "li", "strong", "em", "blockquote",
    "table", "thead", "tbody", "tr", "th", "td", "a", "br", "hr",
]


class LLMEngine:
    def __init__(self):
        self.client = genai.Client(api_key=settings.GEMINI_API_KEY)
        self.model = settings.GEMINI_MODEL

    @staticmethod
    def _sanitize_html(raw_html: str) -> str:
        return bleach.clean(
            raw_html,
            tags=ALLOWED_HTML_TAGS,
            attributes={"a": ["href", "target", "rel"]},
            strip=True,
        )

    async def generate_daily_blog_from_articles(
        self,
        articles: List[NewsArticle],
        keywords: List[str],
        publish_date: str,
    ) -> BlogDraft:
        """1차 경로: Google 뉴스 RSS 수집 결과를 바탕으로 그라운딩 없이 HTML만 생성(Gemini 검색 쿼터 절약)"""
        kw_str = ", ".join(keywords)
        brief = "\\n\\n".join(
            f"[{idx}] ({a.keyword}) {a.title}\\n- 날짜: {a.pub_date}\\n- 요약: {a.description}\\n- 출처: {a.link}"
            for idx, a in enumerate(articles, start=1)
        )
        prompt = f"""
        아래는 {publish_date} 기준 Google 뉴스 RSS(키 불필요·무료)로 수집한 대한민국 부동산 기사 목록입니다.
        1) 동일 이슈 기사를 중복 병합하고 deduplication_report에 근거를 기록하세요.
        2) '{kw_str}' 축으로 구조화된 시맨틱 HTML 브리핑 포스트와 '실수요자 체크포인트' 요약 표를 작성하세요.
        3) 단정적 투자 권유 표현은 피하고, 객관적 팩트와 실무적 시사점만 작성하세요.

        [Google 뉴스 RSS 수집 기사 브리프]
        {brief}
        """

        resp = self.client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=BlogDraft,
                system_instruction="대한민국 부동산 전문 에디터로서 정확한 한국어 SEO 블로그 HTML을 생성하세요.",
            ),
        )
        draft = BlogDraft.model_validate_json(resp.text)
        draft.collection_mode = "rss_primary"
        draft.grounding_sources = [
            GroundingSource(title=f"[{a.keyword}] {a.title}", uri=a.link) for a in articles
        ]
        draft.html_content = self._sanitize_html(draft.html_content)
        return draft

    async def search_and_generate_daily_blog(
        self,
        keywords: List[str],
        publish_date: str,
        fallback_reason: str = "",
    ) -> BlogDraft:
        """2차 폴백 경로: Google 뉴스 RSS 실패·0건 시 Gemini Google Search Grounding으로 자동 전환"""
        kw_str = ", ".join(keywords)
        search_prompt = f"""
        기준 날짜: {publish_date} (최근 48시간 이내 대한민국 부동산 최신 뉴스 우선)
        키워드: {kw_str}

        각 키워드별로 최신 핵심 기사 3~5건을 Google 검색으로 찾아 아래 형식으로 팩트만 정리하세요:
        - 기사 제목, 언론사, 날짜, 핵심 수치 및 정책 내용
        - 오래된 과거 기사는 제외하고 최근 보도 중심으로 수집하세요.
        """

        grounded_resp = self.client.models.generate_content(
            model=self.model,
            contents=search_prompt,
            config=types.GenerateContentConfig(
                tools=[types.Tool(google_search=types.GoogleSearch())],
            ),
        )

        sources: List[GroundingSource] = []
        seen_uris: set[str] = set()
        candidates = grounded_resp.candidates or []
        if candidates and candidates[0].grounding_metadata:
            for chunk in candidates[0].grounding_metadata.grounding_chunks or []:
                web = getattr(chunk, "web", None)
                if web and web.uri and web.uri not in seen_uris:
                    seen_uris.add(web.uri)
                    sources.append(GroundingSource(title=web.title or web.uri, uri=web.uri))

        format_prompt = f"""
        아래는 {publish_date} 기준 Google Search로 수집한 대한민국 최신 부동산 뉴스 리서치 결과입니다.
        1) 중복되거나 동일 사안을 다루는 기사를 병합하고 deduplication_report에 근거를 기록하세요.
        2) '{kw_str}' 축으로 구조화된 시맨틱 HTML 브리핑 포스트와 '실수요자 체크포인트' 요약 표를 작성하세요.
        3) 단정적 투자 권유 표현은 피하고, 객관적 팩트와 실무적 시사점만 작성하세요.

        [검색된 최신 뉴스 브리프]
        {grounded_resp.text}
        """

        structured_resp = self.client.models.generate_content(
            model=self.model,
            contents=format_prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=BlogDraft,
                system_instruction="대한민국 부동산 전문 에디터로서 정확한 한국어 SEO 블로그 HTML을 생성하세요.",
            ),
        )
        draft = BlogDraft.model_validate_json(structured_resp.text)
        draft.collection_mode = "gemini_grounding_fallback"
        draft.fallback_reason = fallback_reason or "Gemini Google Search Grounding 폴백"
        draft.grounding_sources = sources
        draft.html_content = self._sanitize_html(draft.html_content)
        return draft

    async def generate_shorts_script(
        self,
        property_spec: PropertySpec,
        asking_price: str,
        photo_count: int,
        highlight_note: str = "",
    ) -> ShortsScript:
        prompt = f"""
        아래 국토부 건축물대장·실거래가 기반 매물 데이터로 1080x1920 세로 쇼츠(총 {photo_count}컷) 대본과
        인스타그램 릴스 캡션, 유튜브 쇼츠 메타데이터를 생성하세요.

        - 주소: {property_spec.normalized_address}
        - 단지명: {property_spec.complex_name}
        - 매물 호가: {asking_price}
        - 최근 실거래가: {property_spec.recent_trade_price} ({property_spec.recent_trade_date})
        - 건축년도: {property_spec.build_year}년 / 총 {property_spec.total_households}세대
        - 주차대수: {property_spec.parking_count}대 (세대당 {property_spec.parking_ratio})
        - 전용면적: {property_spec.exclusive_area_m2}㎡
        - 강조 포인트: {highlight_note}

        조건:
        - 정확히 {photo_count}개 컷 생성, 각 자막은 20자 이내로 모바일 가독성 극대화
        - 허위·과장 문구 금지, 중개 매물 핵심 팩트 중심 구성
        """

        response = self.client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=ShortsScript,
                system_instruction="부동산 숏폼 콘텐츠 PD로서 전환율 높은 자막과 플랫폼별 SNS 캡션을 작성하세요.",
            ),
        )
        return ShortsScript.model_validate_json(response.text)
`,
  },
  {
    path: "app/services/video_renderer.py",
    language: "python",
    summary: "FFmpeg 1080x1920 MP4 비동기 렌더링(자막·BGM·줌효과) 및 Creatomate API 페일오버",
    content: `import asyncio
from pathlib import Path
from typing import List

import boto3
import httpx
from fastapi import UploadFile
from PIL import Image, ImageOps

from app.config import settings
from app.schemas import PropertySpec, RenderResult, ShortsScript


class VideoRendererService:
    WORK_DIR = Path("/tmp/propflow_renders")

    def __init__(self):
        self.WORK_DIR.mkdir(parents=True, exist_ok=True)
        self.s3 = (
            boto3.client(
                "s3",
                endpoint_url=settings.S3_ENDPOINT_URL or None,
                aws_access_key_id=settings.S3_ACCESS_KEY,
                aws_secret_access_key=settings.S3_SECRET_KEY,
            )
            if settings.S3_ACCESS_KEY
            else None
        )

    async def save_and_standardize_uploads(self, job_id: str, files: List[UploadFile]) -> List[str]:
        """업로드 이미지(HEIC/회전 EXIF/CMYK 포함)를 1080x1920 호환 sRGB JPEG로 정규화"""
        job_dir = self.WORK_DIR / job_id
        job_dir.mkdir(parents=True, exist_ok=True)
        saved_paths: List[str] = []

        for idx, upload in enumerate(files, start=1):
            raw_path = job_dir / f"raw_{idx}"
            out_path = job_dir / f"photo_{idx}.jpg"
            raw_path.write_bytes(await upload.read())

            with Image.open(raw_path) as img:
                img = ImageOps.exif_transpose(img).convert("RGB")
                img.thumbnail((2160, 3840))
                img.save(out_path, "JPEG", quality=92)
            raw_path.unlink(missing_ok=True)
            saved_paths.append(str(out_path))

        return saved_paths

    def _escape_drawtext(self, text: str) -> str:
        return text.replace("\\\\", "\\\\\\\\").replace(":", "\\\\:").replace("'", "")

    async def _upload_to_public_cdn(self, local_path: Path, key: str) -> str:
        if not self.s3:
            return f"{settings.S3_PUBLIC_BASE_URL}/{key}"
        self.s3.upload_file(
            str(local_path),
            settings.S3_BUCKET_NAME,
            key,
            ExtraArgs={"ContentType": "video/mp4"},
        )
        return f"{settings.S3_PUBLIC_BASE_URL}/{key}"

    async def render_vertical_shorts(
        self,
        job_id: str,
        photo_paths: List[str],
        script: ShortsScript,
        property_spec: PropertySpec,
        asking_price: str,
    ) -> RenderResult:
        if settings.VIDEO_ENGINE == "creatomate" and settings.CREATOMATE_API_KEY:
            return await self._render_via_creatomate(job_id, photo_paths, script, property_spec, asking_price)

        output_path = self.WORK_DIR / job_id / f"{job_id}_shorts.mp4"
        cmd = ["ffmpeg", "-y"]

        filter_parts: List[str] = []
        concat_tags: List[str] = []
        total_duration = 0

        for idx, cut in enumerate(script.cuts):
            photo = photo_paths[idx % len(photo_paths)]
            cmd.extend(["-loop", "1", "-t", str(cut.duration_sec), "-i", photo])
            total_duration += cut.duration_sec

            label = self._escape_drawtext(cut.overlay_label)
            subtitle = self._escape_drawtext(cut.subtitle)
            spec_footer = self._escape_drawtext(
                f"{property_spec.complex_name} | {asking_price} | 전용 {property_spec.exclusive_area_m2}m2"
            )

            # 1080x1920 크롭 + 부드러운 줌 효과 + 하단 반투명 바 + 한글 자막 3단 오버레이
            filter_parts.append(
                f"[{idx}:v]scale=1080:1920:force_original_aspect_ratio=increase,"
                f"crop=1080:1920,zoompan=z='min(zoom+0.0012,1.10)':d={cut.duration_sec * 30}:s=1080x1920:fps=30,"
                f"drawbox=x=50:y=1390:w=980:h=290:color=black@0.62:t=fill,"
                f"drawtext=fontfile='{settings.FFMPEG_FONT_PATH}':text='{label}':fontcolor=0x93C5FD:fontsize=34:x=(w-text_w)/2:y=1425,"
                f"drawtext=fontfile='{settings.FFMPEG_FONT_PATH}':text='{subtitle}':fontcolor=white:fontsize=50:x=(w-text_w)/2:y=1495,"
                f"drawtext=fontfile='{settings.FFMPEG_FONT_PATH}':text='{spec_footer}':fontcolor=0xCBD5E1:fontsize=28:x=(w-text_w)/2:y=1605[v{idx}]"
            )
            concat_tags.append(f"[v{idx}]")

        bgm_idx = len(script.cuts)
        cmd.extend(["-stream_loop", "-1", "-i", settings.BGM_DEFAULT_PATH])
        filter_complex = ";".join(filter_parts) + f";{''.join(concat_tags)}concat=n={len(script.cuts)}:v=1:a=0,format=yuv420p[vout]"

        cmd.extend([
            "-filter_complex", filter_complex,
            "-map", "[vout]",
            "-map", f"{bgm_idx}:a",
            "-c:v", "libx264", "-preset", "medium", "-crf", "20",
            "-c:a", "aac", "-b:a", "192k",
            "-shortest",
            str(output_path),
        ])

        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        _, stderr = await proc.communicate()
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg render failed: {stderr.decode('utf-8', errors='ignore')[-500:]}")

        public_url = await self._upload_to_public_cdn(output_path, f"shorts/{job_id}.mp4")
        return RenderResult(
            local_file_path=str(output_path),
            public_video_url=public_url,
            duration_sec=total_duration,
            engine="ffmpeg",
        )

    async def _render_via_creatomate(
        self,
        job_id: str,
        photo_paths: List[str],
        script: ShortsScript,
        property_spec: PropertySpec,
        asking_price: str,
    ) -> RenderResult:
        """Creatomate REST API 기반 클라우드 렌더링 대안"""
        modifications = {
            "Header-Title": f"{property_spec.complex_name} · {asking_price}",
            "Spec-Footer": f"{property_spec.build_year}년 · {property_spec.total_households}세대 · 전용 {property_spec.exclusive_area_m2}㎡",
        }
        for idx, cut in enumerate(script.cuts, start=1):
            modifications[f"Photo-{idx}"] = f"{settings.S3_PUBLIC_BASE_URL}/uploads/{job_id}/photo_{idx}.jpg"
            modifications[f"Subtitle-{idx}"] = cut.subtitle

        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(
                "https://api.creatomate.com/v1/renders",
                headers={"Authorization": f"Bearer {settings.CREATOMATE_API_KEY}"},
                json={"template_id": settings.CREATOMATE_TEMPLATE_ID, "modifications": modifications},
            )
            resp.raise_for_status()
            render_info = resp.json()[0]
            return RenderResult(
                local_file_path="",
                public_video_url=render_info["url"],
                duration_sec=sum(c.duration_sec for c in script.cuts),
                engine="creatomate",
            )
`,
  },
  {
    path: "app/services/publishers.py",
    language: "python",
    summary: "승인된 브리핑 HTML/JSON 로컬 아카이브 저장 + Meta Graph API 릴스(2단계 폴링) + YouTube Data API v3 쇼츠 업로드",
    content: `import asyncio
import json
from pathlib import Path
from typing import List

import httpx
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

from app.config import settings


class PublisherService:
    # --------------------------------------------------------------------------
    # 1) 승인된 일일 브리핑 HTML & 메타 JSON 아카이브 저장 (status="approved" 또는 "draft")
    # --------------------------------------------------------------------------
    async def save_approved_blog_archive(
        self,
        draft_dict: dict,
        status: str = "approved",
        scheduled_iso: str | None = None,
    ) -> dict:
        archive_dir = Path(settings.BLOG_ARCHIVE_DIR)
        archive_dir.mkdir(parents=True, exist_ok=True)
        slug = draft_dict.get("slug") or "daily-briefing"
        suffix = "" if status == "approved" else ".draft"
        html_path = archive_dir / f"{slug}{suffix}.html"
        meta_path = archive_dir / f"{slug}{suffix}.json"

        html_doc = (
            f"<!doctype html><html lang=\\"ko\\"><head><meta charset=\\"utf-8\\">"
            f"<title>{draft_dict['seo_title']}</title></head><body>"
            f"<h1>{draft_dict['seo_title']}</h1>"
            f"{draft_dict['html_content']}</body></html>"
        )
        html_path.write_text(html_doc, encoding="utf-8")
        meta_path.write_text(
            json.dumps(
                {
                    "title": draft_dict["seo_title"],
                    "slug": slug,
                    "status": status,
                    "scheduled_at": scheduled_iso,
                    "tags": draft_dict.get("tags", []),
                    "grounding_sources": draft_dict.get("grounding_sources", []),
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        return {"html_path": str(html_path), "meta_path": str(meta_path), "status": status}

    # --------------------------------------------------------------------------
    # 2) Meta Graph API: Instagram Reels 컨테이너 생성 -> 인코딩 폴링 -> 게시
    # --------------------------------------------------------------------------
    async def publish_instagram_reels(
        self,
        video_url: str,
        caption: str,
        hashtags: List[str],
        draft_only: bool = False,
    ) -> dict:
        full_caption = f"{caption}\\n\\n{' '.join(hashtags)}"
        base = f"https://graph.facebook.com/v21.0/{settings.META_IG_USER_ID}"

        async with httpx.AsyncClient(timeout=30.0) as client:
            # Step A: 미디어 컨테이너 생성
            create_resp = await client.post(
                f"{base}/media",
                params={
                    "media_type": "REELS",
                    "video_url": video_url,
                    "caption": full_caption,
                    "share_to_feed": "true",
                    "access_token": settings.META_PAGE_ACCESS_TOKEN,
                },
            )
            create_resp.raise_for_status()
            creation_id = create_resp.json()["id"]

            if draft_only:
                return {"creation_id": creation_id, "status": "CONTAINER_DRAFT_CREATED"}

            # Step B: Meta 서버 영상 인코딩 완료(FINISHED) 대기 폴링
            for _ in range(15):
                await asyncio.sleep(4)
                status_resp = await client.get(
                    f"https://graph.facebook.com/v21.0/{creation_id}",
                    params={
                        "fields": "status_code,status",
                        "access_token": settings.META_PAGE_ACCESS_TOKEN,
                    },
                )
                status_code = status_resp.json().get("status_code")
                if status_code == "FINISHED":
                    break
                if status_code == "ERROR":
                    raise RuntimeError(f"Instagram container encoding error: {status_resp.text}")

            # Step C: 실제 릴스 게시
            pub_resp = await client.post(
                f"{base}/media_publish",
                params={
                    "creation_id": creation_id,
                    "access_token": settings.META_PAGE_ACCESS_TOKEN,
                },
            )
            pub_resp.raise_for_status()
            media_id = pub_resp.json()["id"]
            return {"media_id": media_id, "permalink": f"https://www.instagram.com/reel/{media_id}/"}

    # --------------------------------------------------------------------------
    # 3) YouTube Data API v3: 쇼츠 업로드 (기본 private 초안 또는 public 게시)
    # --------------------------------------------------------------------------
    async def upload_youtube_shorts(
        self,
        video_path: str,
        title: str,
        description: str,
        tags: List[str],
        privacy_status: str = "private",
    ) -> dict:
        def _sync_upload() -> dict:
            creds = Credentials(
                token=None,
                refresh_token=settings.YOUTUBE_REFRESH_TOKEN,
                token_uri="https://oauth2.googleapis.com/token",
                client_id=settings.YOUTUBE_CLIENT_ID,
                client_secret=settings.YOUTUBE_CLIENT_SECRET,
                scopes=["https://www.googleapis.com/auth/youtube.upload"],
            )
            youtube = build("youtube", "v3", credentials=creds)
            safe_title = title if "#Shorts" in title else f"{title[:90]} #Shorts"
            body = {
                "snippet": {
                    "title": safe_title,
                    "description": f"{description}\\n\\n#Shorts #부동산 #매물소개",
                    "tags": tags[:15],
                    "categoryId": "22",
                },
                "status": {
                    "privacyStatus": privacy_status,
                    "selfDeclaredMadeForKids": False,
                },
            }
            media = MediaFileUpload(video_path, mimetype="video/mp4", resumable=True)
            request = youtube.videos().insert(part="snippet,status", body=body, media_body=media)
            response = request.execute()
            vid = response["id"]
            return {
                "video_id": vid,
                "privacy_status": privacy_status,
                "studio_url": f"https://studio.youtube.com/video/{vid}/edit",
            }

        return await asyncio.to_thread(_sync_upload)
`,
  },
  {
    path: "app/services/hitl_notifier.py",
    language: "python",
    summary: "Telegram Inline Keyboard 승인 카드, 주소 재요청 대화 상태 관리, Slack 알림 연동",
    content: `import httpx
from typing import Any, Callable, Dict, List

from app.config import settings
from app.schemas import ApprovalDecisionRequest, BlogDraft, PropertySpec, ShortsScript

# 운영 환경에서는 Redis 또는 PostgreSQL로 교체
job_store: Dict[str, dict] = {}
telegram_sessions: Dict[str, dict] = {}


class HITLNotifier:
    @property
    def tg_api(self) -> str:
        return f"https://api.telegram.org/bot{settings.TELEGRAM_BOT_TOKEN}"

    async def notify_admin_alert(self, text: str) -> None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            await client.post(
                f"{self.tg_api}/sendMessage",
                json={"chat_id": settings.TELEGRAM_ADMIN_CHAT_ID, "text": text},
            )
            if settings.SLACK_WEBHOOK_URL:
                await client.post(settings.SLACK_WEBHOOK_URL, json={"text": text})

    async def send_blog_approval_request(self, job_id: str, draft: BlogDraft) -> None:
        bullets = "\\n".join(f"• {b}" for b in draft.slack_summary_bullets)
        route_label = (
            "1차 Google 뉴스 RSS(키 불필요)"
            if draft.collection_mode == "rss_primary"
            else f"2차 Gemini 그라운딩 폴백 ({draft.fallback_reason or '자동 전환'})"
        )
        text = (
            f"📰 [파이프라인 1 승인 요청]\\n"
            f"수집 경로: {route_label}\\n"
            f"제목: {draft.seo_title}\\n"
            f"중복 제거: {draft.deduplication_report.input_count}건 → 핵심 {draft.deduplication_report.unique_topic_count}개 주제\\n\\n"
            f"{bullets}\\n\\n"
            f"최종 확정 및 채널 발송 전 검토 후 아래 버튼을 눌러주세요."
        )
        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "✅ 승인 후 브리핑 발송 · HTML 확정", "callback_data": f"hitl:{job_id}:approve"},
                    {"text": "📝 초안(Draft) 보관", "callback_data": f"hitl:{job_id}:draft_only"},
                ],
                [{"text": "❌ 반려 (발송 취소)", "callback_data": f"hitl:{job_id}:reject"}],
            ]
        }
        async with httpx.AsyncClient(timeout=10.0) as client:
            await client.post(
                f"{self.tg_api}/sendMessage",
                json={
                    "chat_id": settings.TELEGRAM_ADMIN_CHAT_ID,
                    "text": text,
                    "reply_markup": keyboard,
                },
            )

    async def send_shorts_approval_request(
        self,
        job_id: str,
        video_url: str,
        script: ShortsScript,
        property_spec: PropertySpec,
        chat_id: str | None = None,
    ) -> None:
        target_chat = chat_id or settings.TELEGRAM_ADMIN_CHAT_ID
        warnings_txt = (
            "\\n⚠️ 확인 필요: " + ", ".join(property_spec.data_warnings)
            if property_spec.data_warnings
            else ""
        )
        caption = (
            f"🎬 [파이프라인 2 쇼츠 최종 검수]\\n"
            f"매물: {property_spec.complex_name} (전용 {property_spec.exclusive_area_m2}㎡)\\n"
            f"건축/세대/주차: {property_spec.build_year}년 · {property_spec.total_households}세대 · {property_spec.parking_ratio}\\n"
            f"유튜브 제목: {script.youtube_shorts_title}{warnings_txt}"
        )
        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "🚀 승인 (릴스+쇼츠 게시)", "callback_data": f"hitl:{job_id}:approve"},
                    {"text": "📂 초안(비공개) 업로드", "callback_data": f"hitl:{job_id}:draft_only"},
                ],
                [{"text": "❌ 반려", "callback_data": f"hitl:{job_id}:reject"}],
            ]
        }
        async with httpx.AsyncClient(timeout=20.0) as client:
            await client.post(
                f"{self.tg_api}/sendVideo",
                json={
                    "chat_id": target_chat,
                    "video": video_url,
                    "caption": caption,
                    "reply_markup": keyboard,
                },
            )

    async def send_address_retry_prompt(
        self,
        chat_id: str,
        error_message: str,
        suggestions: List[str],
    ) -> None:
        """주소 오입력 시 사진/가격을 유지한 채 후보 버튼 또는 재입력을 유도"""
        text = (
            f"⚠️ 주소 확인이 필요합니다\\n{error_message}\\n\\n"
            f"첨부하신 사진과 매물 가격은 안전하게 보관 중입니다.\\n"
            f"정확한 [시/구/동 + 번지 또는 단지명]만 다시 보내주세요."
        )
        payload: Dict[str, Any] = {"chat_id": chat_id, "text": text}
        if suggestions:
            payload["reply_markup"] = {
                "inline_keyboard": [
                    [{"text": f"📍 {addr[:42]}", "callback_data": f"retry_addr:{idx}"}]
                    for idx, addr in enumerate(suggestions[:4])
                ]
            }
            if chat_id in telegram_sessions:
                telegram_sessions[chat_id]["suggestions"] = suggestions[:4]

        async with httpx.AsyncClient(timeout=10.0) as client:
            await client.post(f"{self.tg_api}/sendMessage", json=payload)

    async def handle_telegram_update(
        self,
        update: dict,
        background_tasks: Any,
        on_listing_ready: Callable,
        on_approval_decision: Callable,
    ) -> dict:
        # 1) Inline Keyboard 승인/주소 선택 콜백 처리
        if "callback_query" in update:
            cb = update["callback_query"]
            data: str = cb.get("data", "")
            chat_id = str(cb["message"]["chat"]["id"])

            if data.startswith("hitl:"):
                _, job_id, decision = data.split(":")
                await on_approval_decision(
                    job_id,
                    ApprovalDecisionRequest(decision=decision, reviewer=f"tg:{chat_id}"),
                )
                return {"ok": True, "action": "hitl_processed"}

            if data.startswith("retry_addr:") and chat_id in telegram_sessions:
                idx = int(data.split(":")[1])
                sess = telegram_sessions.pop(chat_id)
                chosen_addr = sess["suggestions"][idx]
                background_tasks.add_task(
                    on_listing_ready,
                    job_id=sess["pending_job_id"],
                    raw_address=chosen_addr,
                    asking_price=sess["asking_price"],
                    photo_paths=sess["photo_paths"],
                    highlight_note=sess["highlight_note"],
                    reply_chat_id=chat_id,
                )
                return {"ok": True, "action": "address_candidate_selected"}

        # 2) 사용자가 주소 재입력 텍스트를 보낸 경우 자동 재실행
        if "message" in update and "text" in update["message"]:
            chat_id = str(update["message"]["chat"]["id"])
            if chat_id in telegram_sessions:
                sess = telegram_sessions.pop(chat_id)
                new_address = update["message"]["text"].strip()
                background_tasks.add_task(
                    on_listing_ready,
                    job_id=sess["pending_job_id"],
                    raw_address=new_address,
                    asking_price=sess["asking_price"],
                    photo_paths=sess["photo_paths"],
                    highlight_note=sess["highlight_note"],
                    reply_chat_id=chat_id,
                )
                return {"ok": True, "action": "address_retried"}

        return {"ok": True}
`,
  },
  {
    path: "app/services/idempotency.py",
    language: "python",
    summary: "SQLite 기반 run_date 멱등성 키 영구 저장소 (컨테이너 재시작 후에도 중복 실행 방지)",
    content: `import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Tuple


class IdempotencyStore:
    """외부 Redis 없이 단일 VPS 컨테이너 내부 SQLite 파일로 run_date 중복 실행을 차단합니다."""

    def __init__(self, db_path: str):
        self.db_file = Path(db_path)
        self.db_file.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_file, timeout=10.0)
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS pipeline_runs (
                    idempotency_key TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    run_date TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def acquire_daily_lock(
        self,
        idempotency_key: str,
        job_id: str,
        run_date: str,
    ) -> Tuple[bool, str]:
        """PRIMARY KEY 제약으로 동시·중복 실행을 원자적으로 차단합니다."""
        now = datetime.utcnow().isoformat()
        with self._connect() as conn:
            try:
                conn.execute(
                    """
                    INSERT INTO pipeline_runs
                        (idempotency_key, job_id, run_date, status, created_at, updated_at)
                    VALUES (?, ?, ?, 'RUNNING', ?, ?)
                    """,
                    (idempotency_key, job_id, run_date, now, now),
                )
                conn.commit()
                return True, job_id
            except sqlite3.IntegrityError:
                row = conn.execute(
                    "SELECT job_id FROM pipeline_runs WHERE idempotency_key = ?",
                    (idempotency_key,),
                ).fetchone()
                existing_job_id = row[0] if row else job_id
                return False, existing_job_id

    def upsert_lock(
        self,
        idempotency_key: str,
        job_id: str,
        run_date: str,
        status: str,
    ) -> None:
        now = datetime.utcnow().isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO pipeline_runs
                    (idempotency_key, job_id, run_date, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(idempotency_key) DO UPDATE SET
                    job_id = excluded.job_id,
                    status = excluded.status,
                    updated_at = excluded.updated_at
                """,
                (idempotency_key, job_id, run_date, status, now, now),
            )
            conn.commit()

    def mark_completed(self, idempotency_key: str, status: str) -> None:
        now = datetime.utcnow().isoformat()
        with self._connect() as conn:
            conn.execute(
                "UPDATE pipeline_runs SET status = ?, updated_at = ? WHERE idempotency_key = ?",
                (status, now, idempotency_key),
            )
            conn.commit()

    def release_lock(self, idempotency_key: str, job_id: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM pipeline_runs WHERE idempotency_key = ? AND job_id = ? AND status = 'RUNNING'",
                (idempotency_key, job_id),
            )
            conn.commit()
`,
  },
  {
    path: "requirements.txt",
    language: "text",
    summary: "Python 3.11+ 실행 의존성 목록",
    content: `fastapi==0.115.6
uvicorn[standard]==0.34.0
pydantic==2.10.4
pydantic-settings==2.7.1
apscheduler==3.11.0
httpx==0.28.1
tenacity==9.0.0
google-genai==1.5.0
bleach==6.2.0
pillow==11.1.0
python-multipart==0.0.20
python-dateutil==2.9.0.post0
boto3==1.36.0
google-api-python-client==2.159.0
google-auth-oauthlib==1.2.1
`,
  },
  {
    path: "docker-compose.yml",
    language: "yaml",
    summary: "FFmpeg + 한글 Noto 폰트 포함 FastAPI 컨테이너 & n8n 병행 구성",
    content: `services:
  propflow-api:
    build:
      context: .
      dockerfile_inline: |
        FROM python:3.11-slim
        RUN apt-get update && apt-get install -y --no-install-recommends \\
            ffmpeg fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
        WORKDIR /app
        COPY requirements.txt .
        RUN pip install --no-cache-dir -r requirements.txt
        COPY app ./app
        COPY assets ./assets
        CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
    env_file:
      - .env
    ports:
      - "8000:8000"
    volumes:
      - ./assets:/app/assets
      - ./data:/app/data
      - /tmp/propflow_renders:/tmp/propflow_renders
    restart: unless-stopped

  n8n:
    image: n8nio/n8n:latest
    ports:
      - "5678:5678"
    environment:
      - GENERIC_TIMEZONE=Asia/Seoul
      - TZ=Asia/Seoul
      - N8N_HOST=n8n.example.com
    volumes:
      - n8n_data:/home/node/.n8n
    restart: unless-stopped

volumes:
  n8n_data:
`,
  },
  {
    path: ".env.example",
    language: "bash",
    summary: "전체 파이프라인 배포용 환경변수 템플릿 (예시 값)",
    content: `# === 공통 (Gemini 무료 티어 / 경량 Flash) ===
TZ=Asia/Seoul
APP_BASE_URL=https://automation.example.com
STATE_DB_PATH=./data/propflow_state.db
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# === 파이프라인 1: Google 뉴스 RSS 1차 수집 (키 불필요·무료) + HTML 아카이브 저장 ===
# RSS 실패 또는 0건 시 Gemini Google Search 그라운딩으로 자동 폴백
BLOG_ARCHIVE_DIR=./data/published_blogs

# === HITL 승인 및 알림 ===
TELEGRAM_BOT_TOKEN=123456789:ABCDEF_your_bot_token
TELEGRAM_ADMIN_CHAT_ID=987654321
TELEGRAM_WEBHOOK_SECRET=replace_with_random_32char_secret
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/T000/B000/XXXX

# === 파이프라인 2: 주소 검증 & 국토부 공공데이터 ===
JUSO_API_KEY=your_juso_confm_key
DATA_GO_KR_SERVICE_KEY=your_data_go_kr_decoding_key

# === 파이프라인 2: 영상 렌더링 & 미디어 스토리지 ===
VIDEO_ENGINE=ffmpeg
CREATOMATE_API_KEY=optional_creatomate_key
CREATOMATE_TEMPLATE_ID=optional_template_id
S3_ENDPOINT_URL=https://account_id.r2.cloudflarestorage.com
S3_BUCKET_NAME=propflow-media
S3_ACCESS_KEY=your_r2_access_key
S3_SECRET_KEY=your_r2_secret_key
S3_PUBLIC_BASE_URL=https://cdn.example.com

# === 파이프라인 2: Instagram Reels & YouTube Shorts ===
META_IG_USER_ID=17841400000000000
META_PAGE_ACCESS_TOKEN=EAAG_system_user_long_lived_token
YOUTUBE_CLIENT_ID=your_google_oauth_client_id
YOUTUBE_CLIENT_SECRET=your_google_oauth_client_secret
YOUTUBE_REFRESH_TOKEN=1//0g_your_refresh_token
`,
  },
];
