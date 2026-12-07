import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";

export const updateProviderAvailability = async (req, res) => {
  try {
    const providerId = req.user?.id;
    console.log("provider Id", providerId);
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid provider authentication is required",
      });
    }

    const { is_online } = req.body;
    if (
      typeof is_online !== "boolean" ||
      Object.keys(req.body || {}).length !== 1
    ) {
      return res.status(400).json({
        success: false,
        message: "provide only is_online as a blloean value",
      });
    }

    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select(
        "_id userId approval kyc service_ids sub_service_ids service_location active_booking_id is_online is_accepting_bookings",
      )
      .lean();

    if (!providerProfile) {
      return res.status(404).json({
        success: false,
        message: "Provider profile not found",
      });
    }

    if (is_online === true) {
      if (req.user.user?.account_status !== "ACTIVE") {
        return res.status(403).json({
          success: false,
          message: "Your account is not active",
        });
      }

      if (providerProfile.approval?.status !== "APPROVED") {
        return res.status(403).json({
          success: false,
          message: "Your provider profile is not approved yet",
        });
      }

      if (providerProfile.kyc?.status !== "APPROVED") {
        return res.status(403).json({
          success: false,
          message: "Your KYC verification is not approved yet",
        });
      }
      if (
        !providerProfile.sub_service_ids ||
        providerProfile.sub_service_ids.length === 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Please add at least 1 sub_services before going online",
        });
      }

      const coordinates = providerProfile.service_location?.coordinates;

      const validServiceLocation =
        providerProfile.service_location?.type !== "Point" &&
        Array.isArray(coordinates) &&
        coordinates.length === 2 &&
        Number.isFinite(coordinates[0]) &&
        Number.isFinite(coordinates[1]) &&
        coordinates[0] >= -180 &&
        coordinates[0] <= 180 &&
        coordinates[1] >= -90 &&
        coordinates[1] <= 90;

      if (!validServiceLocation) {
        return res.status(400).json({
          success: false,
          message:
            "Please add a valid registered service location before going online.",
        });
      }

      // ::. Update availability atomically.
      // Never clear active_booking_id here.
      const updateProfile = await providerProfile.findOneAndUpdate(
        {
          _id: providerProfile._id,
          userId: providerId,

          ...(is_online
            ? {
                "approval.status": "APPROVED",
                "kyc.status": "APPROVED",
                service_ids: { $exists: true, $ne: [] },
                sub_service_ids: { $exists: true, $ne: [] },
                "service_location.type": "Point",
                "service_location.coordinates.0": {
                  $gte: -180,
                  $lte: 180,
                },
                "service_location.coordinates.1": {
                  $gte: -90,
                  $lte: 90,
                },
              }
            : {}),
        },
        [
          {
            $set: {
              is_online: is_online,
              is_accepting_bookings: is_online
                ? {
                    $eq: [{ $ifNull: ["$active_booking_id", null] }, null],
                  }
                : false,
            },
          },
        ],
        {
          new: true,
          projection: "_id is_online is_accepting_bookings active_booking_id",
        },
      );

      if (!updateProfile) {
        return res.status(409).json({
          success: false,
          code: "AVAILABILITY_UPDATE_CONFLICT",
          message:
            "Your provider eligibility changed. Please refresh your profile and try again.",
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: is_online
        ? updatedProfile.is_accepting_bookings
          ? "You are online and ready to receive booking offers."
          : "You are online, but cannot receive new bookings until your active booking is completed."
        : "You are offline. You will not receive new booking offers.",
      data: {
        is_online: updatedProfile.is_online,
        is_accepting_bookings: updatedProfile.is_accepting_bookings,
        has_active_booking: Boolean(updatedProfile.active_booking_id),
      },
    });
  } catch (error) {
    console.error("Update provider availability error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_AVAILABILITY_UPDATE_FAILED",
      message: "Unable to update provider availability.",
    });
  }
};
