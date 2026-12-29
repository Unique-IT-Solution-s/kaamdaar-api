import mongoose from "mongoose";
import axios from "axios";
import "dotenv/config";

import User from "../models/User.js";
import Role from "../models/Role.js";
import CustomerProfile from "../models/CustomerProfile.js";
import ProviderProfile from "../models/ProviderProfile.js";
import UserSession from "../models/UserSession.js";
import CustomerAddress from "../models/CustomerAddress.js";

import { adminAuth } from "../config/firebaseAdmin.js";

import {
  createUserSession,
  rotateRefreshToken,
} from "../services/authSession.service.js";

// ==================================================
// CONSTANTS
// ==================================================

const OTP_EXPIRY_MINUTES = 5;
const MAX_OTP_ATTEMPTS = 5;

const ALLOWED_PLATFORMS = ["WEB", "ANDROID", "IOS"];

const REFRESH_COOKIE_NAME = "kaamdaar_refresh_token";

const REFRESH_TOKEN_DAYS = 30;

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/api/v1/auth",
};

// ==================================================
// HELPER FUNCTIONS
// ==================================================

const normalizeIndianPhone = (value) => {
  let phone = String(value || "")
    .trim()
    .replace(/\D/g, "");

  if (phone.length === 12 && phone.startsWith("91")) {
    phone = phone.slice(2);
  }

  if (phone.length === 11 && phone.startsWith("0")) {
    phone = phone.slice(1);
  }

  return phone;
};

const serializeCustomerProfile = (profile) => {
  if (!profile) return null;

  return {
    totalBookings: profile.totalBookings,
    totalSpent: profile.totalSpent,
    loyaltyPoints: profile.loyaltyPoints,
    dateOfBirth: profile.dateOfBirth,
    gender: profile.gender,
    preferences: profile.preferences,
    isBlocked: profile.isBlocked,
    address_count: profile.address_count,
  };
};

// Only return information safe for the provider login response.
const serializeProviderProfile = (profile) => {
  if (!profile) return null;

  return {
    id: profile._id,

    provider_type: profile.provider_type,
    display_name: profile.display_name,
    business_name: profile.business_name,
    description: profile.description,
    experience_years: profile.experience_years,

    approval: {
      status: profile.approval?.status,
      rejection_reason: profile.approval?.rejection_reason || null,
    },

    kyc: {
      status: profile.kyc?.status,
    },

    service_ids: (profile.service_ids || []).map((id) => id.toString()),

    sub_service_ids: (profile.sub_service_ids || []).map((id) => id.toString()),

    service_areas: (profile.service_areas || []).map((area) => ({
      city_id: area.city_id?.toString(),

      pincode_ids: (area.pincode_ids || []).map((id) => id.toString()),
    })),

    rating: profile.rating
      ? {
          average: profile.rating.average,
          total_reviews: profile.rating.total_reviews,
          distribution: profile.rating.distribution,
        }
      : null,

    performance: profile.performance
      ? {
          total_bookings: profile.performance.total_bookings,
          completed_bookings: profile.performance.completed_bookings,
          cancelled_bookings: profile.performance.cancelled_bookings,
          active_bookings: profile.performance.active_bookings,
        }
      : null,

    is_accepting_bookings: profile.is_accepting_bookings,
    is_online: profile.is_online,

    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
};

const getUserId = (req) =>
  req.user?.userId ||
  req.user?.id ||
  req.user?._id?.toString() ||
  req.user?.user?._id?.toString();

const isValidObjectId = (id) =>
  typeof id === "string" && mongoose.isValidObjectId(id);

const sendErrorResponse = (res, statusCode, message, code) =>
  res.status(statusCode).json({
    success: false,
    code,
    message,
  });

const setRefreshCookie = (res, refreshToken, expiresAt) => {
  if (process.env.NODE_ENV === "production") {
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      ...REFRESH_COOKIE_OPTIONS,
      expires: expiresAt,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    });
  }
};

const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS);
};

// ==================================================
// 1. REQUEST OTP
// POST /api/v1/auth/otp/request
// ==================================================

// export const requestOtpController = async (req, res) => {
//   try {
//     const { mobile, recaptchaToken, platform } = req.body;

//     if (typeof mobile !== "string") {
//       return sendErrorResponse(
//         res,
//         400,
//         "Mobile number is required.",
//         "MOBILE_REQUIRED"
//       );
//     }

//     const normalizedMobile = mobile
//       .trim()
//       .replace(/[\s()-]/g, "");

//     if (!/^\+[1-9]\d{7,14}$/.test(normalizedMobile)) {
//       return sendErrorResponse(
//         res,
//         400,
//         "Enter a valid phone number with country code.",
//         "INVALID_MOBILE"
//       );
//     }

//  // if (
//     //   typeof recaptchaToken !== "string" ||
//     //   !recaptchaToken.trim()
//     // ) {
//     //   return sendErrorResponse(
//     //     res,
//     //     400,
//     //     "App verification is required.",
//     //     "APP_VERIFICATION_REQUIRED"
//     //   );
//     // }

//     const clientPlatform = platform || "WEB";

//     if (!ALLOWED_PLATFORMS.includes(clientPlatform)) {
//       return sendErrorResponse(
//         res,
//         400,
//         "Invalid platform.",
//         "INVALID_PLATFORM"
//       );
//     }

//     const firebaseResult = await sendFirebaseOtp({
//       phoneNumber: normalizedMobile,
//       recaptchaToken: recaptchaToken.trim(),
//     });

