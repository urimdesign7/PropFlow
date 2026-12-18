import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Play,
  Plus,
  Send,
  X,
  XCircle,
} from "lucide-react";
import { parseJsonResponse } from "../utils/safeFetchJson";

interface GroundingSource {
  title: string;
  uri: string;
}

interface RssCollectedArticle {
  keyword: string;
  title: string;
  description: string;
  pubDate: string;
  link: string;
  source?: string;
}

interface Pipeline1ErrorState {
  message: string;
  hint?: string;
  code?: string;
  stageFailed?: "stage1_rss" | "stage2_grounding" | "stage2_html";
  collectionMode?: "rss_primary" | "gemini_grounding_fallback";
  fallbackReason?: string;
  collectedArticles?: RssCollectedArticle[];
}

interface GeneratedBlogResult {
  seoTitle: string;
  slug: string;
  metaDescription: string;
  tags: string[];
  collectionMode?: "rss_primary" | "gemini_grounding_fallback";
  fallbackReason?: string;
  collectedArticles?: RssCollectedArticle[];
  deduplicationReport: {
    inputCount: number;
    uniqueTopicCount: number;
    mergedNotes: string[];
  };
  slackSummaryBullets: string[];
  htmlContent: string;
  groundingSources: GroundingSource[];
  scheduledAt: string;
  elapsedMs?: number;
  speedMode?: "fast" | "quality";
  modelUsed?: string;
  rssCacheHit?: boolean;
}

type PreviewTab = "preview" | "html" | "export";
type HitlDecision = "pending" | "approved" | "draft_only" | "rejected";

function normalizeNaverBlogId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const queryMatch = trimmed.match(/[?&]blogId=([A-Za-z0-9_-]+)/i);
  if (queryMatch?.[1]) return queryMatch[1];

  const urlMatch = trimmed.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)/i);
  if (urlMatch?.[1] && !/^(PostList|PostView|GoBlogWrite)/i.test(urlMatch[1])) {
    return urlMatch[1];
  }

  const cleaned = trimmed.replace(/^@/, "").replace(/^\/+|\/+$/g, "");
  return /^[A-Za-z0-9_-]+$/.test(cleaned) ? cleaned : "";
}

function getNaverBlogWriteUrl(rawId: string): string {
  const blogId = normalizeNaverBlogId(rawId);
  return blogId
    ? `https://blog.naver.com/${encodeURIComponent(blogId)}?Redirect=Write`
    : "https://blog.naver.com/GoBlogWrite.naver";
}

