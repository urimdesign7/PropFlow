import { useState } from "react";
import { Search, ShieldCheck, AlertTriangle, CheckCircle2 } from "lucide-react";
import { API_KEY_SPECS, ERROR_HANDLING_CASES } from "../data/architectureData";

type PipelineFilter = "전체" | "공통" | "파이프라인 1" | "파이프라인 2";

interface GovernanceViewProps {
  embedded?: boolean;
}

export function GovernanceView({ embedded = false }: GovernanceViewProps) {
  const [filter, setFilter] = useState<PipelineFilter>("전체");
  const [query, setQuery] = useState("");

  const filteredKeys = API_KEY_SPECS.filter((spec) => {
    const matchesPipeline = filter === "전체" || spec.pipeline === filter;
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      spec.service.toLowerCase().includes(q) ||
      spec.provider.toLowerCase().includes(q) ||
      spec.envVars.some((v) => v.toLowerCase().includes(q));
    return matchesPipeline && matchesQuery;
  });

  return (
    <div className="space-y-8">
      {/* Header */}
      {embedded ? (
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">
            단계별 API 키 명세 &amp; 예외·승인 정책
          </h2>
          <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
            자체 서버 또는 n8n 배포 시 필요한 API 환경변수 목록, 주소 오입력 재요청 규칙, 그리고 HITL 승인 상태 머신 규격입니다.
          </p>
        </div>
      ) : (
        <div className="border-b border-slate-200 pb-6 space-y-1.5">
          <p className="text-xs font-medium text-slate-500">
            운영 보안 명세 · 외부 API 키 목록 · 예외 처리 및 HITL 승인 거버넌스
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            단계별 API 키 목록 &amp; 예외·승인 정책
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
            두 자동화 파이프라인을 자체 서버(FastAPI/Docker) 또는 n8n에 배포할 때 발급해야 하는 모든 API 키,
            인증 방식, 쿼터 제한, 그리고 주소 오입력 및 승인 미응답 예외 처리 규칙을 정리했습니다.
          </p>
        </div>
      )}

      {/* Section 1: API Key Specification Matrix */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              01. 단계별 필수 API 키 명세표 ({filteredKeys.length}종)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              모든 키는 서버 환경변수(.env) 또는 n8n Credentials에 보관하며 클라이언트에 노출하지 않습니다.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="서비스 또는 환경변수 검색"
                className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 w-48"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(["전체", "공통", "파이프라인 1", "파이프라인 2"] as PipelineFilter[]).map(
                (item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setFilter(item)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === item
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {item}
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">적용 대상</th>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">연동 서비스 &amp; 발급처</th>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">환경변수명</th>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">할당량 · 과금</th>
                <th className="py-3 px-5 font-semibold">인증 및 실무 주의사항</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredKeys.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-500">
                    검색 조건에 일치하는 API 항목이 없습니다.
                  </td>
                </tr>
              ) : (
                filteredKeys.map((spec) => (
                  <tr key={spec.id} className="hover:bg-slate-50/70 align-top">
                    <td className="py-3.5 px-5 font-medium text-slate-900 whitespace-nowrap">
                      {spec.pipeline}
                    </td>
                    <td className="py-3.5 px-5 min-w-[200px]">
                      <div className="font-semibold text-slate-900">{spec.service}</div>
                      <div className="text-slate-500 mt-0.5">{spec.provider}</div>
                    </td>
                    <td className="py-3.5 px-5 font-mono text-[11px] text-blue-800 min-w-[210px]">
                      {spec.envVars.map((env) => (
                        <div key={env} className="leading-5">
                          {env}
                        </div>
                      ))}
                    </td>
                    <td className="py-3.5 px-5 min-w-[190px] leading-relaxed tabular-nums">
                      {spec.quotaNote}
                    </td>
                    <td className="py-3.5 px-5 min-w-[240px] leading-relaxed">
                      <div className="font-medium text-slate-800">{spec.authMethod}</div>
                      <div className="text-slate-500 mt-0.5">{spec.securityNote}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Exception & Retry Matrix */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900">
            02. 예외 처리 및 장애 복구 시나리오 (주소 오입력 재요청 포함)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            외부 공공데이터·SNS API 장애나 사용자 입력 오류 발생 시 데이터 유실 없이 안전하게 복구합니다.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">구분</th>
                <th className="py-3 px-5 font-semibold whitespace-nowrap">예외 유형</th>
                <th className="py-3 px-5 font-semibold">감지 조건</th>
                <th className="py-3 px-5 font-semibold">자동 복구 로직</th>
                <th className="py-3 px-5 font-semibold">사용자 / 운영자 후속 조치</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {ERROR_HANDLING_CASES.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/70 align-top">
                  <td className="py-3.5 px-5 font-medium text-slate-900 whitespace-nowrap">
                    {item.pipeline}
                  </td>
                  <td className="py-3.5 px-5 font-semibold text-red-700 min-w-[210px]">
                    <span className="inline-flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>{item.errorType}</span>
                    </span>
                  </td>
                  <td className="py-3.5 px-5 min-w-[190px] leading-relaxed">
                    {item.triggerCondition}
                  </td>
                  <td className="py-3.5 px-5 min-w-[230px] leading-relaxed text-slate-800">
                    {item.automatedRecovery}
                  </td>
                  <td className="py-3.5 px-5 min-w-[210px] leading-relaxed text-slate-600">
                    {item.userOrAdminAction}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: HITL Approval State Machine */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            03. Human-in-the-Loop (HITL) 승인 상태 머신 규격
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            부동산 표시광고법 위반 및 허위 시세 표기를 원천 차단하기 위해 모든 외부 게시는 아래 승인 상태를 거칩니다.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-mono text-xs font-semibold text-slate-500">STATE 01</div>
            <div className="text-sm font-bold text-slate-900">PROCESSING</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              뉴스 수집·국토부 매핑·LLM 생성·MP4 렌더링 진행 중. 주소 오류 시 즉시{" "}
              <span className="font-mono text-red-700">NEEDS_ADDRESS_RETRY</span>로 전이.
            </p>
          </div>
          <div className="border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-mono text-xs font-semibold text-amber-700">STATE 02</div>
            <div className="text-sm font-bold text-slate-900">PENDING_APPROVAL</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              슬랙/텔레그램으로 블로그 요약 또는 완성 쇼츠 MP4 전송. 관리자 화이트리스트 ID만 승인 버튼 실행 가능.
            </p>
          </div>
          <div className="border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-mono text-xs font-semibold text-emerald-700">STATE 03</div>
            <div className="text-sm font-bold text-slate-900">APPROVED → PUBLISHED</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              승인 시 HTML 브리핑 아카이브 확정 및 Telegram·Slack 발송 또는 IG Reels + YouTube Shorts
              배포 후 결과 URL 회신.
            </p>
          </div>
          <div className="border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-mono text-xs font-semibold text-slate-700">FAIL-SAFE</div>
            <div className="text-sm font-bold text-slate-900">DRAFT_ONLY / REJECTED</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              승인 타임아웃(45분/24시간) 또는 초안 저장 선택 시 비공개(<span className="font-mono">draft / private</span>)로
              안전 저장.
            </p>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
            <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
            Webhook 요청 검증: X-Telegram-Bot-Api-Secret-Token &amp; Slack Signing Secret
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            감사 로그: 승인자 ID, 승인 시각(KST), 배포 결과 ID 영구 기록
          </span>
        </div>
      </section>
    </div>
  );
}
