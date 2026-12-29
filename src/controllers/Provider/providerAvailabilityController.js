import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import { validateH3Index } from "../../services/h3.service.js";

const LOCATION_MAX_AGE_MS = 2 * 60 * 1000; // 120 seconds

export const updateProviderAvailability = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "INVALID_AUTH_SESSION",
        message: "A valid provider authentication is required.",
      });
    }

    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !Object.hasOwn(body, "is_online") ||
      typeof body.is_online !== "boolean"
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_AVAILABILITY_PAYLOAD",
        message: "Provide only is_online with a boolean value.",
      });
    }

    const { is_online } = body;

    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select(
        `_id
        approval
        kyc
        service_ids
        sub_service_ids
        service_areas
        active_booking_id
        current_location
        current_h3_index
        location_updated_at
      `,
      )
      .lean();

    if (!providerProfile) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // -----------------------------------------
    // 4 :: . GOING OFFLINE
    // -----------------------------------------

    if (is_online === false) {
      const updatedProfile = await ProviderProfile.findOneAndUpdate(
        { userId: providerId },
        {
          $set: {
            is_online: false,
            is_accepting_bookings: false,
          },
        },
        {
          returnDocument : "after",
          projection: {
            _id: 1,
            is_online: 1,
            is_accepting_bookings: 1,
            active_booking_id: 1,
          },
        },
      ).lean();

      if (!updatedProfile) {
        return res.status(404).json({
          success: false,
          code: "PROVIDER_PROFILE_NOT_FOUND",
          message: "Provider profile not found.",
        });
      }

      return res.status(200).json({
        success: true,
        code: "AVAILABILITY_UPDATED",
        message: "You are now offline.",
        data: {
          is_online: updatedProfile.is_online,
          is_accepting_bookings: updatedProfile.is_accepting_bookings,
          has_active_booking: Boolean(updatedProfile.active_booking_id),
        },
      });
    }

    // -----------------------------------------
    // 5. APPROVAL VALIDATION
    // -----------------------------------------

    if (providerProfile.approval?.status !== "APPROVED") {
      return res.status(403).json({
        success: false,
        code: "PROVIDER_NOT_APPROVED",
        message: "Your provider profile has not been approved by admin.",
      });
    }

    // -----------------------------------------
    // 6. KYC VALIDATION
    // -----------------------------------------

    if (providerProfile.kyc?.status !== "APPROVED") {
      return res.status(403).json({
        success: false,
        code: "PROVIDER_KYC_NOT_APPROVED",
        message: "Your KYC verification must be approved before going online.",
      });
    }

    // -----------------------------------------
    // 7. SERVICE VALIDATION
    // -----------------------------------------

    if (
      !Array.isArray(providerProfile.service_ids) ||
      providerProfile.service_ids.length === 0
    ) {
      return res.status(400).json({
        success: false,
        code: "PROVIDER_SERVICES_NOT_CONFIGURED",
        message: "At least one service must be assigned before going online.",
      });
    }

    if (
      !Array.isArray(providerProfile.sub_service_ids) ||
      providerProfile.sub_service_ids.length === 0
    ) {
      return res.status(400).json({
        success: false,
        code: "PROVIDER_SUB_SERVICES_NOT_CONFIGURED",
        message:
          "At least one sub-service must be assigned before going online.",
      });
    }

    // -----------------------------------------
    // 8. SERVICE AREA VALIDATION
    // -----------------------------------------

    const hasValidServiceArea =
      Array.isArray(providerProfile.service_areas) &&
      providerProfile.service_areas.some(
        (area) =>
          area?.city_id &&
          mongoose.isValidObjectId(area.city_id) &&
          Array.isArray(area.pincode_ids) &&
          area.pincode_ids.some((pincodeId) =>
            mongoose.isValidObjectId(pincodeId),
          ),
      );

    if (!hasValidServiceArea) {
      return res.status(400).json({
        success: false,
        code: "PROVIDER_SERVICE_AREA_NOT_CONFIGURED",
        message: "Configure at least one valid city and pincode service area.",
      });
    }

    // -----------------------------------------
    // 9. CURRENT LOCATION VALIDATION
    // -----------------------------------------

    const coordinates = providerProfile.current_location?.coordinates;

    const hasValidLocation =
      providerProfile.current_location?.type === "Point" &&
      Array.isArray(coordinates) &&
      coordinates.length === 2 &&
      Number.isFinite(coordinates[0]) &&
      Number.isFinite(coordinates[1]) &&
      coordinates[0] >= -180 &&
      coordinates[0] <= 180 &&
      coordinates[1] >= -90 &&
      coordinates[1] <= 90;

    if (!hasValidLocation) {
      return res.status(400).json({
        success: false,
        code: "PROVIDER_LOCATION_REQUIRED",
        message: "Please update your current location before going online.",
      });
    }

    // -----------------------------------------
    // 10. H3 INDEX VALIDATION
    // -----------------------------------------

    if (!validateH3Index(providerProfile.current_h3_index)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PROVIDER_H3_INDEX",
        message: "Your location index is invalid. Please update your location.",
      });
    }

    // -----------------------------------------
    // 11. LOCATION FRESHNESS VALIDATION
    // -----------------------------------------

    const now = new Date();

    const locationUpdatedAt = providerProfile.location_updated_at
      ? new Date(providerProfile.location_updated_at).getTime()
      : NaN;

    const locationAge = now.getTime() - locationUpdatedAt;

    if (
      !Number.isFinite(locationUpdatedAt) ||
      locationAge < 0 ||
      locationAge > LOCATION_MAX_AGE_MS
    ) {
      return res.status(409).json({
        success: false,
        code: "PROVIDER_LOCATION_STALE",
        message: "Your location is outdated. Please refresh your location.",
      });
    }

    // -----------------------------------------
    // 12. ATOMIC AVAILABILITY UPDATE
    // -----------------------------------------

    const locationCutoff = new Date(now.getTime() - LOCATION_MAX_AGE_MS);

    const filter = {
      userId: providerId,

      "approval.status": "APPROVED",
      "kyc.status": "APPROVED",

      service_ids: { $type: "array", $ne: [] },
      sub_service_ids: { $type: "array", $ne: [] },

      service_areas: {
        $elemMatch: {
          city_id: { $type: "objectId" },
          pincode_ids: {
            $elemMatch: { $type: "objectId" },
          },
        },
      },

      "current_location.type": "Point",
      "current_location.coordinates.0": {
        $gte: -180,
        $lte: 180,
      },
      "current_location.coordinates.1": {
        $gte: -90,
        $lte: 90,
      },

      current_h3_index: providerProfile.current_h3_index,

      location_updated_at: {
        $gt: locationCutoff,
        $lte: now,
      },
    };

    // Check whether the provider has an active booking.
    const hasActiveBooking = Boolean(providerProfile.active_booking_id);

    const updatedProfile = await ProviderProfile.findOneAndUpdate(
      filter,
      {
        $set: {
          is_online: true,
          is_accepting_bookings: !hasActiveBooking,
        },
      },
      {
        returnDocument : "after",
        runValidators: true,
        projection: {
          _id: 1,
          is_online: 1,
          is_accepting_bookings: 1,
          active_booking_id: 1,
          location_updated_at: 1,
        },
      },
    ).lean();

    if (!updatedProfile) {
      return res.status(409).json({
        success: false,
        code: "AVAILABILITY_REQUIREMENTS_CHANGED",
        message:
          "Your provider availability requirements changed. Please refresh your location and try again.",
      });
    }

    return res.status(200).json({
      success: true,
      code: "AVAILABILITY_UPDATED",
      message: hasActiveBooking
        ? "You are online, but cannot accept new bookings while your current booking is active."
        : "You are now online and available for bookings.",

      data: {
        is_online: updatedProfile.is_online,
        is_accepting_bookings: updatedProfile.is_accepting_bookings,
        has_active_booking: hasActiveBooking,
        location_updated_at: updatedProfile.location_updated_at,
      },
    });
  } catch (error) {
    console.error("Update Provider Availability Error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_AVAILABILITY_UPDATE_FAILED",
      message: "Unable to update provider availability.",
    });
  }
};
