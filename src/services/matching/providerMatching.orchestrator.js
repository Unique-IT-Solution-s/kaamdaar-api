import { randomUUID } from "node:crypto";
import mongoose from "mongoose";

import Booking from "../../models/Booking.js";
import BookingOffer, {
  OFFER_ACCEPTANCE_WINDOW_MS,
  OFFER_ACCEPTANCE_WINDOW_SECONDS,
} from "../../models/BookingOffer.js";

import {
  MAX_SEARCH_RADIUS_KM,
  findProvidersForSearchRound,
} from "./providerMatching.service.js";

import { calculateMaxSearchK } from "../h3.service.js";

/* =========================================
   1. MATCHING CONFIGURATION
========================================= */

const MATCHING_POLL_INTERVAL_MS = 1000;

/* =========================================
   2. COMMON HELPERS
========================================= */

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const normalizeId = (value) => value?.toString();

const isValidObjectId = (value) => mongoose.isObjectIdOrHexString(value);

const getCustomerRoom = (customerId) => `customer_${customerId}`;

const getProviderRoom = (providerId) => `provider:${providerId}`;

// Consistent log prefixes.
const logMatching = (...args) => {
  console.info("[MATCHING]", ...args);
};

const logSocket = (...args) => {
  console.info("[SOCKET]", ...args);
};

const logMatchingWarning = (...args) => {
  console.warn("[MATCHING]", ...args);
};

const logSocketError = (...args) => {
  console.error("[SOCKET]", ...args);
};

// Check locally connected sockets in a room.
// This is diagnostic information, not proof of browser delivery.
const getLocalRoomSocketCount = (io, room) => {
  return io?.sockets?.adapter?.rooms?.get(room)?.size ?? 0;
};

const emitToCustomer = (io, customerId, event, payload) => {
  io.to(getCustomerRoom(customerId)).emit(event, payload);
};

const emitToProvider = (io, providerId, event, payload) => {
  io.to(getProviderRoom(providerId)).emit(event, payload);
};

/* =========================================
   3. CHECK BOOKING MATCHING STATE
========================================= */

const getCurrentBookingState = async (bookingId, searchId) => {
  return Booking.findOne({
    _id: bookingId,
    "matching.search_id": searchId,
  })
    .select(
      "_id customer_id provider_id booking_status matching service_snapshot sub_service_snapshot",
    )
    .lean();
};

const isMatchingActive = (booking) => {
  return Boolean(
    booking &&
    booking.booking_status === "SEARCHING_PROVIDER" &&
    !booking.provider_id &&
    booking.matching?.status === "RUNNING",
  );
};

/* =========================================
   4. ATOMIC MATCHING LOCK
========================================= */

/**
 * Allows a new search when:
 * - matching status is IDLE
 * - matching status is missing
 * - previous matching status is FAILED
 * - previous matching status is COMPLETED
 *
 * RUNNING and ASSIGNED are not retryable.
 *
 * Uses an update pipeline so a null matching object
 * is safely converted into an object before merging.
 */

const acquireMatchingLock = async ({
  bookingId,
  customerId,
  searchId,
  maxSearchK,
}) => {
  const now = new Date();

  const booking = await Booking.findOneAndUpdate(
    {
      _id: bookingId,
      customer_id: customerId,
      booking_type: "INSTANT",
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,

      $or: [
        { "matching.status": "IDLE" },
        { "matching.status": { $exists: false } },
        { "matching.status": "FAILED" },
        { "matching.status": "COMPLETED" },
      ],
    },
    [
      {
        $set: {
          matching: {
            $mergeObjects: [
              { $ifNull: ["$matching", {}] },
              {
                $literal: {
                  search_id: searchId,
                  status: "RUNNING",
                  current_h3_k: 0,
                  max_search_k: maxSearchK,
                  next_round_at: now,
                  started_at: now,
                  completed_at: null,
                  failure_reason: null,
                },
              },
            ],
          },
        },
      },
    ],
    {
      returnDocument: "after",
      updatePipeline: true,
    },
  ).lean();

  if (booking) {
    return booking;
  }

  const existingBooking = await Booking.findOne({
    _id: bookingId,
    customer_id: customerId,
  })
    .select("_id booking_status provider_id booking_type matching")
    .lean();

  if (!existingBooking) {
    throw new Error("BOOKING_NOT_FOUND");
  }

  if (existingBooking.booking_type !== "INSTANT") {
    throw new Error("SCHEDULED_MATCHING_NOT_ENABLED");
  }

  if (existingBooking.provider_id) {
    throw new Error("BOOKING_ALREADY_ASSIGNED");
  }

  if (existingBooking.booking_status !== "SEARCHING_PROVIDER") {
    throw new Error("BOOKING_NOT_SEARCHABLE");
  }

  if (existingBooking.matching?.status === "RUNNING") {
    throw new Error("MATCHING_ALREADY_IN_PROGRESS");
  }

  if (existingBooking.matching?.status === "ASSIGNED") {
    throw new Error("BOOKING_ALREADY_ASSIGNED");
  }

  throw new Error("MATCHING_LOCK_NOT_ACQUIRED");
};

