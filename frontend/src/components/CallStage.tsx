import { useEffect, useRef, useState } from "react";
import {
  ConnectionQuality,
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  type Participant,
  type RemoteParticipant,
  type RemoteTrackPublication,
  type TrackPublication,
} from "livekit-client";
import {
  Captions,
  CaptionsOff,
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Settings2,
  Signal,
  Video,
  VideoOff,
  Volume2,
  X,
} from "lucide-react";
import { apiRequest } from "../lib/api";
import { resolveLiveKitUrl } from "../lib/config";
import {
  CAPTION_LANG_OPTIONS,
  CAPTION_TOPIC,
  getCaptionBadge,
  isSpeechRecognitionSupported,
  startSpeechCaptions,
  type CaptionLang,
  type CaptionMessage,
} from "../lib/captions";
import type { ActiveCallSession, MediaTokenResponse } from "../types";
import { Avatar } from "./Avatar";
import { AudioBars, useAudioLevels } from "./AudioVisualizer";

interface CallStageProps {
  session: ActiveCallSession;
  onAccept: () => void;
  onDecline: () => void;
  onCancel: () => void;
  onEnd: () => void;
  onConnected: () => void;
}

interface ParticipantTileData {
  identity: string;
  avatarName: string;
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  quality: ConnectionQuality;
  cameraTrack?: Track;
  audioTrack?: Track;
}

function ParticipantTile({ tile }: { tile: ParticipantTileData }) {
  const { levels, energy } = useAudioLevels(tile.audioTrack, tile.isMuted);
  const voiceActive = !tile.isMuted && (tile.isSpeaking || energy > 0.08);
  const ringScale = 1 + energy * 0.28;

  return (
    <div className={`participant-tile${voiceActive ? " speaking" : ""}`}>
      {tile.cameraTrack ? (
        <VideoElement track={tile.cameraTrack} mirror={tile.isLocal} />
      ) : (
        <div className="voice-avatar-stage">
          <div className="voice-avatar-wrap">
            <span
              className={`voice-ring${voiceActive ? " active" : ""}`}
              style={{
                transform: `scale(${ringScale.toFixed(3)})`,
                opacity: voiceActive ? 0.35 + energy * 0.55 : 0,
              }}
              aria-hidden="true"
            />
            <span
              className={`voice-ring outer${voiceActive ? " active" : ""}`}
              style={{
                transform: `scale(${(1 + energy * 0.48).toFixed(3)})`,
                opacity: voiceActive ? 0.16 + energy * 0.35 : 0,
              }}
              aria-hidden="true"
            />
            <Avatar name={tile.avatarName} size={92} />
          </div>
          <AudioBars levels={levels} active={voiceActive} size="lg" />
        </div>
      )}
      <div className="tile-footer">
        <span className="tile-label">
          {tile.isMuted ? (
            <MicOff size={13} />
          ) : (
            <AudioBars levels={levels} active={voiceActive} size="sm" />
          )}
          <span>{tile.name}</span>
        </span>
      </div>
    </div>
  );
}

function getHttpsUrl(): string {
  return `https://${window.location.hostname}:1499${window.location.pathname}${window.location.search}`;
}

function describeMediaError(err: unknown, device: "Microphone" | "Camera" | "Screen share"): string {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return `${device} requires HTTPS on LAN. Open ${getHttpsUrl()} and try again.`;
  }
  const name = (err as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return `${device} permission was denied. Allow access in your browser site settings.`;
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return `No ${device.toLowerCase()} device was found on this computer.`;
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return `${device} is already in use by another app or browser tab.`;
  }
  return `Could not enable ${device.toLowerCase()}. Check device permissions and connection.`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function getQualityLabel(q: ConnectionQuality): string {
  switch (q) {
    case ConnectionQuality.Excellent:
      return "Excellent";
    case ConnectionQuality.Good:
      return "Good";
    case ConnectionQuality.Poor:
      return "Poor";
    case ConnectionQuality.Lost:
      return "Reconnecting";
    default:
      return "Connected";
  }
}