function buildNaverBlogRichPayload(draft: GeneratedBlogResult): {
  richHtml: string;
  plainText: string;
} {
  const safeBody = draft.htmlContent.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "");
  const sourcesHtml =
    draft.groundingSources.length > 0
      ? `<hr /><h3>참고 출처</h3><ul>${draft.groundingSources
          .slice(0, 6)
          .map(
            (s) =>
              `<li><a href="${s.uri.replace(/"/g, "&quot;")}" target="_blank" rel="noreferrer">${s.title.replace(/</g, "&lt;")}</a></li>`
          )
          .join("")}</ul>`
      : "";

  const richHtml = `<div style="font-family: 'Noto Sans KR', sans-serif; line-height: 1.8; color: #222222;">${safeBody}${sourcesHtml}</div>`;

  const plainSources =
    draft.groundingSources.length > 0
      ? `\n\n[참고 출처]\n${draft.groundingSources
          .slice(0, 6)
          .map((s) => `- ${s.title}: ${s.uri}`)
          .join("\n")}`
      : "";

  let plainBody = safeBody
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (typeof document !== "undefined") {
    const tmp = document.createElement("div");
    tmp.innerHTML = safeBody;
    const text = (tmp.innerText || tmp.textContent || "").trim();
    if (text) plainBody = text;
  }

  return {
    richHtml,
    plainText: `${plainBody}${plainSources}`.trim(),
  };
}

async function copyRichHtmlToClipboard(
  richHtml: string,
  plainText: string
): Promise<"rich" | "plain" | "failed"> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([richHtml], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
      return "rich";
    } catch {
      // Fall through to offscreen selection copy
    }
  }

  if (typeof document !== "undefined") {
    const container = document.createElement("div");
    container.contentEditable = "true";
    container.style.position = "fixed";
    container.style.left = "-9999px";
    container.style.top = "0";
    container.style.opacity = "0";
    container.innerHTML = richHtml;
    document.body.appendChild(container);
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(container);
      selection?.removeAllRanges();
      selection?.addRange(range);
      const ok = document.execCommand("copy");
      selection?.removeAllRanges();
      if (ok) return "rich";
    } catch {
      // Fall through to plain text fallback
    } finally {
      document.body.removeChild(container);
    }
  }

  try {
    await navigator.clipboard.writeText(plainText);
    return "plain";
  } catch {
    return "failed";
  }
}

interface Pipeline1SimulatorProps {
  onRecordAudit: (entry: {
    pipeline: string;
    title: string;
    decision: string;
    timestamp: string;
  }) => void;
}

function buildSandboxedBlogDoc(title: string, metaDesc: string, htmlBody: string): string {
  const safeBody = htmlBody.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "");
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<style>
  body {
    font-family: "Noto Sans KR", -apple-system, BlinkMacSystemFont, sans-serif;
    color: #1e293b;
    background: #ffffff;
    margin: 0;
    padding: 24px 28px;
    line-height: 1.75;
    font-size: 14px;
  }
  .meta-kicker { font-size: 12px; color: #64748b; margin-bottom: 6px; }
  h1 { font-size: 22px; line-height: 1.35; color: #0f172a; margin: 0 0 10px; }
  .meta-desc { font-size: 13px; color: #475569; padding-bottom: 16px; border-bottom: 1px solid #e2e8f0; margin-bottom: 20px; }
  h2 { font-size: 17px; color: #0f172a; margin: 22px 0 8px; }
  h3 { font-size: 15px; color: #1e293b; margin: 16px 0 6px; }
  p { margin: 0 0 12px; }
  ul, ol { padding-left: 20px; margin: 0 0 14px; }
  li { margin-bottom: 4px; }
  blockquote { margin: 14px 0; padding: 12px 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; color: #334155; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px; }
  th, td { border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
  th { background: #f8fafc; font-weight: 600; color: #0f172a; }
  a { color: #1d4ed8; text-decoration: underline; }
</style>
</head>
<body>
  <div class="meta-kicker">일일 부동산 브리핑 HTML 미리보기</div>
  <h1>${title.replace(/</g, "&lt;")}</h1>
  <div class="meta-desc">${metaDesc.replace(/</g, "&lt;")}</div>
  ${safeBody}
</body>
</html>`;
}

