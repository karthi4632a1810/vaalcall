import { WS_URL } from "./config";
import { getAccessToken, refreshAccessToken } from "./api";
import type { CallRecord, Presence } from "../types";

export type WsEvent =
  | { type: "authed"; ts: number; pendingCalls: CallRecord[] }
  | { type: "pong"; ts: number }
  | { type: "call:incoming"; eventId: string; ts: number; callId: string; data: { callType: "VOICE" | "VIDEO"; caller?: { displayName: string; loginId: string }; group?: boolean } }
  | { type: "call:accepted"; eventId: string; ts: number; callId: string; data: { acceptedBy: string } }
  | { type: "call:rejected"; eventId: string; ts: number; callId: string; data: { rejectedBy: string } }
  | { type: "call:cancelled"; eventId: string; ts: number; callId: string }
  | { type: "call:ended"; eventId: string; ts: number; callId: string; data?: { endedBy?: string } }
  | { type: "call:timeout"; eventId: string; ts: number; callId: string }
  | { type: "call:active"; eventId: string; ts: number; callId: string }
  | { type: "call:busy"; eventId: string; ts: number; callId: string; reason?: string }
  | { type: "presence:changed"; eventId: string; ts: number; userId: string; presence: Presence }
  | { type: "room:invited"; eventId: string; ts: number; roomId: string };

export class SignalingClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private attempt = 0;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private onEvent: (ev: WsEvent) => void;
  private onStatus: (connected: boolean) => void;
  private onAuthFailed: () => void;

  constructor(
    onEvent: (ev: WsEvent) => void,
    onStatus: (connected: boolean) => void,
    onAuthFailed: () => void,
  ) {
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.onAuthFailed = onAuthFailed;
  }

  connect() {
    this.closedByUser = false;
    this.clearTimers();
    const token = getAccessToken();
    if (!token) return;

    const ws = new WebSocket(WS_URL);
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      const latest = getAccessToken();
      if (!latest) {
        ws.close();
        return;
      }
      ws.send(JSON.stringify({ type: "auth", token: latest }));
      this.heartbeatTimer = window.setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "device:heartbeat" }));
        }
      }, 20_000);
    };

    ws.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(String(msg.data)) as WsEvent;
        if (parsed.type === "authed") this.onStatus(true);
        this.onEvent(parsed);
      } catch {
        // Ignore malformed payloads
      }
    };

    ws.onclose = async (ev) => {
      this.onStatus(false);
      this.clearHeartbeat();
      if (this.closedByUser) return;
      if (ev.code === 4401) {
        const refreshed = await refreshAccessToken();
        if (!refreshed) {
          this.onAuthFailed();
          return;
        }
        this.connect();
        return;
      }
      const base = Math.min(15_000, 600 * 2 ** this.attempt);
      const jitter = Math.floor(Math.random() * 400);
      this.attempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.connect(), base + jitter);
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  sendPresence(presence: Exclude<Presence, "offline">) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "presence:update", presence }));
    }
  }

  disconnect() {
    this.closedByUser = true;
    this.clearTimers();
    this.ws?.close(1000, "logout");
    this.ws = null;
    this.onStatus(false);
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers() {
    this.clearHeartbeat();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
