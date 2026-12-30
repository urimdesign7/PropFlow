import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  Link2,
  Loader2,
  LogOut,
  MapPin,
  Mic,
  Music,
  Pause,
  Play,
  Send,
  Upload,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from "lucide-react";
import {
  DEFAULT_PROPERTY_PHOTOS,
  getPhotosForProperty,
} from "../data/architectureData";
import {
  LoungeBgmEngine,
  isSpeechSupported,
  playWavAudioNarration,
  speakKoreanNarration,
  stopKoreanNarration,
  stopWavAudioNarration,
} from "../utils/shortsAudio";
import { renderShortsVideoInMemory } from "../utils/shortsVideoRenderer";
import { parseJsonResponse } from "../utils/safeFetchJson";

interface RoomTypeOption {
  id: number;
  title: string;
  exclusiveAreaM2: number;
  exclusiveAreaPyeong: number;
  supplyAreaM2: number;
  supplyAreaPyeong: number;
  salePriceManwon: number | null;
  salePriceText: string;
  rentPriceManwon: number | null;
  rentPriceText: string;
  rooms: number | null;
  bathrooms: number | null;
  households: number | null;
}

interface PropertySpec {
  normalizedAddress: string;
  lawdCd: string;
  sigunguCd: string;
  bjdongCd: string;
  bun: string;
  ji: string;
  complexName: string;
  dongHo?: string;
  buildYear: number;
  totalHouseholds: number;
  parkingCount: number;
  parkingRatio: string;
  exclusiveAreaM2: number;
  exclusiveAreaPyeong?: number;
  supplyAreaPyeong: number;
  recentTradePrice: string;
  recentTradeDate: string;
  askingPriceRange?: string;
  floorInfo: string;
  heatingType: string;
  suggestedAskingPrice?: string;
  suggestedHighlightNote?: string;
  dataSourceNote?: string;
  roomTypes?: RoomTypeOption[];
  selectedRoomTypeId?: number;
  groundingSources?: Array<{ title: string; uri: string }>;
}

interface AddressErrorState {
  status: string;
  errorCode: string;
  message: string;
  retryPromptTelegram: string;
  suggestions: string[];
}

interface ShortsCut {
  cutIndex: number;
  durationSec: number;
  overlayLabel: string;
  subtitle: string;
  narration: string;
  motionEffect: string;
}

interface GeneratedShortsResult {
  videoTitle: string;
  hookLine: string;
  bgmMood: string;
  cuts: ShortsCut[];
  instagramReelsCaption: string;
  instagramHashtags: string[];
  youtubeShortsTitle: string;
  youtubeShortsDescription: string;
  youtubeTags: string[];
  ffmpegCommand: string;
  creatomatePayload: Record<string, unknown>;
}

interface PhotoItem {
  id: string;
  label: string;
  url: string;
}

interface Pipeline2SimulatorProps {
  onRecordAudit: (entry: {
    pipeline: string;
    title: string;
    decision: string;
    timestamp: string;
  }) => void;
  initialPropertyFromSearch?: {
    address: string;
    dongHo?: string;
    askingPrice?: string;
    highlightNote?: string;
    token: number;
  } | null;
}

type DetailTab = "cuts" | "sns" | "render";
type HitlDecision = "pending" | "approved" | "draft_only" | "rejected";
type OAuthProvider = "youtube" | "instagram";

interface ProviderStatus {
  configured: boolean;
  connected: boolean;
  accountName: string | null;
  callbackUrl: string;
}

interface AuthStatusResponse {
  appUrl: string;
  youtube: ProviderStatus;
  instagram: ProviderStatus;
}

interface PublishOutcome {
  platform: "YouTube Shorts" | "Instagram Reels";
  ok: boolean;
  detail: string;
  url?: string;
}

interface LinkedSocialAccount {
  rawUrl: string;
  normalizedUrl: string;
  displayLabel: string;
  uploadUrl: string;
}

function parseYoutubeLink(raw: string): LinkedSocialAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("@") && trimmed.length >= 2 && !/\s/.test(trimmed)) {
    return {
      rawUrl: trimmed,
      normalizedUrl: `https://www.youtube.com/${trimmed}`,
      displayLabel: trimmed,
      uploadUrl: "https://www.youtube.com/upload",
    };
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) return null;
    const segments = u.pathname.split("/").filter(Boolean);
    const handleSeg = segments.find((s) => s.startsWith("@"));
    const label = handleSeg
      ? handleSeg
      : segments[0] === "channel" && segments[1]
      ? `채널 ${segments[1].slice(0, 10)}...`
      : segments[0] === "c" && segments[1]
      ? segments[1]
      : segments[0] && segments[0] !== "watch"
      ? segments[0]
      : "YouTube 채널";
    return {
      rawUrl: trimmed,
      normalizedUrl: u.toString(),
      displayLabel: label,
      uploadUrl: "https://www.youtube.com/upload",
    };
  } catch {
    return null;
  }
}

function parseInstagramLink(raw: string): LinkedSocialAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^@?[a-zA-Z0-9._]{1,30}$/.test(trimmed)) {
    const cleanUser = trimmed.replace(/^@/, "");
    return {
      rawUrl: trimmed,
      normalizedUrl: `https://www.instagram.com/${cleanUser}/`,
      displayLabel: `@${cleanUser}`,
      uploadUrl: "https://www.instagram.com/",
    };
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (!/(^|\.)(instagram\.com|instagr\.am)$/i.test(u.hostname)) return null;
    const firstSeg = u.pathname.split("/").filter(Boolean)[0];
    if (!firstSeg || ["p", "reel", "reels", "stories", "explore"].includes(firstSeg)) {
      return {
        rawUrl: trimmed,
        normalizedUrl: "https://www.instagram.com/",
        displayLabel: "Instagram 계정",
        uploadUrl: "https://www.instagram.com/",
      };
    }
    const cleanUser = firstSeg.replace(/^@/, "");
    return {
      rawUrl: trimmed,
      normalizedUrl: `https://www.instagram.com/${cleanUser}/`,
      displayLabel: `@${cleanUser}`,
      uploadUrl: "https://www.instagram.com/",
    };
  } catch {
    return null;
  }
}

