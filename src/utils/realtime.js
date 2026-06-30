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
}

module.exports = {
  initializeRealtime,
  broadcastAdminChange,
};
