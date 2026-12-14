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

import providerRoutes from "./src/routes/provider/providerRoutes.js";

import { socketAuthenticateUser } from "./src/middleware/socketAuth.middleware.js";

const app = express();

const port = process.env.PORT || 4000;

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

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/auth", customerAuthRoutes);

app.use("/api/v1/admin/dashboard", adminDashboardRoutes);
app.use("/api/v1/admin/categories", adminCategoryRoutes);

app.use("/api/v1/admin/catalogue", adminCatalogueRoutes);

app.use("/api/v1/admin/services", adminServiceRoutes);
app.use("/api/v1/admin/subservices", adminSubServiceRoutes);

app.use("/api/v1", authenticatedRoutes);
app.use("/api/v1/customer", customerAddressRoutes);
app.use("/api/v1/location", locationRoutes);

app.use("/api/v1/provider", providerRoutes);

const httpServer = createServer(app);

// ========================================
// 1. INITIALIZE SOCKET.IO
// ========================================

const io = new Server(httpServer, {
  cors: {
    origin: process.env.FRONTEND_URL,
    credentials: true,
  },
});

// ========================================
// 2. SOCKET.IO AUTHENTICATION
// ========================================

io.use(socketAuthenticateUser);

// ========================================
// 3. SOCKET.IO CONNECTION
// ========================================

io.on("connection", async (socket) => {
  try {
    const user = socket.data.user;

    if (!user || !user.id || !user.role) {
      socket.disconnect(true);
      return;
    }

    const userId = user.id;
    const role = user.role;

    console.log("Socket connected:", {
      socketId: socket.id,
      userId,
      role,
    });

    // CUSTOMER
    if (role === "CUSTOMER") {
      const room = `customer_${userId}`;

      await socket.join(room);

      console.log("Socket joined room:", { userId, role, room,});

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

      console.log("Socket joined room:", { userId, role, room,});

      socket.emit("provider:connected", {
        success: true,
        message: "Provider connected successfully.",
        room,
      });
    }

    // ADMIN / SUPER_ADMIN
    else if (["ADMIN", "SUPER_ADMIN"].includes(role)) {
      await socket.join("admin-dashboard");

      console.log("Socket joined room:", { userId, role, room,});

      socket.emit("admin:connected", {
        success: true,
        message: "Connected to admin dashboard successfully.",
      });
    }

    // UNKNOWN ROLE
    else {
      console.log("Unauthorized socket role:", role);
      socket.disconnect(true);
      return;
    }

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
// 4. START SERVER
// ========================================

const startServer = async () => {
  try {
    await connectDb();

    // Start HTTP server with Socket.IO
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
