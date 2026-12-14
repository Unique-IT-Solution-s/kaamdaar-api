import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";
import { validateH3Index } from "../../services/h3.service.js";

export const updateProviderAvailability = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Invalid or missing provider authentication.",
      });
    }

    const body = req.body || {};
    if (Object.keys(body).length !== 1 || typeof body.is_online !== "boolean") {
      return res.status(400).json({
        success: false,
        code: "INVALID_AVAILABILITY_PAYLOAD",
        message: "Only is_online boolean field is allowed.",
      });
    }

    const { is_online } = body;

    const user = await User.findOne({
      _id: providerId,
      user_type: "PROVIDER",
      account_status: "ACTIVE",
    })
      .select("_id")
      .lean();

    if (!user) {
      return res.status(403).json({
        success: false,
        code: "PROVIDER_ACCOUNT_NOT_ACTIVE",
        message: "Your provider account is not active.",
      });
    }

    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select(
        "_id userId approval kyc service_ids sub_service_ids service_location service_h3_index active_booking_id is_online is_accepting_bookings",
      )
      .lean();

    if (!providerProfile) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // STEP 5: Validate eligibility before going online
    if (is_online === true) {
      if (providerProfile.approval?.status !== "APPROVED") {
        return res.status(403).json({
          success: false,
          code: "PROVIDER_NOT_APPROVED",
          message: "Your provider profile is not approved.",
        });
      }

      if (providerProfile.kyc?.status !== "APPROVED") {
        return res.status(403).json({
          success: false,
          code: "PROVIDER_KYC_NOT_APPROVED",
          message: "Complete KYC approval before going online.",
        });
      }

      if (!providerProfile.service_ids?.length) {
        return res.status(400).json({
          success: false,
          code: "SERVICE_NOT_CONFIGURED",
          message: "Please configure your services first.",
        });
      }

      if (!providerProfile.sub_service_ids?.length) {
        return res.status(400).json({
          success: false,
          code: "SUB_SERVICE_NOT_CONFIGURED",
          message: "Please configure your sub-services first.",
        });
      }

      // STEP 6: Validate registered service location
      const location = providerProfile.service_location;
      const coordinates = location?.coordinates;

      const validServiceLocation =
        location?.type === "Point" &&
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
          code: "SERVICE_LOCATION_REQUIRED",
          message: "Please add a valid service location before going online.",
        });
      }

      // STEP 7: Validate registered location H3 index
      if (!validateH3Index(providerProfile.service_h3_index)) {
        return res.status(400).json({
          success: false,
          code: "SERVICE_LOCATION_H3_INDEX_MISSING",
          message:
            "Your registered service location is not configured correctly for provider matching.",
        });
      }
    }

    // STEP 8: Prepare atomic update filter
    const filter = {
      userId: providerId,
    };

    if (is_online === true) {
      Object.assign(filter, {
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
        service_h3_index: providerProfile.service_h3_index,
      });
    }

    // STEP 9: Update provider availability atomically
    const updatedProfile = await ProviderProfile.findOneAndUpdate(
      filter,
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
        updatePipeline: true,
        projection: {
          userId: 1,
          is_online: 1,
          is_accepting_bookings: 1,
          active_booking_id: 1,
        },
      },
    );

    if (!updatedProfile) {
      return res.status(409).json({
        success: false,
        code: "AVAILABILITY_UPDATE_FAILED",
        message:
          "Provider eligibility changed. Please refresh your profile and try again.",
      });
    }

    // STEP 10: Prepare response message
    let message;

    if (!is_online) {
      message = "You are now offline.";
    } else if (updatedProfile.active_booking_id) {
      message =
        "You are online, but cannot accept new bookings until your active booking is completed.";
    } else {
      message = "You are now online and available for bookings.";
    }

    return res.status(200).json({
      success: true,
      code: "AVAILABILITY_UPDATED",
      message,
      data: {
        is_online: updatedProfile.is_online,
        is_accepting_bookings: updatedProfile.is_accepting_bookings,
        has_active_booking: Boolean(updatedProfile.active_booking_id),
      },
    });
  } catch (error) {
    console.error("Update Provider Availability Error:", error);

    return res.status(500).json({
      success: false,
      code: "AVAILABILITY_UPDATE_FAILED",
      message: "Something went wrong while updating provider availability.",
    });
  }
};
