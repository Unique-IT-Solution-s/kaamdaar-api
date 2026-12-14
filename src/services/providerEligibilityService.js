import mongoose from "mongoose";
import ProviderProfile from "../models/ProviderProfile.js";
import User from "../models/User.js";
import Service from "../models/Service.js";
import SubService from "../models/SubService.js";


// A GPS location is considered fresh for 2 minutes.
const LOCATION_FRESHNESS_MS = 2 * 60 * 1000;

// Maximum allowed provider search radius.
const MAX_SEARCH_RADIUS_KM = 15;

// ========================================
// DISTANCE CALCULATION
// ========================================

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

  // Protect against floating-point precision errors.
  const safeA = Math.min(1, Math.max(0, a));

  const c = 2 * Math.atan2(
    Math.sqrt(safeA),
    Math.sqrt(1 - safeA)
  );

  return earthRadiusKm * c;
};

// ========================================
// VALIDATE SERVICE SELECTION
// ========================================

const validateServiceSelection = async ({
  serviceId,
  subServiceId,
}) => {
  const service = await Service.findOne({
    _id: serviceId,
    is_active: true,
  })
    .select("_id")
    .lean();

  if (!service) {
    throw new Error("SERVICE_NOT_FOUND_OR_INACTIVE");
  }

  const subService = await SubService.findOne({
    _id: subServiceId,
    service_id: serviceId,
    is_active: true,
  })
    .select("_id service_id")
    .lean();

  if (!subService) {
    throw new Error("SUBSERVICE_NOT_FOUND_OR_INACTIVE");
  }
};

// ========================================
// FIND ELIGIBLE PROVIDERS
// ========================================

export const findEligibleProviders = async ({
  customerLatitude,
  customerLongitude,
  serviceId,
  subServiceId,
  radiusKm = 3,
}) => {
  // ======================================
  // STEP 1: VALIDATE INPUTS
  // ======================================

  if (
    typeof customerLatitude !== "number" ||
    typeof customerLongitude !== "number" ||
    !Number.isFinite(customerLatitude) ||
    !Number.isFinite(customerLongitude) ||
    customerLatitude < -90 ||
    customerLatitude > 90 ||
    customerLongitude < -180 ||
    customerLongitude > 180
  ) {
    throw new Error("INVALID_CUSTOMER_COORDINATES");
  }

  if (
    !mongoose.isValidObjectId(serviceId) ||
    !mongoose.isValidObjectId(subServiceId)
  ) {
    throw new Error("INVALID_SERVICE_SELECTION");
  }

  if (
    typeof radiusKm !== "number" ||
    !Number.isFinite(radiusKm) ||
    radiusKm <= 0 ||
    radiusKm > MAX_SEARCH_RADIUS_KM
  ) {
    throw new Error("INVALID_SEARCH_RADIUS");
  }

  const serviceObjectId = new mongoose.Types.ObjectId(serviceId);
  const subServiceObjectId = new mongoose.Types.ObjectId(subServiceId);

  // ======================================
  // STEP 2: VALIDATE SERVICE HIERARCHY
  // ======================================

  await validateServiceSelection({
    serviceId: serviceObjectId,
    subServiceId: subServiceObjectId,
  });

  // ======================================
  // STEP 3: FIND ACTIVE PROVIDER USERS
  // ======================================

  const activeProviderUsers = await User.find({
    user_type: "PROVIDER",
    account_status: "ACTIVE",
  })
    .select("_id")
    .lean();

  const activeUserIds = activeProviderUsers.map(
    (user) => user._id
  );

  if (activeUserIds.length === 0) {
    return [];
  }

  // ======================================
  // STEP 4: COMMON ELIGIBILITY FILTERS
  // ======================================

  const providerFilter = {
    userId: { $in: activeUserIds },

    "approval.status": "APPROVED",
    "kyc.status": "APPROVED",

    is_online: true,
    is_accepting_bookings: true,

    active_booking_id: null,

    service_ids: serviceObjectId,
    sub_service_ids: subServiceObjectId,
  };

  const customerPoint = {
    type: "Point",
    coordinates: [
      customerLongitude,
      customerLatitude,
    ],
  };

  const maxDistanceMeters = radiusKm * 1000;

  const now = new Date();

  const freshLocationCutoff = new Date(
    now.getTime() - LOCATION_FRESHNESS_MS
  );

  // ======================================
  // STEP 5: FIND PROVIDERS WITH FRESH GPS
  // ======================================

  const providersWithLiveLocation = await ProviderProfile.find({
    ...providerFilter,

    location_updated_at: {
      $gte: freshLocationCutoff,
      $lte: now,
    },

    current_location: {
      $near: {
        $geometry: customerPoint,
        $maxDistance: maxDistanceMeters,
      },
    },
  })
    .select(
      "_id userId display_name service_ids sub_service_ids current_location service_location location_updated_at rating"
    )
    .lean();

  // ======================================
  // STEP 6: FIND PROVIDERS USING BASE LOCATION
  // ======================================

  // Live location is considered unavailable when:
  // 1. Timestamp is missing.
  // 2. Timestamp is older than 2 minutes.
  // 3. Timestamp is in the future.
  // 4. Live coordinates are missing.

  const providersWithBaseLocation = await ProviderProfile.find({
    ...providerFilter,

    $or: [
      { location_updated_at: null },
      { location_updated_at: { $lt: freshLocationCutoff } },
      { location_updated_at: { $gt: now } },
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
      "_id userId display_name service_ids sub_service_ids current_location service_location location_updated_at rating"
    )
    .lean();

  // ======================================
  // STEP 7: NORMALIZE LIVE RESULTS
  // ======================================

  const liveResults = providersWithLiveLocation.map((provider) => {
    const [providerLongitude, providerLatitude] =
      provider.current_location.coordinates;

    return {
      ...provider,

      location_source: "LIVE",

      distance_km: Number(
        calculateDistanceKm(
          customerLatitude,
          customerLongitude,
          providerLatitude,
          providerLongitude
        ).toFixed(2)
      ),
    };
  });

  // ======================================
  // STEP 8: NORMALIZE BASE LOCATION RESULTS
  // ======================================

  const baseResults = providersWithBaseLocation.map((provider) => {
    const coordinates = provider.service_location?.coordinates;

    if (
      !Array.isArray(coordinates) ||
      coordinates.length !== 2 ||
      !Number.isFinite(coordinates[0]) ||
      !Number.isFinite(coordinates[1])
    ) {
      return null;
    }

    const [providerLongitude, providerLatitude] = coordinates;

    return {
      ...provider,

      location_source: "SERVICE_LOCATION",

      distance_km: Number(
        calculateDistanceKm(
          customerLatitude,
          customerLongitude,
          providerLatitude,
          providerLongitude
        ).toFixed(2)
      ),
    };
  }).filter(Boolean);

  // ======================================
  // STEP 9: MERGE WITHOUT DUPLICATES
  // ======================================

  const uniqueProviders = new Map();

  // Add live results first.
  for (const provider of liveResults) {
    uniqueProviders.set(
      provider._id.toString(),
      provider
    );
  }

  // Add base results only if live result doesn't exist.
  for (const provider of baseResults) {
    const providerId = provider._id.toString();

    if (!uniqueProviders.has(providerId)) {
      uniqueProviders.set(providerId, provider);
    }
  }

  // ======================================
  // STEP 10: SORT NEAREST PROVIDERS FIRST
  // ======================================

  return [...uniqueProviders.values()].sort(
    (a, b) => a.distance_km - b.distance_km
  );
};
