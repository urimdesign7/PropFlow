import crypto from "node:crypto";

export type OAuthProvider = "youtube" | "instagram";

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const TEMP_MEDIA_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_TEMP_MEDIA = 20;

export interface ProviderTokenEntry {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  accountId?: string;
  accountName?: string;
}

interface PendingStateEntry {
  provider: OAuthProvider;
  nonceHash: string;
  codeVerifier?: string;
  expiresAt: number;
}

interface SessionEntry {
  youtube?: ProviderTokenEntry;
  instagram?: ProviderTokenEntry;
  expiresAt: number;
}

interface TempMediaEntry {
  buffer: Buffer;
  mimeType: string;
  tokenHash: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __oauthPendingStates?: Map<string, PendingStateEntry>;
  __oauthSessions?: Map<string, SessionEntry>;
  __tempPublishMedia?: Map<string, TempMediaEntry>;
};

const pendingStates = (globalStore.__oauthPendingStates ??= new Map());
const sessions = (globalStore.__oauthSessions ??= new Map());
const tempMediaStore = (globalStore.__tempPublishMedia ??= new Map());

export const SESSION_COOKIE_NAME = "oauth_session";

export function getStateCookieName(provider: OAuthProvider): string {
  return `oauth_state_nonce_${provider}`;
}

export function getCallbackPath(provider: OAuthProvider): string {
  return `/auth/${provider}/callback`;
}

export function getAppUrl(): string {
  const explicit = process.env["APP_URL"]?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  const vercelProd = process.env["VERCEL_PROJECT_PRODUCTION_URL"]?.trim();
  if (vercelProd) return `https://${vercelProd.replace(/^https?:\/\//i, "").replace(/\/+$/, "")}`;

  const vercelPreview = process.env["VERCEL_URL"]?.trim();
  if (vercelPreview) return `https://${vercelPreview.replace(/^https?:\/\//i, "").replace(/\/+$/, "")}`;

  return "http://localhost:3000";
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getRedirectUri(provider: OAuthProvider): string {
  return `${getAppUrl()}${getCallbackPath(provider)}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function createOAuthState(
  provider: OAuthProvider,
  codeVerifier?: string
): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }

  const state = crypto.randomBytes(32).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");
  pendingStates.set(state, {
    provider,
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
  expectedProvider: OAuthProvider
): { ok: true; codeVerifier?: string } | { ok: false } {
  if (!incomingState || !cookieNonce) return { ok: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { ok: false };
  pendingStates.delete(incomingState); // Single-use

  if (entry.provider !== expectedProvider || entry.expiresAt <= Date.now()) {
    return { ok: false };
  }

  if (!timingSafeHexEqual(entry.nonceHash, sha256Hex(cookieNonce))) {
    return { ok: false };
  }

  return { ok: true, codeVerifier: entry.codeVerifier };
}

export function saveProviderSessionToken(
  sessionId: string,
  provider: OAuthProvider,
  token: ProviderTokenEntry
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }

  const existing = sessions.get(sessionId);
  const nextEntry: SessionEntry = {
    ...(existing && existing.expiresAt > now ? existing : {}),
    [provider]: token,
    expiresAt: now + SESSION_TTL_MS,
  };
  sessions.set(sessionId, nextEntry);
}

export function getProviderSessionToken(
  sessionId: string | undefined,
  provider: OAuthProvider
): ProviderTokenEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry[provider] ?? null;
}

export function deleteProviderSessionToken(
  sessionId: string | undefined,
  provider: OAuthProvider
): void {
  if (!sessionId) return;
  const entry = sessions.get(sessionId);
  if (!entry) return;
  delete entry[provider];
  if (!entry.youtube && !entry.instagram) {
    sessions.delete(sessionId);
  } else {
    sessions.set(sessionId, entry);
  }
}

export function saveTempMedia(
  buffer: Buffer,
  mimeType: string
): { mediaId: string; token: string } {
  const now = Date.now();
  for (const [key, entry] of tempMediaStore.entries()) {
    if (entry.expiresAt <= now) tempMediaStore.delete(key);
  }
  while (tempMediaStore.size >= MAX_TEMP_MEDIA) {
    const oldestKey = tempMediaStore.keys().next().value;
    if (!oldestKey) break;
    tempMediaStore.delete(oldestKey);
  }

  const mediaId = crypto.randomBytes(24).toString("hex");
  const token = crypto.randomBytes(24).toString("hex");
  tempMediaStore.set(mediaId, {
    buffer,
    mimeType,
    tokenHash: sha256Hex(token),
    expiresAt: now + TEMP_MEDIA_TTL_MS,
  });
  return { mediaId, token };
}

export function getTempMedia(
  mediaId: string | undefined,
  token: string | undefined
): { buffer: Buffer; mimeType: string } | null {
  if (!mediaId || !token || !/^[a-f0-9]{32,64}$/.test(mediaId)) {
    return null;
  }
  const entry = tempMediaStore.get(mediaId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tempMediaStore.delete(mediaId);
    return null;
  }
  if (!timingSafeHexEqual(entry.tokenHash, sha256Hex(token))) {
    return null;
  }
  return { buffer: entry.buffer, mimeType: entry.mimeType };
}

export function renderOAuthCallbackHtml(
  provider: OAuthProvider,
  success: boolean,
  errorMessage?: string
): string {
  const payload = success
    ? { type: "OAUTH_AUTH_SUCCESS", provider }
    : {
        type: "OAUTH_AUTH_ERROR",
        provider,
        error: errorMessage || "Authentication failed",
      };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success
    ? "계정 연결이 완료되었습니다. 잠시 후 창이 자동으로 닫힙니다."
    : "계정 연결에 실패했습니다. 이 창을 닫고 다시 시도해 주세요.";

  return `<!doctype html>
<html lang="ko">
  <head><meta charset="utf-8" /><title>OAuth Callback</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; color: #0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