//     if (!firebaseResult?.sessionInfo) {
//       return sendErrorResponse(
//         res,
//         502,
//         "Firebase OTP session was not created.",
//         "FIREBASE_SESSION_FAILED"
//       );
//     }

//     const challengeId = crypto.randomUUID();

//     await OtpChallenge.create({
//       challenge_id: challengeId,
//       mobile: normalizedMobile,
//       session_info: firebaseResult.sessionInfo,
//       platform: clientPlatform,
//       attempts: 0,
//       expires_at: new Date(
//         Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000
//       ),
//     });

//     return res.status(200).json({
//       success: true,
//       message: "OTP sent successfully.",
//       data: {
//         challengeId,
//         expiresIn: OTP_EXPIRY_MINUTES * 60,
//       },
//     });
//   } catch (error) {
//     console.error("Request OTP error:", error.message);

//     return sendErrorResponse(
//       res,
//       400,
//       "Unable to send OTP.",
//       "OTP_REQUEST_FAILED"
//     );
//   }
// };

export const requestOtpController = async (req, res) => {
  try {
    // 1. Normalize phone number
    const phone = String(req.body.phone || "")
      .replace(/\D/g, "")
      .slice(-10);

    // 2. Validate Indian mobile number
    const phoneRegex = /^[6-9]\d{9}$/;

    if (!phone) {
      return res.status(422).json({
        status: false,
        message: "Mobile number is required.",
      });
    }

    if (!phoneRegex.test(phone)) {
      return res.status(422).json({
        status: false,
        message: "Please provide a valid 10-digit Indian mobile number only.",
      });
    }

    // 3. Prepare Firebase phone number
    const phoneNumber = `+91${phone}`;

    // 4. Get Firebase API Key
    const apiKey = process.env.FIREBASE_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        status: false,
        message: "Firebase API key configuration is missing.",
      });
    }

    // 5. Send OTP through Firebase
    const response = await axios.post(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${apiKey}`,
      {
        phoneNumber,
      },
      {
        timeout: 15000,
      },
    );

    // console.log("response of firebse", response);

    // 6. Return successful response
    return res.status(200).json({
      status: true,
      message: "OTP request processed successfully!",
      phone,
      sessionInfo: response.data.sessionInfo,
    });
  } catch (error) {
    // 7. Handle Firebase errors
    if (error.response) {
      return res.status(error.response.status || 400).json({
        status: false,
        message: "Firebase Auth Error",
        error: error.response.data?.error?.message || "Unknown error occurred.",
      });
    }

    // 8. Handle network/server errors
    return res.status(500).json({
      status: false,
      message: "Network/Server Error: " + error.message,
    });
  }
};

// ==================================================
// 2. VERIFY OTP
// POST /api/v1/auth/otp/verify
// ==================================================

// export const verifyOtpController = async (req, res) => {
//   try {
//     let phone = String(req.body.phone || "")
//       .trim()
//       .replace(/\D/g, "");

//     console.log("phone", phone);

//     // Normalize Indian country code.
//     if (phone.length === 12 && phone.startsWith("91")) {
//       phone = phone.slice(2);
//     }
//     if (phone.length === 11 && phone.startsWith("0")) {
//       phone = phone.slice(1);
//     }

//     const { sessionInfo, code } = req.body;

//     const errors = {};

//     if (!phone) {
//       errors.phone = "Mobile number is required.";
//     } else if (!/^[6-9]\d{9}$/.test(phone)) {
//       errors.phone = "Please provide a valid 10-digit Indian mobile number.";
//     }

//     if (typeof sessionInfo !== "string" || !sessionInfo.trim()) {
//       errors.sessionInfo = "Session information is required.";
//     }

//     if (!/^\d{6}$/.test(String(code ?? ""))) {
//       errors.code = "OTP code must be 6 digits.";
//     }

//     if (Object.keys(errors).length > 0) {
//       return res.status(422).json({
//         status: false,
//         message: Object.values(errors)[0],
//         errors,
//       });
//     }

//     // ------------------------------------------------
//     // 2. FIREBASE API KEY
//     // ------------------------------------------------

//     const apiKey = process.env.FIREBASE_API_KEY;

//     if (!apiKey) {
//       return res.status(500).json({
//         status: false,
//         message: "Firebase API key configuration is missing.",
//       });
//     }

//     // ------------------------------------------------
//     // 3. VERIFY OTP THROUGH FIREBASE REST API
//     // ------------------------------------------------

//     let firebaseResult;

//     try {
//       const response = await axios.post(
//         `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=${apiKey}`,
//         {
//           sessionInfo: sessionInfo.trim(),
//           code: String(code),
//         },
//         {
//           timeout: 15000,
//         },
//       );

//       firebaseResult = response.data;
//       // console.log("firebaseResult", firebaseResult);
//     } catch (firebaseError) {
//       const firebaseErrorMessage = firebaseError.response?.data?.error?.message;

//       console.error(
//         "Firebase OTP Verification Error:",
//         firebaseErrorMessage || firebaseError.message,
//       );

//       return res.status(400).json({
//         status: false,
//         message: "OTP Verification Failed",
//         error: firebaseErrorMessage || "Invalid or expired OTP.",
//       });
//     }

//     // ------------------------------------------------
//     // 4. VERIFY FIREBASE PHONE NUMBER
//     // ------------------------------------------------

//     const firebasePhone = firebaseResult.phoneNumber;
//     const formattedPhone = `+91${phone}`;
//     // console.log("formatted phone", formattedPhone);

//     if (firebasePhone !== formattedPhone) {
//       return res.status(400).json({
//         status: false,
//         message: "Phone number mismatch with Firebase verification.",
//       });
//     }

//     if (
//       !firebaseResult?.idToken ||
//       !firebaseResult?.localId ||
//       !firebaseResult?.phoneNumber
//     ) {
//       return res.status(401).json({
//         status: false,
//         message: "Firebase authentication failed.",
//       });
//     }

//     // Verify Firebase identity token.
//     const decodedToken = await adminAuth.verifyIdToken(firebaseResult.idToken);

//     // console.log("decoded token", decodedToken);

//     if (
//       !decodedToken.uid ||
//       decodedToken.uid !== firebaseResult.localId ||
//       decodedToken.phone_number !== formattedPhone
//     ) {
//       return res.status(401).json({
//         status: false,
//         message: "Firebase identity verification failed.",
//       });
//     }

//     // 5. FIND OR CREATE USER
//     // ------------------------------------------------

//     const firebaseUid = decodedToken.uid;

//     let user = await User.findOne({
//       mobile: formattedPhone,
//     });

//     let customerProfile = null;
//     let isNewUser = false;

//     // ------------------------------------------------
//     // 6. CHECK FIREBASE UID ALREADY LINKED
//     // ------------------------------------------------

//     const firebaseUidUser = await User.findOne({
//       firebase_uid: firebaseUid,
//     });

//     if (firebaseUidUser && firebaseUidUser.mobile !== formattedPhone) {
//       return res.status(409).json({
//         status: false,
//         message: "Firebase account is already linked to another user.",
//       });
//     }

//     // ------------------------------------------------
//     // 7. EXISTING USER LOGIN
//     // ------------------------------------------------

//     if (user) {
//       // Allow only these user types through this web login API.
//       const allowedUserTypes = ["CUSTOMER", "ADMIN", "PROVIDER", "SUPER_ADMIN"];

//       if (!allowedUserTypes.includes(user.user_type)) {
//         return res.status(403).json({
//           status: false,
//           message: "This account cannot log in through this application.",
//         });
//       }

//       // Check user account status.
//       if (user.account_status !== "ACTIVE") {
//         return res.status(403).json({
//           status: false,
//           message: "Your account is unavailable. Please contact support.",
//         });
//       }

//       // Check existing Firebase UID.
//       if (user.firebase_uid && user.firebase_uid !== firebaseUid) {
//         return res.status(409).json({
//           status: false,
//           message: "This mobile number is linked to another Firebase account.",
//         });
//       }

//       // Customer-specific profile handling.
//       if (user.user_type === "CUSTOMER") {
//         customerProfile = await CustomerProfile.findOne({
//           userId: user._id,
//         });

//         // Create missing customer profile if necessary.
//         if (!customerProfile) {
//           customerProfile = await CustomerProfile.findOneAndUpdate(
//             { userId: user._id },
//             {
//               $setOnInsert: {
//                 userId: user._id,
//               },
//             },
//             {
//               returnDocument: "after",
//               upsert: true,
//               setDefaultsOnInsert: true,
//             },
//           );
//         }

//         // Check customer-specific blocking.
//         if (customerProfile.isBlocked) {
//           return res.status(403).json({
//             status: false,
//             message: "Your customer account is blocked.",
//           });
//         }
//       }

//       // Link Firebase UID if not already linked.
//       if (!user.firebase_uid) {
//         user.firebase_uid = firebaseUid;
//       }

//       user.mobile_verified = true;
//       user.last_login_at = new Date();

//       await user.save();
//     }

//     // ------------------------------------------------
//     // 8. NEW CUSTOMER REGISTRATION
//     // ------------------------------------------------
//     else {
//       // Firebase UID should not already belong to another user.
//       if (firebaseUidUser) {
//         return res.status(409).json({
//           status: false,
//           message: "Firebase account is already registered.",
//         });
//       }

//       // Find CUSTOMER role.
//       const customerRole = await Role.findOne({
//         role_name: "CUSTOMER",
//       });

//       if (!customerRole) {
//         return res.status(500).json({
//           status: false,
//           message: "Customer role is not configured.",
//         });
//       }

//       // User and CustomerProfile must be created together.
//       const mongoSession = await mongoose.startSession();

//       try {
//         await mongoSession.withTransaction(async () => {
//           const createdUsers = await User.create(
//             [
//               {
//                 mobile: formattedPhone,
//                 firebase_uid: firebaseUid,
//                 role_id: customerRole._id,
//                 user_type: "CUSTOMER",
//                 mobile_verified: true,
//                 account_status: "ACTIVE",
//                 profile_completed: false,
//                 last_login_at: new Date(),
//               },
//             ],
//             {
//               session: mongoSession,
//             },
//           );

//           user = createdUsers[0];

//           const createdProfiles = await CustomerProfile.create(
//             [
//               {
//                 userId: user._id,
//                 isBlocked: false,
//               },
//             ],
//             {
//               session: mongoSession,
//             },
//           );

//           customerProfile = createdProfiles[0];
//         });

//         isNewUser = true;
//       } finally {
//         await mongoSession.endSession();
//       }
//     }

//     // ------------------------------------------------
//     // 9. CREATE USER SESSION
//     // ------------------------------------------------

//     const deviceId = req.body.device_id || req.body.deviceId || null;

//     const deviceName = req.body.deviceName || "Web Browser";
//     const platform = req.body?.platform || "WEB";

//     const allowedPlatforms = ["WEB", "ANDROID", "IOS"];

//     if (!allowedPlatforms.includes(platform)) {
//       return res.status(400).json({
//         success: false,
//         message: "Invalid platform.",
//       });
//     }

//     const sessionData = await createUserSession({
//       user,
//       platform,
//       deviceId,
//       deviceName,
//     });

//     // console.log("session data", sessionData);

//     // ------------------------------------------------
//     // 10. FETCH CUSTOMER ADDRESSES
//     // ------------------------------------------------

//     let addresses = [];
//     let defaultAddress = null;

//     if (user.user_type === "CUSTOMER" && customerProfile) {
//       addresses = await CustomerAddress.find({
//         customer_id: customerProfile._id,
//       })
//         .populate("city_id")
//         .sort({
//           is_default: -1,
//           created_at: -1,
//         })
//         .lean();

//       defaultAddress = addresses.find((address) => address.is_default) || null;
//     }

//     // Determine next step according to user type.
//     let nextStep;

//     if (user.user_type === "ADMIN" || user.user_type === "SUPER_ADMIN") {
//       nextStep = "ADMIN_DASHBOARD";
//     } else {
//       nextStep = isNewUser ? "PROFILE_REQUIRED" : "HOME";
//     }

//     // ------------------------------------------------
//     // 11. SET REFRESH TOKEN COOKIE
//     // ------------------------------------------------

//     res.cookie("kaamdaar_refresh_token", sessionData.refreshToken, {
//       httpOnly: true,
//       secure: process.env.NODE_ENV === "production",
//       sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
//       path: "/api/v1/auth",
//       maxAge: 30 * 24 * 60 * 60 * 1000,
//     });

//     // ------------------------------------------------
//     // 12. SUCCESS RESPONSE
//     // ------------------------------------------------

//     return res.status(isNewUser ? 201 : 200).json({
//       status: true,

//       message: isNewUser
//         ? "Customer registered and verified successfully."
//         : "Login successful.",

//       data: {
//         isNewUser,

//         next_step: nextStep,

//         user: {
//           id: user._id,
//           name: user.name,
//           mobile: user.mobile,
//           email: user.email,
//           role: user.user_type,
//           profile_image: user.profile_image,
//           profile_completed: user.profile_completed,
//           mobile_verified: user.mobile_verified,
//         },

//         // Only customers have CustomerProfile.
//         customerProfile: customerProfile
//           ? {
//               totalBookings: customerProfile.totalBookings,
//               totalSpent: customerProfile.totalSpent,
//               loyaltyPoints: customerProfile.loyaltyPoints,
//               dateOfBirth: customerProfile.dateOfBirth,
//               gender: customerProfile.gender,
//               preferences: customerProfile.preferences,
//               isBlocked: customerProfile.isBlocked,
//             }
//           : null,

//         addresses,
//         defaultAddress,

//         accessToken: sessionData.accessToken,

//         session: {
//           sessionId: sessionData.sessionId,
//           expiresAt: sessionData.expiresAt,
//         },
//       },
//     });
//   } catch (error) {
//     console.error("Verify OTP Server Error:", error.message);

//     return res.status(500).json({
//       status: false,
//       message: "Server Error: " + error.message,
//     });
//   }
// };

export const verifyOtpController = async (req, res) => {
  try {
    // ------------------------------------------------
    // 1. REQUEST VALIDATION
    // ------------------------------------------------

    const phone = normalizeIndianPhone(req.body.phone);

    const { sessionInfo, code } = req.body;

    const platform = String(req.body.platform || "WEB")
      .trim()
      .toUpperCase();

    const deviceId = req.body.deviceId || req.body.device_id || null;

    const deviceName = req.body.deviceName || null;

    const errors = {};

    if (!phone) {
      errors.phone = "Mobile number is required.";
    } else if (!/^[6-9]\d{9}$/.test(phone)) {
      errors.phone = "Please provide a valid 10-digit Indian mobile number.";
    }

    if (typeof sessionInfo !== "string" || !sessionInfo.trim()) {
      errors.sessionInfo = "Session information is required.";
    }

    if (!/^\d{6}$/.test(String(code ?? ""))) {
      errors.code = "OTP code must be 6 digits.";
    }

    if (!ALLOWED_PLATFORMS.includes(platform)) {
      errors.platform = "Invalid session platform.";
    }

    if (
      deviceId !== null &&
      (typeof deviceId !== "string" || deviceId.length > 200)
    ) {
      errors.deviceId = "Invalid device ID.";
    }

    if (
      deviceName !== null &&
      (typeof deviceName !== "string" || deviceName.length > 150)
    ) {
      errors.deviceName = "Invalid device name.";
    }

    if (Object.keys(errors).length > 0) {
      return res.status(422).json({
        status: false,
        message: Object.values(errors)[0],
        errors,
      });
    }

    const formattedPhone = `+91${phone}`;

    // ------------------------------------------------
    // 2. FIREBASE CONFIGURATION
    // ------------------------------------------------

    const apiKey = process.env.FIREBASE_API_KEY;

    if (!apiKey) {
      console.error("FIREBASE_API_KEY is missing.");

      return res.status(500).json({
        status: false,
        code: "FIREBASE_CONFIGURATION_ERROR",
        message: "Authentication service is unavailable.",
      });
    }

    // ------------------------------------------------
    // 3. VERIFY OTP THROUGH FIREBASE
    // ------------------------------------------------

    let firebaseResult;

    try {
      const response = await axios.post(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber?key=${apiKey}`,
        {
          sessionInfo: sessionInfo.trim(),
          code: String(code),
        },
        {
          timeout: 15000,
        },
      );

      firebaseResult = response.data;
    } catch (firebaseError) {
      const firebaseErrorCode = firebaseError.response?.data?.error?.message;

      console.error(
        "Firebase OTP verification failed:",
        firebaseErrorCode || firebaseError.message,
      );

      return res.status(400).json({
        status: false,
        code: "OTP_VERIFICATION_FAILED",
        message: "Invalid or expired OTP.",
      });
    }

    // ------------------------------------------------
    // 4. VERIFY FIREBASE RESPONSE
    // ------------------------------------------------

    if (
      !firebaseResult?.idToken ||
      !firebaseResult?.localId ||
      !firebaseResult?.phoneNumber
    ) {
      return res.status(401).json({
        status: false,
        code: "FIREBASE_AUTH_FAILED",
        message: "Firebase authentication failed.",
      });
    }

    if (firebaseResult.phoneNumber !== formattedPhone) {
      return res.status(401).json({
        status: false,
        code: "PHONE_NUMBER_MISMATCH",
        message: "Phone number does not match OTP verification.",
      });
    }

    // ------------------------------------------------
    // 5. VERIFY FIREBASE ID TOKEN
    // ------------------------------------------------

    let decodedToken;

    try {
      decodedToken = await adminAuth.verifyIdToken(firebaseResult.idToken);
    } catch (firebaseError) {
      console.error(
        "Firebase ID token verification failed:",
        firebaseError.message,
      );

      return res.status(401).json({
        status: false,
        code: "INVALID_FIREBASE_TOKEN",
        message: "Firebase identity verification failed.",
      });
    }

    const firebaseUid = decodedToken.uid;

    if (
      !firebaseUid ||
      firebaseUid !== firebaseResult.localId ||
      decodedToken.phone_number !== formattedPhone
    ) {
      return res.status(401).json({
        status: false,
        code: "FIREBASE_IDENTITY_MISMATCH",
        message: "Firebase identity verification failed.",
      });
    }

    // ------------------------------------------------
    // 6. FIND USER BY VERIFIED MOBILE NUMBER
    // ------------------------------------------------

    let user = await User.findOne({
      mobile: formattedPhone,
    });

    let customerProfile = null;
    let providerProfile = null;

    let isNewUser = false;

    // ------------------------------------------------
    // 7. CHECK FIREBASE UID OWNERSHIP
    // ------------------------------------------------

    const firebaseUidUser = await User.findOne({
      firebase_uid: firebaseUid,
    });

    if (firebaseUidUser && firebaseUidUser.mobile !== formattedPhone) {
      return res.status(409).json({
        status: false,
        code: "FIREBASE_ACCOUNT_ALREADY_LINKED",
        message: "Firebase account is already linked to another user.",
      });
    }

    // ------------------------------------------------
    // 8. EXISTING USER LOGIN
    // ------------------------------------------------

    if (user) {
      const allowedUserTypes = ["CUSTOMER", "PROVIDER", "ADMIN", "SUPER_ADMIN"];

      if (!allowedUserTypes.includes(user.user_type)) {
        return res.status(403).json({
          status: false,
          code: "INVALID_USER_ROLE",
          message: "This account cannot log in.",
        });
      }

      // Account status check.
      if (user.account_status !== "ACTIVE") {
        return res.status(403).json({
          status: false,
          code: "ACCOUNT_UNAVAILABLE",
          message: "Your account is unavailable. Please contact support.",
        });
      }

      // Prevent linking a different Firebase account.
      if (user.firebase_uid && user.firebase_uid !== firebaseUid) {
        return res.status(409).json({
          status: false,
          code: "FIREBASE_UID_CONFLICT",
          message: "This mobile number is linked to another Firebase account.",
        });
      }

      // ----------------------------------------------
      // CUSTOMER PROFILE
      // ----------------------------------------------

      if (user.user_type === "CUSTOMER") {
        customerProfile = await CustomerProfile.findOne({
          userId: user._id,
        });

        // Recover missing profile for an existing customer.
        if (!customerProfile) {
          customerProfile = await CustomerProfile.findOneAndUpdate(
            {
              userId: user._id,
            },
            {
              $setOnInsert: {
                userId: user._id,
              },
            },
            {
              returnDocument : "after",
              upsert: true,
              setDefaultsOnInsert: true,
              runValidators: true,
            },
          );
        }

        if (!customerProfile) {
          return res.status(500).json({
            status: false,
            code: "CUSTOMER_PROFILE_ERROR",
            message: "Unable to load customer profile.",
          });
        }

        // Preserve existing customer blocking behaviour.
        if (customerProfile.isBlocked) {
          return res.status(403).json({
            status: false,
            code: "CUSTOMER_BLOCKED",
            message: "Your customer account is blocked.",
          });
        }
      }

      // ----------------------------------------------
      // PROVIDER PROFILE
      // ----------------------------------------------

      if (user.user_type === "PROVIDER") {
        providerProfile = await ProviderProfile.findOne({
          userId: user._id,
        });

        // Providers must be created by admin.
        // Never create ProviderProfile during OTP login.
        if (!providerProfile) {
          console.error(
            "ProviderProfile missing for user:",
            user._id.toString(),
          );

          return res.status(500).json({
            status: false,
            code: "PROVIDER_PROFILE_NOT_FOUND",
            message:
              "Provider profile is not configured. Please contact support.",
          });
        }

        // Approval and KYC status do not block OTP login.
        // Their statuses will be returned to the frontend.
      }

      // ----------------------------------------------
      // ADMIN / SUPER_ADMIN
      // ----------------------------------------------

      // No AdminProfile model is used.
      // User document is sufficient for these roles.

      // ----------------------------------------------
      // LINK FIREBASE UID AND UPDATE LOGIN
      // ----------------------------------------------

      if (!user.firebase_uid) {
        user.firebase_uid = firebaseUid;
      }

      user.mobile_verified = true;
      user.last_login_at = new Date();

      await user.save();
    }

    // ------------------------------------------------
    // 9. NEW CUSTOMER REGISTRATION
    // ------------------------------------------------
    else {
      // Existing Firebase UID must not be registered again.
      if (firebaseUidUser) {
        return res.status(409).json({
          status: false,
          code: "FIREBASE_ACCOUNT_ALREADY_REGISTERED",
          message: "Firebase account is already registered.",
        });
      }

      // Only CUSTOMER can self-register.
      // PROVIDER, ADMIN and SUPER_ADMIN must already exist.

      const customerRole = await Role.findOne({
        role_name: "CUSTOMER",
      });

      if (!customerRole) {
        return res.status(500).json({
          status: false,
          code: "CUSTOMER_ROLE_NOT_CONFIGURED",
          message: "Customer role is not configured.",
        });
      }

      // Create User and CustomerProfile atomically.
      const mongoSession = await mongoose.startSession();

      try {
        await mongoSession.withTransaction(async () => {
          const createdUsers = await User.create(
            [
              {
                mobile: formattedPhone,
                firebase_uid: firebaseUid,
                role_id: customerRole._id,
                user_type: "CUSTOMER",
                mobile_verified: true,
                account_status: "ACTIVE",
                profile_completed: false,
                last_login_at: new Date(),
              },
            ],
            {
              session: mongoSession,
            },
          );

          user = createdUsers[0];

          const createdProfiles = await CustomerProfile.create(
            [
              {
                userId: user._id,
                isBlocked: false,
              },
            ],
            {
              session: mongoSession,
            },
          );

          customerProfile = createdProfiles[0];
        });

        isNewUser = true;
      } finally {
        await mongoSession.endSession();
      }
    }

    // ------------------------------------------------
    // 10. CREATE APPLICATION SESSION
    // ------------------------------------------------

    const sessionData = await createUserSession({
      user,
      platform,
      deviceId,
      deviceName: deviceName || (platform === "WEB" ? "Web Browser" : null),
    });

    // ------------------------------------------------
    // 11. FETCH CUSTOMER ADDRESSES
    // ------------------------------------------------

    let addresses = [];
    let defaultAddress = null;

    if (user.user_type === "CUSTOMER" && customerProfile) {
      addresses = await CustomerAddress.find({
        customer_id: customerProfile._id,
      })
        .populate("city_id")
        .sort({
          is_default: -1,
          created_at: -1,
        })
        .lean();

      defaultAddress = addresses.find((address) => address.is_default) || null;
    }

    let nextStep;

    switch (user.user_type) {
      case "CUSTOMER":
        nextStep = isNewUser ? "PROFILE_REQUIRED" : "HOME";
        break;

      case "PROVIDER":
        nextStep = "PROVIDER_DASHBOARD";
        break;

      case "ADMIN":
      case "SUPER_ADMIN":
        nextStep = "ADMIN_DASHBOARD";
        break;

      default:
        nextStep = "HOME";
    }

    const isProduction = process.env.NODE_ENV === "production";

    const cookieMaxAge = Math.max(
      0,
      new Date(sessionData.expiresAt).getTime() - Date.now(),
    );

    res.cookie(REFRESH_COOKIE_NAME, sessionData.refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      path: "/api/v1/auth",
      maxAge: cookieMaxAge,
    });

    return res.status(isNewUser ? 201 : 200).json({
      status: true,

      message: isNewUser
        ? "Customer registered and verified successfully."
        : "Login successful.",

      data: {
        isNewUser,

        next_step: nextStep,

        user: {
          id: user._id,
          name: user.name,
          mobile: user.mobile,
          email: user.email || null,
          user_type: user.user_type,
          profile_image: user.profile_image,
          profile_completed: user.profile_completed,
          mobile_verified: user.mobile_verified,
          email_verified: user.email_verified,
          language: user.language,
          account_status: user.account_status,
        },

        customerProfile: serializeCustomerProfile(customerProfile),

        providerProfile: serializeProviderProfile(providerProfile),

        // No AdminProfile model in Kaamdaar.
        adminProfile: null,

        addresses,
        defaultAddress,

        accessToken: sessionData.accessToken,

        session: {
          sessionId: sessionData.sessionId,
          expiresAt: sessionData.expiresAt,
        },
      },
    });
  } catch (error) {
    console.error("Verify OTP Controller Error:", error);

    // Handle duplicate unique-index conflicts.
    if (error.code === 11000) {
      return res.status(409).json({
        status: false,
        code: "DUPLICATE_ACCOUNT_DATA",
        message: "Account information already exists. Please try again.",
      });
    }

    return res.status(500).json({
      status: false,
      code: "OTP_LOGIN_FAILED",
      message: "Unable to complete login. Please try again later.",
    });
  }
};

