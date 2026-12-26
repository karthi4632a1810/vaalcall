let audioCtx: AudioContext | null = null;
let ringTimer: number | null = null;

function getCtx(): AudioContext | null {
  try {
    if (!audioCtx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume().catch(() => undefined);
    return audioCtx;
  } catch {
    return null;
  }
}

function beep(freq: number, durationSec: number, gainValue = 0.05, delaySec = 0) {
  const ctx = getCtx();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + delaySec);
  gain.gain.exponentialRampToValueAtTime(gainValue, ctx.currentTime + delaySec + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delaySec + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + delaySec);
  osc.stop(ctx.currentTime + delaySec + durationSec + 0.05);
}

export function startRingtone(mode: "incoming" | "outgoing") {
  stopRingtone();
  const play = () => {
    if (mode === "incoming") {
      beep(523.25, 0.24, 0.055, 0);
      beep(659.25, 0.34, 0.055, 0.22);
    } else {
      beep(440, 0.45, 0.025, 0);
    }
  };
  play();
  ringTimer = window.setInterval(play, mode === "incoming" ? 2100 : 3000);
}

export function stopRingtone() {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }
}

export function playHangupTone() {
  beep(392, 0.14, 0.04, 0);
  beep(293.66, 0.22, 0.04, 0.12);
}