/* =========================================
   5. UPDATE MATCHING PROGRESS
========================================= */

const updateMatchingProgress = async ({
  bookingId,
  searchId,
  h3K,
  nextRoundAt = null,
}) => {
  return Booking.updateOne(
    {
      _id: bookingId,
      "matching.search_id": searchId,
      "matching.status": "RUNNING",
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,
    },
    {
      $set: {
        "matching.current_h3_k": h3K,
        "matching.next_round_at": nextRoundAt,
      },
    },
  );
};

/* =========================================
   6. CREATE PROVIDER OFFERS
========================================= */

const createOffersForRound = async ({
  bookingId,
  customerId,
  h3K,
  providers,
  searchId,
}) => {
  if (!providers.length) {
    return {
      offers: [],
      expiresAt: null,
    };
  }

  /*
   * The schema has a unique index on:
   *
   * { booking_id: 1, provider_id: 1 }
   *
   * A provider must not receive another offer
   * for the same booking in a later H3 round.
   */

  const providerIds = providers.map((provider) => provider.providerId);

  const previouslyOffered = await BookingOffer.find({
    booking_id: bookingId,
    provider_id: { $in: providerIds },
  })
    .select("provider_id")
    .lean();

  const previouslyOfferedIds = new Set(
    previouslyOffered.map((offer) => normalizeId(offer.provider_id)),
  );

  const newProviders = providers.filter(
    (provider) => !previouslyOfferedIds.has(normalizeId(provider.providerId)),
  );

  if (!newProviders.length) {
    logMatching("ALL ELIGIBLE PROVIDERS ALREADY OFFERED", {
      bookingId: normalizeId(bookingId),
      searchId,
      h3K,
      eligibleProviderCount: providers.length,
      previouslyOfferedProviderCount: previouslyOffered.length,
    });

    return {
      offers: [],
      expiresAt: null,
    };
  }

  const offeredAt = new Date();

  const expiresAt = new Date(offeredAt.getTime() + OFFER_ACCEPTANCE_WINDOW_MS);

  const documents = newProviders.map((provider) => ({
    booking_id: bookingId,
    provider_id: provider.providerId,

    search_round: h3K,
    h3_k: h3K,

    distance_meters: provider.distanceMeters,

    provider_h3_index: provider.h3Index,

    provider_location_updated_at: provider.locationUpdatedAt,

    offer_status: "PENDING",

    offered_at: offeredAt,
    expires_at: expiresAt,

    created_by: customerId,
  }));

  // Start of offer persistence.
  logMatching("CREATING BOOKING OFFERS", {
    bookingId: normalizeId(bookingId),
    searchId,
    h3K,
    providersToOffer: documents.length,
    providerIds: documents.map((doc) => normalizeId(doc.provider_id)),
  });

  try {
    await BookingOffer.insertMany(documents, {
      ordered: false,
    });
  } catch (error) {
    const hasDuplicateKeyError =
      error.code === 11000 ||
      error.writeErrors?.some((item) => item.code === 11000);

    if (!hasDuplicateKeyError) {
      console.error("[MATCHING] Booking offer insertion failed:", {
        bookingId: normalizeId(bookingId),
        searchId,
        h3K,
        error: error.message,
      });

      throw error;
    }

    if (error.writeErrors?.some((item) => item.code !== 11000)) {
      throw error;
    }

    // Duplicate-key errors may occur when an offer already exists.
    logMatchingWarning("Duplicate booking offer detected.", {
      bookingId: normalizeId(bookingId),
      searchId,
      h3K,
      message: error.message,
    });
  }

  const offers = await BookingOffer.find({
    booking_id: bookingId,
    provider_id: {
      $in: newProviders.map((provider) => provider.providerId),
    },
    search_round: h3K,
  }).lean();

  if (!offers.length) {
    logMatchingWarning("No persisted offers found after insertion.", {
      bookingId: normalizeId(bookingId),
      searchId,
      h3K,
    });

    return {
      offers: [],
      expiresAt: null,
    };
  }

  const persistedExpiry = offers[0].expires_at;

  const sameExpiry = offers.every(
    (offer) =>
      new Date(offer.expires_at).getTime() ===
      new Date(persistedExpiry).getTime(),
  );

  if (!sameExpiry) {
    throw new Error("INCONSISTENT_OFFER_EXPIRY");
  }

  // Confirm persisted offers.
  logMatching("BOOKING OFFERS PERSISTED", {
    bookingId: normalizeId(bookingId),
    searchId,
    h3K,
    persistedOfferCount: offers.length,
    pendingOfferCount: offers.filter(
      (offer) => offer.offer_status === "PENDING",
    ).length,
    offerIds: offers.map((offer) => normalizeId(offer._id)),
    providerIds: offers.map((offer) => normalizeId(offer.provider_id)),
    expiresAt: new Date(persistedExpiry).toISOString(),
  });

  return {
    offers,
    expiresAt: new Date(persistedExpiry),
  };
};

