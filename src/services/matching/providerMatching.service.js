import mongoose from "mongoose";

import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";

import {
  validateH3Index,
  getNeighboringH3Cells,
  calculateMaxSearchK,
} from "../h3.service.js";

import { calculateDistanceKm } from "../distance.service.js";

/* =========================================
   1. MATCHING CONFIGURATION
========================================= */

// Maximum actual provider-to-booking distance.
export const MAX_SEARCH_RADIUS_KM = 5;

export const MAX_SEARCH_RADIUS_METERS = MAX_SEARCH_RADIUS_KM * 1000;

// Expected provider GPS update interval.
export const PROVIDER_LOCATION_UPDATE_INTERVAL_MS = 30 * 1000;

// A provider location older than 60 seconds is not eligible.
export const PROVIDER_LOCATION_FRESHNESS_MS = 60 * 1000;

export const getProviderLocationCutoff = (now = new Date()) =>
  new Date(now.getTime() - PROVIDER_LOCATION_FRESHNESS_MS);

/* =========================================
   2. COMMON VALIDATION HELPERS
========================================= */

const isValidObjectId = (value) => mongoose.isObjectIdOrHexString(value);

const isValidCoordinate = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

const normalizeObjectId = (value) => value?.toString();

/* =========================================
   3. PROGRESSIVE H3 SEARCH CELLS
========================================= */

/**
 * Returns only the cells belonging to one H3 ring.
 *
 * K=1: center cell + first ring.
 * K=2: second ring only.
 * K=3: third ring only.
 *
 * This prevents searching the same H3 cells repeatedly.
 */
export const getH3CellsForSearchRound = (bookingH3Index, h3K) => {
  if (!validateH3Index(bookingH3Index)) {
    throw new Error("INVALID_BOOKING_H3_INDEX");
  }

  if (!Number.isSafeInteger(h3K) || h3K < 1) {
    throw new Error("INVALID_H3_K");
  }

  const currentDisk = getNeighboringH3Cells(bookingH3Index, h3K);

  if (!Array.isArray(currentDisk) || !currentDisk.length) {
    throw new Error("H3_SEARCH_CELLS_NOT_FOUND");
  }

  if (h3K === 1) {
    return [...new Set(currentDisk)];
  }

  const previousDisk = new Set(getNeighboringH3Cells(bookingH3Index, h3K - 1));

  return [...new Set(currentDisk.filter((cell) => !previousDisk.has(cell)))];
};

/* =========================================
   4. VALIDATE BOOKING FOR MATCHING
========================================= */

/**
 * Fetch and validate the customer's booking.
 *
 * Currently supports INSTANT bookings only.
 * Scheduled matching will be handled separately
 * through the scheduled-booking workflow.
 */
export const getBookingForProviderMatching = async ({
  bookingId,
  customerId,
}) => {
  if (!isValidObjectId(bookingId)) {
    throw new Error("INVALID_BOOKING_ID");
  }

  if (!isValidObjectId(customerId)) {
    throw new Error("INVALID_CUSTOMER_ID");
  }

  const booking = await Booking.findOne({
    _id: bookingId,
    customer_id: customerId,
  }).lean();

  if (!booking) {
    throw new Error("BOOKING_NOT_FOUND");
  }

  if (booking.booking_type !== "INSTANT") {
    throw new Error("SCHEDULED_MATCHING_NOT_ENABLED");
  }

  if (booking.booking_status !== "SEARCHING_PROVIDER") {
    throw new Error("BOOKING_NOT_SEARCHABLE");
  }

  if (booking.provider_id) {
    throw new Error("BOOKING_ALREADY_ASSIGNED");
  }

  const address = booking.address_snapshot;

  if (!address) {
    throw new Error("BOOKING_ADDRESS_NOT_FOUND");
  }

  const { latitude, longitude, h3_index, city_id, pincode_id } = address;

  if (
    !isValidCoordinate(latitude, -90, 90) ||
    !isValidCoordinate(longitude, -180, 180)
  ) {
    throw new Error("INVALID_BOOKING_COORDINATES");
  }

  if (!validateH3Index(h3_index)) {
    throw new Error("INVALID_BOOKING_H3_INDEX");
  }

  if (!isValidObjectId(city_id) || !isValidObjectId(pincode_id)) {
    throw new Error("INVALID_BOOKING_SERVICE_AREA");
  }

  if (
    !isValidObjectId(booking.service_id) ||
    !isValidObjectId(booking.sub_service_id)
  ) {
    throw new Error("INVALID_BOOKING_SERVICE");
  }

  return booking;
};