// ==================================================
// 3. REFRESH ACCESS TOKEN
// POST /api/v1/auth/token/refresh
// ==================================================

export const refreshTokenController = async (req, res) => {
  try {
    // 1. Validate platform before rotating tokens
    const platform = req.body?.platform;

    const allowedPlatforms = ["WEB", "ANDROID", "IOS", "OTHER"];

    if (!allowedPlatforms.includes(platform)) {
      return sendErrorResponse(
        res,
        400,
        "Invalid platform.",
        "INVALID_PLATFORM",
      );
    }

    // 2. Extract refresh token according to the platform
    const refreshToken =
      platform === "WEB"
        ? req.cookies?.[REFRESH_COOKIE_NAME]
        : req.body?.refreshToken;

    console.log("refresh token", refreshToken);

    if (typeof refreshToken !== "string" || !refreshToken.trim()) {
      return sendErrorResponse(
        res,
        401,
        "Refresh token is missing. Please log in again.",
        "REFRESH_TOKEN_REQUIRED",
      );
    }

    // 3. Rotate refresh token and generate new access token
    const tokens = await rotateRefreshToken(refreshToken.trim(), platform);

    // 4. WEB: store new refresh token in HttpOnly cookie
    if (platform === "WEB") {
      setRefreshCookie(res, tokens.refreshToken, tokens.expiresAt);
    }

    return res.status(200).json({
      success: true,
      message: "Token refreshed successfully.",
      data: {
        accessToken: tokens.accessToken,

        ...(platform !== "WEB" ? { refreshToken: tokens.refreshToken } : {}),

        expiresIn: 900,
        refreshExpiresAt: tokens.expiresAt,
      },
    });
  } catch (error) {
    // 6. Handle authentication-related errors
    const authenticationErrors = [
      "Invalid refresh token.",
      "Invalid or expired session.",
      "User account is unavailable.",
      "Refresh token has already been used or revoked.",
    ];

    if (authenticationErrors.includes(error.message)) {
      console.warn("Refresh authentication failed.");

      return sendErrorResponse(
        res,
        401,
        "Session expired. Please log in again.",
        "REFRESH_FAILED",
      );
    }

    // 7. Unexpected server error
    console.error("Refresh token internal error:", error);

    return sendErrorResponse(
      res,
      500,
      "Unable to refresh session. Please try again.",
      "INTERNAL_SERVER_ERROR",
    );
  }
};

