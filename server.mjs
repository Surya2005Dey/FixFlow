// Custom server: runs Next.js and Socket.IO on one port.
import { createServer } from "node:http";
import nextEnv from "@next/env";
import next from "next";
import { Server } from "socket.io";
import { jwtVerify } from "jose";
import { PrismaClient } from "@prisma/client";

const dev = !process.argv.includes("--prod");
if (!dev) process.env.NODE_ENV = "production";
nextEnv.loadEnvConfig(process.cwd(), dev);

const port = Number(process.env.PORT || 3000);
// In development only this computer can connect. Set HOST=0.0.0.0 to test from a phone.
const host = process.env.HOST || (dev ? "localhost" : undefined);
const trustProxy = process.env.TRUST_PROXY === "1"; // only behind a proxy that sets X-Forwarded-For
const secret = process.env.SESSION_SECRET ?? "";
if (!dev && (secret.length < 32 || secret.startsWith("change-me")))
  throw new Error("Set SESSION_SECRET to a long random value (32+ characters) before running in production.");

// Only these pages accept photo and video uploads; every other request body stays small.
const UPLOAD_PATHS = /^\/(request$|d\/|admin\/jobs\/new$|tech\/jobs\/)/;
const SMALL_BODY = 200 * 1024;

const app = next({ dev, port });

const handle = app.getRequestHandler();

let db;

/** The signed-in staff member, only if the account is still active and the session not revoked. */
async function sessionFrom(cookieHeader = "") {
  const match = cookieHeader.match(/(?:^|;\s*)ff_session=([^;]+)/);
  if (!match || !process.env.SESSION_SECRET) return null;
  try {
    const key = new TextEncoder().encode(process.env.SESSION_SECRET);
    const { payload } = await jwtVerify(match[1], key);
    db ??= new PrismaClient();
    const user = await db.user.findUnique({
      where: { id: String(payload.uid) },
      select: { role: true, active: true, sessionVersion: true },
    });
    if (!user?.active || (payload.v ?? 0) !== user.sessionVersion) return null;
    return { uid: payload.uid, role: user.role };
  } catch {
    return null;
  }
}

/** Staff pages need that staff role; customer pages need a sign-in or a proven phone. */
async function mayUpload(path, cookieHeader = "") {
  if (!UPLOAD_PATHS.test(path)) return false;
  const session = await sessionFrom(cookieHeader); // checks the account is active and not revoked
  if (path.startsWith("/admin/")) return session?.role === "ADMIN";
  if (path.startsWith("/tech/")) return session?.role === "TECHNICIAN";
  if (session) return true;
  const proof = cookieHeader.match(/(?:^|;\s*)ff_phone=([^;]+)/)?.[1];
  if (!proof || !secret) return false;
  try {
    await jwtVerify(proof, new TextEncoder().encode(secret), { audience: "phone" });
    return true;
  } catch {
    return false;
  }
}
await app.prepare();
const server = createServer(async (req, res) => {
  // Never believe an address typed by the visitor: rate limits depend on it.
  const forwarded = trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").pop().trim() : "";
  req.headers["x-forwarded-for"] = forwarded || req.socket.remoteAddress || "local";

  const length = Number(req.headers["content-length"] ?? 0);
  if (req.method === "POST" && (req.headers["transfer-encoding"] || length > SMALL_BODY)) {
    if (!(await mayUpload((req.url ?? "").split("?")[0], req.headers.cookie))) {
      res.writeHead(413, { Connection: "close" });
      res.end("Request too large.");
      return;
    }
  }
  handle(req, res);
});
const io = new Server(server);

// Events carry no private data: clients only learn that they should refresh.
io.on("connection", async (socket) => {
  const session = await sessionFrom(socket.handshake.headers.cookie);
  if (session?.role === "ADMIN") socket.join("staff");
  if (session?.role === "TECHNICIAN") socket.join(`tech:${session.uid}`);
  socket.on("watch", (token) => {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{24}$/.test(token)) return;
    for (const room of socket.rooms) if (room.startsWith("job:")) socket.leave(room); // one job per tab
    socket.join(`job:${token}`);
  });
  socket.emit("ready");
});

globalThis.__fixflowIo = io;

server.listen(port, host, () => {
  console.log(`> FixFlow ready on http://localhost:${port} (${dev ? "development" : "production"})`);
});
