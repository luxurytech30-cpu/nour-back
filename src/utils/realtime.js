const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");

let io = null;

function initializeRealtime(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: true,
      credentials: true,
    },
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error("Unauthorized"));

      const user = jwt.verify(token, process.env.JWT_SECRET);
      if (user?.role !== "admin") return next(new Error("Forbidden"));

      socket.user = user;
      return next();
    } catch (_error) {
      return next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    socket.join("admins");
  });

  // Public namespace only emits invalidation flags; no appointment/customer data.
  // The authenticated admin namespace and its middleware remain separate.
  io.of("/booking");

  return io;
}

function broadcastAdminChange(resources) {
  if (!io) return;

  const normalizedResources = [...new Set(resources || [])].filter(Boolean);
  if (!normalizedResources.length) return;

  io.to("admins").emit("admin:data-changed", {
    resources: normalizedResources,
    changedAt: new Date().toISOString(),
  });
  if (normalizedResources.some(resource => ["appointments", "barbers", "services", "schedule"].includes(resource))) {
    io.of("/booking").emit("booking:changed", {
      catalog: normalizedResources.some(resource => ["barbers", "services", "schedule"].includes(resource)),
    });
  }
}

module.exports = {
  initializeRealtime,
  broadcastAdminChange,
};
