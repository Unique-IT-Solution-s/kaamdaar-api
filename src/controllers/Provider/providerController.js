import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import UserSession from "../../models/UserSession.js";
import User from "../../models/User.js";
import Role from "../../models/Role.js";

export const getMyProviderProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication required.",
      });
    }

    const provider = await ProviderProfile.findOne({ userId })
      .populate("service_ids")
      .populate("sub_service_ids")
      .populate("service_areas.city_id")
      .populate("service_areas.pincode_ids")
      .lean();

    if (!provider) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    if (provider.kyc?.documents?.length) {
      provider.kyc.documents = provider.kyc.documents.map((document) => {
        const { storage_key, reviewed_by, ...safeDocument } = document;

        return safeDocument;
      });
    }

    return res.status(200).json({
      success: true,
      code: "PROVIDER_PROFILE_FETCHED",
      message: "Provider profile fetched successfully.",
      data: provider,
    });
  } catch (error) {
    console.error("Get My Provider Profile Error:", error);

    return res.status(500).json({
      success: false,
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to fetch provider profile.",
    });
  }
};

export const logoutProvider = async (req, res) => {
  try {
    const userId = req.user?.id;
    const sessionId = req.user?.sessionId;

    if (
      !userId ||
      !mongoose.isValidObjectId(userId) ||
      !sessionId ||
      !mongoose.isValidObjectId(sessionId)
    ) {
      return res.status(401).json({
        success: false,
        code: "INVALID_AUTH_SESSION",
        message: "Invalid provider authentication session.",
      });
    }

    const now = new Date();

    const revokedSession = await UserSession.findOneAndUpdate(
      {
        _id: sessionId,
        user_id: userId,
        revoked_at: null,
        expires_at: { $gt: now },
      },
      {
        $set: {
          revoked_at: now,
          revoke_reason: "LOGOUT",
          is_online: false,
          last_active: now,
        },
      },
      {
        returnDocument: "after",
      },
    ).select("_id");

    if (!revokedSession) {
      return res.status(401).json({
        success: false,
        code: "SESSION_NOT_ACTIVE",
        message: "Session is already expired or revoked.",
      });
    }

    const otherActiveSession = await UserSession.exists({
      user_id: userId,
      _id: { $ne: sessionId },
      revoked_at: null,
      expires_at: { $gt: now },
    });

    if (!otherActiveSession) {
      await ProviderProfile.updateOne(
        { userId },
        {
          $set: {
            is_online: false,
            is_accepting_bookings: false,
          },
        },
      );
    }

    return res.status(200).json({
      success: true,
      code: "PROVIDER_LOGOUT_SUCCESS",
      message: "Provider logged out successfully.",
      data: {
        session_revoked: true,
        other_active_session: Boolean(otherActiveSession),
        provider_availability_updated: !Boolean(otherActiveSession),
      },
    });
  } catch (error) {
    console.error("Provider Logout Error:", error);

    return res.status(500).json({
      success: false,
      code: "INTERNAL_SERVER_ERROR",
      message: "Something went wrong during provider logout.",
    });
  }
};

