import crypto from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  SESSION_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  createPkcePair,
  deleteProviderSessionToken,
  getAppUrl,
  getCallbackPath,
  getProviderSessionToken,
  getRedirectUri,
  getStateCookieName,
  getTempMedia,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveProviderSessionToken,
  saveTempMedia,
  type OAuthProvider,
} from "./oauthHelpers.ts";

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY 환경변수가 설정되지 않았습니다. Settings > Secrets 패널을 확인해 주세요.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 22000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

let cachedAudioAi: GoogleGenAI | null = null;
function getAudioAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY 환경변수가 설정되지 않았습니다. Settings > Secrets 패널을 확인해 주세요.");
  }
  if (!cachedAudioAi) {
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        timeout: 22000,
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedAudioAi;
}

function withPromiseTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`GATEWAY_TIMEOUT: ${label} (${ms}ms)`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function parseModelJson<T = Record<string, unknown>>(rawText: string | undefined): T {
  const cleaned = (rawText ?? "{}")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned || "{}") as T;
}

async function safeParseExternalJson<T = Record<string, unknown>>(
  resp: globalThis.Response,
  serviceLabel: string
): Promise<T> {
  const text = await resp.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `${serviceLabel} 서버가 비정상 응답을 반환했습니다 (HTTP ${resp.status}). 잠시 후 다시 시도해 주세요.`
    );
  }
}

interface ParsedApiError {
  httpStatus: number;
  code: string;
  message: string;
  hint: string;
}

function extractGeminiStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null) {
    const anyErr = err as {
      status?: number;
      code?: number;
      message?: string;
      error?: { code?: number; status?: string; message?: string };
    };
    if (typeof anyErr.status === "number") return anyErr.status;
    if (typeof anyErr.code === "number") return anyErr.code;
    if (typeof anyErr.error?.code === "number") return anyErr.error.code;

    const text = [anyErr.message, anyErr.error?.status, anyErr.error?.message]
      .filter(Boolean)
      .join(" ");

    if (
      text.includes("GATEWAY_TIMEOUT") ||
      text.includes("DEADLINE_EXCEEDED") ||
      text.toLowerCase().includes("timed out")
    ) {
      return 504;
    }
    if (
      text.includes('"code":503') ||
      text.includes("UNAVAILABLE") ||
      text.toLowerCase().includes("high demand")
    ) {
      return 503;
    }
    if (text.includes('"code":429') || text.includes("RESOURCE_EXHAUSTED")) {
      return 429;
    }
    if (text.includes('"code":403') || text.includes("PERMISSION_DENIED")) {
      return 403;
    }
    if (text.includes('"code":400') || text.includes("API_KEY_INVALID")) {
      return 400;
    }
    if (text.includes('"code":404') || text.includes("NOT_FOUND")) {
      return 404;
    }
  }
  return undefined;
}

function parseGeminiError(
  err: unknown,
  context: { usedGrounding?: boolean; stageLabel?: string } = {}
): ParsedApiError {
  const status = extractGeminiStatus(err);
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const stagePrefix = context.stageLabel ? `[${context.stageLabel}] ` : "";

  if (
    status === 504 ||
    rawMessage.includes("GATEWAY_TIMEOUT") ||
    rawMessage.includes("DEADLINE_EXCEEDED")
  ) {
    return {
      httpStatus: 504,
      code: "DEADLINE_EXCEEDED",
      message: `${stagePrefix}Gemini 모델 응답 시간이 지연되어 안전 제한 시간 내에 완료되지 못했습니다 (504).`,
      hint: "모델 서버 응답이 일시적으로 느립니다. 10~20초 후 다시 실행해 주세요.",
    };
  }

  if (
    status === 503 ||
    rawMessage.includes("UNAVAILABLE") ||
    rawMessage.toLowerCase().includes("high demand")
  ) {
    return {
      httpStatus: 503,
      code: "UNAVAILABLE",
      message: `${stagePrefix}Gemini 모델 서버에 일시적으로 요청이 몰려 지연되고 있습니다 (503 UNAVAILABLE).`,
      hint: "자동 재시도 및 경량 모델 전환에도 일시적 혼잡이 발생했습니다. 보통 일시적인 현상이므로 10~30초 후 다시 실행해 주세요.",
    };
  }

  if (status === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
    const hint = context.usedGrounding
      ? "무료 티어 API 키에서는 Google Search 그라운딩이나 분당·일일 요청 한도가 빠르게 소진될 수 있습니다. AI Studio의 Settings > Secrets 패널에서 결제가 활성화된 API 키를 선택하면 할당량이 증가하며, 잠시 후 다시 시도하실 수도 있습니다."
      : "1차 수집과 무관하게 현재 선택된 GEMINI_API_KEY의 무료 티어 분당/일일 요청 한도가 소진되었을 수 있습니다. AI Studio의 Settings > Secrets 패널에서 결제가 활성화된 API 키를 선택하거나 잠시 후 다시 시도해 주세요.";

    return {
      httpStatus: 429,
      code: "RESOURCE_EXHAUSTED",
      message: `${stagePrefix}Gemini API 할당량 또는 요청 한도(429 RESOURCE_EXHAUSTED)를 초과했습니다.`,
      hint,
    };
  }

  if (status === 403 || rawMessage.includes("PERMISSION_DENIED")) {
    return {
      httpStatus: 403,
      code: "PERMISSION_DENIED",
      message: "Gemini API 키 권한이 없거나 유효하지 않습니다 (403 PERMISSION_DENIED).",
      hint: "AI Studio의 Settings > Secrets 패널에서 GEMINI_API_KEY 설정 상태를 확인해 주세요.",
    };
  }

  if (status === 400 && rawMessage.includes("API_KEY_INVALID")) {
    return {
      httpStatus: 400,
      code: "API_KEY_INVALID",
      message: "설정된 Gemini API 키가 올바르지 않습니다 (400 API_KEY_INVALID).",
      hint: "AI Studio의 Settings > Secrets 패널에서 유효한 API 키를 다시 선택해 주세요.",
    };
  }

  if (status === 404 || rawMessage.includes("NOT_FOUND")) {
    return {
      httpStatus: 404,
      code: "NOT_FOUND",
      message: "요청한 Gemini 모델을 찾을 수 없습니다 (404 NOT_FOUND).",
      hint: "모델 이름 설정을 확인한 뒤 다시 시도해 주세요.",
    };
  }

  return {
    httpStatus: 500,
    code: "INTERNAL_ERROR",
    message: rawMessage || "AI 생성 요청 중 오류가 발생했습니다.",
    hint: "잠시 후 다시 시도해 주세요.",
  };
}

let primaryModelCooldownUntil = 0;

async function generateWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  options: { allowLiteFallback?: boolean; timeoutMs?: number } = {}
) {
  let lastError: unknown;
  const startedAt = Date.now();
  const isLiteRequested = String(params.model) === "gemini-3.5-flash-lite";
  const isPrimaryCoolingDown =
    options.allowLiteFallback &&
    !isLiteRequested &&
    Date.now() < primaryModelCooldownUntil;

  if (!isPrimaryCoolingDown && !isLiteRequested) {
    try {
      return await withPromiseTimeout(
        ai.models.generateContent(params),
        options.timeoutMs ?? 18000,
        String(params.model)
      );
    } catch (err) {
      lastError = err;
      const status = extractGeminiStatus(err);
      const isRetryable = status === 429 || status === 503 || status === 504;

      if (!isRetryable) {
        throw err;
      }

      if (options.allowLiteFallback) {
        // Put congested/quota-limited primary model on a 3-minute cooldown
        primaryModelCooldownUntil = Date.now() + 3 * 60 * 1000;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return await withPromiseTimeout(
          ai.models.generateContent(params),
          options.timeoutMs ?? 18000,
          String(params.model)
        );
      }
    }
  }

  // Fast gemini-3.5-flash-lite path (or fallback when primary model is cooling down/slow)
  const fallbackConfig = { ...(params.config ?? {}) };
  delete (fallbackConfig as { thinkingConfig?: unknown }).thinkingConfig;

  if (isLiteRequested) {
    try {
      return await withPromiseTimeout(
        ai.models.generateContent({
          ...params,
          model: "gemini-3.5-flash-lite",
          config: fallbackConfig,
        }),
        options.timeoutMs ?? 15000,
        "gemini-3.5-flash-lite"
      );
    } catch (liteErr) {
      lastError = liteErr;
      const status = extractGeminiStatus(liteErr);
      const isRetryable = status === 429 || status === 503 || status === 504;
      if (!isRetryable) {
        throw liteErr;
      }
    }
  }

  const backoffDelays = [350, 900, 1600];
  for (let attempt = 0; attempt < backoffDelays.length; attempt += 1) {
    if (Date.now() - startedAt > 34000) break;
    await new Promise((resolve) => setTimeout(resolve, backoffDelays[attempt]));
    try {
      return await withPromiseTimeout(
        ai.models.generateContent({
          ...params,
          model: "gemini-3.5-flash-lite",
          config: fallbackConfig,
        }),
        11000,
        `gemini-3.5-flash-lite#${attempt + 1}`
      );
    } catch (fallbackErr) {
      lastError = fallbackErr;
      const status = extractGeminiStatus(fallbackErr);
      const isRetryable = status === 429 || status === 503 || status === 504;
      if (!isRetryable) {
        throw fallbackErr;
      }
    }
  }

  throw lastError;
}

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

// Known Korean apartment sample catalog (used only as explicit fallback when live lookup is unavailable)
interface PropertyRecord {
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
  suggestedAskingPrice: string;
  suggestedHighlightNote: string;
  dataSourceNote?: string;
  roomTypes?: RoomTypeOption[];
  selectedRoomTypeId?: number;
  groundingSources?: Array<{ title: string; uri: string }>;
}

const M2_PER_PYEONG = 3.305785;

function calcExclusivePyeong(m2: number): number {
  return Math.round((m2 / M2_PER_PYEONG) * 10) / 10;
}

function estimateSupplyPyeongFromM2(m2: number): number {
  if (m2 >= 58 && m2 <= 61) return 24;
  if (m2 >= 72 && m2 <= 76) return 30;
  if (m2 >= 78 && m2 <= 81) return 32;
  if (m2 >= 83 && m2 <= 86) return 34;
  if (m2 >= 98 && m2 <= 103) return 39;
  return Math.round((m2 / M2_PER_PYEONG) * 1.32);
}

function estimateExclusiveM2FromSupplyPyeong(supplyPyeong: number): number {
  const table: Record<number, number> = {
    21: 49.9,
    24: 59.92,
    25: 59.98,
    26: 64.5,
    29: 74.2,
    30: 74.85,
    31: 79.34,
    32: 84.5,
    33: 84.8,
    34: 84.96,
    35: 84.98,
    38: 98.5,
    39: 98.95,
    40: 101.42,
    42: 114.8,
    45: 118.5,
  };
  const rounded = Math.round(supplyPyeong);
  if (table[rounded]) return table[rounded];
  return Math.round((supplyPyeong / 1.32) * M2_PER_PYEONG * 100) / 100;
}

interface ParsedAreaRequest {
  exclusiveAreaM2: number;
  exclusiveAreaPyeong: number;
  supplyAreaPyeong: number;
  explicitlySpecified: boolean;
  label: string;
}

function parseRequestedArea(rawAddress: string): ParsedAreaRequest | null {
  // 1) Explicit "전용 24평" / "전용면적 24평"
  const exclPyeongMatch = rawAddress.match(/(?:전용|전용면적)\s*(\d+(?:\.\d+)?)\s*평/);
  if (exclPyeongMatch?.[1]) {
    const exclPyeong = Number.parseFloat(exclPyeongMatch[1]);
    if (Number.isFinite(exclPyeong) && exclPyeong >= 5 && exclPyeong <= 150) {
      const m2 = Math.round(exclPyeong * M2_PER_PYEONG * 100) / 100;
      const supply = estimateSupplyPyeongFromM2(m2);
      return {
        exclusiveAreaM2: m2,
        exclusiveAreaPyeong: Math.round(exclPyeong * 10) / 10,
        supplyAreaPyeong: supply,
        explicitlySpecified: true,
        label: `전용 ${m2}㎡ (전용 ${Math.round(exclPyeong * 10) / 10}평 · 공급 약 ${supply}평형)`,
      };
    }
  }

  // 2) Explicit "59㎡" / "79.34m2"
  const m2Match = rawAddress.match(/(\d+(?:\.\d+)?)\s*(?:㎡|m2|m²|제곱미터)/i);
  if (m2Match?.[1]) {
    const m2 = Number.parseFloat(m2Match[1]);
    if (Number.isFinite(m2) && m2 >= 15 && m2 <= 400) {
      const exclPyeong = calcExclusivePyeong(m2);
      const supply = estimateSupplyPyeongFromM2(m2);
      return {
        exclusiveAreaM2: Math.round(m2 * 100) / 100,
        exclusiveAreaPyeong: exclPyeong,
        supplyAreaPyeong: supply,
        explicitlySpecified: true,
        label: `전용 ${Math.round(m2 * 100) / 100}㎡ (전용 ${exclPyeong}평 · 공급 약 ${supply}평형)`,
      };
    }
  }

  // 3) Standard Korean apartment pyeong e.g. "24평", "24평형", "34평"
  const pyeongMatch = rawAddress.match(/(\d+(?:\.\d+)?)\s*평(?:형)?/);
  if (pyeongMatch?.[1]) {
    const supply = Number.parseFloat(pyeongMatch[1]);
    if (Number.isFinite(supply) && supply >= 10 && supply <= 150) {
      const m2 = estimateExclusiveM2FromSupplyPyeong(supply);
      const exclPyeong = calcExclusivePyeong(m2);
      return {
        exclusiveAreaM2: m2,
        exclusiveAreaPyeong: exclPyeong,
        supplyAreaPyeong: Math.round(supply),
        explicitlySpecified: true,
        label: `공급 ${Math.round(supply)}평형 (전용 ${m2}㎡ · ${exclPyeong}평)`,
      };
    }
  }

  return null;
}

function extractBalancedJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function formatManwonToKorean(manwon: number | null | undefined): string {
  if (typeof manwon !== "number" || !Number.isFinite(manwon) || manwon <= 0) return "";
  const rounded = Math.round(manwon);
  const eok = Math.floor(rounded / 10000);
  const rem = rounded % 10000;
  if (eok > 0 && rem > 0) return `${eok}억 ${rem.toLocaleString("ko-KR")}만원`;
  if (eok > 0) return `${eok}억원`;
  return `${rem.toLocaleString("ko-KR")}만원`;
}

