import { AccessToken, RoomServiceClient } from "livekit-server-sdk";
import webpush from "web-push";
import type { WebSocket } from "@fastify/websocket";
import { audit, clearUserCall, config, getPresence, markUserInCall, prisma, redis, redisSub, touchPresence, userActiveCallId, uuid } from "./db.js";

if (config.vapid.publicKey && config.vapid.privateKey) {
  webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);
}

const roomSvc = new RoomServiceClient(config.livekit.url, config.livekit.apiKey, config.livekit.apiSecret);

// ---------- signaling hub (WebSocket fan-out; Redis pub/sub bridges backend instances) ----------
const localSockets = new Map<string, Set<WebSocket>>(); // userId -> sockets

export function registerSocket(userId: string, ws: WebSocket) {
  let set = localSockets.get(userId);
  if (!set) { set = new Set(); localSockets.set(userId, set); }
  set.add(ws);
  void touchPresence(userId);
}
export function unregisterSocket(userId: string, ws: WebSocket) {
  localSockets.get(userId)?.delete(ws);
}
export function localSocketCount(): number {
  let n = 0;
  for (const set of localSockets.values()) n += set.size;
  return n;
}

export async function sendToUser(userId: string, payload: unknown) {
  const raw = JSON.stringify(payload);
  const set = localSockets.get(userId);
  if (set) for (const ws of set) { try { ws.send(raw); } catch { /* socket closing */ } }
  // Mark eventId seen locally before publish so this instance does not double-deliver via pub/sub.
  const p = payload as { eventId?: string };
  if (p?.eventId) {
    await redis.set(`vaal:seen:${p.eventId}`, "1", "EX", 30, "NX").catch(() => undefined);
  }
  // Bridge to other backend instances (fire-and-forget; local delivery already done).
  await redis.publish("vaal:events", JSON.stringify({ userId, payload })).catch(() => undefined);
}

redisSub.subscribe("vaal:events").catch(() => undefined);
redisSub.on("message", (_channel: string, raw: string) => {
  try {
    const { userId, payload } = JSON.parse(raw) as { userId: string; payload: unknown };
    const set = localSockets.get(userId);
    // Avoid double-delivery on the originating instance using eventId dedupe window.
    const p = payload as { eventId?: string };
    if (p?.eventId) {
      const key = `vaal:seen:${p.eventId}`;
      redis.set(key, "1", "EX", 30, "NX").then((res: string | null) => {
        if (res === "OK" && set) for (const ws of set) { try { ws.send(JSON.stringify(payload)); } catch { /* closing */ } }
      }).catch(() => undefined);
      return;
    }
    if (set) for (const ws of set) { try { ws.send(JSON.stringify(payload)); } catch { /* closing */ } }
  } catch { /* malformed bridge message */ }
});

// ---------- Web Push ----------
export async function sendPushToUser(userId: string, payload: { title: string; body: string; callId?: string; url?: string }) {
  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({ ...payload, requireInteraction: true, tag: `vaal-${payload.callId ?? "notice"}` }),
      );
    } catch (err: unknown) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        // Dead endpoint: prune so we don't keep failing on it (spec §10).
        await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => undefined);
      }
    }
  }
}

// ---------- call state machine (backend-authoritative, spec §8) ----------
export type CallAction = "accept" | "reject" | "cancel" | "end";

async function emit(callId: string, type: string, data: unknown, userIds: string[]) {
  const eventId = uuid();
  const payload = { type, eventId, ts: Date.now(), callId, data };
  for (const uid of userIds) await sendToUser(uid, payload);
  await prisma.callEvent.create({ data: { id: uuid(), callId, type, detail: (data ?? undefined) as never } }).catch(() => undefined);
}

export async function getActiveCallForUser(userId: string) {
  const activeId = await userActiveCallId(userId);
  if (!activeId) return null;
  const call = await prisma.call.findUnique({
    where: { id: activeId },
    include: {
      caller: { select: { id: true, displayName: true, loginId: true } },
      participants: { include: { user: { select: { id: true, displayName: true, loginId: true, avatarUrl: true } } } },
    },
  });
  if (!call || !["INITIATED", "RINGING", "ACCEPTED", "ACTIVE"].includes(call.state)) {
    await clearUserCall(userId, activeId);
    return null;
  }
  return call;
}

