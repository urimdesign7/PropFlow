import { useEffect, useState } from "react";
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  Home,
  Image as ImageIcon,
  Loader2,
  MapPin,
  RotateCcw,
  Search,
  TrainFront,
} from "lucide-react";
import { parseJsonResponse } from "../utils/safeFetchJson";

export interface SelectedPropertyForShorts {
  address: string;
  dongHo?: string;
  askingPrice?: string;
  highlightNote?: string;
  token: number;
}

interface PropertySearchViewProps {
  onSendToShorts: (payload: Omit<SelectedPropertyForShorts, "token">) => void;
}

interface SearchPhoto {
  type: "외관" | "내부 VR" | "평면도";
  label: string;
  url: string;
}

interface SearchRoomType {
  id: number;
  title: string;
  exclusiveAreaM2: number;
  exclusiveAreaPyeong: number;
  supplyAreaPyeong: number;
  rooms: number | null;
  bathrooms: number | null;
  entranceType: string;
  salePriceText: string;
  rentPriceText: string;
  manageCostText: string;
  officialPriceText: string;
  floorPlanUrl: string;
}

interface SearchListingItem {
  id: string;
  tranType: "매매" | "전세" | "월세";
  priceText: string;
  depositManwon: number;
  rentManwon: number;
  dong: string;
  floor: string;
  roomTypeTitle: string;
  exclusiveAreaM2: number;
  supplyAreaPyeong: number;
  rooms: number | null;
  bathrooms: number | null;
  title: string;
  thumbnailUrl: string;
  matchedConditions: string[];
}

interface PropertySearchResultItem {
  id: string;
  complexName: string;
  propertyType: string;
  address: string;
  roadAddress: string;
  lat: number;
  lng: number;
  stationDistance: {
    stationName: string;
    line: string;
    meters: number;
    walkMinutes: number;
  } | null;
  buildYear: number;
  totalHouseholds: number;
  totalDong: number;
  floorRange: string;
  parkingCount: number;
  parkingRatio: string;
  parkingLocation: string;
  heatingType: string;
  heatingFuel: string;
  constructorName: string;
  floorAreaRatio: number | null;
  buildingCoverageRatio: number | null;
  reviewScore: number | null;
  reviewSummary: string | null;
  priceSummary: {
    tradeRange: string;
    rentSample: string;
    listingCount: number;
    itemCountPerTranType: { trade?: number; charter?: number; rental?: number };
  };
  photos: SearchPhoto[];
  roomTypes: SearchRoomType[];
  listings: SearchListingItem[];
  naverUrl: string;
  zigbangUrl: string;
}

interface NaverGroundedResult {
  summary: string;
  listings: Array<{
    title: string;
    propertyType: string;
    tradeType: string;
    priceText: string;
    areaText: string;
    locationText: string;
    stationText: string;
    highlights: string[];
    naverUrl: string;
  }>;
  sources: Array<{ title: string; uri: string }>;
}

interface PropertySearchResponse {
  querySummary: string;
  naverSearchUrl: string;
  naverMobileSearchUrl: string;
  stationResolved: { name: string; line: string; lat: number; lng: number } | null;
  results: PropertySearchResultItem[];
  naverGrounded: NaverGroundedResult | null;
  elapsedMs: number;
}

const PROPERTY_TYPES = [
  "전체",
  "아파트",
  "오피스텔",
  "빌라·연립",
  "원룸·투룸",
  "단독·다가구",
  "상가·업무",
] as const;

const TRADE_TYPES = ["전체", "매매", "전세", "월세"] as const;

const AREA_BANDS = [
  { id: "전체", label: "전체 면적" },
  { id: "10", label: "10평대 (~49㎡)" },
  { id: "20", label: "20평대 (50~69㎡)" },
  { id: "30", label: "30평대 (70~89㎡)" },
  { id: "40", label: "40평대 (90~114㎡)" },
  { id: "50", label: "50평+ (115㎡+)" },
] as const;

const ROOM_OPTIONS = [
  { id: "전체", label: "전체" },
  { id: "1", label: "1개" },
  { id: "2", label: "2개" },
  { id: "3", label: "3개" },
  { id: "4+", label: "4개+" },
] as const;

const CONDITION_OPTIONS = [
  "급매",
  "올수리",
  "신축",
  "대단지",
  "주차여유",
  "남향·로열층",
  "한강·조망권",
  "즉시입주",
] as const;