// ==================================================
// 4. LOGOUT
// POST /api/v1/auth/logout
// ==================================================

export const logoutController = async (req, res) => {
  try {
    const userId = getUserId(req);
    const sessionId = req.user?.sessionId;

    if (!isValidObjectId(userId) || !isValidObjectId(sessionId)) {
      return sendErrorResponse(
        res,
        401,
        "Invalid authentication session.",
        "INVALID_SESSION",
      );
    }

    const revokedSession = await UserSession.findOneAndUpdate(
      {
        _id: sessionId,
        user_id: userId,
        revoked_at: null,
      },
      {
        $set: {
          revoked_at: new Date(),
          revoke_reason: "LOGOUT",
          is_online: false,
        },
      },
      { returnDocument: "after" },
    );

    clearRefreshCookie(res);

    return res.status(200).json({
      success: true,
      message: revokedSession
        ? "Logged out successfully."
        : "Session is already logged out.",
    });
  } catch (error) {
    console.error("Logout error:", error.message);

    return sendErrorResponse(res, 500, "Logout failed.", "LOGOUT_FAILED");
  }
};

// ==================================================
// 5. LOGOUT ALL DEVICES
// POST /api/v1/auth/logout-all
// ==================================================

export const logoutAllController = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!isValidObjectId(userId)) {
      return sendErrorResponse(
        res,
        401,
        "Invalid authentication.",
        "INVALID_AUTHENTICATION",
      );
    }

    const now = new Date();

    const result = await UserSession.updateMany(
      {
        user_id: userId,
        revoked_at: null,
      },
      {
        $set: {
          revoked_at: now,
          revoke_reason: "LOGOUT_ALL",
          is_online: false,
        },
      },
    );

    clearRefreshCookie(res);

    return res.status(200).json({
      success: true,
      message: "All sessions logged out successfully.",
      data: {
        sessionsRevoked: result.modifiedCount,
      },
    });
  } catch (error) {
    console.error("Logout all error:", error.message);

    return sendErrorResponse(
      res,
      500,
      "Unable to log out all sessions.",
      "LOGOUT_ALL_FAILED",
    );
  }
};