/* =========================================
   7. NOTIFY PROVIDERS
========================================= */

const notifyProviders = ({
  io,
  booking,
  searchId,
  h3K,
  providers,
  offers,
  expiresAt,
}) => {
  const offerMap = new Map(
    offers.map((offer) => [normalizeId(offer.provider_id), offer]),
  );

  for (const provider of providers) {
    const providerId = normalizeId(provider.providerId);

    const offer = offerMap.get(providerId);

    if (!offer || offer.offer_status !== "PENDING") {
      continue;
    }

    const room = getProviderRoom(providerId);

    const payload = {
      offerId: normalizeId(offer._id),
      bookingId: normalizeId(booking._id),

      searchId,
      currentH3K: h3K,

      service: booking.service_snapshot?.service_name,
      subService: booking.sub_service_snapshot?.subservice_name,

      distanceKm: provider.distanceKm,

      acceptanceWindowSeconds: OFFER_ACCEPTANCE_WINDOW_SECONDS,

      expiresAt: expiresAt.toISOString(),
    };

    try {
      const connectedSocketCount = getLocalRoomSocketCount(io, room);

      const connectedSocketIds = [
        ...(io?.sockets?.adapter?.rooms?.get(room) || []),
      ];

      logSocket("PROVIDER ROOM BEFORE EMIT:", {
        providerId,
        room,
        connectedSocketCount,
        connectedSocketIds,
      });

      emitToProvider(io, providerId, "booking_offer", payload);

      logSocket("BOOKING OFFER EMITTED:", {
        event: "booking_offer",
        bookingId: normalizeId(booking._id),
        offerId: normalizeId(offer._id),
        providerId,
        room,
        connectedSocketCount,
        emission: "SUCCESS",
      });
    } catch (error) {
      logSocketError("BOOKING OFFER EMISSION FAILED", {
        event: "booking_offer",
        bookingId: normalizeId(booking._id),
        offerId: normalizeId(offer._id),
        providerId,
        room,
        error: error.message,
      });
    }
  }
};

/* =========================================
   8. CUSTOMER ROUND NOTIFICATION
========================================= */

const notifyCustomerOfOffers = ({
  io,
  customerId,
  searchId,
  h3K,
  providers,
  expiresAt,
}) => {
  emitToCustomer(io, customerId, "nearby_providers_found", {
    searchId,
    currentH3K: h3K,

    providers: providers.map((provider) => ({
      providerId: normalizeId(provider.providerId),
      name: provider.name,
      providerType: provider.providerType,
      distanceKm: provider.distanceKm,
      status: "OFFER_SENT",
      rating: provider.rating,
    })),

    acceptanceWindowSeconds: OFFER_ACCEPTANCE_WINDOW_SECONDS,

    expiresAt: expiresAt.toISOString(),
  });
};

/* =========================================
   9. WAIT FOR OFFER WINDOW
========================================= */

/**
 * Stops waiting when:
 * - Booking is assigned or cancelled.
 * - All offers are rejected/expired/cancelled.
 * - The offer expiry time is reached.
 */

