import type { Presence } from "../types";

const PALETTE = [
  "#0f766e",
  "#1d4e89",
  "#5b4b8a",
  "#2f6f4e",
  "#8c4a27",
  "#3b5b6b",
  "#7a3e48",
];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h;
}

function initialsOf(name: string): string {
  const cleaned = name
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

interface AvatarProps {
  name: string;
  size?: number;
  presence?: Presence;
  largeDot?: boolean;
}

export function Avatar({ name, size = 38, presence, largeDot }: AvatarProps) {
  const bg = PALETTE[hashName(name || "?") % PALETTE.length];
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: bg }}
      aria-hidden="true"
    >
      {initialsOf(name)}
      {presence && <span className={`avatar-dot ${presence}${largeDot ? " lg" : ""}`} />}
    </span>
  );
}
