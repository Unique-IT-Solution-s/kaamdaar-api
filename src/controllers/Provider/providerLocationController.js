import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import { generateH3Index, validateH3Index } from "../../services/h3.service.js";

export const updateProviderLocation = async (req, res) => {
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

    const providerProfileExists = await ProviderProfile.exists({
      userId: providerId,
    });

    if (!providerProfileExists) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    const currentH3Index = generateH3Index(latitude, longitude);

    if (!validateH3Index(currentH3Index)) {
      throw new Error("Generated H3 index is invalid.");
    }

    if (typeof currentH3Index !== "string" || !currentH3Index.trim()) {
      throw new Error("H3 index generation failed.");
    }

    // STEP 8: Save live location and H3 index atomically
    const now = new Date();

    const updatedProfile = await ProviderProfile.findOneAndUpdate(
      {
        userId: providerId,
      },
      {
        $set: {
          current_location: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          current_h3_index: currentH3Index,
          location_updated_at: now,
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
          is_accepting_bookings: 1,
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
      code: "PROVIDER_LOCATION_UPDATED",
      message: "Provider location updated successfully.",
      data: {
        latitude: updatedProfile.current_location.coordinates[1],
        longitude: updatedProfile.current_location.coordinates[0],
        current_h3_index: updatedProfile.current_h3_index,
        location_updated_at: updatedProfile.location_updated_at,
        is_online: updatedProfile.is_online,
        is_accepting_bookings: updatedProfile.is_accepting_bookings,
      },
    });
  } catch (error) {
    console.error("Update Provider Location Error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_LOCATION_UPDATE_FAILED",
      message: "Unable to update provider location.",
    });
  }
};
