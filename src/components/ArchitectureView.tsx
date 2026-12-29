import { useState } from "react";
import {
  ArrowRight,
  Clock,
  Cpu,
  Database,
  Film,
  Send,
  Server,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import {
  PIPELINE_1_NODES,
  PIPELINE_2_NODES,
  type ArchitectureNode,
  type NodeCategory,
  type PipelineId,
} from "../data/architectureData";

interface ArchitectureViewProps {
  onJumpToSimulator: (pipeline: PipelineId) => void;
  onJumpToCode: () => void;
  embedded?: boolean;
}

const CATEGORY_META: Record<
  NodeCategory,
  { label: string; toneClass: string; Icon: typeof Clock }
> = {
  trigger: { label: "트리거 · 접수", toneClass: "text-slate-700", Icon: Clock },
  api: { label: "무료 외부 API", toneClass: "text-blue-700", Icon: Database },
  ai: { label: "경량 LLM 처리", toneClass: "text-indigo-700", Icon: Cpu },
  media: { label: "자체 FFmpeg 렌더링", toneClass: "text-slate-800", Icon: Film },
  hitl: { label: "HITL 승인 게이트", toneClass: "text-amber-700", Icon: UserCheck },
  publish: { label: "자동 발행 · 배포", toneClass: "text-emerald-700", Icon: Send },
  error: { label: "검증 · 예외 처리", toneClass: "text-red-700", Icon: ShieldAlert },
};

type VpsTier = "basic" | "standard";

const VPS_TIERS: Record<VpsTier, { label: string; spec: string; monthlyKrw: number }> = {
  basic: {
    label: "실속형 VPS",
    spec: "2 vCPU · 2GB RAM (Hetzner / Lightsail)",
    monthlyKrw: 8500,
  },
  standard: {
    label: "여유형 VPS (권장)",
    spec: "2 vCPU · 4GB RAM (동시 렌더링 안정)",
    monthlyKrw: 16000,
  },
};

export function ArchitectureView({
  onJumpToSimulator,
  onJumpToCode,
  embedded = false,
}: ArchitectureViewProps) {
  const [activePipeline, setActivePipeline] = useState<PipelineId>("pipeline1");
  const nodes = activePipeline === "pipeline1" ? PIPELINE_1_NODES : PIPELINE_2_NODES;
  const [selectedNodeId, setSelectedNodeId] = useState<string>(PIPELINE_1_NODES[0].id);

  // Interactive low-cost self-hosted monthly estimator state
  const [vpsTier, setVpsTier] = useState<VpsTier>("standard");
  const [monthlyShorts, setMonthlyShorts] = useState<number>(45);
  const [includeTts, setIncludeTts] = useState<boolean>(false);

  const selectedNode: ArchitectureNode =
    nodes.find((n) => n.id === selectedNodeId) ?? nodes[0];

  const handlePipelineChange = (next: PipelineId) => {
    setActivePipeline(next);
    const first = next === "pipeline1" ? PIPELINE_1_NODES[0] : PIPELINE_2_NODES[0];
    setSelectedNodeId(first.id);
  };

  // Cost calculation (KRW)
  const vpsCost = VPS_TIERS[vpsTier].monthlyKrw;
  const blogLlmCost = 900; // 30 posts/mo on lightweight Flash LLM
  const shortsLlmCost = Math.round(monthlyShorts * 65); // ~65 KRW per shorts script + captions
  const ttsCost = includeTts ? Math.round(monthlyShorts * 55) : 0;
  const totalMonthlyKrw = vpsCost + blogLlmCost + shortsLlmCost + ttsCost;

  return (
    <div className="space-y-8">
      {/* Header & Pipeline Switcher */}
      <div
        className={`flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between ${
          embedded ? "pb-2" : "border-b border-slate-200 pb-6"
        }`}
      >
        {embedded ? (
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              저비용 자체 구축형 자동화 블루프린트
            </h2>
            <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
              단일 VPS(FastAPI + FFmpeg)와 Google 뉴스 RSS 1차 수집(실패 시 Gemini Search 폴백)·공공·SNS API 조합으로 구성된 전체 파이프라인 노드 설계입니다.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-500">
              저비용 자체 구축형 아키텍처 · 단일 VPS (FastAPI + FFmpeg) · Google 뉴스 RSS 무료 1차 수집 → Gemini 그라운딩 폴백
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              저비용 자체 구축형 자동화 블루프린트
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              유료 영상 렌더링 API(Creatomate)·n8n Cloud 구독을 제거하고,
              단일 VPS 컨테이너 내 Python(FastAPI) + FFmpeg와 API 키 불필요 무료 Google 뉴스 RSS(실패 시 Gemini Search 자동 전환)·공공·SNS API 조합으로 초경량 운영이 가능하도록 설계했습니다.
            </p>
          </div>
        )}

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start lg:self-auto shrink-0">
          <button
            type="button"
            onClick={() => handlePipelineChange("pipeline1")}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activePipeline === "pipeline1"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            파이프라인 1 · 일일 뉴스 블로그
          </button>
          <button
            type="button"
            onClick={() => handlePipelineChange("pipeline2")}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activePipeline === "pipeline2"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            파이프라인 2 · 매물 쇼츠 &amp; SNS
          </button>
        </div>
      </div>

      {/* Self-Hosted Architecture Summary Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">실행 인프라</div>
          <div className="mt-1 text-sm font-semibold text-slate-900">
            단일 VPS · Docker Compose
          </div>
          <div className="mt-1 text-xs text-slate-500">
            FastAPI + APScheduler + FFmpeg 통합
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">영상 렌더링 · 스토리지</div>
          <div className="mt-1 text-sm font-semibold text-emerald-700">
            자체 FFmpeg · R2 (월 0원)
          </div>
          <div className="mt-1 text-xs text-slate-500">
            유료 렌더링 API 제거 · 7일 자동 만료
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">외부 API · 승인 채널</div>
          <div className="mt-1 text-sm font-semibold text-slate-900">
            Google 뉴스 RSS(무료) · Gemini 폴백 · 국토부
          </div>
          <div className="mt-1 text-xs text-slate-500">
            별도 키 없이 RSS 우선 수집 후 자동 그라운딩 전환
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">월 예상 운영비 (자체 구축 기준)</div>
          <div className="mt-1 text-sm font-bold text-blue-700 tabular-nums">
            약 {totalMonthlyKrw.toLocaleString()}원 / 월
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            VPS + 경량 LLM (쇼츠 월 {monthlyShorts}편 기준)
          </div>
        </div>
      </div>

      {/* Main Split: Interactive Node Sequence + Detailed Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Node Flow List */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          <div className="px-5 py-3.5 flex items-center justify-between bg-slate-50/70 rounded-t-lg">
            <span className="text-xs font-semibold text-slate-700">
              {activePipeline === "pipeline1"
                ? "파이프라인 1 자체 구축 실행 단계 (4단계 · Google 뉴스 RSS 1차 + 그라운딩 폴백)"
                : "파이프라인 2 자체 구축 실행 단계 (7단계 · FFmpeg + 예외 분기)"}
            </span>
            <span className="text-xs text-slate-500">단계별 비용·모듈 명세 확인</span>
          </div>

          {nodes.map((node) => {
            const meta = CATEGORY_META[node.category];
            const Icon = meta.Icon;
            const isSelected = node.id === selectedNode.id;

            return (
              <button
                key={node.id}
                type="button"
                onClick={() => setSelectedNodeId(node.id)}
                className={`w-full text-left px-5 py-4 transition-colors flex items-start gap-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
                  isSelected ? "bg-blue-50/60" : "hover:bg-slate-50"
                }`}
              >
                <div
                  className={`mt-0.5 font-mono text-xs font-semibold tabular-nums w-7 shrink-0 ${
                    isSelected ? "text-blue-700" : "text-slate-400"
                  }`}
                >
                  {node.step}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span className={`font-medium inline-flex items-center gap-1 ${meta.toneClass}`}>
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      {meta.label}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-medium text-emerald-700 tabular-nums">
                      {node.costNote}
                    </span>
                  </div>

                  <div className="text-sm font-semibold text-slate-900">
                    {node.title}
                  </div>
                  <div className="text-xs text-slate-600 leading-relaxed">
                    {node.subtitle}
                  </div>
                </div>

                <ArrowRight
                  className={`w-4 h-4 mt-1 shrink-0 transition-transform ${
                    isSelected ? "text-blue-700 translate-x-0.5" : "text-slate-300"
                  }`}
                />
              </button>
            );
          })}
        </div>

        {/* Right: Selected Node Inspector */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-5 xl:sticky xl:top-6">
          <div className="space-y-1.5 pb-4 border-b border-slate-100">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-blue-700 tabular-nums">
                Step {selectedNode.step}
              </span>
              <span aria-hidden="true">/</span>
              <span>{CATEGORY_META[selectedNode.category].label}</span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-emerald-700">{selectedNode.costNote}</span>
            </div>
            <h2 className="text-lg font-bold text-slate-900">{selectedNode.title}</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              {selectedNode.description}
            </p>
          </div>

          <div className="space-y-4 text-xs">
            <div>
              <div className="font-semibold text-slate-700 mb-1">Python (FastAPI) 구현 위치</div>
              <div className="font-mono bg-slate-950 text-slate-100 px-3 py-2 rounded-md overflow-x-auto">
                {selectedNode.pythonModule}
              </div>
            </div>

            <div>
              <div className="font-semibold text-slate-700 mb-1">자체 구축 런타임 구성 요소</div>
              <div className="font-mono bg-slate-100 text-slate-800 px-3 py-2 rounded-md">
                {selectedNode.runtimeComponent}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 pt-1">
              <div>
                <div className="font-semibold text-slate-700 mb-1">입력 데이터 스키마</div>
                <div className="font-mono bg-slate-50 border border-slate-200 text-slate-700 px-3 py-2 rounded-md break-all">
                  {selectedNode.inputContract}
                </div>
              </div>
              <div>
                <div className="font-semibold text-slate-700 mb-1">출력 데이터 스키마</div>
                <div className="font-mono bg-slate-50 border border-slate-200 text-slate-700 px-3 py-2 rounded-md break-all">
                  {selectedNode.outputContract}
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100">
              <div className="font-semibold text-slate-800 mb-1">예외 처리 및 저사양 서버 보호 정책</div>
              <p className="text-slate-600 leading-relaxed">{selectedNode.errorHandling}</p>
            </div>

            <div className="pt-2 border-t border-slate-100">
              <div className="font-semibold text-slate-800 mb-1.5">필요 환경변수</div>
              <div className="flex flex-wrap gap-x-2 gap-y-1 font-mono text-slate-600">
                {selectedNode.requiredEnvVars.map((env, i) => (
                  <span key={env}>
                    {env}
                    {i < selectedNode.requiredEnvVars.length - 1 ? " ·" : ""}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => onJumpToSimulator(activePipeline)}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              이 파이프라인 직접 시뮬레이션하기
            </button>
            <button
              type="button"
              onClick={onJumpToCode}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              FastAPI 실행 코드 보기
            </button>
          </div>
        </div>
      </div>

      {/* Low-Cost Self-Hosted Topology & Live Monthly Cost Estimator */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-700 shrink-0" />
              단일 VPS 자체 구축 배포 토폴로지 &amp; 월 운영비 시뮬레이터
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              단일 VPS 기반 순수 자동화 파이프라인 인프라 및 API 월간 운영비만 산출합니다.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md self-start md:self-auto">
            {(["basic", "standard"] as VpsTier[]).map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => setVpsTier(tier)}
                className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  vpsTier === tier
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {VPS_TIERS[tier].label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Controls */}
          <div className="lg:col-span-5 space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="shorts-volume" className="font-semibold text-slate-700">
                  월간 매물 쇼츠 제작 편수
                </label>
                <span className="font-mono font-bold text-blue-700 tabular-nums">
                  월 {monthlyShorts}편 (일 {(monthlyShorts / 30).toFixed(1)}편)
                </span>
              </div>
              <input
                id="shorts-volume"
                type="range"
                min={10}
                max={150}
                step={5}
                value={monthlyShorts}
                onChange={(e) => setMonthlyShorts(Number(e.target.value))}
                className="w-full accent-blue-700 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                <span>10편</span>
                <span>60편</span>
                <span>150편 (YouTube 무료 일 6건 한도 내)</span>
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3 border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50">
              <input
                type="checkbox"
                checked={includeTts}
                onChange={(e) => setIncludeTts(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600 cursor-pointer"
              />
              <div className="text-xs">
                <div className="font-semibold text-slate-900">AI 성우 나레이션(TTS) 추가</div>
                <div className="text-slate-500 mt-0.5">
                  자막+BGM 대신 음성 더빙을 포함할 경우 편당 약 55원 수준 추가
                </div>
              </div>
            </label>

            <div className="p-4 rounded-lg bg-slate-900 text-slate-100 space-y-1.5">
              <div className="text-xs text-slate-400">월 예상 총 운영 비용 (자체 구축 기준)</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-white">
                약 {totalMonthlyKrw.toLocaleString()}원 <span className="text-xs font-normal text-slate-400">/ 월</span>
              </div>
              <div className="text-[11px] text-emerald-400">
                유료 렌더링(Creatomate) + n8n Cloud 대비 월 약 8만~9만원 절감
              </div>
            </div>
          </div>

          {/* Breakdown Table */}
          <div className="lg:col-span-7 overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">구성 요소</th>
                  <th className="py-2.5 px-4 font-semibold">자체 구축 스펙</th>
                  <th className="py-2.5 px-4 font-semibold text-right whitespace-nowrap">월 예상 비용</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                <tr>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">단일 VPS 서버</td>
                  <td className="py-2.5 px-4">{VPS_TIERS[vpsTier].spec} · Docker</td>
                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    {vpsCost.toLocaleString()}원
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">Gemini API (생성·폴백)</td>
                  <td className="py-2.5 px-4">Google 뉴스 RSS 1차 수집 시 그라운딩 미사용 · 블로그 30편 + 쇼츠 {monthlyShorts}편</td>
                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    0 ~ {(blogLlmCost + shortsLlmCost).toLocaleString()}원
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">FFmpeg + R2 스토리지</td>
                  <td className="py-2.5 px-4">로컬 1080×1920 렌더링 · R2 10GB 무료 티어(7일 만료)</td>
                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                    0원
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">RSS · 공공 · SNS 연동 7종</td>
                  <td className="py-2.5 px-4">Google 뉴스 RSS(키 불필요·무제한) · 행안부 · 국토부 2종 · Telegram · Meta · YouTube</td>
                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                    0원
                  </td>
                </tr>
                {includeTts && (
                  <tr>
                    <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">AI 음성 나레이션 (선택)</td>
                    <td className="py-2.5 px-4">쇼츠 {monthlyShorts}편 × 약 120자 TTS 합성</td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {ttsCost.toLocaleString()}원
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
