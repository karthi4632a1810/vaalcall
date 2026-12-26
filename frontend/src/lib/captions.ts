export type CaptionLang = "en-IN" | "en-US" | "ta-IN";

export const CAPTION_LANG_OPTIONS: { code: CaptionLang; label: string; badge: string }[] = [
  { code: "en-IN", label: "English (IN)", badge: "EN" },
  { code: "en-US", label: "English (US)", badge: "EN" },
  { code: "ta-IN", label: "தமிழ் (Tamil)", badge: "தமிழ்" },
];

export const CAPTION_TOPIC = "vaal-captions";

export interface CaptionMessage {
  type: "caption";
  id: string;
  speakerId: string;
  speakerName: string;
  lang: CaptionLang;
  text: string;
  isFinal: boolean;
  ts: number;
}

interface SpeechRecognitionAlt {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlt;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionErrorLike {
  error: string;
}
interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function getCaptionBadge(lang: CaptionLang): string {
  return CAPTION_LANG_OPTIONS.find((o) => o.code === lang)?.badge ?? "EN";
}

export interface CaptionController {
  stop(): void;
}

export function startSpeechCaptions(opts: {
  lang: CaptionLang;
  onTranscript: (payload: { id: string; text: string; isFinal: boolean }) => void;
  onStatus: (status: "listening" | "unsupported" | "error", detail?: string) => void;
}): CaptionController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    opts.onStatus("unsupported", "Live speech recognition is unavailable in this browser. Incoming captions still display.");
    return { stop: () => undefined };
  }

  let stopped = false;
  let restartTimer: number | null = null;
  let recognition: SpeechRecognitionInstance | null = null;
  let utteranceId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let fatalError = false;
  let consecutiveErrors = 0;

  const startOnce = () => {
    if (stopped || fatalError) return;
    try {
      const rec = new Ctor();
      recognition = rec;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = opts.lang;

      rec.onresult = (ev) => {
        consecutiveErrors = 0;
        let interim = "";
        let finalText = "";
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const chunk = res[0]?.transcript ?? "";
          if (res.isFinal) finalText += chunk;
          else interim += chunk;
        }
        if (interim.trim()) {
          opts.onTranscript({ id: utteranceId, text: interim.trim(), isFinal: false });
        }
        if (finalText.trim()) {
          const finishedId = utteranceId;
          utteranceId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          opts.onTranscript({ id: finishedId, text: finalText.trim(), isFinal: true });
        }
      };

      rec.onerror = (ev) => {
        if (stopped) return;
        const code = ev.error;
        if (code === "no-speech" || code === "aborted") return;
        if (code === "not-allowed" || code === "service-not-allowed") {
          fatalError = true;
          opts.onStatus("error", "Speech recognition permission blocked. Check browser settings.");
          return;
        }
        if (code === "language-not-supported") {
          fatalError = true;
          opts.onStatus("error", `Selected language (${opts.lang}) is not supported by this browser.`);
          return;
        }
        consecutiveErrors += 1;
        if (code === "network" && consecutiveErrors >= 3) {
          fatalError = true;
          opts.onStatus("error", "Live caption service unreachable (requires internet in Chrome). Incoming captions still work.");
        }
      };

      rec.onend = () => {
        if (stopped || fatalError) return;
        const delay = consecutiveErrors > 0 ? Math.min(4000, 600 * consecutiveErrors) : 180;
        restartTimer = window.setTimeout(startOnce, delay);
      };

      rec.start();
      opts.onStatus("listening");
    } catch {
      if (!stopped && !fatalError) {
        restartTimer = window.setTimeout(startOnce, 900);
      }
    }
  };

  startOnce();

  return {
    stop() {
      stopped = true;
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.abort();
      } catch {
        // Ignore teardown errors
      }
      recognition = null;
    },
  };
}
