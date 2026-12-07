import mongoose from "mongoose";

import ProviderProfile from "../models/ProviderProfile.js";
import User from "../models/User.js";

// A GPS location is considered fresh for 2 minutes.
const LOCATION_FRESHNESS_MS = 2 * 60 * 1000;

// Calculate straight-line distance between two coordinates.
const calculateDistanceKm = (lat1, lon1, lat2, lon2) => {
  const toRadians = (degree) => (degree * Math.PI) / 180;

  const earthRadiusKm = 6371;

  const latitudeDifference = toRadians(lat2 - lat1);
  const longitudeDifference = toRadians(lon2 - lon1);

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(longitudeDifference / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return earthRadiusKm * c;
};

// Find eligible providers for a booking.
export const findEligibleProviders = async ({
  customerLatitude,
  customerLongitude,
  serviceId,
  subServiceId,
  radiusKm = 3,
}) => {
  // STEP 1: Validate inputs.
  const latitude = Number(customerLatitude);
  const longitude = Number(customerLongitude);
  const radius = Number(radiusKm);

  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new Error("INVALID_CUSTOMER_COORDINATES");
  }

  if (
    !mongoose.isValidObjectId(serviceId) ||
    !mongoose.isValidObjectId(subServiceId)
  ) {
    throw new Error("INVALID_SERVICE_SELECTION");
  }

  if (!Number.isFinite(radius) || radius <= 0 || radius > 15) {
    throw new Error("INVALID_SEARCH_RADIUS");
  }

  // STEP 2: Find active provider user accounts.
  const activeProviderUsers = await User.find({
    user_type: "PROVIDER",
    account_status: "ACTIVE",
  })
    .select("_id")
    .lean();

  const activeUserIds = activeProviderUsers.map((user) => user._id);

  if (activeUserIds.length === 0) {
    return [];
  }

  // STEP 3: Common provider eligibility filters.
  const providerFilter = {
    userId: { $in: activeUserIds },

    "approval.status": "APPROVED",
    "kyc.status": "APPROVED",

    is_online: true,
    is_accepting_bookings: true,

    active_booking_id: null,

    service_ids: new mongoose.Types.ObjectId(serviceId),
    sub_service_ids: new mongoose.Types.ObjectId(subServiceId),
  };

  const customerPoint = {
    type: "Point",
    coordinates: [longitude, latitude],
  };

  const maxDistanceMeters = radius * 1000;

  const now = new Date();

  const freshLocationCutoff = new Date(now.getTime() - LOCATION_FRESHNESS_MS);

  // STEP 4: Find providers with a recent live location.
  const providersWithLiveLocation = await ProviderProfile.find({
    ...providerFilter,

    location_updated_at: {
      $gte: freshLocationCutoff,
    },

    current_location: {
      $near: {
        $geometry: customerPoint,
        $maxDistance: maxDistanceMeters,
      },
    },
  })
    .select(
      "_id userId display_name service_ids sub_service_ids current_location service_location location_updated_at rating",
    )
    .lean();

  // STEP 5: Find providers whose live location is missing or stale.
  // For these providers, use their registered service location.
  const providersWithBaseLocation = await ProviderProfile.find({
    ...providerFilter,

    $or: [
      { location_updated_at: null },
      { location_updated_at: { $lt: freshLocationCutoff } },
      { "current_location.coordinates": { $exists: false } },
      { "current_location.coordinates": { $size: 0 } },
    ],

    service_location: {
      $near: {
        $geometry: customerPoint,
        $maxDistance: maxDistanceMeters,
      },
    },
  })
    .select(
      "_id userId display_name service_ids sub_service_ids current_location service_location location_updated_at rating",
    )
    .lean();

  // STEP 6: Normalize both result sets and calculate distances.
  const liveResults = providersWithLiveLocation.map((provider) => {
    const [providerLongitude, providerLatitude] =
      provider.current_location.coordinates;

    return {
      ...provider,
      location_source: "CURRENT_LOCATION",
      distance_km: Number(
        calculateDistanceKm(
          latitude,
          longitude,
          providerLatitude,
          providerLongitude,
        ).toFixed(2),
      ),
    };
  });

  const baseResults = providersWithBaseLocation.map((provider) => {
    const [providerLongitude, providerLatitude] =
      provider.service_location.coordinates;

    return {
      ...provider,
      location_source: "SERVICE_LOCATION",
      distance_km: Number(
        calculateDistanceKm(
          latitude,
          longitude,
          providerLatitude,
          providerLongitude,
        ).toFixed(2),
      ),
    };
  });

  // STEP 7: Merge results and prevent duplicate providers.
  const uniqueProviders = new Map();

  for (const provider of [...liveResults, ...baseResults]) {
    uniqueProviders.set(provider._id.toString(), provider);
  }

  // STEP 8: Return nearest providers first.
  return [...uniqueProviders.values()].sort(
    (a, b) => a.distance_km - b.distance_km,
  );
};