export async function initiateCall(opts: {
  callerId: string; type: "VOICE" | "VIDEO"; calleeIds?: string[]; roomId?: string | null; idempotencyKey?: string;
}) {
  const { callerId } = opts;
  const existingActive = await getActiveCallForUser(callerId);
  if (existingActive) {
    throw Object.assign(new Error("Caller is already in a call."), {
      statusCode: 409,
      activeCallId: existingActive.id,
    });
  }
  if (opts.idempotencyKey) {
    const existing = await prisma.call.findUnique({ where: { idempotencyKey: opts.idempotencyKey } });
    if (existing) return { call: existing, duplicate: true };
  }

  let targetIds = opts.calleeIds ?? [];
  let roomId: string | null = opts.roomId ?? null;
  if (roomId) {
    const room = await prisma.room.findUnique({ where: { id: roomId }, include: { members: true } });
    if (!room) throw Object.assign(new Error("Room not found."), { statusCode: 404 });
    if (!room.members.some((m) => m.userId === callerId)) throw Object.assign(new Error("Not a room member."), { statusCode: 403 });
    targetIds = room.members.map((m) => m.userId).filter((id) => id !== callerId);
  }
  if (targetIds.length === 0) throw Object.assign(new Error("No callees."), { statusCode: 400 });
  if (targetIds.length + 1 > config.maxParticipants) throw Object.assign(new Error("Participant limit exceeded."), { statusCode: 400 });

  // Block checks + busy/DND short-circuits for direct calls.
  const direct = targetIds.length === 1 && !roomId;
  const calleeId = targetIds[0];
  if (direct) {
    const blocked = await prisma.blockedUser.findFirst({
      where: { OR: [{ ownerId: callerId, blockedId: calleeId }, { ownerId: calleeId, blockedId: callerId }] },
    });
    if (blocked) throw Object.assign(new Error("Cannot call this user."), { statusCode: 403 });
    const calleeActive = await userActiveCallId(calleeId);
    const presence = await getPresence(calleeId);
    const livekitRoom = `call-${uuid()}`;
    const call = await prisma.call.create({
      data: {
        id: uuid(), type: opts.type, callerId, livekitRoom,
        state: calleeActive || presence === "dnd" ? "FAILED" : "RINGING",
        ringingExpiresAt: calleeActive || presence === "dnd" ? null : new Date(Date.now() + config.inviteTimeoutSec * 1000),
        endReason: calleeActive ? "busy" : presence === "dnd" ? "dnd" : null,
        endedAt: calleeActive || presence === "dnd" ? new Date() : null,
        idempotencyKey: opts.idempotencyKey,
        participants: { create: [{ userId: callerId }, { userId: calleeId }] },
      },
    });
    if (call.state === "FAILED") {
      await sendToUser(callerId, { type: "call:busy", eventId: uuid(), ts: Date.now(), callId: call.id, reason: call.endReason });
      return { call, busy: true as const };
    }
    await markUserInCall(callerId, call.id);
    const caller = await prisma.user.findUnique({ where: { id: callerId }, select: { displayName: true, loginId: true } });
    await emit(call.id, "call:incoming", { callType: opts.type, caller }, [calleeId]);
    void sendPushToUser(calleeId, {
      title: "Incoming call",
      body: `${caller?.displayName ?? "Someone"} is calling (${opts.type.toLowerCase()}).`,
      callId: call.id, url: `/?incoming=${call.id}`,
    });
    await audit("call_initiated", callerId, calleeId, { callId: call.id, type: opts.type });
    return { call };
  }

  // Group call.
  const livekitRoom = `group-${uuid()}`;
  const call = await prisma.call.create({
    data: {
      id: uuid(), type: opts.type, callerId, roomId, livekitRoom,
      state: "RINGING", ringingExpiresAt: new Date(Date.now() + config.inviteTimeoutSec * 1000),
      idempotencyKey: opts.idempotencyKey,
      participants: { create: [{ userId: callerId }, ...targetIds.map((userId) => ({ userId }))] },
    },
  });
  await markUserInCall(callerId, call.id);
  const caller = await prisma.user.findUnique({ where: { id: callerId }, select: { displayName: true, loginId: true } });
  await emit(call.id, "call:incoming", { callType: opts.type, caller, group: true }, targetIds);
  for (const tid of targetIds) {
    void sendPushToUser(tid, { title: "Group call invite", body: `${caller?.displayName ?? "Someone"} started a group call.`, callId: call.id, url: `/?incoming=${call.id}` });
  }
  await audit("call_initiated", callerId, null, { callId: call.id, group: true, targets: targetIds.length });
  return { call };
}