/* =========================================
   5. FIND PREVIOUSLY OFFERED PROVIDERS
========================================= */

/**
 * A provider must not receive the same booking twice.
 *
 * This also prevents duplicate-key errors because
 * BookingOffer has a unique booking_id + provider_id index.
 */
const getPreviouslyOfferedProviderIds = async (bookingId) => {
  return BookingOffer.distinct("provider_id", {
    booking_id: bookingId,
  });
};

/* =========================================
   6. FIND ELIGIBLE PROVIDER PROFILES
========================================= */

const findProviderProfilesInH3Cells = async ({
  booking,
  h3Cells,
  previouslyOfferedProviderIds,
  now,
}) => {
  if (!Array.isArray(h3Cells) || !h3Cells.length) {
    return [];
  }

  const locationCutoff = getProviderLocationCutoff(now);

  const profiles = await ProviderProfile.find({
    // Requested service must be supported.
    service_ids: booking.service_id,

    // Requested sub-service must be supported.
    sub_service_ids: booking.sub_service_id,

    // City and pincode must match within the same area.
    service_areas: {
      $elemMatch: {
        city_id: booking.address_snapshot.city_id,
        pincode_ids: booking.address_snapshot.pincode_id,
      },
    },

    // Provider verification.
    "approval.status": "APPROVED",
    "kyc.status": "APPROVED",

    // Provider availability.
    is_online: true,
    is_accepting_bookings: true,
    active_booking_id: null,

    // Valid live location and matching H3 ring.
    "current_location.type": "Point",
    current_h3_index: {
      $in: h3Cells,
    },

    // Location must be fresh and not future-dated.
    location_updated_at: {
      $gte: locationCutoff,
      $lte: now,
    },

    // Exclude providers who already received an offer.
    userId: {
      $nin: previouslyOfferedProviderIds,
    },
  })
    .select(
      [
        "userId",
        "display_name",
        "provider_type",
        "service_ids",
        "sub_service_ids",
        "service_areas",
        "current_location",
        "current_h3_index",
        "location_updated_at",
        "is_online",
        "is_accepting_bookings",
        "active_booking_id",
        "approval.status",
        "kyc.status",
        "rating.average",
      ].join(" "),
    )
    .lean();

  return profiles;
};

/* =========================================
   7. VALIDATE PROVIDER USER ACCOUNTS
========================================= */

/**
 * ProviderProfile verification alone is insufficient.
 *
 * The associated User account must also be:
 * - user_type = PROVIDER
 * - account_status = ACTIVE
 */
const getActiveProviderUsers = async (providerIds) => {
  if (!Array.isArray(providerIds) || !providerIds.length) {
    return [];
  }

  return User.find({
    _id: {
      $in: providerIds,
    },
    user_type: "PROVIDER",
    account_status: "ACTIVE",
  })
    .select("_id name")
    .lean();
};

/* =========================================
   8. VALIDATE PROVIDER LOCATION
========================================= */

const isValidProviderLocation = (profile, now) => {
  const location = profile.current_location;

  if (!location || location.type !== "Point") {
    return false;
  }

  const coordinates = location.coordinates;

  if (!Array.isArray(coordinates) || coordinates.length !== 2) {
    return false;
  }

  // GeoJSON order: [longitude, latitude].
  const [longitude, latitude] = coordinates;

  if (
    !isValidCoordinate(latitude, -90, 90) ||
    !isValidCoordinate(longitude, -180, 180)
  ) {
    return false;
  }

  if (!validateH3Index(profile.current_h3_index)) {
    return false;
  }

  const locationUpdatedAt = profile.location_updated_at;

  if (
    !(locationUpdatedAt instanceof Date) ||
    Number.isNaN(locationUpdatedAt.getTime())
  ) {
    return false;
  }

  const ageMs = now.getTime() - locationUpdatedAt.getTime();

  if (ageMs < 0 || ageMs > PROVIDER_LOCATION_FRESHNESS_MS) {
    return false;
  }

  return true;
};

/* =========================================
   9. EXACT DISTANCE FILTERING
========================================= */

