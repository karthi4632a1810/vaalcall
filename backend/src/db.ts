import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { createHash, randomUUID } from "node:crypto";

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: "0.0.0.0",
  databaseUrl: process.env.DATABASE_URL ?? "",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  jwtSecret: process.env.JWT_ACCESS_SECRET ?? "",
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:3000").split(",").map((s) => s.trim()),
  livekit: {
    url: process.env.LIVEKIT_URL ?? "ws://localhost:7880",
    publicUrl: process.env.PUBLIC_LIVEKIT_URL ?? process.env.LIVEKIT_URL ?? "ws://localhost:7880",
    apiKey: process.env.LIVEKIT_API_KEY ?? "",
    apiSecret: process.env.LIVEKIT_API_SECRET ?? "",
  },
  turn: {
    urls: (process.env.TURN_URLS ?? "stun:stun.l.google.com:19302").split(","),
    username: process.env.TURN_USERNAME ?? "",
    credential: process.env.TURN_CREDENTIAL ?? "",
  },
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY ?? "",
    privateKey: process.env.VAPID_PRIVATE_KEY ?? "",
    subject: process.env.VAPID_SUBJECT ?? "mailto:admin@example.com",
  },
  inviteTimeoutSec: Number(process.env.INVITE_TIMEOUT_SEC ?? 30),
  maxCallSec: Number(process.env.MAX_CALL_SEC ?? 14400),
  maxParticipants: Number(process.env.MAX_PARTICIPANTS ?? 8),
};

if (!config.jwtSecret) throw new Error("JWT_ACCESS_SECRET is required");
if (!config.livekit.apiKey || !config.livekit.apiSecret) throw new Error("LIVEKIT_API_KEY/LIVEKIT_API_SECRET are required");

export const prisma = new PrismaClient();
export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
export const redisSub = redis.duplicate();

export const uuid = () => randomUUID();
export const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");

export async function audit(action: string, actorId: string | null, targetId: string | null, detail?: unknown, ipHash?: string | null) {
  await prisma.auditLog.create({
    data: { action, actorId, targetId, detail: (detail ?? undefined) as never, ipHash: ipHash ?? null },
  });
}

// Presence lives in Redis (spec §12): a sorted set of userId by last-heartbeat score,
// plus a hash of per-user preferences. PostgreSQL only stores the *preference*.
const PRESENCE_KEY = "vaal:presence:lastseen";
const PRESENCE_PREF_KEY = "vaal:presence:pref";
const ACTIVE_CALL_KEY = "vaal:user:active-call"; // hash userId -> callId (one live call per user)

export type Presence = "online" | "away" | "busy" | "dnd" | "offline";

export async function touchPresence(userId: string, pref?: string) {
  const now = Date.now();
  const ops: Promise<unknown>[] = [redis.zadd(PRESENCE_KEY, now, userId)];
  if (pref) ops.push(redis.hset(PRESENCE_PREF_KEY, userId, pref));
  await Promise.all(ops);
}

export async function getPresence(userId: string): Promise<Presence> {
  const cutoff = Date.now() - 45_000;
  const [lastSeen, pref, activeCall] = await Promise.all([
    redis.zscore(PRESENCE_KEY, userId),
    redis.hget(PRESENCE_PREF_KEY, userId),
    redis.hget(ACTIVE_CALL_KEY, userId),
  ]);
  if (!lastSeen || Number(lastSeen) < cutoff) return "offline";
  if (activeCall) return "busy";
  const p = pref ?? "online";
  return (["online", "away", "busy", "dnd"].includes(p) ? p : "online") as Presence;
}

export async function markUserInCall(userId: string, callId: string) {
  await redis.hset(ACTIVE_CALL_KEY, userId, callId);
}
export async function clearUserCall(userId: string, callId: string) {
  const cur = await redis.hget(ACTIVE_CALL_KEY, userId);
  if (cur === callId) await redis.hdel(ACTIVE_CALL_KEY, userId);
}
export async function userActiveCallId(userId: string): Promise<string | null> {
  return redis.hget(ACTIVE_CALL_KEY, userId);
}
