import mongoose from "mongoose";

import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";

import { validateH3Index } from "../../services/h3.service.js";

// Keep this aligned with provider matching and location-update rules.
const LOCATION_FRESHNESS_MS = 60 * 1000;

// -------------------------
// CUSTOM ERRORS

class OfferAcceptanceError extends Error {
  constructor(code, message, statusCode = 409) {
    super(message);
    this.name = "OfferAcceptanceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

class OfferRejectionError extends Error {
  constructor(code, message, statusCode = 409) {
    super(message);
    this.name = "OfferRejectionError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

// ---------------
// COMMON HELPERS

const isValidCoordinates = (location) => {
  const coordinates = location?.coordinates;

  return (
    location?.type === "Point" &&
    Array.isArray(coordinates) &&
    coordinates.length === 2 &&
    Number.isFinite(coordinates[0]) &&
    Number.isFinite(coordinates[1]) &&
    coordinates[0] >= -180 &&
    coordinates[0] <= 180 &&
    coordinates[1] >= -90 &&
    coordinates[1] <= 90
  );
};

const isFreshLocation = (updatedAt, now) => {
  if (!updatedAt) return false;

  const timestamp = new Date(updatedAt).getTime();

  if (!Number.isFinite(timestamp)) return false;

  const age = now.getTime() - timestamp;

  return age >= 0 && age <= LOCATION_FRESHNESS_MS;
};

const emptyOffersResponse = (res, page, limit, code, message) => {
  return res.status(200).json({
    success: true,
    code,
    message,
    data: [],
    pagination: {
      total: 0,
      page,
      limit,
      total_pages: 0,
    },
  });
};

export const getProviderBookingOffers = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isObjectIdOrHexString(providerId)) {
      return res.status(401).json({
        success: false,
        code: "INVALID_AUTH_SESSION",
        message: "A valid provider authentication is required.",
      });
    }

    const { page = "1", limit = "10" } = req.query;
    const isValidPositiveInteger = (value) =>
      typeof value === "string" &&
      /^[1-9]\d*$/.test(value) &&
      Number.isSafeInteger(Number(value));

    if (!isValidPositiveInteger(page) || !isValidPositiveInteger(limit)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message: "Page and limit must be positive integers.",
      });
    }

    const pageNumber = Number(page);
    const limitNumber = Number(limit);

