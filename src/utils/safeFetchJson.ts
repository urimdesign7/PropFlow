export interface SafeJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  errorMessage?: string;
  hint?: string;
}

export async function parseJsonResponse<T = Record<string, unknown>>(
  resp: Response
): Promise<SafeJsonResult<T>> {
  let rawText = "";
  try {
    rawText = await resp.text();
  } catch {
    return {
      ok: false,
      status: resp.status,
      data: null,
      errorMessage: "서버 응답 본문을 읽는 중 네트워크 오류가 발생했습니다.",
      hint: "네트워크 연결 상태를 확인한 뒤 잠시 후 다시 시도해 주세요.",
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: resp.ok,
      status: resp.status,
      data: null,
      errorMessage: resp.ok
        ? undefined
        : `서버가 빈 응답을 반환했습니다 (HTTP ${resp.status}).`,
      hint: resp.ok ? undefined : "잠시 후 다시 시도해 주세요.",
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    return {
      ok: resp.ok,
      status: resp.status,
      data: parsed,
    };
  } catch {
    const isHtml =
      trimmed.startsWith("<") ||
      trimmed.toLowerCase().includes("<html") ||
      trimmed.toLowerCase().includes("<!doctype");

    if (isHtml) {
      if (resp.status === 504 || resp.status === 502 || resp.status === 408) {
        return {
          ok: false,
          status: resp.status,
          data: null,
          errorMessage: `서버 응답 지연으로 게이트웨이 시간 초과가 발생했습니다 (HTTP ${resp.status}).`,
          hint: "AI 모델 요청이 일시적으로 지연되어 프록시 대기 시간을 초과했습니다. 10~20초 후 다시 실행해 주세요.",
        };
      }
      if (resp.status === 413) {
        return {
          ok: false,
          status: resp.status,
          data: null,
          errorMessage: "업로드한 파일 또는 요청 크기가 서버 허용 한도를 초과했습니다 (HTTP 413).",
          hint: "영상 길이나 사진 용량을 줄인 뒤 다시 시도해 주세요.",
        };
      }
      return {
        ok: false,
        status: resp.status,
        data: null,
        errorMessage: `서버가 JSON 대신 HTML 오류 페이지를 반환했습니다 (HTTP ${resp.status || 500}).`,
        hint: "일시적인 프록시 또는 서버 혼잡일 수 있습니다. 10~20초 후 다시 시도해 주세요.",
      };
    }

    return {
      ok: false,
      status: resp.status,
      data: null,
      errorMessage: `서버 응답 형식을 해석할 수 없습니다 (HTTP ${resp.status}).`,
      hint: "잠시 후 다시 시도해 주세요.",
    };
  }
}