const waitForOfferWindow = async ({ bookingId, searchId, h3K, expiresAt }) => {
  while (new Date() < expiresAt) {
    const booking = await getCurrentBookingState(bookingId, searchId);

    if (!isMatchingActive(booking)) {
      return false;
    }

    const pendingOffers = await BookingOffer.countDocuments({
      booking_id: bookingId,
      search_round: h3K,
      offer_status: "PENDING",
      expires_at: { $gt: new Date() },
    });

    if (pendingOffers === 0) {
      return true;
    }

    const remainingMs = expiresAt.getTime() - Date.now();

    await delay(Math.min(MATCHING_POLL_INTERVAL_MS, remainingMs));
  }

  return true;
};

/* =========================================
   10. EXPIRE PENDING OFFERS
========================================= */

const expirePendingOffers = async ({ bookingId, h3K }) => {
  const now = new Date();

  const pendingOffers = await BookingOffer.find({
    booking_id: bookingId,
    search_round: h3K,
    offer_status: "PENDING",
    expires_at: { $lte: now },
  })
    .select("_id")
    .lean();

  if (!pendingOffers.length) {
    return [];
  }

  const offerIds = pendingOffers.map((offer) => offer._id);

  await BookingOffer.updateMany(
    {
      _id: { $in: offerIds },
      offer_status: "PENDING",
      expires_at: { $lte: now },
    },
    {
      $set: {
        offer_status: "EXPIRED",
        responded_at: now,
      },
    },
  );

  return BookingOffer.find({
    _id: { $in: offerIds },
    offer_status: "EXPIRED",
  })
    .select("_id provider_id")
    .lean();
};

/* =========================================
   11. CLOSE ROUND
========================================= */

const closeSearchRound = ({
  io,
  customerId,
  bookingId,
  searchId,
  h3K,
  expiredOffers,
}) => {
  for (const offer of expiredOffers) {
    emitToProvider(io, offer.provider_id, "booking_offer_closed", {
      bookingId: normalizeId(bookingId),
      searchId,
      offerId: normalizeId(offer._id),
      status: "EXPIRED",
      message: "This booking offer has expired.",
    });
  }

  emitToCustomer(io, customerId, "provider_offer_window_closed", {
    bookingId: normalizeId(bookingId),
    searchId,
    currentH3K: h3K,
    message: "This offer round has closed. Expanding the search.",
  });
};

/* =========================================
   12. COMPLETE MATCHING
========================================= */

const completeMatching = async ({ io, bookingId, customerId, searchId }) => {
  const now = new Date();

  const updatedBooking = await Booking.findOneAndUpdate(
    {
      _id: bookingId,
      customer_id: customerId,
      "matching.search_id": searchId,
      "matching.status": "RUNNING",
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,
    },
    {
      $set: {
        booking_status: "NO_PROVIDER_FOUND",
        "matching.status": "COMPLETED",
        "matching.next_round_at": null,
        "matching.completed_at": now,
      },
      $push: {
        status_history: {
          status: "NO_PROVIDER_FOUND",
          changed_by: null,
          changed_by_role: "SYSTEM",
          note: "No eligible provider accepted the booking within the configured search radius.",
          changed_at: now,
        },
      },
    },
    {
      returnDocument: "after",
      runValidators: true,
    },
  ).lean();

  if (!updatedBooking) {
    return false;
  }

  emitToCustomer(io, customerId, "provider_search_completed", {
    bookingId: normalizeId(bookingId),
    searchId,
    status: "NO_PROVIDER_ACCEPTED",
    message:
      "No provider accepted the request within the configured search range.",
  });

  return true;
};

/* =========================================
   13. HANDLE ASSIGNED / CANCELLED BOOKING
========================================= */

const stopMatchingIfBookingChanged = async ({ bookingId, searchId }) => {
  const booking = await getCurrentBookingState(bookingId, searchId);

  if (!booking) {
    return true;
  }

  if (booking.provider_id || booking.booking_status === "CONFIRMED") {
    await Booking.updateOne(
      {
        _id: bookingId,
        "matching.search_id": searchId,
        "matching.status": "RUNNING",
      },
      {
        $set: {
          "matching.status": "ASSIGNED",
          "matching.next_round_at": null,
          "matching.completed_at": new Date(),
        },
      },
    );

    return true;
  }

  if (booking.booking_status !== "SEARCHING_PROVIDER") {
    await Booking.updateOne(
      {
        _id: bookingId,
        "matching.search_id": searchId,
        "matching.status": "RUNNING",
      },
      {
        $set: {
          "matching.status": "CANCELLED",
          "matching.next_round_at": null,
          "matching.completed_at": new Date(),
        },
      },
    );

    return true;
  }

  return false;
};