export const createprovider = async (req, res) => {
  let session;
  try {
    const { name, mobile, email, display_name, description, experience_years } =
      req.body;
    const allowedFields = [
      "name",
      "email",
      "mobile",
      "display_name",
      "description",
      "experience_years",
    ];

    const inValidFields = Object.keys(req.body).filter(
      (field) => !allowedFields.includes(field),
    );
    if (inValidFields.length > 0) {
      return res.status(400).json({
        succes: false,
        message: "Request contains unsupported fields",
        data: inValidFields,
      });
    }

    if (
      typeof name !== "string" ||
      name.trim().length < 2 ||
      name.trim().length > 100
    ) {
      return res.status(400).json({
        succes: false,
        code: "INVALID_PROVIDER_FIELDS",
        message: "Name must contain between 2 and 100 characters.",
      });
    }

    if (
      typeof mobile !== "string" ||
      !/^$\+[1-9]\d{7-14}/.test(mobile.trim())
    ) {
      return res.status(400).json({
        succes: false,
        code: "INVALID_MOBILE_NUMBER",
        message: "Please provider mobile number with country code",
      });
    }

    const normalizedMobile = mobile.trim();

    const normalizedEmail =
      typeof email === "string" && email.trim()
        ? email.trim().toLowerCase()
        : undefined;
    if (
      normalizedEmail !== undefined &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_EMAIL",
        message: "Please provider a Valid Email Address",
      });
    }

    const providerDisplayName =
      typeof display_name === "string" && display_name.trim()
        ? display_name.trim()
        : name.trim();
    if (providerDisplayName.length < 2 || providerDisplayName.length > 150) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DISPLAY_NAME",
        message: "Display name must contain between 2 and 150 characters.",
      });
    }

    if (
      description !== undefined &&
      description !== null &&
      (typeof description !== "string" || description.trim().length > 1000)
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DESCRIPTION",
        message: "Description cannot exceed 1000 characters.",
      });
    }

    const experience = experience_years === undefined ? 0 : experience_years;

    if (
      typeof experience !== "number" ||
      !Number.isFinite(experience) ||
      experience < 0 ||
      experience > 60
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_EXPERIENCE",
        message: "Experience must be a number between 0 and 60.",
      });
    }

    // 2. START TRANSACTION
    session = await mongoose.startSession();

    let createdUser;
    let createdprovider;

    await session.withTransaction(async () => {
      // =====================================
      // 3. CHECK DUPLICATE MOBILE / EMAIL
      // =====================================

      const duplicateConditions = [{ mobile: normalizedMobile }];

      if (normalizedEmail) {
        duplicateConditions.push({ email: normalizedEmail });
      }

      const existingUser = await User.findOne({
        $or: duplicateConditions,
      }).session(session);

      if (existingUser) {
        const duplicateField =
          existingUser.mobile === normalizedMobile ? "mobile" : "email";

        const error = new Error(
          `A user with this ${duplicateField} already exists.`,
        );

        error.statusCode = 409;
        error.code =
          duplicateField === "mobile"
            ? "MOBILE_ALREADY_REGISTERED"
            : "EMAIL_ALREADY_REGISTERED";

        throw error;
      }

      // =====================================
      // 4. FIND PROVIDER ROLE
      // =====================================

      const providerRole = await Role.findOne({
        role_name: "PROVIDER",
      }).session(session);

      if (!providerRole) {
        const error = new Error(
          "Provider role is not configured in the database.",
        );

        error.statusCode = 500;
        error.code = "PROVIDER_ROLE_NOT_FOUND";

        throw error;
      }

      // =====================================
      // 5. CREATE USER DOCUMENT
      // =====================================

      const users = await User.create(
        [
          {
            name: name.trim(),
            mobile: normalizedMobile,
            ...(normalizedEmail && {
              email: normalizedEmail,
            }),

            role_id: providerRole._id,
            user_type: "PROVIDER",

            mobile_verified: false,
            email_verified: false,

            account_status: "ACTIVE",
            profile_completed: false,
          },
        ],
        { session },
      );
      createdUser = users[0];

      // :::. CREATE PROVIDER PROFILE
      const providers = await ProviderProfile.create(
        [
          {
            userId: createdUser._id,

            provider_type: "INDIVIDUAL",

            display_name: providerDisplayName,

            description: description?.trim() || null,

            experience_years: experience,

            approval: {
              status: "PENDING",
            },

            kyc: {
              status: "NOT_SUBMITTED",
              documents: [],
            },

            service_ids: [],
            sub_service_ids: [],
            service_areas: [],

            is_online: false,
            is_accepting_bookings: false,

            active_booking_id: null,
          },
        ],
        { session },
      );

      createdProvider = providers[0];
    });
    return res.status(201).json({
      success: true,
      code: "PROVIDER_CREATED",
      message: "Provider created successfully.",

      data: {
        user: {
          _id: createdUser._id,
          name: createdUser.name,
          mobile: createdUser.mobile,
          email: createdUser.email,
          user_type: createdUser.user_type,
          account_status: createdUser.account_status,
          mobile_verified: createdUser.mobile_verified,
        },

        provider: {
          _id: createdProvider._id,
          userId: createdProvider.userId,

          provider_type: createdProvider.provider_type,
          display_name: createdProvider.display_name,

          approval: createdProvider.approval,
          kyc: createdProvider.kyc,

          service_ids: createdProvider.service_ids,
          sub_service_ids: createdProvider.sub_service_ids,
          service_areas: createdProvider.service_areas,

          is_online: createdProvider.is_online,
          is_accepting_bookings: createdProvider.is_accepting_bookings,
        },
      },
    });
  } catch (error) {
    console.error("create provider error", error.message);

    if (error.code === 11000) {
      const duplicateField = Object.keys(error.keyPattern || {})[0];

      return res.status(409).json({
        success: false,
        code: "DUPLICATE_PROVIDER_DATA",
        message: `A user with this ${duplicateField || "Information"} already exists`,
      });
    }
    return res.status(error.statusCode || 500).json({
      success: false,
      code: error.code || "PROVIDER_CREATION_FAILED",
      message: error.statusCode
        ? error.message
        : "Unable to create provider. Please try again.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};
