import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import UserSession from "../../models/UserSession.js";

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
        returnDocument : "after"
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
