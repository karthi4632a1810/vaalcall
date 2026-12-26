import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { z, ZodError } from "zod";
import { collectDefaultMetrics, Gauge, register } from "prom-client";
import { audit, config, getPresence, prisma, redis, redisSub, sha256hex, touchPresence, uuid } from "./db.js";
import { registerAuthRoutes, requireAdmin, requireAuth } from "./auth.js";
import { actOnCall, expireRingingCalls, getActiveCallForUser, initiateCall, issueMediaToken, localSocketCount, registerSocket, sendPushToUser, sendToUser, unregisterSocket } from "./calls.js";

const app = Fastify({ logger: { level: configLog() } });
function configLog() { return process.env.LOG_LEVEL ?? "info"; }

await app.register(helmet);
await app.register(cors, { origin: config.corsOrigins, credentials: true });
await app.register(cookie);
await app.register(jwt, { secret: config.jwtSecret });
await app.register(rateLimit, { global: true, max: 300, timeWindow: "1 minute" });
await app.register(websocket);

collectDefaultMetrics({ register });
const onlineGauge = new Gauge({ name: "vaal_online_users", help: "Users with a fresh presence heartbeat" });
const activeCallsGauge = new Gauge({ name: "vaal_active_calls", help: "Calls in ACCEPTED/ACTIVE state" });
const wsGauge = new Gauge({ name: "vaal_ws_connections", help: "Open signaling sockets on this instance" });

const id = z.string().uuid();
const initCallSchema = z.object({
  type: z.enum(["VOICE", "VIDEO"]).default("VOICE"),
  calleeId: id.optional(),
  roomId: id.optional(),
  idempotencyKey: z.string().max(128).optional(),
});

function activitySweep() {
  void (async () => {
    try { await expireRingingCalls(); } catch (e) { app.log.error(e); }
    try {
      const cutoff = Date.now() - 45_000;
      const [online, active] = await Promise.all([
        redis.zcount("vaal:presence:lastseen", cutoff, "+inf"),
        prisma.call.count({ where: { state: { in: ["ACCEPTED", "ACTIVE"] } } }),
      ]);
      onlineGauge.set(online);
      activeCallsGauge.set(active);
    } catch { /* metrics are best-effort */ }
  })();
}
setInterval(activitySweep, 5000).unref?.();

app.setErrorHandler((err, req, reply) => {
  if (err instanceof ZodError) return reply.code(400).send({ error: "Validation failed", details: err.flatten() });
  const status = (err as { statusCode?: number }).statusCode ?? 500;
  if (status >= 500) app.log.error(err);
  const message = err instanceof Error ? err.message : String(err);
  const activeCallId = (err as { activeCallId?: string }).activeCallId;
  return reply.code(status).send({
    error: status >= 500 ? "Internal server error" : message,
    ...(activeCallId ? { activeCallId } : {}),
  });
});

app.get("/health", async () => ({ ok: true, ts: Date.now() }));
app.get("/metrics", async (_req, reply) => {
  reply.header("Content-Type", register.contentType);
  return register.metrics();
});

registerAuthRoutes(app);

// ---------- users / directory ----------
app.get("/api/v1/users/search", { preHandler: requireAuth }, async (req) => {
  const q = z.object({ q: z.string().trim().min(2).max(80) }).parse(req.query);
  const term = q.q.toLowerCase();
  const users = await prisma.user.findMany({
    where: {
      id: { not: req.userId },
      suspended: false,
      OR: [{ loginId: { contains: term, mode: "insensitive" } }, { displayName: { contains: term, mode: "insensitive" } }],
    },
    take: 25,
    select: { id: true, loginId: true, displayName: true, avatarUrl: true },
  });
  return { users: await Promise.all(users.map(async (u) => ({ ...u, presence: await getPresence(u.id) }))) };
});

app.get("/api/v1/users/:id", { preHandler: requireAuth }, async (req) => {
  const { id: userId } = z.object({ id }).parse(req.params);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, loginId: true, displayName: true, avatarUrl: true } });
  if (!user) throw Object.assign(new Error("User not found."), { statusCode: 404 });
  return { user: { ...user, presence: await getPresence(user.id) } };
});