export function Pipeline2Simulator({
  onRecordAudit,
  initialPropertyFromSearch = null,
}: Pipeline2SimulatorProps) {
  const [addressInput, setAddressInput] = useState(
    "서울특별시 서초구 반포동 18-1 래미안 원베일리"
  );
  const [dongHoInput, setDongHoInput] = useState("");
  const [askingPrice, setAskingPrice] = useState("41억 8,000만원");
  const [highlightNote, setHighlightNote] = useState(
    "한강 파노라마 뷰 로열층, 즉시 입주 협의 가능, 세대당 주차 1.79대"
  );
  const [photos, setPhotos] = useState<PhotoItem[]>(DEFAULT_PROPERTY_PHOTOS);

  const [validating, setValidating] = useState(false);
  const [validatedProp, setValidatedProp] = useState<PropertySpec | null>(null);
  const [propDataSource, setPropDataSource] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<AddressErrorState | null>(null);

  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<{ message: string; hint?: string } | null>(null);
  const [shortsResult, setShortsResult] = useState<GeneratedShortsResult | null>(null);

  // Shorts 9:16 Preview Player & Audio State
  const [activeCutIdx, setActiveCutIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [narrationEnabled, setNarrationEnabled] = useState(true);
  const [bgmEnabled, setBgmEnabled] = useState(true);
  const [anchorVoice, setAnchorVoice] = useState<"female_anchor" | "male_anchor">(
    "female_anchor"
  );
  const [narrationAudios, setNarrationAudios] = useState<Array<string | null>>([]);
  const [ttsLoading, setTtsLoading] = useState(false);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const ttsReqIdRef = useRef(0);
  const [detailTab, setDetailTab] = useState<DetailTab>("cuts");
  const [hitlDecision, setHitlDecision] = useState<HitlDecision>("pending");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const bgmEngineRef = useRef<LoungeBgmEngine | null>(null);

  // OAuth & Direct Upload State (Zero-Download)
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [connectingProvider, setConnectingProvider] = useState<OAuthProvider | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [targetYoutube, setTargetYoutube] = useState(true);
  const [targetInstagram, setTargetInstagram] = useState(true);
  const [ytLinkInput, setYtLinkInput] = useState(() => {
    try {
      return localStorage.getItem("propflow_yt_link") || "";
    } catch {
      return "";
    }
  });
  const [igLinkInput, setIgLinkInput] = useState(() => {
    try {
      return localStorage.getItem("propflow_ig_link") || "";
    } catch {
      return "";
    }
  });
  const [linkedYoutube, setLinkedYoutube] = useState<LinkedSocialAccount | null>(() => {
    try {
      return parseYoutubeLink(localStorage.getItem("propflow_yt_link") || "");
    } catch {
      return null;
    }
  });
  const [linkedInstagram, setLinkedInstagram] = useState<LinkedSocialAccount | null>(() => {
    try {
      return parseInstagramLink(localStorage.getItem("propflow_ig_link") || "");
    } catch {
      return null;
    }
  });
  const [renderedVideoDownload, setRenderedVideoDownload] = useState<{
    url: string;
    filename: string;
  } | null>(null);
  const [publishingPhase, setPublishingPhase] = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<number>(0);
  const [publishOutcomes, setPublishOutcomes] = useState<PublishOutcome[]>([]);
  const [publishError, setPublishError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPopupPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const resp = await fetch("/api/auth/status", { credentials: "include" });
      const parsed = await parseJsonResponse<AuthStatusResponse>(resp);
      if (!parsed.ok || !parsed.data) return;
      setAuthStatus(parsed.data);
    } catch {
      // Ignore transient status fetch failure
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  useEffect(() => {
    const handleOAuthMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === "OAUTH_AUTH_SUCCESS") {
        stopPopupPolling();
        popupRef.current = null;
        setConnectingProvider(null);
        setAuthError(null);
        void refreshAuthStatus();
      } else if (event.data?.type === "OAUTH_AUTH_ERROR") {
        stopPopupPolling();
        popupRef.current = null;
        setConnectingProvider(null);
        setAuthError(
          typeof event.data.error === "string"
            ? event.data.error
            : "OAuth 계정 연결에 실패했습니다."
        );
      }
    };

    window.addEventListener("message", handleOAuthMessage);
    return () => {
      window.removeEventListener("message", handleOAuthMessage);
      stopPopupPolling();
    };
  }, [refreshAuthStatus, stopPopupPolling]);

  const getBgmEngine = () => {
    if (!bgmEngineRef.current) {
      bgmEngineRef.current = new LoungeBgmEngine();
    }
    return bgmEngineRef.current;
  };

  // Warm up browser voices & dispose audio resources on unmount
  useEffect(() => {
    if (isSpeechSupported()) {
      window.speechSynthesis.getVoices();
    }
    return () => {
      stopWavAudioNarration();
      stopKoreanNarration();
      bgmEngineRef.current?.dispose();
      bgmEngineRef.current = null;
    };
  }, []);

  // Control Lounge BGM playback based on player & sound toggles
  useEffect(() => {
    const bgm = bgmEngineRef.current;
    if (isPlaying && shortsResult && soundEnabled && bgmEnabled) {
      getBgmEngine().start();
    } else {
      bgm?.stop();
    }
  }, [isPlaying, shortsResult, soundEnabled, bgmEnabled]);

  // Synchronize cut progression with Gemini news-anchor TTS WAV (or fallback speech)
  useEffect(() => {
    if (!isPlaying || !shortsResult || shortsResult.cuts.length === 0) {
      stopWavAudioNarration();
      stopKoreanNarration();
      bgmEngineRef.current?.setDucked(false);
      return;
    }

    const currentCut = shortsResult.cuts[activeCutIdx];
    const currentDuration = (currentCut?.durationSec ?? 4) * 1000;
    const totalCuts = shortsResult.cuts.length;
    const clipUrl = narrationAudios[activeCutIdx] ?? null;
    let nextTimer: number | null = null;
    let cancelSpeech: (() => void) | null = null;

    const shouldSpeak =
      soundEnabled &&
      narrationEnabled &&
      Boolean(currentCut?.narration);

    if (shouldSpeak && currentCut) {
      if (clipUrl) {
        bgmEngineRef.current?.setDucked(true);
        const startedAt = Date.now();
        const minCutMs = Math.min(currentDuration, 3200);

        const advanceNext = () => {
          bgmEngineRef.current?.setDucked(false);
          const elapsed = Date.now() - startedAt;
          const remaining = Math.max(350, minCutMs - elapsed);
          nextTimer = window.setTimeout(() => {
            setActiveCutIdx((prev) => (prev + 1) % totalCuts);
          }, remaining);
        };

        cancelSpeech = playWavAudioNarration(clipUrl, {
          onEnd: advanceNext,
          onError: () => {
            if (isSpeechSupported()) {
              cancelSpeech = speakKoreanNarration(currentCut.narration, {
                onEnd: advanceNext,
              });
            } else {
              advanceNext();
            }
          },
        });
      } else if (ttsLoading) {
        // Wait while news-anchor WAV clips finish synthesizing before advancing/fallback
        bgmEngineRef.current?.setDucked(false);
      } else if (isSpeechSupported()) {
        bgmEngineRef.current?.setDucked(true);
        const startedAt = Date.now();
        const minCutMs = Math.min(currentDuration, 3200);

        cancelSpeech = speakKoreanNarration(currentCut.narration, {
          onEnd: () => {
            bgmEngineRef.current?.setDucked(false);
            const elapsed = Date.now() - startedAt;
            const remaining = Math.max(350, minCutMs - elapsed);
            nextTimer = window.setTimeout(() => {
              setActiveCutIdx((prev) => (prev + 1) % totalCuts);
            }, remaining);
          },
        });
      } else {
        stopWavAudioNarration();
        stopKoreanNarration();
        bgmEngineRef.current?.setDucked(false);
        nextTimer = window.setTimeout(() => {
          setActiveCutIdx((prev) => (prev + 1) % totalCuts);
        }, Math.min(currentDuration, 4000));
      }
    } else {
      stopWavAudioNarration();
      stopKoreanNarration();
      bgmEngineRef.current?.setDucked(false);
      nextTimer = window.setTimeout(() => {
        setActiveCutIdx((prev) => (prev + 1) % totalCuts);
      }, Math.min(currentDuration, 4000));
    }

    return () => {
      if (nextTimer !== null) window.clearTimeout(nextTimer);
      cancelSpeech?.();
      stopWavAudioNarration();
      stopKoreanNarration();
      bgmEngineRef.current?.setDucked(false);
    };
  }, [
    isPlaying,
    activeCutIdx,
    shortsResult,
    soundEnabled,
    narrationEnabled,
    narrationAudios,
    ttsLoading,
  ]);

  const lastSearchTokenRef = useRef<number>(0);

  const validateAddress = async (
    overrideAddress?: string,
    overrideDongHo?: string,
    preservePrice?: string,
    preserveHighlight?: string
  ) => {
    const targetAddr = (overrideAddress ?? addressInput).trim();
    const targetDongHo = (overrideDongHo ?? (overrideAddress ? "" : dongHoInput)).trim();
    if (overrideAddress) {
      setAddressInput(overrideAddress);
      setDongHoInput(targetDongHo);
    }

    setValidating(true);
    setAddressError(null);
    setGenError(null);

    try {
      const resp = await fetch("/api/pipeline2/validate-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: targetAddr,
          dongHo: targetDongHo,
        }),
      });
      const parsed = await parseJsonResponse<
        { property?: PropertySpec; source?: string } & AddressErrorState
      >(resp);
      if (!parsed.ok || !parsed.data || !parsed.data.property) {
        setValidatedProp(null);
        setPropDataSource(null);
        setAddressError(
          parsed.data && "errorCode" in parsed.data
            ? parsed.data
            : {
                status: "SERVER_ERROR",
                errorCode: "INVALID_RESPONSE",
                message: parsed.errorMessage || "주소 검증 서버 응답을 처리하지 못했습니다.",
                retryPromptTelegram:
                  parsed.hint || "일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
                suggestions: [],
              }
        );
        return;
      }
      const nextProp = parsed.data.property;
      const isNewProperty =
        Boolean(overrideAddress) ||
        validatedProp?.normalizedAddress !== nextProp.normalizedAddress;

      setValidatedProp(nextProp);
      setPropDataSource(parsed.data.source ?? null);
      setAddressError(null);

      if (isNewProperty) {
        setAskingPrice(preservePrice || nextProp.suggestedAskingPrice || "");
        if (preserveHighlight || nextProp.suggestedHighlightNote) {
          setHighlightNote(preserveHighlight || nextProp.suggestedHighlightNote || "");
        }
        const hasCustomUploads = photos.some((p) => p.id.startsWith("upload-"));
        if (!hasCustomUploads) {
          setPhotos(
            getPhotosForProperty(nextProp.complexName, nextProp.normalizedAddress)
          );
          setActiveCutIdx(0);
        }
      }
    } catch {
      setAddressError({
        status: "NETWORK_ERROR",
        errorCode: "LOOKUP_FAILED",
        message: "주소 검증 서버 호출에 실패했습니다.",
        retryPromptTelegram: "일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
        suggestions: [],
      });
    } finally {
      setValidating(false);
    }
  };

  useEffect(() => {
    if (
      !initialPropertyFromSearch ||
      initialPropertyFromSearch.token === lastSearchTokenRef.current
    ) {
      return;
    }
    lastSearchTokenRef.current = initialPropertyFromSearch.token;
    if (initialPropertyFromSearch.askingPrice) {
      setAskingPrice(initialPropertyFromSearch.askingPrice);
    }
    if (initialPropertyFromSearch.highlightNote) {
      setHighlightNote(initialPropertyFromSearch.highlightNote);
    }
    void validateAddress(
      initialPropertyFromSearch.address,
      initialPropertyFromSearch.dongHo || "",
      initialPropertyFromSearch.askingPrice,
      initialPropertyFromSearch.highlightNote
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPropertyFromSearch]);

  const handlePhotoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = Math.max(0, 5 - photos.length);
    const chosen = Array.from(fileList).slice(0, remainingSlots);
    const added: PhotoItem[] = chosen.map((file, idx) => ({
      id: `upload-${Date.now()}-${idx}`,
      label: file.name.replace(/\.[^.]+$/, "").slice(0, 18),
      url: URL.createObjectURL(file),
    }));
    setPhotos((prev) => [...prev, ...added]);
    e.target.value = "";
  };

  const removePhoto = (id: string) => {
    if (photos.length <= 3) return;
    setPhotos((prev) => prev.filter((p) => p.id !== id));
  };

  const fetchNewsAnchorTts = useCallback(
    async (
      cuts: ShortsCut[],
      voiceStyle: "female_anchor" | "male_anchor"
    ): Promise<Array<string | null>> => {
      const reqId = ++ttsReqIdRef.current;
      setTtsLoading(true);
      setTtsError(null);
      try {
        const resp = await fetch("/api/pipeline2/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            texts: cuts.map((c) => c.narration),
            voiceStyle,
          }),
        });
        const parsed = await parseJsonResponse<{
          ok?: boolean;
          clips?: Array<{ audioDataUrl: string | null }>;
          error?: string;
        }>(resp);

        if (reqId !== ttsReqIdRef.current) return [];

        if (!parsed.ok || !parsed.data?.clips) {
          setTtsError(
            parsed.data?.error ||
              parsed.errorMessage ||
              "뉴스 성우 음성 생성이 지연되어 기본 음성으로 재생합니다."
          );
          return [];
        }

        const urls = parsed.data.clips.map((c) => c.audioDataUrl ?? null);
        setNarrationAudios(urls);
        return urls;
      } catch {
        if (reqId === ttsReqIdRef.current) {
          setTtsError("뉴스 성우 음성 생성에 실패해 기본 음성으로 재생합니다.");
        }
        return [];
      } finally {
        if (reqId === ttsReqIdRef.current) {
          setTtsLoading(false);
        }
      }
    },
    []
  );

  const handleGenerateShorts = async () => {
    if (!validatedProp) {
      setGenError({ message: "먼저 주소를 검증해 국토부 건축물대장·실거래가 데이터를 매핑해 주세요." });
      return;
    }
    if (photos.length < 3 || photos.length > 5) {
      setGenError({ message: "매물 사진은 최소 3장, 최대 5장까지 등록해야 합니다." });
      return;
    }

    getBgmEngine().unlock();
    setGenerating(true);
    setGenError(null);
    setHitlDecision("pending");
    setPublishOutcomes([]);
    setPublishError(null);
    setNarrationAudios([]);
    setTtsError(null);

    try {
      const requestBody = JSON.stringify({
        property: validatedProp,
        askingPrice,
        photoCount: photos.length,
        highlightNote,
      });
      let resp = await fetch("/api/pipeline2/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      if (resp.status === 503 || resp.status === 504) {
        await new Promise((r) => setTimeout(r, 1500));
        resp = await fetch("/api/pipeline2/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: requestBody,
        });
      }
      const parsed = await parseJsonResponse<GeneratedShortsResult & { error?: string; hint?: string }>(resp);
      if (!parsed.ok || !parsed.data) {
        setGenError({
          message:
            parsed.data?.error ||
            parsed.errorMessage ||
            "쇼츠 대본 생성에 실패했습니다.",
          hint: parsed.data?.hint || parsed.hint,
        });
        return;
      }
      setShortsResult(parsed.data);
      setActiveCutIdx(0);
      setIsPlaying(true);
      setDetailTab("cuts");
      if (parsed.data.cuts?.length) {
        void fetchNewsAnchorTts(parsed.data.cuts, anchorVoice);
      }
    } catch (err) {
      setGenError({
        message: err instanceof Error ? err.message : "생성 중 오류가 발생했습니다.",
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleConnectProvider = async (provider: OAuthProvider) => {
    setAuthError(null);
    setConnectingProvider(provider);
    try {
      const resp = await fetch(`/api/auth/${provider}/url`, {
        credentials: "include",
      });
      const parsed = await parseJsonResponse<{ url?: string; error?: string }>(resp);
      if (!parsed.ok || !parsed.data?.url) {
        throw new Error(
          parsed.data?.error ||
            parsed.errorMessage ||
            "인증 URL을 불러오지 못했습니다."
        );
      }
      const data = parsed.data;

      const popup = window.open(data.url, "oauth_popup", "width=600,height=700");
      if (!popup) {
        setConnectingProvider(null);
        setAuthError("브라우저 팝업이 차단되었습니다. 팝업 허용 후 다시 연결해 주세요.");
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnectingProvider(null);
        await refreshAuthStatus();
      }, 500);
    } catch (err) {
      setConnectingProvider(null);
      setAuthError(
        err instanceof Error ? err.message : "SNS 계정 연결 중 오류가 발생했습니다."
      );
    }
  };

  const handleDisconnectProvider = async (provider: OAuthProvider) => {
    setAuthError(null);
    try {
      await fetch(`/api/auth/${provider}/logout`, {
        method: "POST",
        credentials: "include",
      });
      await refreshAuthStatus();
    } catch {
      setAuthError("연결 해제 중 오류가 발생했습니다.");
    }
  };

  const handleConnectSocialLink = (provider: OAuthProvider) => {
    setAuthError(null);
    setPublishError(null);
    if (provider === "youtube") {
      const parsed = parseYoutubeLink(ytLinkInput);
      if (!parsed) {
        setAuthError(
          "올바른 유튜브 채널 링크를 입력해 주세요. (예: https://www.youtube.com/@내채널 또는 @핸들)"
        );
        return;
      }
      setLinkedYoutube(parsed);
      setTargetYoutube(true);
      try {
        localStorage.setItem("propflow_yt_link", parsed.normalizedUrl);
      } catch {
        // Ignore storage error
      }
      return;
    }

    const parsed = parseInstagramLink(igLinkInput);
    if (!parsed) {
      setAuthError(
        "올바른 인스타그램 프로필 링크를 입력해 주세요. (예: https://www.instagram.com/내아이디 또는 @아이디)"
      );
      return;
    }
    setLinkedInstagram(parsed);
    setTargetInstagram(true);
    try {
      localStorage.setItem("propflow_ig_link", parsed.normalizedUrl);
    } catch {
      // Ignore storage error
    }
  };

  const handleDisconnectSocialLink = (provider: OAuthProvider) => {
    if (provider === "youtube") {
      setLinkedYoutube(null);
      try {
        localStorage.removeItem("propflow_yt_link");
      } catch {
        // Ignore
      }
      return;
    }
    setLinkedInstagram(null);
    try {
      localStorage.removeItem("propflow_ig_link");
    } catch {
      // Ignore
    }
  };

  const handleHitlDecision = async (decision: Exclude<HitlDecision, "pending">) => {
    if (!shortsResult || !validatedProp) return;

    if (decision === "rejected") {
      setHitlDecision("rejected");
      setPublishOutcomes([]);
      setPublishError(null);
      onRecordAudit({
        pipeline: "파이프라인 2 · 매물 쇼츠",
        title: `${validatedProp.complexName} (${askingPrice})`,
        decision: "반려 · 수정 대기",
        timestamp: new Date().toLocaleTimeString("ko-KR", { hour12: false }),
      });
      return;
    }

    const ytOauthReady = Boolean(authStatus?.youtube.connected) && targetYoutube;
    const igOauthReady =
      decision === "approved" && Boolean(authStatus?.instagram.connected) && targetInstagram;
    const ytLinkReady = Boolean(linkedYoutube) && targetYoutube;
    const igLinkReady = decision === "approved" && Boolean(linkedInstagram) && targetInstagram;

    const ytReady = ytOauthReady || ytLinkReady;
    const igReady = igOauthReady || igLinkReady;

    if (!ytReady && !igReady) {
      setPublishError(
        "먼저 아래에서 YouTube 또는 Instagram 채널 링크를 입력해 연결해 주세요."
      );
      return;
    }

    setIsPlaying(false);
    setPublishError(null);
    setPublishOutcomes([]);
    setRenderProgress(0);
    setPublishingPhase("1/2 브라우저 메모리에서 9:16 쇼츠 영상 생성 중...");

    try {
      let renderNarrations = narrationAudios;
      if (
        narrationEnabled &&
        shortsResult.cuts.length > 0 &&
        renderNarrations.every((a) => !a)
      ) {
        renderNarrations = await fetchNewsAnchorTts(shortsResult.cuts, anchorVoice);
      }

      const rendered = await renderShortsVideoInMemory({
        photos,
        cuts: shortsResult.cuts,
        property: validatedProp,
        askingPrice,
        includeBgm: bgmEnabled,
        narrationAudios: narrationEnabled ? renderNarrations : undefined,
        onProgress: (pct) => setRenderProgress(pct),
      });

      const outcomes: PublishOutcome[] = [];
      const needsLinkFlow = (ytLinkReady && !ytOauthReady) || (igLinkReady && !igOauthReady);

      if (needsLinkFlow) {
        const blobUrl = URL.createObjectURL(rendered.blob);
        setRenderedVideoDownload((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { url: blobUrl, filename: rendered.filename };
        });

        // Trigger clean file save so the user immediately has the video ready for YouTube/Instagram upload
        const anchor = document.createElement("a");
        anchor.href = blobUrl;
        anchor.download = rendered.filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);

        const combinedCaption = [
          shortsResult.youtubeShortsTitle,
          "",
          shortsResult.instagramReelsCaption,
          shortsResult.instagramHashtags.join(" "),
        ].join("\n");
        try {
          await navigator.clipboard.writeText(combinedCaption);
        } catch {
          // Ignore clipboard denial
        }
      }

      if (ytOauthReady || igOauthReady) {
        setPublishingPhase("2/2 연결된 OAuth 계정으로 직접 업로드 중...");
      }

      if (ytOauthReady) {
        const form = new FormData();
        form.append("video", rendered.blob, rendered.filename);
        form.append("title", shortsResult.youtubeShortsTitle);
        form.append("description", shortsResult.youtubeShortsDescription);
        form.append("tags", shortsResult.youtubeTags.join(","));
        form.append("privacyStatus", decision === "draft_only" ? "private" : "public");

        const ytResp = await fetch("/api/publish/youtube", {
          method: "POST",
          credentials: "include",
          body: form,
        });
        const ytParsed = await parseJsonResponse<{
          ok?: boolean;
          url?: string;
          videoId?: string;
          error?: string;
        }>(ytResp);
        const ytData = ytParsed.data;
        if (ytParsed.ok && ytData?.ok) {
          outcomes.push({
            platform: "YouTube Shorts",
            ok: true,
            detail:
              decision === "draft_only"
                ? `비공개 초안 업로드 완료 (ID: ${ytData.videoId})`
                : `공개 게시 완료 (ID: ${ytData.videoId})`,
            url: ytData.url,
          });
        } else {
          outcomes.push({
            platform: "YouTube Shorts",
            ok: false,
            detail:
              ytData?.error || ytParsed.errorMessage || "YouTube 업로드 실패",
          });
        }
      } else if (ytLinkReady && linkedYoutube) {
        outcomes.push({
          platform: "YouTube Shorts",
          ok: true,
          detail: `${linkedYoutube.displayLabel} 연결 준비 완료 (영상 저장 + 제목·설명 복사됨)`,
          url: linkedYoutube.uploadUrl,
        });
      }

      if (igOauthReady) {
        const form = new FormData();
        form.append("video", rendered.blob, rendered.filename);
        form.append(
          "caption",
          `${shortsResult.instagramReelsCaption}\n\n${shortsResult.instagramHashtags.join(" ")}`
        );

        const igResp = await fetch("/api/publish/instagram", {
          method: "POST",
          credentials: "include",
          body: form,
        });
        const igParsed = await parseJsonResponse<{
          ok?: boolean;
          mediaId?: string;
          accountName?: string;
          error?: string;
        }>(igResp);
        const igData = igParsed.data;
        if (igParsed.ok && igData?.ok) {
          outcomes.push({
            platform: "Instagram Reels",
            ok: true,
            detail: `${igData.accountName || "Instagram"} 릴스 게시 완료 (Media ID: ${igData.mediaId})`,
          });
        } else {
          outcomes.push({
            platform: "Instagram Reels",
            ok: false,
            detail:
              igData?.error || igParsed.errorMessage || "Instagram 릴스 업로드 실패",
          });
        }
      } else if (igLinkReady && linkedInstagram) {
        outcomes.push({
          platform: "Instagram Reels",
          ok: true,
          detail: `${linkedInstagram.displayLabel} 연결 준비 완료 (영상 저장 + 릴스 캡션 복사됨)`,
          url: linkedInstagram.uploadUrl,
        });
      }

      setPublishOutcomes(outcomes);
      const anySuccess = outcomes.some((o) => o.ok);
      if (anySuccess) {
        setHitlDecision(decision);
        const successPlatforms = outcomes
          .filter((o) => o.ok)
          .map((o) => o.platform)
          .join(" + ");
        onRecordAudit({
          pipeline: "파이프라인 2 · 매물 쇼츠",
          title: `${validatedProp.complexName} (${askingPrice})`,
          decision: needsLinkFlow
            ? `승인 · 영상 생성 및 업로드 준비 (${successPlatforms})`
            : decision === "draft_only"
            ? `비공개 초안 직접 업로드 (${successPlatforms})`
            : `승인 · 직접 게시 완료 (${successPlatforms})`,
          timestamp: new Date().toLocaleTimeString("ko-KR", { hour12: false }),
        });
      } else {
        setPublishError("연결된 플랫폼 업로드에 실패했습니다. 아래 상세 메시지를 확인해 주세요.");
      }
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : "영상 생성 및 업로드 준비 중 오류가 발생했습니다."
      );
    } finally {
      setPublishingPhase(null);
    }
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

  const activePhoto = photos[activeCutIdx % photos.length] ?? photos[0];
  const activeCut = shortsResult?.cuts[activeCutIdx];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-200 pb-6 space-y-1.5">
        <p className="text-xs font-medium text-slate-500">
          파이프라인 2 라이브 시뮬레이터 · 주소 검증(오입력 재요청) → 국토부 매핑 → 1080×1920 쇼츠 → HITL → SNS 배포
        </p>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          주소 기반 매물 쇼츠 &amp; SNS 자동 배포 시뮬레이터
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
          주소 오입력 시 텔레그램 재요청 예외 처리부터 국토부 건축물대장·실거래가 자동 매핑, AI 컷별 자막 대본,
          9:16 쇼츠 미리보기 및 최종 승인 게이트까지 전 과정을 테스트해 보세요.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Column: Intake Form + Address Exception Testing + MOLIT Mapping */}
        <div className="xl:col-span-6 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                1단계 · 매물 접수 &amp; 주소 검증 (예외 처리 테스트)
              </h2>
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    validateAddress("서울특별시 서초구 반포동 18-1 래미안 원베일리")
                  }
                  className="text-blue-700 hover:underline font-medium cursor-pointer"
                >
                  반포 정상
                </button>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => validateAddress("서울특별시 송파구 잠실동 19 잠실엘스")}
                  className="text-blue-700 hover:underline font-medium cursor-pointer"
                >
                  잠실 정상
                </button>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => validateAddress("강남구 아파트")}
                  className="text-red-700 hover:underline font-medium cursor-pointer"
                >
                  오입력 예외 테스트
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-7">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    매물 주소 (도로명 또는 지번 + 단지명)
                  </label>
                  <input
                    type="text"
                    value={addressInput}
                    onChange={(e) => setAddressInput(e.target.value)}
                    placeholder="예: 서울 관악구 신림동 건영3차 24평"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    동·호수 (선택)
                  </label>
                  <input
                    type="text"
                    value={dongHoInput}
                    onChange={(e) => setDongHoInput(e.target.value)}
                    placeholder="예: 103동 1204호"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={() => validateAddress()}
                    disabled={validating}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    {validating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <MapPin className="w-3.5 h-3.5" />
                    )}
                    조회
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                단지별 건축물대장·평형별 시세는 도로명/지번 + 단지명으로 실시간 조회되며, 동·호수를 입력하면(또는 주소에 함께 쓰면) 층수·설명에 자동 반영됩니다.
              </p>

              {/* Address Validation Exception Box (Re-request Flow) */}
              {addressError && (
                <div className="rounded-lg border border-red-200 bg-red-50/70 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-red-800">
                        예외 감지: {addressError.errorCode} (주소 재요청 분기 실행)
                      </div>
                      <p className="text-xs text-red-700 leading-relaxed">
                        {addressError.message}
                      </p>
                    </div>
                  </div>

                  <div className="bg-white border border-red-200 rounded-md p-3 text-xs text-slate-700 whitespace-pre-line font-mono leading-relaxed">
                    <div className="text-[11px] font-semibold text-slate-500 mb-1">
                      [Telegram Bot 자동 회신 메시지 — 사진·가격 세션 유지 중]
                    </div>
                    {addressError.retryPromptTelegram}
                  </div>

                  {addressError.suggestions.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-700">
                        원클릭 주소 복구 (Telegram Inline Button 시뮬레이션):
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {addressError.suggestions.map((cand) => (
                          <button
                            key={cand}
                            type="button"
                            onClick={() => validateAddress(cand)}
                            className="px-2.5 py-1.5 text-xs font-medium text-blue-800 bg-white border border-blue-200 hover:bg-blue-50 rounded-md transition-colors cursor-pointer"
                          >
                            {cand}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Validated MOLIT Auto-Mapped Specs */}
              {validatedProp && (() => {
                const exclPyeong =
                  validatedProp.exclusiveAreaPyeong ??
                  Math.round((validatedProp.exclusiveAreaM2 / 3.305785) * 10) / 10;
                const naverLandUrl = `https://m.land.naver.com/search/result/${encodeURIComponent(
                  validatedProp.complexName || addressInput
                )}`;
                const applyAreaPreset = (m2: number, supplyPyeong: number) => {
                  const nextExclPyeong = Math.round((m2 / 3.305785) * 10) / 10;
                  setValidatedProp((prev) =>
                    prev
                      ? {
                          ...prev,
                          exclusiveAreaM2: m2,
                          exclusiveAreaPyeong: nextExclPyeong,
                          supplyAreaPyeong: supplyPyeong,
                        }
                      : prev
                  );
                };

                return (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-bold text-emerald-900">
                        {propDataSource === "LIVE_WEB_GROUNDED"
                          ? "실시간 웹 검색 기반 매물 매핑 완료"
                          : propDataSource === "SAMPLE_FALLBACK"
                          ? "샘플 기준 매물 데이터 (실시간 조회 지연)"
                          : "주소 형식 검증 완료 (실제 시세·면적 직접 확인)"}
                      </div>
                      <a
                        href={naverLandUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-white border border-emerald-300 hover:bg-emerald-50 px-2 py-0.5 rounded"
                      >
                        <span>네이버 부동산 실매물 확인</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>

                    <div className="text-xs text-slate-800 font-semibold">
                      {validatedProp.normalizedAddress}
                    </div>

                    {validatedProp.dataSourceNote && (
                      <div
                        className={`p-2.5 rounded-md border text-[11px] leading-relaxed ${
                          propDataSource === "LIVE_WEB_GROUNDED"
                            ? "bg-white/90 border-emerald-200 text-slate-700"
                            : "bg-amber-50 border-amber-200 text-amber-900"
                        }`}
                      >
                        {validatedProp.dataSourceNote}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">건축년도</div>
                        {validatedProp.buildYear > 0 ? (
                          <div className="text-sm font-bold text-slate-900 tabular-nums">
                            {validatedProp.buildYear}년
                          </div>
                        ) : (
                          <input
                            type="number"
                            placeholder="예: 2018"
                            onChange={(e) => {
                              const yr = Number.parseInt(e.target.value, 10);
                              setValidatedProp((prev) =>
                                prev ? { ...prev, buildYear: Number.isFinite(yr) && yr > 0 ? yr : 0 } : prev
                              );
                            }}
                            className="mt-1 w-full px-2 py-0.5 text-xs border border-amber-300 rounded text-slate-900 placeholder:text-slate-400"
                          />
                        )}
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">총세대수</div>
                        {validatedProp.totalHouseholds > 0 ? (
                          <div className="text-sm font-bold text-slate-900 tabular-nums">
                            {validatedProp.totalHouseholds.toLocaleString()}세대
                          </div>
                        ) : (
                          <input
                            type="number"
                            placeholder="예: 850"
                            onChange={(e) => {
                              const cnt = Number.parseInt(e.target.value, 10);
                              setValidatedProp((prev) =>
                                prev
                                  ? { ...prev, totalHouseholds: Number.isFinite(cnt) && cnt > 0 ? cnt : 0 }
                                  : prev
                              );
                            }}
                            className="mt-1 w-full px-2 py-0.5 text-xs border border-amber-300 rounded text-slate-900 placeholder:text-slate-400"
                          />
                        )}
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">주차대수</div>
                        {validatedProp.parkingCount > 0 ? (
                          <div className="text-sm font-bold text-slate-900 tabular-nums">
                            {validatedProp.parkingCount.toLocaleString()}대 ({validatedProp.parkingRatio})
                          </div>
                        ) : (
                          <input
                            type="number"
                            placeholder="총 주차대수 입력"
                            onChange={(e) => {
                              const pk = Number.parseInt(e.target.value, 10);
                              setValidatedProp((prev) => {
                                if (!prev) return prev;
                                const validPk = Number.isFinite(pk) && pk > 0 ? pk : 0;
                                const ratio =
                                  validPk > 0 && prev.totalHouseholds > 0
                                    ? `${(validPk / prev.totalHouseholds).toFixed(2)}대`
                                    : "직접 확인";
                                return { ...prev, parkingCount: validPk, parkingRatio: ratio };
                              });
                            }}
                            className="mt-1 w-full px-2 py-0.5 text-xs border border-amber-300 rounded text-slate-900 placeholder:text-slate-400"
                          />
                        )}
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">전용면적 (실평수)</div>
                        <div className="text-sm font-bold text-slate-900 tabular-nums">
                          {validatedProp.exclusiveAreaM2}㎡ (전용 {exclPyeong}평)
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">공급면적 (분양평형)</div>
                        <div className="text-sm font-bold text-slate-900 tabular-nums">
                          약 {validatedProp.supplyAreaPyeong}평형
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-md p-2.5">
                        <div className="text-[11px] text-slate-500">층수 정보</div>
                        <input
                          type="text"
                          value={validatedProp.floorInfo}
                          onChange={(e) =>
                            setValidatedProp((prev) =>
                              prev ? { ...prev, floorInfo: e.target.value } : prev
                            )
                          }
                          className="mt-0.5 w-full px-1.5 py-0.5 text-xs font-bold border border-slate-200 rounded text-slate-900 focus:outline-none focus:ring-1 focus:ring-blue-600"
                        />
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-md p-3 space-y-1">
                      <div className="text-[11px] text-slate-500">
                        실시간 단지 시세 ({validatedProp.recentTradeDate})
                      </div>
                      <div className="text-xs font-bold text-blue-700 tabular-nums">
                        {validatedProp.recentTradePrice}
                      </div>
                      {validatedProp.askingPriceRange && (
                        <div className="text-[11px] text-slate-600">
                          단지 전체 매매가 범위:{" "}
                          <span className="font-semibold text-slate-900">
                            {validatedProp.askingPriceRange}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Real Complex Room-Type Selector (when fetched from live DB) */}
                    {validatedProp.roomTypes && validatedProp.roomTypes.length > 0 && (
                      <div className="bg-white border border-emerald-200 rounded-md p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-emerald-900">
                          <span>단지 실제 평형 타입 선택 (클릭 시 면적·시세·호가 자동 반영)</span>
                          <span className="text-[10px] font-normal text-emerald-700 shrink-0 tabular-nums">
                            {validatedProp.roomTypes.length}개 타입
                          </span>
                        </div>
                        <div className="max-h-24 overflow-y-auto pr-1 flex flex-wrap gap-1.5">
                          {validatedProp.roomTypes.map((rt) => {
                            const isSelected = validatedProp.selectedRoomTypeId === rt.id;
                            return (
                              <button
                                key={rt.id}
                                type="button"
                                onClick={() => {
                                  setValidatedProp((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          selectedRoomTypeId: rt.id,
                                          exclusiveAreaM2: rt.exclusiveAreaM2,
                                          exclusiveAreaPyeong: rt.exclusiveAreaPyeong,
                                          supplyAreaPyeong: rt.supplyAreaPyeong,
                                          recentTradePrice:
                                            rt.salePriceText || prev.recentTradePrice,
                                        }
                                      : prev
                                  );
                                  if (rt.salePriceText) {
                                    setAskingPrice(rt.salePriceText);
                                  }
                                }}
                                className={`px-2.5 py-1.5 text-[11px] rounded border text-left transition-colors cursor-pointer ${
                                  isSelected
                                    ? "bg-emerald-700 text-white border-emerald-700 font-semibold"
                                    : "bg-slate-50 text-slate-800 border-slate-200 hover:bg-emerald-50"
                                }`}
                              >
                                <span>{rt.title}</span>
                                <span className="opacity-85">
                                  {" "}
                                  · 전용 {rt.exclusiveAreaM2}㎡({rt.exclusiveAreaPyeong}평)
                                  {rt.salePriceText ? ` · ${rt.salePriceText}` : ""}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Area & Pyeong Quick Correction Bar */}
                    <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">
                          면적·평형 빠른 보정 (전용평수 vs 공급평형 구분)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => applyAreaPreset(59.92, 24)}
                            className="px-2 py-0.5 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                          >
                            전용 59㎡ (18.1평·24평형)
                          </button>
                          <button
                            type="button"
                            onClick={() => applyAreaPreset(74.85, 30)}
                            className="px-2 py-0.5 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                          >
                            전용 74㎡ (22.6평·30평형)
                          </button>
                          <button
                            type="button"
                            onClick={() => applyAreaPreset(79.34, 32)}
                            className="px-2 py-0.5 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                          >
                            전용 24평 (79.3㎡·32평형)
                          </button>
                          <button
                            type="button"
                            onClick={() => applyAreaPreset(84.96, 34)}
                            className="px-2 py-0.5 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                          >
                            전용 84㎡ (25.7평·34평형)
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-500 mb-0.5">
                            전용면적 직접 입력 (㎡)
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            value={validatedProp.exclusiveAreaM2}
                            onChange={(e) => {
                              const val = Number.parseFloat(e.target.value);
                              if (!Number.isFinite(val) || val <= 0) return;
                              setValidatedProp((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      exclusiveAreaM2: Math.round(val * 100) / 100,
                                      exclusiveAreaPyeong:
                                        Math.round((val / 3.305785) * 10) / 10,
                                    }
                                  : prev
                              );
                            }}
                            className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded font-mono text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-500 mb-0.5">
                            공급 평형 직접 입력 (평형)
                          </label>
                          <input
                            type="number"
                            step="1"
                            value={validatedProp.supplyAreaPyeong}
                            onChange={(e) => {
                              const val = Number.parseInt(e.target.value, 10);
                              if (!Number.isFinite(val) || val <= 0) return;
                              setValidatedProp((prev) =>
                                prev ? { ...prev, supplyAreaPyeong: val } : prev
                              );
                            }}
                            className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded font-mono text-slate-900"
                          />
                        </div>
                      </div>
                    </div>

                    {validatedProp.groundingSources &&
                      validatedProp.groundingSources.length > 0 && (
                        <div className="text-[11px] text-slate-600 space-y-1">
                          <div className="font-semibold text-slate-700">참고 검색 출처:</div>
                          <div className="flex flex-wrap gap-2">
                            {validatedProp.groundingSources.map((src, i) => (
                              <a
                                key={i}
                                href={src.uri}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-blue-700 hover:underline bg-white border border-slate-200 px-2 py-0.5 rounded"
                              >
                                <span className="max-w-[180px] truncate">{src.title}</span>
                                <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>
                );
              })()}

              {/* Asking Price & Highlight Note */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-700">
                      매물 가격 (호가 · 직접 수정 가능)
                    </label>
                    <a
                      href={`https://m.land.naver.com/search/result/${encodeURIComponent(
                        validatedProp?.complexName || addressInput
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-medium text-emerald-700 hover:underline"
                    >
                      네이버 시세 확인 ↗
                    </a>
                  </div>
                  <input
                    type="text"
                    value={askingPrice}
                    onChange={(e) => setAskingPrice(e.target.value)}
                    placeholder="예: 8억 5,000만원"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    중개사 강조 포인트
                  </label>
                  <input
                    type="text"
                    value={highlightNote}
                    onChange={(e) => setHighlightNote(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {/* Photo Manager (3~5 Photos) */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 tabular-nums">
                    매물 사진 ({photos.length}장 / 3~5장 필수)
                  </span>
                  <div className="flex items-center gap-3">
                    {validatedProp && photos.some((p) => p.id.startsWith("upload-")) && (
                      <button
                        type="button"
                        onClick={() => {
                          setPhotos(
                            getPhotosForProperty(
                              validatedProp.complexName,
                              validatedProp.normalizedAddress
                            )
                          );
                          setActiveCutIdx(0);
                        }}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        단지 기본 사진으로 복원
                      </button>
                    )}
                    {photos.length < 5 && (
                      <label className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-800 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        사진 추가 (최대 5장)
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={handlePhotoUpload}
                          className="sr-only"
                        />
                      </label>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
                  {photos.map((photo, idx) => (
                    <div
                      key={photo.id}
                      className="relative group rounded-md overflow-hidden border border-slate-200 aspect-[9/14] bg-slate-100"
                    >
                      <img
                        src={photo.url}
                        alt={photo.label}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 py-1.5">
                        <div className="text-[10px] font-mono text-white truncate">
                          #{idx + 1} {photo.label}
                        </div>
                      </div>
                      {photos.length > 3 && (
                        <button
                          type="button"
                          onClick={() => removePhoto(photo.id)}
                          title="사진 삭제"
                          className="absolute top-1 right-1 p-1 rounded bg-black/65 text-white hover:bg-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {genError && (
              <div className="p-3.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 space-y-2">
                <div className="font-semibold">{genError.message}</div>
                {genError.hint && (
                  <p className="text-red-700 leading-relaxed">{genError.hint}</p>
                )}
                <button
                  type="button"
                  onClick={handleGenerateShorts}
                  disabled={generating}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
                >
                  지금 다시 생성
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleGenerateShorts}
              disabled={generating || !validatedProp}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              {generating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  AI 쇼츠 대본 · 1080×1920 렌더링 스펙 생성 중...
                </>
              ) : (
                <>
                  <Film className="w-4 h-4" />
                  2단계 · 쇼츠 대본 + SNS 캡션 + FFmpeg 렌더링 생성
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right Column: Interactive 9:16 Vertical Shorts Preview + Scripts / FFmpeg */}
        <div className="xl:col-span-6 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
              {/* 9:16 Vertical Shorts Preview Frame */}
              <div className="md:col-span-5 flex flex-col items-center space-y-3">
                <div className="w-full max-w-[260px] aspect-[9/16] rounded-2xl overflow-hidden bg-slate-950 relative border border-slate-800 shadow-sm">
                  {activePhoto && (
                    <img
                      key={`${activePhoto.id}-${activeCutIdx}`}
                      src={activePhoto.url}
                      alt={activePhoto.label}
                      referrerPolicy="no-referrer"
                      className={`w-full h-full object-cover transition-transform duration-1000 ease-out ${
                        isPlaying ? "scale-105" : "scale-100"
                      }`}
                    />
                  )}

                  {/* Top Progress Segments */}
                  <div className="absolute top-2.5 inset-x-3 flex gap-1 z-10">
                    {(shortsResult?.cuts ?? photos).map((_, idx) => (
                      <div
                        key={idx}
                        className="h-1 flex-1 rounded-full bg-white/30 overflow-hidden"
                      >
                        <div
                          className={`h-full transition-all duration-300 ${
                            idx <= activeCutIdx ? "bg-white w-full" : "w-0"
                          }`}
                        />
                      </div>
                    ))}
                  </div>

                  {/* Top Property Header Scrim */}
                  <div className="absolute top-0 inset-x-0 bg-gradient-to-b from-black/75 via-black/35 to-transparent pt-6 pb-8 px-3.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-blue-200 font-medium truncate">
                        {validatedProp ? validatedProp.complexName : "매물 쇼츠 1080×1920"}
                      </div>
                      <div className="text-sm font-bold text-white tabular-nums">
                        {askingPrice}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        getBgmEngine().unlock();
                        setSoundEnabled((prev) => !prev);
                      }}
                      aria-label={soundEnabled ? "미리보기 소리 끄기" : "미리보기 소리 켜기"}
                      title={soundEnabled ? "소리 끄기" : "소리 켜기"}
                      className="shrink-0 p-1.5 rounded-full bg-black/55 hover:bg-black/80 text-white transition-colors cursor-pointer"
                    >
                      {soundEnabled ? (
                        <Volume2 className="w-3.5 h-3.5" />
                      ) : (
                        <VolumeX className="w-3.5 h-3.5 text-slate-300" />
                      )}
                    </button>
                  </div>

                  {/* Bottom Subtitle & Spec Scrim */}
                  <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent pt-14 pb-4 px-3.5 space-y-2">
                    <div className="text-[11px] font-semibold text-blue-300">
                      {activeCut ? activeCut.overlayLabel : activePhoto?.label}
                    </div>
                    <div className="text-base font-bold text-white leading-snug">
                      {activeCut
                        ? activeCut.subtitle
                        : "주소 검증 후 쇼츠 대본을 생성해 보세요"}
                    </div>
                    {validatedProp && (
                      <div className="pt-1.5 border-t border-white/20 text-[10px] font-mono text-slate-200 tabular-nums">
                        {validatedProp.buildYear}년 · {validatedProp.totalHouseholds}세대 · 전용{" "}
                        {validatedProp.exclusiveAreaM2}㎡ · 주차 {validatedProp.parkingRatio}
                      </div>
                    )}
                  </div>
                </div>

                {/* Player Controls */}
                <div className="w-full max-w-[260px] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        getBgmEngine().unlock();
                        setIsPlaying((p) => !p);
                      }}
                      disabled={!shortsResult}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isPlaying ? (
                        <>
                          <Pause className="w-3.5 h-3.5" />
                          일시정지
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          미리보기 재생
                        </>
                      )}
                    </button>

                    <div className="flex items-center gap-1">
                      {(shortsResult?.cuts ?? photos).map((_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            getBgmEngine().unlock();
                            setActiveCutIdx(idx);
                            setIsPlaying(false);
                          }}
                          className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors cursor-pointer ${
                            activeCutIdx === idx
                              ? "bg-blue-700 text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                          }`}
                        >
                          {idx + 1}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Audio Channel Controls (News Anchor TTS + Synthesized Lounge BGM) */}
                  <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => {
                        getBgmEngine().unlock();
                        if (!soundEnabled) setSoundEnabled(true);
                        setNarrationEnabled((v) => !v);
                      }}
                      className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        soundEnabled && narrationEnabled
                          ? "bg-blue-50 border-blue-200 text-blue-800"
                          : "bg-white border-slate-200 text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      <Mic className="w-3 h-3" />
                      나레이션 {soundEnabled && narrationEnabled ? "ON" : "OFF"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        getBgmEngine().unlock();
                        if (!soundEnabled) setSoundEnabled(true);
                        setBgmEnabled((v) => !v);
                      }}
                      className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        soundEnabled && bgmEnabled
                          ? "bg-blue-50 border-blue-200 text-blue-800"
                          : "bg-white border-slate-200 text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      <Music className="w-3 h-3" />
                      BGM {soundEnabled && bgmEnabled ? "ON" : "OFF"}
                    </button>
                  </div>

                  {/* News Anchor Voice Selector */}
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: "female_anchor", label: "여성 뉴스 앵커" },
                        { id: "male_anchor", label: "남성 뉴스 앵커" },
                      ] as const
                    ).map((opt) => {
                      const active = anchorVoice === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={ttsLoading}
                          onClick={() => {
                            getBgmEngine().unlock();
                            setAnchorVoice(opt.id);
                            if (shortsResult?.cuts.length && opt.id !== anchorVoice) {
                              setNarrationAudios([]);
                              void fetchNewsAnchorTts(shortsResult.cuts, opt.id);
                            }
                          }}
                          className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                            active
                              ? "bg-slate-900 border-slate-900 text-white"
                              : "bg-white border-slate-200 text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  {ttsLoading && (
                    <div className="flex items-center justify-center gap-1.5 text-[11px] text-blue-700 font-medium">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      뉴스 성우 보이스 합성 중...
                    </div>
                  )}
                  {ttsError && !ttsLoading && (
                    <div className="text-[11px] text-amber-700 text-center">
                      {ttsError}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Side: Script / SNS / FFmpeg Tabs */}
              <div className="md:col-span-7 space-y-4 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                    {(
                      [
                        { id: "cuts", label: "컷별 대본" },
                        { id: "sns", label: "릴스·쇼츠 캡션" },
                        { id: "render", label: "FFmpeg / API" },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setDetailTab(t.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          detailTab === t.id
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {!shortsResult && !generating && (
                  <div className="border border-dashed border-slate-200 rounded-lg p-6 text-center space-y-2">
                    <div className="text-xs font-semibold text-slate-800">
                      1단계에서 주소를 먼저 검증한 뒤 대본을 생성하세요
                    </div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      상단 빠른 버튼으로 <span className="font-semibold text-slate-700">반포 정상</span> 또는{" "}
                      <span className="font-semibold text-red-700">오입력 예외 테스트</span>를 바로 실행할 수 있습니다.
                    </p>
                  </div>
                )}

                {generating && (
                  <div className="space-y-3 animate-pulse">
                    <div className="h-4 bg-slate-200 rounded w-2/3" />
                    <div className="h-20 bg-slate-100 rounded" />
                    <div className="h-20 bg-slate-100 rounded" />
                    <div className="h-20 bg-slate-100 rounded" />
                  </div>
                )}

                {shortsResult && !generating && detailTab === "cuts" && (
                  <div className="space-y-2.5">
                    <div className="text-xs text-slate-500">
                      추천 BGM: <span className="font-medium text-slate-800">{shortsResult.bgmMood}</span>
                    </div>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-md overflow-hidden">
                      {shortsResult.cuts.map((cut, idx) => (
                        <button
                          key={cut.cutIndex}
                          type="button"
                          onClick={() => {
                            setActiveCutIdx(idx);
                            setIsPlaying(false);
                          }}
                          className={`w-full text-left p-3 transition-colors cursor-pointer ${
                            activeCutIdx === idx ? "bg-blue-50/70" : "bg-white hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-mono font-semibold text-blue-700">
                              CUT 0{cut.cutIndex} · {cut.overlayLabel}
                            </span>
                            <span className="font-mono tabular-nums">
                              {cut.durationSec}s · {cut.motionEffect}
                            </span>
                          </div>
                          <div className="text-xs font-bold text-slate-900 mt-1">
                            자막: {cut.subtitle}
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                            나레이션: {cut.narration}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {shortsResult && !generating && detailTab === "sns" && (
                  <div className="space-y-3.5 text-xs">
                    <div className="border border-slate-200 rounded-md p-3.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900">Instagram Reels 캡션</span>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              "ig",
                              `${shortsResult.instagramReelsCaption}\n\n${shortsResult.instagramHashtags.join(" ")}`
                            )
                          }
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          {copiedKey === "ig" ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedKey === "ig" ? "복사됨" : "복사"}
                        </button>
                      </div>
                      <p className="text-slate-700 whitespace-pre-line leading-relaxed">
                        {shortsResult.instagramReelsCaption}
                      </p>
                      <div className="text-blue-700 font-medium">
                        {shortsResult.instagramHashtags.join(" ")}
                      </div>
                    </div>

                    <div className="border border-slate-200 rounded-md p-3.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900">YouTube Shorts 메타데이터</span>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              "yt",
                              `${shortsResult.youtubeShortsTitle}\n\n${shortsResult.youtubeShortsDescription}`
                            )
                          }
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          {copiedKey === "yt" ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedKey === "yt" ? "복사됨" : "복사"}
                        </button>
                      </div>
                      <div className="font-semibold text-slate-900">
                        {shortsResult.youtubeShortsTitle}
                      </div>
                      <p className="text-slate-600 whitespace-pre-line leading-relaxed">
                        {shortsResult.youtubeShortsDescription}
                      </p>
                      <div className="text-[11px] font-mono text-slate-500">
                        태그: {shortsResult.youtubeTags.join(", ")}
                      </div>
                    </div>
                  </div>
                )}

                {shortsResult && !generating && detailTab === "render" && (
                  <div className="space-y-3">
                    <div className="bg-slate-950 rounded-md overflow-hidden">
                      <div className="px-3.5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
                        <span className="font-mono text-[11px] text-slate-300">
                          FFmpeg 1080×1920 CLI
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText("ffmpeg", shortsResult.ffmpegCommand)}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-200 hover:text-white cursor-pointer"
                        >
                          {copiedKey === "ffmpeg" ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedKey === "ffmpeg" ? "복사됨" : "복사"}
                        </button>
                      </div>
                      <pre className="p-3.5 text-[11px] font-mono text-slate-100 overflow-auto max-h-[200px] code-scroll">
                        <code>{shortsResult.ffmpegCommand}</code>
                      </pre>
                    </div>

                    <div className="bg-slate-950 rounded-md overflow-hidden">
                      <div className="px-3.5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
                        <span className="font-mono text-[11px] text-slate-300">
                          Creatomate API Render Payload
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              "creatomate",
                              JSON.stringify(shortsResult.creatomatePayload, null, 2)
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-slate-200 hover:text-white cursor-pointer"
                        >
                          {copiedKey === "creatomate" ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedKey === "creatomate" ? "복사됨" : "복사"}
                        </button>
                      </div>
                      <pre className="p-3.5 text-[11px] font-mono text-slate-100 overflow-auto max-h-[180px] code-scroll">
                        <code>{JSON.stringify(shortsResult.creatomatePayload, null, 2)}</code>
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* HITL Final Approval & Social Link/OAuth Upload Card (Right Column below Video Preview) */}
          {shortsResult && validatedProp && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    3단계 · 유튜브·인스타그램 링크 연결 및 업로드
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    채널·프로필 링크만 입력해 연결하면 승인 시 9:16 영상 생성·캡션 복사와 함께 바로 업로드할 수 있습니다.
                  </p>
                </div>
                <span
                  className={`text-xs font-semibold ${
                    hitlDecision === "approved"
                      ? "text-emerald-700"
                      : hitlDecision === "draft_only"
                      ? "text-blue-700"
                      : hitlDecision === "rejected"
                      ? "text-red-700"
                      : "text-amber-700"
                  }`}
                >
                  {hitlDecision === "pending" && "승인 대기 중"}
                  {hitlDecision === "approved" && "업로드 준비 · 완료"}
                  {hitlDecision === "draft_only" && "비공개 초안 준비 · 완료"}
                  {hitlDecision === "rejected" && "반려됨"}
                </span>
              </div>

              {/* Link-based + Optional OAuth Accounts */}
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-md text-xs">
                {/* YouTube Row */}
                <div className="p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={targetYoutube}
                        onChange={(e) => setTargetYoutube(e.target.checked)}
                        disabled={!authStatus?.youtube.connected && !linkedYoutube}
                        aria-label="YouTube Shorts 업로드 대상 포함"
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900">
                          YouTube Shorts
                          {authStatus?.youtube.connected && authStatus.youtube.accountName ? (
                            <span className="ml-2 font-normal text-emerald-700">
                              · {authStatus.youtube.accountName} (API 연동)
                            </span>
                          ) : linkedYoutube ? (
                            <span className="ml-2 font-normal text-emerald-700">
                              · {linkedYoutube.displayLabel} (링크 연결됨)
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    {authStatus?.youtube.connected ? (
                      <button
                        type="button"
                        onClick={() => handleDisconnectProvider("youtube")}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 border border-slate-200 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <LogOut className="w-3 h-3" />
                        API 연결 해제
                      </button>
                    ) : linkedYoutube ? (
                      <div className="flex items-center gap-1.5">
                        <a
                          href={linkedYoutube.normalizedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          채널 열기
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleDisconnectSocialLink("youtube")}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 border border-slate-200 rounded whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          해제
                        </button>
                      </div>
                    ) : authStatus?.youtube.configured ? (
                      <button
                        type="button"
                        onClick={() => handleConnectProvider("youtube")}
                        disabled={connectingProvider !== null}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {connectingProvider === "youtube" ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Link2 className="w-3 h-3" />
                        )}
                        YouTube OAuth 연결
                      </button>
                    ) : null}
                  </div>

                  {!authStatus?.youtube.connected && !linkedYoutube && (
                    <div className="flex items-center gap-2 pl-6">
                      <input
                        type="text"
                        value={ytLinkInput}
                        onChange={(e) => setYtLinkInput(e.target.value)}
                        placeholder="유튜브 채널 링크 입력 (예: https://www.youtube.com/@내채널)"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => handleConnectSocialLink("youtube")}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Link2 className="w-3 h-3" />
                        링크 연결
                      </button>
                    </div>
                  )}
                </div>

                {/* Instagram Row */}
                <div className="p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={targetInstagram}
                        onChange={(e) => setTargetInstagram(e.target.checked)}
                        disabled={!authStatus?.instagram.connected && !linkedInstagram}
                        aria-label="Instagram Reels 업로드 대상 포함"
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900">
                          Instagram Reels
                          {authStatus?.instagram.connected && authStatus.instagram.accountName ? (
                            <span className="ml-2 font-normal text-emerald-700">
                              · {authStatus.instagram.accountName} (API 연동)
                            </span>
                          ) : linkedInstagram ? (
                            <span className="ml-2 font-normal text-emerald-700">
                              · {linkedInstagram.displayLabel} (링크 연결됨)
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    {authStatus?.instagram.connected ? (
                      <button
                        type="button"
                        onClick={() => handleDisconnectProvider("instagram")}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 border border-slate-200 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <LogOut className="w-3 h-3" />
                        API 연결 해제
                      </button>
                    ) : linkedInstagram ? (
                      <div className="flex items-center gap-1.5">
                        <a
                          href={linkedInstagram.normalizedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          프로필 열기
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleDisconnectSocialLink("instagram")}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 border border-slate-200 rounded whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          해제
                        </button>
                      </div>
                    ) : authStatus?.instagram.configured ? (
                      <button
                        type="button"
                        onClick={() => handleConnectProvider("instagram")}
                        disabled={connectingProvider !== null}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {connectingProvider === "instagram" ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Link2 className="w-3 h-3" />
                        )}
                        Instagram OAuth 연결
                      </button>
                    ) : null}
                  </div>

                  {!authStatus?.instagram.connected && !linkedInstagram && (
                    <div className="flex items-center gap-2 pl-6">
                      <input
                        type="text"
                        value={igLinkInput}
                        onChange={(e) => setIgLinkInput(e.target.value)}
                        placeholder="인스타그램 프로필 링크 입력 (예: https://www.instagram.com/내아이디)"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => handleConnectSocialLink("instagram")}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Link2 className="w-3 h-3" />
                        링크 연결
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {authError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
                  {authError}
                </div>
              )}

              {publishingPhase && (
                <div className="p-3 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-900 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {publishingPhase}
                    </span>
                    <span className="font-mono tabular-nums">{renderProgress}%</span>
                  </div>
                  <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-700 transition-all duration-200"
                      style={{ width: `${renderProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {publishError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
                  {publishError}
                </div>
              )}

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => handleHitlDecision("approved")}
                  disabled={publishingPhase !== null}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  승인 (영상 생성 · 연결 SNS 업로드)
                </button>
                {authStatus?.youtube.connected && (
                  <button
                    type="button"
                    onClick={() => handleHitlDecision("draft_only")}
                    disabled={publishingPhase !== null}
                    className="px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    YouTube 비공개 초안 바로 올리기
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleHitlDecision("rejected")}
                  disabled={publishingPhase !== null}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  반려
                </button>
              </div>

              {(publishOutcomes.length > 0 || hitlDecision === "rejected") && (
                <div className="p-3.5 rounded-md bg-slate-900 text-slate-100 font-mono text-xs space-y-2">
                  {publishOutcomes.map((item, idx) => (
                    <div
                      key={idx}
                      className={`flex flex-wrap items-center justify-between gap-2 ${
                        item.ok ? "text-emerald-400" : "text-red-300"
                      }`}
                    >
                      <span>
                        [{item.platform}] {item.detail}
                      </span>
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-sans text-[11px] font-semibold"
                        >
                          {item.platform === "YouTube Shorts"
                            ? "YouTube 업로드 열기"
                            : "Instagram 열기"}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))}
                  {renderedVideoDownload && (
                    <div className="pt-2 border-t border-slate-700 flex flex-wrap items-center justify-between gap-2 font-sans">
                      <span className="text-[11px] text-slate-300">
                        생성된 9:16 영상과 제목·캡션·해시태그가 준비되었습니다. 열린 업로드 창에 파일을 올려 주세요.
                      </span>
                      <a
                        href={renderedVideoDownload.url}
                        download={renderedVideoDownload.filename}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-medium"
                      >
                        <Download className="w-3 h-3" />
                        영상 다시 저장
                      </a>
                    </div>
                  )}
                  {hitlDecision === "rejected" && (
                    <div className="text-red-300">
                      [HITL 반려] 업로드가 취소되었습니다. 자막 수정 후 다시 진행할 수 있습니다.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