export function Pipeline1Simulator({ onRecordAudit }: Pipeline1SimulatorProps) {
  const [keywords, setKeywords] = useState<string[]>([
    "부동산 정책",
    "아파트 분양",
    "기준금리",
  ]);
  const [keywordInput, setKeywordInput] = useState("");
  const [publishDate, setPublishDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [tone, setTone] = useState(
    "전문적이면서 실수요자가 이해하기 쉬운 아침 브리핑 톤"
  );
  const [speedMode, setSpeedMode] = useState<"fast" | "quality">("fast");

  const [loading, setLoading] = useState(false);
  const [elapsedTenths, setElapsedTenths] = useState(0);
  const [error, setError] = useState<Pipeline1ErrorState | null>(null);
  const [result, setResult] = useState<GeneratedBlogResult | null>(null);
  const [activeTab, setActiveTab] = useState<PreviewTab>("preview");
  const [hitlStatus, setHitlStatus] = useState<HitlDecision>("pending");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) {
      setElapsedTenths(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedTenths((prev) => prev + 1);
    }, 100);
    return () => window.clearInterval(timer);
  }, [loading]);

  // Naver Blog SmartEditor ONE 1-Click Publish Helper (Zero API key / zero password)
  const [naverBlogId, setNaverBlogId] = useState<string>(() => {
    try {
      return localStorage.getItem("propflow_naver_blog_id") || "";
    } catch {
      return "";
    }
  });
  const [naverBlogCategory, setNaverBlogCategory] = useState<string>(() => {
    try {
      return localStorage.getItem("propflow_naver_blog_category") || "";
    } catch {
      return "";
    }
  });
  const [autoCopyOnApprove, setAutoCopyOnApprove] = useState(true);
  const [richCopyFeedback, setRichCopyFeedback] = useState<{
    type: "rich" | "plain" | "error";
    text: string;
  } | null>(null);

  const normalizedBlogId = normalizeNaverBlogId(naverBlogId);
  const blogWriteUrl = getNaverBlogWriteUrl(naverBlogId);

  useEffect(() => {
    try {
      localStorage.setItem("propflow_naver_blog_id", naverBlogId);
      localStorage.setItem("propflow_naver_blog_category", naverBlogCategory);
    } catch {
      // Ignore storage quota errors
    }
  }, [naverBlogId, naverBlogCategory]);

  const handleAddKeyword = () => {
    const trimmed = keywordInput.trim();
    if (!trimmed || keywords.includes(trimmed) || keywords.length >= 6) return;
    setKeywords((prev) => [...prev, trimmed]);
    setKeywordInput("");
  };

  const handleRemoveKeyword = (kw: string) => {
    if (keywords.length <= 1) return;
    setKeywords((prev) => prev.filter((item) => item !== kw));
  };

  const handleRunPipeline = async () => {
    if (keywords.length === 0) {
      setError({ message: "최소 1개 이상의 검색 키워드를 입력해 주세요." });
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);
    setHitlStatus("pending");
    setRichCopyFeedback(null);

    try {
      const requestBody = JSON.stringify({ keywords, tone, publishDate, speedMode });
      let resp = await fetch("/api/pipeline1/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      if (resp.status === 503 || resp.status === 504) {
        await new Promise((r) => setTimeout(r, 1500));
        resp = await fetch("/api/pipeline1/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: requestBody,
        });
      }
      const parsed = await parseJsonResponse<GeneratedBlogResult & Partial<Pipeline1ErrorState> & { error?: string }>(resp);
      if (!parsed.ok || !parsed.data) {
        const errData = parsed.data;
        setError({
          message:
            errData?.error ||
            parsed.errorMessage ||
            "블로그 포스트 생성 요청에 실패했습니다.",
          hint: errData?.hint || parsed.hint,
          code: errData?.code,
          stageFailed: errData?.stageFailed,
          collectionMode: errData?.collectionMode,
          fallbackReason: errData?.fallbackReason,
          collectedArticles: Array.isArray(errData?.collectedArticles)
            ? errData.collectedArticles
            : [],
        });
        return;
      }
      setResult(parsed.data);
      setActiveTab("preview");
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : "요청 처리 중 오류가 발생했습니다.",
      });
    } finally {
      setLoading(false);
    }
  };

  const copyRichHtmlForNaverBlog = async (draft: GeneratedBlogResult): Promise<boolean> => {
    const { richHtml, plainText } = buildNaverBlogRichPayload(draft);
    const status = await copyRichHtmlToClipboard(richHtml, plainText);
    if (status === "rich") {
      setRichCopyFeedback({
        type: "rich",
        text: "제목·표·링크 서식이 포함된 본문을 클립보드에 복사했습니다. 아래 '네이버 블로그 글쓰기 열기'를 누르고 본문에 Ctrl+V로 붙여넣으세요.",
      });
      return true;
    }
    if (status === "plain") {
      setRichCopyFeedback({
        type: "plain",
        text: "브라우저 제약으로 일반 텍스트로 복사되었습니다. 아래 '본문 서식 다시 복사' 또는 HTML 소스를 활용해 주세요.",
      });
      return true;
    }
    setRichCopyFeedback({
      type: "error",
      text: "클립보드 자동 복사가 차단되었습니다. 아래 '본문 서식 복사' 버튼을 직접 클릭해 주세요.",
    });
    return false;
  };

  const handleHitlAction = async (decision: Exclude<HitlDecision, "pending">) => {
    if (!result) return;

    if (decision !== "approved") {
      setHitlStatus(decision);
      setRichCopyFeedback(null);
      const labelMap: Record<Exclude<HitlDecision, "pending">, string> = {
        approved: "승인 · HTML 확정 및 브리핑 발송 완료",
        draft_only: "로컬 초안 보관 완료",
        rejected: "반려 처리됨",
      };
      onRecordAudit({
        pipeline: "파이프라인 1 · 뉴스 브리핑",
        title: result.seoTitle,
        decision: labelMap[decision],
        timestamp: new Date().toLocaleTimeString("ko-KR", { hour12: false }),
      });
      return;
    }

    setHitlStatus("approved");
    setRichCopyFeedback(null);

    let copied = false;
    if (autoCopyOnApprove) {
      copied = await copyRichHtmlForNaverBlog(result);
    }

    onRecordAudit({
      pipeline: "파이프라인 1 · 뉴스 브리핑",
      title: result.seoTitle,
      decision: copied
        ? "승인 · 네이버 블로그 서식 복사 및 확정"
        : "승인 · HTML 확정 및 브리핑 발송 완료",
      timestamp: new Date().toLocaleTimeString("ko-KR", { hour12: false }),
    });
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-200 pb-6 space-y-1.5">
        <p className="text-xs font-medium text-slate-500">
          파이프라인 1 라이브 시뮬레이터 · Cron 08:00 KST · 1차 Google 뉴스 RSS(키 불필요·무료) → 2차 Gemini 그라운딩 폴백 → HITL 승인
        </p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          일일 부동산 뉴스 브리핑 자동화 시뮬레이터
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
          API 키가 필요 없는 무료 Google 뉴스 RSS(한국어)로 먼저 최신 기사를 수집해 Gemini 검색 할당량을 아끼고,
          네트워크 오류·검색 결과 없음 시에는 자동으로 Gemini Google Search Grounding으로 전환해 시맨틱 HTML 브리핑과 HITL 승인 카드를 생성합니다.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Column: Search Keywords & Run Controls */}
        <div className="xl:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">
                1단계 · 하이브리드 뉴스 수집 설정
              </h2>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                Cron 0 8 * * *
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  발행 예정일 (08:30 예약)
                </label>
                <input
                  type="date"
                  value={publishDate}
                  onChange={(e) => setPublishDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  에디터 문체 설정
                </label>
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="전문적이면서 실수요자가 이해하기 쉬운 아침 브리핑 톤">
                    실수요자 아침 브리핑 톤
                  </option>
                  <option value="데이터와 정책 영향을 강조하는 리서치 리포트 톤">
                    리서치 리포트 분석 톤
                  </option>
                  <option value="친근한 부동산 중개 전문가 뉴스레터 톤">
                    친근한 중개 전문가 톤
                  </option>
                </select>
              </div>
            </div>

            {/* Generation Speed Mode */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700">
                  생성 속도 모드
                </span>
                <span className="text-[11px] text-slate-500">
                  {speedMode === "fast"
                    ? "경량 고속 엔진(Flash Lite) · 약 2~4초"
                    : "심층 추론 엔진(Hydrogen) · 정밀 분석"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setSpeedMode("fast")}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    speedMode === "fast"
                      ? "bg-white text-blue-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  고속 생성 (추천 · ~3초)
                </button>
                <button
                  type="button"
                  onClick={() => setSpeedMode("quality")}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    speedMode === "quality"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  정밀 분석 (고품질)
                </button>
              </div>
            </div>

            {/* Keyword Management */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  검색 키워드 ({keywords.length}/6)
                </span>
                <span className="text-[11px] text-slate-500">
                  Google 뉴스 RSS 1차 수집(키 불필요) · 실패 시 그라운딩 폴백
                </span>
              </div>

              <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                {keywords.map((kw, idx) => (
                  <div
                    key={kw}
                    className="px-3.5 py-2.5 flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-slate-400 tabular-nums">
                        0{idx + 1}
                      </span>
                      <span className="font-semibold text-slate-900">{kw}</span>
                    </div>
                    {keywords.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveKeyword(kw)}
                        aria-label={`${kw} 키워드 제거`}
                        className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {keywords.length < 6 && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddKeyword();
                      }
                    }}
                    placeholder="추가 검색 키워드 입력 (예: 전세사기 예방, 재건축)"
                    className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={handleAddKeyword}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    추가
                  </button>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1 leading-relaxed">
              <div className="font-semibold text-slate-800">하이브리드 실행 동작 방식</div>
              <p>
                1) API 키 없이 완전 무료로 동작하는 Google 뉴스 RSS(ko/KR)를 1차로 호출해 Gemini 검색 할당량 소모 없이 최신 기사를 수집합니다.
              </p>
              <p>
                2) RSS 응답 실패 또는 검색 결과 0건 시 즉시 Gemini Google Search Grounding으로 자동 폴백합니다.
              </p>
            </div>

            {error && (
              <div className="p-3.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
                <div className="space-y-1">
                  <div className="font-semibold">{error.message}</div>
                  {error.hint && (
                    <p className="text-red-700 leading-relaxed">{error.hint}</p>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleRunPipeline}
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {speedMode === "fast" ? "고속 수집·HTML 생성 중..." : "정밀 수집·HTML 생성 중..."}{" "}
                    <span className="font-mono tabular-nums">
                      ({(elapsedTenths / 10).toFixed(1)}초)
                    </span>
                  </span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  파이프라인 1 실행 (
                  {speedMode === "fast" ? "고속 모드 · RSS 1차 수집" : "정밀 모드 · RSS 1차 수집"})
                </>
              )}
            </button>
          </div>

          {/* Naver Blog SmartEditor ONE 1-Click Helper Configuration */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-sm font-bold text-slate-900">
                  네이버 블로그 발행 연동 (키·비밀번호 불필요)
                </h2>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  네이버 블로그는 2020년 공식 글쓰기 API가 종료되어, 블로그 ID만 한 번 저장하면 승인 즉시 스마트에디터 ONE용 서식을 복사하고 글쓰기 화면을 바로 엽니다.
                </p>
              </div>
              {normalizedBlogId ? (
                <span className="text-[11px] font-semibold text-emerald-700 whitespace-nowrap">
                  ID 저장됨
                </span>
              ) : (
                <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
                  기본 연결
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  네이버 블로그 ID (또는 블로그 주소)
                </label>
                <input
                  type="text"
                  value={naverBlogId}
                  onChange={(e) => setNaverBlogId(e.target.value)}
                  placeholder="예: myblogid 또는 blog.naver.com/myblogid"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  목표 카테고리 메모 (선택)
                </label>
                <input
                  type="text"
                  value={naverBlogCategory}
                  onChange={(e) => setNaverBlogCategory(e.target.value)}
                  placeholder="예: 오늘의 부동산 브리핑"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>

            <div className="p-3 rounded-md bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-slate-800">
                  {normalizedBlogId
                    ? `대상 블로그: blog.naver.com/${normalizedBlogId}`
                    : "ID 미입력 시 네이버 기본 블로그 글쓰기 페이지로 이동"}
                </div>
                <div className="text-slate-500">
                  {naverBlogCategory.trim()
                    ? `발행 시 선택할 카테고리 메모: ${naverBlogCategory.trim()}`
                    : "에디터 상단에서 카테고리를 선택한 뒤 본문에 Ctrl+V 하세요."}
                </div>
              </div>
              <a
                href={blogWriteUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 rounded-md whitespace-nowrap shrink-0"
              >
                <span>글쓰기 창 미리 열기</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
        </div>

        {/* Right Column: Generated Output, Partial Stage 1 Results & HITL Approval */}
        <div className="xl:col-span-7 space-y-5">
          {!result && !loading && !error && (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
              <Globe className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-sm font-semibold text-slate-900">
                하이브리드 뉴스 수집 기반 블로그 포스트가 여기에 표시됩니다
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                좌측에서 실행 버튼을 누르면 별도 API 키 없이 Google 뉴스 RSS로 최신 한국 기사를 1차 수집하고, 실패 시
                Gemini Google Search Grounding으로 자동 전환하여 브리핑 HTML과 HITL 승인 카드를 생성합니다.
              </p>
            </div>
          )}

          {!result && !loading && error && (
            <div className="space-y-4">
              {/* Stage 1 Status + Real Google News RSS Articles (only when backend executed Stage 1) */}
              {(error.collectionMode || error.stageFailed) && (
                <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                      {error.collectedArticles && error.collectedArticles.length > 0 ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
                      )}
                      <span>
                        1단계 ·{" "}
                        {error.collectedArticles && error.collectedArticles.length > 0
                          ? `Google 뉴스 RSS 1차 수집 완료 (${error.collectedArticles.length}건)`
                          : "1차 Google 뉴스 RSS 실패 · 2차 그라운딩 전환"}
                      </span>
                    </div>
                    <span className="text-xs font-mono text-slate-500">
                      {error.collectionMode === "rss_primary"
                        ? "RSS_PRIMARY_OK"
                        : "FALLBACK_TO_GROUNDING"}
                    </span>
                  </div>

                  {error.collectedArticles && error.collectedArticles.length > 0 ? (
                    <div className="space-y-2.5">
                      <p className="text-xs text-slate-600">
                        Google 뉴스 RSS로 아래 최신 기사를 정상 수집했으나, 이어지는 2단계(Gemini HTML 생성)에서 할당량 오류가 발생해 수집된 원문만 먼저 표시합니다.
                      </p>
                      <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                        {error.collectedArticles.map((article, idx) => (
                          <div key={idx} className="p-3.5 space-y-1 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                              <span className="font-semibold text-blue-700">
                                {article.keyword}
                                {article.source ? ` · ${article.source}` : ""}
                              </span>
                              <span className="font-mono tabular-nums">{article.pubDate}</span>
                            </div>
                            <a
                              href={article.link}
                              target="_blank"
                              rel="noreferrer"
                              className="font-semibold text-slate-900 hover:text-blue-700 hover:underline inline-flex items-center gap-1"
                            >
                              <span>{article.title}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                            <p className="text-slate-600 leading-relaxed">{article.description}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {error.fallbackReason ||
                        "Google 뉴스 RSS 수집에 실패하여 2차 Gemini Google Search 그라운딩으로 전환했습니다."}
                    </p>
                  )}
                </div>
              )}

              {/* Stage 2 / Server Error Status */}
              <div className="bg-red-50 border border-red-200 rounded-lg p-5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-red-800 text-sm">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>
                      {error.stageFailed === "stage2_grounding"
                        ? "2단계 · Gemini Google Search 그라운딩 중단"
                        : error.stageFailed
                        ? "2단계 · Gemini HTML 생성 중단"
                        : "서버 API 연결 오류"}
                    </span>
                  </div>
                  {error.code && (
                    <span className="font-mono text-[11px] font-semibold text-red-700">
                      {error.code}
                    </span>
                  )}
                </div>
                <p className="font-semibold text-red-900">{error.message}</p>
                {error.hint && (
                  <p className="text-red-700 leading-relaxed">{error.hint}</p>
                )}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleRunPipeline}
                    disabled={loading}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
                  >
                    지금 다시 실행
                  </button>
                </div>
              </div>
            </div>
          )}

          {loading && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 animate-pulse">
              <div className="h-4 bg-slate-200 rounded w-1/3" />
              <div className="h-6 bg-slate-200 rounded w-3/4" />
              <div className="h-3 bg-slate-100 rounded w-full" />
              <div className="h-64 bg-slate-100 rounded w-full" />
            </div>
          )}

          {result && !loading && (
            <>
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="space-y-0.5">
                    <div className="text-xs text-slate-500">
                      {result.collectionMode === "rss_primary"
                        ? "1차 Google 뉴스 RSS 수집"
                        : "2차 Gemini Google Search 폴백"}{" "}
                      ·{" "}
                      <span className="font-mono font-semibold text-slate-800 tabular-nums">
                        출처 {result.groundingSources.length}건 · 핵심{" "}
                        {result.deduplicationReport.uniqueTopicCount}개 주제
                      </span>
                      {typeof result.elapsedMs === "number" && (
                        <>
                          {" "}
                          ·{" "}
                          <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                            {(result.elapsedMs / 1000).toFixed(1)}초 완료
                            {result.rssCacheHit ? " (RSS 캐시)" : ""}
                          </span>
                        </>
                      )}
                    </div>
                    <h2 className="text-base font-bold text-slate-900">{result.seoTitle}</h2>
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                    {(
                      [
                        { id: "preview", label: "HTML 미리보기" },
                        { id: "html", label: "HTML 소스" },
                        { id: "export", label: "아카이브 JSON" },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          activeTab === tab.id
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Verified Collection Sources & Fallback Status */}
                <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-800">
                      {result.collectionMode === "rss_primary"
                        ? `Google 뉴스 RSS 검증 출처 (${result.groundingSources.length}건 · Gemini 검색 쿼터 절약)`
                        : `Google Search Grounding 검증 출처 (${result.groundingSources.length}건)`}
                    </div>
                    {result.fallbackReason && (
                      <span className="text-[11px] text-amber-800 font-medium">
                        {result.fallbackReason}
                      </span>
                    )}
                  </div>
                  {result.groundingSources.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      외부 웹 출처 청크가 반환되지 않았습니다. HITL 검수 시 수치와 날짜를 확인하세요.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-xs">
                      {result.groundingSources.slice(0, 6).map((src, idx) => (
                        <li key={idx} className="flex items-center gap-1.5 min-w-0">
                          <ExternalLink className="w-3 h-3 text-blue-700 shrink-0" />
                          <a
                            href={src.uri}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-700 hover:underline truncate"
                          >
                            {src.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}

                  {result.deduplicationReport.mergedNotes.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 space-y-1">
                      <div className="text-[11px] font-semibold text-slate-700">중복 병합 내역</div>
                      <ul className="space-y-0.5 text-[11px] text-slate-600 list-disc pl-4">
                        {result.deduplicationReport.mergedNotes.map((note, idx) => (
                          <li key={idx}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {activeTab === "preview" && (
                  <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
                    <iframe
                      title="일일 부동산 브리핑 HTML 미리보기"
                      sandbox=""
                      srcDoc={buildSandboxedBlogDoc(
                        result.seoTitle,
                        result.metaDescription,
                        result.htmlContent
                      )}
                      className="w-full h-[420px] bg-white"
                    />
                  </div>
                )}

                {activeTab === "html" && (
                  <div className="bg-slate-950 rounded-md overflow-hidden">
                    <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
                      <span className="font-mono text-xs text-slate-300">post-content.html</span>
                      <button
                        type="button"
                        onClick={() => copyText("html", result.htmlContent)}
                        className="inline-flex items-center gap-1.5 text-xs text-slate-200 hover:text-white cursor-pointer"
                      >
                        {copiedKey === "html" ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedKey === "html" ? "복사됨" : "HTML 복사"}
                      </button>
                    </div>
                    <pre className="p-4 text-xs font-mono text-slate-100 overflow-auto max-h-[380px] code-scroll">
                      <code>{result.htmlContent}</code>
                    </pre>
                  </div>
                )}

                {activeTab === "export" && (
                  <div className="bg-slate-950 rounded-md overflow-hidden">
                    <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
                      <span className="font-mono text-xs text-slate-300">
                        briefing-archive.json
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            "export",
                            JSON.stringify(
                              {
                                title: result.seoTitle,
                                slug: result.slug,
                                metaDescription: result.metaDescription,
                                tags: result.tags,
                                scheduledAt: result.scheduledAt,
                                collectionMode: result.collectionMode,
                                slackSummaryBullets: result.slackSummaryBullets,
                                groundingSources: result.groundingSources,
                                htmlContent: result.htmlContent,
                              },
                              null,
                              2
                            )
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs text-slate-200 hover:text-white cursor-pointer"
                      >
                        {copiedKey === "export" ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedKey === "export" ? "복사됨" : "JSON 복사"}
                      </button>
                    </div>
                    <pre className="p-4 text-xs font-mono text-slate-100 overflow-auto max-h-[380px] code-scroll">
                      <code>
                        {JSON.stringify(
                          {
                            title: result.seoTitle,
                            slug: result.slug,
                            metaDescription: result.metaDescription,
                            tags: result.tags,
                            scheduledAt: result.scheduledAt,
                            collectionMode: result.collectionMode,
                            slackSummaryBullets: result.slackSummaryBullets,
                            groundingSources: result.groundingSources,
                            htmlContent: result.htmlContent,
                          },
                          null,
                          2
                        )}
                      </code>
                    </pre>
                  </div>
                )}
              </div>

              {/* Human-in-the-Loop Approval Gate */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Human-in-the-Loop 최종 승인 카드 (Telegram Bot)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      수집된 뉴스 출처와 날짜·수치를 사람이 확인한 뒤 HTML 아카이브 확정 및 브리핑 발송을 결정합니다.
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      hitlStatus === "approved"
                        ? "text-emerald-700"
                        : hitlStatus === "draft_only"
                        ? "text-blue-700"
                        : hitlStatus === "rejected"
                        ? "text-red-700"
                        : "text-amber-700"
                    }`}
                  >
                    {hitlStatus === "pending" && "승인 대기 중"}
                    {hitlStatus === "approved" && "승인 완료 · 브리핑 발송됨"}
                    {hitlStatus === "draft_only" && "로컬 초안 보관됨"}
                    {hitlStatus === "rejected" && "반려됨 · 발송 중단"}
                  </span>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-2 text-xs text-slate-700">
                  <div className="font-semibold text-slate-900">
                    [승인 요청] {result.seoTitle}
                  </div>
                  <ul className="space-y-1 list-disc pl-4">
                    {result.slackSummaryBullets.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                  <div className="text-[11px] font-mono text-slate-500 pt-1">
                    기준 시각: {result.scheduledAt} · 검증 출처: {result.groundingSources.length}건
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoCopyOnApprove}
                      onChange={(e) => setAutoCopyOnApprove(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                    />
                    <span>승인 즉시 네이버 블로그 스마트에디터 ONE 서식(제목 제외 본문·표·링크) 자동 복사</span>
                  </label>
                  <span className="text-[11px] font-mono text-slate-500">
                    {normalizedBlogId
                      ? `blog.naver.com/${normalizedBlogId}`
                      : "기본 글쓰기 링크 사용"}
                    {naverBlogCategory.trim() ? ` · ${naverBlogCategory.trim()}` : ""}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleHitlAction("approved")}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {autoCopyOnApprove
                      ? "승인 · 블로그 서식 복사 및 글쓰기 준비"
                      : "승인 · HTML 확정 및 글쓰기 준비"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyRichHtmlForNaverBlog(result)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    블로그 본문 서식 복사
                  </button>
                  <button
                    type="button"
                    onClick={() => handleHitlAction("draft_only")}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    초안(Draft)으로만 보관
                  </button>
                  <button
                    type="button"
                    onClick={() => handleHitlAction("rejected")}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    반려 (발송 취소)
                  </button>
                </div>

                {(richCopyFeedback || hitlStatus === "approved") && (
                  <div
                    className={`p-4 rounded-md border text-xs space-y-3 ${
                      richCopyFeedback?.type === "error"
                        ? "bg-amber-50 border-amber-200"
                        : "bg-emerald-50 border-emerald-200"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        className={`font-semibold ${
                          richCopyFeedback?.type === "error"
                            ? "text-amber-900"
                            : "text-emerald-900"
                        }`}
                      >
                        {richCopyFeedback
                          ? richCopyFeedback.text
                          : "네이버 블로그 글쓰기 창에서 제목·본문·태그를 붙여넣어 바로 발행할 수 있습니다."}
                      </div>
                      {naverBlogCategory.trim() && (
                        <span className="text-[11px] font-medium text-emerald-900 bg-white border border-emerald-300 px-2 py-0.5 rounded">
                          카테고리: {naverBlogCategory.trim()}
                        </span>
                      )}
                    </div>

                    <div className="bg-white/80 border border-emerald-200/80 rounded p-2.5 text-[11px] text-slate-700 space-y-1 leading-relaxed">
                      <div className="font-semibold text-slate-900">
                        네이버 블로그는 2020년 공식 외부 글쓰기 API 종료로 자동 백그라운드 등록이 지원되지 않습니다. 아래 순서로 붙여넣어 주세요:
                      </div>
                      <div>1) 이미 클립보드에 서식 본문이 복사되었습니다.</div>
                      <div>2) 오른쪽 초록색 <strong>[네이버 블로그 글쓰기 열기]</strong> 버튼을 눌러 새 탭에서 에디터를 엽니다.</div>
                      <div>3) 에디터 본문 영역에 <strong>Ctrl+V</strong>(Mac은 Cmd+V)로 붙여넣고, 필요 시 <strong>제목 복사</strong>·<strong>태그 복사</strong> 버튼으로 채워 발행하세요.</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyText("blogTitle", result.seoTitle)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                      >
                        {copiedKey === "blogTitle" ? (
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedKey === "blogTitle" ? "제목 복사됨" : "제목 복사"}
                      </button>

                      <button
                        type="button"
                        onClick={() => void copyRichHtmlForNaverBlog(result)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        본문 서식 다시 복사
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          copyText(
                            "blogTags",
                            result.tags.map((t) => `#${t.replace(/^#/, "")}`).join(" ")
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                      >
                        {copiedKey === "blogTags" ? (
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedKey === "blogTags" ? "태그 복사됨" : "태그 복사"}
                      </button>

                      <a
                        href={blogWriteUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                      >
                        <span>네이버 블로그 글쓰기 열기</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                )}

                {hitlStatus !== "pending" && (
                  <div className="p-3.5 rounded-md bg-slate-900 text-slate-100 font-mono text-xs space-y-1">
                    {hitlStatus === "approved" && (
                      <>
                        <div className="text-emerald-400">
                          [HTML Archive Saved] ./data/published_blogs/{result.slug}.html ({result.scheduledAt})
                        </div>
                        <div className="text-emerald-300">
                          [Naver Blog Ready] {blogWriteUrl}
                        </div>
                        <div className="text-slate-300">
                          [Telegram/Slack 브리핑 발송 완료] {result.seoTitle}
                        </div>
                      </>
                    )}
                    {hitlStatus === "draft_only" && (
                      <div className="text-blue-300">
                        [Draft Saved] ./data/published_blogs/{result.slug}.draft.json · 검수 대기함으로 보관되었습니다.
                      </div>
                    )}
                    {hitlStatus === "rejected" && (
                      <div className="text-red-300">
                        [HITL Rejected] 발송이 중단되었으며 텔레그램 채널에 반려 이력이 기록되었습니다.
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
