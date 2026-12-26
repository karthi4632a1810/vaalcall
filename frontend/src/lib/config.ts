const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
const isDirectFrontendPort = window.location.port === "3099";

export const API_URL =
  import.meta.env.VITE_API_URL ||
  (isDirectFrontendPort
    ? `${window.location.protocol}//${window.location.hostname}:2099/api/v1`
    : `${window.location.origin}/api/v1`);

export const WS_URL =
  import.meta.env.VITE_WS_URL ||
  (isDirectFrontendPort
    ? `${wsProto}//${window.location.hostname}:2099/api/v1/ws`
    : `${wsProto}//${window.location.host}/api/v1/ws`);

export const DEFAULT_LIVEKIT_URL =
  import.meta.env.VITE_LIVEKIT_URL ||
  (isDirectFrontendPort
    ? `${wsProto}//${window.location.hostname}:7099`
    : `${wsProto}//${window.location.host}/livekit`);

export function resolveLiveKitUrl(serverUrl?: string): string {
  // Always prefer same-origin /livekit proxy when served through Nginx so LAN clients work cleanly.
  if (import.meta.env.VITE_LIVEKIT_URL) return import.meta.env.VITE_LIVEKIT_URL;
  if (!isDirectFrontendPort) return `${wsProto}//${window.location.host}/livekit`;
  if (serverUrl && !serverUrl.includes("//livekit:")) return serverUrl;
  return DEFAULT_LIVEKIT_URL;
}
