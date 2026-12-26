import mongoose from "mongoose";
import User from "../../models/User.js";
import UserSession from "../../models/UserSession.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import Booking from "../../models/Booking.js";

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

    const provider = await ProviderProfile.findOne({
      userId,
    })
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

    // ----------------------------------------------
    // STEP 3: Remove private KYC information
    // ----------------------------------------------

    if (Array.isArray(provider.kyc?.documents)) {
      provider.kyc.documents = provider.kyc.documents.map((document) => {
        const { storage_key, reviewed_by, ...safeDocument } = document;

        return safeDocument;
      });
    }

    // ----------------------------------------------
    // STEP 4: Return provider profile
    // ----------------------------------------------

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
  const mongoSession = await mongoose.startSession();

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
    let result = null;

    // ----------------------------------------------
    // STEP 2: Execute logout in a transaction
    // ----------------------------------------------

    await mongoSession.withTransaction(async () => {
      result = null;

      // 2.1 Verify provider profile exists
      const providerProfile = await ProviderProfile.findOne({
        userId,
      })
        .select("_id userId active_booking_id is_online")
        .session(mongoSession)
        .lean();

      if (!providerProfile) {
        result = {
          type: "PROFILE_NOT_FOUND",
        };
        return;
      }

      // 2.2 Check ongoing bookings before logout
      const activeBooking = await Booking.findOne({
        provider_id: userId,
        booking_status: {
          $in: ["CONFIRMED", "IN_PROGRESS"],
        },
      })
        .select("_id booking_number booking_status")
        .session(mongoSession)
        .lean();

      if (activeBooking) {
        result = {
          type: "ACTIVE_BOOKING_EXISTS",
          booking: activeBooking,
        };
        return;
      }

      // 2.3 Revoke only the current authenticated session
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
          session: mongoSession,
        },
      ).select("_id");

      if (!revokedSession) {
        result = {
          type: "SESSION_NOT_ACTIVE",
        };
        return;
      }

      
      // 2.4 Check whether another active session exists
      const otherActiveSession = await UserSession.exists({
        user_id: userId,
        _id: { $ne: sessionId },
        revoked_at: null,
        expires_at: { $gt: now },
      }).session(mongoSession);

      let providerAvailabilityUpdated = false;

      // 2.5 Set provider offline only when no other
      // active session exists.
      if (!otherActiveSession) {
        const availabilityUpdate = await ProviderProfile.updateOne(
          {
            _id: providerProfile._id,
            userId,
          },
          {
            $set: {
              is_online: false,
              is_accepting_bookings: false,
            },
          },
          {
            session: mongoSession,
          },
        );

        if (availabilityUpdate.matchedCount !== 1) {
          throw new Error(
            "Unable to update provider availability during logout.",
          );
        }

        providerAvailabilityUpdated = true;
      }

      result = {
        type: "SUCCESS",
        otherActiveSession: Boolean(otherActiveSession),
        providerAvailabilityUpdated,
      };
    });

    // ----------------------------------------------
    // STEP 3: Handle transaction result
    // ----------------------------------------------

    if (result?.type === "PROFILE_NOT_FOUND") {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    if (result?.type === "ACTIVE_BOOKING_EXISTS") {
      return res.status(409).json({
        success: false,
        code: "ACTIVE_BOOKING_EXISTS",
        message:
          "You cannot log out while you have an ongoing booking. Please complete your booking first.",
        data: {
          logout_allowed: false,
          active_booking_id: result.booking._id,
          booking_number: result.booking.booking_number,
          booking_status: result.booking.booking_status,
        },
      });
    }

    if (result?.type === "SESSION_NOT_ACTIVE") {
      return res.status(401).json({
        success: false,
        code: "SESSION_NOT_ACTIVE",
        message: "Session is already expired or revoked.",
      });
    }

    if (result?.type !== "SUCCESS") {
      throw new Error("Unexpected logout transaction result.");
    }

    return res.status(200).json({
      success: true,
      code: "PROVIDER_LOGOUT_SUCCESS",
      message: "Provider logged out successfully.",
      data: {
        session_revoked: true,
        other_active_session: result.otherActiveSession,
        provider_availability_updated: result.providerAvailabilityUpdated,
        logout_allowed: true,
      },
    });
  } catch (error) {
    console.error("Provider Logout Error:", error);

    return res.status(500).json({
      success: false,
      code: "INTERNAL_SERVER_ERROR",
      message: "Something went wrong during provider logout.",
    });
  } finally {
    await mongoSession.endSession();
  }
};