function extractDongHoInfo(
  rawAddress: string,
  explicitDongHo?: string
): { dongHo: string; inferredFloor: number | null; addressWithoutDongHo: string } {
  const combinedSource = explicitDongHo?.trim() || "";
  const dongHoRegex = /(?:^|\s)(\d{1,4}\s*동(?:\s*\d{1,5}\s*호)?|\d{2,5}\s*호)(?=\s|$)/g;
  const matches = Array.from(rawAddress.matchAll(dongHoRegex)).map((m) => m[1].trim());
  const dongHoFromAddr = matches.join(" ").replace(/\s+/g, " ").trim();
  const finalDongHo = combinedSource || dongHoFromAddr;

  let inferredFloor: number | null = null;
  const hoMatch = finalDongHo.match(/(\d{3,4})\s*호/);
  if (hoMatch?.[1]) {
    const hoNum = hoMatch[1];
    const floorPart = Number.parseInt(
      hoNum.length === 3 ? hoNum.slice(0, 1) : hoNum.slice(0, 2),
      10
    );
    if (Number.isFinite(floorPart) && floorPart >= 1 && floorPart <= 99) {
      inferredFloor = floorPart;
    }
  }

  const addressWithoutDongHo = rawAddress
    .replace(dongHoRegex, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { dongHo: finalDongHo, inferredFloor, addressWithoutDongHo };
}

const SHORT_ADMIN_PREFIXES = new Set([
  "서울", "서울시", "부산", "부산시", "대구", "대구시", "인천", "인천시",
  "광주", "광주시", "대전", "대전시", "울산", "울산시", "세종", "세종시",
  "경기", "경기도", "강원", "강원도", "충북", "충청북도", "충남", "충청남도",
  "전북", "전북도", "전남", "전라남도", "경북", "경상북도", "경남", "경상남도",
  "제주", "제주도", "제주시", "서귀포", "서귀포시",
]);

const SHORT_DISTRICT_ALIAS: Record<string, string> = {
  분당: "분당구",
  일산: "일산",
  수지: "수지구",
  영통: "영통구",
  판교: "분당구",
  강남: "강남구",
  서초: "서초구",
  송파: "송파구",
  해운대: "해운대구",
  수성: "수성구",
};

function isRegionToken(token: string): boolean {
  if (SHORT_ADMIN_PREFIXES.has(token)) return true;
  if (token in SHORT_DISTRICT_ALIAS) return true;
  return /(?:특별시|광역시|특별자치시|특별자치도|도|시|군|구|읍|면|리)$/.test(token) ||
    /^[가-힣0-9]+(?:동|동\d+가|로\d+가)$/.test(token);
}

function buildZigbangSearchQueries(addressWithoutDongHo: string): {
  queries: string[];
  regionHints: string[];
  lotHint: string;
  roadHint: string;
  complexHints: string[];
} {
  const cleaned = addressWithoutDongHo
    .replace(/(?:전용|전용면적)?\s*\d+(?:\.\d+)?\s*(?:㎡|m2|m²|제곱미터|평형?)/gi, " ")
    .replace(/[()[\],]/g, " ")
    // Separate attached road+number like 반포대로275 -> 반포대로 275
    .replace(/([가-힣0-9]+(?:대로|로\d*길|로|길))\s*(\d+(?:-\d+)?)/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = cleaned.split(/\s+/).filter(Boolean);

  const regionHints: string[] = [];
  let dongToken = "";
  let guToken = "";
  let roadName = "";
  let roadNum = "";
  let lotToken = "";
  const nonRegionTokens: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (SHORT_ADMIN_PREFIXES.has(t)) {
      regionHints.push(t.replace(/시$/, ""));
      continue;
    }
    if (t in SHORT_DISTRICT_ALIAS) {
      const mapped = SHORT_DISTRICT_ALIAS[t];
      regionHints.push(t, mapped);
      if (!guToken && mapped.endsWith("구")) guToken = mapped;
      continue;
    }
    if (/(?:특별시|광역시|특별자치시|특별자치도|도)$/.test(t)) {
      regionHints.push(t.replace(/(?:특별시|광역시|특별자치시|특별자치도)$/, ""));
      continue;
    }
    if (/(?:시|군|구)$/.test(t)) {
      regionHints.push(t);
      if (/(?:구|군)$/.test(t)) guToken = t;
      else if (!guToken) guToken = t;
      continue;
    }
    if (/^[가-힣0-9]+(?:동|동\d+가|읍|면|리|로\d+가)$/.test(t)) {
      regionHints.push(t);
      // Prefer finer dong/ga token
      if (!dongToken || /(?:동|동\d+가)$/.test(t)) dongToken = t;
      continue;
    }
    if (/^[가-힣0-9]+(?:대로|로\d*길|로|길)$/.test(t)) {
      roadName = t;
      const next = tokens[i + 1];
      if (next && /^\d+(?:-\d+)?$/.test(next)) {
        roadNum = next;
        i += 1;
      }
      continue;
    }
    if (/^\d+(?:-\d+)?$/.test(t)) {
      lotToken = t;
      continue;
    }
    nonRegionTokens.push(t);
  }

  const dongShort = dongToken.replace(/(?:\d+가|동\d*가)$/, "");
  const roadPhrase = roadName ? (roadNum ? `${roadName} ${roadNum}` : roadName) : "";

  const complexPhrase = nonRegionTokens.join(" ").trim();
  const complexNoApt = complexPhrase
    .replace(/\s*(?:아파트|APT|주상복합|맨션|빌리지)$/i, "")
    .trim();
  const complexNoDanji = complexNoApt
    .replace(/\s*(?:제?\d+단지|제?\d+차)$/i, "")
    .trim();
  const complexCollapsed = complexNoApt.replace(/\s+/g, "");

  const complexVariants = Array.from(
    new Set(
      [complexPhrase, complexNoApt, complexNoDanji, complexCollapsed]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );

  const candidates: string[] = [];

  if (complexVariants.length > 0) {
    const primaryComplex = complexNoApt || complexPhrase;
    if (dongToken) candidates.push(`${dongToken} ${primaryComplex}`);
    if (dongShort && dongShort !== dongToken) candidates.push(`${dongShort} ${primaryComplex}`);
    if (guToken) candidates.push(`${guToken} ${primaryComplex}`);
    for (const v of complexVariants) {
      candidates.push(v);
      if (dongToken && v !== primaryComplex) candidates.push(`${dongToken} ${v}`);
    }
  }

  if (dongToken && lotToken) {
    candidates.push(`${dongToken} ${lotToken}`);
  }
  if (roadPhrase) {
    candidates.push(roadPhrase);
    if (guToken) candidates.push(`${guToken} ${roadPhrase}`);
  }
  if (guToken && dongToken && lotToken) {
    candidates.push(`${guToken} ${dongToken} ${lotToken}`);
  }

  return {
    queries: Array.from(new Set(candidates.map((q) => q.trim()).filter((q) => q.length >= 2))),
    regionHints: Array.from(new Set(regionHints.filter(Boolean))),
    lotHint: lotToken,
    roadHint: roadPhrase,
    complexHints: complexVariants,
  };
}

interface ZigbangSearchItem {
  id: number;
  type: string;
  name: string;
  description?: string;
  _source?: {
    local1?: string;
    local2?: string;
    local3?: string;
    address2?: string;
    신주소?: string;
    법정동코드?: string;
    사용승인일?: string;
    household?: number;
    floor?: number;
  };
}

async function lookupZigbangProperty(
  addressWithoutDongHo: string,
  requestedArea: ParsedAreaRequest | null,
  dongHoInfo: { dongHo: string; inferredFloor: number | null }
): Promise<PropertyRecord | null> {
  const { queries, regionHints, lotHint, roadHint, complexHints } =
    buildZigbangSearchQueries(addressWithoutDongHo);
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    Accept: "application/json",
  };

  let chosenApt: ZigbangSearchItem | null = null;
  let bestScore = -1;

  for (const q of queries.slice(0, 7)) {
    try {
      const resp = await fetch(
        `https://apis.zigbang.com/v2/search?leaseYn=N&q=${encodeURIComponent(q)}`,
        { headers, signal: AbortSignal.timeout(3500) }
      );
      if (!resp.ok) continue;
      const json = (await resp.json()) as { items?: ZigbangSearchItem[] };
      const apts = (json.items ?? []).filter((item) => item.type === "apartment");
      if (apts.length === 0) continue;

      const scored = apts
        .map((apt) => {
          const loc = [
            apt.description || "",
            apt._source?.local1 || "",
            apt._source?.local2 || "",
            apt._source?.local3 || "",
            apt._source?.신주소 || "",
          ].join(" ");
          const aptNameCompact = (apt.name || "").replace(/\s+/g, "").toLowerCase();
          let score = 0;

          for (const hint of regionHints) {
            const cleanHint = hint.replace(/(?:특별시|광역시|특별자치시|특별자치도)$/, "");
            if (cleanHint && loc.includes(cleanHint)) score += 3;
          }
          if (lotHint && apt._source?.address2 === lotHint) score += 6;
          if (roadHint && (apt._source?.신주소 || "").includes(roadHint)) score += 6;
          for (const ch of complexHints) {
            const chCompact = ch.replace(/\s+/g, "").toLowerCase();
            if (!chCompact) continue;
            if (aptNameCompact === chCompact) score += 8;
            else if (aptNameCompact.includes(chCompact) || chCompact.includes(aptNameCompact)) score += 4;
          }
          return { apt, score };
        })
        .sort((a, b) => b.score - a.score);

      const top = scored[0];
      if (!top) continue;

      if (top.score > bestScore) {
        chosenApt = top.apt;
        bestScore = top.score;
      }

      // Stop immediately when region/lot/complex strongly matches
      const hasRegionMatch =
        regionHints.length === 0 ||
        regionHints.some((hint) => {
          const cleanHint = hint.replace(/(?:특별시|광역시|특별자치시|특별자치도)$/, "");
          const loc = [
            top.apt.description || "",
            top.apt._source?.local1 || "",
            top.apt._source?.local2 || "",
            top.apt._source?.local3 || "",
          ].join(" ");
          return Boolean(cleanHint && loc.includes(cleanHint));
        });

      if (hasRegionMatch && top.score >= 3) {
        chosenApt = top.apt;
        break;
      }
    } catch {
      // Try next query candidate
    }
  }

  if (!chosenApt) return null;

  const [detailResp, typesResp] = await Promise.all([
    fetch(`https://apis.zigbang.com/v2/danjis/${chosenApt.id}`, {
      headers,
      signal: AbortSignal.timeout(4500),
    }).catch(() => null),
    fetch(`https://apis.zigbang.com/apt/danjis/${chosenApt.id}/room_types`, {
      headers,
      signal: AbortSignal.timeout(4500),
    }).catch(() => null),
  ]);

  const detail =
    detailResp && detailResp.ok
      ? ((await detailResp.json()) as {
          id?: number;
          name?: string;
          local1?: string;
          local2?: string;
          local3?: string;
          bunji?: string;
          roadAddress?: string;
          bcode?: string;
          사용승인일?: string;
          총세대수?: number;
          최고층수?: number;
          최저층수?: number;
          가구당주차대수?: number;
          총주차대수?: number;
          난방방식?: string;
        })
      : null;

  const typesJson =
    typesResp && typesResp.ok
      ? ((await typesResp.json()) as {
          minSalesPrice?: number;
          maxSalesPrice?: number;
          room_types?: Array<{
            id: number;
            총세대수?: number;
            공급면적?: { m2?: number; p?: number };
            전용면적?: { m2?: number; p?: number };
            room_type_title?: { m2?: string; p?: string };
            방?: number;
            욕실?: number;
            sales_price?: { min?: number | null; max?: number | null; avg?: number | null };
            rent_price?: { min?: number | null; max?: number | null; avg?: number | null };
          }>;
        })
      : null;

  const roomTypes: RoomTypeOption[] = (typesJson?.room_types ?? [])
    .filter((rt) => Number(rt.전용면적?.m2) > 0)
    .map((rt) => {
      const exclM2 = Math.round(Number(rt.전용면적?.m2 ?? 0) * 100) / 100;
      const exclP =
        Number(rt.전용면적?.p) > 0
          ? Math.round(Number(rt.전용면적?.p) * 10) / 10
          : calcExclusivePyeong(exclM2);
      const supM2 = Math.round(Number(rt.공급면적?.m2 ?? 0) * 100) / 100;
      const supP =
        Number(rt.공급면적?.p) > 0
          ? Math.round(Number(rt.공급면적?.p))
          : estimateSupplyPyeongFromM2(exclM2);
      const saleManwon =
        rt.sales_price?.min ?? rt.sales_price?.avg ?? rt.sales_price?.max ?? null;
      const rentManwon =
        rt.rent_price?.min ?? rt.rent_price?.avg ?? rt.rent_price?.max ?? null;

      return {
        id: rt.id,
        title: String(rt.room_type_title?.p || `${supP}평형`),
        exclusiveAreaM2: exclM2,
        exclusiveAreaPyeong: exclP,
        supplyAreaM2: supM2,
        supplyAreaPyeong: supP,
        salePriceManwon: typeof saleManwon === "number" && saleManwon > 0 ? saleManwon : null,
        salePriceText: formatManwonToKorean(saleManwon),
        rentPriceManwon: typeof rentManwon === "number" && rentManwon > 0 ? rentManwon : null,
        rentPriceText: formatManwonToKorean(rentManwon),
        rooms: typeof rt.방 === "number" ? rt.방 : null,
        bathrooms: typeof rt.욕실 === "number" ? rt.욕실 : null,
        households: typeof rt.총세대수 === "number" ? rt.총세대수 : null,
      };
    });

  // Select best matching room type
  let selectedType: RoomTypeOption | undefined;
  if (roomTypes.length > 0) {
    if (requestedArea) {
      const wantsExclMatch =
        /전용|㎡|m2|m²|제곱미터/i.test(addressWithoutDongHo) ||
        requestedArea.label.startsWith("전용 ");
      selectedType = [...roomTypes].sort((a, b) => {
        const diffA = wantsExclMatch
          ? Math.abs(a.exclusiveAreaM2 - requestedArea.exclusiveAreaM2)
          : Math.abs(a.supplyAreaPyeong - requestedArea.supplyAreaPyeong);
        const diffB = wantsExclMatch
          ? Math.abs(b.exclusiveAreaM2 - requestedArea.exclusiveAreaM2)
          : Math.abs(b.supplyAreaPyeong - requestedArea.supplyAreaPyeong);
        return diffA - diffB;
      })[0];
    } else {
      selectedType =
        [...roomTypes]
          .filter((r) => r.salePriceManwon !== null)
          .sort((a, b) => (b.households ?? 0) - (a.households ?? 0))[0] ?? roomTypes[0];
    }
  }

  const complexName = detail?.name || chosenApt.name;
  const local1 = detail?.local1 || chosenApt._source?.local1 || "";
  const local2 = detail?.local2 || chosenApt._source?.local2 || "";
  const local3 = detail?.local3 || chosenApt._source?.local3 || "";
  const bunji = detail?.bunji || chosenApt._source?.address2 || "";
  const bcode = detail?.bcode || chosenApt._source?.법정동코드 || "";
  const [rawBun, rawJi] = bunji.split("-");

  const approvalRaw = String(detail?.사용승인일 || chosenApt._source?.사용승인일 || "");
  const buildYear =
    approvalRaw.length >= 4 && /^\d{4}/.test(approvalRaw)
      ? Number.parseInt(approvalRaw.slice(0, 4), 10)
      : 0;
  const totalHouseholds =
    Number(detail?.총세대수 ?? chosenApt._source?.household ?? 0) || 0;
  const parkingCount = Number(detail?.총주차대수 ?? 0) || 0;
  const perUnitParking = Number(detail?.가구당주차대수 ?? 0);
  const parkingRatio =
    perUnitParking > 0
      ? `${perUnitParking.toFixed(2)}대`
      : parkingCount > 0 && totalHouseholds > 0
      ? `${(parkingCount / totalHouseholds).toFixed(2)}대`
      : "확인 필요";

  const maxFloor = Number(detail?.최고층수 ?? chosenApt._source?.floor ?? 0);
  const floorInfo = dongHoInfo.dongHo
    ? dongHoInfo.inferredFloor
      ? `${dongHoInfo.dongHo} (${dongHoInfo.inferredFloor}층${maxFloor > 0 ? ` / 최고 ${maxFloor}층` : ""})`
      : `${dongHoInfo.dongHo}${maxFloor > 0 ? ` (최고 ${maxFloor}층)` : ""}`
    : maxFloor > 0
    ? `최고 ${maxFloor}층`
    : "층수 직접 입력";

  const minRange = formatManwonToKorean(typesJson?.minSalesPrice);
  const maxRange = formatManwonToKorean(typesJson?.maxSalesPrice);
  const askingPriceRange =
    minRange && maxRange
      ? minRange === maxRange
        ? minRange
        : `${minRange} ~ ${maxRange}`
      : minRange || maxRange || "";

  const chosenSalePrice = selectedType?.salePriceText || minRange || "";
  const finalM2 =
    selectedType?.exclusiveAreaM2 ?? requestedArea?.exclusiveAreaM2 ?? 59.92;
  const finalExclPyeong =
    selectedType?.exclusiveAreaPyeong ??
    requestedArea?.exclusiveAreaPyeong ??
    calcExclusivePyeong(finalM2);
  const finalSupplyPyeong =
    selectedType?.supplyAreaPyeong ??
    requestedArea?.supplyAreaPyeong ??
    estimateSupplyPyeongFromM2(finalM2);

  const normalizedAddress = `${[local1, local2, local3, bunji].filter(Boolean).join(" ")} (${complexName})${
    dongHoInfo.dongHo ? ` ${dongHoInfo.dongHo}` : ""
  }`;

  return {
    normalizedAddress,
    lawdCd: bcode.length >= 5 ? bcode.slice(0, 5) : "조회 완료",
    sigunguCd: bcode.length >= 5 ? bcode.slice(0, 5) : "-",
    bjdongCd: bcode.length >= 10 ? bcode.slice(5, 10) : "-",
    bun: rawBun ? rawBun.padStart(4, "0") : "-",
    ji: rawJi ? rawJi.padStart(4, "0") : "0000",
    complexName,
    dongHo: dongHoInfo.dongHo || undefined,
    buildYear,
    totalHouseholds,
    parkingCount,
    parkingRatio,
    exclusiveAreaM2: finalM2,
    exclusiveAreaPyeong: finalExclPyeong,
    supplyAreaPyeong: finalSupplyPyeong,
    recentTradePrice:
      chosenSalePrice || "실시간 평형 시세 미제공 (네이버 부동산에서 직접 확인)",
    recentTradeDate: "실시간 단지 기준",
    askingPriceRange,
    floorInfo,
    heatingType: detail?.난방방식 || "지역난방",
    suggestedAskingPrice: chosenSalePrice,
    suggestedHighlightNote: `${complexName}${dongHoInfo.dongHo ? ` ${dongHoInfo.dongHo}` : ""} · ${
      selectedType ? `${selectedType.title}타입 ` : ""
    }전용 ${finalM2}㎡(전용 ${finalExclPyeong}평 · 공급 ${finalSupplyPyeong}평형), ${floorInfo}${
      totalHouseholds > 0 ? `, ${totalHouseholds.toLocaleString()}세대` : ""
    }`,
    dataSourceNote:
      "실시간 아파트 단지·평형별 시세(직방 공개 단지 DB) 조회 결과입니다. 네이버 부동산 실시간 개별 호가와는 세대/층/수리 상태에 따라 차이가 있을 수 있어 아래 평형 선택 및 호가 수정이 가능합니다.",
    roomTypes,
    selectedRoomTypeId: selectedType?.id,
    groundingSources: [
      {
        title: `직방 ${complexName} 단지정보`,
        uri: `https://www.zigbang.com/home/apt/danjis/${chosenApt.id}`,
      },
      {
        title: `네이버 부동산 ${complexName} 검색`,
        uri: `https://m.land.naver.com/search/result/${encodeURIComponent(complexName)}`,
      },
    ],
  };
}

const KNOWN_PROPERTIES: PropertyRecord[] = [
  {
    normalizedAddress: "서울특별시 서초구 반포동 18-1 (래미안 원베일리)",
    lawdCd: "11650",
    sigunguCd: "11650",
    bjdongCd: "10700",
    bun: "0018",
    ji: "0001",
    complexName: "래미안 원베일리",
    buildYear: 2023,
    totalHouseholds: 2990,
    parkingCount: 5365,
    parkingRatio: "1.79대",
    exclusiveAreaM2: 84.96,
    supplyAreaPyeong: 34,
    recentTradePrice: "42억 5,000만원",
    recentTradeDate: "2026-11-18",
    floorInfo: "24층 / 최고 35층",
    heatingType: "지역난방",
    suggestedAskingPrice: "41억 8,000만원",
    suggestedHighlightNote: "한강 파노라마 뷰 로열층, 즉시 입주 협의 가능, 세대당 주차 1.79대",
  },
  {
    normalizedAddress: "서울특별시 강남구 대치동 511 (래미안 대치팰리스)",
    lawdCd: "11680",
    sigunguCd: "11680",
    bjdongCd: "10600",
    bun: "0511",
    ji: "0000",
    complexName: "래미안 대치팰리스 1단지",
    buildYear: 2015,
    totalHouseholds: 1608,
    parkingCount: 3023,
    parkingRatio: "1.88대",
    exclusiveAreaM2: 84.97,
    supplyAreaPyeong: 34,
    recentTradePrice: "36억 8,000만원",
    recentTradeDate: "2026-11-26",
    floorInfo: "17층 / 최고 35층",
    heatingType: "지역난방",
    suggestedAskingPrice: "36억 2,000만원",
    suggestedHighlightNote: "대치동 학군 도보권 남향 판상형 로열층, 세대당 주차 1.88대",
  },
  {
    normalizedAddress: "서울특별시 송파구 잠실동 19 (잠실엘스)",
    lawdCd: "11710",
    sigunguCd: "11710",
    bjdongCd: "10100",
    bun: "0019",
    ji: "0000",
    complexName: "잠실엘스",
    buildYear: 2008,
    totalHouseholds: 5678,
    parkingCount: 7020,
    parkingRatio: "1.24대",
    exclusiveAreaM2: 84.8,
    supplyAreaPyeong: 33,
    recentTradePrice: "27억 4,000만원",
    recentTradeDate: "2026-12-01",
    floorInfo: "15층 / 최고 34층",
    heatingType: "지역난방",
    suggestedAskingPrice: "26억 9,000만원",
    suggestedHighlightNote: "잠실새내역 초역세권 5,678세대 대단지, 한강공원 도보 이용 가능",
  },
  {
    normalizedAddress: "경기도 성남시 분당구 백현동 542 (판교 푸르지오 그랑블)",
    lawdCd: "41135",
    sigunguCd: "41135",
    bjdongCd: "11000",
    bun: "0542",
    ji: "0000",
    complexName: "판교 푸르지오 그랑블",
    buildYear: 2011,
    totalHouseholds: 948,
    parkingCount: 2218,
    parkingRatio: "2.34대",
    exclusiveAreaM2: 98.95,
    supplyAreaPyeong: 39,
    recentTradePrice: "31억 2,000만원",
    recentTradeDate: "2026-11-29",
    floorInfo: "19층 / 최고 25층",
    heatingType: "지역난방",
    suggestedAskingPrice: "30억 5,000만원",
    suggestedHighlightNote: "판교역·현대백화점 도보권 대형 평형, 세대당 주차 2.34대",
  },
  {
    normalizedAddress: "서울특별시 마포구 아현동 777 (마포래미안푸르지오)",
    lawdCd: "11440",
    sigunguCd: "11440",
    bjdongCd: "10100",
    bun: "0777",
    ji: "0000",
    complexName: "마포래미안푸르지오",
    buildYear: 2014,
    totalHouseholds: 3885,
    parkingCount: 4724,
    parkingRatio: "1.22대",
    exclusiveAreaM2: 84.59,
    supplyAreaPyeong: 34,
    recentTradePrice: "20억 3,000만원",
    recentTradeDate: "2026-12-02",
    floorInfo: "12층 / 최고 30층",
    heatingType: "개별난방",
    suggestedAskingPrice: "19억 8,000만원",
    suggestedHighlightNote: "애오개·아현역 더블 역세권 3,885세대 대단지, 즉시 입주 협의 가능",
  },
];

export function createApiApp(): express.Express {
  const app = express();
  // Trust Nginx reverse proxy so X-Forwarded-Proto: https allows Secure + SameSite=None cookies
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 },
  });

  const BASE_SESSION_COOKIE = {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    path: "/",
  };

  function getStateCookieOptions(provider: OAuthProvider) {
    return {
      httpOnly: true,
      secure: true,
      sameSite: "none" as const,
      path: getCallbackPath(provider),
    };
  }

  function getOrCreateSessionId(req: express.Request): string {
    const existing = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (existing && /^[a-f0-9]{32,128}$/.test(existing)) {
      return existing;
    }
    return crypto.randomBytes(32).toString("hex");
  }

  interface RssArticle {
    keyword: string;
    title: string;
    description: string;
    pubDate: string;
    link: string;
    source?: string;
  }

  type RssCollectResult =
    | { ok: true; articles: RssArticle[]; fromCache?: boolean }
    | { ok: false; reasonCode: string; reason: string };

  const RSS_CACHE_TTL_MS = 5 * 60 * 1000;
  const rssCache = new Map<string, { expiresAt: number; articles: RssArticle[] }>();

  function decodeXmlEntities(raw: string): string {
    return raw
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#0?39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      });
  }

  function stripHtmlTags(raw: string): string {
    const firstPass = decodeXmlEntities(raw);
    return decodeXmlEntities(firstPass)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function extractXmlTag(block: string, tagName: string): string {
    const regex = new RegExp(`<${tagName}(?:\\s+[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i");
    const match = block.match(regex);
    return match ? match[1].trim() : "";
  }

  function parseGoogleNewsRssItems(xml: string, keyword: string, limit: number): RssArticle[] {
    const items: RssArticle[] = [];
    const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let match: RegExpExecArray | null;

    while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
      const block = match[1];
      const rawTitle = extractXmlTag(block, "title");
      const rawLink = decodeXmlEntities(extractXmlTag(block, "link")).trim();
      const rawPubDate = stripHtmlTags(extractXmlTag(block, "pubDate"));
      const rawDesc = extractXmlTag(block, "description");
      const rawSource = stripHtmlTags(extractXmlTag(block, "source"));

      if (!rawLink || (!rawLink.startsWith("https://") && !rawLink.startsWith("http://"))) {
        continue;
      }

      const title = stripHtmlTags(rawTitle);
      if (!title) continue;

      let description = stripHtmlTags(rawDesc);
      if (!description || description === title) {
        description = rawSource ? `${rawSource} 보도 · ${title}` : title;
      }
      if (description.length > 160) {
        description = `${description.slice(0, 157)}...`;
      }

      items.push({
        keyword,
        title,
        description,
        pubDate: rawPubDate,
        link: rawLink,
        source: rawSource || undefined,
      });
    }

    return items;
  }

  async function collectGoogleNewsRssArticles(
    keywords: string[],
    perKeyword = 3
  ): Promise<RssCollectResult> {
    const cacheKey = `${perKeyword}:${[...keywords].map((k) => k.trim()).sort().join("|")}`;
    const cached = rssCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, articles: cached.articles, fromCache: true };
    }

    const collected: RssArticle[] = [];
    const seenLinks = new Set<string>();
    const seenTitles = new Set<string>();
    let lastErrorReason = "";

    const perKeywordResults = await Promise.allSettled(
      keywords.map(async (kw) => {
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
          kw
        )}&hl=ko&gl=KR&ceid=KR:ko`;

        const resp = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; PropFlowBot/1.0)",
            Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
          },
          signal: AbortSignal.timeout(2800),
        });

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }

        const xmlText = await resp.text();
        return parseGoogleNewsRssItems(xmlText, kw, perKeyword + 2);
      })
    );

    for (const outcome of perKeywordResults) {
      if (outcome.status === "rejected") {
        lastErrorReason =
          outcome.reason instanceof Error ? outcome.reason.message : "network error";
        continue;
      }

      let addedForKeyword = 0;
      for (const item of outcome.value) {
        if (addedForKeyword >= perKeyword) break;
        if (seenLinks.has(item.link) || seenTitles.has(item.title)) continue;
        seenLinks.add(item.link);
        seenTitles.add(item.title);
        collected.push(item);
        addedForKeyword += 1;
      }
    }

    if (collected.length === 0) {
      return {
        ok: false,
        reasonCode: lastErrorReason ? "RSS_FETCH_ERROR" : "RSS_EMPTY",
        reason: lastErrorReason
          ? `Google 뉴스 RSS 수집 오류(${lastErrorReason})로 Gemini Google Search 그라운딩으로 자동 전환했습니다.`
          : "Google 뉴스 RSS 검색 결과가 0건이어서 Gemini Google Search 그라운딩으로 자동 전환했습니다.",
      };
    }

    rssCache.set(cacheKey, {
      expiresAt: Date.now() + RSS_CACHE_TTL_MS,
      articles: collected,
    });

    return { ok: true, articles: collected, fromCache: false };
  }

  // Pipeline 1: Hybrid News Collection (Keyless Google News RSS Primary -> Gemini Search Grounding Fallback) -> SEO HTML
  app.post("/api/pipeline1/generate", async (req, res) => {
    const pipelineStartedAt = Date.now();
    let collectionMode: "rss_primary" | "gemini_grounding_fallback" = "rss_primary";
    let fallbackReason: string | undefined;
    let collectedArticles: RssArticle[] = [];
    const groundingSources: Array<{ title: string; uri: string }> = [];
    let currentStage: "stage1_rss" | "stage2_grounding" | "stage2_html" = "stage1_rss";
    let rssCacheHit = false;

    try {
      const {
        keywords = ["부동산 정책", "아파트 분양", "기준금리"],
        tone = "전문적이면서 실수요자가 이해하기 쉬운 아침 브리핑 톤",
        publishDate,
        speedMode = "fast",
      } = req.body ?? {};
      const isFastMode = speedMode !== "quality";
      const targetModel = isFastMode ? "gemini-3.5-flash-lite" : "gemini-4-hydrogen";

      const cleanKeywords: string[] = Array.isArray(keywords)
        ? keywords.map((k: unknown) => String(k ?? "").trim()).filter(Boolean).slice(0, 6)
        : [];

      if (cleanKeywords.length === 0) {
        res.status(400).json({ error: "최소 1개 이상의 검색 키워드를 입력해 주세요." });
        return;
      }

      const ai = getAiClient();
      const targetDate =
        typeof publishDate === "string" && publishDate.trim()
          ? publishDate
          : new Date().toISOString().slice(0, 10);

      // Step 1: Try Keyless Google News RSS first (free, cached 5m, 3 articles/keyword for fast LLM turnaround)
      let researchBrief = "";

      const rssResult = await collectGoogleNewsRssArticles(cleanKeywords, 3).catch((err) => ({
        ok: false as const,
        reasonCode: "RSS_NETWORK_ERROR",
        reason: `Google 뉴스 RSS 연결 오류(${err instanceof Error ? err.message : "unknown"})로 Gemini Google Search 그라운딩으로 자동 전환했습니다.`,
      }));

      if (rssResult.ok) {
        rssCacheHit = Boolean(rssResult.fromCache);
        collectedArticles = rssResult.articles;
        researchBrief = rssResult.articles
          .slice(0, 12)
          .map(
            (a, idx) =>
              `[${idx + 1}] (${a.keyword}${a.source ? ` · ${a.source}` : ""}) ${a.title} | ${a.pubDate} | ${a.description}`
          )
          .join("\n");

        for (const a of rssResult.articles) {
          groundingSources.push({
            title: `[${a.keyword}] ${a.title}`,
            uri: a.link,
          });
        }
      } else {
        collectionMode = "gemini_grounding_fallback";
        fallbackReason = rssResult.reason;
        currentStage = "stage2_grounding";

        const searchPrompt = `
기준 날짜: ${targetDate} (최근 대한민국 부동산 최신 뉴스 우선)
검색 키워드: ${cleanKeywords.join(", ")}

각 키워드별로 대한민국 최신 부동산 뉴스 핵심 기사 2~3건씩만 Google 검색으로 찾아 언론사·보도일·핵심 수치를 간결하게 정리하세요.
`;

        const groundedResponse = await generateWithRetry(
          ai,
          {
            model: targetModel,
            contents: searchPrompt,
            config: {
              tools: [{ googleSearch: {} }],
              ...(isFastMode ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            },
          },
          { allowLiteFallback: true, timeoutMs: isFastMode ? 14000 : 20000 }
        );

        researchBrief = (groundedResponse.text ?? "").trim();
        const rawChunks =
          groundedResponse.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const seenUris = new Set<string>();

        for (const chunk of rawChunks) {
          const web = chunk?.web;
          if (web?.uri && !seenUris.has(web.uri)) {
            seenUris.add(web.uri);
            groundingSources.push({
              title: web.title || web.uri,
              uri: web.uri,
            });
          }
        }
      }

      // Step 2: Deduplicate overlapping stories and produce crisp structured SEO HTML
      currentStage = "stage2_html";
      const sourceLabel =
        collectionMode === "rss_primary"
          ? "Google 뉴스 RSS(키 불필요 · 1차 무료 수집)"
          : "Gemini Google Search Grounding(2차 자동 폴백)";

      const formatPrompt = `
당신은 대한민국 부동산 전문 에디터입니다.
아래는 ${sourceLabel}로 수집한 최신 부동산 뉴스 브리프입니다.

요구사항:
1. 중복 기사를 식별·병합해 deduplicationReport에 간결히 기록하세요(mergedNotes는 핵심 3~4건).
2. '${cleanKeywords.join("', '")}' 축으로 읽기 쉬운 시맨틱 HTML 브리핑(htmlContent)을 작성하세요.
3. 분량은 핵심 이슈 3~4개 중심, 전체 1,200~1,800자 내외로 간결하고 밀도 있게 작성하고, 하단에 '오늘의 실수요자·투자자 체크포인트' 요약 <table> 1개를 포함하세요.
4. HTML은 <h2>, <h3>, <p>, <ul>, <li>, <blockquote>, <table>, <strong>만 사용하고 <script>, <style>, <iframe>은 절대 포함하지 마세요.
5. 작성 톤: ${tone} / 발행 기준 시각: ${targetDate} 08:30 KST

[수집된 뉴스 브리프]
${researchBrief}
`;

      const structuredResponse = await generateWithRetry(
        ai,
        {
          model: targetModel,
          contents: formatPrompt,
          config: {
            systemInstruction:
              "항상 한국어로 응답하고, 지정된 JSON 스키마를 정확히 준수하세요. 허위 수치나 확정적 투자 권유 문구는 배제하고 객관적 팩트와 실무적 시사점만 간결히 제공하세요.",
            ...(isFastMode ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                seoTitle: { type: Type.STRING, description: "클릭률과 SEO를 고려한 브리핑 제목 (45자 이내)" },
                slug: { type: Type.STRING, description: "영문/하이픈 기반 URL 슬러그" },
                metaDescription: { type: Type.STRING, description: "검색엔진 메타 설명 (140자 이내)" },
                tags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: "핵심 키워드 태그 5~7개",
                },
                deduplicationReport: {
                  type: Type.OBJECT,
                  properties: {
                    inputCount: { type: Type.INTEGER },
                    uniqueTopicCount: { type: Type.INTEGER },
                    mergedNotes: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: "중복 제거 및 병합 처리 내역",
                    },
                  },
                  required: ["inputCount", "uniqueTopicCount", "mergedNotes"],
                },
                slackSummaryBullets: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: "HITL 승인 알림(텔레그램/슬랙)에 표시할 3줄 핵심 요약",
                },
                htmlContent: {
                  type: Type.STRING,
                  description: "배포 및 아카이빙 가능한 시맨틱 HTML 본문",
                },
              },
              required: [
                "seoTitle",
                "slug",
                "metaDescription",
                "tags",
                "deduplicationReport",
                "slackSummaryBullets",
                "htmlContent",
              ],
            },
          },
        },
        { allowLiteFallback: true, timeoutMs: isFastMode ? 15000 : 20000 }
      );

      const parsed = parseModelJson<Record<string, unknown>>(structuredResponse.text);
      res.json({
        ...parsed,
        collectionMode,
        fallbackReason,
        collectedArticles,
        groundingSources,
        scheduledAt: `${targetDate}T08:30:00+09:00`,
        elapsedMs: Date.now() - pipelineStartedAt,
        speedMode: isFastMode ? "fast" : "quality",
        modelUsed: targetModel,
        rssCacheHit,
      });
    } catch (error) {
      console.error("Pipeline 1 generation failed:", error);
      const stageLabel =
        currentStage === "stage2_grounding"
          ? "2차 Gemini Google Search 그라운딩"
          : collectionMode === "rss_primary"
          ? "1차 Google 뉴스 RSS 수집 완료 → 2단계 Gemini HTML 생성"
          : "2차 Gemini HTML 생성";
      const parsedErr = parseGeminiError(error, {
        usedGrounding: currentStage === "stage2_grounding",
        stageLabel,
      });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        hint: parsedErr.hint,
        stageFailed: currentStage,
        collectionMode,
        fallbackReason,
        collectedArticles,
        groundingSources,
      });
    }
  });

  const GEOHASH_BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
  function encodeGeohash(lat: number, lng: number, precision = 5): string {
    let latMin = -90;
    let latMax = 90;
    let lngMin = -180;
    let lngMax = 180;
    let isEven = true;
    let bit = 0;
    let ch = 0;
    let hash = "";
    while (hash.length < precision) {
      if (isEven) {
        const mid = (lngMin + lngMax) / 2;
        if (lng >= mid) {
          ch = (ch << 1) | 1;
          lngMin = mid;
        } else {
          ch = ch << 1;
          lngMax = mid;
        }
      } else {
        const mid = (latMin + latMax) / 2;
        if (lat >= mid) {
          ch = (ch << 1) | 1;
          latMin = mid;
        } else {
          ch = ch << 1;
          latMax = mid;
        }
      }
      isEven = !isEven;
      bit += 1;
      if (bit === 5) {
        hash += GEOHASH_BASE32[ch];
        bit = 0;
        ch = 0;
      }
    }
    return hash;
  }

  function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  function normalizeZigbangImageUrl(url?: string | null): string {
    const trimmed = String(url ?? "").trim();
    if (!trimmed) return "";
    if (trimmed.includes("ic.zigbang.com") && !trimmed.includes("?")) {
      return `${trimmed}?w=800&h=600&q=70&a=1`;
    }
    return trimmed;
  }

  function matchesAreaBand(exclusiveM2: number, areaBand: string): boolean {
    if (!areaBand || areaBand === "전체") return true;
    if (!Number.isFinite(exclusiveM2) || exclusiveM2 <= 0) return false;
    if (areaBand === "10") return exclusiveM2 < 50;
    if (areaBand === "20") return exclusiveM2 >= 50 && exclusiveM2 < 70;
    if (areaBand === "30") return exclusiveM2 >= 70 && exclusiveM2 < 90;
    if (areaBand === "40") return exclusiveM2 >= 90 && exclusiveM2 < 115;
    if (areaBand === "50") return exclusiveM2 >= 115;
    return true;
  }

  function matchesRoomFilter(rooms: number | null, roomsFilter: string): boolean {
    if (!roomsFilter || roomsFilter === "전체") return true;
    if (rooms === null || !Number.isFinite(rooms)) return true;
    if (roomsFilter === "1") return rooms === 1;
    if (roomsFilter === "2") return rooms === 2;
    if (roomsFilter === "3") return rooms === 3;
    if (roomsFilter === "4+") return rooms >= 4;
    return true;
  }

  function buildNaverLandSearchUrl(params: {
    keyword: string;
    propertyType: string;
    tradeType: string;
    lat?: number;
    lng?: number;
  }): { desktopUrl: string; mobileUrl: string } {
    const rletMap: Record<string, string> = {
      전체: "APT:OPST:VL:DDDGG:OR:SG",
      아파트: "APT",
      오피스텔: "OPST",
      "빌라·연립": "VL",
      "원룸·투룸": "OR",
      "단독·다가구": "DDDGG",
      "상가·업무": "SG",
    };
    const tradMap: Record<string, string> = {
      전체: "A1:B1:B2",
      매매: "A1",
      전세: "B1",
      월세: "B2",
    };
    const rlet = rletMap[params.propertyType] || "APT:OPST:VL";
    const trad = tradMap[params.tradeType] || "A1:B1:B2";
    const mobileUrl = `https://m.land.naver.com/search/result/${encodeURIComponent(
      params.keyword || "서울 아파트"
    )}`;
    if (typeof params.lat === "number" && typeof params.lng === "number") {
      const desktopUrl = `https://new.land.naver.com/complexes?ms=${params.lat},${params.lng},16&a=${rlet}&b=${trad}&e=RETAIL`;
      return { desktopUrl, mobileUrl };
    }
    return { desktopUrl: mobileUrl, mobileUrl };
  }

  // Property Search (Naver Real Estate Grounding + Real-time Complex/Photo/Listing/Station Lookup)
  app.post("/api/property/search", async (req, res) => {
    const startedAt = Date.now();
    try {
      const body = req.body ?? {};
      const region = String(body.region ?? "").trim();
      const propertyType = String(body.propertyType ?? "전체").trim() || "전체";
      const tradeType = String(body.tradeType ?? "전체").trim() || "전체";
      const minPriceEok =
        body.minPriceEok !== null && body.minPriceEok !== undefined && body.minPriceEok !== ""
          ? Number(body.minPriceEok)
          : null;
      const maxPriceEok =
        body.maxPriceEok !== null && body.maxPriceEok !== undefined && body.maxPriceEok !== ""
          ? Number(body.maxPriceEok)
          : null;
      const areaBand = String(body.areaBand ?? "전체").trim() || "전체";
      const roomsFilter = String(body.rooms ?? "전체").trim() || "전체";
      const conditions: string[] = Array.isArray(body.conditions)
        ? body.conditions.map((c: unknown) => String(c ?? "").trim()).filter(Boolean)
        : [];
      const complexName = String(body.complexName ?? "").trim();
      const station = String(body.station ?? "").trim();
      const stationWalkMinutes =
        body.stationWalkMinutes !== null &&
        body.stationWalkMinutes !== undefined &&
        body.stationWalkMinutes !== ""
          ? Number(body.stationWalkMinutes)
          : null;

      if (!region && !complexName && !station) {
        res.status(400).json({
          error: "지역, 단지명 또는 역세권(지하철역) 중 최소 1개 이상 입력해 주세요.",
        });
        return;
      }

      const zbHeaders = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "application/json",
      };

      const minPriceManwon =
        minPriceEok !== null && Number.isFinite(minPriceEok) && minPriceEok >= 0
          ? minPriceEok * 10000
          : null;
      const maxPriceManwon =
        maxPriceEok !== null && Number.isFinite(maxPriceEok) && maxPriceEok > 0
          ? maxPriceEok * 10000
          : null;

      type ZbSearchRaw = {
        id: number;
        type: string;
        name: string;
        hint?: string;
        description?: string;
        lat?: number;
        lng?: number;
        _source?: {
          local1?: string;
          local2?: string;
          local3?: string;
          address2?: string;
          사용승인일?: string;
          household?: number;
        };
      };

      const fetchZbSearch = async (q: string): Promise<ZbSearchRaw[]> => {
        if (!q.trim()) return [];
        try {
          const resp = await fetch(
            `https://apis.zigbang.com/v2/search?leaseYn=N&q=${encodeURIComponent(q.trim())}`,
            { headers: zbHeaders, signal: AbortSignal.timeout(3500) }
          );
          if (!resp.ok) return [];
          const json = (await resp.json()) as { items?: ZbSearchRaw[] };
          return Array.isArray(json.items) ? json.items : [];
        } catch {
          return [];
        }
      };

      const combinedQuery = [region, complexName].filter(Boolean).join(" ").trim();
      const stationQuery = station
        ? station.endsWith("역")
          ? station
          : `${station}역`
        : "";

      // Run Zigbang spatial resolution and Naver Real Estate Google Search Grounding in parallel
      const [stationItems, mainSearchItems, complexOnlyItems, regionOnlyItems] =
        await Promise.all([
          stationQuery ? fetchZbSearch(stationQuery) : Promise.resolve([]),
          combinedQuery ? fetchZbSearch(combinedQuery) : Promise.resolve([]),
          complexName && region ? fetchZbSearch(complexName) : Promise.resolve([]),
          region && complexName ? fetchZbSearch(region) : Promise.resolve([]),
        ]);

      const resolvedStation =
        stationItems.find((i) => i.type === "subway" && i.lat && i.lng) ??
        mainSearchItems.find((i) => i.type === "subway" && i.lat && i.lng) ??
        null;

      const resolvedAddress =
        mainSearchItems.find((i) => i.type === "address" && i.lat && i.lng) ??
        regionOnlyItems.find((i) => i.type === "address" && i.lat && i.lng) ??
        null;

      const directApts = [...mainSearchItems, ...complexOnlyItems].filter(
        (i) => i.type === "apartment" && i.id
      );

      const centerLat =
        resolvedStation?.lat ?? directApts[0]?.lat ?? resolvedAddress?.lat ?? undefined;
      const centerLng =
        resolvedStation?.lng ?? directApts[0]?.lng ?? resolvedAddress?.lng ?? undefined;

      const naverQueryText = [
        "네이버 부동산",
        region,
        complexName,
        stationQuery,
        propertyType !== "전체" ? propertyType : "",
        tradeType !== "전체" ? tradeType : "",
        areaBand !== "전체" ? `${areaBand}평대` : "",
        roomsFilter !== "전체" ? `방${roomsFilter}` : "",
        conditions.slice(0, 3).join(" "),
      ]
        .filter(Boolean)
        .join(" ");

      const naverUrls = buildNaverLandSearchUrl({
        keyword: [region, complexName, stationQuery, propertyType !== "전체" ? propertyType : ""]
          .filter(Boolean)
          .join(" "),
        propertyType,
        tradeType,
        lat: centerLat,
        lng: centerLng,
      });

      // Kick off Naver Real Estate Grounding concurrently with detail fetching
      const naverGroundingPromise = (async () => {
        if (!process.env.GEMINI_API_KEY) return null;
        try {
          const ai = getAiClient();
          const priceCond =
            minPriceEok !== null || maxPriceEok !== null
              ? `${minPriceEok ?? 0}억 ~ ${maxPriceEok ?? "상한없음"}억`
              : "전체";
          const walkCond =
            stationQuery && stationWalkMinutes
              ? `${stationQuery} 도보 ${stationWalkMinutes}분 이내`
              : stationQuery || "제한없음";
          const groundingPrompt = `
네이버 부동산(land.naver.com / new.land.naver.com / fin.land.naver.com) 기준으로 아래 조건에 부합하는 실제 대한민국 매물과 단지 시세를 Google 검색으로 찾아 정리하세요.

[검색 조건]
- 지역: ${region || "미지정"}
- 단지명: ${complexName || "미지정"}
- 역세권: ${walkCond}
- 매물유형: ${propertyType}
- 거래유형: ${tradeType}
- 가격대: ${priceCond}
- 면적대: ${areaBand !== "전체" ? `${areaBand}평대` : "전체"}
- 방 개수: ${roomsFilter !== "전체" ? `${roomsFilter}개` : "전체"}
- 매물조건: ${conditions.length > 0 ? conditions.join(", ") : "없음"}

응답 규칙:
- 검색으로 확인된 실제 단지/매물 3~5건을 간결한 JSON으로 정리하세요.
- 추측하거나 임의 가격을 지어내지 말고, 확인되지 않은 항목은 빈 문자열("")로 두세요.
- 반드시 아래 JSON 형식만 출력하세요:
{
  "summary": "네이버 부동산 기준 검색 조건 요약 및 시세 흐름 (2~3문장)",
  "listings": [
    {
      "title": "단지명 또는 매물 제목",
      "propertyType": "아파트/오피스텔/빌라 등",
      "tradeType": "매매/전세/월세",
      "priceText": "확인된 호가 또는 실거래가",
      "areaText": "전용/공급 면적",
      "locationText": "시/구/동 주소",
      "stationText": "인근 지하철역 및 도보시간",
      "highlights": ["조건1", "조건2"]
    }
  ]
}
`;
          const groundedResp = await withPromiseTimeout(
            generateWithRetry(
              ai,
              {
                model: "gemini-3.5-flash-lite",
                contents: groundingPrompt,
                config: {
                  tools: [{ googleSearch: {} }],
                },
              },
              { allowLiteFallback: true, timeoutMs: 12000 }
            ),
            13000,
            "property-search-naver-grounding"
          );

          const rawObj = extractBalancedJsonObject(groundedResp.text ?? "");
          const rawChunks =
            groundedResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
          const sources: Array<{ title: string; uri: string }> = [];
          const seenUris = new Set<string>();
          for (const chunk of rawChunks) {
            const web = chunk?.web;
            if (web?.uri && !seenUris.has(web.uri)) {
              seenUris.add(web.uri);
              sources.push({ title: web.title || web.uri, uri: web.uri });
            }
          }

          const rawListings = Array.isArray(rawObj?.listings) ? rawObj.listings : [];
          const listings = rawListings.slice(0, 6).map((item: unknown) => {
            const obj = (item ?? {}) as Record<string, unknown>;
            const title = String(obj.title ?? "").trim();
            const locationText = String(obj.locationText ?? "").trim();
            return {
              title: title || "검색 매물",
              propertyType: String(obj.propertyType ?? propertyType),
              tradeType: String(obj.tradeType ?? tradeType),
              priceText: String(obj.priceText ?? "").trim(),
              areaText: String(obj.areaText ?? "").trim(),
              locationText,
              stationText: String(obj.stationText ?? "").trim(),
              highlights: Array.isArray(obj.highlights)
                ? obj.highlights.map((h) => String(h ?? "").trim()).filter(Boolean)
                : [],
              naverUrl: `https://m.land.naver.com/search/result/${encodeURIComponent(
                [locationText, title].filter(Boolean).join(" ") || naverQueryText
              )}`,
            };
          });

          return {
            summary:
              String(rawObj?.summary ?? "").trim() ||
              (groundedResp.text ?? "").trim().slice(0, 320),
            listings,
            sources: sources.slice(0, 6),
          };
        } catch (err) {
          console.warn("Naver Real Estate grounding skipped:", err);
          return null;
        }
      })();

      // Branch A: Fetch real-time complex list in geohash when searching 아파트 / 전체
      const wantsAptData = propertyType === "전체" || propertyType === "아파트";
      interface CandidateDanji {
        id: number;
        name: string;
        lat: number;
        lng: number;
        totalHouseholds: number;
        buildYear: number;
        realType: string;
        sido: string;
        gugun: string;
        dong: string;
        image: string;
        salesMin: number | null;
        salesMax: number | null;
        stationMeters: number | null;
        score: number;
      }

      const candidateMap = new Map<number, CandidateDanji>();

      if (wantsAptData && centerLat && centerLng) {
        const gh = encodeGeohash(centerLat, centerLng, 5);
        try {
          const onDanjiResp = await fetch(
            `https://apis.zigbang.com/apt/locals/prices/on-danjis?geohash=${encodeURIComponent(
              gh
            )}`,
            { headers: zbHeaders, signal: AbortSignal.timeout(4000) }
          );
          if (onDanjiResp.ok) {
            const onDanjiJson = (await onDanjiResp.json()) as {
              filtered?: Array<{
                id: number;
                name: string;
                lat?: number;
                lng?: number;
                총세대수?: number;
                사용승인일?: string;
                real_type?: string;
                sido?: string;
                gugun?: string;
                dong?: string;
                image?: string;
                price?: { sales?: { min?: number | null; max?: number | null } };
              }>;
            };
            for (const d of onDanjiJson.filtered ?? []) {
              const bYear =
                typeof d.사용승인일 === "string" && /^\d{4}/.test(d.사용승인일)
                  ? Number.parseInt(d.사용승인일.slice(0, 4), 10)
                  : 0;
              const stationMeters =
                resolvedStation?.lat &&
                resolvedStation?.lng &&
                typeof d.lat === "number" &&
                typeof d.lng === "number"
                  ? distanceMeters(resolvedStation.lat, resolvedStation.lng, d.lat, d.lng)
                  : null;
              candidateMap.set(d.id, {
                id: d.id,
                name: d.name,
                lat: d.lat ?? centerLat,
                lng: d.lng ?? centerLng,
                totalHouseholds: Number(d.총세대수 ?? 0),
                buildYear: bYear,
                realType: d.real_type || "아파트",
                sido: d.sido || "",
                gugun: d.gugun || "",
                dong: d.dong || "",
                image: normalizeZigbangImageUrl(d.image),
                salesMin: d.price?.sales?.min ?? null,
                salesMax: d.price?.sales?.max ?? null,
                stationMeters,
                score: 0,
              });
            }
          }
        } catch {
          // Proceed with direct search matches
        }
      }

      // Ensure directly matched apartments are always included
      if (wantsAptData) {
        for (const apt of directApts.slice(0, 4)) {
          if (!candidateMap.has(apt.id)) {
            const bRaw = String(apt._source?.사용승인일 ?? "");
            const bYear = /^\d{4}/.test(bRaw) ? Number.parseInt(bRaw.slice(0, 4), 10) : 0;
            const stationMeters =
              resolvedStation?.lat &&
              resolvedStation?.lng &&
              typeof apt.lat === "number" &&
              typeof apt.lng === "number"
                ? distanceMeters(resolvedStation.lat, resolvedStation.lng, apt.lat, apt.lng)
                : null;
            candidateMap.set(apt.id, {
              id: apt.id,
              name: apt.name,
              lat: apt.lat ?? 0,
              lng: apt.lng ?? 0,
              totalHouseholds: Number(apt._source?.household ?? 0),
              buildYear: bYear,
              realType: apt.hint || "아파트",
              sido: apt._source?.local1 || "",
              gugun: apt._source?.local2 || "",
              dong: apt._source?.local3 || "",
              image: "",
              salesMin: null,
              salesMax: null,
              stationMeters,
              score: 15,
            });
          }
        }
      }

      const currentYear = new Date().getFullYear();
      const regionTokens = region
        .split(/\s+/)
        .map((t) => t.replace(/(?:특별시|광역시|특별자치시|특별자치도|시)$/g, "").trim())
        .filter((t) => t.length >= 2);
      const complexCompact = complexName.replace(/\s+/g, "").toLowerCase();

      const filteredCandidates = Array.from(candidateMap.values())
        .filter((c) => {
          if (complexCompact) {
            const cNameCompact = c.name.replace(/\s+/g, "").toLowerCase();
            if (
              !cNameCompact.includes(complexCompact) &&
              !complexCompact.includes(cNameCompact)
            ) {
              return false;
            }
          }
          if (regionTokens.length > 0 && !complexCompact) {
            const locText = `${c.sido} ${c.gugun} ${c.dong}`;
            const matchesAnyRegion = regionTokens.some((rt) => locText.includes(rt));
            if (!matchesAnyRegion) return false;
          }
          if (
            stationWalkMinutes !== null &&
            Number.isFinite(stationWalkMinutes) &&
            c.stationMeters !== null
          ) {
            const maxMeters = stationWalkMinutes * 75;
            if (c.stationMeters > maxMeters) return false;
          }
          if (conditions.includes("신축") && c.buildYear > 0) {
            if (currentYear - c.buildYear > 6) return false;
          }
          if (conditions.includes("대단지") && c.totalHouseholds > 0) {
            if (c.totalHouseholds < 800) return false;
          }
          if (
            tradeType === "매매" &&
            c.salesMin !== null &&
            c.salesMax !== null
          ) {
            if (minPriceManwon !== null && c.salesMax < minPriceManwon) return false;
            if (maxPriceManwon !== null && c.salesMin > maxPriceManwon) return false;
          }
          return true;
        })
        .map((c) => {
          let score = c.score;
          if (complexCompact) {
            const cNameCompact = c.name.replace(/\s+/g, "").toLowerCase();
            if (cNameCompact === complexCompact) score += 40;
            else if (cNameCompact.includes(complexCompact)) score += 25;
          }
          if (c.stationMeters !== null) {
            score += Math.max(0, 20 - Math.floor(c.stationMeters / 100));
          }
          if (c.totalHouseholds >= 1000) score += 8;
          else if (c.totalHouseholds >= 500) score += 4;
          if (c.image) score += 3;
          return { ...c, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 4);

      const tranParams =
        tradeType === "매매"
          ? "tranTypeIn%5B%5D=trade"
          : tradeType === "전세"
          ? "tranTypeIn%5B%5D=charter"
          : tradeType === "월세"
          ? "tranTypeIn%5B%5D=rental"
          : "tranTypeIn%5B%5D=trade&tranTypeIn%5B%5D=charter&tranTypeIn%5B%5D=rental";

      const detailResultsPromise = Promise.all(
        filteredCandidates.map(async (cand) => {
          const [detailResp, roomTypesResp, catalogResp] = await Promise.all([
            fetch(`https://apis.zigbang.com/v2/danjis/${cand.id}`, {
              headers: zbHeaders,
              signal: AbortSignal.timeout(4000),
            }).catch(() => null),
            fetch(`https://apis.zigbang.com/apt/danjis/${cand.id}/room_types`, {
              headers: zbHeaders,
              signal: AbortSignal.timeout(4000),
            }).catch(() => null),
            fetch(
              `https://apis.zigbang.com/apt/danjis/${cand.id}/item-catalogs?${tranParams}`,
              { headers: zbHeaders, signal: AbortSignal.timeout(4000) }
            ).catch(() => null),
          ]);

          const detail =
            detailResp && detailResp.ok
              ? ((await detailResp.json()) as {
                  id?: number;
                  name?: string;
                  local1?: string;
                  local2?: string;
                  local3?: string;
                  bunji?: string;
                  roadAddress?: string;
                  lat?: number;
                  lng?: number;
                  시공사?: string;
                  건설사?: string;
                  사용승인일?: string;
                  총세대수?: number;
                  총동수?: number;
                  최고층수?: number;
                  최저층수?: number;
                  가구당주차대수?: number;
                  총주차대수?: number;
                  주차위치?: string;
                  난방방식?: string;
                  난방연료?: string;
                  용적율?: number;
                  건폐율?: number;
                  image?: string;
                  review_score?: number;
                  review_recent?: string;
                  vr_hometours_summeries?: Array<{
                    room_type_id?: number;
                    room_type_title?: { p?: string; m2?: string };
                    vr_thumbnail?: string;
                  }>;
                })
              : null;

          const roomTypesJson =
            roomTypesResp && roomTypesResp.ok
              ? ((await roomTypesResp.json()) as {
                  minSalesPrice?: number;
                  maxSalesPrice?: number;
                  room_types?: Array<{
                    id: number;
                    공급면적?: { m2?: number; p?: number };
                    전용면적?: { m2?: number; p?: number };
                    room_type_title?: { m2?: string; p?: string };
                    방?: number;
                    욕실?: number;
                    현관구조?: string;
                    floor_plan?: string;
                    manage_cost?: { 관리비?: number };
                    sales_price?: { min?: number | null; max?: number | null; avg?: number | null };
                    rent_price?: { min?: number | null; max?: number | null; avg?: number | null };
                    공시가?: { 공시가격?: number | null };
                  }>;
                })
              : null;

          const catalogJson =
            catalogResp && catalogResp.ok
              ? ((await catalogResp.json()) as {
                  totalCount?: number;
                  itemCountPerTranType?: { trade?: number; charter?: number; rental?: number };
                  list?: Array<{
                    areaHoId?: number;
                    tranType?: "trade" | "charter" | "rental";
                    danjiRoomTypeId?: number;
                    depositMin?: number;
                    rentMin?: number;
                    roomTypeTitle?: { m2?: string; p?: string };
                    sizeM2?: number;
                    dong?: string;
                    floor?: string;
                    itemTitle?: string;
                    thumbnailUrl?: string;
                  }>;
                })
              : null;

          const rtMap = new Map<
            number,
            {
              rooms: number | null;
              bathrooms: number | null;
              entranceType: string;
              floorPlanUrl: string;
            }
          >();

          const formattedRoomTypes = (roomTypesJson?.room_types ?? [])
            .filter((rt) => Number(rt.전용면적?.m2) > 0)
            .map((rt) => {
              const exclM2 = Math.round(Number(rt.전용면적?.m2 ?? 0) * 100) / 100;
              const exclP =
                Number(rt.전용면적?.p) > 0
                  ? Math.round(Number(rt.전용면적?.p) * 10) / 10
                  : calcExclusivePyeong(exclM2);
              const supP =
                Number(rt.공급면적?.p) > 0
                  ? Math.round(Number(rt.공급면적?.p))
                  : estimateSupplyPyeongFromM2(exclM2);
              const rooms = typeof rt.방 === "number" ? rt.방 : null;
              const bathrooms = typeof rt.욕실 === "number" ? rt.욕실 : null;
              const entranceType = String(rt.현관구조 || "").trim();
              const floorPlanUrl = normalizeZigbangImageUrl(rt.floor_plan);
              rtMap.set(rt.id, { rooms, bathrooms, entranceType, floorPlanUrl });

              const saleManwon = rt.sales_price?.min ?? rt.sales_price?.avg ?? null;
              const rentManwon = rt.rent_price?.min ?? rt.rent_price?.avg ?? null;
              const manageManwon = rt.manage_cost?.관리비;
              const officialWon = rt.공시가?.공시가격;

              return {
                id: rt.id,
                title: String(rt.room_type_title?.p || `${supP}평형`),
                exclusiveAreaM2: exclM2,
                exclusiveAreaPyeong: exclP,
                supplyAreaPyeong: supP,
                rooms,
                bathrooms,
                entranceType: entranceType || "-",
                salePriceText: formatManwonToKorean(saleManwon) || "-",
                rentPriceText: formatManwonToKorean(rentManwon) || "-",
                manageCostText:
                  typeof manageManwon === "number" && manageManwon > 0
                    ? `월 약 ${manageManwon}만원`
                    : "-",
                officialPriceText:
                  typeof officialWon === "number" && officialWon > 0
                    ? formatManwonToKorean(Math.round(officialWon / 10000))
                    : "-",
                floorPlanUrl,
              };
            });

          const totalHouseholds = Number(detail?.총세대수 ?? cand.totalHouseholds ?? 0);
          const parkingCount = Number(detail?.총주차대수 ?? 0);
          const perUnitParking = Number(detail?.가구당주차대수 ?? 0);
          const parkingRatio =
            perUnitParking > 0
              ? `${perUnitParking.toFixed(2)}대`
              : parkingCount > 0 && totalHouseholds > 0
              ? `${(parkingCount / totalHouseholds).toFixed(2)}대`
              : "확인 필요";

          // Enforce room/area/parking condition filter at roomType level
          const filteredRoomTypes = formattedRoomTypes.filter(
            (rt) =>
              matchesAreaBand(rt.exclusiveAreaM2, areaBand) &&
              matchesRoomFilter(rt.rooms, roomsFilter)
          );
          if (
            (areaBand !== "전체" || roomsFilter !== "전체") &&
            formattedRoomTypes.length > 0 &&
            filteredRoomTypes.length === 0
          ) {
            return null;
          }

          if (conditions.includes("주차여유") && perUnitParking > 0 && perUnitParking < 1.3) {
            return null;
          }

          const rawListings = catalogJson?.list ?? [];
          const formattedListings = rawListings
            .map((item, idx) => {
              const depositManwon = Number(item.depositMin ?? 0);
              const rentManwon = Number(item.rentMin ?? 0);
              const tLabel: "매매" | "전세" | "월세" =
                item.tranType === "charter"
                  ? "전세"
                  : item.tranType === "rental"
                  ? "월세"
                  : "매매";
              const rtInfo = item.danjiRoomTypeId ? rtMap.get(item.danjiRoomTypeId) : undefined;
              const exclM2 = Math.round(Number(item.sizeM2 ?? 0) * 100) / 100;
              const supplyP = Math.round(
                Number.parseFloat(String(item.roomTypeTitle?.p ?? "0")) ||
                  estimateSupplyPyeongFromM2(exclM2)
              );

              const priceText =
                tLabel === "월세"
                  ? `${formatManwonToKorean(depositManwon) || "0만원"} / 월 ${rentManwon.toLocaleString(
                      "ko-KR"
                    )}만원`
                  : formatManwonToKorean(depositManwon) || "가격 문의";

              const title = String(item.itemTitle ?? "").trim();
              const matchedConds: string[] = [];
              if (/급매|최저가|특가/.test(title)) matchedConds.push("급매");
              if (/수리|인테리어|리모델링|신축급/.test(title)) matchedConds.push("올수리");
              if (/한강|조망|뷰|파크뷰/.test(title)) matchedConds.push("한강·조망권");
              if (/로열|남향|남동|남서|고층/.test(title) || item.floor === "고")
                matchedConds.push("남향·로열층");
              if (/즉시|공실|입주/.test(title)) matchedConds.push("즉시입주");

              return {
                id: String(item.areaHoId ?? `${cand.id}-${idx}`),
                tranType: tLabel,
                priceText,
                depositManwon,
                rentManwon,
                dong: String(item.dong ?? "").trim(),
                floor: String(item.floor ?? "").trim(),
                roomTypeTitle: String(item.roomTypeTitle?.p || `${supplyP}평형`),
                exclusiveAreaM2: exclM2,
                supplyAreaPyeong: supplyP,
                rooms: rtInfo?.rooms ?? null,
                bathrooms: rtInfo?.bathrooms ?? null,
                title: title || `${cand.name} ${item.roomTypeTitle?.p || ""}`,
                thumbnailUrl:
                  normalizeZigbangImageUrl(item.thumbnailUrl) || rtInfo?.floorPlanUrl || "",
                matchedConditions: matchedConds,
              };
            })
            .filter((l) => {
              if (!matchesAreaBand(l.exclusiveAreaM2, areaBand)) return false;
              if (!matchesRoomFilter(l.rooms, roomsFilter)) return false;
              if (minPriceManwon !== null && l.tranType !== "월세" && l.depositManwon < minPriceManwon)
                return false;
              if (maxPriceManwon !== null && l.tranType !== "월세" && l.depositManwon > maxPriceManwon)
                return false;
              return true;
            });

          // Build deduplicated photo gallery (exterior + VR interior + unique floor plans)
          const photos: Array<{ type: "외관" | "내부 VR" | "평면도"; label: string; url: string }> = [];
          const seenPhotoUrls = new Set<string>();
          const pushPhoto = (type: "외관" | "내부 VR" | "평면도", label: string, rawUrl?: string) => {
            const url = normalizeZigbangImageUrl(rawUrl);
            if (!url || seenPhotoUrls.has(url)) return;
            seenPhotoUrls.add(url);
            photos.push({ type, label, url });
          };

          pushPhoto("외관", `${detail?.name || cand.name} 단지 전경`, detail?.image || cand.image);
          for (const vr of (detail?.vr_hometours_summeries ?? []).slice(0, 4)) {
            pushPhoto(
              "내부 VR",
              `${vr.room_type_title?.p || ""} 실내 VR`,
              vr.vr_thumbnail
            );
          }
          for (const rt of (filteredRoomTypes.length > 0 ? filteredRoomTypes : formattedRoomTypes).slice(0, 4)) {
            pushPhoto("평면도", `${rt.title} 평면도`, rt.floorPlanUrl);
          }

          const finalLat = detail?.lat ?? cand.lat;
          const finalLng = detail?.lng ?? cand.lng;
          const finalMeters =
            resolvedStation?.lat && resolvedStation?.lng && finalLat && finalLng
              ? distanceMeters(resolvedStation.lat, resolvedStation.lng, finalLat, finalLng)
              : cand.stationMeters;

          const addrText = [
            detail?.local1 || cand.sido,
            detail?.local2 || cand.gugun,
            detail?.local3 || cand.dong,
            detail?.bunji || "",
          ]
            .filter(Boolean)
            .join(" ");

          const salePrices = formattedRoomTypes
            .map((r) => r.salePriceText)
            .filter((t) => t && t !== "-");
          const rentPrices = formattedRoomTypes
            .map((r) => r.rentPriceText)
            .filter((t) => t && t !== "-");

          return {
            id: String(cand.id),
            complexName: detail?.name || cand.name,
            propertyType: cand.realType || "아파트",
            address: addrText,
            roadAddress: detail?.roadAddress || "",
            lat: finalLat,
            lng: finalLng,
            stationDistance:
              resolvedStation && finalMeters !== null
                ? {
                    stationName: resolvedStation.name,
                    line: resolvedStation.hint || "",
                    meters: finalMeters,
                    walkMinutes: Math.max(1, Math.round(finalMeters / 67)),
                  }
                : null,
            buildYear: cand.buildYear,
            totalHouseholds,
            totalDong: Number(detail?.총동수 ?? 0),
            floorRange:
              detail?.최고층수 && detail?.최저층수
                ? `${detail.최저층수}층 ~ 최고 ${detail.최고층수}층`
                : detail?.최고층수
                ? `최고 ${detail.최고층수}층`
                : "-",
            parkingCount,
            parkingRatio,
            parkingLocation: detail?.주차위치 || "-",
            heatingType: detail?.난방방식 || "-",
            heatingFuel: detail?.난방연료 || "-",
            constructorName: detail?.건설사 || detail?.시공사 || "-",
            floorAreaRatio: typeof detail?.용적율 === "number" ? detail.용적율 : null,
            buildingCoverageRatio: typeof detail?.건폐율 === "number" ? detail.건폐율 : null,
            reviewScore:
              typeof detail?.review_score === "number"
                ? Math.round(detail.review_score * 10) / 10
                : null,
            reviewSummary: detail?.review_recent
              ? String(detail.review_recent).trim().slice(0, 260)
              : null,
            priceSummary: {
              tradeRange:
                formatManwonToKorean(roomTypesJson?.minSalesPrice) &&
                formatManwonToKorean(roomTypesJson?.maxSalesPrice)
                  ? `${formatManwonToKorean(roomTypesJson?.minSalesPrice)} ~ ${formatManwonToKorean(
                      roomTypesJson?.maxSalesPrice
                    )}`
                  : salePrices[0] || "시세 확인 필요",
              rentSample: rentPrices[0] || "-",
              listingCount: catalogJson?.totalCount ?? formattedListings.length,
              itemCountPerTranType: catalogJson?.itemCountPerTranType ?? {},
            },
            photos,
            roomTypes:
              filteredRoomTypes.length > 0
                ? filteredRoomTypes
                : formattedRoomTypes.slice(0, 8),
            listings: formattedListings.slice(0, 12),
            naverUrl: `https://m.land.naver.com/search/result/${encodeURIComponent(
              detail?.name || cand.name
            )}`,
            zigbangUrl: `https://www.zigbang.com/home/apt/danjis/${cand.id}`,
          };
        })
      );

      const [naverGrounded, detailedComplexes] = await Promise.all([
        naverGroundingPromise,
        detailResultsPromise,
      ]);

      const validResults = detailedComplexes.filter(
        (item): item is NonNullable<typeof item> => item !== null
      );

      res.json({
        querySummary: [
          region || null,
          complexName || null,
          stationQuery ? `${stationQuery}${stationWalkMinutes ? ` 도보 ${stationWalkMinutes}분` : ""}` : null,
          propertyType !== "전체" ? propertyType : null,
          tradeType !== "전체" ? tradeType : null,
        ]
          .filter(Boolean)
          .join(" · "),
        naverSearchUrl: naverUrls.desktopUrl,
        naverMobileSearchUrl: naverUrls.mobileUrl,
        stationResolved: resolvedStation
          ? {
              name: resolvedStation.name,
              line: resolvedStation.hint || "",
              lat: resolvedStation.lat,
              lng: resolvedStation.lng,
            }
          : null,
        results: validResults,
        naverGrounded,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      console.error("Property search failed:", error);
      res.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "매물 검색 처리 중 오류가 발생했습니다.",
      });
    }
  });

  // Pipeline 2: Address validation & live Korean apartment/room-type price lookup
  app.post("/api/pipeline2/validate-address", async (req, res) => {
    const rawAddress = String(req.body?.address ?? "").trim();
    const explicitDongHo = String(req.body?.dongHo ?? "").trim();

    if (!rawAddress || rawAddress.length < 4) {
      res.status(422).json({
        status: "INVALID_ADDRESS",
        errorCode: "ADDRESS_TOO_SHORT",
        message: "입력하신 주소가 너무 짧아 행정표준코드(법정동코드)를 매핑할 수 없습니다.",
        retryPromptTelegram:
          "⚠️ 입력하신 주소를 확인할 수 없습니다.\n시/구/동과 번지 또는 단지명을 포함해 다시 입력해 주세요.\n\n예시) 서울 서초구 반포동 18-1 래미안 원베일리",
        suggestions: KNOWN_PROPERTIES.slice(0, 3).map((p) => p.normalizedAddress),
      });
      return;
    }

    const hasKoreanRegion = /(서울|경기|인천|부산|대구|대전|광주|울산|세종|강원|충북|충남|전북|전남|경북|경남|제주|분당|일산|판교|송도|동탄|수지|구|시|동|읍|면|리|로|길|가)/.test(
      rawAddress
    );
    const nonGenericTokens = rawAddress
      .replace(/[()[\],]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .filter(
        (t) =>
          !isRegionToken(t) &&
          !/^(?:아파트|빌라|오피스텔|주택|단독주택|연립|다세대|상가|매물|급매|추천|집|원룸|투룸)$/i.test(
            t
          )
      );
    const hasDetail = /\d/.test(rawAddress) || nonGenericTokens.some((t) => t.length >= 2);

    if (!hasKoreanRegion || !hasDetail) {
      res.status(422).json({
        status: "AMBIGUOUS_ADDRESS",
        errorCode: "MISSING_JIBUN_OR_COMPLEX",
        message: "도로명/지번 또는 아파트 단지명이 누락되어 건축물대장·시세 매칭에 실패했습니다.",
        retryPromptTelegram:
          "⚠️ 주소가 모호하여 건축물대장을 조회할 수 없습니다.\n아래 예시처럼 [구/동 + 번지 또는 단지명]을 함께 보내주세요.\n\n• 서울 서초구 반포동 18-1 래미안 원베일리 34평\n• 서울 송파구 잠실동 잠실엘스 25평\n• 경기 성남시 분당구 백현동 판교 푸르지오 그랑블",
        suggestions: KNOWN_PROPERTIES.map((p) => p.normalizedAddress),
      });
      return;
    }

    const dongHoExtracted = extractDongHoInfo(rawAddress, explicitDongHo);
    const requestedArea = parseRequestedArea(dongHoExtracted.addressWithoutDongHo || rawAddress);
    const compact = dongHoExtracted.addressWithoutDongHo.replace(/\s+/g, "").toLowerCase();

    // Strict preset matching: only match if full complex name OR (dong + exact bun) matches
    const matchedPreset = KNOWN_PROPERTIES.find((p) => {
      const complexCompact = p.complexName.replace(/\s+/g, "").toLowerCase();
      const dong = (p.normalizedAddress.split(" ")[2] ?? "").trim();
      const bunNum = p.bun.replace(/^0+/, "");
      const hasComplex = complexCompact.length >= 3 && compact.includes(complexCompact);
      const hasDongAndBun =
        Boolean(dong && bunNum) &&
        compact.includes(dong) &&
        new RegExp(`(?:^|\\D)${bunNum}(?:\\D|$)`).test(dongHoExtracted.addressWithoutDongHo);
      return hasComplex || hasDongAndBun;
    });

    // 1) Primary Real-Time Lookup: Keyless Zigbang Complex + Room-Type Price API
    try {
      const zigbangProp = await lookupZigbangProperty(
        dongHoExtracted.addressWithoutDongHo || rawAddress,
        requestedArea,
        dongHoExtracted
      );
      if (zigbangProp) {
        res.json({
          status: "VALIDATED",
          source: "LIVE_WEB_GROUNDED",
          property: zigbangProp,
        });
        return;
      }
    } catch (zbErr) {
      console.warn("Pipeline 2 Zigbang lookup failed, trying Gemini grounding:", zbErr);
    }

    // 2) Secondary Fallback: Gemini Google Search Grounding (if quota available)
    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = getAiClient();
        const areaInstruction = requestedArea
          ? `사용자가 명시한 면적/평형 조건: ${requestedArea.label}. 반드시 이 평형/전용면적 기준으로 매물 호가와 최근 실거래가를 찾으세요.`
          : "특정 평형 지정이 없으면 대표 국민평형 또는 가장 거래가 활발한 평형(예: 59㎡ 또는 84㎡) 1개를 기준으로 찾으세요.";

        const lookupPrompt = `
당신은 대한민국 부동산 실거래가·네이버 부동산 시세 조회 도우미입니다.
아래 입력 주소/단지명에 대해 Google 검색(네이버 부동산, 국토교통부 실거래가 공개시스템, 호갱노노, KB부동산)으로 실제 정보를 확인하고 JSON 객체 하나만 출력하세요.

입력 주소/단지: "${rawAddress}"
${areaInstruction}

규칙:
- 추측하거나 임의의 숫자를 지어내지 마세요. 검색으로 확인되지 않는 가격 항목은 빈 문자열("") 또는 null로 두세요.
- exclusiveAreaM2(전용면적 ㎡ 숫자)와 supplyAreaPyeong(공급/분양 평형 정수)을 절대 혼동하지 마세요.
  예) 전용 59㎡ = 약 전용 18.1평 / 공급 24~25평형
  예) 전용 79㎡ = 약 전용 24.0평 / 공급 31~32평형
  예) 전용 84㎡ = 약 전용 25.7평 / 공급 32~34평형
- recentTradePrice: 실제 검색된 최근 실거래가 (예: "12억 4,000만원", 미확인 시 "")
- recentTradeDate: 거래 연월일 (예: "2026-11" 또는 "2026-10-15", 미확인 시 "")
- askingPriceRange: 네이버 부동산 현재 매물 호가 범위 (예: "12억 8,000만 ~ 14억원", 미확인 시 "")
- suggestedAskingPrice: 네이버 부동산 대표/저가~중간 호가 (예: "13억 2,000만원", 미확인 시 "")

반드시 아래 JSON 키만 포함해 응답하세요 (마크다운 설명 없이 JSON만):
{
  "normalizedAddress": "정규화된 시/구/동 지번 및 단지명",
  "complexName": "단지명",
  "buildYear": 2018,
  "totalHouseholds": 1200,
  "parkingCount": 1600,
  "parkingRatio": "1.33대",
  "exclusiveAreaM2": 59.92,
  "supplyAreaPyeong": 24,
  "recentTradePrice": "",
  "recentTradeDate": "",
  "askingPriceRange": "",
  "suggestedAskingPrice": "",
  "floorInfo": "중층 / 최고 25층",
  "heatingType": "지역난방"
}
`;

        const searchResp = await withPromiseTimeout(
          generateWithRetry(
            ai,
            {
              model: "gemini-4-hydrogen",
              contents: lookupPrompt,
              config: {
                tools: [{ googleSearch: {} }],
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            },
            { allowLiteFallback: true }
          ),
          22000,
          "pipeline2-address-grounding"
        );

        const rawJson = extractBalancedJsonObject(searchResp.text ?? "");
        const rawChunks =
          searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const groundingSources: Array<{ title: string; uri: string }> = [];
        const seenUris = new Set<string>();
        for (const chunk of rawChunks) {
          const web = chunk?.web;
          if (web?.uri && !seenUris.has(web.uri)) {
            seenUris.add(web.uri);
            groundingSources.push({
              title: web.title || web.uri,
              uri: web.uri,
            });
          }
        }

        if (rawJson && (rawJson.complexName || rawJson.normalizedAddress)) {
          const modelM2 = Number(rawJson.exclusiveAreaM2);
          const modelSupply = Number(rawJson.supplyAreaPyeong);

          const finalM2 = requestedArea
            ? requestedArea.exclusiveAreaM2
            : Number.isFinite(modelM2) && modelM2 > 15 && modelM2 < 400
            ? Math.round(modelM2 * 100) / 100
            : matchedPreset?.exclusiveAreaM2 ?? 84.94;

          const finalExclPyeong = calcExclusivePyeong(finalM2);
          const finalSupplyPyeong = requestedArea
            ? requestedArea.supplyAreaPyeong
            : Number.isFinite(modelSupply) && modelSupply >= 10 && modelSupply <= 150
            ? Math.round(modelSupply)
            : estimateSupplyPyeongFromM2(finalM2);

          const complexName = String(
            rawJson.complexName || matchedPreset?.complexName || rawAddress.split(" ").slice(-1)[0] || "매물 단지"
          ).trim();
          const normalizedAddress = String(
            rawJson.normalizedAddress || matchedPreset?.normalizedAddress || rawAddress
          ).trim();

          const buildYear =
            Number.isFinite(Number(rawJson.buildYear)) && Number(rawJson.buildYear) > 1960
              ? Math.round(Number(rawJson.buildYear))
              : matchedPreset?.buildYear ?? 0;
          const totalHouseholds =
            Number.isFinite(Number(rawJson.totalHouseholds)) && Number(rawJson.totalHouseholds) > 0
              ? Math.round(Number(rawJson.totalHouseholds))
              : matchedPreset?.totalHouseholds ?? 0;
          const parkingCount =
            Number.isFinite(Number(rawJson.parkingCount)) && Number(rawJson.parkingCount) > 0
              ? Math.round(Number(rawJson.parkingCount))
              : matchedPreset?.parkingCount ?? 0;
          const parkingRatio = String(
            rawJson.parkingRatio ||
              (parkingCount && totalHouseholds
                ? `${(parkingCount / totalHouseholds).toFixed(2)}대`
                : matchedPreset?.parkingRatio || "확인 필요")
          );

          const recentTradePrice = String(rawJson.recentTradePrice || "").trim();
          const recentTradeDate = String(rawJson.recentTradeDate || "").trim();
          const askingPriceRange = String(rawJson.askingPriceRange || "").trim();
          const suggestedAskingPrice = String(rawJson.suggestedAskingPrice || "").trim();
          const floorInfo = String(rawJson.floorInfo || matchedPreset?.floorInfo || "층수 직접 입력");
          const heatingType = String(rawJson.heatingType || matchedPreset?.heatingType || "지역난방");

          const hasRealPrice = Boolean(recentTradePrice || suggestedAskingPrice || askingPriceRange);

          res.json({
            status: "VALIDATED",
            source: hasRealPrice ? "LIVE_WEB_GROUNDED" : "MANUAL_INPUT_REQUIRED",
            property: {
              normalizedAddress,
              lawdCd: matchedPreset?.lawdCd ?? "실시간 조회",
              sigunguCd: matchedPreset?.sigunguCd ?? "-",
              bjdongCd: matchedPreset?.bjdongCd ?? "-",
              bun: matchedPreset?.bun ?? "-",
              ji: matchedPreset?.ji ?? "-",
              complexName,
              buildYear,
              totalHouseholds,
              parkingCount,
              parkingRatio,
              exclusiveAreaM2: finalM2,
              exclusiveAreaPyeong: finalExclPyeong,
              supplyAreaPyeong: finalSupplyPyeong,
              recentTradePrice:
                recentTradePrice || "미확인 (아래 네이버 부동산 링크에서 확인 후 직접 입력)",
              recentTradeDate: recentTradeDate || "최신 기준",
              askingPriceRange,
              floorInfo,
              heatingType,
              suggestedAskingPrice: suggestedAskingPrice || recentTradePrice || "",
              suggestedHighlightNote: `${complexName} 전용 ${finalM2}㎡(전용 ${finalExclPyeong}평 · 공급 ${finalSupplyPyeong}평형), ${floorInfo}`,
              dataSourceNote: hasRealPrice
                ? "Google 검색(네이버 부동산·실거래가 공개 정보) 기반으로 조회된 참고치입니다. 실제 호가는 아래에서 바로 수정할 수 있습니다."
                : "단지 기본 정보는 확인되었으나 해당 평형의 최신 시세가 검색되지 않아 임의 가격을 넣지 않았습니다. 아래 호가를 직접 입력해 주세요.",
              groundingSources: groundingSources.slice(0, 5),
            },
          });
          return;
        }
      } catch (groundingErr) {
        console.warn("Pipeline 2 live address grounding fallback:", groundingErr);
      }
    }

    // 2) Fallback for explicit preset sample complexes ONLY when live search failed
    if (matchedPreset && !requestedArea) {
      const exclPyeong = calcExclusivePyeong(matchedPreset.exclusiveAreaM2);
      res.json({
        status: "VALIDATED",
        source: "SAMPLE_FALLBACK",
        property: {
          ...matchedPreset,
          exclusiveAreaPyeong: exclPyeong,
          dataSourceNote:
            "실시간 검색 서버 혼잡으로 기본 샘플 기준 데이터를 표시했습니다. 실제 네이버 부동산 호가와 다를 수 있으니 아래에서 수정해 주세요.",
          groundingSources: [],
        },
      });
      return;
    }

    // 3) Honest manual fallback: NEVER fabricate random hash prices (like 14~31억)!
    const cleanedComplexGuess =
      rawAddress
        .replace(/(?:전용|전용면적)?\s*\d+(?:\.\d+)?\s*(?:㎡|m2|m²|제곱미터|평형?)/gi, "")
        .trim()
        .split(/\s+/)
        .slice(-1)[0] || "매물 단지";

    const finalM2 = requestedArea?.exclusiveAreaM2 ?? matchedPreset?.exclusiveAreaM2 ?? 59.92;
    const finalExclPyeong = requestedArea?.exclusiveAreaPyeong ?? calcExclusivePyeong(finalM2);
    const finalSupplyPyeong =
      requestedArea?.supplyAreaPyeong ??
      (matchedPreset && !requestedArea ? matchedPreset.supplyAreaPyeong : estimateSupplyPyeongFromM2(finalM2));

    res.json({
      status: "VALIDATED",
      source: "MANUAL_INPUT_REQUIRED",
      property: {
        normalizedAddress: matchedPreset?.normalizedAddress ?? rawAddress,
        lawdCd: matchedPreset?.lawdCd ?? "직접 확인",
        sigunguCd: matchedPreset?.sigunguCd ?? "-",
        bjdongCd: matchedPreset?.bjdongCd ?? "-",
        bun: matchedPreset?.bun ?? "-",
        ji: matchedPreset?.ji ?? "-",
        complexName: matchedPreset?.complexName ?? cleanedComplexGuess,
        buildYear: matchedPreset?.buildYear ?? 0,
        totalHouseholds: matchedPreset?.totalHouseholds ?? 0,
        parkingCount: matchedPreset?.parkingCount ?? 0,
        parkingRatio: matchedPreset?.parkingRatio ?? "직접 확인",
        exclusiveAreaM2: finalM2,
        exclusiveAreaPyeong: finalExclPyeong,
        supplyAreaPyeong: finalSupplyPyeong,
        recentTradePrice: "실시간 시세 미조회 (네이버 부동산에서 확인 후 호가 직접 입력)",
        recentTradeDate: "확인 필요",
        askingPriceRange: "",
        floorInfo:
          matchedPreset?.floorInfo ??
          (dongHoExtracted.dongHo
            ? dongHoExtracted.inferredFloor
              ? `${dongHoExtracted.dongHo} (${dongHoExtracted.inferredFloor}층)`
              : dongHoExtracted.dongHo
            : "층수 직접 입력"),
        dongHo: dongHoExtracted.dongHo || undefined,
        heatingType: matchedPreset?.heatingType ?? "지역난방",
        suggestedAskingPrice: "",
        suggestedHighlightNote: `${matchedPreset?.complexName ?? cleanedComplexGuess}${
          dongHoExtracted.dongHo ? ` ${dongHoExtracted.dongHo}` : ""
        } 전용 ${finalM2}㎡(전용 ${finalExclPyeong}평 · 공급 ${finalSupplyPyeong}평형)`,
        dataSourceNote:
          "국토부 API 키가 미등록되어 있거나 실시간 단지 DB에서 해당 매물을 찾지 못해 임의의 가짜 시세를 생성하지 않았습니다. 아래 건축년도/세대수/층수/호가를 직접 입력하거나 네이버 부동산 링크에서 확인해 주세요.",
        groundingSources: [],
      },
    });
  });

  // Pipeline 2: Generate Shorts script, SNS captions, and FFmpeg / Creatomate render spec
  app.post("/api/pipeline2/generate", async (req, res) => {
    try {
      const { property, askingPrice, photoCount = 3, highlightNote = "" } = req.body ?? {};
      if (!property || !askingPrice) {
        res.status(400).json({ error: "매물 정보(주소 검증 결과)와 매물 가격을 먼저 입력해 주세요." });
        return;
      }

      const clampedPhotos = Math.min(Math.max(Number(photoCount) || 3, 3), 5);
      const ai = getAiClient();

      const prompt = `
당신은 대한민국 부동산 쇼츠/릴스 마케팅 디렉터입니다.
국토부 건축물대장·실거래가 API에서 자동 매핑된 매물 스펙과 중개사가 입력한 가격/특이사항을 바탕으로,
1080x1920 세로형 쇼츠(총 ${clampedPhotos}컷, 컷당 4~5초) 대본과 SNS 배포 캡션을 작성하세요.

[매물 스펙]
- 정규화 주소: ${property.normalizedAddress}
- 단지명: ${property.complexName}
- 호가(매물가격): ${askingPrice}
- 최근 실거래가: ${property.recentTradePrice} (${property.recentTradeDate})
- 건축년도: ${property.buildYear}년
- 총세대수: ${property.totalHouseholds}세대
- 주차대수: ${property.parkingCount}대 (세대당 ${property.parkingRatio})
- 전용면적: ${property.exclusiveAreaM2}㎡ (전용 ${property.exclusiveAreaPyeong ?? calcExclusivePyeong(Number(property.exclusiveAreaM2) || 59.92)}평)
- 공급면적(분양평형): 약 ${property.supplyAreaPyeong}평형
- 층수/난방: ${property.floorInfo} / ${property.heatingType}
- 중개사 강조 포인트: ${highlightNote || "로열층 채광 우수, 즉시 입주 협의 가능"}
- 첨부 사진 수: ${clampedPhotos}장

요구사항:
1. 정확히 ${clampedPhotos}개의 컷(cuts)으로 구성하세요.
2. 1컷은 3초 내 시선을 사로잡는 훅(Hook) 자막, 중간 컷은 건축물대장·실거래가 기반 핵심 스펙(세대수·주차·전용면적·실거래 대비 메리트), 마지막 컷은 문의 유도 CTA로 구성하세요.
3. 자막(subtitle)은 모바일 세로 화면에서 가독성이 높도록 20자 이내의 간결한 카피로 작성하세요.
4. 인스타그램 릴스 캡션(해시태그 포함)과 유튜브 쇼츠 제목/설명/태그를 각각 플랫폼 특성에 맞게 생성하세요.
`;

      const response = await generateWithRetry(
        ai,
        {
          model: "gemini-4-hydrogen",
          contents: prompt,
          config: {
            systemInstruction:
              "한국어 부동산 숏폼 마케팅 카피라이팅 전문가로서 정확하고 과장 없는 매력적인 대본과 SNS 캡션을 JSON 형식으로 생성하세요.",
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                videoTitle: { type: Type.STRING, description: "쇼츠 프로젝트 대표 제목" },
                hookLine: { type: Type.STRING, description: "첫 2초 시선 고정 훅 문구" },
                bgmMood: { type: Type.STRING, description: "추천 배경음악 분위기 (예: 모던 라운지 Lo-Fi 108BPM)" },
                cuts: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      cutIndex: { type: Type.INTEGER },
                      durationSec: { type: Type.INTEGER },
                      overlayLabel: { type: Type.STRING, description: "상단 짧은 라벨 (예: 한강뷰 로열층)" },
                      subtitle: { type: Type.STRING, description: "화면 중앙/하단 메인 자막 (20자 이내)" },
                      narration: { type: Type.STRING, description: "TTS 또는 음성 녹음용 나레이션 문장" },
                      motionEffect: { type: Type.STRING, description: "zoom-in | zoom-out | pan-left | pan-right" },
                    },
                    required: ["cutIndex", "durationSec", "overlayLabel", "subtitle", "narration", "motionEffect"],
                  },
                },
                instagramReelsCaption: { type: Type.STRING },
                instagramHashtags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                youtubeShortsTitle: { type: Type.STRING },
                youtubeShortsDescription: { type: Type.STRING },
                youtubeTags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: [
                "videoTitle",
                "hookLine",
                "bgmMood",
                "cuts",
                "instagramReelsCaption",
                "instagramHashtags",
                "youtubeShortsTitle",
                "youtubeShortsDescription",
                "youtubeTags",
              ],
            },
          },
        },
        { allowLiteFallback: true }
      );

      const parsed = parseModelJson<{
        cuts?: Array<{
          cutIndex: number;
          durationSec: number;
          overlayLabel: string;
          subtitle: string;
          narration: string;
          motionEffect: string;
        }>;
      }>(response.text);
      const cuts = parsed.cuts ?? [];

      // Build executable FFmpeg filter_complex command matching generated cuts
      const inputs = cuts.map((_, idx) => `-loop 1 -t ${cuts[idx].durationSec} -i photo_${idx + 1}.jpg`).join(" \\\n  ");
      const filterChains = cuts
        .map((cut, idx) => {
          const safeSub = cut.subtitle.replace(/[':]/g, "");
          const safeLabel = cut.overlayLabel.replace(/[':]/g, "");
          return `[${idx}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,zoompan=z='min(zoom+0.0012,1.12)':d=${cut.durationSec * 30}:s=1080x1920:fps=30,drawbox=x=60:y=1420:w=960:h=220:color=black@0.58:t=fill,drawtext=fontfile=/usr/share/fonts/noto/NotoSansKR-Bold.ttf:text='${safeLabel}':fontcolor=0x93C5FD:fontsize=34:x=(w-text_w)/2:y=1455,drawtext=fontfile=/usr/share/fonts/noto/NotoSansKR-Bold.ttf:text='${safeSub}':fontcolor=white:fontsize=52:x=(w-text_w)/2:y=1525[v${idx}]`;
        })
        .join(";\n  ");
      const concatInputs = cuts.map((_, idx) => `[v${idx}]`).join("");
      const ffmpegCommand = `ffmpeg -y \\\n  ${inputs} \\\n  -stream_loop -1 -i bgm_lounge.mp3 \\\n  -filter_complex "\n  ${filterChains};\n  ${concatInputs}concat=n=${cuts.length}:v=1:a=0,format=yuv420p[vout]\n  " \\\n  -map "[vout]" -map ${cuts.length}:a \\\n  -c:v libx264 -preset medium -crf 20 -c:a aac -b:a 192k -shortest \\\n  output_shorts_1080x1920.mp4`;

      const creatomatePayload = {
        template_id: "real-estate-shorts-9x16-v1",
        output_format: "mp4",
        width: 1080,
        height: 1920,
        frame_rate: 30,
        modifications: cuts.reduce<Record<string, string>>(
          (acc, cut, idx) => {
            acc[`Photo-${idx + 1}`] = `https://cdn.example.com/listings/photo_${idx + 1}.jpg`;
            acc[`Subtitle-${idx + 1}`] = cut.subtitle;
            acc[`Label-${idx + 1}`] = cut.overlayLabel;
            return acc;
          },
          {
            "Header-Title": `${property.complexName} · ${askingPrice}`,
            "Spec-Footer": `${property.buildYear}년 · ${property.totalHouseholds}세대 · 전용 ${property.exclusiveAreaM2}㎡ · 주차 ${property.parkingRatio}`,
            "Audio-BGM": "https://cdn.example.com/audio/modern_lounge_108bpm.mp3",
          }
        ),
      };

      res.json({
        ...parsed,
        ffmpegCommand,
        creatomatePayload,
      });
    } catch (error) {
      console.error("Pipeline 2 generation failed:", error);
      const parsedErr = parseGeminiError(error);
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        hint: parsedErr.hint,
      });
    }
  });

  app.post("/api/pipeline2/tts", async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        texts?: string[];
        text?: string;
        voiceStyle?: "female_anchor" | "male_anchor";
      };

      const rawTexts = Array.isArray(body.texts)
        ? body.texts
        : typeof body.text === "string"
        ? [body.text]
        : [];

      const texts = rawTexts
        .slice(0, 5)
        .map((t) => (typeof t === "string" ? t.trim().slice(0, 500) : ""));

      if (texts.length === 0 || texts.every((t) => !t)) {
        return res.status(400).json({ error: "나레이션 텍스트가 비어 있습니다." });
      }

      const audioAi = getAudioAiClient();
      const voiceStyle =
        body.voiceStyle === "male_anchor" ? "male_anchor" : "female_anchor";
      const voiceName = voiceStyle === "male_anchor" ? "Charon" : "Kore";
      const speechStyle =
        voiceStyle === "male_anchor"
          ? "Deep, calm, authoritative Korean television news anchorman, crisp broadcast diction, steady newsroom cadence, warm trustworthy delivery"
          : "Clear, authoritative Korean television news anchorwoman, crisp broadcast diction, natural newsroom cadence, warm trustworthy delivery";

      const synthesizeOne = async (
        lineText: string
      ): Promise<{ audioDataUrl: string | null; mimeType: string }> => {
        if (!lineText) {
          return { audioDataUrl: null, mimeType: "audio/wav" };
        }
        const runCall = async () => {
          const interaction = await withPromiseTimeout(
            audioAi.interactions.create({
              model: "gemini-3.8-flash-lite-tts",
              store: false,
              input: [
                {
                  type: "text",
                  text: lineText,
                  annotations: [
                    {
                      type: "speech_metadata",
                      style: speechStyle,
                    },
                  ],
                },
              ],
              response_format: { type: "audio" },
              generation_config: {
                speech_config: [{ language: "ko-KR", voice: voiceName }],
              },
            }),
            20000,
            "Gemini News Anchor TTS"
          );

          const out = interaction as unknown as {
            output_audio?: { data?: string; mime_type?: string };
            outputs?: Array<{ type?: string; data?: string; mime_type?: string }>;
          };

          const audioBlock = out.output_audio?.data
            ? out.output_audio
            : out.outputs?.find((item) => item.type === "audio" && item.data);

          if (!audioBlock?.data) {
            return { audioDataUrl: null, mimeType: "audio/wav" };
          }
          const mime = audioBlock.mime_type || "audio/wav";
          return {
            audioDataUrl: `data:${mime};base64,${audioBlock.data}`,
            mimeType: mime,
          };
        };

        try {
          return await runCall();
        } catch (err) {
          const status = extractGeminiStatus(err);
          if (status === 503 || status === 429) {
            await new Promise((r) => setTimeout(r, 900));
            return await runCall();
          }
          throw err;
        }
      };

      const settled = await Promise.allSettled(
        texts.map((lineText) => synthesizeOne(lineText))
      );

      const clips = settled.map((result) => {
        if (result.status === "fulfilled") {
          return result.value;
        }
        console.warn("TTS cut synthesis failed:", result.reason);
        return { audioDataUrl: null, mimeType: "audio/wav" };
      });

      const successCount = clips.filter((c) => Boolean(c.audioDataUrl)).length;
      if (successCount === 0) {
        const firstRejected = settled.find((s) => s.status === "rejected");
        if (firstRejected && firstRejected.status === "rejected") {
          const parsedErr = parseGeminiError(firstRejected.reason, {
            stageLabel: "뉴스 성우 TTS",
          });
          return res.status(parsedErr.httpStatus).json({
            error: parsedErr.message,
            code: parsedErr.code,
            hint: parsedErr.hint,
          });
        }
        return res.status(502).json({
          error: "뉴스 성우 음성 생성에 실패했습니다.",
        });
      }

      res.json({
        ok: true,
        voiceStyle,
        voiceName,
        clips,
      });
    } catch (error) {
      console.error("Pipeline 2 TTS failed:", error);
      const parsedErr = parseGeminiError(error, { stageLabel: "뉴스 성우 TTS" });
      res.status(parsedErr.httpStatus).json({
        error: parsedErr.message,
        code: parsedErr.code,
        hint: parsedErr.hint,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // OAuth 2.0 (YouTube & Instagram) + Direct Upload Endpoints (No Download Step)
  // ---------------------------------------------------------------------------
  app.get("/api/auth/status", (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const ytSession = getProviderSessionToken(sid, "youtube");
    const igSession = getProviderSessionToken(sid, "instagram");

    res.json({
      appUrl: getAppUrl(),
      youtube: {
        configured: Boolean(
          process.env["YOUTUBE_CLIENT_ID"]?.trim() &&
            process.env["YOUTUBE_CLIENT_SECRET"]?.trim()
        ),
        connected: Boolean(ytSession?.accessToken),
        accountName: ytSession?.accountName ?? null,
        callbackUrl: getRedirectUri("youtube"),
      },
      instagram: {
        configured: Boolean(
          process.env["INSTAGRAM_CLIENT_ID"]?.trim() &&
            process.env["INSTAGRAM_CLIENT_SECRET"]?.trim()
        ),
        connected: Boolean(igSession?.accessToken),
        accountName: igSession?.accountName ?? null,
        callbackUrl: getRedirectUri("instagram"),
      },
    });
  });

  // 1) YouTube OAuth (Google Cloud Web OAuth)
  app.get("/api/auth/youtube/url", (_req, res) => {
    const clientId = process.env["YOUTUBE_CLIENT_ID"]?.trim();
    const clientSecret = process.env["YOUTUBE_CLIENT_SECRET"]?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          "Settings > Secrets 패널에 YOUTUBE_CLIENT_ID와 YOUTUBE_CLIENT_SECRET을 먼저 등록해 주세요.",
      });
      return;
    }

    const { codeVerifier, codeChallenge } = createPkcePair();
    const { state, nonce } = createOAuthState("youtube", codeVerifier);

    res.cookie(getStateCookieName("youtube"), nonce, {
      ...getStateCookieOptions("youtube"),
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri("youtube"),
      response_type: "code",
      scope:
        "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
    });

    res.json({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    });
  });

  app.get(["/auth/youtube/callback", "/auth/youtube/callback/"], async (req, res) => {
    const error = typeof req.query["error"] === "string" ? req.query["error"] : undefined;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : undefined;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : undefined;
    const cookieNonce = req.cookies?.[getStateCookieName("youtube")] as string | undefined;

    res.clearCookie(getStateCookieName("youtube"), getStateCookieOptions("youtube"));

    const stateCheck = consumeOAuthState(state, cookieNonce, "youtube");
    if (error || !code || !stateCheck.ok) {
      res
        .status(400)
        .type("html")
        .send(
          renderOAuthCallbackHtml(
            "youtube",
            false,
            error || "OAuth state 검증에 실패했습니다. 다시 연결해 주세요."
          )
        );
      return;
    }

    try {
      const tokenParams = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: process.env["YOUTUBE_CLIENT_ID"]?.trim() || "",
        client_secret: process.env["YOUTUBE_CLIENT_SECRET"]?.trim() || "",
        code,
        redirect_uri: getRedirectUri("youtube"),
      });
      if (stateCheck.codeVerifier) {
        tokenParams.set("code_verifier", stateCheck.codeVerifier);
      }

      const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: tokenParams,
      });

      const tokenData = await safeParseExternalJson<{
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      }>(tokenResp, "YouTube OAuth");

      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(
          tokenData.error_description || tokenData.error || "YouTube 토큰 교환 실패"
        );
      }

      // Fetch connected channel display title
      let accountName = "YouTube 채널";
      let accountId: string | undefined;
      try {
        const channelResp = await fetch(
          "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
          {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
          }
        );
        if (channelResp.ok) {
          const chJson = (await channelResp.json()) as {
            items?: Array<{ id?: string; snippet?: { title?: string } }>;
          };
          const first = chJson.items?.[0];
          if (first?.snippet?.title) accountName = first.snippet.title;
          if (first?.id) accountId = first.id;
        }
      } catch {
        // Channel title lookup is optional; proceed with connected token
      }

      const sessionId = getOrCreateSessionId(req);
      saveProviderSessionToken(sessionId, "youtube", {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        tokenExpiresAt: tokenData.expires_in
          ? Date.now() + tokenData.expires_in * 1000
          : undefined,
        accountId,
        accountName,
      });

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_SESSION_COOKIE,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type("html").send(renderOAuthCallbackHtml("youtube", true));
    } catch (err) {
      console.error("YouTube OAuth callback error:", err);
      res
        .status(500)
        .type("html")
        .send(
          renderOAuthCallbackHtml(
            "youtube",
            false,
            err instanceof Error ? err.message : "YouTube 인증 처리 실패"
          )
        );
    }
  });

  app.post("/api/auth/youtube/logout", (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "Forbidden origin" });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteProviderSessionToken(sid, "youtube");
    res.json({ ok: true });
  });

  // 2) Instagram OAuth (Instagram API with Instagram Login)
  app.get("/api/auth/instagram/url", (_req, res) => {
    const clientId = process.env["INSTAGRAM_CLIENT_ID"]?.trim();
    const clientSecret = process.env["INSTAGRAM_CLIENT_SECRET"]?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error:
          "Settings > Secrets 패널에 INSTAGRAM_CLIENT_ID와 INSTAGRAM_CLIENT_SECRET을 먼저 등록해 주세요.",
      });
      return;
    }

    const { state, nonce } = createOAuthState("instagram");
    res.cookie(getStateCookieName("instagram"), nonce, {
      ...getStateCookieOptions("instagram"),
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri("instagram"),
      response_type: "code",
      scope: "instagram_business_basic,instagram_business_content_publish",
      state,
    });

    res.json({
      url: `https://www.instagram.com/oauth/authorize?${params.toString()}`,
    });
  });

  app.get(["/auth/instagram/callback", "/auth/instagram/callback/"], async (req, res) => {
    const error = typeof req.query["error"] === "string" ? req.query["error"] : undefined;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : undefined;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : undefined;
    const cookieNonce = req.cookies?.[getStateCookieName("instagram")] as string | undefined;

    res.clearCookie(getStateCookieName("instagram"), getStateCookieOptions("instagram"));

    const stateCheck = consumeOAuthState(state, cookieNonce, "instagram");
    if (error || !code || !stateCheck.ok) {
      res
        .status(400)
        .type("html")
        .send(
          renderOAuthCallbackHtml(
            "instagram",
            false,
            error || "OAuth state 검증에 실패했습니다. 다시 연결해 주세요."
          )
        );
      return;
    }

    try {
      const tokenResp = await fetch("https://api.instagram.com/oauth/access_token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: process.env["INSTAGRAM_CLIENT_ID"]?.trim() || "",
          client_secret: process.env["INSTAGRAM_CLIENT_SECRET"]?.trim() || "",
          grant_type: "authorization_code",
          redirect_uri: getRedirectUri("instagram"),
          code,
        }),
      });

      const tokenData = await safeParseExternalJson<{
        access_token?: string;
        user_id?: string | number;
        error_message?: string;
      }>(tokenResp, "Instagram OAuth");

      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_message || "Instagram 토큰 교환 실패");
      }

      let accountId = tokenData.user_id ? String(tokenData.user_id) : undefined;
      let accountName = "Instagram 계정";
      try {
        const meResp = await fetch(
          `https://graph.instagram.com/v21.0/me?fields=id,username&access_token=${encodeURIComponent(
            tokenData.access_token
          )}`
        );
        if (meResp.ok) {
          const meJson = (await meResp.json()) as { id?: string; username?: string };
          if (meJson.id) accountId = meJson.id;
          if (meJson.username) accountName = `@${meJson.username}`;
        }
      } catch {
        // Optional profile lookup
      }

      const sessionId = getOrCreateSessionId(req);
      saveProviderSessionToken(sessionId, "instagram", {
        accessToken: tokenData.access_token,
        accountId,
        accountName,
      });

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_SESSION_COOKIE,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type("html").send(renderOAuthCallbackHtml("instagram", true));
    } catch (err) {
      console.error("Instagram OAuth callback error:", err);
      res
        .status(500)
        .type("html")
        .send(
          renderOAuthCallbackHtml(
            "instagram",
            false,
            err instanceof Error ? err.message : "Instagram 인증 처리 실패"
          )
        );
    }
  });

  app.post("/api/auth/instagram/logout", (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "Forbidden origin" });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteProviderSessionToken(sid, "instagram");
    res.json({ ok: true });
  });

  // 3) Signed temporary video media endpoint for Meta Graph API Reels ingestion
  app.get("/api/publish/media/:mediaId", (req, res) => {
    const mediaId = req.params["mediaId"];
    const token = typeof req.query["token"] === "string" ? req.query["token"] : undefined;
    const item = getTempMedia(mediaId, token);
    if (!item) {
      res.status(404).send("Media not found or expired");
      return;
    }

    const totalSize = item.buffer.length;
    const rangeHeader = req.headers.range;
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", item.mimeType);
    res.setHeader("Cache-Control", "private, no-store");

    if (rangeHeader && rangeHeader.startsWith("bytes=")) {
      const [startStr, endStr] = rangeHeader.replace("bytes=", "").split("-");
      const start = Math.max(0, Number.parseInt(startStr || "0", 10) || 0);
      const end = endStr
        ? Math.min(totalSize - 1, Number.parseInt(endStr, 10) || totalSize - 1)
        : totalSize - 1;
      if (start <= end && start < totalSize) {
        const chunk = item.buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        res.setHeader("Content-Length", String(chunk.length));
        res.send(chunk);
        return;
      }
    }

    res.setHeader("Content-Length", String(totalSize));
    res.send(item.buffer);
  });

  // 4) Direct YouTube Shorts upload (no download step)
  app.post("/api/publish/youtube", upload.single("video"), async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "허용되지 않은 요청 출처(Origin)입니다." });
      return;
    }

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const ytSession = getProviderSessionToken(sid, "youtube");
    if (!ytSession?.accessToken) {
      res.status(401).json({ error: "YouTube 계정이 연결되어 있지 않습니다. 먼저 연결해 주세요." });
      return;
    }

    if (!req.file || !req.file.mimetype.startsWith("video/")) {
      res.status(400).json({ error: "유효한 쇼츠 영상 데이터가 전달되지 않았습니다." });
      return;
    }

    try {
      let accessToken = ytSession.accessToken;
      if (
        ytSession.tokenExpiresAt &&
        Date.now() > ytSession.tokenExpiresAt - 60_000 &&
        ytSession.refreshToken
      ) {
        const refreshResp = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: process.env["YOUTUBE_CLIENT_ID"]?.trim() || "",
            client_secret: process.env["YOUTUBE_CLIENT_SECRET"]?.trim() || "",
            refresh_token: ytSession.refreshToken,
            grant_type: "refresh_token",
          }),
        });
        const refreshJson = await safeParseExternalJson<{
          access_token?: string;
          expires_in?: number;
        }>(refreshResp, "YouTube 토큰 갱신");
        if (refreshResp.ok && refreshJson.access_token) {
          accessToken = refreshJson.access_token;
          if (sid) {
            saveProviderSessionToken(sid, "youtube", {
              ...ytSession,
              accessToken,
              tokenExpiresAt: refreshJson.expires_in
                ? Date.now() + refreshJson.expires_in * 1000
                : undefined,
            });
          }
        }
      }

      const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim() : "매물 쇼츠";
      const title = rawTitle.includes("#Shorts") ? rawTitle.slice(0, 100) : `${rawTitle.slice(0, 91)} #Shorts`;
      const description =
        typeof req.body?.description === "string" ? req.body.description.slice(0, 4900) : "";
      const tagsRaw = typeof req.body?.tags === "string" ? req.body.tags : "";
      const tags = tagsRaw
        .split(",")
        .map((t: string) => t.trim())
        .filter(Boolean)
        .slice(0, 15);
      const privacyStatus =
        req.body?.privacyStatus === "private" || req.body?.privacyStatus === "unlisted"
          ? req.body.privacyStatus
          : "public";

      const metadataJson = JSON.stringify({
        snippet: {
          title,
          description,
          tags,
          categoryId: "22",
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: false,
        },
      });

      const boundary = `propflow_${crypto.randomBytes(12).toString("hex")}`;
      const part1 = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n`,
        "utf8"
      );
      const part2Header = Buffer.from(
        `--${boundary}\r\nContent-Type: ${req.file.mimetype}\r\nContent-Transfer-Encoding: binary\r\n\r\n`,
        "utf8"
      );
      const closing = Buffer.from(`\r\n--${boundary}--`, "utf8");
      const multipartBody = Buffer.concat([part1, part2Header, req.file.buffer, closing]);

      const ytResp = await fetch(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": `multipart/related; boundary=${boundary}`,
            "Content-Length": String(multipartBody.length),
          },
          body: multipartBody,
        }
      );

      const ytData = await safeParseExternalJson<{
        id?: string;
        error?: { message?: string };
      }>(ytResp, "YouTube 업로드");
      if (!ytResp.ok || !ytData.id) {
        throw new Error(ytData.error?.message || `YouTube 업로드 실패 (HTTP ${ytResp.status})`);
      }

      res.json({
        ok: true,
        videoId: ytData.id,
        url: `https://www.youtube.com/shorts/${ytData.id}`,
        privacyStatus,
      });
    } catch (err) {
      console.error("YouTube upload failed:", err);
      res.status(500).json({
        error: err instanceof Error ? err.message : "YouTube 쇼츠 업로드에 실패했습니다.",
      });
    }
  });

  // 5) Direct Instagram Reels upload via signed temp media URL (no download step)
  app.post("/api/publish/instagram", upload.single("video"), async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "허용되지 않은 요청 출처(Origin)입니다." });
      return;
    }

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const igSession = getProviderSessionToken(sid, "instagram");
    if (!igSession?.accessToken || !igSession.accountId) {
      res.status(401).json({
        error: "Instagram 계정이 연결되어 있지 않습니다. 먼저 연결해 주세요.",
      });
      return;
    }

    if (!req.file || !req.file.mimetype.startsWith("video/")) {
      res.status(400).json({ error: "유효한 릴스 영상 데이터가 전달되지 않았습니다." });
      return;
    }

    const isMp4OrMov =
      req.file.mimetype.includes("mp4") || req.file.mimetype.includes("quicktime");
    if (!isMp4OrMov) {
      res.status(400).json({
        error:
          "Instagram Reels API는 MP4 형식만 지원합니다. 현재 브라우저가 WebM 녹화만 지원하여 YouTube 쇼츠 업로드를 권장하거나 최신 Chrome/Edge에서 이용해 주세요.",
      });
      return;
    }

    try {
      const { mediaId, token } = saveTempMedia(req.file.buffer, "video/mp4");
      const videoUrl = `${getAppUrl()}/api/publish/media/${mediaId}?token=${encodeURIComponent(
        token
      )}`;
      const caption =
        typeof req.body?.caption === "string" ? req.body.caption.slice(0, 2200) : "";

      const createResp = await fetch(
        `https://graph.instagram.com/v21.0/${encodeURIComponent(igSession.accountId)}/media`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            media_type: "REELS",
            video_url: videoUrl,
            caption,
            share_to_feed: "true",
            access_token: igSession.accessToken,
          }),
        }
      );

      const createJson = await safeParseExternalJson<{
        id?: string;
        error?: { message?: string };
      }>(createResp, "Instagram 릴스 생성");
      if (!createResp.ok || !createJson.id) {
        throw new Error(
          createJson.error?.message || `Instagram 컨테이너 생성 실패 (HTTP ${createResp.status})`
        );
      }

      const containerId = createJson.id;
      let statusCode = "IN_PROGRESS";
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const statusResp = await fetch(
          `https://graph.instagram.com/v21.0/${encodeURIComponent(
            containerId
          )}?fields=status_code,status&access_token=${encodeURIComponent(igSession.accessToken)}`
        );
        const statusJson = await safeParseExternalJson<{
          status_code?: string;
          status?: string;
        }>(statusResp, "Instagram 상태 확인");
        statusCode = statusJson.status_code || "IN_PROGRESS";
        if (statusCode === "FINISHED") break;
        if (statusCode === "ERROR" || statusCode === "EXPIRED") {
          throw new Error(`Instagram 릴스 처리 실패 (${statusCode}: ${statusJson.status || ""})`);
        }
      }

      if (statusCode !== "FINISHED") {
        throw new Error("Instagram 릴스 인코딩 대기 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.");
      }

      const publishResp = await fetch(
        `https://graph.instagram.com/v21.0/${encodeURIComponent(
          igSession.accountId
        )}/media_publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            creation_id: containerId,
            access_token: igSession.accessToken,
          }),
        }
      );
      const publishJson = await safeParseExternalJson<{
        id?: string;
        error?: { message?: string };
      }>(publishResp, "Instagram 릴스 게시");
      if (!publishResp.ok || !publishJson.id) {
        throw new Error(
          publishJson.error?.message || `Instagram 릴스 게시 실패 (HTTP ${publishResp.status})`
        );
      }

      res.json({
        ok: true,
        mediaId: publishJson.id,
        accountName: igSession.accountName,
      });
    } catch (err) {
      console.error("Instagram publish failed:", err);
      res.status(500).json({
        error: err instanceof Error ? err.message : "Instagram 릴스 업로드에 실패했습니다.",
      });
    }
  });

  // Ensure unmatched /api/* routes and Express middleware errors always return JSON (never HTML)
  app.all("/api/*", (_req, res) => {
    res.status(404).json({
      error: "요청하신 API 경로를 찾을 수 없습니다.",
      hint: "잠시 후 페이지를 새로고침하거나 다시 시도해 주세요.",
    });
  });

  app.use(
    (
      err: { status?: number; statusCode?: number; message?: string; type?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!req.path.startsWith("/api")) {
        next(err);
        return;
      }
      const status =
        err.type === "entity.too.large"
          ? 413
          : err.statusCode || err.status || 500;
      res.status(status).json({
        error: err.message || "서버 요청 처리 중 오류가 발생했습니다.",
        hint:
          status === 413
            ? "전송 데이터 크기가 허용 한도를 초과했습니다. 영상 길이나 용량을 줄여 주세요."
            : "잠시 후 다시 시도해 주세요.",
      });
    }
  );

  return app;
}