function VideoElement({
  track,
  mirror,
}: {
  track: Track;
  mirror?: boolean;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted={mirror} className={mirror ? "mirror" : undefined} />;
}

export function CallStage({
  session,
  onAccept,
  onDecline,
  onCancel,
  onEnd,
  onConnected,
}: CallStageProps) {
  const { call, direction, peerLabel, isGroup, phase } = session;
  const isMediaPhase = phase === "connecting" || phase === "active";

  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const connectedCallIdRef = useRef<string | null>(null);

  const [connState, setConnState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [tiles, setTiles] = useState<ParticipantTileData[]>([]);
  const [screenShareTrack, setScreenShareTrack] = useState<{ track: Track; owner: string } | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(call.type === "VIDEO");
  const [screenEnabled, setScreenEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [ringRemaining, setRingRemaining] = useState<number | null>(null);

  const [showDevices, setShowDevices] = useState(false);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMic, setSelectedMic] = useState("");
  const [selectedCam, setSelectedCam] = useState("");
  const [selectedSpeaker, setSelectedSpeaker] = useState("");

  const [captionsEnabled, setCaptionsEnabled] = useState(() =>
    typeof window !== "undefined" ? isSpeechRecognitionSupported() : false,
  );
  const [captionLang, setCaptionLang] = useState<CaptionLang>(() => {
    try {
      const saved = window.localStorage.getItem("vaal:caption-lang");
      if (saved === "en-IN" || saved === "en-US" || saved === "ta-IN") return saved;
    } catch {
      // Ignore storage access errors
    }
    return "en-IN";
  });
  const [captions, setCaptions] = useState<CaptionMessage[]>([]);
  const [captionHint, setCaptionHint] = useState<string | null>(null);

  useEffect(() => {
    if (phase !== "ringing" || !call.ringingExpiresAt) {
      setRingRemaining(null);
      return;
    }
    const update = () => {
      const ms = new Date(call.ringingExpiresAt!).getTime() - Date.now();
      setRingRemaining(Math.max(0, Math.ceil(ms / 1000)));
    };
    update();
    const t = window.setInterval(update, 500);
    return () => window.clearInterval(t);
  }, [phase, call.ringingExpiresAt]);

  useEffect(() => {
    if (phase !== "active" && connState !== ConnectionState.Connected) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const t = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => window.clearInterval(t);
  }, [phase, connState]);

  function snapshotRoom(room: Room) {
    const participants: Participant[] = [
      room.localParticipant,
      ...Array.from(room.remoteParticipants.values()),
    ];
    let shared: { track: Track; owner: string } | null = null;
    const nextTiles: ParticipantTileData[] = participants.map((p) => {
      const isLocal = p === room.localParticipant;
      const camPub = p.getTrackPublication(Track.Source.Camera) as TrackPublication | undefined;
      const camTrack = camPub?.track && !camPub.isMuted ? camPub.track : undefined;
      const micPub = p.getTrackPublication(Track.Source.Microphone) as TrackPublication | undefined;
      const audioTrack = micPub?.track && !micPub.isMuted ? micPub.track : undefined;
      const screenPub = p.getTrackPublication(Track.Source.ScreenShare) as TrackPublication | undefined;
      if (screenPub?.track && !screenPub.isMuted && !shared) {
        shared = {
          track: screenPub.track,
          owner: isLocal ? "You" : p.name || p.identity,
        };
      }
      const baseName = p.name || p.identity;
      return {
        identity: p.identity,
        avatarName: baseName,
        name: isLocal ? `${baseName} (You)` : baseName,
        isLocal,
        isSpeaking: p.isSpeaking,
        isMuted: !p.isMicrophoneEnabled,
        quality: p.connectionQuality,
        cameraTrack: camTrack,
        audioTrack,
      };
    });
    setTiles(nextTiles);
    setScreenShareTrack(shared);
    setMicEnabled(room.localParticipant.isMicrophoneEnabled);
    setCamEnabled(room.localParticipant.isCameraEnabled);
    setScreenEnabled(room.localParticipant.isScreenShareEnabled);
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(list.filter((d) => d.kind === "audioinput"));
      setVideoInputs(list.filter((d) => d.kind === "videoinput"));
      setAudioOutputs(list.filter((d) => d.kind === "audiooutput"));
    } catch {
      // Ignore permission-restricted enumeration errors
    }
  }

  useEffect(() => {
    if (!isMediaPhase || connectedCallIdRef.current === call.id) return;
    connectedCallIdRef.current = call.id;
    let cancelled = false;

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
    });
    roomRef.current = room;

    const refresh = () => {
      if (!cancelled) snapshotRoom(room);
    };

    room
      .on(RoomEvent.ConnectionStateChanged, (st) => {
        if (!cancelled) setConnState(st);
      })
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.ConnectionQualityChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.TrackSubscribed, (track, _pub: RemoteTrackPublication, _p: RemoteParticipant) => {
        if (track.kind === Track.Kind.Audio && audioContainerRef.current) {
          const el = track.attach();
          el.dataset.lkSid = track.sid ?? "";
          audioContainerRef.current.appendChild(el);
        }
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((el) => el.remove());
        refresh();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (!cancelled) setAudioBlocked(!room.canPlaybackAudio);
      })
      .on(RoomEvent.DataReceived, (payload: Uint8Array, _participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
        if (cancelled || topic !== CAPTION_TOPIC) return;
        try {
          const decoded = new TextDecoder().decode(payload);
          const msg = JSON.parse(decoded) as CaptionMessage;
          if (msg.type !== "caption" || !msg.text) return;
          setCaptions((prev) => {
            const key = `${msg.speakerId}:${msg.id}`;
            const next = prev.filter((c) => `${c.speakerId}:${c.id}` !== key);
            next.push({ ...msg, ts: Date.now() });
            return next.slice(-6);
          });
        } catch {
          // Ignore malformed data messages
        }
      });

    (async () => {
      try {
        setMediaNotice(null);
        const media = await apiRequest<MediaTokenResponse>(`/calls/${call.id}/token`, {
          method: "POST",
        });
        if (cancelled) return;
        const lkUrl = resolveLiveKitUrl(media.url);
        await room.connect(lkUrl, media.token, { autoSubscribe: true });
        if (cancelled) {
          await room.disconnect();
          return;
        }
        setAudioBlocked(!room.canPlaybackAudio);
        onConnected();
        snapshotRoom(room);

        // Publish mic/camera best-effort so listen-only devices still stay in the call.
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          if (!cancelled) {
            setMediaNotice(
              `Microphone and camera are blocked on plain HTTP. Open ${getHttpsUrl()} for calls on this network.`,
            );
          }
        } else {
          const warnings: string[] = [];
          try {
            await room.localParticipant.setMicrophoneEnabled(true);
          } catch (e) {
            warnings.push(describeMediaError(e, "Microphone"));
          }
          if (call.type === "VIDEO") {
            try {
              await room.localParticipant.setCameraEnabled(true);
            } catch (e) {
              warnings.push(describeMediaError(e, "Camera"));
            }
          }
          if (warnings.length > 0 && !cancelled) {
            setMediaNotice(warnings.join(" "));
          }
        }
        await refreshDevices();
        refresh();
      } catch (err) {
        if (!cancelled) {
          setMediaNotice(err instanceof Error ? err.message : "Could not connect to media server.");
        }
      }
    })();

    return () => {
      cancelled = true;
      connectedCallIdRef.current = null;
      if (audioContainerRef.current) audioContainerRef.current.innerHTML = "";
      void room.disconnect();
      roomRef.current = null;
    };
  }, [isMediaPhase, call.id, call.type]);

  // Persist caption language selection
  useEffect(() => {
    try {
      window.localStorage.setItem("vaal:caption-lang", captionLang);
    } catch {
      // Ignore storage access errors
    }
  }, [captionLang]);

  // Auto-expire old caption lines so the live strip stays uncluttered
  useEffect(() => {
    if (captions.length === 0) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setCaptions((prev) =>
        prev.filter((c) => now - c.ts < (c.isFinal ? 9000 : 6000)),
      );
    }, 1000);
    return () => window.clearInterval(t);
  }, [captions.length]);

  // Capture local speech and broadcast live captions over LiveKit data channel
  useEffect(() => {
    const room = roomRef.current;
    if (
      !isMediaPhase ||
      !captionsEnabled ||
      !micEnabled ||
      connState !== ConnectionState.Connected ||
      !room ||
      !window.isSecureContext
    ) {
      setCaptionHint(null);
      return;
    }

    const encoder = new TextEncoder();
    const controller = startSpeechCaptions({
      lang: captionLang,
      onStatus: (st, detail) => {
        if (st === "listening") setCaptionHint(null);
        else setCaptionHint(detail ?? "Captions unavailable.");
      },
      onTranscript: ({ id, text, isFinal }) => {
        const speakerId = room.localParticipant.identity || "local";
        const speakerName = room.localParticipant.name || "You";
        const msg: CaptionMessage = {
          type: "caption",
          id,
          speakerId,
          speakerName,
          lang: captionLang,
          text,
          isFinal,
          ts: Date.now(),
        };
        setCaptions((prev) => {
          const key = `${msg.speakerId}:${msg.id}`;
          const next = prev.filter((c) => `${c.speakerId}:${c.id}` !== key);
          next.push(msg);
          return next.slice(-6);
        });
        void room.localParticipant
          .publishData(encoder.encode(JSON.stringify(msg)), {
            reliable: false,
            topic: CAPTION_TOPIC,
          })
          .catch(() => undefined);
      },
    });

    return () => {
      controller.stop();
    };
  }, [isMediaPhase, captionsEnabled, micEnabled, connState, captionLang]);

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.localParticipant.setMicrophoneEnabled(!room.localParticipant.isMicrophoneEnabled);
      snapshotRoom(room);
    } catch (err) {
      setMediaNotice(describeMediaError(err, "Microphone"));
    }
  }

  async function toggleCam() {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.localParticipant.setCameraEnabled(!room.localParticipant.isCameraEnabled);
      snapshotRoom(room);
    } catch (err) {
      setMediaNotice(describeMediaError(err, "Camera"));
    }
  }

  async function toggleScreen() {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.localParticipant.setScreenShareEnabled(!room.localParticipant.isScreenShareEnabled);
      snapshotRoom(room);
    } catch (err) {
      setMediaNotice(describeMediaError(err, "Screen share"));
    }
  }

  async function switchDevice(kind: "audioinput" | "videoinput" | "audiooutput", deviceId: string) {
    const room = roomRef.current;
    if (!room || !deviceId) return;
    try {
      await room.switchActiveDevice(kind, deviceId);
      if (kind === "audioinput") setSelectedMic(deviceId);
      if (kind === "videoinput") setSelectedCam(deviceId);
      if (kind === "audiooutput") setSelectedSpeaker(deviceId);
    } catch {
      setMediaNotice("Could not switch to the selected device.");
    }
  }

  async function enableAudio() {
    const room = roomRef.current;
    if (!room) return;
    await room.startAudio().catch(() => undefined);
    setAudioBlocked(!room.canPlaybackAudio);
  }

  const localTile = tiles.find((t) => t.isLocal);
  const statusText =
    phase === "ringing"
      ? direction === "incoming"
        ? "Incoming call"
        : "Ringing"
      : connState === ConnectionState.Connected
        ? formatDuration(elapsedSec)
        : connState === ConnectionState.Reconnecting
          ? "Reconnecting…"
          : "Connecting media…";

  return (
    <div className="call-stage" role="dialog" aria-modal="true" aria-label={`Call with ${peerLabel}`}>
      <div ref={audioContainerRef} hidden />

      <header className="call-topbar">
        <div className="call-title-group">
          <Avatar name={peerLabel} size={32} />
          <div>
            <h2>{peerLabel}</h2>
            <div className="call-meta tabular">
              {call.type === "VIDEO" ? "Video call" : "Voice call"}
              {isGroup ? " (group)" : ""} · {statusText}
            </div>
          </div>
        </div>
        {isMediaPhase && localTile && (
          <div className="pill" style={{ background: "rgba(255,255,255,0.09)", color: "#e2ecef" }}>
            <Signal size={14} />
            <span>{getQualityLabel(localTile.quality)}</span>
          </div>
        )}
      </header>

      {phase === "ringing" ? (
        <div className="call-ring-center">
          <div className="ring-halo">
            <Avatar name={peerLabel} size={96} presence="online" largeDot />
          </div>
          <h3>{peerLabel}</h3>
          <p>
            {direction === "incoming"
              ? `${call.type === "VIDEO" ? "Video" : "Voice"} call${isGroup ? " invitation" : ""}`
              : "Waiting for answer…"}
            {ringRemaining !== null ? ` (${ringRemaining}s)` : ""}
          </p>

          <div className="ring-actions">
            {direction === "incoming" ? (
              <>
                <button type="button" className="ring-btn accept" onClick={onAccept}>
                  {call.type === "VIDEO" ? <Video size={20} /> : <Phone size={20} />}
                  Accept call
                </button>
                <button type="button" className="ring-btn decline" onClick={onDecline}>
                  <PhoneOff size={20} />
                  Decline
                </button>
              </>
            ) : (
              <button type="button" className="ring-btn decline" onClick={onCancel}>
                <PhoneOff size={20} />
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {audioBlocked && (
            <div className="call-banner">
              <span>Your browser paused incoming audio playback.</span>
              <button type="button" className="btn btn-primary" onClick={enableAudio}>
                <Volume2 size={16} />
                Enable audio
              </button>
            </div>
          )}
          {mediaNotice && (
            <div className="call-banner">
              <span>
                {mediaNotice}{" "}
                {!window.isSecureContext && (
                  <a
                    href={getHttpsUrl()}
                    style={{ color: "#ffffff", fontWeight: 600, textDecoration: "underline" }}
                  >
                    Switch to HTTPS
                  </a>
                )}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ color: "#fde68a" }}
                onClick={() => setMediaNotice(null)}
                aria-label="Dismiss notice"
              >
                <X size={16} />
              </button>
            </div>
          )}

          <div className="call-media-area">
            {screenShareTrack && (
              <div className="screen-stage">
                <VideoElement track={screenShareTrack.track} />
                <div className="tile-footer">
                  <span className="tile-label">Screen shared by {screenShareTrack.owner}</span>
                </div>
              </div>
            )}

            <div
              className={`tile-grid${
                screenShareTrack
                  ? " side-strip"
                  : tiles.length <= 1
                    ? " single"
                    : tiles.length === 2
                      ? " pair"
                      : ""
              }`}
            >
              {tiles.map((tile) => (
                <ParticipantTile key={tile.identity} tile={tile} />
              ))}
              {tiles.length === 0 && (
                <div className="participant-tile">
                  <Avatar name={peerLabel} size={74} />
                  <div className="tile-footer">
                    <span className="tile-label">Connecting to room…</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {captionsEnabled && (
            <div className="caption-overlay" aria-live="polite" aria-label="Live captions">
              <div className="caption-box">
                {captions.slice(-3).map((line) => {
                  const isSelf = line.speakerId === roomRef.current?.localParticipant.identity;
                  return (
                    <div
                      key={`${line.speakerId}:${line.id}`}
                      className={`caption-line${line.isFinal ? "" : " interim"}`}
                    >
                      <span className="caption-speaker">
                        {isSelf ? "You" : line.speakerName}
                      </span>
                      <span className="caption-lang-badge">{getCaptionBadge(line.lang)}</span>
                      <span className="caption-text">{line.text}</span>
                    </div>
                  );
                })}
                {captions.length === 0 && (
                  <div className="caption-empty">
                    {captionHint ??
                      (captionLang === "ta-IN"
                        ? "நேரடி வசனங்கள் தயார் — தமிழில் பேசுங்கள்…"
                        : `Live captions ready (${CAPTION_LANG_OPTIONS.find((o) => o.code === captionLang)?.label}) — speak to see text…`)}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="call-dock-wrap">
            {showDevices && (
              <div className="device-popover" role="group" aria-label="Media devices">
                <div className="pane-title-row">
                  <strong style={{ fontSize: 13.5 }}>Devices</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ color: "#a4b5be", width: 28, height: 28 }}
                    onClick={() => setShowDevices(false)}
                    aria-label="Close device menu"
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="field">
                  <label htmlFor="dev-mic">Microphone</label>
                  <select
                    id="dev-mic"
                    value={selectedMic}
                    onChange={(e) => void switchDevice("audioinput", e.target.value)}
                  >
                    <option value="">System default</option>
                    {audioInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="dev-cam">Camera</label>
                  <select
                    id="dev-cam"
                    value={selectedCam}
                    onChange={(e) => void switchDevice("videoinput", e.target.value)}
                  >
                    <option value="">System default</option>
                    {videoInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Camera ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="dev-spk">Speaker</label>
                  <select
                    id="dev-spk"
                    value={selectedSpeaker}
                    onChange={(e) => void switchDevice("audiooutput", e.target.value)}
                  >
                    <option value="">System default</option>
                    {audioOutputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Speaker ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="call-dock">
              <button
                type="button"
                className={`dock-btn${micEnabled ? "" : " off"}`}
                onClick={() => void toggleMic()}
                title={micEnabled ? "Mute microphone" : "Unmute microphone"}
                aria-label={micEnabled ? "Mute microphone" : "Unmute microphone"}
              >
                {micEnabled ? <Mic size={20} /> : <MicOff size={20} />}
              </button>
              <button
                type="button"
                className={`dock-btn${camEnabled ? "" : " off"}`}
                onClick={() => void toggleCam()}
                title={camEnabled ? "Turn camera off" : "Turn camera on"}
                aria-label={camEnabled ? "Turn camera off" : "Turn camera on"}
              >
                {camEnabled ? <Video size={20} /> : <VideoOff size={20} />}
              </button>
              <button
                type="button"
                className={`dock-btn${screenEnabled ? " active-share" : ""}`}
                onClick={() => void toggleScreen()}
                title={screenEnabled ? "Stop sharing screen" : "Share screen"}
                aria-label={screenEnabled ? "Stop sharing screen" : "Share screen"}
              >
                <MonitorUp size={20} />
              </button>
              <button
                type="button"
                className={`dock-btn${captionsEnabled ? " active-share" : ""}`}
                onClick={() => setCaptionsEnabled((v) => !v)}
                title={captionsEnabled ? "Turn live captions off" : "Turn live captions on"}
                aria-label={captionsEnabled ? "Turn live captions off" : "Turn live captions on"}
                aria-pressed={captionsEnabled}
              >
                {captionsEnabled ? <Captions size={20} /> : <CaptionsOff size={20} />}
              </button>
              <select
                className="dock-lang-select"
                aria-label="Caption language"
                value={captionLang}
                onChange={(e) => setCaptionLang(e.target.value as CaptionLang)}
                title="Spoken language for live captions"
              >
                {CAPTION_LANG_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="dock-btn"
                onClick={() => {
                  void refreshDevices();
                  setShowDevices((v) => !v);
                }}
                title="Select audio and video devices"
                aria-label="Select audio and video devices"
              >
                <Settings2 size={20} />
              </button>
              <button
                type="button"
                className="dock-btn hangup"
                onClick={onEnd}
                title="End call"
                aria-label="End call"
              >
                <PhoneOff size={20} />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
