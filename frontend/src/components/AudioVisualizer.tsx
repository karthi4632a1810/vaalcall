import { useEffect, useRef, useState } from "react";
import type { Track } from "livekit-client";

const BAR_COUNT = 5;

// Shared AudioContext lazily resumed on user gesture to avoid browser context limits.
let sharedAudioCtx: AudioContext | null = null;
function getAudioContext(): AudioContext | null {
  try {
    if (!sharedAudioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      sharedAudioCtx = new Ctor();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function useAudioLevels(track: Track | undefined, isMuted: boolean): {
  levels: number[];
  energy: number;
} {
  const [levels, setLevels] = useState<number[]>(() => Array(BAR_COUNT).fill(0.14));
  const [energy, setEnergy] = useState(0);

  useEffect(() => {
    const mediaTrack = track?.mediaStreamTrack;
    if (!mediaTrack || isMuted || mediaTrack.readyState !== "live") {
      setLevels(Array(BAR_COUNT).fill(0.14));
      setEnergy(0);
      return;
    }

    const ctx = getAudioContext();
    if (!ctx) return;

    const stream = new MediaStream([mediaTrack]);
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let rafId = 0;
    let lastUpdate = 0;

    try {
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
    } catch {
      return;
    }

    const bins = new Uint8Array(analyser.frequencyBinCount);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    const tick = (now: number) => {
      if (now - lastUpdate >= (reduced ? 180 : 60)) {
        lastUpdate = now;
        analyser!.getByteFrequencyData(bins);
        // Sample lower/mid voice frequencies (bins 1..20)
        const next: number[] = [];
        let sum = 0;
        const step = 3;
        for (let i = 0; i < BAR_COUNT; i += 1) {
          let peak = 0;
          const start = 1 + i * step;
          for (let j = 0; j < step; j += 1) {
            const v = bins[start + j] ?? 0;
            if (v > peak) peak = v;
          }
          const norm = Math.max(0.14, Math.min(1, peak / 195));
          next.push(norm);
          sum += norm;
        }
        setLevels(next);
        const avg = sum / BAR_COUNT;
        setEnergy(avg < 0.18 ? 0 : Math.min(1, (avg - 0.14) / 0.7));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // Ignore teardown errors
      }
    };
  }, [track, isMuted]);

  return { levels, energy };
}

export function AudioBars({
  levels,
  active,
  size = "sm",
}: {
  levels: number[];
  active: boolean;
  size?: "sm" | "lg";
}) {
  return (
    <span
      className={`audio-bars ${size}${active ? " active" : ""}`}
      aria-hidden="true"
    >
      {levels.map((lv, idx) => (
        <span
          key={idx}
          className="audio-bar"
          style={{
            height: `${Math.round((active ? lv : 0.18) * 100)}%`,
          }}
        />
      ))}
    </span>
  );
}
