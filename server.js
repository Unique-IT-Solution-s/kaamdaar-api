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

// ========================================
// 1. EXPRESS MIDDLEWARE
// ========================================

app.use(helmet());

app.use(
  cors({
    origin: process.env.FRONTEND_URL,
    credentials: true,
  }),
);

app.use(express.json());
app.use(cookieParser());

// ========================================
// 2. HEALTH CHECK API
// ========================================

app.get("/", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "Kaamdaar API is running",
  });
});

// ========================================
// 3. API ROUTES
// ========================================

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
// 4. CREATE HTTP SERVER

const httpServer = createServer(app);

// =========================
// 5. INITIALIZE SOCKET.IO

const io = new Server(httpServer, {
  cors: {
    origin: process.env.FRONTEND_URL,
    credentials: true,
  },
});

// Make Socket.IO accessible inside controllers.
// Usage: req.app.get("io")
app.set("io", io);

// ========================================
// 6. SOCKET.IO AUTHENTICATION
// ========================================

io.use(socketAuthenticateUser);

// ========================================
// 7. SOCKET.IO CONNECTION
// ========================================

io.on("connection", async (socket) => {
  try {
    const user = socket.data.user;

    // Ensure authenticated identity exists.
    if (!user?.id || !user?.role) {
      socket.disconnect(true);
      return;
    }

    const userId = user.id;
    const role = user.role;

    // Each authenticated session gets its own private room.
    const sessionRoom = `session:${user.sessionId}`;

    await socket.join(sessionRoom);

    console.log("Socket connected:", {
      socketId: socket.id,
      userId,
      role,
    });

    // ====================================
    // CUSTOMER CONNECTION
    // ====================================

    if (role === "CUSTOMER") {
      const room = `customer_${userId}`;

      await socket.join(room);

      console.log("Socket joined room:", {
        userId,
        role,
        room,
      });

      socket.emit("customer:connected", {
        success: true,
        message: "Customer connected successfully.",
        room,
      });
    }

    // ====================================
    // PROVIDER CONNECTION
    // ====================================
    else if (role === "PROVIDER") {
      const room = `provider:${userId}`;

      await socket.join(room);

      console.log("Socket joined room:", {
        userId,
        role,
        room,
      });

      socket.emit("provider:connected", {
        success: true,
        message: "Provider connected successfully.",
        room,
      });
    }

    // ====================================
    // ADMIN / SUPER_ADMIN CONNECTION
    // ====================================
    else if (["ADMIN", "SUPER_ADMIN"].includes(role)) {
      const room = "admin-dashboard";

      await socket.join(room);

      console.log("Socket joined room:", {
        userId,
        role,
        room,
      });

      socket.emit("admin:connected", {
        success: true,
        message: "Connected to admin dashboard successfully.",
        room,
      });
    }

    // ====================================
    // UNKNOWN ROLE
    // ====================================
    else {
      console.warn("Unauthorized socket role:", role);

      socket.disconnect(true);
      return;
    }

    // ====================================
    // SOCKET DISCONNECTION
    // ====================================

    socket.on("disconnect", (reason) => {
      console.log("Socket disconnected:", {
        socketId: socket.id,
        userId,
        role,
        reason,
      });
    });
  } catch (error) {
    console.error("Socket connection error:", error);

    socket.disconnect(true);
  }
});

// ========================================
// 8. START SERVER
// ========================================

const startServer = async () => {
  try {
    // Connect MongoDB before starting the server.
    await connectDb();

    // Start HTTP server with Socket.IO.
    httpServer.listen(port, "0.0.0.0", () => {
      console.log(`Server running on port ${port}`);
      console.log("Socket.IO server is ready");
      console.log(`Local API: http://localhost:${port}`);
      console.log(`Network API: http://YOUR_MAC_IP:${port}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);

    process.exit(1);
  }
};

startServer();

export { app, httpServer, io };
