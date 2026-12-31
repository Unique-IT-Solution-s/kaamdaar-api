import express from "express";
import cors from "cors";
import helmet from "helmet";
import "dotenv/config";
import cookieParser from "cookie-parser";
import { createServer } from "http";
import { Server } from "socket.io";

import connectDb from "./src/config/db.js";

import authRoutes from "./src/routes/authRoutes.js";
import authenticatedRoutes from "./src/routes/authenticatedRoutes.js";
import customerAuthRoutes from "./src/routes/customerAuthRoutes.js";
import customerAddressRoutes from "./src/routes/customerAddress.routes.js";
import locationRoutes from "./src/routes/location.routes.js";

import adminDashboardRoutes from "./src/routes/Admin/dashboard.routes.js";
import adminCategoryRoutes from "./src/routes/Admin/category.routes.js";
import adminServiceRoutes from "./src/routes/Admin/service.routes.js";
import adminSubServiceRoutes from "./src/routes/Admin/subService.routes.js";
import adminCatalogueRoutes from "./src/routes/Admin/adminCatalogue.routes.js";
import adminProviderRoutes from "./src/routes/Admin/adminProvider.routes.js";

import providerRoutes from "./src/routes/provider/providerRoutes.js";

import { socketAuthenticateUser } from "./src/middleware/socketAuth.middleware.js";

const app = express();

const port = process.env.PORT || 4000;

console.log("Backend process ID:", process.pid);

// =========================
// 1. EXPRESS MIDDLEWARE

app.use(helmet());

app.use(
  cors({
    origin: process.env.FRONTEND_URL,
    credentials: true,
  }),
);

app.use(express.json());
app.use(cookieParser());

app.get("/", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "Kaamdaar API is running",
  });
});

// ===============
// 3. API ROUTES

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/auth", customerAuthRoutes);

app.use("/api/v1/admin/dashboard", adminDashboardRoutes);
app.use("/api/v1/admin/categories", adminCategoryRoutes);
app.use("/api/v1/admin/catalogue", adminCatalogueRoutes);
app.use("/api/v1/admin/services", adminServiceRoutes);
app.use("/api/v1/admin/subservices", adminSubServiceRoutes);
app.use("/api/v1/admin/providers", adminProviderRoutes);

app.use("/api/v1", authenticatedRoutes);
app.use("/api/v1/customer", customerAddressRoutes);
app.use("/api/v1/location", locationRoutes);

app.use("/api/v1/provider", providerRoutes);

// =======================
// CREATE HTTP SERVER

const httpServer = createServer(app);

// =======================
// INITIALIZE SOCKET.IO

const io = new Server(httpServer, {
  cors: {
    origin: process.env.FRONTEND_URL,
    credentials: true,
  },
});

app.set("io", io);

// =======================
// ENGINE.IO DIAGNOSTICS

io.engine.on("connection", (engineSocket) => {
  console.log("ENGINE.IO CONNECTION ESTABLISHED:", {
    sid: engineSocket.id,
    transport: engineSocket.transport.name,
    remoteAddress: engineSocket.request.socket.remoteAddress,
  });

  engineSocket.on("close", (reason) => {
    console.log("ENGINE.IO CONNECTION CLOSED:", {
      sid: engineSocket.id,
      reason,
    });
  });

  engineSocket.on("error", (error) => {
    console.error("ENGINE.IO SOCKET ERROR:", {
      sid: engineSocket.id,
      message: error.message,
    });
  });
});

io.engine.on("connection_error", (err) => {
  console.error("ENGINE.IO CONNECTION ERROR:", {
    code: err.code,
    message: err.message,
    context: err.context,
  });
});

// =======================
// SOCKET AUTHENTICATION
// Register only ONCE
// =======================

io.use(socketAuthenticateUser);

// =======================
// SOCKET CONNECTION
// =======================

io.on("connection", async (socket) => {
  const user = socket.data.user;

  console.log("SOCKET CONNECTED:", {
    socketId: socket.id,
    userId: user?.id,
    role: user?.role,
    transport: socket.conn.transport.name,
  });

  try {
    if (!user?.id || !user?.role || !user?.sessionId) {
      console.error("SOCKET IDENTITY MISSING");
      socket.disconnect(true);
      return;
    }

    const { id: userId, role, sessionId } = user;

    // Join authenticated session room
    const sessionRoom = `session:${sessionId}`;
    await socket.join(sessionRoom);

    // CUSTOMER
    if (role === "CUSTOMER") {
      const room = `customer_${userId}`;

      await socket.join(room);

      socket.emit("customer:connected", {
        success: true,
        message: "Customer connected successfully.",
        room,
      });
    }

    // PROVIDER
    else if (role === "PROVIDER") {
      const room = `provider:${userId}`;

      await socket.join(room);

      socket.emit("provider:connected", {
        success: true,
        message: "Provider connected successfully.",
        room,
      });

      console.log("PROVIDER ROOM JOIN VERIFIED:", {
        socketId: socket.id,
        userId,
        expectedRoom: room,
        joinedRooms: [...socket.rooms],
        roomSocketCount: io.sockets.adapter.rooms.get(room)?.size ?? 0,
      });
    }

    // ADMIN / SUPER_ADMIN
    else if (["ADMIN", "SUPER_ADMIN"].includes(role)) {
      const room = "admin-dashboard";

      await socket.join(room);

      socket.emit("admin:connected", {
        success: true,
        message: "Connected to admin dashboard successfully.",
        room,
      });
    } else {
      console.warn("UNAUTHORIZED SOCKET ROLE:", role);
      socket.disconnect(true);
      return;
    }

    console.log("SOCKET ROOM JOINED:", {
      socketId: socket.id,
      userId,
      role,
      sessionRoom,
    });

    socket.on("disconnect", (reason) => {
      console.log("SOCKET DISCONNECTED:", {
        socketId: socket.id,
        userId,
        role,
        reason,
      });
    });
  } catch (error) {
    console.error("SOCKET CONNECTION HANDLER ERROR:", error);
    socket.disconnect(true);
  }
});

// =======================
// START SERVER
// =======================

const startServer = async () => {
  try {
    await connectDb();

    httpServer.listen(port, "0.0.0.0", () => {
      console.log(`Server running on port ${port}`);
      console.log("Socket.IO server is ready");
      console.log(`Local API: http://localhost:${port}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();

export { app, httpServer, io };