app.get("/api/v1/users/:id/presence", { preHandler: requireAuth }, async (req) => {
  const { id: userId } = z.object({ id }).parse(req.params);
  return { userId, presence: await getPresence(userId) };
});

// ---------- contacts ----------
app.get("/api/v1/contacts", { preHandler: requireAuth }, async (req) => {
  const rows = await prisma.contact.findMany({ where: { ownerId: req.userId }, include: { contact: { select: { id: true, loginId: true, displayName: true, avatarUrl: true } } } });
  return { contacts: await Promise.all(rows.map(async (r) => ({ ...r.contact, presence: await getPresence(r.contact.id) }))) };
});

app.post("/api/v1/contacts", { preHandler: requireAuth }, async (req, reply) => {
  const { contactId } = z.object({ contactId: id }).parse(req.body);
  if (contactId === req.userId) return reply.code(400).send({ error: "Cannot add yourself." });
  await prisma.contact.upsert({
    where: { ownerId_contactId: { ownerId: req.userId, contactId } },
    create: { id: uuid(), ownerId: req.userId, contactId },
    update: {},
  });
  return { ok: true };
});

app.delete("/api/v1/contacts/:id", { preHandler: requireAuth }, async (req) => {
  const { id: contactId } = z.object({ id }).parse(req.params);
  await prisma.contact.deleteMany({ where: { ownerId: req.userId, contactId } });
  return { ok: true };
});

app.post("/api/v1/users/:id/block", { preHandler: requireAuth }, async (req) => {
  const { id: blockedId } = z.object({ id }).parse(req.params);
  if (blockedId === req.userId) throw Object.assign(new Error("Cannot block yourself."), { statusCode: 400 });
  await prisma.blockedUser.upsert({
    where: { ownerId_blockedId: { ownerId: req.userId, blockedId } },
    create: { id: uuid(), ownerId: req.userId, blockedId },
    update: {},
  });
  await prisma.contact.deleteMany({ where: { ownerId: req.userId, contactId: blockedId } });
  await audit("block", req.userId, blockedId);
  return { ok: true };
});

// ---------- devices ----------
app.get("/api/v1/devices", { preHandler: requireAuth }, async (req) => {
  const devices = await prisma.device.findMany({ where: { userId: req.userId }, orderBy: { lastSeenAt: "desc" } });
  return { devices };
});
app.delete("/api/v1/devices/:id", { preHandler: requireAuth }, async (req) => {
  const { id: deviceId } = z.object({ id }).parse(req.params);
  await prisma.device.deleteMany({ where: { id: deviceId, userId: req.userId } });
  return { ok: true };
});

// ---------- calls ----------
app.post("/api/v1/calls", { preHandler: requireAuth }, async (req) => {
  const body = initCallSchema.parse(req.body);
  if (!body.calleeId && !body.roomId) throw Object.assign(new Error("calleeId or roomId is required."), { statusCode: 400 });
  const result = await initiateCall({
    callerId: req.userId, type: body.type,
    calleeIds: body.calleeId ? [body.calleeId] : undefined,
    roomId: body.roomId, idempotencyKey: body.idempotencyKey,
  });
  return result;
});

app.get("/api/v1/calls", { preHandler: requireAuth }, async (req) => {
  const calls = await prisma.call.findMany({
    where: { participants: { some: { userId: req.userId } } },
    orderBy: { createdAt: "desc" }, take: 100,
  });
  return { calls };
});
app.get("/api/v1/calls/active", { preHandler: requireAuth }, async (req) => {
  return { call: await getActiveCallForUser(req.userId) };
});
app.get("/api/v1/calls/history", { preHandler: requireAuth }, async (req) => {
  const calls = await prisma.call.findMany({
    where: { participants: { some: { userId: req.userId } }, state: { notIn: ["INITIATED", "RINGING", "ACCEPTED", "ACTIVE"] } },
    orderBy: { createdAt: "desc" }, take: 100, include: { participants: { include: { user: { select: { id: true, loginId: true, displayName: true } } } } },
  });
  return { calls };
});
app.get("/api/v1/calls/:id", { preHandler: requireAuth }, async (req) => {
  const { id: callId } = z.object({ id }).parse(req.params);
  const call = await prisma.call.findUnique({ where: { id: callId }, include: { participants: true } });
  if (!call) throw Object.assign(new Error("Call not found."), { statusCode: 404 });
  return { call };
});

