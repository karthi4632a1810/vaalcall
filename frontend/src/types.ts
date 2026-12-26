export type Role = "SUPER_ADMIN" | "ADMIN" | "USER";
export type Presence = "online" | "away" | "busy" | "dnd" | "offline";
export type CallType = "VOICE" | "VIDEO";
export type CallState =
  | "INITIATED"
  | "RINGING"
  | "ACCEPTED"
  | "ACTIVE"
  | "REJECTED"
  | "MISSED"
  | "CANCELLED"
  | "ENDED"
  | "FAILED";

export interface UserSummary {
  id: string;
  loginId: string;
  displayName: string;
  avatarUrl?: string | null;
  presence?: Presence;
}

export interface AuthUser extends UserSummary {
  username?: string;
  email?: string | null;
  role: Role;
  suspended?: boolean;
  createdAt?: string;
  lastLoginAt?: string | null;
}

export interface CallParticipantRecord {
  callId: string;
  userId: string;
  joinedAt?: string | null;
  leftAt?: string | null;
  invitedAt?: string;
  user?: UserSummary;
}

export interface CallRecord {
  id: string;
  type: CallType;
  state: CallState;
  callerId: string;
  roomId?: string | null;
  livekitRoom: string;
  ringingExpiresAt?: string | null;
  acceptedAt?: string | null;
  endedAt?: string | null;
  endReason?: string | null;
  createdAt: string;
  caller?: { displayName: string; loginId: string };
  participants?: CallParticipantRecord[];
}

export interface RoomMemberRecord {
  roomId: string;
  userId: string;
  role: "HOST" | "MEMBER" | string;
  joinedAt: string;
  user: UserSummary;
}

export interface RoomRecord {
  id: string;
  name: string;
  hostId: string;
  livekitRoom: string;
  createdAt: string;
  members: RoomMemberRecord[];
}

export interface MediaTokenResponse {
  token: string;
  url: string;
  room: string;
  iceServers: { urls: string[]; username: string; credential: string }[];
}

export interface ActiveCallSession {
  call: CallRecord;
  direction: "incoming" | "outgoing";
  peerLabel: string;
  peerLoginId?: string;
  isGroup: boolean;
  phase: "ringing" | "connecting" | "active";
}

export interface AdminStats {
  users: number;
  activeCalls: number;
  callsToday: number;
  failedCalls: number;
}

export interface AuditEntry {
  id: string;
  action: string;
  actorId?: string | null;
  targetId?: string | null;
  detail?: Record<string, unknown> | null;
  createdAt: string;
}

export interface SystemConfigInfo {
  inviteTimeoutSec: number;
  maxCallSec: number;
  maxParticipants: number;
  livekitUrl: string;
  turnConfigured: boolean;
  vapidConfigured: boolean;
}
