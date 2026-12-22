import mongoose from "mongoose";
import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import User from "../../models/User.js";

export const getProviderBookingOffers = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "A valid provider authentication is required.",
      });
    }

    const { page = "1", limit = "10" } = req.query;
    const pageNumber = Number(page);
    const limitNumber = Number(limit);

    if (
      typeof page !== "string" ||
      typeof limit !== "string" ||
      !Number.isSafeInteger(pageNumber) ||
      pageNumber < 1 ||
      !Number.isSafeInteger(limitNumber) ||
      limitNumber < 1 ||
      limitNumber > 100
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message:
          "Page must be a positive integer and limit must be between 1 and 100.",
      });
    }

    const skip = (pageNumber - 1) * limitNumber;

    if (!Number.isSafeInteger(skip)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message: "Invalid pagination values.",
      });
    }

    // STEP 1: Verify provider profile and availability.

    const providerProfile = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select("is_online is_accepting_bookings active_booking_id")
      .lean();

    if (!providerProfile) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    if (
      providerProfile.is_online !== true ||
      providerProfile.is_accepting_bookings !== true ||
      providerProfile.active_booking_id
    ) {
      return res.status(200).json({
        success: true,
        code: "PROVIDER_NOT_AVAILABLE",
        message:
          "You are currently not available to accept new booking offers.",
        data: [],
        pagination: {
          total: 0,
          page: pageNumber,
          limit: limitNumber,
          total_pages: 0,
        },
      });
    }

    // STEP 2: Current server time.

    const now = new Date();

    // STEP 3: Find pending offers and verify their bookings.

    const results = await BookingOffer.aggregate([
      {
        $match: {
          provider_id: new mongoose.Types.ObjectId(providerId),
          offer_status: "PENDING",
          expires_at: { $gt: now },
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
                    { $eq: ["$booking_status", "SEARCHING_PROVIDER"] },
                    {
                      $eq: [{ $ifNull: ["$provider_id", null] }, null],
                    },
                  ],
                },
              },
            },
            {
              $project: {
                booking_number: 1,
                service_snapshot: 1,
                sub_service_snapshot: 1,
                booking_type: 1,
                scheduled_at: 1,
                timezone: 1,
                pricing: 1,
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
        $sort: {
          offered_at: -1,
          _id: -1,
        },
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
            {
              $project: {
                _id: 0,

                offer_id: "$_id",
                booking_id: "$booking._id",
                booking_number: "$booking.booking_number",

                service_name: {
                  $ifNull: ["$booking.service_snapshot.service_name", null],
                },

                subservice_name: {
                  $ifNull: [
                    "$booking.sub_service_snapshot.subservice_name",
                    null,
                  ],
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

                estimated_amount: {
                  $ifNull: ["$booking.pricing.total_amount", null],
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

    // STEP 4: Extract results.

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
    console.error("Get provider booking offers error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_BOOKING_OFFERS_FETCH_FAILED",
      message: "Unable to fetch provider booking offers.",
    });
  }
};

const LOCATION_FRESHNESS_MS = 60 * 1000;

class OfferAcceptanceError extends Error {
  constructor(code, message, statusCode = 409) {
    super(message);

    this.name = "OfferAcceptanceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const acceptProviderBookingOffer = async (req, res) => {
  const providerId = req.user?.id;
  const { offerId } = req.params;

  if (!providerId || !mongoose.isValidObjectId(providerId)) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "A valid provider authentication is required.",
    });
  }

  if (!offerId || !mongoose.isValidObjectId(offerId)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_OFFER_ID",
      message: "A valid booking offer ID is required.",
    });
  }

  let session;

  let acceptedBooking = null;
  let acceptedOffer = null;
  let cancelledProviderIds = [];

  try {
    session = await mongoose.startSession();

    await session.withTransaction(async () => {
      // Reset values in case MongoDB retries this transaction callback.

      acceptedBooking = null;
      acceptedOffer = null;
      cancelledProviderIds = [];

      const now = new Date();

      const locationCutoff = new Date(now.getTime() - LOCATION_FRESHNESS_MS);

      const activeUser = await User.findOne({
        _id: providerId,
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

      // STEP 5: Atomically claim provider's pending offer.

      const claimOffer = await BookingOffer.findOneAndUpdate(
        {
          _id: offerId,
          provider_id: providerId,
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

      if (!claimOffer) {
        throw new OfferAcceptanceError(
          "OFFER_NOT_AVAILABLE",
          "This offer is expired, already responded to, or does not belong to you.",
          409,
        );
      }

      // STEP 6: Reserve provider atomically.
      // Provider must have fresh live GPS location.

      const updatedProvider = await ProviderProfile.findOneAndUpdate(
        {
          userId: providerId,

          "approval.status": "APPROVED",
          "kyc.status": "APPROVED",

          is_online: true,
          is_accepting_bookings: true,

          active_booking_id: null,

          location_updated_at: {
            $gte: locationCutoff,
            $lte: now,
          },

          "current_location.type": "Point",

          current_h3_index: {
            $type: "string",
            $ne: "",
          },
        },
        {
          $set: {
            active_booking_id: claimOffer.booking_id,
            is_accepting_bookings: false,
          },
        },
        {
          returnDocument : 'after',
          session,
        },
      )
        .select("_id userId active_booking_id is_online is_accepting_bookings")
        .lean();

      if (!updatedProvider) {
        throw new OfferAcceptanceError(
          "PROVIDER_NOT_AVAILABLE",
          "You are no longer eligible to accept this booking. Please refresh your availability and location.",
          409,
        );
      }

      // STEP 7: Assign booking to this provider.
      // Only one provider can assign a SEARCHING_PROVIDER booking.

      const updatedBooking = await Booking.findOneAndUpdate(
        {
          _id: claimOffer.booking_id,
          booking_status: "SEARCHING_PROVIDER",
          provider_id: null,
          booking_type: "INSTANT",
        },
        {
          $set: {
            provider_id: providerId,
            booking_status: "CONFIRMED",
            confirmed_at: now,

            // Existing field in your Booking schema.
            updated_by: providerId,

            "matching.status": "ASSIGNED",
            "matching.completed_at": now,
            "matching.next_round_at": null,
            "matching.failure_reason": null,
          },

          $push: {
            assignment_history: {
              provider_id: providerId,
              offer_id: claimOffer._id,
              action: "ACCEPTED",
              reason: "Provider accepted the booking offer.",
              action_at: now,
            },

            status_history: {
              status: "CONFIRMED",
              changed_by: providerId,
              changed_by_role: "PROVIDER",
              note: "Provider accepted the booking offer.",
              changed_at: now,
            },
          },
        },
        {
          returnDocument : "after",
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

      // STEP 8: Find other providers who received this booking offer.

      const competingOffers = await BookingOffer.find({
        booking_id: claimOffer.booking_id,
        _id: { $ne: claimOffer._id },
        offer_status: "PENDING",
      })
        .select("provider_id")
        .session(session)
        .lean();

      cancelledProviderIds = competingOffers.map((offer) =>
        offer.provider_id.toString(),
      );

      // STEP 9: Cancel all competing pending offers.

      await BookingOffer.updateMany(
        {
          booking_id: claimOffer.booking_id,
          _id: { $ne: claimOffer._id },
          offer_status: "PENDING",
        },
        {
          $set: {
            offer_status: "CANCELLED",
            cancellation_reason: "BOOKING_ASSIGNED_TO_ANOTHER_PROVIDER",
          },
        },
        {
          session,
        },
      );

      // Save transaction results for use after commit.

      acceptedBooking = updatedBooking;
      acceptedOffer = claimOffer;
    });

    // STEP 10: Transaction committed successfully.
    // Send Socket.IO events only after successful commit.

    const io = req.app.get("io");

    if (io) {
      try {
        // Notify customer that provider has been assigned.

        io.to(`customer_${acceptedBooking.customer_id}`).emit(
          "booking_assigned",
          {
            bookingId: acceptedBooking._id,
            bookingNumber: acceptedBooking.booking_number,
            providerId,
            bookingStatus: acceptedBooking.booking_status,
          },
        );

        // Notify winning provider.

        io.to(`provider:${providerId}`).emit("booking_offer_accepted", {
          offerId: acceptedOffer._id,
          bookingId: acceptedBooking._id,
          bookingNumber: acceptedBooking.booking_number,
          bookingStatus: acceptedBooking.booking_status,
        });

        // Notify providers whose offers were cancelled.

        for (const competingProviderId of cancelledProviderIds) {
          io.to(`provider:${competingProviderId}`).emit(
            "booking_offer_closed",
            {
              bookingId: acceptedBooking._id,
              reason: "BOOKING_ASSIGNED_TO_ANOTHER_PROVIDER",
            },
          );
        }
      } catch (socketError) {
        // Database assignment has already committed.
        // Do not report failure because of a socket notification error.

        console.error(
          "Booking acceptance socket notification error:",
          socketError.message,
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


export const rejectProviderBookingOffer = async (req, res) => {
  const providerId = req.user?.id;
  const { offerId } = req.params;

  if (!providerId || !mongoose.isValidObjectId(providerId)) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "A valid provider authentication is required.",
    });
  }

  if (!offerId || !mongoose.isValidObjectId(offerId)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_OFFER_ID",
      message: "A valid booking offer ID is required.",
    });
  }


  const body = req.body ?? {};
  if (
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => key !== "rejection_reason")
  ) {
    return res.status(400).json({
      success: false,
      code: "INVALID_REQUEST_BODY",
      message: "Only rejection_reason is allowed in the request body.",
    });
  }

  let rejectionReason = null;

  if (Object.hasOwn(body, "rejection_reason")) {
    if (typeof body.rejection_reason !== "string") {
      return res.status(400).json({
        success: false,
        code: "INVALID_REJECTION_REASON",
        message: "Rejection reason must be a string.",
      });
    }

    rejectionReason = body.rejection_reason.trim() || null;

    if (rejectionReason && rejectionReason.length > 500) {
      return res.status(400).json({
        success: false,
        code: "REJECTION_REASON_TOO_LONG",
        message: "Rejection reason cannot exceed 500 characters.",
      });
    }
  }

  let session;
  let rejectedOffer = null;

  try {
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      rejectedOffer = null;

      const now = new Date();

      // STEP 5::: Find offer belonging to this provider.

      const existingOffer = await BookingOffer.findOne({
        _id: offerId,
        provider_id: providerId,
      })
        .session(session)
        .lean();

      if (!existingOffer) {
        throw new OfferRejectionError(
          "OFFER_NOT_FOUND",
          "Booking offer not found or does not belong to you.",
          404,
        );
      }

      // STEP 6: :: Check offer status.

      if (existingOffer.offer_status !== "PENDING") {
        throw new OfferRejectionError(
          "OFFER_ALREADY_RESPONDED",
          `This offer has already been ${existingOffer.offer_status.toLowerCase()}.`,
          409,
        );
      }

      // STEP 7: Check offer expiry.

      if (existingOffer.expires_at <= now) {
        throw new OfferRejectionError(
          "OFFER_EXPIRED",
          "This booking offer has expired and cannot be rejected.",
          409,
        );
      }

      // STEP 8: Verify booking is still searching.

      const booking = await Booking.findOne({
        _id: existingOffer.booking_id,
        booking_status: "SEARCHING_PROVIDER",
        provider_id: null,
        booking_type: "INSTANT",
      })
        .select("_id booking_status")
        .session(session)
        .lean();

      if (!booking) {
        throw new OfferRejectionError(
          "BOOKING_NO_LONGER_AVAILABLE",
          "This booking is no longer available for provider responses.",
          409,
        );
      }

      // STEP 9: Atomically reject the offer.
      // Recheck status and expiry inside the update itself.

      const updatedOffer = await BookingOffer.findOneAndUpdate(
        {
          _id: offerId,
          provider_id: providerId,
          offer_status: "PENDING",
          expires_at: { $gt: now },
        },
        {
          $set: {
            offer_status: "REJECTED",
            responded_at: now,
            rejection_reason: rejectionReason,
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      ).lean();

      if (!updatedOffer) {
        throw new OfferRejectionError(
          "OFFER_NO_LONGER_AVAILABLE",
          "This offer has expired or has already been responded to.",
          409,
        );
      }

      rejectedOffer = updatedOffer;
    });

    // STEP 10: Transaction committed successfully.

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