for (const action of ["accept", "reject", "cancel", "end"] as const) {
  app.post(`/api/v1/calls/:id/${action}`, { preHandler: requireAuth }, async (req) => {
    const { id: callId } = z.object({ id }).parse(req.params);
    return { call: await actOnCall(callId, req.userId, action) };
  });
}

app.post("/api/v1/calls/:id/token", { preHandler: requireAuth }, async (req) => {
  const { id: callId } = z.object({ id }).parse(req.params);
  return issueMediaToken(callId, req.userId);
});

// ---------- rooms (groups) ----------
app.get("/api/v1/rooms", { preHandler: requireAuth }, async (req) => {
  const rooms = await prisma.room.findMany({
    where: { members: { some: { userId: req.userId } } },
    orderBy: { createdAt: "desc" },
    include: { members: { include: { user: { select: { id: true, loginId: true, displayName: true, avatarUrl: true } } } } },
  });
  return {
    rooms: await Promise.all(rooms.map(async (r) => ({
      ...r,
      members: await Promise.all(r.members.map(async (m) => ({
        ...m,
        user: { ...m.user, presence: await getPresence(m.user.id) },
      }))),
    }))),
  };
});

app.post("/api/v1/rooms", { preHandler: requireAuth }, async (req) => {
  const body = z.object({ name: z.string().trim().min(1).max(120), memberIds: z.array(id).max(50).optional() }).parse(req.body);
  const memberIds = [...new Set([req.userId, ...(body.memberIds ?? [])])];
  if (memberIds.length > config.maxParticipants) throw Object.assign(new Error("Participant limit exceeded."), { statusCode: 400 });
  const room = await prisma.room.create({
    data: {
      id: uuid(), name: body.name, hostId: req.userId, livekitRoom: `group-${uuid()}`,
      members: { create: memberIds.map((userId) => ({ userId, role: userId === req.userId ? "HOST" : "MEMBER" })) },
    },
    include: { members: true },
  });
  for (const m of room.members) if (m.userId !== req.userId) await sendToUser(m.userId, { type: "room:invited", eventId: uuid(), ts: Date.now(), roomId: room.id });
  return { room };
});

app.get("/api/v1/rooms/:id", { preHandler: requireAuth }, async (req) => {
  const { id: roomId } = z.object({ id }).parse(req.params);
  const room = await prisma.room.findUnique({ where: { id: roomId }, include: { members: true } });
  if (!room) throw Object.assign(new Error("Room not found."), { statusCode: 404 });
  if (!room.members.some((m) => m.userId === req.userId)) throw Object.assign(new Error("Not a room member."), { statusCode: 403 });
  return { room };
});

app.post("/api/v1/rooms/:id/invite", { preHandler: requireAuth }, async (req) => {
  const { id: roomId } = z.object({ id }).parse(req.params);
  const { userId } = z.object({ userId: id }).parse(req.body);
  const room = await prisma.room.findUnique({ where: { id: roomId }, include: { members: true } });
  if (!room) throw Object.assign(new Error("Room not found."), { statusCode: 404 });
  if (!room.members.some((m) => m.userId === req.userId)) throw Object.assign(new Error("Not a room member."), { statusCode: 403 });
  if (room.members.length >= config.maxParticipants) throw Object.assign(new Error("Room is full."), { statusCode: 400 });
  await prisma.roomMember.upsert({
    where: { roomId_userId: { roomId, userId } },
    create: { roomId, userId },
    update: {},
  });
  await sendToUser(userId, { type: "room:invited", eventId: uuid(), ts: Date.now(), roomId });
  return { ok: true };
});