    if (limitNumber > 100) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION_LIMIT",
        message: "Limit cannot exceed 100.",
      });
    }

    const skip = (pageNumber - 1) * limitNumber;

    if (!Number.isSafeInteger(skip)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message: "Pagination values are too large.",
      });
    }

    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select(
        [
          "is_online",
          "is_accepting_bookings",
          "active_booking_id",
          "approval.status",
          "kyc.status",
          "current_location",
          "current_h3_index",
          "location_updated_at",
        ].join(" "),
      )
      .lean();

    if (!providerProfile) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // -----------------------------------------------
    // AVAILABILITY VALIDATION
    // -----------------------------------------------

    if (
      providerProfile.is_online !== true ||
      providerProfile.is_accepting_bookings !== true ||
      providerProfile.active_booking_id
    ) {
      return emptyOffersResponse(
        res,
        pageNumber,
        limitNumber,
        "PROVIDER_NOT_AVAILABLE",
        "You are currently not available to accept new booking offers.",
      );
    }

    if (
      providerProfile.approval?.status !== "APPROVED" ||
      providerProfile.kyc?.status !== "APPROVED"
    ) {
      return emptyOffersResponse(
        res,
        pageNumber,
        limitNumber,
        "PROVIDER_VERIFICATION_INCOMPLETE",
        "Your provider verification is not currently approved.",
      );
    }

    // --------------------
    // LOCATION VALIDATION

    if (
      !isValidCoordinates(providerProfile.current_location) ||
      !validateH3Index(providerProfile.current_h3_index)
    ) {
      return emptyOffersResponse(
        res,
        pageNumber,
        limitNumber,
        "PROVIDER_LOCATION_INVALID",
        "Please refresh your location to receive booking offers.",
      );
    }

    const now = new Date();

    if (!isFreshLocation(providerProfile.location_updated_at, now)) {
      return emptyOffersResponse(
        res,
        pageNumber,
        limitNumber,
        "PROVIDER_LOCATION_STALE",
        "Your location is outdated. Please refresh your location.",
      );
    }

    // -----------------------------------------------
    // FETCH ACTIVE OFFERS
    // -----------------------------------------------

    const results = await BookingOffer.aggregate([
      {
        $match: {
          provider_id: new mongoose.Types.ObjectId(providerId),
          offer_status: "PENDING",
          expires_at: { $gt: now },
        },
      },

      {
        $sort: {
          offered_at: -1,
          _id: -1,
        },
      },

      {
        $lookup: {
          from: Booking.collection.name,

          let: {
            bookingId: "$booking_id",
          },

          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$_id", "$$bookingId"] },
                    {
                      $eq: ["$booking_status", "SEARCHING_PROVIDER"],
                    },
                    {
                      $eq: [{ $ifNull: ["$provider_id", null] }, null],
                    },
                    {
                      $in: ["$booking_type", ["INSTANT", "SCHEDULED"]],
                    },
                  ],
                },
              },
            },

            {
              $project: {
                booking_number: 1,
                customer_id: 1,
                service_snapshot: 1,
                sub_service_snapshot: 1,
                address_snapshot: 1,
                booking_type: 1,
                scheduled_at: 1,
                timezone: 1,
                pricing: 1,
                special_instructions: 1,
              },
            },
          ],

          as: "booking",
        },
      },

      {
        $unwind: "$booking",
      },

      {
        $facet: {
          metadata: [
            {
              $count: "total",
            },
          ],

          offers: [
            {
              $skip: skip,
            },

            {
              $limit: limitNumber,
            },

            // CUSTOMER DETAILS LOOKUP
            {
              $lookup: {
                from: User.collection.name,

                let: {
                  customerId: "$booking.customer_id",
                },

                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $eq: ["$_id", "$$customerId"],
                      },

                      user_type: "CUSTOMER",
                    },
                  },

                  {
                    $project: {
                      _id: 1,
                      name: 1,
                      profile_image: 1,
                    },
                  },
                ],

                as: "customer",
              },
            },

            {
              $unwind: {
                path: "$customer",
                preserveNullAndEmptyArrays: true,
              },
            },

            // FINAL OFFER RESPONSE
            {
              $project: {
                _id: 0,

                offer_id: "$_id",
                booking_id: "$booking._id",
                booking_number: "$booking.booking_number",

                customer: {
                  customer_id: "$customer._id",

                  name: {
                    $ifNull: ["$customer.name", "Customer"],
                  },

                  profile_image: {
                    $ifNull: ["$customer.profile_image", null],
                  },
                },

                service: {
                  category_name: {
                    $ifNull: ["$booking.service_snapshot.category_name", null],
                  },

                  service_name: {
                    $ifNull: ["$booking.service_snapshot.service_name", null],
                  },

                  subservice_name: {
                    $ifNull: [
                      "$booking.sub_service_snapshot.subservice_name",
                      null,
                    ],
                  },

                  estimated_duration_minutes: {
                    $ifNull: [
                      "$booking.sub_service_snapshot.estimated_duration_minutes",
                      "$booking.service_snapshot.estimated_duration_minutes",
                    ],
                  },
                },

                address: {
                  label: "$booking.address_snapshot.label",
                  recipient_name: "$booking.address_snapshot.recipient_name",
                  address_line1: "$booking.address_snapshot.address_line1",
                  address_line2: "$booking.address_snapshot.address_line2",
                  landmark: "$booking.address_snapshot.landmark",
                  city: "$booking.address_snapshot.city",
                  state: "$booking.address_snapshot.state",
                  postal_code: "$booking.address_snapshot.postal_code",
                  post_office: "$booking.address_snapshot.post_office",
                  latitude: "$booking.address_snapshot.latitude",
                  longitude: "$booking.address_snapshot.longitude",
                },

                distance_km: {
                  $round: [
                    {
                      $divide: ["$distance_meters", 1000],
                    },
                    2,
                  ],
                },

                booking_type: "$booking.booking_type",
                scheduled_at: "$booking.scheduled_at",
                timezone: "$booking.timezone",

                special_instructions: {
                  $ifNull: ["$booking.special_instructions", null],
                },

                total_amount_paise: {
                  $ifNull: ["$booking.pricing.total_amount", null],
                },

                total_amount: {
                  $cond: [
                    {
                      $isNumber: "$booking.pricing.total_amount",
                    },

                    {
                      $divide: ["$booking.pricing.total_amount", 100],
                    },

                    null,
                  ],
                },

                provider_earning_paise: {
                  $ifNull: ["$booking.pricing.provider_earning", null],
                },

                provider_earning: {
                  $cond: [
                    {
                      $isNumber: "$booking.pricing.provider_earning",
                    },

                    {
                      $divide: ["$booking.pricing.provider_earning", 100],
                    },

                    null,
                  ],
                },

                currency: {
                  $ifNull: ["$booking.pricing.currency", "INR"],
                },

                search_round: 1,
                h3_k: 1,
                offered_at: 1,
                expires_at: 1,
              },
            },
          ],
        },
      },
    ]);

    const totalOffers = results[0]?.metadata[0]?.total ?? 0;

    const offers = results[0]?.offers ?? [];

    return res.status(200).json({
      success: true,

      code: "PROVIDER_BOOKING_OFFERS_FETCHED",

      message:
        totalOffers > 0
          ? "Booking offers fetched successfully."
          : "No active booking offers found.",

      data: offers,

      pagination: {
        total: totalOffers,
        page: pageNumber,
        limit: limitNumber,
        total_pages: Math.ceil(totalOffers / limitNumber),
      },
    });
  } catch (error) {
    console.error("Get Provider Booking Offers Error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_BOOKING_OFFERS_FETCH_FAILED",
      message: "Unable to fetch provider booking offers.",
    });
  }
};

