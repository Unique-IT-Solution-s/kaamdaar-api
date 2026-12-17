import mongoose from "mongoose";
import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";

import {
  validateH3Index,
  getNeighboringH3Cells,
  calculateMaxSearchK,
  getH3Resolution,
} from "../h3.service.js";

import { calculateDistanceKm } from "../distance.service.js";

export const MAX_SEARCH_RADIUS_KM = 5;

export const MAX_SEARCH_RADIUS_METERS = MAX_SEARCH_RADIUS_KM * 1000;

// Mobile app should send provider GPS updates every 30 seconds.
export const PROVIDER_LOCATION_UPDATE_INTERVAL_MS = 30 * 1000;

// Backend allows a location to be at most 60 seconds old.
export const PROVIDER_LOCATION_FRESHNESS_MS = 60 * 1000;

// Provider GPS should not be older than 60 sec.
export const getProviderLocationCutoff = (now = new Date()) =>
  new Date(now.getTime() - PROVIDER_LOCATION_FRESHNESS_MS);

/* =========================================
   2. COMMON VALIDATION HELPERS
========================================= */

const isValidObjectId = (value) => mongoose.isValidObjectId(value);

const isValidCoordinate = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

const normalizeObjectId = (value) => value?.toString();

/**
 * Returns the H3 cells for one progressive search step.
 *
 * H3 gridDisk returns the center cell AND all cells
 * within the requested K distance.
 *
 * Round 1:
 *   disk(1) = center + first ring
 *
 * Round 2:
 *   disk(2) - disk(1) = second ring only
 *
 * This prevents searching previously searched cells.
 */
export const getH3CellsForSearchRound = (bookingH3Index, h3K) => {
  if (!validateH3Index(bookingH3Index)) {
    throw new Error("INVALID_BOOKING_H3_INDEX");
  }

  if (!Number.isSafeInteger(h3K) || h3K < 1) {
    throw new Error("INVALID_H3_K");
  }

  const currentDisk = getNeighboringH3Cells(bookingH3Index, h3K);

  if (h3K === 1) {
    return [...new Set(currentDisk)];
  }

  const previousDisk = new Set(getNeighboringH3Cells(bookingH3Index, h3K - 1));

  return [...new Set(currentDisk.filter((cell) => !previousDisk.has(cell)))];
};

/* =========================================
   3. VALIDATE BOOKING FOR MATCHING
========================================= */

/**
 * Only an authenticated customer can start matching
 * for their own booking.
 *
 * This first implementation supports INSTANT bookings.
 * Scheduled matching will be connected to the scheduler
 * later, as already planned.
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

  console.log("\n========== H3 DEBUG ==========");
  console.log("Configured H3 Resolution:", getH3Resolution());
  console.log("Booking H3 Index:", h3_index);
  console.log("Booking H3 Valid:", validateH3Index(h3_index));
  console.log("Booking Latitude:", latitude);
  console.log("Booking Longitude:", longitude);
  console.log("================================\n");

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
   4. FIND PROVIDERS ALREADY OFFERED
========================================= */

/**
 * A provider must not receive the same booking twice,
 * even if the search expands into another H3 round.
 *
 * This also protects us from violating the unique
 * booking_id + provider_id index in BookingOffer.
 */
const getPreviouslyOfferedProviderIds = async (bookingId) => {
  return BookingOffer.distinct("provider_id", {
    booking_id: bookingId,
  });
};

/* =========================================
   5. FIND ELIGIBLE PROVIDER PROFILES
========================================= */