// ==================================================
// 6. GET LOGGED-IN USER
// GET /api/v1/auth/me
// ==================================================

export const getMeController = async (req, res) => {
  try {
    const authenticatedUser = req.user?.user || req.user;
    console.log("authenticate user ", authenticatedUser);

    if (!authenticatedUser) {
      return sendErrorResponse(
        res,
        401,
        "Authentication required.",
        "UNAUTHENTICATED",
      );
    }

    const userId = authenticatedUser._id || authenticatedUser.userId;
    // console.log("userId", userId.toString())

    if (!isValidObjectId(userId.toString())) {
      return sendErrorResponse(
        res,
        401,
        "Invalid authenticated user.",
        "INVALID_USER",
      );
    }

    // Customer-specific data
    let customerProfile = null;
    let defaultAddress = null;

    if (authenticatedUser.user_type === "CUSTOMER") {
      customerProfile = await CustomerProfile.findOne({
        userId,
      }).lean();

      if (customerProfile) {
        defaultAddress = await CustomerAddress.findOne({
          customer_id: customerProfile._id,
          is_default: true,
        })
          .select(
            "label address_line1 address_line2 landmark city_id getLocationByPincodelatitude longitude",
          )
          .lean();
      }
    }

    return res.status(200).json({
      success: true,
      message: "User details fetched successfully.",
      data: {
        user: {
          id: authenticatedUser._id.toString(),
          name: authenticatedUser.name,
          mobile: authenticatedUser.mobile,
          email: authenticatedUser.email ?? null,
          user_type: authenticatedUser.user_type,
          mobile_verified: authenticatedUser.mobile_verified,
          email_verified: authenticatedUser.email_verified,
          profile_completed: authenticatedUser.profile_completed,
          profile_image: authenticatedUser.profile_image,
          language: authenticatedUser.language,
          account_status: authenticatedUser.account_status,
          createdAt: authenticatedUser.createdAt,
        },

        profile: customerProfile
          ? {
              dateOfBirth: customerProfile.dateOfBirth,
              gender: customerProfile.gender,
              isBlocked: customerProfile.isBlocked,
              preferences: customerProfile.preferences,
              created_at: customerProfile.created_at,
              updated_at: customerProfile.updated_at,
            }
          : null,

        statistics: customerProfile
          ? {
              totalBookings: customerProfile.totalBookings,
              totalSpent: customerProfile.totalSpent,
              loyaltyPoints: customerProfile.loyaltyPoints,
            }
          : null,

        defaultAddress: defaultAddress
          ? {
              id: defaultAddress._id,
              label: defaultAddress.label,
              address_line1: defaultAddress.address_line1,
              address_line2: defaultAddress.address_line2,
              landmark: defaultAddress.landmark,
              city_id: defaultAddress.city_id,
              postal_code: defaultAddress.postal_code,
              latitude: defaultAddress.latitude,
              longitude: defaultAddress.longitude,
            }
          : null,
      },
    });
  } catch (error) {
    console.error("Get me error:", error.message);

    return sendErrorResponse(
      res,
      500,
      "Unable to fetch authenticated user.",
      "GET_ME_FAILED",
    );
  }
};