/* =========================================
   14. MAIN MATCHING WORKER
========================================= */

const runMatchingProcess = async ({
  bookingId,
  customerId,
  searchId,
  io,
  maxSearchK,
}) => {
  try {
    logMatching("MATCHING WORKER STARTED", {
      bookingId: normalizeId(bookingId),
      customerId: normalizeId(customerId),
      searchId,
      maxSearchK,
      maxSearchRadiusKm: MAX_SEARCH_RADIUS_KM,
    });

    emitToCustomer(io, customerId, "provider_search_started", {
      bookingId: normalizeId(bookingId),
      searchId,
      currentH3K: 0,
      maxSearchK,
      message: "Provider search started. Looking for nearby providers.",
    });

    for (let h3K = 1; h3K <= maxSearchK; h3K += 1) {
      const shouldStop = await stopMatchingIfBookingChanged({
        bookingId,
        searchId,
      });

      if (shouldStop) {
        logMatching("MATCHING STOPPED", {
          bookingId: normalizeId(bookingId),
          searchId,
          reason: "BOOKING_STATE_CHANGED",
        });

        return;
      }

      const progressUpdate = await updateMatchingProgress({
        bookingId,
        searchId,
        h3K,
        nextRoundAt: new Date(),
      });

      if (!progressUpdate.modifiedCount) {
        logMatchingWarning("Matching progress was not updated.", {
          bookingId: normalizeId(bookingId),
          searchId,
          h3K,
        });

        return;
      }

      emitToCustomer(io, customerId, "provider_search_progress", {
        bookingId: normalizeId(bookingId),
        searchId,
        currentH3K: h3K,
        maxSearchK,
        message: `Searching newly discovered providers in H3 ring K=${h3K}.`,
      });

      const result = await findProvidersForSearchRound({
        bookingId,
        customerId,
        h3K,
      });

      const providers = result.providers || [];

      /* ======================================
         STEP 1 - ELIGIBLE PROVIDERS
      ====================================== */

      if (!providers.length) {
        logMatching("NO ELIGIBLE PROVIDERS FOUND", {
          bookingId: normalizeId(bookingId),
          searchId,
          h3K,
          eligibleProviderCount: 0,
          message: `No eligible providers in H3 ring K=${h3K}.`,
        });

        emitToCustomer(io, customerId, "provider_search_round_empty", {
          bookingId: normalizeId(bookingId),
          searchId,
          currentH3K: h3K,
          message: `No eligible providers in H3 ring K=${h3K}. Expanding the search.`,
        });

        continue;
      }

      logMatching("ELIGIBLE PROVIDERS FOUND", {
        bookingId: normalizeId(bookingId),
        searchId,
        h3K,
        eligibleProviderCount: providers.length,
        providers: providers.map((provider) => ({
          providerId: normalizeId(provider.providerId),
          distanceKm: provider.distanceKm,
        })),
      });

      /* ======================================
         STEP 2 - CREATE BOOKING OFFERS
      ====================================== */

      const { offers, expiresAt } = await createOffersForRound({
        bookingId,
        customerId,
        searchId,
        h3K,
        providers,
      });

      const pendingOffers = offers.filter(
        (offer) => offer.offer_status === "PENDING",
      );

      if (!pendingOffers.length) {
        logMatchingWarning("No pending offers available to notify.", {
          bookingId: normalizeId(bookingId),
          searchId,
          h3K,
          persistedOfferCount: offers.length,
        });

        continue;
      }

      await updateMatchingProgress({
        bookingId,
        searchId,
        h3K,
        nextRoundAt: expiresAt,
      });

      const booking = await getCurrentBookingState(bookingId, searchId);

      if (!isMatchingActive(booking)) {
        logMatching("Matching stopped before provider notification.", {
          bookingId: normalizeId(bookingId),
          searchId,
          h3K,
        });

        return;
      }

      /* ======================================
         STEP 3 - EMIT BOOKING OFFER TO PROVIDERS
      ====================================== */

      notifyProviders({
        io,
        booking,
        searchId,
        h3K,
        providers,
        offers: pendingOffers,
        expiresAt,
      });

      notifyCustomerOfOffers({
        io,
        customerId,
        searchId,
        h3K,
        providers: providers.filter((provider) =>
          pendingOffers.some(
            (offer) =>
              normalizeId(offer.provider_id) ===
              normalizeId(provider.providerId),
          ),
        ),
        expiresAt,
      });

      logMatching("PROVIDER OFFER ROUND STARTED", {
        bookingId: normalizeId(bookingId),
        searchId,
        h3K,
        notifiedProviderCount: pendingOffers.length,
        expiresAt: expiresAt.toISOString(),
      });

      const windowCompleted = await waitForOfferWindow({
        bookingId,
        searchId,
        h3K,
        expiresAt,
      });

      if (!windowCompleted) {
        await stopMatchingIfBookingChanged({
          bookingId,
          searchId,
        });

        return;
      }

      const expiredOffers = await expirePendingOffers({
        bookingId,
        h3K,
      });

      const shouldStopAfterWindow = await stopMatchingIfBookingChanged({
        bookingId,
        searchId,
      });

      if (shouldStopAfterWindow) {
        return;
      }

      closeSearchRound({
        io,
        customerId,
        bookingId,
        searchId,
        h3K,
        expiredOffers,
      });
    }

    await completeMatching({
      io,
      bookingId,
      customerId,
      searchId,
    });

    logMatching("MATCHING PROCESS COMPLETED", {
      bookingId: normalizeId(bookingId),
      searchId,
    });
  } catch (error) {
    console.error("Provider matching process failed:", error);

    logMatchingWarning("MATCHING PROCESS FAILED", {
      bookingId: normalizeId(bookingId),
      searchId,
      error: error.message,
    });

    try {
      const failedBooking = await Booking.findOneAndUpdate(
        {
          _id: bookingId,
          "matching.search_id": searchId,
          "matching.status": "RUNNING",
        },
        {
          $set: {
            "matching.status": "FAILED",
            "matching.next_round_at": null,
            "matching.completed_at": new Date(),
            "matching.failure_reason":
              error.message?.slice(0, 500) || "UNKNOWN_MATCHING_ERROR",
          },
        },
        {
          returnDocument: "after",
        },
      ).lean();

      if (failedBooking) {
        emitToCustomer(io, customerId, "provider_search_failed", {
          bookingId: normalizeId(bookingId),
          searchId,
          message: "Provider matching failed. Please try again.",
        });
      }
    } catch (failureUpdateError) {
      console.error(
        "Could not update matching failure state:",
        failureUpdateError,
      );
    }
  }
};