app.post("/api/v1/rooms/:id/join", { preHandler: requireAuth }, async (req) => {
  const { id: roomId } = z.object({ id }).parse(req.params);
  const room = await prisma.room.findUnique({ where: { id: roomId }, include: { members: true } });
  if (!room?.members.some((m) => m.userId === req.userId)) throw Object.assign(new Error("You were not invited to this room."), { statusCode: 403 });
  return { room };
});

app.post("/api/v1/rooms/:id/leave", { preHandler: requireAuth }, async (req) => {
  const { id: roomId } = z.object({ id }).parse(req.params);
  await prisma.roomMember.deleteMany({ where: { roomId, userId: req.userId } });
  const remaining = await prisma.roomMember.findMany({ where: { roomId }, orderBy: { joinedAt: "asc" } });
  if (remaining.length === 0) await prisma.room.delete({ where: { id: roomId } }).catch(() => undefined);
  else await prisma.room.update({ where: { id: roomId }, data: { hostId: remaining[0].userId } });
  return { ok: true };
});

// ---------- push ----------
app.post("/api/v1/push/subscribe", { preHandler: requireAuth }, async (req) => {
  const body = z.object({
    endpoint: z.string().url().max(1024),
    keys: z.object({ p256dh: z.string().min(10), auth: z.string().min(10) }),
  }).parse(req.body);
  await prisma.pushSubscription.upsert({
    where: { endpoint: body.endpoint },
    create: { id: uuid(), userId: req.userId, endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth },
    update: { userId: req.userId, p256dh: body.keys.p256dh, auth: body.keys.auth },
  });
  return { ok: true };
});

app.delete("/api/v1/push/subscriptions/:id", { preHandler: requireAuth }, async (req) => {
  const { id: subId } = z.object({ id }).parse(req.params);
  await prisma.pushSubscription.deleteMany({ where: { id: subId, userId: req.userId } });
  return { ok: true };
});

app.post("/api/v1/push/test", { preHandler: requireAuth }, async (req) => {
  await sendPushToUser(req.userId, { title: "VAAL CALL", body: "Test push notification.", url: "/" });
  return { ok: true };
});

// ---------- admin ----------
app.get("/api/v1/admin/dashboard", { preHandler: requireAuth }, async (req) => {
  requireAdmin(req);
  const dayAgo = new Date(Date.now() - 86_400_000);
  const [users, activeCalls, callsToday, failedCalls] = await Promise.all([
    prisma.user.count(),
    prisma.call.count({ where: { state: { in: ["ACCEPTED", "ACTIVE"] } } }),
    prisma.call.count({ where: { createdAt: { gt: dayAgo } } }),
    prisma.call.count({ where: { state: { in: ["FAILED", "MISSED"] } } }),
  ]);
  return { stats: { users, activeCalls, callsToday, failedCalls } };
});

app.get("/api/v1/admin/users", { preHandler: requireAuth }, async (req) => {
  requireAdmin(req);
  const users = await prisma.user.findMany({ orderBy: { createdAt: "desc" }, take: 200, select: { id: true, loginId: true, displayName: true, role: true, suspended: true, createdAt: true, lastLoginAt: true } });
  return { users: await Promise.all(users.map(async (u) => ({ ...u, presence: await getPresence(u.id) }))) };
});

app.patch("/api/v1/admin/users/:id/status", { preHandler: requireAuth }, async (req) => {
  requireAdmin(req);
  const { id: userId } = z.object({ id }).parse(req.params);
  const { suspended } = z.object({ suspended: z.boolean() }).parse(req.body);
  if (userId === req.userId) throw Object.assign(new Error("You cannot suspend yourself."), { statusCode: 400 });
  const user = await prisma.user.update({ where: { id: userId }, data: { suspended } });
  if (suspended) await prisma.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(suspended ? "suspend" : "reactivate", req.userId, userId);
  return { user: { id: user.id, suspended: user.suspended } };
});

app.get("/api/v1/admin/audit-logs", { preHandler: requireAuth }, async (req) => {
  requireAdmin(req);
  return { audit: await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 200 }) };
});

