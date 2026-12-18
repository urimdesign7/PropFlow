// Browser-side preview audio engine for Pipeline 2 9:16 Shorts simulator:
// 1) Web Audio API synthesized modern lounge BGM (zero external assets, zero quota cost)
// 2) Web Speech API (ko-KR) cut-by-cut Korean narration with automatic BGM ducking

const CHORD_PROGRESSION_HZ: number[][] = [
  // Fmaj7 -> Em7 -> Dm7 -> Cmaj7 (warm lo-fi real-estate lounge voicing)
  [174.61, 220.0, 261.63, 329.63],
  [164.81, 196.0, 246.94, 293.66],
  [146.83, 174.61, 220.0, 261.63],
  [130.81, 164.81, 196.0, 246.94],
];

const BASS_NOTES_HZ: number[] = [87.31, 82.41, 73.42, 65.41];

export class LoungeBgmEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private stepTimer: number | null = null;
  private isRunning = false;
  private isDucked = false;
  private chordIdx = 0;
  private beatIdx = 0;

  public unlock(): void {
    if (typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = "lowpass";
      this.filter.frequency.value = 920;
      this.filter.Q.value = 0.7;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.0001;

      this.filter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  public start(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.isRunning) return;

    this.isRunning = true;
    const now = this.ctx.currentTime;
    const targetGain = this.isDucked ? 0.045 : 0.11;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(
      Math.max(this.masterGain.gain.value, 0.0001),
      now
    );
    this.masterGain.gain.linearRampToValueAtTime(targetGain, now + 0.35);

    this.triggerStep();
    this.stepTimer = window.setInterval(() => {
      this.triggerStep();
    }, 600); // 100 BPM quarter-note groove; chord changes every 4 beats (2.4s)
  }

  public stop(): void {
    this.isRunning = false;
    if (this.stepTimer !== null) {
      window.clearInterval(this.stepTimer);
      this.stepTimer = null;
    }
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    }
  }

  public setDucked(ducked: boolean): void {
    this.isDucked = ducked;
    if (!this.ctx || !this.masterGain || !this.isRunning) return;
    const now = this.ctx.currentTime;
    const target = ducked ? 0.042 : 0.11;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
    this.masterGain.gain.linearRampToValueAtTime(target, now + 0.22);
  }

  public dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.masterGain = null;
      this.filter = null;
    }
  }

  private triggerStep(): void {
    if (!this.ctx || !this.filter || !this.isRunning) return;
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }

    const now = this.ctx.currentTime;
    const beatInBar = this.beatIdx % 4;

    if (beatInBar === 0) {
      const chord = CHORD_PROGRESSION_HZ[this.chordIdx % CHORD_PROGRESSION_HZ.length];
      const bassHz = BASS_NOTES_HZ[this.chordIdx % BASS_NOTES_HZ.length];
      this.playWarmChord(chord, bassHz, now, 2.3);
      this.chordIdx += 1;
    }

    // Gentle lounge pulse on beats 0 and 2, soft high pluck on beat 3
    if (beatInBar === 0 || beatInBar === 2) {
      this.playSoftPulse(now);
    } else if (beatInBar === 3) {
      const chord =
        CHORD_PROGRESSION_HZ[
          (this.chordIdx - 1 + CHORD_PROGRESSION_HZ.length) %
            CHORD_PROGRESSION_HZ.length
        ];
      this.playTopNote(chord[3] * 2, now);
    }

    this.beatIdx += 1;
  }

  private playWarmChord(
    freqs: number[],
    bassHz: number,
    startTime: number,
    durationSec: number
  ): void {
    if (!this.ctx || !this.filter) return;

    // Warm sub bass
    const bassOsc = this.ctx.createOscillator();
    const bassGain = this.ctx.createGain();
    bassOsc.type = "sine";
    bassOsc.frequency.setValueAtTime(bassHz, startTime);
    bassGain.gain.setValueAtTime(0.0001, startTime);
    bassGain.gain.linearRampToValueAtTime(0.32, startTime + 0.08);
    bassGain.gain.exponentialRampToValueAtTime(0.001, startTime + durationSec);
    bassOsc.connect(bassGain);
    bassGain.connect(this.filter);
    bassOsc.start(startTime);
    bassOsc.stop(startTime + durationSec + 0.05);

    // Soft electric-piano pad voices
    freqs.forEach((hz, idx) => {
      if (!this.ctx || !this.filter) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = idx % 2 === 0 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(hz, startTime);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(0.14, startTime + 0.14 + idx * 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + durationSec);
      osc.connect(gain);
      gain.connect(this.filter);
      osc.start(startTime);
      osc.stop(startTime + durationSec + 0.05);
    });
  }

  private playSoftPulse(startTime: number): void {
    if (!this.ctx || !this.filter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(115, startTime);
    osc.frequency.exponentialRampToValueAtTime(48, startTime + 0.14);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.26, startTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.16);
    osc.connect(gain);
    gain.connect(this.filter);
    osc.start(startTime);
    osc.stop(startTime + 0.18);
  }

  private playTopNote(hz: number, startTime: number): void {
    if (!this.ctx || !this.filter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(hz, startTime);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.06, startTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.45);
    osc.connect(gain);
    gain.connect(this.filter);
    osc.start(startTime);
    osc.stop(startTime + 0.48);
  }
}

