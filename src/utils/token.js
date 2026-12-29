import jwt from "jsonwebtoken";
import mongoose from "mongoose";

// ==================================================
// CONFIGURATION
// ==================================================

const ACCESS_TOKEN_SECRET = process.env.JWT_ACCESS_SECRET;

if (!ACCESS_TOKEN_SECRET) {
  throw new Error("JWT_ACCESS_SECRET is missing.");
}

const JWT_ISSUER = "kaamdaar-api";
const JWT_AUDIENCE = "kaamdaar-app";
const ACCESS_TOKEN_EXPIRY = "300m";
const JWT_ALGORITHM = "HS256";

const ALLOWED_ROLES = ["CUSTOMER", "PROVIDER", "ADMIN", "SUPER_ADMIN"];

// ==================================================
// 1. GENERATE ACCESS TOKEN
// ==================================================

export const generateAccessToken = (user, sessionId) => {
  if (!user?._id || !mongoose.isObjectIdOrHexString(user._id)) {
    throw new Error("Valid user is required to generate access token.");
  }

  if (!sessionId || !mongoose.isObjectIdOrHexString(sessionId)) {
    throw new Error("Valid session ID is required.");
  }

  if (!ALLOWED_ROLES.includes(user.user_type)) {
    throw new Error("Invalid user role.");
  }

  return jwt.sign(
    {
      userId: user._id.toString(),
      role: user.user_type,
      sessionId: sessionId.toString(),
    },
    ACCESS_TOKEN_SECRET,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: ACCESS_TOKEN_EXPIRY,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    },
  );
};

// ==================================================
// 2. VERIFY ACCESS TOKEN
// ==================================================

export const verifyAccessToken = (token) => {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Access token is required.");
  }

  return jwt.verify(token, ACCESS_TOKEN_SECRET, {
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    algorithms: [JWT_ALGORITHM],
  });
};