const QUICK_PRESETS = [
  {
    label: "반포동 · 래미안 원베일리",
    region: "서울 서초구 반포동",
    complexName: "래미안 원베일리",
    station: "신반포역",
    propertyType: "아파트",
    tradeType: "매매",
  },
  {
    label: "강남역 역세권 · 도보 10분",
    region: "서울 강남구 역삼동",
    complexName: "",
    station: "강남역",
    propertyType: "전체",
    tradeType: "전체",
  },
  {
    label: "잠실새내역 · 30평대 아파트",
    region: "서울 송파구 잠실동",
    complexName: "잠실엘스",
    station: "잠실새내역",
    propertyType: "아파트",
    tradeType: "매매",
  },
  {
    label: "마포구 아현동 · 대단지",
    region: "서울 마포구 아현동",
    complexName: "마포래미안푸르지오",
    station: "아현역",
    propertyType: "아파트",
    tradeType: "전세",
  },
];

type DetailTab = "overview" | "roomTypes" | "listings";

function ResilientPhoto({
  url,
  alt,
  className,
}: {
  url: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-slate-100 text-slate-400 gap-1.5 ${
          className || ""
        }`}
      >
        <Building2 className="w-6 h-6 text-slate-400" />
        <span className="text-[11px] font-medium text-slate-500 px-3 text-center truncate max-w-full">
          {alt || "매물 이미지"}
        </span>
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export function PropertySearchView({ onSendToShorts }: PropertySearchViewProps) {
  const [region, setRegion] = useState("서울 서초구 반포동");
  const [complexName, setComplexName] = useState("");
  const [station, setStation] = useState("반포역");
  const [stationWalkMinutes, setStationWalkMinutes] = useState<string>("10");
  const [propertyType, setPropertyType] = useState<string>("아파트");
  const [tradeType, setTradeType] = useState<string>("전체");
  const [minPriceEok, setMinPriceEok] = useState<string>("");
  const [maxPriceEok, setMaxPriceEok] = useState<string>("");
  const [areaBand, setAreaBand] = useState<string>("전체");
  const [rooms, setRooms] = useState<string>("전체");
  const [conditions, setConditions] = useState<string[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchData, setSearchData] = useState<PropertySearchResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);
  const [detailTab, setDetailTab] = useState<DetailTab>("overview");

  const toggleCondition = (cond: string) => {
    setConditions((prev) =>
      prev.includes(cond) ? prev.filter((item) => item !== cond) : [...prev, cond]
    );
  };

  const runSearch = async (overrides?: Partial<{
    region: string;
    complexName: string;
    station: string;
    stationWalkMinutes: string;
    propertyType: string;
    tradeType: string;
    areaBand: string;
  }>) => {
    const nextRegion = overrides?.region ?? region;
    const nextComplex = overrides?.complexName ?? complexName;
    const nextStation = overrides?.station ?? station;
    const nextWalk = overrides?.stationWalkMinutes ?? stationWalkMinutes;
    const nextPropType = overrides?.propertyType ?? propertyType;
    const nextTradeType = overrides?.tradeType ?? tradeType;
    const nextArea = overrides?.areaBand ?? areaBand;

    if (!nextRegion.trim() && !nextComplex.trim() && !nextStation.trim()) {
      setError("지역, 단지명 또는 역세권(지하철역) 중 최소 1개 이상 입력해 주세요.");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const resp = await fetch("/api/property/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          region: nextRegion.trim(),
          complexName: nextComplex.trim(),
          station: nextStation.trim(),
          stationWalkMinutes: nextWalk ? Number(nextWalk) : null,
          propertyType: nextPropType,
          tradeType: nextTradeType,
          minPriceEok: minPriceEok.trim() ? Number(minPriceEok) : null,
          maxPriceEok: maxPriceEok.trim() ? Number(maxPriceEok) : null,
          areaBand: nextArea,
          rooms,
          conditions,
        }),
      });
      const parsed = await parseJsonResponse<PropertySearchResponse & { error?: string }>(resp);
      if (!parsed.ok || !parsed.data) {
        setError(parsed.errorMessage || parsed.data?.error || "매물 검색에 실패했습니다.");
        return;
      }
      setSearchData(parsed.data);
      const firstId = parsed.data.results[0]?.id ?? null;
      setSelectedId(firstId);
      setActivePhotoIdx(0);
      setDetailTab("overview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "매물 검색 요청 중 오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleResetFilters = () => {
    setRegion("");
    setComplexName("");
    setStation("");
    setStationWalkMinutes("");
    setPropertyType("전체");
    setTradeType("전체");
    setMinPriceEok("");
    setMaxPriceEok("");
    setAreaBand("전체");
    setRooms("전체");
    setConditions([]);
    setError(null);
  };

  const applyPreset = (preset: (typeof QUICK_PRESETS)[number]) => {
    setRegion(preset.region);
    setComplexName(preset.complexName);
    setStation(preset.station);
    setStationWalkMinutes("10");
    setPropertyType(preset.propertyType);
    setTradeType(preset.tradeType);
    setAreaBand("전체");
    setRooms("전체");
    setConditions([]);
    void runSearch({
      region: preset.region,
      complexName: preset.complexName,
      station: preset.station,
      stationWalkMinutes: "10",
      propertyType: preset.propertyType,
      tradeType: preset.tradeType,
      areaBand: "전체",
    });
  };

  const selectedProperty =
    searchData?.results.find((r) => r.id === selectedId) ?? searchData?.results[0] ?? null;
  const activePhotos = selectedProperty?.photos ?? [];
  const currentPhoto = activePhotos[activePhotoIdx] ?? activePhotos[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="border-b border-slate-200 pb-5 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-500">
            네이버 부동산 기반 통합 검색 · 실시간 단지·사진·평면도·호가·역세권 거리 조회
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            네이버 부동산 매물 검색
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
            지역, 매물유형, 거래유형, 가격, 면적, 방 개수, 매물조건, 단지정보, 역세권 도보 거리로 매물을 찾고
            단지 사진·VR 내부·평면도와 세부 스펙을 확인한 뒤 바로 쇼츠 제작으로 넘길 수 있습니다.
          </p>
        </div>

        {searchData && (
          <a
            href={searchData.naverSearchUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap shrink-0 self-start lg:self-auto"
          >
            <span>네이버 부동산에서 바로 보기</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>

      {/* Multi-Criteria Search Filter Panel */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        {/* Quick Presets */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-500 mr-1">추천 검색</span>
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => applyPreset(preset)}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Row 1: Region, Complex, Station & Walk Distance */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              지역 (시/구/동)
            </label>
            <div className="relative">
              <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="예: 서울 서초구 반포동"
                className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              단지명 / 건물명
            </label>
            <div className="relative">
              <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={complexName}
                onChange={(e) => setComplexName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="예: 래미안 원베일리, 잠실엘스"
                className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              역세권 (지하철역)
            </label>
            <div className="relative">
              <TrainFront className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={station}
                onChange={(e) => setStation(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="예: 강남역, 반포역, 판교역"
                className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              역세권 도보 거리
            </label>
            <select
              value={stationWalkMinutes}
              onChange={(e) => setStationWalkMinutes(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="">거리 제한 없음</option>
              <option value="5">초역세권 (도보 5분 이내)</option>
              <option value="10">역세권 (도보 10분 이내)</option>
              <option value="15">도보 15분 이내</option>
            </select>
          </div>
        </div>

        {/* Row 2: Property Type & Trade Type */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">매물유형</span>
            <div className="flex flex-wrap gap-1.5">
              {PROPERTY_TYPES.map((type) => {
                const active = propertyType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setPropertyType(type)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? "bg-blue-700 text-white border-blue-700"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {type}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-5 space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">거래유형</span>
            <div className="grid grid-cols-4 gap-1.5 p-1 bg-slate-100 rounded-md">
              {TRADE_TYPES.map((t) => {
                const active = tradeType === t;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTradeType(t)}
                    className={`py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Row 3: Price, Area, Rooms */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">가격 범위 (억 원)</span>
              <span className="text-[11px] text-slate-400">전세/매매 보증금 기준</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                step={0.5}
                value={minPriceEok}
                onChange={(e) => setMinPriceEok(e.target.value)}
                placeholder="최소 (억)"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <span className="text-xs text-slate-400 shrink-0">~</span>
              <input
                type="number"
                min={0}
                step={0.5}
                value={maxPriceEok}
                onChange={(e) => setMaxPriceEok(e.target.value)}
                placeholder="최대 (억)"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">면적 (전용면적 기준)</span>
            <select
              value={areaBand}
              onChange={(e) => setAreaBand(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {AREA_BANDS.map((band) => (
                <option key={band.id} value={band.id}>
                  {band.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">방 개수</span>
            <div className="grid grid-cols-5 gap-1 p-1 bg-slate-100 rounded-md">
              {ROOM_OPTIONS.map((opt) => {
                const active = rooms === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRooms(opt.id)}
                    className={`py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Row 4: Property Conditions + Search Actions */}
        <div className="pt-2 border-t border-slate-100 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-slate-700">
              매물조건 (다중 선택)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {CONDITION_OPTIONS.map((cond) => {
                const selected = conditions.includes(cond);
                return (
                  <button
                    key={cond}
                    type="button"
                    onClick={() => toggleCondition(cond)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      selected
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {cond}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              조건 초기화
            </button>
            <button
              type="button"
              onClick={() => void runSearch()}
              disabled={loading}
              className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  네이버 부동산 · 실시간 단지 검색 중...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  매물 검색 실행
                </>
              )}
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
            {error}
          </div>
        )}
      </section>

      {/* Loading Skeleton */}
      {loading && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="bg-white border border-slate-200 rounded-lg p-4 flex gap-3.5 animate-pulse"
              >
                <div className="w-28 h-24 bg-slate-200 rounded-md shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-slate-200 rounded w-2/3" />
                  <div className="h-3 bg-slate-100 rounded w-full" />
                  <div className="h-3 bg-slate-100 rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 h-96 animate-pulse" />
        </div>
      )}

      {/* Search Results */}
      {!loading && searchData && (
        <div className="space-y-6">
          {/* Summary Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 px-1">
            <div>
              검색 조건: <span className="font-semibold text-slate-900">{searchData.querySummary || "전체"}</span>
              {searchData.stationResolved && (
                <>
                  {" "}·{" "}
                  <span className="text-blue-700 font-medium">
                    기준역 {searchData.stationResolved.name} ({searchData.stationResolved.line})
                  </span>
                </>
              )}
            </div>
            <div className="font-mono tabular-nums text-slate-500">
              실시간 단지 {searchData.results.length}곳 · {(searchData.elapsedMs / 1000).toFixed(1)}초 소요
            </div>
          </div>

          {searchData.results.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-3">
              <Home className="w-7 h-7 text-slate-400 mx-auto" />
              <div className="text-sm font-bold text-slate-900">
                실시간 아파트 단지 DB에서 정확히 일치하는 단지를 찾지 못했습니다
              </div>
              <p className="text-xs text-slate-600 max-w-lg mx-auto leading-relaxed">
                오피스텔·빌라·원룸·상가 등 비아파트 유형이거나 필터 조건이 좁을 수 있습니다.
                아래 네이버 부동산 검색 결과 및 직접 링크를 확인하거나 가격·면적·도보 거리 조건을 넓혀 보세요.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <a
                  href={searchData.naverSearchUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                >
                  <span>네이버 부동산에서 이 조건으로 검색하기</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  필터 완화/초기화
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Complex Cards */}
              <div className="lg:col-span-5 space-y-3">
                {searchData.results.map((item) => {
                  const isSelected = selectedProperty?.id === item.id;
                  const coverUrl = item.photos[0]?.url || "";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        setActivePhotoIdx(0);
                      }}
                      className={`w-full text-left bg-white rounded-lg p-4 border transition-colors flex gap-3.5 cursor-pointer ${
                        isSelected
                          ? "border-blue-600 ring-1 ring-blue-600 bg-blue-50/20"
                          : "border-slate-200 hover:border-slate-300"
                      }`}
                    >
                      <div className="w-28 h-24 rounded-md overflow-hidden bg-slate-100 shrink-0 relative border border-slate-200">
                        <ResilientPhoto
                          url={coverUrl}
                          alt={item.complexName}
                          className="w-full h-full object-cover"
                        />
                        {item.photos.length > 0 && (
                          <div className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-900/75 text-[10px] font-mono text-white tabular-nums flex items-center gap-1">
                            <ImageIcon className="w-2.5 h-2.5" />
                            {item.photos.length}
                          </div>
                        )}
                      </div>

                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-bold text-slate-900 truncate">
                            {item.complexName}
                          </h3>
                          <span className="text-[11px] font-semibold text-blue-700 whitespace-nowrap shrink-0 tabular-nums">
                            매물 {item.priceSummary.listingCount}건
                          </span>
                        </div>

                        <div className="text-xs text-slate-500 truncate">{item.address}</div>

                        <div className="text-xs font-semibold text-slate-900 tabular-nums">
                          {item.priceSummary.tradeRange}
                        </div>

                        <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                          <span>{item.buildYear > 0 ? `${item.buildYear}년` : "준공미상"}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {item.totalHouseholds > 0
                              ? `${item.totalHouseholds.toLocaleString()}세대`
                              : "-"}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>주차 {item.parkingRatio}</span>
                          {item.stationDistance && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-blue-700 font-medium">
                                {item.stationDistance.stationName} 도보{" "}
                                {item.stationDistance.walkMinutes}분
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Column: Selected Property Photo Gallery & Full Detail Inspector */}
              {selectedProperty && (
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  {/* Photo Gallery Section */}
                  <div className="border-b border-slate-200 bg-slate-950">
                    <div className="relative aspect-[16/9] max-h-[340px] w-full overflow-hidden bg-slate-900">
                      <ResilientPhoto
                        url={currentPhoto?.url || ""}
                        alt={currentPhoto?.label || selectedProperty.complexName}
                        className="w-full h-full object-contain bg-slate-950"
                      />

                      {currentPhoto && (
                        <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-slate-950/80 text-xs font-medium text-white">
                          {currentPhoto.type} · {currentPhoto.label}
                        </div>
                      )}

                      {activePhotos.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setActivePhotoIdx((prev) =>
                                prev === 0 ? activePhotos.length - 1 : prev - 1
                              )
                            }
                            aria-label="이전 사진"
                            className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/70 text-white hover:bg-slate-950 cursor-pointer"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setActivePhotoIdx((prev) => (prev + 1) % activePhotos.length)
                            }
                            aria-label="다음 사진"
                            className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/70 text-white hover:bg-slate-950 cursor-pointer"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                          <div className="absolute bottom-3 right-3 px-2 py-0.5 rounded bg-slate-950/75 text-[11px] font-mono text-white tabular-nums">
                            {activePhotoIdx + 1} / {activePhotos.length}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Thumbnails Strip */}
                    {activePhotos.length > 1 && (
                      <div className="p-2.5 bg-slate-900 flex items-center gap-2 overflow-x-auto">
                        {activePhotos.map((photo, idx) => (
                          <button
                            key={photo.url}
                            type="button"
                            onClick={() => setActivePhotoIdx(idx)}
                            className={`relative w-20 h-14 rounded overflow-hidden shrink-0 border-2 transition-colors cursor-pointer ${
                              idx === activePhotoIdx
                                ? "border-blue-400"
                                : "border-transparent opacity-70 hover:opacity-100"
                            }`}
                          >
                            <ResilientPhoto
                              url={photo.url}
                              alt={photo.label}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute inset-x-0 bottom-0 bg-slate-950/75 text-[9px] text-white px-1 py-0.5 truncate">
                              {photo.type}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Property Header & Actions */}
                  <div className="p-5 border-b border-slate-200 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="text-xs text-slate-500">
                        {selectedProperty.propertyType} · {selectedProperty.address}
                        {selectedProperty.roadAddress
                          ? ` (${selectedProperty.roadAddress})`
                          : ""}
                      </div>
                      <h2 className="text-lg font-bold text-slate-900">
                        {selectedProperty.complexName}
                      </h2>
                      <div className="text-xs text-slate-600 tabular-nums">
                        매매 시세{" "}
                        <span className="font-semibold text-slate-900">
                          {selectedProperty.priceSummary.tradeRange}
                        </span>
                        {selectedProperty.priceSummary.rentSample !== "-" && (
                          <>
                            {" "}· 전세 예시{" "}
                            <span className="font-semibold text-slate-900">
                              {selectedProperty.priceSummary.rentSample}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <a
                        href={selectedProperty.naverUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap"
                      >
                        <span>네이버 부동산</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          onSendToShorts({
                            address: `${selectedProperty.address} ${selectedProperty.complexName}`,
                            askingPrice: selectedProperty.priceSummary.tradeRange,
                            highlightNote: `${selectedProperty.complexName}, ${selectedProperty.totalHouseholds.toLocaleString()}세대, 세대당 주차 ${selectedProperty.parkingRatio}${
                              selectedProperty.stationDistance
                                ? `, ${selectedProperty.stationDistance.stationName} 도보 ${selectedProperty.stationDistance.walkMinutes}분`
                                : ""
                            }`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap cursor-pointer"
                      >
                        <Film className="w-3.5 h-3.5" />
                        <span>이 매물로 쇼츠 제작</span>
                      </button>
                    </div>
                  </div>

                  {/* Detail Tabs */}
                  <div className="px-5 pt-3 border-b border-slate-200 flex items-center gap-1 bg-slate-50/70">
                    {(
                      [
                        { id: "overview", label: "단지 세부정보" },
                        {
                          id: "roomTypes",
                          label: `평형 · 방개수 (${selectedProperty.roomTypes.length})`,
                        },
                        {
                          id: "listings",
                          label: `실시간 등록 매물 (${selectedProperty.listings.length})`,
                        },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDetailTab(tab.id)}
                        className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          detailTab === tab.id
                            ? "border-blue-700 text-blue-800 bg-white rounded-t-md"
                            : "border-transparent text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {/* Tab Contents */}
                  <div className="p-5">
                    {detailTab === "overview" && (
                      <div className="space-y-5">
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3.5 text-xs">
                          <div>
                            <div className="text-slate-500">준공연도</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.buildYear > 0
                                ? `${selectedProperty.buildYear}년`
                                : "-"}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">세대수 · 동수</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.totalHouseholds.toLocaleString()}세대
                              {selectedProperty.totalDong > 0
                                ? ` · ${selectedProperty.totalDong}개동`
                                : ""}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">층수 범위</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.floorRange}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">주차 (세대당 / 총대수)</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.parkingRatio}
                              {selectedProperty.parkingCount > 0
                                ? ` (${selectedProperty.parkingCount.toLocaleString()}대)`
                                : ""}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">난방방식 · 연료</div>
                            <div className="font-semibold text-slate-900 mt-0.5">
                              {selectedProperty.heatingType}
                              {selectedProperty.heatingFuel !== "-"
                                ? ` (${selectedProperty.heatingFuel})`
                                : ""}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">시공사 · 건설사</div>
                            <div className="font-semibold text-slate-900 mt-0.5 truncate">
                              {selectedProperty.constructorName}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">용적률 · 건폐율</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.floorAreaRatio ?? "-"}% ·{" "}
                              {selectedProperty.buildingCoverageRatio ?? "-"}%
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">역세권 거리</div>
                            <div className="font-semibold text-blue-700 mt-0.5 tabular-nums">
                              {selectedProperty.stationDistance
                                ? `${selectedProperty.stationDistance.stationName} 도보 ${selectedProperty.stationDistance.walkMinutes}분 (${selectedProperty.stationDistance.meters}m)`
                                : "기준역 미지정"}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500">입주민 평점</div>
                            <div className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                              {selectedProperty.reviewScore !== null
                                ? `${selectedProperty.reviewScore} / 5.0`
                                : "-"}
                            </div>
                          </div>
                        </div>

                        {selectedProperty.reviewSummary && (
                          <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 space-y-1">
                            <div className="text-xs font-semibold text-slate-800">
                              실거주 입주민 리뷰 요약
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line">
                              {selectedProperty.reviewSummary}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {detailTab === "roomTypes" && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            <tr>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">평형</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">전용/공급</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">방/욕실</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">매매 시세</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">전세 시세</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">관리비</th>
                              <th className="py-2.5 px-3 font-semibold whitespace-nowrap">평면도</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
                            {selectedProperty.roomTypes.map((rt) => (
                              <tr key={rt.id} className="hover:bg-slate-50">
                                <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">
                                  {rt.title}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {rt.exclusiveAreaM2}㎡ ({rt.supplyAreaPyeong}평형)
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {rt.rooms !== null ? `방 ${rt.rooms}` : "-"}
                                  {rt.bathrooms !== null ? ` / 욕실 ${rt.bathrooms}` : ""}
                                </td>
                                <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                                  {rt.salePriceText}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {rt.rentPriceText}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {rt.manageCostText}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {rt.floorPlanUrl ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const idx = activePhotos.findIndex(
                                          (p) => p.url === rt.floorPlanUrl
                                        );
                                        if (idx >= 0) setActivePhotoIdx(idx);
                                      }}
                                      className="text-blue-700 hover:underline font-medium cursor-pointer"
                                    >
                                      사진 보기
                                    </button>
                                  ) : (
                                    "-"
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {detailTab === "listings" && (
                      <div className="space-y-2.5">
                        {selectedProperty.listings.length === 0 ? (
                          <div className="py-8 text-center text-xs text-slate-500">
                            선택한 거래유형·가격·면적 조건에 일치하는 개별 등록 매물이 없습니다.
                            네이버 부동산 링크에서 전체 호가를 확인해 보세요.
                          </div>
                        ) : (
                          selectedProperty.listings.map((item) => (
                            <div
                              key={item.id}
                              className="border border-slate-200 rounded-md p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="flex items-start gap-3 min-w-0">
                                {item.thumbnailUrl && (
                                  <div className="w-16 h-14 rounded overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                                    <ResilientPhoto
                                      url={item.thumbnailUrl}
                                      alt={item.title}
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                )}
                                <div className="min-w-0 space-y-1">
                                  <div className="text-xs font-bold text-slate-900 tabular-nums">
                                    <span className="text-blue-700">{item.tranType}</span>{" "}
                                    {item.priceText}
                                    {item.dong ? ` · ${item.dong}` : ""}
                                    {item.floor ? ` (${item.floor}층)` : ""}
                                  </div>
                                  <div className="text-xs text-slate-700 truncate">
                                    {item.title}
                                  </div>
                                  <div className="text-[11px] text-slate-500 tabular-nums">
                                    {item.roomTypeTitle} · 전용 {item.exclusiveAreaM2}㎡
                                    {item.rooms !== null ? ` · 방 ${item.rooms}개` : ""}
                                    {item.bathrooms !== null ? ` · 욕실 ${item.bathrooms}개` : ""}
                                    {item.matchedConditions.length > 0
                                      ? ` · ${item.matchedConditions.join(", ")}`
                                      : ""}
                                  </div>
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  onSendToShorts({
                                    address: `${selectedProperty.address} ${selectedProperty.complexName} ${item.supplyAreaPyeong}평`,
                                    dongHo: item.dong || undefined,
                                    askingPrice: item.priceText,
                                    highlightNote: `${item.title} · ${item.tranType} ${item.priceText}, 전용 ${item.exclusiveAreaM2}㎡${
                                      item.floor ? `, ${item.floor}층` : ""
                                    }`,
                                  })
                                }
                                className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                쇼츠 제작
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Naver Real Estate Grounded Search Section */}
          {searchData.naverGrounded && (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    네이버 부동산 실시간 검색 리포트 (Google Search 그라운딩)
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    {searchData.naverGrounded.summary}
                  </p>
                </div>
                <a
                  href={searchData.naverMobileSearchUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
                >
                  <span>네이버 부동산 검색 결과 열기</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              {searchData.naverGrounded.listings.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {searchData.naverGrounded.listings.map((item, idx) => (
                    <div
                      key={idx}
                      className="border border-slate-200 rounded-lg p-4 space-y-2.5 flex flex-col justify-between"
                    >
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-slate-500">
                          {item.propertyType} · {item.tradeType}
                          {item.stationText ? ` · ${item.stationText}` : ""}
                        </div>
                        <div className="text-sm font-bold text-slate-900">{item.title}</div>
                        {item.priceText && (
                          <div className="text-xs font-semibold text-blue-700 tabular-nums">
                            {item.priceText}
                          </div>
                        )}
                        <div className="text-xs text-slate-600">
                          {[item.locationText, item.areaText].filter(Boolean).join(" · ")}
                        </div>
                        {item.highlights.length > 0 && (
                          <div className="text-[11px] text-slate-500">
                            {item.highlights.join(" · ")}
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <a
                          href={item.naverUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                        >
                          <span>네이버 보기</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            onSendToShorts({
                              address: [item.locationText, item.title].filter(Boolean).join(" "),
                              askingPrice: item.priceText || undefined,
                              highlightNote: [item.areaText, item.stationText, ...item.highlights]
                                .filter(Boolean)
                                .join(" · "),
                            })
                          }
                          className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
                        >
                          쇼츠로 연결
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {searchData.naverGrounded.sources.length > 0 && (
                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700">참고 출처:</span>
                  {searchData.naverGrounded.sources.map((src, idx) => (
                    <a
                      key={idx}
                      href={src.uri}
                      target="_blank"
                      rel="noreferrer"
                      className="text-blue-700 hover:underline truncate max-w-[260px]"
                    >
                      {src.title}
                    </a>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
