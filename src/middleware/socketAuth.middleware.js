import mongoose from "mongoose";

import { verifyAccessToken } from "../utils/token.js";
import User from "../models/User.js";
import UserSession from "../models/UserSession.js";

const ALLOWED_ROLES = ["CUSTOMER", "PROVIDER", "ADMIN", "SUPER_ADMIN"];

export const socketAuthenticateUser = async (socket, next) => {
  console.log("SOCKET AUTH START:", socket.id);

  try {
    // 1. Extract access token
    const token = socket.handshake.auth?.accessToken;

    if (typeof token !== "string" || !token.trim()) {
      console.warn("SOCKET AUTH FAILED: Token missing");
      return next(new Error("AUTH_TOKEN_REQUIRED"));
    }

    console.log("SOCKET AUTH TOKEN PRESENT");

    // 2. Verify JWT
    const decoded = verifyAccessToken(token);

    if (
      !decoded?.userId ||
      !decoded?.sessionId ||
      !decoded?.role ||
      !mongoose.isValidObjectId(decoded.userId) ||
      !mongoose.isValidObjectId(decoded.sessionId)
    ) {
      console.warn("SOCKET AUTH FAILED: Invalid token payload");
      return next(new Error("INVALID_TOKEN_PAYLOAD"));
    }

    // 3. Validate role
    if (!ALLOWED_ROLES.includes(decoded.role)) {
      console.warn("SOCKET AUTH FAILED: Invalid role");
      return next(new Error("INVALID_USER_ROLE"));
    }

    // 4. Verify active session
    const activeSession = await UserSession.findOne({
      _id: decoded.sessionId,
      user_id: decoded.userId,
      revoked_at: null,
      expires_at: { $gt: new Date() },
    })
      .select("_id user_id platform expires_at")
      .lean();

    if (!activeSession) {
      console.warn("SOCKET AUTH FAILED: Session unavailable");
      return next(new Error("SESSION_EXPIRED_OR_REVOKED"));
    }

    // 5. Verify active user
    const user = await User.findOne({
      _id: decoded.userId,
      account_status: "ACTIVE",
    })
      .select("_id user_type account_status")
      .lean();

    if (!user) {
      console.warn("SOCKET AUTH FAILED: User unavailable");
      return next(new Error("USER_UNAVAILABLE"));
    }

    // 6. Verify role consistency
    if (user.user_type !== decoded.role) {
      console.warn("SOCKET AUTH FAILED: Role mismatch");
      return next(new Error("ROLE_MISMATCH"));
    }

    // 7. Attach authenticated identity
    socket.data.user = {
      id: user._id.toString(),
      userId: user._id.toString(),
      role: user.user_type,
      sessionId: activeSession._id.toString(),
      platform: activeSession.platform,
      sessionExpiresAt: activeSession.expires_at,
    };

    // 8. Authentication success
    console.log("SOCKET AUTH SUCCESS:", {
      socketId: socket.id,
      userId: user._id.toString(),
      role: user.user_type,
      sessionId: activeSession._id.toString(),
    });

    return next();
  } catch (error) {
    console.error("SOCKET AUTH ERROR:", {
      socketId: socket.id,
      name: error.name,
      message: error.message,
    });

    if (error.name === "TokenExpiredError") {
      return next(new Error("ACCESS_TOKEN_EXPIRED"));
    }

    if (error.name === "JsonWebTokenError") {
      return next(new Error("INVALID_ACCESS_TOKEN"));
    }

    return next(new Error("AUTHENTICATION_FAILED"));
  }
};