/* =========================================
   15. PUBLIC START FUNCTION
========================================= */

export const startProviderMatching = async ({ bookingId, customerId, io }) => {
  if (!isValidObjectId(bookingId)) {
    throw new Error("INVALID_BOOKING_ID");
  }

  if (!isValidObjectId(customerId)) {
    throw new Error("INVALID_CUSTOMER_ID");
  }

  if (!io) {
    throw new Error("SOCKET_SERVICE_UNAVAILABLE");
  }

  const maxSearchK = calculateMaxSearchK(MAX_SEARCH_RADIUS_KM);

  if (!Number.isSafeInteger(maxSearchK) || maxSearchK < 1) {
    throw new Error("INVALID_MAX_SEARCH_K");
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

  const searchId = randomUUID();

  await acquireMatchingLock({
    bookingId,
    customerId,
    searchId,
    maxSearchK,
  });

  logMatching("MATCHING REQUEST ACCEPTED", {
    bookingId: normalizeId(bookingId),
    customerId: normalizeId(customerId),
    searchId,
    maxSearchK,
    maxSearchRadiusKm: MAX_SEARCH_RADIUS_KM,
    acceptanceWindowSeconds: OFFER_ACCEPTANCE_WINDOW_SECONDS,
  });

  setImmediate(() => {
    runMatchingProcess({
      bookingId,
      customerId,
      searchId,
      io,
      maxSearchK,
    }).catch((error) => {
      console.error("Unhandled matching worker error:", error);
    });
  });

  return {
    bookingId: normalizeId(bookingId),
    searchId,
    status: "SEARCHING",
    maxSearchK,
    maxSearchRadiusKm: MAX_SEARCH_RADIUS_KM,
    acceptanceWindowSeconds: OFFER_ACCEPTANCE_WINDOW_SECONDS,
  };
};
