// In-memory 9:16 Shorts video encoder (Canvas + MediaRecorder + Web Audio BGM)
// Produces a ready-to-upload Blob directly in memory with zero user file download.

export interface RenderableCut {
  cutIndex: number;
  durationSec: number;
  overlayLabel: string;
  subtitle: string;
  motionEffect: string;
}

export interface RenderableProperty {
  complexName: string;
  buildYear: number;
  totalHouseholds: number;
  exclusiveAreaM2: number;
  parkingRatio: string;
}

export interface RenderShortsParams {
  photos: Array<{ url: string; label: string }>;
  cuts: RenderableCut[];
  property: RenderableProperty;
  askingPrice: string;
  includeBgm?: boolean;
  narrationAudios?: Array<string | null>;
  onProgress?: (percent: number) => void;
}

export interface RenderedShortsVideo {
  blob: Blob;
  mimeType: string;
  filename: string;
}

const CHORDS = [
  [174.61, 220.0, 261.63, 329.63],
  [164.81, 196.0, 246.94, 293.66],
  [146.83, 174.61, 220.0, 261.63],
  [130.81, 164.81, 196.0, 246.94],
];

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer | null {
  try {
    const commaIdx = dataUrl.indexOf(",");
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  } catch {
    return null;
  }
}

function pickSupportedMimeType(): { mimeType: string; ext: "mp4" | "webm" } {
  const candidates: Array<{ mime: string; ext: "mp4" | "webm" }> = [
    { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mime: "video/mp4;codecs=avc1,mp4a.40.2", ext: "mp4" },
    { mime: "video/mp4", ext: "mp4" },
    { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
  ];

  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c.mime)) {
      return { mimeType: c.mime, ext: c.ext };
    }
  }
  return { mimeType: "video/webm", ext: "webm" };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`이미지를 불러오지 못했습니다: ${url}`));
    img.src = url;
  });
}

function drawRoundedTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number
) {
  const chars = Array.from(text);
  const lines: string[] = [];
  let current = "";
  for (const ch of chars) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);

  const startY = y - (lines.length - 1) * lineHeight;
  lines.forEach((line, idx) => {
    ctx.fillText(line, x, startY + idx * lineHeight);
  });
}