async function transitionCall(callId: string, userId: string, action: CallAction) {
  // Transaction + row state is the race guard: simultaneous accepts resolve here, not on clients.
  return prisma.$transaction(async (tx) => {
    const call = await tx.call.findUnique({ where: { id: callId }, include: { participants: true } });
    if (!call) throw Object.assign(new Error("Call not found."), { statusCode: 404 });
    const isParticipant = call.participants.some((p) => p.userId === userId && !p.leftAt);
    if (!isParticipant) throw Object.assign(new Error("Not a participant."), { statusCode: 403 });
    const now = new Date();
    switch (action) {
      case "accept": {
        if (call.state !== "RINGING" && call.state !== "ACCEPTED") throw Object.assign(new Error("Call no longer ringing."), { statusCode: 409 });
        if ((await userActiveCallId(userId)) && (await userActiveCallId(userId)) !== callId) {
          throw Object.assign(new Error("Already in another call."), { statusCode: 409 });
        }
        await tx.callParticipant.update({ where: { callId_userId: { callId, userId } }, data: { joinedAt: now } });
        await tx.call.update({ where: { id: callId }, data: { state: "ACCEPTED", acceptedAt: call.acceptedAt ?? now } });
        break;
      }
      case "reject": {
        if (call.state !== "RINGING") throw Object.assign(new Error("Call already answered/ended."), { statusCode: 409 });
        await tx.callParticipant.update({ where: { callId_userId: { callId, userId } }, data: { leftAt: now } });
        const others = call.participants.filter((p) => p.userId !== userId && p.userId !== call.callerId);
        const anyoneJoined = call.participants.some((p) => p.joinedAt);
        if (!call.roomId || (!anyoneJoined && others.every((p) => p.leftAt || p.userId === userId))) {
          await tx.call.update({ where: { id: callId }, data: { state: "REJECTED", endedAt: now, endReason: "rejected" } });
        }
        break;
      }
      case "cancel": {
        if (call.callerId !== userId) throw Object.assign(new Error("Only the caller can cancel."), { statusCode: 403 });
        if (call.state !== "RINGING") throw Object.assign(new Error("Call already answered/ended."), { statusCode: 409 });
        await tx.call.update({ where: { id: callId }, data: { state: "CANCELLED", endedAt: now, endReason: "cancelled" } });
        break;
      }
      case "end": {
        if (!["ACCEPTED", "ACTIVE"].includes(call.state)) throw Object.assign(new Error("Call is not active."), { statusCode: 409 });
        await tx.call.update({ where: { id: callId }, data: { state: "ENDED", endedAt: now, endReason: "ended" } });
        break;
      }
    }
    return tx.call.findUnique({ where: { id: callId }, include: { participants: true } });
  });
}

export async function actOnCall(callId: string, userId: string, action: CallAction) {
  const call = await transitionCall(callId, userId, action);
  if (!call) throw Object.assign(new Error("Call not found."), { statusCode: 404 });
  const participantIds = call.participants.map((p) => p.userId);
  if (action === "accept") {
    await markUserInCall(userId, callId);
    // First join creates the LiveKit room lazily on token issue.
    await emit(callId, "call:accepted", { acceptedBy: userId }, participantIds);
  }
  if (action === "reject") await emit(callId, "call:rejected", { rejectedBy: userId }, participantIds);
  if (action === "cancel") await emit(callId, "call:cancelled", {}, participantIds);
  if (action === "end" || call.state === "ENDED" || call.state === "REJECTED" || call.state === "CANCELLED") {
    for (const pid of participantIds) await clearUserCall(pid, callId);
    await roomSvc.deleteRoom(call.livekitRoom).catch(() => undefined);
    await emit(callId, "call:ended", { endedBy: userId }, participantIds);
  }
  await audit(`call_${action}`, userId, null, { callId });
  return call;
}

export async function issueMediaToken(callId: string, userId: string) {
  const call = await prisma.call.findUnique({ where: { id: callId }, include: { participants: true } });
  if (!call) throw Object.assign(new Error("Call not found."), { statusCode: 404 });
  if (!call.participants.some((p) => p.userId === userId && !p.leftAt)) throw Object.assign(new Error("Not a participant."), { statusCode: 403 });
  if (!["ACCEPTED", "ACTIVE"].includes(call.state)) throw Object.assign(new Error("Call is not accepted yet."), { statusCode: 409 });
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true } });
  if (call.state === "ACCEPTED") {
    await prisma.call.update({ where: { id: callId }, data: { state: "ACTIVE" } });
    await emit(callId, "call:active", {}, call.participants.map((p) => p.userId));
  }
  // Short-lived participant token; the API secret never leaves the server.
  const token = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, { identity: userId, name: user?.displayName ?? userId, ttl: 60 * 60 });
  token.addGrant({ roomJoin: true, room: call.livekitRoom, canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: true });
  const jwt = await token.toJwt();
  return { token: jwt, url: config.livekit.publicUrl, room: call.livekitRoom, iceServers: [{ urls: config.turn.urls, username: config.turn.username, credential: config.turn.credential }] };
}

// Ring-timeout sweep: INITIATED/RINGING past expiry -> MISSED. Run from a 5s interval in index.ts.
export async function expireRingingCalls() {
  const stale = await prisma.call.findMany({
    where: { state: "RINGING", ringingExpiresAt: { lt: new Date() } },
    include: { participants: true },
  });
  for (const call of stale) {
    await prisma.call.update({ where: { id: call.id }, data: { state: "MISSED", endedAt: new Date(), endReason: "no_answer" } });
    for (const p of call.participants) await clearUserCall(p.userId, call.id);
    await emit(call.id, "call:timeout", {}, call.participants.map((p) => p.userId));
    await audit("call_missed", null, null, { callId: call.id });
  }
}

export { roomSvc };
