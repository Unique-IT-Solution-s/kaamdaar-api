import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";

export const updateProviderAvailability = async (req, res) => {
  try {
    // STEP 1: Validate authenticated provider ID
    const providerId = req.user?.id;

    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Invalid or missing provider authentication.",
      });
    }

    // STEP 2: Validate request payload
    const body = req.body || {};

    if (Object.keys(body).length !== 1 || typeof body.is_online !== "boolean") {
      return res.status(400).json({
        success: false,
        code: "INVALID_AVAILABILITY_PAYLOAD",
        message: "Only is_online boolean field is allowed.",
      });
    }

    const { is_online } = body;

    // STEP 3: Verify provider account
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

    // STEP 4: Fetch provider profile
    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select(
        "_id approval kyc service_ids sub_service_ids service_areas active_booking_id",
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

      if (
        !Array.isArray(providerProfile.service_ids) ||
        providerProfile.service_ids.length === 0
      ) {
        return res.status(400).json({
          success: false,
          code: "SERVICE_NOT_CONFIGURED",
          message: "Please configure your services first.",
        });
      }

      if (
        !Array.isArray(providerProfile.sub_service_ids) ||
        providerProfile.sub_service_ids.length === 0
      ) {
        return res.status(400).json({
          success: false,
          code: "SUB_SERVICE_NOT_CONFIGURED",
          message: "Please configure your sub-services first.",
        });
      }

      // STEP 6: Validate provider service coverage
      const hasValidServiceArea =
        Array.isArray(providerProfile.service_areas) &&
        providerProfile.service_areas.some((area) => {
          return (
            area?.city_id &&
            mongoose.isValidObjectId(area.city_id) &&
            Array.isArray(area.pincode_ids) &&
            area.pincode_ids.some((pincodeId) =>
              mongoose.isValidObjectId(pincodeId),
            )
          );
        });

      if (!hasValidServiceArea) {
        return res.status(400).json({
          success: false,
          code: "SERVICE_AREAS_NOT_CONFIGURED",
          message:
            "Please configure at least one valid city and pincode in your service areas.",
        });
      }
    }

    // STEP 7: Prepare atomic update filter
    const filter = {
      userId: providerId,
    };

    if (is_online === true) {
      Object.assign(filter, {
        "approval.status": "APPROVED",
        "kyc.status": "APPROVED",

        service_ids: {
          $type: "array",
          $ne: [],
        },

        sub_service_ids: {
          $type: "array",
          $ne: [],
        },

        service_areas: {
          $elemMatch: {
            city_id: {
              $type: "objectId",
            },
            pincode_ids: {
              $elemMatch: {
                $type: "objectId",
              },
            },
          },
        },
      });
    }

    // STEP 8: Update availability atomically
    const updatedProfile = await ProviderProfile.findOneAndUpdate(
      filter,
      [
        {
          $set: {
            is_online: is_online,

            is_accepting_bookings: {
              $cond: [
                { $eq: [is_online, true] },
                {
                  $eq: [{ $ifNull: ["$active_booking_id", null] }, null],
                },
                false,
              ],
            },
          },
        },
      ],
      {
        new: true,
        projection: {
          userId: 1,
          is_online: 1,
          is_accepting_bookings: 1,
          active_booking_id: 1,
        },
      },
    ).lean();

    if (!updatedProfile) {
      return res.status(409).json({
        success: false,
        code: "AVAILABILITY_UPDATE_FAILED",
        message:
          "Provider eligibility changed. Please refresh your profile and try again.",
      });
    }

    // STEP 9: Prepare response message
    let message;

    if (!updatedProfile.is_online) {
      message = "You are now offline.";
    } else if (updatedProfile.active_booking_id) {
      message =
        "You are online, but cannot accept new bookings until your active booking is completed.";
    } else {
      message = "You are now online and available for bookings.";
    }

    // STEP 10: Send response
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