export const updateProfileController = async (req, res) => {
  try {
    const userId = getUserId(req);
    if (!isValidObjectId(userId))
      return sendErrorResponse(
        res,
        401,
        "Authentication required.",
        "INVALID_AUTHENTICATION",
      );

    const { firstName, lastName, email } = req.body;
    if (!firstName || !lastName) {
      return sendErrorResponse(res, 401, "Enter firstname and lastname");
    }
    if (typeof firstName !== "string" || typeof lastName !== "string") {
      return sendErrorResponse(
        es,
        422,
        "First name and last name are required.",
        "NAME_REQUIRED",
      );
    }
    const trimedFirstName = firstName.trim();
    const trimedLastName = lastName.trim();

    if (trimedFirstName.length < 2 || trimedLastName.length < 2) {
      return sendErrorResponse(
        res,
        422,
        "First name and last name must contain at least 2 characters.",
        "INVALID_NAME",
      );
    }

    if (trimedFirstName.length > 50 || trimedLastName.length > 50) {
      return sendErrorResponse(
        res,
        422,
        "First name and last name cannot exceed 50 characters.",
        "NAME_TOO_LONG",
      );
    }

    // validate optinal email
    let normalizedEmail;
    if (email !== undefined || email !== null) {
      if (typeof email !== "string") {
        return sendErrorResponse(
          res,
          422,
          "Invalid email address.",
          "INVALID_EMAIL",
        );
      }
    }

    normalizedEmail = email.trim().toLowerCase();

    if (
      normalizedEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    ) {
      return sendErrorResponse(
        res,
        422,
        "Please provide a valid email address.",
        "INVALID_EMAIL",
      );
    }

    const user = await User.findById(userId);
    if (!user) {
      return sendErrorResponse(res, 404, "User not found.", "USER_NOT_FOUND");
    }

    // 5. Only customers can update through this endpoint
    if (user.user_type !== "CUSTOMER") {
      return sendErrorResponse(
        res,
        403,
        "This endpoint is only available for customers.",
        "NOT_CUSTOMER",
      );
    }

    //update profile fields
    user.name = `${firstName} ${lastName}`;

    if (normalizedEmail !== undefined) {
      if (normalizedEmail) {
        user.email = normalizedEmail;
      } else {
        user.email = undefined;
      }
    }

    //update profile completed
    user.profile_completed = true;

    await user.save();

    // 8. Return updated profile
    return res.status(200).json({
      status: true,
      message: "Profile updated successfully.",
      data: {
        user: {
          id: user._id,
          name: user.name,
          mobile: user.mobile,
          email: user.email || null,
          role: user.user_type,
          profile_image: user.profile_image,
          profile_completed: user.profile_completed,
        },
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      return sendErrorResponse(
        res,
        409,
        "This email address is already registered.",
        "EMAIL_ALREADY_EXISTS",
      );
    }

    console.error("update profile error:", error.message);
    return sendErrorResponse(
      res,
      500,
      "Unable to update authenticated user.",
      "PROFILE_UPDATE_FAILED",
    );
  }
};