export async function renderShortsVideoInMemory(
  params: RenderShortsParams
): Promise<RenderedShortsVideo> {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    throw new Error("이 브라우저는 직접 영상 인코딩(MediaRecorder)을 지원하지 않습니다.");
  }

  const width = 720;
  const height = 1280;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("캔버스 2D 컨텍스트를 초기화할 수 없습니다.");

  const loadedImages = await Promise.all(
    params.photos.map((p) => loadImage(p.url))
  );
  if (loadedImages.length === 0) {
    throw new Error("렌더링할 매물 사진이 없습니다.");
  }

  const hasNarrationInput = Boolean(
    params.narrationAudios?.some((a) => typeof a === "string" && a.length > 0)
  );
  const needsAudio = params.includeBgm !== false || hasNarrationInput;

  let audioCtx: AudioContext | null = null;
  let bgmTimer: number | null = null;
  const stream = canvas.captureStream(30);
  const decodedNarrations: Array<AudioBuffer | null> = params.cuts.map(() => null);

  if (needsAudio) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      audioCtx = new AudioCtx();
      if (audioCtx.state === "suspended") {
        await audioCtx.resume().catch(() => undefined);
      }
    }
  }

  if (audioCtx && params.narrationAudios && params.narrationAudios.length > 0) {
    await Promise.all(
      params.cuts.map(async (_, idx) => {
        const rawUrl = params.narrationAudios?.[idx];
        if (!rawUrl || !audioCtx) return;
        const buf = dataUrlToArrayBuffer(rawUrl);
        if (!buf) return;
        try {
          decodedNarrations[idx] = await audioCtx.decodeAudioData(buf);
        } catch {
          decodedNarrations[idx] = null;
        }
      })
    );
  }

  const cutPlan = params.cuts.map((cut, idx) => {
    const baseMs = Math.min(Math.max(cut.durationSec || 4, 2.5), 4.8) * 1000;
    const narBuf = decodedNarrations[idx];
    const narMs = narBuf ? Math.ceil(narBuf.duration * 1000) + 350 : 0;
    return {
      ...cut,
      durationMs: Math.min(Math.max(baseMs, narMs), 9000),
      image: loadedImages[idx % loadedImages.length],
      narrationBuffer: narBuf,
    };
  });
  const totalDurationMs = cutPlan.reduce((sum, c) => sum + c.durationMs, 0);

  if (audioCtx) {
    const dest = audioCtx.createMediaStreamDestination();
    const hasDecodedNarration = cutPlan.some((c) => Boolean(c.narrationBuffer));

    if (params.includeBgm !== false) {
      const filter = audioCtx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 900;
      const gain = audioCtx.createGain();
      gain.gain.value = hasDecodedNarration ? 0.055 : 0.14;
      filter.connect(gain);
      gain.connect(dest);

      let chordIdx = 0;
      const triggerChord = () => {
        if (!audioCtx) return;
        const now = audioCtx.currentTime;
        const chord = CHORDS[chordIdx % CHORDS.length];
        chordIdx += 1;
        chord.forEach((hz, idx) => {
          if (!audioCtx) return;
          const osc = audioCtx.createOscillator();
          const vGain = audioCtx.createGain();
          osc.type = idx % 2 === 0 ? "triangle" : "sine";
          osc.frequency.setValueAtTime(hz, now);
          vGain.gain.setValueAtTime(0.0001, now);
          vGain.gain.linearRampToValueAtTime(0.16, now + 0.12);
          vGain.gain.exponentialRampToValueAtTime(0.001, now + 2.3);
          osc.connect(vGain);
          vGain.connect(filter);
          osc.start(now);
          osc.stop(now + 2.35);
        });
      };

      triggerChord();
      bgmTimer = window.setInterval(triggerChord, 2400);
    }

    if (hasDecodedNarration) {
      const narGain = audioCtx.createGain();
      narGain.gain.value = 1.0;
      narGain.connect(dest);

      const baseStartTime = audioCtx.currentTime + 0.12;
      let offsetSec = 0;
      for (const c of cutPlan) {
        if (c.narrationBuffer) {
          const src = audioCtx.createBufferSource();
          src.buffer = c.narrationBuffer;
          src.connect(narGain);
          src.start(baseStartTime + offsetSec);
        }
        offsetSec += c.durationMs / 1000;
      }
    }

    dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
  }

  const { mimeType, ext } = pickSupportedMimeType();
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 2_800_000,
  });

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const recordingDone = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
    };
    recorder.onerror = () => reject(new Error("브라우저 영상 녹화 중 오류가 발생했습니다."));
  });

  recorder.start(250);
  const startTime = performance.now();

  await new Promise<void>((resolve) => {
    const drawFrame = (now: number) => {
      const elapsed = now - startTime;
      if (elapsed >= totalDurationMs) {
        params.onProgress?.(100);
        resolve();
        return;
      }

      params.onProgress?.(Math.min(99, Math.round((elapsed / totalDurationMs) * 100)));

      // Determine active cut
      let acc = 0;
      let active = cutPlan[0];
      let activeProgress = 0;
      for (const c of cutPlan) {
        if (elapsed < acc + c.durationMs) {
          active = c;
          activeProgress = (elapsed - acc) / c.durationMs;
          break;
        }
        acc += c.durationMs;
      }

      ctx.fillStyle = "#020617";
      ctx.fillRect(0, 0, width, height);

      // Draw image with cover fit + subtle Ken Burns motion
      const img = active.image;
      const baseScale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
      const zoomFactor =
        active.motionEffect === "zoom-out"
          ? 1.08 - activeProgress * 0.08
          : 1.0 + activeProgress * 0.08;
      const drawW = img.naturalWidth * baseScale * zoomFactor;
      const drawH = img.naturalHeight * baseScale * zoomFactor;
      const panOffset =
        active.motionEffect === "pan-left"
          ? (0.5 - activeProgress) * 28
          : active.motionEffect === "pan-right"
          ? (activeProgress - 0.5) * 28
          : 0;
      const drawX = (width - drawW) / 2 + panOffset;
      const drawY = (height - drawH) / 2;
      ctx.drawImage(img, drawX, drawY, drawW, drawH);

      // Top gradient scrim
      const topGrad = ctx.createLinearGradient(0, 0, 0, 260);
      topGrad.addColorStop(0, "rgba(2, 6, 23, 0.82)");
      topGrad.addColorStop(0.55, "rgba(2, 6, 23, 0.38)");
      topGrad.addColorStop(1, "rgba(2, 6, 23, 0)");
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, width, 260);

      // Top property header
      ctx.fillStyle = "#93C5FD";
      ctx.font = "600 24px sans-serif";
      ctx.fillText(params.property.complexName, 40, 72);

      ctx.fillStyle = "#FFFFFF";
      ctx.font = "700 34px sans-serif";
      ctx.fillText(params.askingPrice, 40, 118);

      // Bottom gradient scrim
      const botGrad = ctx.createLinearGradient(0, height - 380, 0, height);
      botGrad.addColorStop(0, "rgba(2, 6, 23, 0)");
      botGrad.addColorStop(0.4, "rgba(2, 6, 23, 0.72)");
      botGrad.addColorStop(1, "rgba(2, 6, 23, 0.92)");
      ctx.fillStyle = botGrad;
      ctx.fillRect(0, height - 380, width, 380);

      // Overlay label & Subtitle
      ctx.fillStyle = "#93C5FD";
      ctx.font = "600 24px sans-serif";
      ctx.fillText(active.overlayLabel, 40, height - 205);

      ctx.fillStyle = "#FFFFFF";
      ctx.font = "700 40px sans-serif";
      drawRoundedTextLines(ctx, active.subtitle, 40, height - 145, width - 80, 50);

      // Divider & Spec footer
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(40, height - 88);
      ctx.lineTo(width - 40, height - 88);
      ctx.stroke();

      ctx.fillStyle = "#E2E8F0";
      ctx.font = "500 21px monospace";
      const footerText = `${params.property.buildYear}년 · ${params.property.totalHouseholds}세대 · 전용 ${params.property.exclusiveAreaM2}㎡ · 주차 ${params.property.parkingRatio}`;
      ctx.fillText(footerText, 40, height - 48);

      requestAnimationFrame(drawFrame);
    };

    requestAnimationFrame(drawFrame);
  });

  if (bgmTimer !== null) window.clearInterval(bgmTimer);
  recorder.stop();
  const blob = await recordingDone;
  stream.getTracks().forEach((t) => t.stop());
  if (audioCtx) {
    await audioCtx.close().catch(() => undefined);
  }

  return {
    blob,
    mimeType: blob.type || mimeType.split(";")[0],
    filename: `propflow_shorts_${Date.now()}.${ext}`,
  };
}
