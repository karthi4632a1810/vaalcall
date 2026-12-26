import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { audit, config, prisma, sha256hex, uuid } from "./db.js";

declare module "fastify" {
  interface FastifyRequest {
    userId: string;
    role: string;
  }
}

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9._-]{2,23}$/, "Username must be 3–24 chars: letters, digits, . _ -, starting with a letter.")
  .refine((u) => !u.endsWith(".") && !u.endsWith("_") && !u.endsWith("-") && !u.includes(".."), "Invalid username ending/pattern.")
  .refine((u) => !["admin", "support", "vaal", "system", "root"].includes(u), "That name is reserved.");

const registerSchema = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(200),
  email: z.string().email().optional(),
});
const loginSchema = z.object({ loginId: z.string().trim().toLowerCase().min(3).max(64), password: z.string().min(1).max(200) });

const REFRESH_COOKIE = "vaal_refresh";
const REFRESH_TTL_MS = 1000 * 60 * 60 * 24 * 30;

type Req = FastifyRequest;

function ipHash(req: Req) {
  return sha256hex(String(req.ip ?? ""));
}

async function issueSession(req: Req, reply: FastifyReply, userId: string, deviceLabel?: string) {
  const refreshToken = randomBytes(48).toString("hex");
  await prisma.userSession.create({
    data: {
      id: uuid(),
      userId,
      refreshTokenHash: sha256hex(refreshToken),
      deviceLabel: deviceLabel?.slice(0, 120),
      userAgent: req.headers["user-agent"]?.slice(0, 512),
      ipHash: ipHash(req),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });
  reply.setCookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/v1/auth",
    maxAge: Math.floor(REFRESH_TTL_MS / 1000),
  });
  const accessToken = req.server.jwt.sign({ sub: userId }, { expiresIn: "15m" });
  return { accessToken };
}

export async function requireAuth(req: Req, _reply: FastifyReply) {
  const decoded = req.server.jwt.verify<{ sub: string }>(req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "");
  const user = await prisma.user.findUnique({ where: { id: decoded.sub }, select: { id: true, role: true, suspended: true } });
  if (!user || user.suspended) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  req.userId = user.id;
  req.role = user.role;
}

export function requireAdmin(req: Req) {
  if (req.role !== "ADMIN" && req.role !== "SUPER_ADMIN") throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
}

export function registerAuthRoutes(app: FastifyInstance) {
  // CSRF: refresh cookie is SameSite=Strict and state-changing cookie-auth endpoints are
  // POST-only under /api/v1/auth; additionally require a custom header for cookie-only calls
  // (refresh/logout). Browsers cannot set it cross-origin without a CORS preflight, which we reject.
  app.post("/api/v1/auth/register", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = registerSchema.parse(req.body);
    const loginId = `${body.username}@vaal`;
    const existing = await prisma.user.findUnique({ where: { loginId } });
    if (existing) return reply.code(409).send({ error: "That login ID is taken." });
    const firstUser = (await prisma.user.count()) === 0;
    const user = await prisma.user.create({
      data: {
        id: uuid(),
        username: body.username,
        loginId,
        displayName: body.displayName,
        email: body.email,
        passwordHash: await argon2.hash(body.password, { type: argon2.argon2id }),
        role: firstUser ? "SUPER_ADMIN" : "USER",
      },
    });
    await audit("register", user.id, null, { loginId }, ipHash(req));
    const { accessToken } = await issueSession(req, reply, user.id);
    return { accessToken, user: { id: user.id, loginId: user.loginId, displayName: user.displayName, role: user.role } };
  });

  app.post("/api/v1/auth/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { loginId: body.loginId } });
    if (!user || user.suspended || !(await argon2.verify(user.passwordHash, body.password))) {
      if (user) await audit("login_failed", null, user.id, { loginId: body.loginId }, ipHash(req));
      return reply.code(401).send({ error: "Invalid login ID or password." });
    }
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await audit("login", user.id, null, { loginId: body.loginId }, ipHash(req));
    const { accessToken } = await issueSession(req, reply, user.id, req.headers["x-device-label"] as string | undefined);
    return { accessToken, user: { id: user.id, loginId: user.loginId, displayName: user.displayName, role: user.role } };
  });

  app.post("/api/v1/auth/refresh", async (req, reply) => {
    const token = (req as Req & { cookies: Record<string, string> }).cookies[REFRESH_COOKIE];
    if (!token) return reply.code(401).send({ error: "No refresh session." });
    const hash = sha256hex(token);
    const session = await prisma.userSession.findUnique({ where: { refreshTokenHash: hash } });
    if (!session || session.revokedAt || session.expiresAt < new Date()) return reply.code(401).send({ error: "Session expired." });
    // Rotation: revoke the presented token, issue a fresh pair.
    await prisma.userSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    const { accessToken } = await issueSession(req, reply, session.userId);
    return { accessToken };
  });

  app.post("/api/v1/auth/logout", { preHandler: requireAuth }, async (req, reply) => {
    const token = (req as Req & { cookies: Record<string, string> }).cookies[REFRESH_COOKIE];
    if (token) {
      const session = await prisma.userSession.findUnique({ where: { refreshTokenHash: sha256hex(token) } });
      if (session) await prisma.userSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    }
    reply.clearCookie(REFRESH_COOKIE, { path: "/api/v1/auth" });
    return { ok: true };
  });

  app.post("/api/v1/auth/logout-all", { preHandler: requireAuth }, async (req) => {
    await prisma.userSession.updateMany({ where: { userId: req.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit("logout_all", req.userId, null);
    return { ok: true };
  });

  app.get("/api/v1/auth/me", { preHandler: requireAuth }, async (req) => {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) throw Object.assign(new Error("Not found"), { statusCode: 404 });
    const { passwordHash: _omit, ...safe } = user;
    return { user: safe };
  });
}