/**
 * H3 identifies nearby candidate providers.
 *
 * Haversine calculates their actual straight-line
 * distance from the booking.
 *
 * Only providers within MAX_SEARCH_RADIUS_KM
 * are eligible.
 */
const filterProvidersByExactDistance = ({
  profiles,
  activeUsers,
  booking,
  now,
}) => {
  const userMap = new Map(
    activeUsers.map((user) => [normalizeObjectId(user._id), user]),
  );

  const bookingLatitude = booking.address_snapshot.latitude;

  const bookingLongitude = booking.address_snapshot.longitude;

  const eligibleProviders = [];

  for (const profile of profiles) {
    if (!isValidProviderLocation(profile, now)) {
      continue;
    }

    const providerId = normalizeObjectId(profile.userId);

    const user = userMap.get(providerId);

    if (!user) {
      continue;
    }

    const [providerLongitude, providerLatitude] =
      profile.current_location.coordinates;

    const distanceKm = calculateDistanceKm(
      bookingLatitude,
      bookingLongitude,
      providerLatitude,
      providerLongitude,
    );

    if (!Number.isFinite(distanceKm) || distanceKm < 0) {
      continue;
    }

    const distanceMeters = Math.round(distanceKm * 1000);

    if (distanceMeters > MAX_SEARCH_RADIUS_METERS) {
      continue;
    }

    eligibleProviders.push({
      providerId: profile.userId,

      name: profile.display_name || user.name || "Service Provider",

      providerType: profile.provider_type,

      distanceKm: Number(distanceKm.toFixed(3)),
      distanceMeters,

      h3Index: profile.current_h3_index,

      locationUpdatedAt: profile.location_updated_at,

      rating: profile.rating?.average ?? 0,
    });
  }

  // Nearest providers appear first.
  eligibleProviders.sort((a, b) => a.distanceMeters - b.distanceMeters);

  return eligibleProviders;
};

/* =========================================
   10. MAIN PROVIDER DISCOVERY FUNCTION
========================================= */

/**
 * Find eligible providers for one progressive H3 round.
 *
 * This function DOES NOT:
 * - Create BookingOffer documents.
 * - Send Socket.IO events.
 * - Assign a provider.
 * - Change booking status.
 *
 * It only discovers and returns eligible providers.
 */
export const findProvidersForSearchRound = async ({
  bookingId,
  customerId,
  h3K,
}) => {
  const now = new Date();

  if (!Number.isSafeInteger(h3K) || h3K < 1) {
    throw new Error("INVALID_H3_K");
  }

  const booking = await getBookingForProviderMatching({
    bookingId,
    customerId,
  });

  const maxSearchK = calculateMaxSearchK(MAX_SEARCH_RADIUS_KM);

  if (!Number.isSafeInteger(maxSearchK) || maxSearchK < 1) {
    throw new Error("INVALID_MAX_SEARCH_K");
  }

  if (h3K > maxSearchK) {
    throw new Error("MAXIMUM_SEARCH_RADIUS_REACHED");
  }

  // Get cells belonging only to the current H3 ring.
  const h3Cells = getH3CellsForSearchRound(
    booking.address_snapshot.h3_index,
    h3K,
  );

  // Exclude providers who received an earlier offer.
  const previouslyOfferedProviderIds = await getPreviouslyOfferedProviderIds(
    booking._id,
  );

  // Find matching provider profiles.
  const profiles = await findProviderProfilesInH3Cells({
    booking,
    h3Cells,
    previouslyOfferedProviderIds,
    now,
  });

  if (!profiles.length) {
    return {
      bookingId: booking._id,
      searchRound: h3K,
      h3K,
      maxSearchK,

      searchedCellsCount: h3Cells.length,

      candidateProvidersCount: 0,
      eligibleProvidersCount: 0,

      providers: [],
    };
  }

  // Verify associated User accounts are active.
  const providerIds = profiles.map((profile) => profile.userId);

  const activeUsers = await getActiveProviderUsers(providerIds);

  // Validate provider locations and actual distances.
  const providers = filterProvidersByExactDistance({
    profiles,
    activeUsers,
    booking,
    now,
  });

  return {
    bookingId: booking._id,

    searchRound: h3K,
    h3K,
    maxSearchK,

    searchedCellsCount: h3Cells.length,

    candidateProvidersCount: profiles.length,
    eligibleProvidersCount: providers.length,

    providers,
  };
};
