import { createServer, type IncomingHttpHeaders } from "node:http";
import next from "next";
import { Server } from "socket.io";
import { setIo } from "./src/server/io";

const port = Number(process.env.PORT ?? 3000);
const dev = process.env.NODE_ENV !== "production";
const app = next({ dev });
const handle = app.getRequestHandler();

// Ask Auth.js (our own /api/auth/session) who owns the cookie, so session logic lives in one place.
// shortcut: one local HTTP call per socket connection; decode the session cookie directly if connects get hot.
async function sessionUser(headers: IncomingHttpHeaders) {
  const res = await fetch(`http://localhost:${port}/api/auth/session`, {
    headers: { cookie: headers.cookie ?? "" },
  });
  const session = await res.json();
  return session?.user ?? null;
}

app.prepare().then(() => {
  const httpServer = createServer(handle);
  // Next.js leaves WebSocket upgrades alone unless they match one of its routes,
  // so no app route may match /socket.io/ (e.g. a root catch-all page).
  const io = new Server(httpServer);
  setIo(io);

  io.use(async (socket, next) => {
    try {
      const user = await sessionUser(socket.handshake.headers);
      if (!user) return next(new Error("unauthorized"));
      socket.data.user = user;
      next();
    } catch (err) {
      next(err as Error);
    }
  });

  io.on("connection", (socket) => {
    console.log(`socket connected: ${socket.data.user.name}`);
  });

  httpServer.listen(port, () => {
    console.log(`> Ready on http://localhost:${port} (${dev ? "development" : "production"})`);
  });
});
