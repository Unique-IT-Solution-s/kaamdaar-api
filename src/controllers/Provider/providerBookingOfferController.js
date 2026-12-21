import mongoose, { mongo } from "mongoose";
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

    // STEP :: : Verify provider profile and current availability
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

    // Provider must be online and eligible to accept a new booking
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

    // STEP :: :: Current server time
    const now = new Date();

    // STEP :: :: Find provider's active offers and verify their bookings
    const results = await BookingOffer.aggregate([
      {
        $match: {
          provider_id: new mongoose.Types.ObjectId(providerId),
          offer_status: "PENDING",
          expires_at: { $gt: now },
        },
      },

      // Join the related booking and verify that it is still searchable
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

      // Remove offers whose bookings are no longer available
      {
        $unwind: "$booking",
      },

      // Latest offers first
      {
        $sort: {
          offered_at: -1,
          _id: -1,
        },
      },

      // Count and paginate after booking validation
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

    // STEP ::: Extract results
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
    (super(message),
      (this.name = "OfferAcceptanceError"),
      (this.code = code),
      (this.statusCode = statusCode));
  }
}

export const acceptProviderBookingOffer = async (req, res) => {
  const providerId = req.user?.id;
  const { offerId } = req.params;

  if (!providerId || !mongoose.isValidObjectId(providerId)) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "A Valid provider Authentication is required",
    });
  }

  if (!offerId || !mongoose.isValidObjectId(offerId)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_OFFER_ID",
      message: "A Valid booking offer id is required",
    });
  }

  const session = await mongoose.startSession();

  let acceptedBooking = null;
  let acceptedOffer = null;
  let cancelledProviderIds = [];

  try {
    await session.startTransaction(async () => {
      const now = new Date();
      const locationCutoff = new Date(now.gettime() - LOCATION_FRESHNESS_MS);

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
          "Your provider account is unavailable or Inactive",
          403,
        );
      }

      // STEP :: :: Atomically claim this provider's pending offer.
      // The expiry check happens inside the database update.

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
          400,
        );
      }

      // STEP :: :: Reserve the provider atomically.
      // Require a fresh live location before accepting.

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
            active_booking_id: claimedOffer.booking_id,
            is_accepting_bookings: false,
          },
        },
        {
          new: true,
          session,
        },
      )
        .select("_id userId active_booking_id is_online is_accepting_bookings")
        .lean();

      if (!updatedProvider) {
        throw new OfferAcceptanceError(
          "PROVIDER_NOT_AVAILABLE",
          "You are no longer eligible to accept this booking. Please refresh your availability and location.",
        );
      }

      // STEP 4: Atomically assign the booking.
      // Only one provider can change SEARCHING_PROVIDER to CONFIRMED.
      const updatedBooking = await Booking.findOneAndUpdate(
        {
          _id: claimedOffer.booking_id,
          booking_status: "SEARCHING_PROVIDER",
          provider_id: null,
          booking_type: "INSTANT",
        },
        {
          $set: {
            provider_id: providerId,
            booking_status: "CONFIRMED",
            confirmed_at: now,
            updated_by: providerId,

            "matching.status": "ASSIGNED",
            "matching.completed_at": now,
            "matching.next_round_at": null,
            "matching.failure_reason": null,
          },

          $push: {
            assignment_history: {
              provider_id: providerId,
              offer_id: claimedOffer._id,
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
          new: true,
          runValidators: true,
          session,
        },
      ).lean();

      if (!updatedBooking) {
        throw new OfferAcceptanceError(
          "BOOKING_NO_LONGER_AVAILABLE",
          "This booking has already been assigned or is no longer available.",
        );
      }

      // STEP 5: Find other providers who received this booking offer.
      const competingOffers = await BookingOffer.find({
        booking_id: claimedOffer.booking_id,
        _id: { $ne: claimedOffer._id },
        offer_status: "PENDING",
      })
        .select("provider_id")
        .session(session)
        .lean();

      cancelledProviderIds = competingOffers.map((offer) =>
        offer.provider_id.toString(),
      );

      // STEP 6: Cancel all competing pending offers.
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
          },
        },
        {
          session,
        },
      );

      acceptedBooking = updatedBooking;
      acceptedOffer = claimedOffer;
    });

    // STEP 7: Transaction has committed successfully.
    // Send Socket.IO events only after successful commit.
    const io = req.app.get("io");

    if (io) {
      try {
        // Notify customer that a provider has been assigned.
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
        // Do not report acceptance failure after the DB transaction committed.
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

    console.log("error in accepting booking offer by provider", error.message);

    return res.status(500).json({
      success: false,
      code: "BOOKING_OFFER_ACCEPT_FAILED",
      message: "Unable to accept this booking offer.",
    });
  } finally {
    await session.endSession();
  }
};