const findProviderProfilesInH3Cells = async ({
  booking,
  h3Cells,
  previouslyOfferedProviderIds,
  now,
}) => {
  if (!h3Cells.length) {
    return [];
  }

  const locationCutoff = getProviderLocationCutoff(now);

  const profiles = await ProviderProfile.find({
    // Provider must offer the requested service.
    service_ids: booking.service_id,

    // Provider must offer the requested sub-service.
    sub_service_ids: booking.sub_service_id,

    // Provider must cover the booking's city AND pincode
    // within the same service-area entry.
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

    // Live GPS only.
    "current_location.type": "Point",
    current_h3_index: { $in: h3Cells },

    // GPS must be recent and must not be future-dated.
    location_updated_at: {
      $gte: locationCutoff,
      $lte: now,
    },

    // Prevent duplicate offers across search rounds.
    userId: {
      $nin: previouslyOfferedProviderIds,
    },
  })
    .select(
      [
        "userId",
        "display_name",
        "business_name",
        "provider_type",
        "service_ids",
        "sub_service_ids",
        "current_location",
        "current_h3_index",
        "location_updated_at",
        "rating.average",
      ].join(" "),
    )
    .lean();

  return profiles;
};

/* =========================================
   6. VALIDATE PROVIDER USER ACCOUNTS
========================================= */

/**
 * ProviderProfile alone does not confirm that the
 * associated User account is active.
 *
 * We also verify:
 *   user_type = PROVIDER
 *   account_status = ACTIVE
 */
const getActiveProviderUsers = async (providerIds) => {
  if (!providerIds.length) {
    return [];
  }

  return User.find({
    _id: { $in: providerIds },
    user_type: "PROVIDER",
    account_status: "ACTIVE",
  })
    .select("_id name mobile")
    .lean();
};

/* =========================================
   7. EXACT DISTANCE FILTERING
========================================= */

/**
 * H3 identifies nearby candidates.
 *
 * Haversine calculates their actual straight-line
 * distance from the booking.
 *
 * Only providers within 5 km are eligible.
 */
const filterProvidersByExactDistance = ({ profiles, activeUsers, booking }) => {
  const userMap = new Map(
    activeUsers.map((user) => [normalizeObjectId(user._id), user]),
  );

  const bookingLatitude = booking.address_snapshot.latitude;
  const bookingLongitude = booking.address_snapshot.longitude;

  const eligibleProviders = [];

  for (const profile of profiles) {
    const providerId = normalizeObjectId(profile.userId);

    const user = userMap.get(providerId);

    if (!user) {
      continue;
    }

    const coordinates = profile.current_location?.coordinates;

    if (!Array.isArray(coordinates) || coordinates.length !== 2) {
      continue;
    }

    // GeoJSON order: [longitude, latitude].
    const [providerLongitude, providerLatitude] = coordinates;

    if (
      !isValidCoordinate(providerLatitude, -90, 90) ||
      !isValidCoordinate(providerLongitude, -180, 180)
    ) {
      continue;
    }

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

      // Prefer the provider's configured display name.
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
   8. MAIN PROVIDER DISCOVERY FUNCTION
========================================= */

/**
 * Find eligible providers for one progressive H3 round.
 *
 * This function DOES NOT:
 *   - Create BookingOffer documents.
 *   - Send Socket.IO events.
 *   - Assign a provider.
 *   - Change booking status.
 *
 * It only discovers and returns eligible providers.
 *
 * Those responsibilities will be implemented separately.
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

  // Calculate the maximum H3 K needed to cover 5 km.
  const maxSearchK = calculateMaxSearchK(MAX_SEARCH_RADIUS_KM);

  if (h3K > maxSearchK) {
    throw new Error("MAXIMUM_SEARCH_RADIUS_REACHED");
  }

  // Get only the cells belonging to this search round.
  const h3Cells = getH3CellsForSearchRound(
    booking.address_snapshot.h3_index,
    h3K,
  );

  // Get providers who already received an offer.
  const previouslyOfferedProviderIds = await getPreviouslyOfferedProviderIds(
    booking._id,
  );

  // Find providers whose H3 indexes match this round.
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

  // Verify the associated User accounts.
  const providerIds = profiles.map((profile) => profile.userId);

  const activeUsers = await getActiveProviderUsers(providerIds);

  // Apply exact Haversine distance filtering.
  const providers = filterProvidersByExactDistance({
    profiles,
    activeUsers,
    booking,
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