// ==================================================
// 2. ACCEPT PROVIDER BOOKING OFFER
// ==================================================

export const acceptProviderBookingOffer = async (req, res) => {
  const providerId = req.user?.id;
  const { offerId } = req.params;

  if (!providerId || !mongoose.isObjectIdOrHexString(providerId)) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "A valid provider authentication is required.",
    });
  }

  if (!offerId || !mongoose.isObjectIdOrHexString(offerId)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_OFFER_ID",
      message: "A valid booking offer ID is required.",
    });
  }

  let session;

  let acceptedBooking = null;
  let acceptedOffer = null;
  let cancelledOffers = [];

  try {
    const providerObjectId = new mongoose.Types.ObjectId(providerId);

    const offerObjectId = new mongoose.Types.ObjectId(offerId);

    session = await mongoose.startSession();

    await session.withTransaction(async () => {
      // Reset values if MongoDB retries the transaction callback.
      acceptedBooking = null;
      acceptedOffer = null;
      cancelledOffers = [];

      const now = new Date();

      const locationCutoff = new Date(now.getTime() - LOCATION_FRESHNESS_MS);

      // ---------------------------------------------
      // VERIFY PROVIDER ACCOUNT
      // ---------------------------------------------

      const activeUser = await User.findOne({
        _id: providerObjectId,
        user_type: "PROVIDER",
        account_status: "ACTIVE",
      })
        .select("_id")
        .session(session)
        .lean();

      if (!activeUser) {
        throw new OfferAcceptanceError(
          "PROVIDER_ACCOUNT_UNAVAILABLE",
          "Your provider account is unavailable or inactive.",
          403,
        );
      }

      // ---------------------------------------------
      // VERIFY OFFER OWNERSHIP AND AVAILABILITY
      // ---------------------------------------------

      const existingOffer = await BookingOffer.findOne({
        _id: offerObjectId,
        provider_id: providerObjectId,
        offer_status: "PENDING",
        expires_at: { $gt: now },
      })
        .session(session)
        .lean();

      if (!existingOffer) {
        throw new OfferAcceptanceError(
          "OFFER_NOT_AVAILABLE",
          "This offer is expired, already responded to, or does not belong to you.",
          409,
        );
      }

      // ---------------------------------------------
      // VERIFY BOOKING
      // ---------------------------------------------

      const booking = await Booking.findOne({
        _id: existingOffer.booking_id,
        booking_status: "SEARCHING_PROVIDER",
        provider_id: null,
        booking_type: {
          $in: ["INSTANT", "SCHEDULED"],
        },
      })
        .session(session)
        .lean();

      if (!booking) {
        throw new OfferAcceptanceError(
          "BOOKING_NO_LONGER_AVAILABLE",
          "This booking is no longer available for acceptance.",
          409,
        );
      }

      // ---------------------------------------------
      // VERIFY PROVIDER PROFILE AND ELIGIBILITY
      // ---------------------------------------------

      const providerProfile = await ProviderProfile.findOne({
        userId: providerObjectId,
      })
        .session(session)
        .lean();

      if (!providerProfile) {
        throw new OfferAcceptanceError(
          "PROVIDER_PROFILE_NOT_FOUND",
          "Provider profile not found.",
          404,
        );
      }

      if (
        providerProfile.approval?.status !== "APPROVED" ||
        providerProfile.kyc?.status !== "APPROVED"
      ) {
        throw new OfferAcceptanceError(
          "PROVIDER_VERIFICATION_INCOMPLETE",
          "Your provider verification is not approved.",
          403,
        );
      }

      if (
        providerProfile.is_online !== true ||
        providerProfile.is_accepting_bookings !== true ||
        providerProfile.active_booking_id
      ) {
        throw new OfferAcceptanceError(
          "PROVIDER_NOT_AVAILABLE",
          "You are no longer available to accept bookings.",
          409,
        );
      }

      // Provider must be registered for this service.
      const hasService =
        Array.isArray(providerProfile.service_ids) &&
        providerProfile.service_ids.some(
          (id) => id.toString() === booking.service_id?.toString(),
        );

      if (!hasService) {
        throw new OfferAcceptanceError(
          "PROVIDER_SERVICE_NOT_ELIGIBLE",
          "You are not eligible for this service.",
          403,
        );
      }

      // Provider must be registered for this sub-service.
      const hasSubService =
        Array.isArray(providerProfile.sub_service_ids) &&
        providerProfile.sub_service_ids.some(
          (id) => id.toString() === booking.sub_service_id?.toString(),
        );

      if (!hasSubService) {
        throw new OfferAcceptanceError(
          "PROVIDER_SUB_SERVICE_NOT_ELIGIBLE",
          "You are not eligible for this sub-service.",
          403,
        );
      }

      // Verify service area. City and pincode must belong
      // to the same service-area entry.
      const bookingCityId = booking.address_snapshot?.city_id;

      const bookingPincodeId = booking.address_snapshot?.pincode_id;

      const hasServiceArea =
        Array.isArray(providerProfile.service_areas) &&
        providerProfile.service_areas.some((area) => {
          const sameCity =
            area.city_id?.toString() === bookingCityId?.toString();

          const hasPincode =
            Array.isArray(area.pincode_ids) &&
            area.pincode_ids.some(
              (id) => id.toString() === bookingPincodeId?.toString(),
            );

          return sameCity && hasPincode;
        });

      if (!hasServiceArea) {
        throw new OfferAcceptanceError(
          "PROVIDER_SERVICE_AREA_NOT_ELIGIBLE",
          "This booking is outside your registered service area.",
          403,
        );
      }

      // ---------------------------------------------
      // VERIFY PROVIDER LOCATION
      // ---------------------------------------------

      if (!isValidCoordinates(providerProfile.current_location)) {
        throw new OfferAcceptanceError(
          "PROVIDER_LOCATION_INVALID",
          "Your current location is invalid. Please refresh your location.",
          409,
        );
      }

      if (!validateH3Index(providerProfile.current_h3_index)) {
        throw new OfferAcceptanceError(
          "PROVIDER_H3_INDEX_INVALID",
          "Your location index is invalid. Please refresh your location.",
          409,
        );
      }

      if (!isFreshLocation(providerProfile.location_updated_at, now)) {
        throw new OfferAcceptanceError(
          "PROVIDER_LOCATION_STALE",
          "Your location is outdated. Please refresh your location.",
          409,
        );
      }

      // ---------------------------------------------
      // CLAIM OFFER ATOMICALLY
      // ---------------------------------------------

      const claimedOffer = await BookingOffer.findOneAndUpdate(
        {
          _id: offerObjectId,
          provider_id: providerObjectId,
          offer_status: "PENDING",
          expires_at: { $gt: now },
        },

        {
          $set: {
            offer_status: "ACCEPTED",
            responded_at: now,
          },
        },

        {
          returnDocument: "after",
          session,
        },
      );

      if (!claimedOffer) {
        throw new OfferAcceptanceError(
          "OFFER_NO_LONGER_AVAILABLE",
          "This offer has already been responded to or has expired.",
          409,
        );
      }

      // ---------------------------------------------
      // RESERVE PROVIDER ATOMICALLY
      // ---------------------------------------------

      const updatedProvider = await ProviderProfile.findOneAndUpdate(
        {
          _id: providerProfile._id,
          userId: providerObjectId,

          "approval.status": "APPROVED",
          "kyc.status": "APPROVED",

          is_online: true,
          is_accepting_bookings: true,

          active_booking_id: null,

          // Ensure the location has not changed between
          // validation and reservation.
          location_updated_at: {
            $gte: locationCutoff,
            $lte: now,
            $eq: providerProfile.location_updated_at,
          },

          "current_location.type": "Point",

          current_h3_index: providerProfile.current_h3_index,

          service_ids: booking.service_id,

          sub_service_ids: booking.sub_service_id,

          service_areas: {
            $elemMatch: {
              city_id: bookingCityId,
              pincode_ids: bookingPincodeId,
            },
          },
        },

        {
          $set: {
            active_booking_id: claimedOffer.booking_id,
            is_accepting_bookings: false,
          },
        },

        {
          returnDocument: "after",
          session,
        },
      )
        .select("_id userId active_booking_id is_online is_accepting_bookings")
        .lean();

      if (!updatedProvider) {
        throw new OfferAcceptanceError(
          "PROVIDER_NOT_AVAILABLE",
          "Your availability or eligibility changed. Please refresh and try again.",
          409,
        );
      }

      // ---------------------------------------------
      // ASSIGN BOOKING ATOMICALLY
      // ---------------------------------------------

      const updatedBooking = await Booking.findOneAndUpdate(
        {
          _id: claimedOffer.booking_id,
          booking_status: "SEARCHING_PROVIDER",
          provider_id: null,
          booking_type: {
            $in: ["INSTANT", "SCHEDULED"],
          },
        },

        {
          $set: {
            provider_id: providerObjectId,
            booking_status: "CONFIRMED",
            confirmed_at: now,
            updated_by: providerObjectId,

            "matching.status": "ASSIGNED",
            "matching.completed_at": now,
            "matching.next_round_at": null,
            "matching.failure_reason": null,
          },

          $push: {
            assignment_history: {
              provider_id: providerObjectId,
              offer_id: claimedOffer._id,
              action: "ACCEPTED",
              reason: "Provider accepted the booking offer.",
              action_at: now,
            },

            status_history: {
              status: "CONFIRMED",
              changed_by: providerObjectId,
              changed_by_role: "PROVIDER",
              note: "Provider accepted the booking offer.",
              changed_at: now,
            },
          },
        },

        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      ).lean();

      if (!updatedBooking) {
        throw new OfferAcceptanceError(
          "BOOKING_NO_LONGER_AVAILABLE",
          "This booking has already been assigned or is no longer available.",
          409,
        );
      }

      // ---------------------------------------------
      // CANCEL COMPETING OFFERS
      // ---------------------------------------------

      const competingOffers = await BookingOffer.find({
        booking_id: claimedOffer.booking_id,
        _id: { $ne: claimedOffer._id },
        offer_status: "PENDING",
      })
        .select("_id provider_id")
        .session(session)
        .lean();

      cancelledOffers = competingOffers.map((offer) => ({
        offerId: offer._id,
        providerId: offer.provider_id.toString(),
      }));

      await BookingOffer.updateMany(
        {
          booking_id: claimedOffer.booking_id,
          _id: { $ne: claimedOffer._id },
          offer_status: "PENDING",
        },

        {
          $set: {
            offer_status: "CANCELLED",
            cancellation_reason: "BOOKING_ASSIGNED_TO_ANOTHER_PROVIDER",
            responded_at: now,
          },
        },

        {
          session,
        },
      );

      acceptedBooking = updatedBooking;
      acceptedOffer = claimedOffer;
    });

    // -----------------------------------------------
    // TRANSACTION COMMITTED
    // SOCKET NOTIFICATIONS
    // -----------------------------------------------

    const io = req.app.get("io");

    if (io) {
      try {
        io.to(`customer_${acceptedBooking.customer_id}`).emit(
          "booking_assigned",
          {
            bookingId: acceptedBooking._id,
            bookingNumber: acceptedBooking.booking_number,
            providerId,
            bookingStatus: acceptedBooking.booking_status,
          },
        );

        io.to(`provider:${providerId}`).emit("booking_offer_accepted", {
          offerId: acceptedOffer._id,
          bookingId: acceptedBooking._id,
          bookingNumber: acceptedBooking.booking_number,
          bookingStatus: acceptedBooking.booking_status,
        });

        for (const competingOffer of cancelledOffers) {
          io.to(`provider:${competingOffer.providerId}`).emit(
            "booking_offer_closed",
            {
              offerId: competingOffer.offerId,
              bookingId: acceptedBooking._id,
              reason: "BOOKING_ASSIGNED_TO_ANOTHER_PROVIDER",
            },
          );
        }
      } catch (socketError) {
        // Database assignment has already committed.
        console.error(
          "Booking acceptance socket notification error:",
          socketError,
        );
      }
    }

    return res.status(200).json({
      success: true,
      code: "BOOKING_OFFER_ACCEPTED",
      message: "Booking offer accepted successfully.",

      data: {
        offer_id: acceptedOffer._id,
        booking_id: acceptedBooking._id,
        booking_number: acceptedBooking.booking_number,
        booking_status: acceptedBooking.booking_status,
        provider_id: acceptedBooking.provider_id,
        confirmed_at: acceptedBooking.confirmed_at,

        is_online: true,
        is_accepting_bookings: false,
        has_active_booking: true,
      },
    });
  } catch (error) {
    if (error instanceof OfferAcceptanceError) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    console.error("Error accepting booking offer:", error);

    return res.status(500).json({
      success: false,
      code: "BOOKING_OFFER_ACCEPT_FAILED",
      message: "Unable to accept this booking offer.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

// ==================================================
// 3. REJECT PROVIDER BOOKING OFFER
// ==================================================

export const rejectProviderBookingOffer = async (req, res) => {
  const providerId = req.user?.id;
  const { offerId } = req.params;

  if (!providerId || !mongoose.isObjectIdOrHexString(providerId)) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "Valid provider authentication is required.",
    });
  }

  if (!offerId || !mongoose.isObjectIdOrHexString(offerId)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_OFFER_ID",
      message: "A valid booking offer ID is required.",
    });
  }

  // -----------------------------------------------
  // REQUEST BODY VALIDATION
  // -----------------------------------------------

  const body = req.body;

  if (
    body !== undefined &&
    (body === null || typeof body !== "object" || Array.isArray(body))
  ) {
    return res.status(400).json({
      success: false,
      code: "INVALID_REQUEST_BODY",
      message: "Request body must be a valid JSON object.",
    });
  }

  const requestBody = body ?? {};

  const allowedFields = ["rejection_reason"];

  const unexpectedFields = Object.keys(requestBody).filter(
    (key) => !allowedFields.includes(key),
  );

  if (unexpectedFields.length > 0) {
    return res.status(400).json({
      success: false,
      code: "INVALID_REQUEST_BODY",
      message: "Only rejection_reason is allowed.",
      unexpected_fields: unexpectedFields,
    });
  }

  let rejectionReason = null;

  if (Object.prototype.hasOwnProperty.call(requestBody, "rejection_reason")) {
    if (typeof requestBody.rejection_reason !== "string") {
      return res.status(400).json({
        success: false,
        code: "INVALID_REJECTION_REASON",
        message: "Rejection reason must be a string.",
      });
    }

    rejectionReason = requestBody.rejection_reason.trim();

    if (rejectionReason.length > 500) {
      return res.status(400).json({
        success: false,
        code: "REJECTION_REASON_TOO_LONG",
        message: "Rejection reason cannot exceed 500 characters.",
      });
    }

    rejectionReason = rejectionReason || null;
  }

  let session;
  let rejectedOffer = null;

  try {
    const providerObjectId = new mongoose.Types.ObjectId(providerId);

    const offerObjectId = new mongoose.Types.ObjectId(offerId);

    session = await mongoose.startSession();

    await session.withTransaction(async () => {
      rejectedOffer = null;

      const now = new Date();

      // ---------------------------------------------
      // FIND OFFER BELONGING TO THIS PROVIDER
      // ---------------------------------------------

      const existingOffer = await BookingOffer.findOne({
        _id: offerObjectId,
        provider_id: providerObjectId,
      })
        .select("_id booking_id provider_id offer_status expires_at")
        .session(session)
        .lean();

      if (!existingOffer) {
        throw new OfferRejectionError(
          "OFFER_NOT_FOUND",
          "Booking offer not found or does not belong to you.",
          404,
        );
      }

      if (existingOffer.offer_status !== "PENDING") {
        throw new OfferRejectionError(
          "OFFER_ALREADY_RESPONDED",
          `This offer is already ${existingOffer.offer_status.toLowerCase()}.`,
          409,
        );
      }

      // ---------------------------------------------
      // VERIFY EXPIRY
      // ---------------------------------------------

      if (
        !(existingOffer.expires_at instanceof Date) ||
        Number.isNaN(existingOffer.expires_at.getTime())
      ) {
        throw new OfferRejectionError(
          "INVALID_OFFER_EXPIRY",
          "The booking offer has an invalid expiry time.",
          409,
        );
      }

      if (existingOffer.expires_at <= now) {
        throw new OfferRejectionError(
          "OFFER_EXPIRED",
          "This booking offer has expired and cannot be rejected.",
          409,
        );
      }

      // ---------------------------------------------
      // VERIFY BOOKING
      // ---------------------------------------------

      const booking = await Booking.findOne({
        _id: existingOffer.booking_id,
        booking_status: "SEARCHING_PROVIDER",
        provider_id: null,
        booking_type: {
          $in: ["INSTANT", "SCHEDULED"],
        },
      })
        .select("_id booking_status booking_type")
        .session(session)
        .lean();

      if (!booking) {
        throw new OfferRejectionError(
          "BOOKING_NO_LONGER_AVAILABLE",
          "This booking is no longer available for provider responses.",
          409,
        );
      }

      // ---------------------------------------------
      // ATOMICALLY REJECT OFFER
      // ---------------------------------------------

      const responseAt = new Date();

      const updatedOffer = await BookingOffer.findOneAndUpdate(
        {
          _id: offerObjectId,
          provider_id: providerObjectId,
          booking_id: existingOffer.booking_id,
          offer_status: "PENDING",
          expires_at: { $gt: responseAt },
        },

        {
          $set: {
            offer_status: "REJECTED",
            responded_at: responseAt,
            rejection_reason: rejectionReason,
          },
        },

        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      )
        .select(
          "_id booking_id provider_id offer_status rejection_reason responded_at",
        )
        .lean();

      if (!updatedOffer) {
        throw new OfferRejectionError(
          "OFFER_NO_LONGER_AVAILABLE",
          "This offer has expired or has already been responded to.",
          409,
        );
      }

      rejectedOffer = updatedOffer;
    });

    return res.status(200).json({
      success: true,
      code: "BOOKING_OFFER_REJECTED",
      message: "Booking offer rejected successfully.",

      data: {
        offer_id: rejectedOffer._id,
        booking_id: rejectedOffer.booking_id,
        offer_status: rejectedOffer.offer_status,
        rejection_reason: rejectedOffer.rejection_reason,
        responded_at: rejectedOffer.responded_at,
      },
    });
  } catch (error) {
    if (error instanceof OfferRejectionError) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    console.error("Error rejecting provider booking offer:", error);

    return res.status(500).json({
      success: false,
      code: "BOOKING_OFFER_REJECT_FAILED",
      message: "Unable to reject this booking offer.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};
