import mongoose from "mongoose";
import User from "../../models/User.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import { generateH3Index } from "../../services/h3.service.js";

export const updateProviderLocation = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "A valid provider authentication is required.",
      });
    }

    const body = req.body;
    // console.log("req.body", req.body);

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, "latitude") ||
      !Object.hasOwn(body, "longitude")
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_LOCATION_PAYLOAD",
        message: "Provide only latitude and longitude.",
      });
    }

    const { latitude, longitude } = body;

    if (
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_COORDINATES",
        message: "Latitude and longitude must be valid numbers.",
      });
    }

    if (latitude < -90 || latitude > 90) {
      return res.status(400).json({
        success: false,
        code: "INVALID_LATITUDE",
        message: "Latitude must be between -90 and 90.",
      });
    }

    if (longitude < -180 || longitude > 180) {
      return res.status(400).json({
        success: false,
        code: "INVALID_LONGITUDE",
        message: "Longitude must be between -180 and 180.",
      });
    }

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
        code: "PROVIDER_ACCOUNT_UNAVAILABLE",
        message: "Provider account is unavailable or inactive.",
      });
    }

    // STEP ::: Generate H3 index from live GPS coordinates
    const currentH3Index = generateH3Index(latitude, longitude);

    // STEP 8: Update live location and H3 index together
    const updatedProfile = await ProviderProfile.findOneAndUpdate(
      {
        userId: providerId,
        is_online: true,
      },
      {
        $set: {
          current_location: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          current_h3_index: currentH3Index,
          location_updated_at: new Date(),
        },
      },
      {
        returnDocument: "after",
        runValidators: true,
        projection: {
          _id: 1,
          current_location: 1,
          current_h3_index: 1,
          location_updated_at: 1,
          is_online: 1,
        },
      },
    ).lean();

    // STEP 9: Handle missing profile or offline provider
    if (!updatedProfile) {
      const profileExists = await ProviderProfile.exists({
        userId: providerId,
      });

      if (!profileExists) {
        return res.status(404).json({
          success: false,
          code: "PROVIDER_PROFILE_NOT_FOUND",
          message: "Provider profile not found.",
        });
      }

      return res.status(403).json({
        success: false,
        code: "PROVIDER_OFFLINE",
        message: "You must be online to update your live location.",
      });
    }

    return res.status(200).json({
      success: true,
      code: "PROVIDER_LOCATION_UPDATED",
      message: "Provider location updated successfully.",
      data: {
        latitude: updatedProfile.current_location.coordinates[1],
        longitude: updatedProfile.current_location.coordinates[0],
        current_h3_index: updatedProfile.current_h3_index,
        location_updated_at: updatedProfile.location_updated_at,
      },
    });
  } catch (error) {
    console.error("Update provider location error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_LOCATION_UPDATE_FAILED",
      message: "Unable to update provider location.",
    });
  }
};