export function isSpeechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function stopKoreanNarration(): void {
  if (!isSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore browser speech cancellation errors
  }
}

export function speakKoreanNarration(
  text: string,
  callbacks?: {
    onStart?: () => void;
    onEnd?: () => void;
  }
): () => void {
  const cleanText = text.trim();
  if (!cleanText || !isSpeechSupported()) {
    callbacks?.onEnd?.();
    return () => undefined;
  }

  let cancelled = false;
  stopKoreanNarration();

  const utterance = new SpeechSynthesisUtterance(cleanText);
  utterance.lang = "ko-KR";
  utterance.rate = 1.05;
  utterance.pitch = 1.0;
  utterance.volume = 1.0;

  const voices = window.speechSynthesis.getVoices();
  const koreanVoice =
    voices.find((v) => v.lang.toLowerCase().startsWith("ko") && v.localService) ??
    voices.find((v) => v.lang.toLowerCase().startsWith("ko"));
  if (koreanVoice) {
    utterance.voice = koreanVoice;
  }

  let finished = false;
  const finishOnce = () => {
    if (finished || cancelled) return;
    finished = true;
    callbacks?.onEnd?.();
  };

  utterance.onstart = () => {
    if (!cancelled) callbacks?.onStart?.();
  };
  utterance.onend = finishOnce;
  utterance.onerror = finishOnce;

  // Fallback timer in case speechSynthesis hangs without firing onend
  const estimatedMs = Math.max(3200, Math.min(cleanText.length * 190 + 1200, 9500));
  const fallbackTimer = window.setTimeout(finishOnce, estimatedMs);

  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    window.clearTimeout(fallbackTimer);
    finishOnce();
  }

  return () => {
    cancelled = true;
    window.clearTimeout(fallbackTimer);
    stopKoreanNarration();
  };
}

let activeAudioEl: HTMLAudioElement | null = null;

export function stopWavAudioNarration(): void {
  if (!activeAudioEl) return;
  try {
    activeAudioEl.pause();
    activeAudioEl.currentTime = 0;
    activeAudioEl.src = "";
  } catch {
    // Ignore audio stop errors
  }
  activeAudioEl = null;
}

export function playWavAudioNarration(
  dataUrl: string,
  callbacks?: {
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): () => void {
  if (typeof window === "undefined" || !dataUrl) {
    callbacks?.onEnd?.();
    return () => undefined;
  }

  let cancelled = false;
  let finished = false;
  stopKoreanNarration();
  stopWavAudioNarration();

  const audio = new Audio(dataUrl);
  audio.volume = 1.0;
  activeAudioEl = audio;

  let fallbackTimer = window.setTimeout(() => {
    finishOnce();
  }, 11000);

  const finishOnce = () => {
    if (finished || cancelled) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    if (activeAudioEl === audio) {
      activeAudioEl = null;
    }
    callbacks?.onEnd?.();
  };

  audio.onloadedmetadata = () => {
    if (cancelled || finished) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(
        finishOnce,
        Math.min(Math.ceil(audio.duration * 1000) + 800, 14000)
      );
    }
  };

  audio.onplay = () => {
    if (!cancelled) callbacks?.onStart?.();
  };

  audio.onended = finishOnce;

  audio.onerror = () => {
    if (finished || cancelled) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    if (activeAudioEl === audio) {
      activeAudioEl = null;
    }
    if (callbacks?.onError) {
      callbacks.onError();
    } else {
      callbacks?.onEnd?.();
    }
  };

  void audio.play().catch(() => {
    if (finished || cancelled) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    if (activeAudioEl === audio) {
      activeAudioEl = null;
    }
    if (callbacks?.onError) {
      callbacks.onError();
    } else {
      callbacks?.onEnd?.();
    }
  });

  return () => {
    cancelled = true;
    window.clearTimeout(fallbackTimer);
    if (activeAudioEl === audio) {
      stopWavAudioNarration();
    } else {
      try {
        audio.pause();
        audio.src = "";
      } catch {
        // Ignore cleanup errors
      }
    }
  };
}