app.get("/api/v1/admin/system", { preHandler: requireAuth }, async (req) => {
  requireAdmin(req);
  return {
    config: {
      inviteTimeoutSec: config.inviteTimeoutSec, maxCallSec: config.maxCallSec, maxParticipants: config.maxParticipants,
      livekitUrl: config.livekit.url, turnConfigured: Boolean(config.turn.credential), vapidConfigured: Boolean(config.vapid.publicKey),
    },
  };
});

// ---------- signaling WebSocket ----------
// Auth: first message {type:"auth", token:<access JWT>}; then events are validated below.
app.get("/api/v1/ws", { websocket: true }, async (socket, req) => {
  let userId: string | null = null;
  const heartbeat = setInterval(() => { if (userId) void touchPresence(userId); }, 20_000);
  socket.on("message", async (raw: Buffer) => {
    let msg: { type?: string; token?: string; presence?: string; to?: string; kind?: string; data?: unknown; callId?: string; [k: string]: unknown };
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "auth" && msg.token && !userId) {
      try {
        const decoded = app.jwt.verify<{ sub: string }>(msg.token);
        const user = await prisma.user.findUnique({ where: { id: decoded.sub }, select: { id: true, suspended: true } });
        if (!user || user.suspended) { socket.close(4401, "Unauthorized"); return; }
        userId = user.id;
        registerSocket(userId, socket);
        wsGauge.set(localSocketCount());
        await touchPresence(userId);
        // Resume: deliver pending ringing invites for this user.
        const pending = await prisma.call.findMany({
          where: { state: "RINGING", participants: { some: { userId, leftAt: null } } },
          include: { caller: { select: { displayName: true, loginId: true } } },
        });
        socket.send(JSON.stringify({ type: "authed", ts: Date.now(), pendingCalls: pending }));
      } catch { socket.close(4401, "Unauthorized"); }
      return;
    }
    if (!userId) { socket.close(4401, "Authenticate first"); return; }
    try {
      if (msg.type === "device:heartbeat" || msg.type === "ping") {
        await touchPresence(userId);
        if (msg.type === "ping") socket.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      } else if (msg.type === "presence:update" && typeof msg.presence === "string") {
        const pref = ["online", "away", "busy", "dnd"].includes(msg.presence) ? msg.presence : "online";
        await touchPresence(userId, pref);
        await broadcastPresence(userId);
      } else if (msg.type === "call:signal" && msg.callId && msg.to) {
        // Relay only between participants of an ACCEPTED/ACTIVE call. (With LiveKit, media
        // itself never traverses this socket; data-channel/renegotiation-style events only.)
        const call = await prisma.call.findUnique({ where: { id: msg.callId }, include: { participants: true } });
        if (!call || !["ACCEPTED", "ACTIVE"].includes(call.state)) return;
        const ids = call.participants.filter((p) => !p.leftAt).map((p) => p.userId);
        if (!ids.includes(userId) || !ids.includes(String(msg.to))) return;
        await sendToUser(String(msg.to), { type: "call:signal", eventId: uuid(), ts: Date.now(), callId: msg.callId, from: userId, kind: msg.kind ?? "data", data: msg.data });
      }
    } catch (err) { app.log.error(err); }
  });
  socket.on("close", async () => {
    clearInterval(heartbeat);
    if (userId) {
      unregisterSocket(userId, socket);
      wsGauge.set(localSocketCount());
      await broadcastPresence(userId);
      void req;
    }
  });
});

async function broadcastPresence(userId: string) {
  const presence = await getPresence(userId);
  const contacts = await prisma.contact.findMany({ where: { contactId: userId }, select: { ownerId: true } });
  const payload = { type: "presence:changed", eventId: uuid(), ts: Date.now(), userId, presence };
  for (const c of contacts) await sendToUser(c.ownerId, payload);
}

const port = config.port;
await app.listen({ port, host: "0.0.0.0" });
app.log.info(`VAAL CALL backend listening on :${port}`);

// Graceful shutdown
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await app.close();
    await prisma.$disconnect();
    await redisSub.quit().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    process.exit(0);
  });
}

export { app, sha256hex };
